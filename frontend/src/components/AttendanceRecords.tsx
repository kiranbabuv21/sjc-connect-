import { useEffect, useState } from 'react'
import { AlertTriangle, Clock3, FileBarChart2 } from 'lucide-react'
import { formatInstitutionTime } from '../lib/institutionTime'
import { supabase } from '../lib/supabase'
import type { AttendanceType } from '../lib/types'
import './Attendance.css'

type AttendanceEventRow = {
  id: string
  trip_id: string
  student_id: string
  event_type: AttendanceType
  verification: 'qr' | 'manual'
  reason: string | null
  recorded_by: string
  occurred_at: string
}

type TripRow = { id: string; direction: string; route_id: string; vehicle_id: string; driver_user_id: string }
type StudentRow = { id: string; full_name: string; student_number: string; department_id: string }
type AttendanceReportRow = AttendanceEventRow & {
  studentName: string
  studentNumber: string
  department: string
  route: string
  vehicle: string
  direction: string
  driver: string
  actor: string
}

export default function AttendanceRecords({ refreshKey }: { refreshKey: number }) {
  const [records, setRecords] = useState<AttendanceReportRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [retryKey, setRetryKey] = useState(0)

  useEffect(() => {
    let active = true
    const load = async () => {
      if (!supabase) {
        setError('Supabase is not configured.')
        setLoading(false)
        return
      }
      setLoading(true)
      setError('')
      try {
        const eventResult = await supabase.from('attendance_events')
          .select('id,trip_id,student_id,event_type,verification,reason,recorded_by,occurred_at')
          .order('occurred_at', { ascending: false }).limit(500)
        if (eventResult.error) throw new Error(eventResult.error.message)
        const eventRows = (eventResult.data ?? []) as AttendanceEventRow[]
        if (!eventRows.length) {
          if (active) setRecords([])
          return
        }

        const tripIds = [...new Set(eventRows.map((event) => event.trip_id))]
        const studentIds = [...new Set(eventRows.map((event) => event.student_id))]
        const [tripResult, studentResult] = await Promise.all([
          supabase.from('trips').select('id,direction,route_id,vehicle_id,driver_user_id').in('id', tripIds),
          supabase.from('students').select('id,full_name,student_number,department_id').in('id', studentIds),
        ])
        if (tripResult.error) throw new Error(`Trip details could not be loaded: ${tripResult.error.message}`)
        if (studentResult.error) throw new Error(`Student details could not be loaded: ${studentResult.error.message}`)
        const tripRows = (tripResult.data ?? []) as TripRow[]
        const studentRows = (studentResult.data ?? []) as StudentRow[]
        const routeIds = [...new Set(tripRows.map((trip) => trip.route_id))]
        const vehicleIds = [...new Set(tripRows.map((trip) => trip.vehicle_id))]
        const departmentIds = [...new Set(studentRows.map((student) => student.department_id))]
        const profileIds = [...new Set([
          ...tripRows.map((trip) => trip.driver_user_id),
          ...eventRows.map((event) => event.recorded_by),
        ])]
        const [routeResult, vehicleResult, departmentResult, profileResult] = await Promise.all([
          routeIds.length ? supabase.from('routes').select('id,name').in('id', routeIds) : Promise.resolve({ data: [], error: null }),
          vehicleIds.length ? supabase.from('vehicles').select('id,display_name,registration').in('id', vehicleIds) : Promise.resolve({ data: [], error: null }),
          departmentIds.length ? supabase.from('departments').select('id,name').in('id', departmentIds) : Promise.resolve({ data: [], error: null }),
          profileIds.length ? supabase.from('profiles').select('id,full_name').in('id', profileIds) : Promise.resolve({ data: [], error: null }),
        ])
        for (const result of [routeResult, vehicleResult, departmentResult, profileResult]) {
          if (result.error) throw new Error(`Attendance report details could not be loaded: ${result.error.message}`)
        }

        const tripMap = new Map(tripRows.map((trip) => [trip.id, trip]))
        const studentMap = new Map(studentRows.map((student) => [student.id, student]))
        const routeMap = new Map((routeResult.data ?? []).map((route) => [route.id, route.name]))
        const vehicleMap = new Map((vehicleResult.data ?? []).map((vehicle) => [vehicle.id, `${vehicle.display_name} · ${vehicle.registration}`]))
        const departmentMap = new Map((departmentResult.data ?? []).map((department) => [department.id, department.name]))
        const profileMap = new Map((profileResult.data ?? []).map((profile) => [profile.id, profile.full_name]))
        const missingRelatedRecord = eventRows.find((event) => !tripMap.has(event.trip_id) || !studentMap.has(event.student_id))
        if (missingRelatedRecord) throw new Error('Some attendance records do not have visible trip or student details. Check the signed-in role and data policies.')

        const reportRows = eventRows.map((event) => {
          const trip = tripMap.get(event.trip_id)!
          const student = studentMap.get(event.student_id)!
          return {
            ...event,
            studentName: student.full_name,
            studentNumber: student.student_number,
            department: departmentMap.get(student.department_id) ?? 'Department unavailable',
            route: routeMap.get(trip.route_id) ?? `Trip ${trip.id.slice(0, 8)}`,
            vehicle: vehicleMap.get(trip.vehicle_id) ?? 'Vehicle details unavailable',
            direction: trip.direction,
            driver: profileMap.get(trip.driver_user_id) ?? trip.driver_user_id,
            actor: profileMap.get(event.recorded_by) ?? event.recorded_by,
          }
        })
        if (active) setRecords(reportRows)
      } catch (loadError) {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Attendance records could not be loaded.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => { active = false }
  }, [refreshKey, retryKey])

  return <section className="panel attendance-records-panel">
    <div className="panel-header">
      <div><span className="eyebrow">AUDITABLE ATTENDANCE</span><h2>Attendance verification records</h2></div>
      <span className="panel-count">{records.length} latest records</span>
    </div>
    <p className="attendance-records-note">QR-verified and manually recorded events are labeled separately. The list shows up to 500 records permitted by your staff role.</p>
    {loading ? <div className="attendance-records-message"><span className="loader" />Loading attendance records…</div>
      : error ? <div className="error-banner" role="alert"><AlertTriangle size={16} />{error}<button className="secondary-button compact" onClick={() => setRetryKey((current) => current + 1)}>Retry</button></div>
        : records.length ? <div className="trip-table-wrap"><table className="data-table attendance-records-table">
          <thead><tr><th>STUDENT</th><th>TRIP / DRIVER</th><th>EVENT</th><th>VERIFICATION</th><th>RECORDED AT</th></tr></thead>
          <tbody>{records.map((record) => <tr key={record.id}>
            <td><div className="table-person"><span><b>{record.studentName}</b><small>{record.studentNumber} · {record.department}</small></span></div></td>
            <td><b>{record.route}</b><small>{record.direction} · {record.vehicle}<br />Driver: {record.driver}</small></td>
            <td>{record.event_type === 'boarding' ? 'Boarded' : 'Dropped off'}</td>
            <td><span className={`attendance-verification-badge verification-${record.verification}`}>{record.verification === 'qr' ? 'QR-verified' : 'Manually recorded'}</span><small className="attendance-recorded-by">By {record.actor}</small>{record.reason && <small className="attendance-reason">{record.reason}</small>}</td>
            <td><span className="attendance-time"><Clock3 size={13} />{formatInstitutionTime(record.occurred_at)}</span></td>
          </tr>)}</tbody>
        </table></div>
          : <div className="chart-empty attendance-records-empty"><FileBarChart2 size={24} /><b>No attendance records yet</b><span>Records appear after a server-confirmed boarding or drop-off event.</span></div>}
  </section>
}
