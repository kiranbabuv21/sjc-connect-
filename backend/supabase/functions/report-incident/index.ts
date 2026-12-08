import { authFailureResponse, corsPreflightResponse, isStaff, json, requireUser } from '../_shared/auth.ts'
import { isUuid, readJsonObject } from '../_shared/http.ts'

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
  if (profile.role !== 'driver' && !isStaff(profile.role)) return json({ error: 'Only assigned drivers or transport staff can report trip incidents' }, 403, request)

  const parsed = await readJsonObject(request)
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status, request)
  const { tripId, incidentType, description, clientEventId } = parsed.value
  const eventId = typeof clientEventId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientEventId)
    ? clientEventId
    : crypto.randomUUID()
  if (!isUuid(tripId) || typeof incidentType !== 'string'
    || !['breakdown', 'delay', 'safety', 'other'].includes(incidentType)
    || typeof description !== 'string' || description.trim().length < 8 || description.trim().length > 2000
    || (clientEventId !== undefined && eventId !== clientEventId)) {
    return json({ error: 'Provide a trip, valid incident type, description of 8–2,000 characters, and valid client event ID when supplied' }, 400, request)
  }

  try {
    const { data: incidentId, error } = await db.rpc('report_transport_incident', {
      p_actor_user_id: user.id,
      p_trip_id: tripId,
      p_incident_type: incidentType,
      p_description: description.trim(),
      p_client_event_id: eventId,
    })
    if (error) {
      const status = error.message.includes('not assigned') || error.message.includes('Active transport staff') ? 403
        : error.message.includes('Trip not found') ? 404
          : error.message.includes('not active') || error.message.includes('already associated') ? 409
            : 500
      const message = status === 500 ? 'Incident could not be recorded. Please retry with the same client event ID.'
        : status === 403 ? 'The caller is not authorized to report an incident for this trip.'
          : status === 404 ? 'Trip was not found.'
          : error.message
      return json({ error: message }, status, request)
    }
    if (typeof incidentId !== 'string') return json({ error: 'Incident transaction returned no incident ID' }, 500, request)
    return json({ incidentId }, 201, request)
  } catch (error) {
    console.error(JSON.stringify({
      event: 'incident_record_failed',
      actorUserId: user.id,
      error: error instanceof Error ? error.message : 'Unexpected incident transaction error',
    }))
    return json({ error: 'Incident could not be recorded. Please retry with the same client event ID.' }, 500, request)
  }
})
