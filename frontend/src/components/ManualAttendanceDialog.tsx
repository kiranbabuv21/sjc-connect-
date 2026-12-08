import { useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowDownToLine, ArrowUpRight, Check, Clock3, Search, X } from 'lucide-react'
import type { AttendanceType, StudentRecord, TransportTrip } from '../lib/types'
import './Attendance.css'

type PendingAction = {
  student: StudentRecord
  eventType: AttendanceType
  clientEventId: string
  occurredAt?: string
}

export type ManualAttendanceRequest = {
  tripId: string
  studentId: string
  eventType: AttendanceType
  reason: string
  clientEventId: string
  occurredAt: string
}

export default function ManualAttendanceDialog({
  trip,
  students,
  onClose,
  onSubmit,
}: {
  trip: TransportTrip
  students: StudentRecord[]
  onClose: () => void
  onSubmit: (request: ManualAttendanceRequest) => Promise<void>
}) {
  const [query, setQuery] = useState('')
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null)
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const filteredStudents = useMemo(() => {
    const search = query.trim().toLocaleLowerCase()
    if (!search) return students
    return students.filter((student) => student.fullName.toLocaleLowerCase().includes(search)
      || student.studentNumber.toLocaleLowerCase().includes(search))
  }, [query, students])

  function chooseAction(student: StudentRecord, eventType: AttendanceType) {
    setPendingAction({ student, eventType, clientEventId: crypto.randomUUID() })
    setReason('')
    setError('')
  }

  async function confirmAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!pendingAction || saving) return
    const cleanReason = reason.trim()
    if (cleanReason.length < 5) {
      setError('Enter a reason of at least five characters.')
      return
    }

    const occurredAt = pendingAction.occurredAt ?? new Date().toISOString()
    if (!pendingAction.occurredAt) setPendingAction({ ...pendingAction, occurredAt })
    setSaving(true)
    setError('')
    try {
      await onSubmit({
        tripId: trip.id,
        studentId: pendingAction.student.id,
        eventType: pendingAction.eventType,
        reason: cleanReason,
        clientEventId: pendingAction.clientEventId,
        occurredAt,
      })
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Attendance could not be confirmed. Check your connection and try again.')
      setSaving(false)
    }
  }

  return <div
    className="modal-backdrop"
    role="presentation"
    onMouseDown={(event) => {
      if (!saving && event.target === event.currentTarget) onClose()
    }}
  >
    <section className="scanner-dialog manual-attendance-dialog" role="dialog" aria-modal="true" aria-labelledby="manual-attendance-title">
      <div className="dialog-heading">
        <div>
          <span className="eyebrow">MANUAL ATTENDANCE · {trip.direction.toUpperCase()} TRIP</span>
          <h2 id="manual-attendance-title">{pendingAction ? 'Confirm attendance' : 'Mark attendance manually'}</h2>
        </div>
        <button className="icon-button" onClick={onClose} aria-label="Close manual attendance" disabled={saving}><X size={18} /></button>
      </div>
      <p className="manual-intro">{trip.route} · {trip.vehicle}. Choose a passenger from this trip. Server-side checks still verify trip assignment and attendance order.</p>

      {pendingAction ? (
        <form className="manual-confirm-form" onSubmit={(event) => void confirmAction(event)}>
          <div className="manual-confirm-student">
            <span className={`manual-attendance-status ${pendingAction.student.dropped ? 'status-dropped' : pendingAction.student.boarded ? 'status-boarded' : 'status-not-boarded'}`}>
              {pendingAction.student.dropped ? 'Dropped off' : pendingAction.student.boarded ? 'Boarded' : 'Not yet boarded'}
            </span>
            <h3>{pendingAction.student.fullName}</h3>
            <p>{pendingAction.student.studentNumber} · {pendingAction.student.department}</p>
            <strong>Confirm: mark {pendingAction.eventType === 'boarding' ? 'boarded' : 'dropped off'}?</strong>
          </div>
          <label className="manual-reason">Reason for manual verification
            <textarea value={reason} onChange={(event) => setReason(event.target.value)} minLength={5} maxLength={500} required rows={3} disabled={saving} placeholder="For example: QR scanner unavailable" />
          </label>
          {error && <div className="error-banner" role="alert">{error}</div>}
          <div className="manual-confirm-actions">
            <button className="secondary-button" type="button" onClick={() => { setPendingAction(null); setError('') }} disabled={saving}>Cancel</button>
            <button className="primary-button" type="submit" disabled={saving || reason.trim().length < 5}>
              {saving ? 'Saving attendance…' : `Confirm ${pendingAction.eventType === 'boarding' ? 'boarding' : 'drop-off'}`}
              {saving ? <span className="loader" aria-hidden="true" /> : <Check size={16} />}
            </button>
          </div>
        </form>
      ) : (
        <>
          <label className="manual-passenger-search"><Search size={17} aria-hidden="true" /><span className="visually-hidden">Search by student name or USN</span><input value={query} onChange={(event) => setQuery(event.target.value)} type="search" autoComplete="off" placeholder="Search student name or USN" /></label>
          <div className="manual-passenger-list" aria-label="Trip passengers">
            {filteredStudents.length ? filteredStudents.map((student) => {
              const status = student.dropped ? 'Dropped off' : student.boarded ? 'Boarded' : 'Not yet boarded'
              return <article className="manual-passenger-card" key={student.id}>
                <div className="manual-passenger-details">
                  <span className={`manual-attendance-status ${student.dropped ? 'status-dropped' : student.boarded ? 'status-boarded' : 'status-not-boarded'}`}>{status}</span>
                  <h3>{student.fullName}</h3>
                  <p>{student.studentNumber} · {student.department}</p>
                </div>
                <div className="manual-passenger-actions">
                  <button className="secondary-button" type="button" onClick={() => chooseAction(student, 'boarding')} disabled={saving || student.boarded || student.dropped}>
                    <ArrowUpRight size={17} />{student.boarded ? 'Boarded' : 'Mark Boarded'}
                  </button>
                  <button className="primary-button" type="button" onClick={() => chooseAction(student, 'dropoff')} disabled={saving || !student.boarded || student.dropped}>
                    <ArrowDownToLine size={17} />{student.dropped ? 'Dropped Off' : 'Mark Dropped Off'}
                  </button>
                </div>
                {!student.boarded && !student.dropped && <small className="manual-action-hint">Mark boarding before drop-off.</small>}
              </article>
            }) : <div className="manual-empty-state">{students.length ? 'No passengers match that name or USN.' : 'No passengers are assigned to this trip.'}</div>}
          </div>
          <div className="manual-dialog-footer"><Clock3 size={15} /><span>Each confirmation records the actor, event time, method, and audit reason.</span></div>
        </>
      )}
    </section>
  </div>
}
