import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { Session } from '@supabase/supabase-js'
import { QRCodeSVG } from 'qrcode.react'
import {
  Activity, AlertTriangle, ArrowDownToLine, ArrowRight, ArrowUpRight, Bell, BusFront, CalendarDays,
  Check, ChevronDown, CircleHelp, Clock3, FileBarChart2, LayoutDashboard, LogOut,
  MapPinned, Menu, Navigation, Plus, QrCode, Radio, ShieldCheck, Users, X,
} from 'lucide-react'
import QRScanner from './components/QRScanner'
import AttendanceRecords from './components/AttendanceRecords'
import ManualAttendanceDialog, { type ManualAttendanceRequest } from './components/ManualAttendanceDialog'
import AdminWorkspace from './components/AdminWorkspace'
import BrandLogo from './components/BrandLogo'
import AuthLoadingScreen from './components/AuthLoadingScreen'
import SignInScreen from './components/SignInScreen'
import SignUpScreen from './components/SignUpScreen'
import ResetPasswordScreen from './components/ResetPasswordScreen'
import { enqueueAttendance, readAttendanceOutbox, removeAttendance } from './lib/attendanceOutbox'
import { buildLocationPayload, logGpsDiagnosticError, logGpsDiagnosticOutgoing, logGpsDiagnosticPosition, parseFunctionError } from './lib/gpsLocation'
import { dateTimeLocalInZoneToUtc, formatDateTimeLocalInZone, formatInstitutionTime, INSTITUTION_TIME_ZONE } from './lib/institutionTime'
import { isSupabaseConfigured, supabase, supabaseConfigError } from './lib/supabase'
import type { AppRole, AttendanceType, GpsPoint, LateStudentAlert, MapVehicle, Profile, StudentRecord, TransportTrip } from './lib/types'

type Page = 'overview' | 'trips' | 'attendance' | 'fleet' | 'reports' | 'admin'
type AttendanceEvent = { trip_id: string; student_id: string; event_type: 'boarding' | 'dropoff' }
type UserNotification = { id: string; title: string; message: string; category: string; created_at: string; read_at: string | null }
type StudentTransportAssignment = { student_id: string; route: string; stop: string | null; vehicle: string | null; effective_from: string }
type TripOutcomeDay = { day: string; onTime: number; delayed: number }
type RawTrip = { id: string; direction: 'morning' | 'evening'; status: TransportTrip['status']; scheduled_at: string; started_at: string | null; route_id: string; vehicle_id: string; driver_user_id: string }
type RawGpsLocation = { trip_id: string; latitude: number; longitude: number; accuracy_m: number | null; recorded_at: string }
type RawRouteStop = { route_id: string; sequence: number; latitude: number | null; longitude: number | null }
type ProfileAccessStatus = 'pending' | 'inactive' | 'unlinked' | 'error'

const pages: { id: Page; label: string; icon: typeof LayoutDashboard }[] = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'trips', label: 'Live trips', icon: MapPinned },
  { id: 'attendance', label: 'Attendance', icon: QrCode },
  { id: 'fleet', label: 'Fleet & routes', icon: BusFront },
  { id: 'reports', label: 'Reports', icon: FileBarChart2 },
  { id: 'admin', label: 'Administration', icon: ShieldCheck },
]

const roleLabels: Record<AppRole, string> = {
  college_admin: 'College Administrator',
  transport_manager: 'Transport Manager',
  driver: 'Driver',
  hod: 'Head of Department',
  student: 'Student',
  parent: 'Parent / Guardian',
}

const TransportMap = lazy(() => import('./components/TransportMap'))
const ReportsChart = lazy(() => import('./components/ReportsChart'))

function geolocationErrorMessage(error: GeolocationPositionError) {
  if (error.code === error.PERMISSION_DENIED) return 'GPS permission was denied. Allow location access in your browser settings to share this trip.'
  if (error.code === error.POSITION_UNAVAILABLE) return 'Your device could not determine a location. Check that location services are enabled and try again.'
  if (error.code === error.TIMEOUT) return 'GPS location timed out. Keep location services enabled; the app will retry automatically.'
  return 'GPS location is unavailable. Check your browser and device location settings.'
}

function requestGpsPermission() {
  if (!window.isSecureContext) return Promise.resolve('GPS sharing requires HTTPS. Use HTTPS or localhost and reload this trip.')
  if (!navigator.geolocation) return Promise.resolve('This browser does not support GPS location sharing.')
  return new Promise<string>((resolve) => {
    navigator.geolocation.getCurrentPosition(
      () => resolve(''),
      (error) => resolve(geolocationErrorMessage(error)),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 },
    )
  })
}

function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [authLoading, setAuthLoading] = useState(isSupabaseConfigured)
  const [authError, setAuthError] = useState('')
  const [profileError, setProfileError] = useState('')
  const [profileAccessStatus, setProfileAccessStatus] = useState<ProfileAccessStatus>('error')
  const [profileLoading, setProfileLoading] = useState(false)
  const [profileRetry, setProfileRetry] = useState(0)

  useEffect(() => {
    if (!supabase) {
      setAuthLoading(false)
      return
    }
    let alive = true
    let authStateObserved = false
    let restoreTimedOut = false
    const restoreTimeoutId = window.setTimeout(() => {
      if (!alive || authStateObserved) return
      restoreTimedOut = true
      setAuthError('Restoring your session took too long. Sign in again, or contact SJCIT support if this continues.')
      setAuthLoading(false)
    }, 20_000)
    void supabase.auth.getSession().then(({ data, error }) => {
      window.clearTimeout(restoreTimeoutId)
      if (alive && !authStateObserved && !restoreTimedOut) {
        setSession(data.session)
        setProfileLoading(Boolean(data.session))
        if (error) setAuthError(`We could not restore your session (${error.message}). Sign in again, or contact SJCIT support if this continues.`)
        setAuthLoading(false)
      }
    }).catch((error: unknown) => {
      window.clearTimeout(restoreTimeoutId)
      if (alive && !authStateObserved && !restoreTimedOut) {
        setAuthError(`We could not restore your session (${error instanceof Error ? error.message : 'unexpected error'}). Sign in again.`)
        setAuthLoading(false)
      }
    })
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      authStateObserved = true
      window.clearTimeout(restoreTimeoutId)
      setSession(nextSession)
      setProfileLoading(Boolean(nextSession))
      setProfile(null)
      setProfileError('')
      setProfileAccessStatus('error')
      setAuthLoading(false)
      if (nextSession) setAuthError('')
    })
    return () => {
      alive = false
      window.clearTimeout(restoreTimeoutId)
      listener.subscription.unsubscribe()
    }
  }, [])

  useEffect(() => {
    const client = supabase
    if (!client || !session) return
    let alive = true
    let profileTimedOut = false
    const controller = new AbortController()
    const timeoutId = window.setTimeout(() => {
      profileTimedOut = true
      controller.abort()
    }, 20_000)
    const timeoutMessage = 'SJCIT account verification took too long. Check your connection and retry, or contact the College Administrator.'
    const loadProfile = async () => {
      setProfileLoading(true)
      setProfileError('')
      setProfileAccessStatus('error')
      setProfile(null)
      try {
        const { data, error } = await client.from('profiles')
          .select('id, full_name, role, department_id, active')
          .eq('id', session.user.id)
          .abortSignal(controller.signal)
          .maybeSingle()
        if (!alive) return
        if (error) {
          setProfileError(profileTimedOut ? timeoutMessage : `We could not verify your SJCIT role (${error.message}). Check the Supabase profiles table and RLS configuration, or contact the College Administrator.`)
          return
        }
        if (!data) {
          setProfileAccessStatus('pending')
          setProfileError('Your sign-in exists, but SJCIT has not linked it to an application profile and role. Ask the College Administrator to provision this existing email address with your approved role and student, parent, driver, or department record. Do not create another account; public registration cannot assign roles.')
          return
        }
        if (!data.active) {
          setProfileAccessStatus('inactive')
          setProfileError('This SJCIT account is inactive. Contact the College Administrator to review or reactivate it.')
          return
        }

        let linkIssue = ''
        if (data.role === 'hod') {
          const { data: department, error: linkError } = await client.from('departments')
            .select('id').eq('hod_user_id', data.id).eq('active', true).abortSignal(controller.signal).maybeSingle()
          if (linkError) linkIssue = profileTimedOut ? timeoutMessage : `We could not verify your department assignment (${linkError.message}).`
          else if (!department || !data.department_id || department.id !== data.department_id) linkIssue = 'Your HOD profile is not linked to an active SJCIT department. Ask the College Administrator to correct the HOD and department assignment.'
        } else if (data.role === 'student') {
          const { data: student, error: linkError } = await client.from('students')
            .select('id, department_id').eq('user_id', data.id).eq('active', true).abortSignal(controller.signal).maybeSingle()
          if (linkError) linkIssue = profileTimedOut ? timeoutMessage : `We could not verify your student record (${linkError.message}).`
          else if (!student) linkIssue = 'Your account is not linked to an active student record. Ask the College Administrator to link your existing student number.'
          else {
            const { data: department, error: departmentError } = await client.from('departments')
              .select('id').eq('id', student.department_id).eq('active', true).abortSignal(controller.signal).maybeSingle()
            if (departmentError) linkIssue = profileTimedOut ? timeoutMessage : `We could not verify your student department (${departmentError.message}).`
            else if (!department) linkIssue = 'Your student record is linked to an inactive or missing department. Ask the College Administrator to correct the student department.'
          }
        } else if (data.role === 'parent') {
          const { data: link, error: linkError } = await client.from('guardian_links')
            .select('id, students!inner(id)').eq('guardian_user_id', data.id).not('verified_at', 'is', null).eq('students.active', true).limit(1).abortSignal(controller.signal).maybeSingle()
          if (linkError) linkIssue = profileTimedOut ? timeoutMessage : `We could not verify your guardian link (${linkError.message}).`
          else if (!link) linkIssue = 'Your account is not linked to a verified, active student. Ask the College Administrator to confirm the guardian relationship.'
        }
        if (linkIssue) {
          setProfileAccessStatus('unlinked')
          setProfileError(linkIssue)
        }
        else setProfile(data as Profile)
      } catch (error) {
        if (alive) {
          setProfileAccessStatus('error')
          setProfileError(profileTimedOut ? timeoutMessage : `We could not complete the SJCIT account check (${error instanceof Error ? error.message : 'unexpected error'}). Retry the check or contact the College Administrator for help.`)
        }
      } finally {
        window.clearTimeout(timeoutId)
        if (alive) setProfileLoading(false)
      }
    }
    void loadProfile()
    return () => {
      alive = false
      window.clearTimeout(timeoutId)
      controller.abort()
    }
  }, [session, profileRetry])

  async function signOut() {
    if (supabase) {
      try {
        const { error } = await supabase.auth.signOut()
        if (error) {
          setAuthError(`Could not sign out (${error.message}). Check your connection and try again.`)
          return
        }
      } catch (error) {
        setAuthError(`Could not sign out (${error instanceof Error ? error.message : 'unexpected error'}). Check your connection and try again.`)
        return
      }
    }
    setSession(null)
    setProfile(null)
    setAuthError('')
  }

  if (!isSupabaseConfigured) return <SetupScreen configError={supabaseConfigError} />
  if (authLoading) return <AuthLoadingScreen message="Restoring your secure session" detail="Checking your sign-in and preparing your SJCIT workspace." />
  if (session && window.location.pathname === '/accept-invitation') return <ResetPasswordScreen invitation />
  if (session && window.location.pathname === '/reset-password') return <ResetPasswordScreen />
  if (!session) {
    if (window.location.pathname === '/request-account' || window.location.pathname === '/signup') return <SignUpScreen />
    if (window.location.pathname === '/accept-invitation') return <SignInScreen initialError="This invitation link is invalid or expired. Ask the College Administrator to send a new invitation." />
    if (window.location.pathname === '/reset-password') return <SignInScreen initialError="This password-reset link is invalid or expired. Request a new link from the sign-in screen." />
    if (window.location.pathname === '/administrator-setup') return <SignInScreen initialNotice="First administrator provisioning is restricted to the SJCIT project owner. If you already have an SJCIT account, sign in below; otherwise contact the project owner for approved access." />
    return <SignInScreen initialError={authError} />
  }
  if (profileLoading) return <AuthLoadingScreen message="Verifying your SJCIT account" detail="Confirming your active role and linked college records." />
  if (!profile) return <ProfilePending status={profileAccessStatus} error={authError || profileError} onRetry={() => setProfileRetry((count) => count + 1)} onSignOut={signOut} />

  return (
    <Dashboard
      profile={profile}
      userId={session.user.id}
      onSignOut={signOut}
      authError={authError}
    />
  )
}

function SetupScreen({ configError }: { configError: string }) {
  return (
    <main className="setup-page">
      <header className="brand-lockup"><span className="brand-period">SJCIT</span></header>
      <div className="setup-grid">
        <section className="setup-copy">
          <span className="eyebrow">SJCIT · COLLEGE TRANSPORT OPERATIONS</span>
          <h1>Every trip,<br /><em>accounted for.</em></h1>
          <p>Bring trip assignment, student boarding, live location, and family updates into one reliable transport workspace.</p>
          <div className="setup-actions"><a className="primary-button" href="https://supabase.com/dashboard">Configure Supabase connection <ArrowRight size={17} /></a><span className="setup-note"><ShieldCheck size={15} /> No sample records are loaded</span></div>
          <p role="alert" className="error-banner">{configError}</p>
          <div className="setup-rule" />
          <div className="setup-steps"><span>01 / Set the project URL and publishable key</span><span>02 / Apply the versioned SJCIT migrations</span><span>03 / Provision the first administrator and invite users</span></div>
        </section>
        <section className="setup-art" aria-label="SJC Institute of Technology logo"><BrandLogo className="sjcit-logo" /></section>
      </div>
      <footer className="setup-footer"><span>SJCIT / COLLEGE TRANSPORT MANAGEMENT</span><span>CHIKKABALLAPURA · KARNATAKA, INDIA</span></footer>
    </main>
  )
}

function ProfilePending({ status, error, onRetry, onSignOut }: { status: ProfileAccessStatus; error: string; onRetry: () => void; onSignOut: () => void }) {
  const title = status === 'pending' ? 'Waiting for college approval'
    : status === 'inactive' ? 'This account is inactive'
      : status === 'unlinked' ? 'Account setup needs attention'
        : 'Could not verify your account'
  return <main className="screen-loading"><div className="pending-card"><ShieldCheck size={28} /><span className="eyebrow">SJCIT ACCOUNT CHECK</span><h1>{title}</h1><p>{error || 'We could not verify an active role profile for this account.'}</p><div className="manual-actions"><button className="secondary-button" onClick={onSignOut}>Sign out</button><button className="primary-button" onClick={onRetry}>Check again</button></div><a className="text-button" href="/signup">Account and profile recovery</a></div></main>
}

function Dashboard({ profile, userId, onSignOut, authError }: { profile: Profile; userId: string; onSignOut: () => void; authError: string }) {
  const role = profile.role
  const person = { name: profile.full_name, title: roleLabels[role] }
  const [page, setPage] = useState<Page>('overview')
  const [dataRefresh, setDataRefresh] = useState(0)
  const [institutionName, setInstitutionName] = useState('SJC Institute of Technology')
  const [institutionLocation, setInstitutionLocation] = useState('Chikkaballapura · Karnataka')
  const [trips, setTrips] = useState<TransportTrip[]>([])
  const [tripOutcomeTrend, setTripOutcomeTrend] = useState<TripOutcomeDay[]>([])
  const [students, setStudents] = useState<StudentRecord[]>([])
  const [accountStudents, setAccountStudents] = useState<Omit<StudentRecord, 'tripId' | 'boarded' | 'dropped'>[]>([])
    const [transportAssignments, setTransportAssignments] = useState<StudentTransportAssignment[]>([])
  const [gpsByTrip, setGpsByTrip] = useState<Record<string, GpsPoint>>({})
  const [routePaths, setRoutePaths] = useState<Record<string, [number, number][]>>({})
  const [userNotifications, setUserNotifications] = useState<UserNotification[]>([])
  const [lateAlerts, setLateAlerts] = useState<LateStudentAlert[]>([])
  const [inboxOpen, setInboxOpen] = useState(false)
  const [selectedTripId, setSelectedTripId] = useState('')
  const [loading, setLoading] = useState(true)
  const [dataError, setDataError] = useState('')
  const [scanOpen, setScanOpen] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  const [incidentOpen, setIncidentOpen] = useState(false)
  const [eventType, setEventType] = useState<'boarding' | 'dropoff'>('boarding')
  const [toast, setToast] = useState('')
  const [locationStatus, setLocationStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')
  const [locationError, setLocationError] = useState('')
  const [realtimeStatus, setRealtimeStatus] = useState<'connecting' | 'connected' | 'reconnecting'>('connecting')
  const [pendingAttendance, setPendingAttendance] = useState<Awaited<ReturnType<typeof readAttendanceOutbox>>>([])
  const [syncingAttendance, setSyncingAttendance] = useState(false)
  const outboxSyncInProgress = useRef(false)
  const gpsClockOffsetMs = useRef(0)
  const [checkingDelays, setCheckingDelays] = useState(false)
  const [freshnessClock, setFreshnessClock] = useState(Date.now())
  const [mobileNav, setMobileNav] = useState(false)
  const [assignOpen, setAssignOpen] = useState(false)

  const selectedTrip = trips.find((trip) => trip.id === selectedTripId) ?? trips[0] ?? null
  const gps = selectedTrip ? gpsByTrip[selectedTrip.id] ?? null : null
  const mapVehicles: MapVehicle[] = trips.flatMap((trip) => {
    const point = gpsByTrip[trip.id]
    if (!point || !tripActiveStatus(trip.status)) return []
    return [{
      tripId: trip.id,
      route: trip.route,
      vehicle: trip.vehicle,
      registration: trip.vehicleRegistration,
      driver: trip.driver,
      status: trip.status,
      point,
      routePath: routePaths[trip.id] ?? [],
    }]
  })
  const selectedTripStudents = students.filter((student) => student.tripId === selectedTrip?.id)
  const attendanceTripActive = isAttendanceEligibleStatus(selectedTrip?.status)
  const currentPerson = person
  const visiblePages = role === 'driver' ? pages.filter((item) => ['overview', 'trips', 'attendance'].includes(item.id))
    : role === 'parent' || role === 'student' ? pages.filter((item) => ['overview', 'trips', 'attendance'].includes(item.id))
      : role === 'hod' ? pages.filter((item) => ['overview', 'trips', 'reports'].includes(item.id))
        : role === 'college_admin' ? pages : pages.filter((item) => item.id !== 'admin')

  useEffect(() => {
    const client = supabase
    if (!client || !userId) return
    let alive = true
    const load = async () => {
      const loadErrors: string[] = []
      const addLoadError = (error: { message: string } | null | undefined) => {
        if (error && !loadErrors.includes(error.message)) loadErrors.push(error.message)
      }
      setLoading(true)
      setDataError('')
      const [inboxResult, accountStudentsResult, lateAlertsResult] = await Promise.all([
        client.from('notifications').select('id,title,message,category,created_at,read_at').order('created_at', { ascending: false }).limit(30),
        client.from('students').select('id,full_name,student_number,department_id,departments(name)').order('full_name').limit(500),
        client.from('transport_late_alerts').select('id,trip_id,student_id,department_id,stop_id,alert_type,status,reason,scheduled_pickup_at,actual_pickup_at,expected_college_arrival_at,predicted_college_arrival_at,actual_college_arrival_at,delay_minutes,hod_notified_at,created_at,updated_at,students(full_name,student_number),departments(name),routes(name),vehicles(registration),route_stops(name)').order('updated_at', { ascending: false }).limit(200),
      ])
      addLoadError(inboxResult.error)
      addLoadError(accountStudentsResult.error)
      addLoadError(lateAlertsResult.error)
      const inboxRows = inboxResult.data
      if (alive) setUserNotifications((inboxRows ?? []) as UserNotification[])
      if (alive) setLateAlerts((lateAlertsResult.data ?? []) as unknown as LateStudentAlert[])
      const accountDepartmentNames = new Map((accountStudentsResult.data ?? []).map((row) => {
        const department = row.departments as unknown as { name: string } | null
        return [row.id, department?.name ?? 'Department'] as const
      }))
      if (alive) setAccountStudents((accountStudentsResult.data ?? []).map((row) => ({ id: row.id, fullName: row.full_name, studentNumber: row.student_number, department: accountDepartmentNames.get(row.id) ?? 'Department' })))
      const { data: assignments, error: assignmentError } = await client.from('student_transport_assignments')
        .select('student_id,effective_from,routes(name),route_stops(name),vehicles(display_name,registration)')
        .eq('active', true).order('effective_from', { ascending: false })
      addLoadError(assignmentError)
      if (alive) setTransportAssignments((assignments ?? []).map((row) => {
        const route = row.routes as unknown as { name: string } | null
        const stop = row.route_stops as unknown as { name: string } | null
        const vehicle = row.vehicles as unknown as { display_name: string; registration: string } | null
        return { student_id: row.student_id, route: route?.name ?? 'Route unavailable', stop: stop?.name ?? null, vehicle: vehicle ? `${vehicle.display_name} · ${vehicle.registration}` : null, effective_from: row.effective_from }
      }))
      const tripSelect = 'id, direction, status, scheduled_at, started_at, route_id, vehicle_id, driver_user_id'
      const [recentTripsResult, activeTripsResult] = await Promise.all([
        client.from('trips').select(tripSelect).order('scheduled_at', { ascending: false }).limit(40),
        client.from('trips').select(tripSelect).in('status', ['active', 'delayed', 'incident']).limit(500),
      ])
      const tripError = recentTripsResult.error ?? activeTripsResult.error
      if (tripError) {
        addLoadError(tripError)
        if (alive) { setDataError(loadErrors.join('; ')); setLoading(false) }
        return
      }
      const rows = [...new Map(
        [...(recentTripsResult.data ?? []), ...(activeTripsResult.data ?? [])]
          .map((trip) => [trip.id, trip] as const),
      ).values()] as RawTrip[]
      rows.sort((first, second) => new Date(second.scheduled_at).getTime() - new Date(first.scheduled_at).getTime())
      const outcomeGroups = new Map<string, { onTime: number; delayed: number }>()
      for (const alert of lateAlertsResult.data ?? []) {
        if (!alert.expected_college_arrival_at || !alert.actual_college_arrival_at) continue
        const expectedArrival = new Date(alert.expected_college_arrival_at).getTime()
        const actualArrival = new Date(alert.actual_college_arrival_at).getTime()
        if (!Number.isFinite(expectedArrival) || !Number.isFinite(actualArrival)) continue
        const dayKey = new Intl.DateTimeFormat('en', { weekday: 'short', timeZone: INSTITUTION_TIME_ZONE }).format(new Date(expectedArrival))
        const current = outcomeGroups.get(dayKey) ?? { onTime: 0, delayed: 0 }
        if (actualArrival <= expectedArrival) current.onTime += 1
        else current.delayed += 1
        outcomeGroups.set(dayKey, current)
      }
      if (alive) setTripOutcomeTrend([...outcomeGroups].map(([day, value]) => ({ day, ...value })))
      if (!rows.length) {
        if (alive) {
          setDataError(loadErrors.join('; '))
          setTrips([])
          setStudents([])
          setGpsByTrip({})
          setRoutePaths({})
          setSelectedTripId('')
          setLoading(false)
        }
        return
      }
      const tripIds = rows.map((trip) => trip.id)
      const routeIds = [...new Set(rows.map((trip) => trip.route_id))]
      const vehicleIds = [...new Set(rows.map((trip) => trip.vehicle_id))]
      const driverIds = [...new Set(rows.map((trip) => trip.driver_user_id))]
      const activeTripIds = [...new Set(rows.filter((trip) => tripActiveStatus(trip.status)).map((trip) => trip.id))]
      const [routesResult, vehiclesResult, driversResult, passengersResult, eventsResult, gpsResults] = await Promise.all([
        client.from('routes').select('id,name').in('id', routeIds),
        client.from('vehicles').select('id,registration,display_name').in('id', vehicleIds),
        client.from('profiles').select('id,full_name').in('id', driverIds),
        client.from('trip_passengers').select('trip_id,student_id,students(id,full_name,student_number,department_id)').in('trip_id', tripIds),
        client.from('attendance_events').select('trip_id,student_id,event_type').in('trip_id', tripIds),
        Promise.all(activeTripIds.map((tripId) => client.from('gps_locations')
          .select('trip_id,latitude,longitude,accuracy_m,recorded_at')
          .eq('trip_id', tripId).order('recorded_at', { ascending: false }).limit(1))),
      ])
      const gpsResultError = gpsResults.find((result) => result.error)?.error
      const gpsLocations = gpsResults.flatMap((result) => result.data ?? []) as RawGpsLocation[]
      const activeRouteIds = [...new Set(rows.filter((trip) => tripActiveStatus(trip.status)).map((trip) => trip.route_id))]
      const { data: routeStops, error: routeStopsError } = activeRouteIds.length
        ? await client.from('route_stops').select('route_id,sequence,latitude,longitude').in('route_id', activeRouteIds).order('sequence')
        : { data: [], error: null }
      for (const result of [routesResult, vehiclesResult, driversResult, passengersResult, eventsResult]) addLoadError(result.error)
      addLoadError(gpsResultError)
      addLoadError(routeStopsError)
      const routes = new Map((routesResult.data ?? []).map((item) => [item.id, item.name]))
      const vehicles = new Map((vehiclesResult.data ?? []).map((item) => [item.id, { label: `${item.display_name} · ${item.registration}`, registration: item.registration }]))
      const drivers = new Map((driversResult.data ?? []).map((item) => [item.id, item.full_name]))
      const events = (eventsResult.data ?? []) as AttendanceEvent[]
      const passengers = passengersResult.data ?? []
      const nextGpsByTrip: Record<string, GpsPoint> = {}
      for (const location of gpsLocations) {
        if (!nextGpsByTrip[location.trip_id]) {
          nextGpsByTrip[location.trip_id] = {
            latitude: location.latitude,
            longitude: location.longitude,
            accuracyM: location.accuracy_m,
            recordedAt: location.recorded_at,
          }
        }
      }
      const nextRoutePaths: Record<string, [number, number][]> = {}
      for (const stop of (routeStops ?? []) as RawRouteStop[]) {
        if (stop.latitude === null || stop.longitude === null) continue
        const path = nextRoutePaths[stop.route_id] ?? []
        path.push([stop.latitude, stop.longitude])
        nextRoutePaths[stop.route_id] = path
      }
      const nextTrips: TransportTrip[] = rows.map((trip) => {
        const tripPassengers = passengers.filter((passenger) => passenger.trip_id === trip.id)
        const vehicle = vehicles.get(trip.vehicle_id)
        return {
          id: trip.id,
          direction: trip.direction,
          status: trip.status,
          route: routes.get(trip.route_id) ?? 'Route details unavailable',
          vehicle: vehicle?.label ?? 'Vehicle details unavailable',
          vehicleRegistration: vehicle?.registration ?? 'Registration unavailable',
          driver: drivers.get(trip.driver_user_id) ?? 'Driver details unavailable',
          scheduledAt: trip.scheduled_at,
          startedAt: trip.started_at,
          passengerCount: tripPassengers.length,
          boardedCount: events.filter((event) => event.trip_id === trip.id && event.event_type === 'boarding').length,
          droppedCount: events.filter((event) => event.trip_id === trip.id && event.event_type === 'dropoff').length,
        }
      })
      const departmentIds = [...new Set((passengersResult.data ?? []).map((item) => (item.students as { department_id?: string } | null)?.department_id).filter(Boolean))]
      const { data: departmentRows, error: departmentRowsError } = departmentIds.length
        ? await client.from('departments').select('id,name').in('id', departmentIds as string[])
        : { data: [], error: null }
      addLoadError(departmentRowsError)
      const departments = new Map((departmentRows ?? []).map((department) => [department.id, department.name]))
      const nextStudents: StudentRecord[] = (passengersResult.data ?? []).flatMap((item) => {
        const student = item.students as unknown as { id: string; full_name: string; student_number: string; department_id: string } | null
        if (!student) return []
        return [{
          id: student.id,
          tripId: item.trip_id,
          fullName: student.full_name,
          studentNumber: student.student_number,
          department: departments.get(student.department_id) ?? 'Department',
          boarded: events.some((event) => event.trip_id === item.trip_id && event.student_id === student.id && event.event_type === 'boarding'),
          dropped: events.some((event) => event.trip_id === item.trip_id && event.student_id === student.id && event.event_type === 'dropoff'),
        }]
      })
      if (alive) {
        setTrips(nextTrips)
        setStudents(nextStudents)
        const activeTripIdSet = new Set(activeTripIds)
        setGpsByTrip((current) => {
          const latest = { ...nextGpsByTrip }
          for (const [tripId, point] of Object.entries(current)) {
            if (!activeTripIdSet.has(tripId)) continue
            const nextPoint = latest[tripId]
            if (!nextPoint || new Date(point.recordedAt).getTime() > new Date(nextPoint.recordedAt).getTime()) latest[tripId] = point
          }
          return latest
        })
        setRoutePaths(nextRoutePaths)
        setSelectedTripId((current) => {
          const currentTrip = nextTrips.find((trip) => trip.id === current)
          if (currentTrip && isAttendanceEligibleStatus(currentTrip.status)) return current
          return nextTrips.find((trip) => isAttendanceEligibleStatus(trip.status))?.id ?? currentTrip?.id ?? nextTrips[0]?.id ?? ''
        })
        setDataError(loadErrors.join('; '))
        setLoading(false)
      }
    }
    const reload = () => {
      void load().catch((loadError: unknown) => {
        if (!alive) return
        setDataError(loadError instanceof Error ? loadError.message : 'Unexpected data loading error')
        setLoading(false)
      })
    }
    reload()
    setRealtimeStatus('connecting')
    let hasSubscribed = false
    const channel = client.channel(`transport-${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'trips' }, reload)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'gps_locations' }, (payload) => {
        const location = payload.new as Partial<RawGpsLocation>
        if (typeof location.trip_id !== 'string' || typeof location.recorded_at !== 'string'
          || typeof location.latitude !== 'number' || typeof location.longitude !== 'number') return
        const point: GpsPoint = {
          latitude: location.latitude,
          longitude: location.longitude,
          accuracyM: location.accuracy_m,
          recordedAt: location.recorded_at,
        }
        setGpsByTrip((current) => {
          const previous = current[location.trip_id!]
          if (previous && new Date(previous.recordedAt).getTime() >= new Date(point.recordedAt).getTime()) return current
          return { ...current, [location.trip_id!]: point }
        })
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance_events' }, reload)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'transport_late_alerts' }, reload)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `recipient_user_id=eq.${userId}` }, reload)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          setRealtimeStatus('connected')
          if (hasSubscribed) reload()
          hasSubscribed = true
        } else {
          setRealtimeStatus('reconnecting')
        }
      })
    const markOffline = () => setRealtimeStatus('reconnecting')
    const markOnline = () => setRealtimeStatus('connecting')
    window.addEventListener('offline', markOffline)
    window.addEventListener('online', markOnline)
    return () => {
      alive = false
      window.removeEventListener('offline', markOffline)
      window.removeEventListener('online', markOnline)
      void supabase?.removeChannel(channel)
    }
  }, [userId, dataRefresh])

  useEffect(() => {
    let alive = true
    const refreshOutbox = async () => {
      try {
        const items = await readAttendanceOutbox()
        if (alive) setPendingAttendance(items.filter((item) => item.ownerId === userId))
      } catch (error) {
        if (alive) setToast(`Offline attendance queue could not be read: ${error instanceof Error ? error.message : 'Unexpected local storage error'}`)
      }
    }
    void refreshOutbox()
    const syncPending = async () => {
      if (!userId || !supabase || !navigator.onLine || outboxSyncInProgress.current) return
      outboxSyncInProgress.current = true
      setSyncingAttendance(true)
      let synchronizedAny = false
      try {
        const items = (await readAttendanceOutbox()).filter((item) => item.ownerId === userId)
        for (const item of items) {
          const { error } = await supabase.functions.invoke('record-attendance', {
            body: {
              tripId: item.tripId,
              studentQr: item.studentIdentifier,
              eventType: item.eventType,
              verification: item.verification,
              reason: item.reason,
              clientEventId: item.clientEventId,
              occurredAt: item.occurredAt,
            },
          })
          if (error) {
            if (alive) setToast(`Pending attendance was not synced and remains queued: ${error.message}`)
            break
          }
          await removeAttendance(item.clientEventId)
          synchronizedAny = true
        }
        await refreshOutbox()
        if (synchronizedAny && alive) setDataRefresh((value) => value + 1)
      } catch (syncError) {
        if (alive) {
          const message = syncError instanceof Error ? syncError.message : 'Unexpected synchronization error'
          setToast(`Attendance sync stopped: ${message}. Pending events will be retried if still queued.`)
        }
      } finally {
        outboxSyncInProgress.current = false
        if (alive) setSyncingAttendance(false)
      }
    }
    const handleOnline = () => void syncPending()
    window.addEventListener('online', handleOnline)
    void syncPending()
    return () => { alive = false; window.removeEventListener('online', handleOnline) }
  }, [userId])

  useEffect(() => {
    const client = supabase
    if (role !== 'driver' || !selectedTrip || !tripActiveStatus(selectedTrip.status) || !client) {
      if (role === 'driver') {
        setLocationStatus('idle')
        setLocationError('')
      }
      return
    }
    let alive = true
    let requestInFlight = false
    const options: PositionOptions = { enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 }
    if (!window.isSecureContext) {
      setLocationStatus('error')
      setLocationError('GPS sharing requires HTTPS. Use HTTPS or localhost and reload this trip.')
      return
    }
    if (!navigator.geolocation) {
      setLocationStatus('error')
      setLocationError('This browser does not support GPS location sharing.')
      return
    }
    const captureAndPublish = () => {
      if (!alive || requestInFlight) return
      if (!navigator.onLine) {
        setLocationStatus('error')
        setLocationError('Network unavailable. GPS sharing will retry automatically when the connection returns.')
        return
      }
      requestInFlight = true
      navigator.geolocation.getCurrentPosition((position) => {
        if (!alive) { requestInFlight = false; return }
        logGpsDiagnosticPosition(position) // GPS_DIAGNOSTIC
        const eventId = crypto.randomUUID()
        const initialPayload = buildLocationPayload(selectedTrip.id, position, {
          eventId,
          clockOffsetMs: gpsClockOffsetMs.current,
        })
        if (!initialPayload.ok) {
          requestInFlight = false
          setLocationStatus('error')
          setLocationError(initialPayload.error)
          return
        }

        const publishLocation = async (
          payload: typeof initialPayload.payload,
          retriedClockSkew: boolean,
        ) => {
          setLocationStatus('sending')
          logGpsDiagnosticOutgoing(payload, retriedClockSkew) // GPS_DIAGNOSTIC
          try {
            const { data, error } = await client.functions.invoke('update-location', {
              body: payload,
            })
            if (!alive) return
            if (error) {
              const parsedError = await parseFunctionError(error)
              if (!alive) return
              logGpsDiagnosticError(parsedError) // GPS_DIAGNOSTIC
              if (!retriedClockSkew && parsedError.code === 'gps_timestamp_invalid' && parsedError.serverTime) {
                const serverMs = Date.parse(parsedError.serverTime)
                if (Number.isFinite(serverMs)) {
                  gpsClockOffsetMs.current = serverMs - Date.now()
                  const calibrated = buildLocationPayload(selectedTrip.id, position, {
                    eventId,
                    clockOffsetMs: gpsClockOffsetMs.current,
                  })
                  if (calibrated.ok) {
                    await publishLocation(calibrated.payload, true)
                    return
                  }
                }
              }
              setLocationStatus('error')
              setLocationError(!navigator.onLine
                ? 'Network unavailable. GPS sharing will retry automatically when the connection returns.'
                : `GPS location could not be saved: ${parsedError.message}`)
              return
            }
            const location = data?.location
            if (typeof location?.recorded_at !== 'string') {
              setLocationStatus('error')
              setLocationError('GPS update was accepted without a server timestamp. The map will wait for a valid update.')
              return
            }
            setGpsByTrip((current) => ({
              ...current,
              [selectedTrip.id]: {
                latitude: position.coords.latitude,
                longitude: position.coords.longitude,
                accuracyM: position.coords.accuracy,
                recordedAt: location.recorded_at,
              },
            }))
            setLocationStatus('sent')
            setLocationError('')
          } catch (error: unknown) {
            if (!alive) return
            setLocationStatus('error')
            setLocationError(`GPS location could not be saved: ${error instanceof Error ? error.message : 'Unexpected network error'}`)
          }
        }

        void publishLocation(initialPayload.payload, false).finally(() => { requestInFlight = false })
      }, (error) => {
        requestInFlight = false
        if (!alive) return
        setLocationStatus('error')
        setLocationError(geolocationErrorMessage(error))
      }, options)
    }
    captureAndPublish()
    const timer = window.setInterval(captureAndPublish, 15_000)
    window.addEventListener('online', captureAndPublish)
    return () => {
      alive = false
      window.clearInterval(timer)
      window.removeEventListener('online', captureAndPublish)
    }
  }, [role, selectedTrip?.id, selectedTrip?.status])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 3600)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    const timer = window.setInterval(() => setFreshnessClock(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!supabase) return
    let alive = true
    void (async () => {
      try {
        const { data, error } = await supabase.from('institution_settings').select('name,location').eq('id', true).maybeSingle()
        if (!alive) return
        if (error) setDataError(`Institution settings could not be loaded: ${error.message}`)
        else if (data) {
          setInstitutionName(data.name)
          setInstitutionLocation(data.location)
        }
      } catch (error) {
        if (alive) setDataError(`Institution settings could not be loaded: ${error instanceof Error ? error.message : 'Unexpected error'}`)
      }
    })()
    return () => { alive = false }
  }, [])

  const activeTrips = useMemo(() => trips.filter((trip) => tripActiveStatus(trip.status)), [trips])
  const unreadCount = userNotifications.filter((item) => !item.read_at).length
  async function markNotificationRead(notification: UserNotification) {
    if (!supabase) return
    const readAt = new Date().toISOString()
    try {
      const { error } = await supabase.from('notifications').update({ read_at: readAt }).eq('id', notification.id)
      if (error) { setToast(`Notification could not be marked read: ${error.message}`); return }
      setUserNotifications((current) => current.map((item) => item.id === notification.id ? { ...item, read_at: readAt } : item))
    } catch (error) {
      setToast(`Notification could not be marked read: ${error instanceof Error ? error.message : 'Unexpected network error'}`)
    }
  }
  const recordAttendance = async (value: string, options: {
    verification?: 'qr' | 'manual'
    reason?: string
    eventType?: AttendanceType
    tripId?: string
    clientEventId?: string
    occurredAt?: string
  } = {}) => {
    const trip = trips.find((item) => item.id === (options.tripId ?? selectedTrip?.id))
    if (!trip) throw new Error('Select an assigned trip before recording attendance.')
    if (!isAttendanceEligibleStatus(trip.status)) {
      throw new Error('Attendance is available only for active or delayed trips.')
    }
    if (!supabase) throw new Error('Supabase is not configured.')
    const verification = options.verification ?? 'qr'
    const requestedEventType = options.eventType ?? eventType
    const clientEventId = options.clientEventId ?? crypto.randomUUID()
    const occurredAt = options.occurredAt ?? new Date().toISOString()
    let duplicate = false
    let confirmedEvent: { trip_id: string; student_id: string; event_type: AttendanceType; verification: 'qr' | 'manual' } | null = null
    try {
      const { data, error } = await supabase.functions.invoke('record-attendance', {
        body: { tripId: trip.id, studentQr: value, eventType: requestedEventType, verification, reason: options.reason, clientEventId, occurredAt },
      })
      if (error) throw error
      const event = data?.event
      if (!event || event.trip_id !== trip.id || typeof event.student_id !== 'string'
        || event.event_type !== requestedEventType || event.verification !== verification
        || typeof data?.duplicate !== 'boolean') {
        throw new Error('The server did not confirm the requested attendance event.')
      }
      duplicate = data?.duplicate === true
      confirmedEvent = event
    } catch (attendanceError) {
      const message = attendanceError instanceof Error ? attendanceError.message : 'Unexpected attendance error'
      const isNetworkFailure = !navigator.onLine || /fetch|network|failed to send|connection|timeout/i.test(message)
      if (isNetworkFailure && verification === 'qr' && userId) {
        const pendingEvent = { clientEventId, ownerId: userId, tripId: trip.id, studentIdentifier: value, eventType: requestedEventType, verification, reason: options.reason, occurredAt, queuedAt: new Date().toISOString() }
        await enqueueAttendance(pendingEvent)
        setPendingAttendance(await readAttendanceOutbox().then((items) => items.filter((item) => item.ownerId === userId)))
        setToast('Connection unavailable. QR attendance is queued on this device and marked pending sync.')
        return
      }
      throw new Error(message)
    }
    const recordedEvent = confirmedEvent
    if (recordedEvent) {
      setStudents((current) => current.map((student) => student.tripId === recordedEvent.trip_id && student.id === recordedEvent.student_id
        ? {
          ...student,
          boarded: student.boarded || recordedEvent.event_type === 'boarding' || recordedEvent.event_type === 'dropoff',
          dropped: student.dropped || recordedEvent.event_type === 'dropoff',
        }
        : student))
    }
    setToast(duplicate
      ? `Student ${requestedEventType === 'boarding' ? 'boarding' : 'drop-off'} was already recorded.`
      : `Student ${requestedEventType === 'boarding' ? 'boarding' : 'drop-off'} recorded.`)
    setDataRefresh((value) => value + 1)
  }

  async function startTrip() {
    if (!selectedTrip || !supabase) return
    const permissionRequest = role === 'driver' ? requestGpsPermission() : Promise.resolve('')
    try {
      const { error } = await supabase.functions.invoke('start-trip', { body: { tripId: selectedTrip.id } })
      if (error) { setToast(`Trip could not be started: ${error.message}`); return }
      setLocationError('')
      setLocationStatus(role === 'driver' ? 'sending' : 'idle')
      setToast('Trip started. GPS location is requested every 15 seconds while this trip is active.')
      void permissionRequest.then((message) => {
        if (!message) return
        setLocationStatus('error')
        setLocationError(message)
      })
      setDataRefresh((value) => value + 1)
    } catch (startError) {
      setToast(`Trip could not be started: ${startError instanceof Error ? startError.message : 'Unexpected network error'}`)
    }
  }

  const actions = (
    <>
      {role === 'driver' && selectedTrip?.status === 'scheduled' && <button className="primary-button compact" onClick={() => void startTrip()}><Navigation size={15} /> Start assigned trip</button>}
      {role === 'driver' && attendanceTripActive && <>
        <button className="primary-button compact" onClick={() => setScanOpen(true)}><QrCode size={15} /> Scan QR Code</button>
        <button className="secondary-button compact" onClick={() => setManualOpen(true)}>Mark Attendance Manually</button>
      </>}
      {(role === 'college_admin' || role === 'transport_manager') && <button className="secondary-button compact" onClick={() => setAssignOpen(true)}><Plus size={15} /> Assign trip</button>}
    </>
  )

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
        <div className="sidebar-brand"><span className="brand-period">SJCIT</span><button className="mobile-close icon-button" onClick={() => setMobileNav(false)} aria-label="Close navigation"><X size={17} /></button></div>
        <div className="workspace-switch"><span className="college-emblem">S</span><span><b>{institutionName}</b><small>{institutionLocation}</small></span><ChevronDown size={15} /></div>
        <div className="sidebar-label">WORKSPACE</div>
        <nav className="side-nav" aria-label="Main navigation">{visiblePages.map(({ id, label, icon: Icon }) => <button key={id} className={`nav-item ${page === id ? 'nav-active' : ''}`} onClick={() => { setPage(id); setMobileNav(false) }}><Icon size={17} strokeWidth={1.8} /><span>{label}</span>{id === 'trips' && activeTrips.length > 0 && <span className="nav-count">{activeTrips.length}</span>}</button>)}</nav>
        <div className="sidebar-bottom"><div className="help-row"><CircleHelp size={16} /><span>Support & system status</span><span className="status-good" /></div><div className="profile-row"><div className="avatar">{currentPerson.name.split(' ').map((part) => part[0]).slice(0, 2).join('')}</div><span className="profile-details"><b>{currentPerson.name}</b><small>{currentPerson.title}</small></span><button className="icon-button logout" onClick={onSignOut} aria-label="Sign out"><LogOut size={16} /></button></div></div>
      </aside>
      {mobileNav && <button className="nav-scrim" onClick={() => setMobileNav(false)} aria-label="Close navigation" />}
      <main className="main-area">
        {authError && <div className="error-banner">{authError}</div>}
        <header className="topbar"><button className="mobile-menu icon-button" onClick={() => setMobileNav(true)} aria-label="Open navigation"><Menu size={19} /></button><div className="breadcrumb"><span>SJCIT</span><span>/</span><b>{pages.find((item) => item.id === page)?.label}</b></div><div className="topbar-right"><span className={`connection-chip connection-${realtimeStatus}`}><span />{realtimeStatus === 'connected' ? 'LIVE UPDATES' : 'RECONNECTING'}</span><button className="inbox-trigger" aria-label={`${unreadCount} unread notifications`} aria-expanded={inboxOpen} onClick={() => setInboxOpen((open) => !open)}><Bell size={16} />{unreadCount > 0 && <i>{unreadCount}</i>}</button><span className="top-date"><CalendarDays size={15} />{new Intl.DateTimeFormat('en', { weekday: 'short', day: 'numeric', month: 'short', timeZone: INSTITUTION_TIME_ZONE }).format(new Date())}</span><span className="avatar top-avatar" aria-label={`Signed in as ${currentPerson.name}`}>{currentPerson.name.split(' ').map((part) => part[0]).slice(0, 2).join('')}</span></div></header>
        {inboxOpen && <NotificationInbox items={userNotifications} onRead={(notification) => void markNotificationRead(notification)} onClose={() => setInboxOpen(false)} />}
        <div className="content-area">
          {dataError && <div className="error-banner"><AlertTriangle size={16} /> Could not load transport data: {dataError}</div>}
          {pendingAttendance.length > 0 && <div className="sync-banner"><Radio size={15} /><span><b>{pendingAttendance.length} attendance event{pendingAttendance.length === 1 ? '' : 's'} awaiting sync</b><small>{syncingAttendance ? 'Retrying securely…' : 'Original event times are preserved. Sync resumes when online.'}</small></span><span className="sync-pill">{syncingAttendance ? 'SYNCING' : 'PENDING'}</span></div>}
          {loading ? <div className="content-loading"><span className="loader" />Loading authorized trip data…</div> : <>
            {page === 'overview' && <Overview role={role} trips={trips} students={students} accountStudents={accountStudents} transportAssignments={transportAssignments} selectedTrip={selectedTrip} gps={gps} mapVehicles={mapVehicles} lateAlerts={lateAlerts} now={freshnessClock} onSelectTrip={setSelectedTripId} onShowTrips={() => setPage('trips')} actions={actions} locationStatus={locationStatus} locationError={locationError} onStartTrip={() => void startTrip()} onScan={() => setScanOpen(true)} />}
            {page === 'trips' && <TripsPage role={role} trips={trips} selectedTrip={selectedTrip} gps={gps} mapVehicles={mapVehicles} now={freshnessClock} locationError={locationError} onSelect={setSelectedTripId} onStartTrip={() => void startTrip()} locationStatus={locationStatus} onAssign={() => setAssignOpen(true)} onIncident={() => setIncidentOpen(true)} onFinish={async () => {
              if (!selectedTrip) return
              if (!supabase) return
              try {
                const { error } = await supabase.functions.invoke('finish-trip', { body: { tripId: selectedTrip.id } })
                if (error) setToast(`Trip could not be completed: ${error.message}`)
                else { setToast('Trip completed and recorded.'); setDataRefresh((value) => value + 1) }
              } catch (finishError) {
                setToast(`Trip could not be completed: ${finishError instanceof Error ? finishError.message : 'Unexpected network error'}`)
              }
            }} />}
            {page === 'attendance' && <AttendancePage role={role} students={selectedTripStudents} selectedTrip={selectedTrip} eventType={eventType} setEventType={setEventType} onScan={() => setScanOpen(true)} onManual={() => setManualOpen(true)} />}
            {page === 'fleet' && <FleetPage role={role} trips={trips} onTrips={() => setPage('trips')} />}
            {page === 'reports' && <ReportsPage role={role} trips={trips} lateAlerts={lateAlerts} outcomeTrend={tripOutcomeTrend} checkingDelays={checkingDelays} refreshKey={dataRefresh} onCheckDelays={async () => {
              setCheckingDelays(true)
              try {
                if (!supabase) throw new Error('Supabase is not configured.')
                const { data, error } = await supabase.functions.invoke('check-trip-delays', { body: {} })
                if (error) setToast(`Delay processing failed: ${error.message}`)
                else {
                  setToast(`${data.processed} active trip${data.processed === 1 ? '' : 's'} processed; ${data.notificationsDelivered} HOD notification${data.notificationsDelivered === 1 ? '' : 's'} delivered, ${data.notificationFailures} awaiting retry.`)
                  setDataRefresh((value) => value + 1)
                }
              } catch (processingError) {
                setToast(`Delay processing failed: ${processingError instanceof Error ? processingError.message : 'Unexpected network error'}`)
              } finally {
                setCheckingDelays(false)
              }
            }} />}
            {page === 'admin' && role === 'college_admin' && <AdminWorkspace onMessage={(message) => setToast(message)} />}
          </>}
        </div>
      </main>
      {scanOpen && <QRScanner onScan={recordAttendance} onClose={() => setScanOpen(false)} />}
      {manualOpen && selectedTrip && attendanceTripActive && <ManualAttendanceDialog trip={selectedTrip} students={selectedTripStudents} onClose={() => setManualOpen(false)} onSubmit={async (request: ManualAttendanceRequest) => {
        await recordAttendance(request.studentId, {
          tripId: request.tripId,
          eventType: request.eventType,
          verification: 'manual',
          reason: request.reason,
          clientEventId: request.clientEventId,
          occurredAt: request.occurredAt,
        })
        setManualOpen(false)
      }} />}
      {incidentOpen && selectedTrip && <IncidentDialog tripId={selectedTrip.id} onClose={() => setIncidentOpen(false)} onSubmit={async (incidentType, description, clientEventId) => {
        if (!supabase) throw new Error('Supabase is not configured.')
        const { data, error } = await supabase.functions.invoke('report-incident', { body: { tripId: selectedTrip.id, incidentType, description, clientEventId } })
        if (error) throw new Error(error.message)
        if (typeof data?.incidentId !== 'string') throw new Error('Incident response did not include a valid incident ID.')
        setIncidentOpen(false)
        setToast('Incident reported. SJCIT transport staff have been notified.')
        setDataRefresh((value) => value + 1)
      }} />}
      {assignOpen && <TripAssignmentDialog onClose={() => setAssignOpen(false)} onCreated={() => {
        setAssignOpen(false)
        setToast('Trip assigned successfully.')
        setDataRefresh((value) => value + 1)
      }} />}
      {toast && <div className="toast"><Check size={16} />{toast}<button onClick={() => setToast('')} aria-label="Dismiss"><X size={15} /></button></div>}
    </div>
  )
}

function IncidentDialog({ tripId, onClose, onSubmit }: { tripId: string; onClose: () => void; onSubmit: (incidentType: string, description: string, clientEventId: string) => Promise<void> }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [clientEventId] = useState(() => crypto.randomUUID())
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    setSaving(true); setError('')
    try { await onSubmit(String(data.get('incidentType')), String(data.get('description')), clientEventId) }
    catch (submitError) { setError(submitError instanceof Error ? submitError.message : 'Incident could not be reported.'); setSaving(false) }
  }
  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="scanner-dialog" role="dialog" aria-modal="true" aria-labelledby="incident-title"><div className="dialog-heading"><div><span className="eyebrow">SJCIT · TRIP {tripId.slice(0, 8)}</span><h2 id="incident-title">Report a trip incident</h2></div><button className="icon-button" onClick={onClose} aria-label="Close incident form"><X size={18} /></button></div><p className="manual-intro">A report changes the trip state and notifies verified guardians. Transport staff can assign a replacement vehicle.</p><form className="auth-form" onSubmit={(event) => void submit(event)}><label>Incident type<select name="incidentType" required><option value="breakdown">Vehicle breakdown</option><option value="delay">Significant delay</option><option value="safety">Safety concern</option><option value="other">Other</option></select></label><label>Description<textarea name="description" minLength={8} required rows={4} placeholder="Describe what happened and current passenger status" /></label>{error && <div className="error-banner">{error}</div>}<div className="manual-actions"><button type="button" className="secondary-button compact" onClick={onClose}>Cancel</button><button className="primary-button compact" disabled={saving}>{saving ? 'Reporting…' : 'Submit incident'} <AlertTriangle size={14} /></button></div></form></section></div>
}

function TripAssignmentDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (tripId: string) => void }) {
  const [routes, setRoutes] = useState<{ id: string; name: string }[]>([])
  const [vehicles, setVehicles] = useState<{ id: string; name: string; capacity: number }[]>([])
  const [drivers, setDrivers] = useState<{ id: string; name: string }[]>([])
  const [students, setStudents] = useState<{ id: string; name: string; number: string }[]>([])
  const [routeId, setRouteId] = useState('')
  const [vehicleId, setVehicleId] = useState('')
  const [driverId, setDriverId] = useState('')
  const [studentIds, setStudentIds] = useState<string[]>([])
  const [direction, setDirection] = useState<'morning' | 'evening'>('morning')
  const [scheduledAt, setScheduledAt] = useState(() => formatDateTimeLocalInZone(new Date(Date.now() + 20 * 60_000)))
  const [expectedArrivalAt, setExpectedArrivalAt] = useState(() => formatDateTimeLocalInZone(new Date(Date.now() + 65 * 60_000)))
  const [loading, setLoading] = useState(true)
  const [loadingEligibleStudents, setLoadingEligibleStudents] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const client = supabase
    if (!client) return
    let alive = true
    const loadOptions = async () => {
      const [routeResult, vehicleResult, driverResult] = await Promise.all([
        client.from('routes').select('id,name').eq('active', true).order('name'),
        client.from('vehicles').select('id,display_name,registration,capacity').eq('active', true).order('display_name'),
        client.from('profiles').select('id,full_name').eq('role', 'driver').eq('active', true).order('full_name'),
      ])
      const firstError = routeResult.error ?? vehicleResult.error ?? driverResult.error
      if (alive) {
        if (firstError) setError(firstError.message)
        setRoutes(routeResult.data ?? [])
        setVehicles((vehicleResult.data ?? []).map((item) => ({ id: item.id, name: `${item.display_name} · ${item.registration}`, capacity: item.capacity })))
        setDrivers((driverResult.data ?? []).map((item) => ({ id: item.id, name: item.full_name })))
        setLoading(false)
      }
    }
    void loadOptions()
    return () => { alive = false }
  }, [])

  useEffect(() => {
    const client = supabase
    const scheduledDate = scheduledAt.slice(0, 10)
    if (!client || !routeId || !vehicleId) {
      setStudents([])
      setStudentIds([])
      setLoadingEligibleStudents(false)
      return
    }
    let alive = true
    setStudents([])
    setStudentIds([])
    setLoadingEligibleStudents(true)
    setError('')
    void (async () => {
      try {
        const { data: assignments, error: assignmentError } = await client.from('student_transport_assignments')
          .select('student_id')
          .eq('route_id', routeId)
          .eq('vehicle_id', vehicleId)
          .eq('active', true)
          .lte('effective_from', scheduledDate)
          .or(`effective_to.is.null,effective_to.gte.${scheduledDate}`)
          .limit(1000)
        if (assignmentError) throw assignmentError
        const studentIds = [...new Set((assignments ?? []).map((assignment) => assignment.student_id))]
        if (!studentIds.length) {
          if (alive) setStudents([])
          return
        }
        const { data: matchedStudents, error: studentsError } = await client.from('students')
          .select('id,full_name,student_number')
          .in('id', studentIds)
          .eq('active', true)
          .order('full_name')
        if (studentsError) throw studentsError
        if (alive) setStudents((matchedStudents ?? []).map((student) => ({ id: student.id, name: student.full_name, number: student.student_number })))
      } catch (loadError) {
        if (alive) setError(`Could not load students assigned to this route and vehicle: ${loadError instanceof Error ? loadError.message : 'Unexpected error'}`)
      } finally {
        if (alive) setLoadingEligibleStudents(false)
      }
    })()
    return () => { alive = false }
  }, [routeId, vehicleId, scheduledAt])

  const selectedVehicle = vehicles.find((vehicle) => vehicle.id === vehicleId)
  const canSubmit = routeId && vehicleId && driverId && studentIds.length > 0 && scheduledAt
    && !loadingEligibleStudents && studentIds.every((studentId) => students.some((student) => student.id === studentId))
    && (!selectedVehicle || studentIds.length <= selectedVehicle.capacity)
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSubmit || saving) return
    setError('')
    const scheduled = dateTimeLocalInZoneToUtc(scheduledAt)
    const expectedArrival = expectedArrivalAt ? dateTimeLocalInZoneToUtc(expectedArrivalAt) : null
    if (!scheduled || (expectedArrivalAt && !expectedArrival)) {
      setError('Enter valid trip times in the institution time zone (Asia/Kolkata).')
      return
    }
    setSaving(true)
    try {
      if (!supabase) throw new Error('Supabase is not configured.')
      const { data, error: invokeError } = await supabase.functions.invoke('create-trip', {
        body: { routeId, vehicleId, driverUserId: driverId, direction, scheduledAt: scheduled, expectedArrivalAt: expectedArrival, studentIds },
      })
      if (invokeError) throw new Error(invokeError.message)
      if (typeof data?.tripId !== 'string') throw new Error('Trip response did not include a valid trip ID.')
      onCreated(data.tripId)
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Trip could not be assigned.')
    } finally {
      setSaving(false)
    }
  }

  return <div className="modal-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}><section className="assignment-dialog" role="dialog" aria-modal="true" aria-labelledby="assignment-title"><div className="dialog-heading"><div><span className="eyebrow">SJCIT · TRIP PLANNING</span><h2 id="assignment-title">Assign a journey</h2></div><button className="icon-button" onClick={onClose} aria-label="Close assignment"><X size={18} /></button></div>{loading ? <div className="content-loading"><span className="loader" />Loading assignable records…</div> : <form onSubmit={(event) => void submit(event)} className="assignment-form"><div className="assignment-fields"><label>Direction<select value={direction} onChange={(event) => setDirection(event.target.value as 'morning' | 'evening')}><option value="morning">Morning inbound</option><option value="evening">Evening return</option></select></label><label>Departure time<input type="datetime-local" value={scheduledAt} onChange={(event) => setScheduledAt(event.target.value)} required /></label><label>Scheduled arrival<input type="datetime-local" value={expectedArrivalAt} onChange={(event) => setExpectedArrivalAt(event.target.value)} min={scheduledAt} /></label><label>Route<select value={routeId} onChange={(event) => setRouteId(event.target.value)} required><option value="">Choose route</option>{routes.map((route) => <option key={route.id} value={route.id}>{route.name}</option>)}</select></label><label>Vehicle<select value={vehicleId} onChange={(event) => setVehicleId(event.target.value)} required><option value="">Choose vehicle</option>{vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.name} · {vehicle.capacity} seats</option>)}</select></label><label className="field-wide">Driver<select value={driverId} onChange={(event) => setDriverId(event.target.value)} required><option value="">Choose assigned driver</option>{drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name}</option>)}</select></label></div><div className="passenger-picker"><div className="passenger-picker-heading"><span><b>Passenger list</b><small>Active route and vehicle assignments for this trip date only.</small></span><span>{studentIds.length}{selectedVehicle ? ` / ${selectedVehicle.capacity}` : ''}</span></div><div className="passenger-options">{loadingEligibleStudents ? <div className="content-loading"><span className="loader" />Checking transport assignments…</div> : students.map((student) => <label key={student.id} className="passenger-option"><input type="checkbox" checked={studentIds.includes(student.id)} onChange={(event) => setStudentIds((current) => event.target.checked ? [...current, student.id] : current.filter((id) => id !== student.id))} /><span><b>{student.name}</b><small>{student.number}</small></span></label>)}{!loadingEligibleStudents && students.length === 0 && <EmptyState title="No matching students" detail="Choose a route and vehicle with active student assignments for the selected trip date." />}</div></div><small className="form-note">Trip schedule inputs use Asia/Kolkata. Students still require a configured pickup stop, timetable, and stop coordinates for delay detection.</small>{error && <div className="error-banner"><AlertTriangle size={15} />{error}</div>}{selectedVehicle && studentIds.length > selectedVehicle.capacity && <div className="error-banner"><AlertTriangle size={15} />Passenger count exceeds this vehicle's seating capacity.</div>}<div className="assignment-footer"><span><ShieldCheck size={14} /> Capacity is validated again on the server.</span><button type="button" className="secondary-button compact" onClick={onClose}>Cancel</button><button type="submit" className="primary-button compact" disabled={!canSubmit || saving}>{saving ? 'Assigning…' : 'Assign trip'} <ArrowRight size={14} /></button></div></form>}</section></div>
}

function PageTitle({ eyebrow, title, subtitle, actions }: { eyebrow: string; title: string; subtitle: string; actions?: import('react').ReactNode }) {
  return <div className="page-title"><div><span className="eyebrow">{eyebrow}</span><h1>{title}</h1><p>{subtitle}</p></div><div className="title-actions">{actions}</div></div>
}

function Overview({ role, trips, students, accountStudents, transportAssignments, selectedTrip, gps, mapVehicles, lateAlerts, now, onSelectTrip, onShowTrips, actions, locationStatus, locationError, onStartTrip, onScan }: {
  role: AppRole; trips: TransportTrip[]; students: StudentRecord[]; accountStudents: Omit<StudentRecord, 'tripId' | 'boarded' | 'dropped'>[]; transportAssignments: StudentTransportAssignment[]; selectedTrip: TransportTrip | null; gps: GpsPoint | null; mapVehicles: MapVehicle[]; lateAlerts: LateStudentAlert[]; now: number; onSelectTrip: (id: string) => void; onShowTrips: () => void; actions: React.ReactNode; locationStatus: string; locationError: string; onStartTrip: () => void; onScan: () => void
}) {
  const active = trips.filter((trip) => tripActiveStatus(trip.status))
  const boardings = trips.reduce((sum, trip) => sum + trip.boardedCount, 0)
  const morningGreeting = role === 'parent' ? 'Your family, in view.' : role === 'driver' ? 'Ready for the road?' : role === 'student' ? 'Your ride, at a glance.' : role === 'hod' ? 'Department transport.' : 'Good morning, team.'
  const weekday = new Intl.DateTimeFormat('en', { weekday: 'long', timeZone: INSTITUTION_TIME_ZONE }).format(new Date()).toUpperCase()
  const hasLiveGps = mapVehicles.some(({ point }) => {
    const age = now - new Date(point.recordedAt).getTime()
    return age >= 0 && age <= 120_000
  })
  const linkedChildren = accountStudents.map((child) => {
    const childTrips = students.filter((record) => record.id === child.id)
      .map((record) => trips.find((trip) => trip.id === record.tripId))
      .filter((trip): trip is TransportTrip => Boolean(trip))
      .sort((first, second) => Number(tripActiveStatus(second.status)) - Number(tripActiveStatus(first.status)))
    return {
      child,
      assignment: transportAssignments.find((item) => item.student_id === child.id) ?? null,
      trip: childTrips[0] ?? null,
      boarded: students.some((record) => record.id === child.id && childTrips[0]?.id === record.tripId && record.boarded),
      dropped: students.some((record) => record.id === child.id && childTrips[0]?.id === record.tripId && record.dropped),
    }
  })

  return <>
    <PageTitle eyebrow={`${weekday} · TRANSPORT CONTROL`} title={morningGreeting} subtitle={role === 'parent' || role === 'student' ? 'Transport status and confirmed journey events.' : 'Here is the transport picture for today.'} actions={actions} />
    <div className="metric-grid">
      <MetricCard icon={<Radio size={17} />} label="Active trips" value={String(active.length).padStart(2, '0')} caption={active.length ? 'Location monitoring on' : 'No active vehicles'} tint="mint" />
      <MetricCard icon={<Users size={17} />} label="Boardings logged" value={String(boardings).padStart(2, '0')} caption={`${students.filter((student) => student.boarded).length} shown in this view`} tint="coral" />
      <MetricCard icon={<Clock3 size={17} />} label="On-time arrivals" value="—" caption="Not enough verified trip history" tint="yellow" />
      <MetricCard icon={<AlertTriangle size={17} />} label="Needs attention" value={String(lateAlerts.filter((alert) => ['pickup_missed', 'predicted_arrival_delay', 'confirmed_late_arrival', 'detection_unavailable'].includes(alert.status)).length + trips.filter((trip) => trip.status === 'incident').length).padStart(2, '0')} caption="Student delay alerts and unresolved incidents" tint="blue" />
    </div>

    {(role === 'parent' || role === 'student') && <section className="family-list" aria-label="Linked student transport"><div className="family-list-heading"><span className="eyebrow">SJCIT LINKED STUDENTS</span><b>{linkedChildren.length ? `${linkedChildren.length} child${linkedChildren.length === 1 ? '' : 'ren'} linked` : 'No verified student links'}</b></div>{linkedChildren.length ? linkedChildren.map(({ child, assignment, trip, boarded, dropped }) => <article className="family-strip" key={child.id}><span className="family-icon"><BusFront size={19} /></span><div><span className="eyebrow">{child.studentNumber} · {child.department}</span><b>{child.fullName}</b><small>{assignment ? `Default route: ${assignment.route}${assignment.stop ? ` · ${assignment.stop}` : ''}${assignment.vehicle ? ` · ${assignment.vehicle}` : ''}` : 'No default route assignment'}</small><small>{trip ? `${trip.direction === 'morning' ? 'Morning' : 'Evening'} trip · ${trip.route} · ${trip.vehicle} · ${trip.status === 'active' || trip.status === 'delayed' ? `GPS ${selectedTrip?.id === trip.id && gps ? `updated ${relativeTime(gps.recordedAt)}` : 'select this trip to view GPS'}` : 'Not active'}` : 'No trip assigned for this journey'}</small>{trip && <small>Boarding: {boarded ? 'confirmed' : 'not confirmed'} · Drop-off: {dropped ? 'confirmed' : 'not confirmed'}</small>}</div>{trip && <button className="secondary-button compact" onClick={() => onSelectTrip(trip.id)}>View trip</button>}{role === 'student' && <div className="qr-token"><QRCodeSVG value={child.id} size={54} /><small>Transport QR</small></div>}</article>) : <div className="family-empty">Guardian access appears after SJCIT administration verifies the parent-to-student relationship.</div>}</section>}

    <div className="overview-grid">
      <section className="panel trip-panel"><div className="panel-header"><div><span className="eyebrow">RECENT & ACTIVE TRIPS</span><h2>Trip activity</h2></div><button className="quiet-link" onClick={onShowTrips}>All trips <ArrowRight size={14} /></button></div>
        {trips.length === 0 ? <EmptyState title="No trips to show" detail="Trips assigned to your account will appear here." /> : <div className="trip-list">{trips.slice(0, 4).map((trip) => <button key={trip.id} className={`trip-row ${selectedTrip?.id === trip.id ? 'trip-row-selected' : ''}`} onClick={() => onSelectTrip(trip.id)}><span className={`trip-glyph ${trip.direction}`}><BusFront size={17} /></span><span className="trip-main"><b>{trip.route}</b><small>{trip.direction === 'morning' ? 'Morning inbound' : 'Evening return'} · {trip.vehicle}</small></span><span className="trip-time">{formatInstitutionTime(trip.scheduledAt)}</span><StatusBadge status={trip.status} /></button>)}</div>}
        {selectedTrip && <div className="selected-trip-summary"><div><span className="eyebrow">SELECTED VEHICLE</span><b>{selectedTrip.vehicle}</b><small>{selectedTrip.driver} · {selectedTrip.boardedCount} / {selectedTrip.passengerCount} boarded</small></div>{role === 'driver' && (selectedTrip.status === 'scheduled' ? <button className="primary-button compact" onClick={onStartTrip}><Navigation size={14} /> Start</button> : (selectedTrip.status === 'active' || selectedTrip.status === 'delayed') ? <button className="secondary-button compact" onClick={onScan}><QrCode size={14} /> Scan</button> : <span className="status-badge status-incident">Await replacement</span>)}</div>}
      </section>

      <section className="panel map-panel"><div className="panel-header"><div><span className="eyebrow">LIVE VEHICLE LOCATIONS</span><h2>Active college vans</h2></div><span className={hasLiveGps ? 'live-label' : 'stale-label'}><span />{mapVehicles.length} VAN LOCATION{mapVehicles.length === 1 ? '' : 'S'} · {hasLiveGps ? 'LIVE GPS' : 'STALE / WAITING'}</span></div>
        <Suspense fallback={<div className="map-frame map-loading">Loading map…</div>}><TransportMap vehicles={mapVehicles} now={now} /></Suspense>
        <div className="map-meta"><span><BusFront size={15} /><b>{selectedTrip?.vehicle ?? 'Select a van marker for trip details'}</b></span><span><Clock3 size={15} />{gps ? `Updated ${relativeTime(gps.recordedAt)}` : 'No location for selected trip'}</span>{role === 'driver' && <span className={`gps-status gps-${locationStatus}`}><span />{locationStatus === 'sent' ? 'GPS active' : locationStatus === 'error' ? 'GPS unavailable' : locationStatus === 'sending' ? 'Sending location' : 'GPS awaiting permission'}</span>}</div>
        {role === 'driver' && locationError && <div className="gps-alert" role="alert">{locationError}</div>}
      </section>
    </div>
    <div className="lower-grid"><section className="panel attendance-panel"><div className="panel-header"><div><span className="eyebrow">PASSENGER STATUS</span><h2>Boarding progress</h2></div><span className="panel-count">{selectedTrip ? `${selectedTrip.boardedCount} / ${selectedTrip.passengerCount}` : '—'}</span></div><div className="progress-track"><span style={{ width: `${selectedTrip?.passengerCount ? Math.min(100, selectedTrip.boardedCount / selectedTrip.passengerCount * 100) : 0}%` }} /></div><div className="student-mini-list">{students.slice(0, 3).map((student) => <div key={student.id} className="student-mini"><span className="student-initial">{student.fullName[0]}</span><span><b>{student.fullName}</b><small>{student.studentNumber} · {student.department}</small></span><span className={student.boarded ? 'attendance-confirmed' : 'attendance-pending'}>{student.boarded ? <><Check size={13} /> Boarded</> : <><Clock3 size={13} /> Pending</>}</span></div>)}</div></section>
      <section className="panel notices-panel"><div className="panel-header"><div><span className="eyebrow">SJCIT SERVICE HEALTH</span><h2>Operations notes</h2></div><Activity size={17} className="muted-icon" /></div><div className="notice-item"><span className="notice-mark notice-ok"><Check size={14} /></span><span><b>Attendance record integrity</b><small>Events are deduplicated per trip and student.</small></span></div><div className="notice-item"><span className="notice-mark notice-warn"><AlertTriangle size={14} /></span><span><b>Location is an estimate</b><small>GPS does not confirm individual student arrival.</small></span></div></section></div>
  </>
}

function MetricCard({ icon, label, value, caption, tint }: { icon: import('react').ReactNode; label: string; value: string; caption: string; tint: string }) {
  return <div className={`metric-card tint-${tint}`}><span className="metric-icon">{icon}</span><span className="metric-label">{label}</span><strong>{value}</strong><small>{caption}</small></div>
}

function TripsPage({ role, trips, selectedTrip, gps, mapVehicles, now, locationError, onSelect, onStartTrip, locationStatus, onAssign, onIncident, onFinish }: {
  role: AppRole; trips: TransportTrip[]; selectedTrip: TransportTrip | null; gps: GpsPoint | null; mapVehicles: MapVehicle[]; now: number; locationError: string; onSelect: (id: string) => void; onStartTrip: () => void; locationStatus: string; onAssign: () => void; onIncident: () => void; onFinish: () => void
}) {
  const isStaffRole = role === 'college_admin' || role === 'transport_manager'
  return <><PageTitle eyebrow="JOURNEY MONITORING" title="Live trips" subtitle="Trip status, vehicle assignment, and location freshness." actions={<>{isStaffRole && <button className="secondary-button compact" onClick={onAssign}><Plus size={15} /> Assign trip</button>}{role === 'driver' && selectedTrip?.status === 'scheduled' && <button className="primary-button compact" onClick={onStartTrip}><Navigation size={15} /> Start assigned trip</button>}{(role === 'driver' || isStaffRole) && selectedTrip && tripActiveStatus(selectedTrip.status) && selectedTrip.status !== 'incident' && <><button className="secondary-button compact" onClick={onIncident}><AlertTriangle size={14} /> Report incident</button><button className="secondary-button compact" onClick={onFinish}><Check size={15} /> End trip</button></>}{selectedTrip?.status === 'incident' && <span className="status-badge status-incident">Incident open · GPS retained</span>}</>} />
    <div className="trip-layout"><section className="panel trip-table-panel"><div className="panel-header"><div><span className="eyebrow">ASSIGNED JOURNEYS</span><h2>{trips.length} trips</h2></div><span className="table-period">Recent + active <ChevronDown size={14} /></span></div>{trips.length ? <div className="trip-table-wrap"><table className="data-table"><thead><tr><th>ROUTE / DIRECTION</th><th>VEHICLE</th><th>DRIVER</th><th>BOARDING</th><th>STATUS</th></tr></thead><tbody>{trips.map((trip) => <tr key={trip.id} className={selectedTrip?.id === trip.id ? 'table-row-active' : ''} onClick={() => onSelect(trip.id)}><td><b>{trip.route}</b><small>{trip.direction} · {formatInstitutionTime(trip.scheduledAt)}</small></td><td>{trip.vehicle}</td><td>{trip.driver}</td><td>{trip.boardedCount} / {trip.passengerCount}</td><td><StatusBadge status={trip.status} /></td></tr>)}</tbody></table></div> : <EmptyState title="No assigned trips" detail="There are no journeys visible for your account today." />}</section>
      <section className="panel trip-detail-panel"><div className="panel-header"><div><span className="eyebrow">ACTIVE VAN LOCATIONS</span><h2>{selectedTrip?.route ?? 'Live map'}</h2></div>{selectedTrip && <StatusBadge status={selectedTrip.status} />}</div>{selectedTrip ? <><Suspense fallback={<div className="map-frame map-loading">Loading map…</div>}><TransportMap vehicles={mapVehicles} now={now} /></Suspense><div className="detail-facts"><span><small>VEHICLE</small><b>{selectedTrip.vehicle}</b></span><span><small>DRIVER</small><b>{selectedTrip.driver}</b></span><span><small>PASSENGERS</small><b>{selectedTrip.boardedCount} / {selectedTrip.passengerCount}</b></span></div><div className="gps-freshness"><span className={gps ? 'fresh-point' : 'stale-point'} /><span><b>{gps ? 'Location update available' : 'Waiting for first location update'}</b><small>{gps ? `${formatInstitutionTime(gps.recordedAt)} · accuracy ${Math.round(gps.accuracyM ?? 0)}m` : 'Last known location will appear when the driver shares GPS.'}</small></span>{role === 'driver' && <small>{locationStatus}</small>}</div>{role === 'driver' && locationError && <div className="gps-alert" role="alert">{locationError}</div>}</> : <EmptyState title="Select a trip" detail="Choose a journey from the list to see its current state." />}</section></div>
  </>
}

function AttendancePage({ role, students, selectedTrip, eventType, setEventType, onScan, onManual }: {
  role: AppRole; students: StudentRecord[]; selectedTrip: TransportTrip | null; eventType: 'boarding' | 'dropoff'; setEventType: (value: 'boarding' | 'dropoff') => void; onScan: () => void; onManual: () => void
}) {
  const canRecord = role === 'driver' || role === 'transport_manager' || role === 'college_admin'
  const attendanceEnabled = Boolean(selectedTrip && isAttendanceEligibleStatus(selectedTrip.status))
  return <><PageTitle eyebrow="SJCIT · INDIVIDUAL TRANSPORT RECORDS" title="Attendance" subtitle="Boarding and drop-off confirmations belong to a specific trip." />
    {canRecord && <div className="attendance-method-options">
      <button className="attendance-method-button primary-button" onClick={onScan} disabled={!attendanceEnabled}><QrCode size={22} /><span><strong>Scan QR Code</strong><small>Verify a passenger using their assigned QR</small></span></button>
      <button className="attendance-method-button secondary-button" onClick={onManual} disabled={!attendanceEnabled}><Users size={22} /><span><strong>Mark Attendance Manually</strong><small>Search this trip’s passenger list by name or USN</small></span></button>
    </div>}
    {canRecord && <div className="attendance-controls"><div className="segmented"><button className={eventType === 'boarding' ? 'segment-active' : ''} onClick={() => setEventType('boarding')}><ArrowUpRight size={15} /> Boarding</button><button className={eventType === 'dropoff' ? 'segment-active' : ''} onClick={() => setEventType('dropoff')}><ArrowDownToLine size={15} /> Drop-off</button></div><span className="selected-context">Trip: <b>{selectedTrip?.route ?? 'No selected trip'}</b> · {selectedTrip?.vehicle ?? '—'}</span>{attendanceEnabled ? <span className="attendance-rule"><ShieldCheck size={15} /> Both methods use server-side trip and passenger validation</span> : <span className="attendance-rule" role="status">Attendance is available only for active or delayed trips.</span>}</div>}
    <section className="panel attendance-table-panel"><div className="panel-header"><div><span className="eyebrow">{selectedTrip?.direction.toUpperCase() ?? 'TRIP'} PASSENGERS</span><h2>{students.length} student records</h2></div><span className="panel-count">{students.filter((student) => student.boarded).length} boarded</span></div>{students.length ? <div className="trip-table-wrap"><table className="data-table attendance-table"><thead><tr><th>STUDENT</th><th>DEPARTMENT</th><th>BOARDING</th><th>DROP-OFF</th><th>QR</th></tr></thead><tbody>{students.map((student) => <tr key={student.id}><td><div className="table-person"><span className="student-initial">{student.fullName[0]}</span><span><b>{student.fullName}</b><small>{student.studentNumber}</small></span></div></td><td>{student.department}</td><td><span className={student.boarded ? 'attendance-confirmed' : 'attendance-pending'}>{student.boarded ? <><Check size={13} /> Boarded</> : <><Clock3 size={13} /> Not yet boarded</>}</span></td><td><span className={student.dropped ? 'attendance-confirmed' : 'attendance-pending'}>{student.dropped ? <><Check size={13} /> Dropped off</> : <><Clock3 size={13} /> Pending</>}</span></td><td><button className="qr-mini" onClick={() => navigator.clipboard?.writeText(student.id)} title="Copy student QR identifier"><QrCode size={16} /></button></td></tr>)}</tbody></table></div> : <EmptyState title="No passenger records" detail="Passenger and attendance information will appear when trips are assigned." />}</section>
    <p className="privacy-note"><ShieldCheck size={15} /> QR values identify a student only to the trip-validation function; they do not grant access to student records.</p>
  </>
}

function FleetPage({ role, trips, onTrips }: { role: AppRole; trips: TransportTrip[]; onTrips: () => void }) {
  const vehicles = [...new Map(trips.map((trip) => [trip.vehicle, trip])).values()]
  return <><PageTitle eyebrow="VEHICLES & ROUTES" title="Fleet overview" subtitle="Operational assignments are trip-specific; vehicle history stays attached to each journey." actions={(role === 'college_admin' || role === 'transport_manager') && <button className="primary-button compact" onClick={onTrips}><Plus size={15} /> Manage assignments</button>} />
    <div className="fleet-stats"><MetricCard icon={<BusFront size={17} />} label="Vehicles in view" value={String(vehicles.length).padStart(2, '0')} caption="Vehicles referenced by visible trips" tint="mint" /><MetricCard icon={<MapPinned size={17} />} label="Routes" value={String(new Set(trips.map((trip) => trip.route)).size).padStart(2, '0')} caption="Distinct route assignments" tint="coral" /><MetricCard icon={<Users size={17} />} label="Passenger seats" value={String(trips.reduce((sum, trip) => sum + trip.passengerCount, 0))} caption="Across visible trip records" tint="yellow" /></div>
    <section className="panel fleet-panel"><div className="panel-header"><div><span className="eyebrow">SJCIT ASSIGNED VEHICLES</span><h2>Vehicle status</h2></div><span className="table-period">Database records</span></div>{vehicles.length ? <div className="vehicle-grid">{vehicles.map((trip) => <article className="vehicle-card" key={trip.id}><div className="vehicle-card-top"><span className="vehicle-icon"><BusFront size={19} /></span><StatusBadge status={trip.status} /></div><span className="eyebrow">{trip.vehicle}</span><h3>{trip.route}</h3><p>{trip.driver}</p><div className="vehicle-capacity"><span><Users size={14} /> {trip.boardedCount} / {trip.passengerCount} boarded</span><span>{trip.direction} run</span></div><div className="progress-track"><span style={{ width: `${trip.passengerCount ? trip.boardedCount / trip.passengerCount * 100 : 0}%` }} /></div></article>)}</div> : <EmptyState title="Fleet is empty" detail="Vehicles and routes will appear when transport staff assign trips." />}</section>
    <div className="inline-note"><AlertTriangle size={15} /> Capacity and legal seating limits are checked when transport staff assign vehicles.</div>
  </>
}

function ReportsPage({ role, trips, lateAlerts, outcomeTrend, checkingDelays, refreshKey, onCheckDelays }: { role: AppRole; trips: TransportTrip[]; lateAlerts: LateStudentAlert[]; outcomeTrend: TripOutcomeDay[]; checkingDelays: boolean; refreshKey: number; onCheckDelays: () => void }) {
  const canCheckDelays = role === 'college_admin' || role === 'transport_manager'
  return <><PageTitle eyebrow={role === 'hod' ? 'SJCIT · DEPARTMENT TRANSPORT' : 'SJCIT · SERVICE ANALYTICS'} title={role === 'hod' ? 'Department report' : 'Transport reports'} subtitle="Estimated vehicle delays, confirmed transport events, and service trends." actions={canCheckDelays && <button className="secondary-button compact" onClick={onCheckDelays} disabled={checkingDelays}><Activity size={14} />{checkingDelays ? 'Checking…' : 'Check delay threshold'}</button>} />
    <div className="report-grid">    <section className="panel chart-panel"><div className="panel-header"><div><span className="eyebrow">SCHEDULE RELIABILITY</span><h2>Verified campus arrivals</h2></div><span className="chart-period">Campus geofence evidence</span></div>{outcomeTrend.length ? <><div className="chart-legend"><span><i className="legend-on-time" />Arrived by schedule</span><span><i className="legend-delay" />Arrived after schedule</span></div><Suspense fallback={<div className="chart-box map-loading">Loading verified report…</div>}><ReportsChart data={outcomeTrend} /></Suspense></> : <div className="chart-empty"><FileBarChart2 size={24} /><b>No verified arrival history yet</b><span>Charts require an actual campus arrival event and a configured scheduled arrival time.</span></div>}</section>
      <section className="panel report-summary"><div className="panel-header"><div><span className="eyebrow">THIS PERIOD · SJCIT</span><h2>Trip summary</h2></div><Activity size={17} className="muted-icon" /></div><div className="report-number"><strong>{trips.length}</strong><span>visible trips</span></div><div className="report-line"><span>Completed</span><b>{trips.filter((trip) => trip.status === 'completed').length}</b></div><div className="report-line"><span>In progress</span><b>{trips.filter((trip) => trip.status === 'active').length}</b></div><div className="report-line"><span>Delayed / incident</span><b>{trips.filter((trip) => trip.status === 'delayed' || trip.status === 'incident').length}</b></div><div className="report-disclaimer"><ShieldCheck size={14} />Counts are limited by your signed-in role and department.</div></section></div>
    {(role === 'college_admin' || role === 'transport_manager') && <AttendanceRecords refreshKey={refreshKey} />}
    <section className="panel attendance-table-panel">
      <div className="panel-header">
        <div><span className="eyebrow">{role === 'hod' ? 'DEPARTMENT LATE-STUDENT ALERTS' : 'ALL DEPARTMENT DELAY ALERTS'}</span><h2>{lateAlerts.length} transport record{lateAlerts.length === 1 ? '' : 's'}</h2></div>
        <span className="panel-count">{lateAlerts.filter((alert) => alert.alert_type === 'predicted').length} predicted · {lateAlerts.filter((alert) => alert.alert_type === 'confirmed').length} confirmed</span>
      </div>
      {lateAlerts.length ? <div className="trip-table-wrap"><table className="data-table">
        <thead><tr><th>STUDENT</th><th>ROUTE / PICKUP</th><th>VEHICLE</th><th>PICKUP / COLLEGE TIMES</th><th>DELAY</th><th>STATE / REASON</th></tr></thead>
        <tbody>{lateAlerts.map((alert) => <tr key={alert.id}>
          <td><div className="table-person"><span className="student-initial">{alert.students?.full_name?.[0] ?? 'S'}</span><span><b>{alert.students?.full_name ?? 'Student unavailable'}</b><small>{alert.students?.student_number ?? 'USN unavailable'} · {alert.departments?.name ?? 'Department unavailable'}</small></span></div></td>
          <td><b>{alert.routes?.name ?? 'Route unavailable'}</b><small>{alert.route_stops?.name ?? 'Stop unavailable'}</small></td>
          <td>{alert.vehicles?.registration ?? 'Vehicle unavailable'}</td>
          <td><small>
            Pickup: {alert.scheduled_pickup_at ? new Date(alert.scheduled_pickup_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : 'Not configured'}<br />
            Picked up: {alert.actual_pickup_at ? new Date(alert.actual_pickup_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : 'Not confirmed'}<br />
            Expected college: {alert.expected_college_arrival_at ? new Date(alert.expected_college_arrival_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : 'Not configured'}<br />
            Projected college: {alert.predicted_college_arrival_at ? new Date(alert.predicted_college_arrival_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : 'Not projected'}<br />
            Actual college: {alert.actual_college_arrival_at ? new Date(alert.actual_college_arrival_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : 'Not confirmed'}
          </small></td>
          <td>{alert.delay_minutes} min</td>
          <td><LateAlertBadge alert={alert} /><small>{alert.reason}</small></td>
        </tr>)}</tbody>
      </table></div> : <EmptyState title="No transport records" detail="States appear only when assignment, timetable, and GPS information support a student-specific evaluation." />}
    </section>
    <div className="report-caveat"><AlertTriangle size={15} /> HOD reporting is limited by the signed-in department in database policy. GPS delay estimates are not evidence of classroom attendance.</div>
  </>
}

function NotificationInbox({ items, onRead, onClose }: { items: UserNotification[]; onRead: (notification: UserNotification) => void; onClose: () => void }) {
  return <><button className="inbox-scrim" onClick={onClose} aria-label="Close notifications" /><section className="inbox-popover" aria-label="Notifications"><div className="inbox-heading"><span><span className="eyebrow">SJCIT · YOUR UPDATES</span><b>Notifications</b></span><button className="icon-button" onClick={onClose} aria-label="Close notifications"><X size={16} /></button></div>{items.length ? <div className="inbox-list">{items.map((item) => <button key={item.id} className={`inbox-item ${item.read_at ? '' : 'inbox-unread'}`} onClick={() => onRead(item)}><span className={`inbox-category inbox-${item.category}`}><Bell size={14} /></span><span className="inbox-item-copy"><b>{item.title}</b><small>{item.message}</small><time>{relativeTime(item.created_at)}</time></span>{!item.read_at && <i className="unread-dot" />}</button>)}</div> : <div className="inbox-empty"><Bell size={20} /><b>No notifications yet</b><span>Updates for your account will appear here.</span></div>}</section></>
}

function StatusBadge({ status }: { status: TransportTrip['status'] }) {
  const labels: Record<TransportTrip['status'], string> = { scheduled: 'Scheduled', active: 'On route', completed: 'Completed', cancelled: 'Cancelled', delayed: 'Delayed', incident: 'Incident' }
  return <span className={`status-badge status-${status}`}><i />{labels[status]}</span>
}

function LateAlertBadge({ alert }: { alert: LateStudentAlert }) {
  const labels: Record<LateStudentAlert['status'], string> = {
    on_schedule: 'On schedule',
    approaching_pickup: 'Approaching pickup',
    pickup_missed: 'Pickup stop missed',
    predicted_arrival_delay: 'Predicted college delay',
    confirmed_late_arrival: 'Confirmed late arrival',
    trip_completed: 'Trip completed',
    trip_cancelled: 'Trip cancelled',
    detection_unavailable: 'Detection unavailable',
  }
  const className = alert.alert_type === 'confirmed'
    ? 'attendance-confirmed'
    : alert.alert_type === 'predicted'
      ? 'attendance-pending'
      : 'status-badge'
  return <span className={className}>{labels[alert.status]}</span>
}

function EmptyState({ title, detail }: { title: string; detail: string }) {
  return <div className="empty-state"><span className="empty-icon"><BusFront size={20} /></span><b>{title}</b><span>{detail}</span></div>
}

function relativeTime(iso: string) {
  const elapsed = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000))
  return elapsed < 60 ? `${elapsed}s ago` : `${Math.floor(elapsed / 60)}m ago`
}

function tripActiveStatus(status: TransportTrip['status']) {
  return status === 'active' || status === 'delayed' || status === 'incident'
}

function isAttendanceEligibleStatus(status: TransportTrip['status'] | null | undefined) {
  return status === 'active' || status === 'delayed'
}

export default App