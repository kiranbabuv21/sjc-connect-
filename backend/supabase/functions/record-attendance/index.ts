import { authFailureResponse, corsPreflightResponse, isStaff, json, requireUser } from '../_shared/auth.ts'
import { isIsoTimestamp, isUuid, readJsonObject } from '../_shared/http.ts'

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return corsPreflightResponse(request)
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, request)

  let actor: Awaited<ReturnType<typeof requireUser>>
  try {
    actor = await requireUser(request)
  } catch (error) {
    return authFailureResponse(error, request)
  }
  const { db, user, profile } = actor
  if (!isStaff(profile.role) && profile.role !== 'driver') return json({ error: 'Not authorized to record trip attendance' }, 403, request)

  const parsed = await readJsonObject(request)
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status, request)
  const { tripId, studentQr, eventType, verification = 'qr', reason, clientEventId, occurredAt } = parsed.value
  if (!isUuid(tripId) || typeof studentQr !== 'string' || !studentQr.trim() || studentQr.length > 120
    || /[\u0000-\u001f\u007f]/.test(studentQr)
    || (eventType !== 'boarding' && eventType !== 'dropoff')) {
    return json({ error: 'tripId, studentQr, and a valid eventType are required' }, 400, request)
  }
  if (verification !== 'qr' && verification !== 'manual') return json({ error: 'Invalid verification method' }, 400, request)
  const isClientEventId = typeof clientEventId === 'string'
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientEventId)
  if (clientEventId !== undefined && !isClientEventId) return json({ error: 'clientEventId must be a valid UUID when supplied' }, 400, request)
  if (occurredAt !== undefined && !isIsoTimestamp(occurredAt)) {
    return json({ error: 'occurredAt must be a valid timestamp when supplied' }, 400, request)
  }
  const eventId = typeof clientEventId === 'string' && isClientEventId ? clientEventId : crypto.randomUUID()
  const eventTime = typeof occurredAt === 'string' ? new Date(occurredAt).toISOString() : new Date().toISOString()
  const manualReason = typeof reason === 'string' ? reason.trim() : null
  if (verification === 'manual' && (!manualReason || manualReason.length < 5)) {
    return json({ error: 'Manual verification requires a reason of at least 5 characters' }, 400, request)
  }

  try {
    const { data: trip, error: tripError } = await db.from('trips')
      .select('id, driver_user_id, status').eq('id', tripId).maybeSingle()
    if (tripError) {
      console.error(JSON.stringify({ event: 'attendance_trip_lookup_failed', tripId, error: tripError.message }))
      return json({ error: 'Could not verify this trip. Please try again.' }, 500, request)
    }
    if (!trip) return json({ error: 'Trip was not found' }, 404, request)
    if (profile.role === 'driver' && trip.driver_user_id !== user.id) return json({ error: 'Trip is not assigned to this driver' }, 403, request)

    let resolvedStudent: { id: string; active: boolean } | null = null
    let studentError: { message: string } | null = null
    if (isUuid(studentQr.trim())) {
      const byId = await db.from('students').select('id,active')
        .eq('id', studentQr.trim()).maybeSingle()
      resolvedStudent = byId.data
      studentError = byId.error
    }
    if (!studentError && !resolvedStudent) {
      const byNumber = await db.from('students').select('id,active')
        .eq('student_number', studentQr.trim()).maybeSingle()
      resolvedStudent = byNumber.data
      studentError = byNumber.error
    }
    if (studentError) {
      console.error(JSON.stringify({ event: 'attendance_student_lookup_failed', tripId, error: studentError.message }))
      return json({ error: 'Could not verify student identity. Please try again.' }, 500, request)
    }
    if (!resolvedStudent) return json({ error: 'Student QR or student number was not found' }, 404, request)
    if (!resolvedStudent.active) return json({ error: 'Student record is inactive' }, 409, request)

    const { data, error } = await db.rpc('record_transport_attendance', {
      p_actor_user_id: user.id,
      p_trip_id: tripId,
      p_student_id: resolvedStudent.id,
      p_event_type: eventType,
      p_verification: verification,
      p_reason: verification === 'manual' ? manualReason : null,
      p_client_event_id: eventId,
      p_occurred_at: eventTime,
    })
    if (error) {
      console.error(JSON.stringify({ event: 'attendance_record_failed', tripId, studentId: resolvedStudent.id, error: error.message }))
      const status = error.message.includes('not assigned') ? 403
        : error.message.includes('Trip not found') ? 404
          : error.message.includes('active or delayed')
            || error.message.includes('before boarding')
            || error.message.includes('another attendance record') ? 409 : 500
      const message = status === 403 ? 'Student or driver is not authorized for this trip.'
        : status === 404 ? 'Trip was not found.'
          : status === 409 ? error.message
            : 'Attendance could not be recorded. Please retry with the same event ID.'
      return json({ error: message }, status, request)
    }
    if (!data || typeof data !== 'object' || !('event' in data) || !data.event || typeof data.event !== 'object') {
      console.error(JSON.stringify({ event: 'attendance_record_invalid_response', tripId, studentId: resolvedStudent.id }))
      return json({ error: 'Attendance could not be confirmed. Please retry with the same event ID.' }, 500, request)
    }
    const duplicate = 'duplicate' in data && data.duplicate === true
    return json({ event: data.event, duplicate }, duplicate ? 200 : 201, request)
  } catch (error) {
    console.error(JSON.stringify({
      event: 'attendance_record_failed',
      tripId,
      actorUserId: user.id,
      error: error instanceof Error ? error.message : 'Unexpected error',
    }))
    return json({ error: 'Attendance could not be recorded. Please retry with the same event ID.' }, 500, request)
  }
})
