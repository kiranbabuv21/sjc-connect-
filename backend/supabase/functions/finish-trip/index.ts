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
  if (!isStaff(profile.role) && profile.role !== 'driver') {
    return json({ error: 'Only assigned drivers or transport staff can finish this trip' }, 403, request)
  }
  const parsed = await readJsonObject(request)
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status, request)
  const { tripId } = parsed.value
  if (!isUuid(tripId)) return json({ error: 'tripId must be a valid trip ID' }, 400, request)

  try {
    const { data, error } = await db.rpc('finish_transport_trip', {
      p_actor_user_id: user.id,
      p_trip_id: tripId,
    })
    if (error) {
      console.error(JSON.stringify({ event: 'trip_completion_failed', tripId, actorUserId: user.id, error: error.message }))
      const status = error.message.includes('not assigned') ? 403
        : error.message.includes('Trip not found') ? 404
          : error.message.includes('drop-off') || error.message.includes('active or delayed') ? 409 : 500
      const message = status === 500 ? 'Trip could not be completed. Please try again.'
        : error.message.includes('drop-off') ? 'All assigned passenger drop-offs must be recorded before completion.'
          : error.message
      return json({ error: message }, status, request)
    }
    if (!data || typeof data !== 'object') {
      console.error(JSON.stringify({ event: 'trip_completion_invalid_response', tripId }))
      return json({ error: 'Trip could not be completed. Please reload and verify its status.' }, 500, request)
    }
    return json({ trip: data }, 200, request)
  } catch (error) {
    console.error(JSON.stringify({
      event: 'trip_completion_failed',
      tripId,
      actorUserId: user.id,
      error: error instanceof Error ? error.message : 'Unexpected error',
    }))
    return json({ error: 'Trip could not be completed. Please try again.' }, 500, request)
  }
})