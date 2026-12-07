import {
  evaluateStudentTrip,
  advanceRouteProgress,
  getInstitutionLocalDate,
  getScheduledStopTimes,
  gpsSampleTimestamp,
  persistTransportTripAlerts,
  type CollegeGeofence,
  type GpsSample,
  type LateDetectionSettings,
  type ScheduledStop,
  type StudentTripAssignment,
  type TripForLateDetection,
} from './late-alert-logic.ts'
import type { SupabaseDbClient } from './auth.ts'
import type { Json } from './database.types.ts'

type DbError = { message: string }

function dataOrThrow<T>(result: { data: T; error: DbError | null }, label: string): T {
  if (result.error) throw new Error(`${label}: ${result.error.message}`)
  return result.data
}

function joined<T>(value: T | T[] | null): T | null {
  if (Array.isArray(value)) return value[0] ?? null
  return value
}

function assignmentFromRow(row: {
  student_id: string
  route_id: string
  vehicle_id: string | null
  stop_id: string | null
  active: boolean
  effective_from: string
  effective_to: string | null
}): StudentTripAssignment {
  return {
    studentId: row.student_id,
    routeId: row.route_id,
    vehicleId: row.vehicle_id,
    stopId: row.stop_id,
    active: row.active,
    effectiveFrom: row.effective_from,
    effectiveTo: row.effective_to,
  }
}

function stopFromRow(row: {
  id: string
  route_id: string
  name: string
  sequence: number
  planned_time: string | null
  latitude: number | null
  longitude: number | null
  active: boolean
}): ScheduledStop {
  return {
    id: row.id,
    routeId: row.route_id,
    name: row.name,
    sequence: row.sequence,
    plannedTime: row.planned_time,
    latitude: row.latitude,
    longitude: row.longitude,
    active: row.active,
  }
}

function changed(existing: object | undefined, values: Record<string, unknown>) {
  if (!existing) return true
  return Object.entries(values).some(([key, value]) => {
    if (key === 'updated_at') return false
    return (Reflect.get(existing, key) ?? null) !== (value ?? null)
  })
}

export async function processTripLateAlerts(db: SupabaseDbClient, tripId: string, claimToken: string) {
  const startedAt = performance.now()
  const [{ data: tripData, error: tripError }, { data: settingsData, error: settingsError },
    { data: institutionData, error: institutionError }, { data: progressData, error: progressError }] = await Promise.all([
    db.from('trips')
      .select('id,route_id,vehicle_id,driver_user_id,direction,status,scheduled_at,started_at,expected_arrival_at')
      .eq('id', tripId).maybeSingle(),
    db.from('transport_delay_settings')
      .select('threshold_minutes,stop_geofence_meters,max_gps_age_seconds,future_clock_skew_seconds,max_gps_accuracy_meters')
      .eq('id', true).maybeSingle(),
    db.from('institution_settings')
      .select('arrival_latitude,arrival_longitude,arrival_geofence_meters')
      .eq('id', true).maybeSingle(),
    db.from('transport_trip_progress')
      .select('last_processed_gps_id,last_processed_at,last_reached_stop_sequence,last_reached_stop_id,last_reached_stop_at')
      .eq('trip_id', tripId).maybeSingle(),
  ])
  const tripRow = dataOrThrow({ data: tripData, error: tripError }, 'Could not load trip')
  if (!tripRow || !['active', 'delayed', 'incident'].includes(tripRow.status)) {
    return { evaluated: 0, updated: 0, notificationsDelivered: 0, notificationFailures: 0, durationMs: performance.now() - startedAt }
  }
  const rawSettings = dataOrThrow({ data: settingsData, error: settingsError }, 'Could not load transport settings')
  if (!rawSettings) throw new Error('Transport delay settings are not configured')
  const institution = dataOrThrow({ data: institutionData, error: institutionError }, 'Could not load institution geofence')
  const progressState = dataOrThrow({ data: progressData, error: progressError }, 'Could not load trip progress')

  const trip: TripForLateDetection = {
    id: tripRow.id,
    routeId: tripRow.route_id,
    vehicleId: tripRow.vehicle_id,
    status: tripRow.status,
    scheduledAt: tripRow.scheduled_at,
    startedAt: tripRow.started_at,
    expectedArrivalAt: tripRow.expected_arrival_at,
  }
  const settings: LateDetectionSettings = {
    thresholdMinutes: rawSettings.threshold_minutes,
    stopGeofenceMeters: rawSettings.stop_geofence_meters,
    maxGpsAgeSeconds: rawSettings.max_gps_age_seconds,
    futureClockSkewSeconds: rawSettings.future_clock_skew_seconds,
    maxGpsAccuracyMeters: rawSettings.max_gps_accuracy_meters,
  }
  const collegeGeofence: CollegeGeofence = {
    latitude: institution?.arrival_latitude ?? null,
    longitude: institution?.arrival_longitude ?? null,
    radiusMeters: institution?.arrival_geofence_meters ?? null,
  }

  const [{ data: passengerRows, error: passengerError }, { data: stopRows, error: stopError },
    { data: attendanceRows, error: attendanceError }, { data: gpsRows, error: gpsError }, { data: latestGpsRow, error: latestGpsError },
    { data: existingAlerts, error: alertError }, { data: vehicle, error: vehicleError }] = await Promise.all([
    db.from('trip_passengers')
      .select('student_id,students!inner(id,full_name,student_number,department_id,active)')
      .eq('trip_id', tripId),
    db.from('route_stops')
      .select('id,route_id,name,sequence,planned_time,latitude,longitude,active')
      .eq('route_id', trip.routeId).eq('active', true).order('sequence'),
    db.from('attendance_events')
      .select('student_id,event_type,occurred_at')
      .eq('trip_id', tripId),
    (() => {
      let query = db.from('gps_locations')
        .select('id,client_event_id,latitude,longitude,accuracy_m,captured_at,recorded_at')
        .eq('trip_id', tripId)
        .order('id', { ascending: true })
        .limit(1000)
      if (progressState?.last_processed_gps_id !== null && progressState?.last_processed_gps_id !== undefined) {
        query = query.gt('id', progressState.last_processed_gps_id)
      } else if (progressState?.last_processed_at) {
        query = query.gt('recorded_at', progressState.last_processed_at)
      } else {
        query = query.gte('recorded_at', trip.startedAt ?? trip.scheduledAt)
      }
      return query
    })(),
    db.from('gps_locations')
      .select('id,client_event_id,latitude,longitude,accuracy_m,captured_at,recorded_at')
      .eq('trip_id', tripId).order('id', { ascending: false }).limit(1).maybeSingle(),
    db.from('transport_late_alerts')
      .select('id,student_id,department_id,route_id,stop_id,vehicle_id,driver_user_id,status,alert_type,reason,scheduled_pickup_at,actual_pickup_at,expected_college_arrival_at,predicted_college_arrival_at,actual_college_arrival_at,delay_minutes,hod_notified_at,notification_next_attempt_at')
      .eq('trip_id', tripId),
    db.from('vehicles').select('active').eq('id', trip.vehicleId).maybeSingle(),
  ])
  const passengers = dataOrThrow({ data: passengerRows, error: passengerError }, 'Could not load trip passengers')
  const rawStops = dataOrThrow({ data: stopRows, error: stopError }, 'Could not load route stops')
  const attendance = dataOrThrow({ data: attendanceRows, error: attendanceError }, 'Could not load trip attendance')
  const rawGps = dataOrThrow({ data: gpsRows, error: gpsError }, 'Could not load new trip GPS samples')
  const latestGps = dataOrThrow({ data: latestGpsRow, error: latestGpsError }, 'Could not load latest trip GPS')
  const alertRows = dataOrThrow({ data: existingAlerts, error: alertError }, 'Could not load existing trip alerts')
  const activeVehicle = dataOrThrow({ data: vehicle, error: vehicleError }, 'Could not verify trip vehicle')
  if (!activeVehicle?.active) throw new Error('The active trip vehicle is unavailable or inactive')

  const stops = (rawStops ?? []).map(stopFromRow)
  const stopById = new Map(stops.map((stop) => [stop.id, stop]))
  const passengersById = new Map<string, {
    id: string
    full_name: string
    student_number: string
    department_id: string
    active: boolean
  }>()
  for (const row of passengers ?? []) {
    const student = joined(row.students)
    if (student?.active) passengersById.set(row.student_id, student)
  }
  const studentIds = [...passengersById.keys()]
  const { data: rawAssignments, error: assignmentError } = studentIds.length
    ? await db.from('student_transport_assignments')
      .select('student_id,route_id,vehicle_id,stop_id,active,effective_from,effective_to')
      .eq('active', true).in('student_id', studentIds)
    : { data: [], error: null }
  const assignments = dataOrThrow({ data: rawAssignments, error: assignmentError }, 'Could not load student assignments')
  const assignmentsByStudent = new Map((assignments ?? [])
    .map((row) => [row.student_id, assignmentFromRow(row)]))
  const boardingByStudent = new Map((attendance ?? [])
    .filter((row) => row.event_type === 'boarding')
    .map((row) => [row.student_id, row.occurred_at]))
  const gpsSamples: GpsSample[] = (rawGps ?? []).flatMap((row) => {
    if (row.accuracy_m === null) return []
    return [{
      eventId: row.client_event_id ?? `legacy-${row.id}`,
      latitude: row.latitude,
      longitude: row.longitude,
      accuracyM: row.accuracy_m,
      capturedAt: gpsSampleTimestamp(row.captured_at, row.recorded_at),
    }]
  })
  const latestSample: GpsSample | null = latestGps && latestGps.accuracy_m !== null
    ? {
      eventId: latestGps.client_event_id ?? `legacy-${latestGps.id}`,
      latitude: latestGps.latitude,
      longitude: latestGps.longitude,
      accuracyM: latestGps.accuracy_m,
      capturedAt: gpsSampleTimestamp(latestGps.captured_at, latestGps.recorded_at),
    }
    : null
  const samplesForEvaluation = latestSample
    ? [...gpsSamples.filter((sample) => sample.eventId !== latestSample.eventId), latestSample]
    : gpsSamples

  let reachedSequence = progressState?.last_reached_stop_sequence ?? 0
  let reachedStopId: string | null = progressState?.last_reached_stop_id ?? null
  let reachedStopAt: string | null = progressState?.last_reached_stop_at ?? null
  if (samplesForEvaluation.length) {
    const advanced = advanceRouteProgress(stops, gpsSamples, reachedSequence, settings.stopGeofenceMeters)
    reachedSequence = advanced.sequence
    reachedStopId = advanced.reachedStop?.id ?? reachedStopId
    reachedStopAt = advanced.reachedAt ?? reachedStopAt
  }

  const now = new Date()
  const scheduledStopTimes = getScheduledStopTimes(trip.scheduledAt, stops)
  const tripDate = getInstitutionLocalDate(new Date(trip.scheduledAt))
  const existingByStudent = new Map((alertRows ?? []).map((row) => [row.student_id, row]))
  const alertPayloads: Json[] = []
  for (const [studentId, student] of passengersById) {
    const currentAlert = existingByStudent.get(studentId)
    if (currentAlert?.actual_college_arrival_at) continue
    const assignment = assignmentsByStudent.get(studentId) ?? null
    if (assignment && (
      assignment.routeId !== trip.routeId
      || assignment.vehicleId !== trip.vehicleId
      || assignment.studentId !== studentId
    )) {
      const current = existingByStudent.get(studentId)
      if (current?.status === 'pickup_missed' || current?.status === 'predicted_arrival_delay') {
        const payload = {
          trip_id: tripId,
          student_id: studentId,
          department_id: student.department_id,
          route_id: trip.routeId,
          stop_id: null,
          vehicle_id: trip.vehicleId,
          driver_user_id: tripRow.driver_user_id,
          alert_type: 'unavailable',
          status: 'detection_unavailable',
          reason: 'Active student assignment no longer matches this trip route and vehicle.',
          scheduled_pickup_at: null,
          actual_pickup_at: null,
          expected_college_arrival_at: trip.expectedArrivalAt,
          predicted_college_arrival_at: null,
          actual_college_arrival_at: null,
          delay_minutes: 0,
          updated_at: now.toISOString(),
        }
        if (changed(current, payload)) alertPayloads.push(payload)
      }
      continue
    }
    const stop = assignment?.stopId ? stopById.get(assignment.stopId) ?? null : null
    const result = evaluateStudentTrip({
      studentId,
      trip,
      assignment,
      stop,
      stops,
      gpsSamples: samplesForEvaluation,
      lastReachedStopSequence: reachedSequence,
      lastReachedStopId: reachedStopId,
      lastReachedStopAt: reachedStopAt,
      boardingAt: boardingByStudent.get(studentId) ?? null,
      now,
      settings,
      collegeGeofence,
      scheduledStopTimes,
      tripLocalDate: tripDate,
    })
    const stopId = assignment?.stopId && stop?.routeId === trip.routeId ? stop.id : null
    const payload: Record<string, Json> = {
      trip_id: tripId,
      student_id: studentId,
      department_id: student.department_id,
      route_id: trip.routeId,
      stop_id: stopId,
      vehicle_id: trip.vehicleId,
      driver_user_id: tripRow.driver_user_id,
      alert_type: result.alertType,
      status: result.status,
      reason: result.reason,
      scheduled_pickup_at: result.scheduledPickupAt,
      actual_pickup_at: result.actualPickupAt,
      expected_college_arrival_at: result.expectedCollegeArrivalAt,
      predicted_college_arrival_at: result.predictedCollegeArrivalAt,
      actual_college_arrival_at: result.actualCollegeArrivalAt,
      delay_minutes: result.status === 'pickup_missed' && currentAlert?.status === 'pickup_missed'
        ? currentAlert.delay_minutes
        : result.delayMinutes,
      updated_at: now.toISOString(),
    }
    if (changed(existingByStudent.get(studentId), payload)) alertPayloads.push(payload)
  }

  const lastGpsRow = rawGps?.at(-1)
  const progressCursorId = lastGpsRow?.id ?? progressState?.last_processed_gps_id ?? null
  const progressCursorAt = lastGpsRow
    ? gpsSampleTimestamp(lastGpsRow.captured_at, lastGpsRow.recorded_at)
    : progressState?.last_processed_at ?? null
  if (alertPayloads.length || rawGps?.length) {
    await persistTransportTripAlerts(db, {
      target_trip_id: tripId,
      target_claim_token: claimToken,
      alert_payloads: alertPayloads,
      progress_cursor_id: progressCursorId,
      progress_cursor_at: progressCursorAt,
      reached_stop_sequence: reachedSequence,
      reached_stop_id: reachedStopId,
      reached_stop_at: reachedStopAt,
    })
  }

  const notificationsDelivered = 0
  const notificationFailures = 0
  const durationMs = performance.now() - startedAt
  console.info(JSON.stringify({
    event: 'transport_trip_alerts_processed',
    tripId,
    evaluated: passengersById.size,
    updated: alertPayloads.length,
    notificationsDelivered,
    notificationFailures,
    gpsSamples: gpsSamples.length,
    durationMs,
  }))
  return {
    evaluated: passengersById.size,
    updated: alertPayloads.length,
    notificationsDelivered,
    notificationFailures,
    durationMs,
  }
}
