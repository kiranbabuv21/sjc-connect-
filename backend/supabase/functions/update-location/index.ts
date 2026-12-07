import { authFailureResponse, corsHeaders, json, requireUser } from '../_shared/auth.ts'
import type { SupabaseDbClient } from '../_shared/auth.ts'
import { isIsoTimestamp, isUuid, readJsonObject } from '../_shared/http.ts'

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  const startedAt = performance.now()
  let userId: string
  let db: SupabaseDbClient
  try {
    const auth = await requireUser(request)
    if (auth.profile.role !== 'driver') return json({ error: 'Only assigned drivers can publish GPS updates' }, 403)
    userId = auth.user.id
    db = auth.db
  } catch (error) {
    return authFailureResponse(error)
  }

  const parsed = await readJsonObject(request)
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status)
  const body = parsed.value
  const { tripId, eventId, latitude, longitude, accuracyM, capturedAt } = body
  if (!isUuid(tripId) || !isUuid(eventId)
    || typeof latitude !== 'number' || !Number.isFinite(latitude)
    || latitude < -90 || latitude > 90
    || typeof longitude !== 'number' || !Number.isFinite(longitude)
    || longitude < -180 || longitude > 180
    || typeof accuracyM !== 'number' || !Number.isFinite(accuracyM) || accuracyM < 0 || accuracyM > 1000
    || !isIsoTimestamp(capturedAt)) {
    return json({ error: 'A trip ID, unique event ID, valid coordinates, accuracy, and capture timestamp are required' }, 400)
  }

  try {
    const { data, error } = await db.rpc('ingest_driver_location', {
      actor_user_id: userId,
      target_trip_id: tripId,
      event_id: eventId,
      location_latitude: latitude,
      location_longitude: longitude,
      location_accuracy_m: accuracyM,
      location_captured_at: capturedAt,
    })
    if (error) {
      const message = error.message
      const status = /not assigned|not active|inactive driver|active driver profile/i.test(message) ? 403
        : /out of order|duplicate/i.test(message) ? 409
          : /accuracy|timestamp|coordinates|capture timestamp/i.test(message) ? 422
            : 500
      console.error(JSON.stringify({ event: 'gps_ingestion_failed', tripId, driverUserId: userId, error: message }))
      const safeMessage = status === 403 ? 'This GPS update is not authorized for the assigned active trip.'
        : status === 409 ? 'This GPS update is duplicate or out of order.'
          : status === 422 ? 'GPS coordinates, accuracy, or timestamp did not pass validation.'
            : 'GPS update could not be saved. Please try again.'
      return json({ error: safeMessage }, status)
    }
    const result = data && typeof data === 'object' && !Array.isArray(data) ? data : null
    if (!result || !('location' in result) || !('duplicate' in result) || typeof result.duplicate !== 'boolean') {
      console.error(JSON.stringify({ event: 'gps_ingestion_invalid_response', tripId, driverUserId: userId }))
      return json({ error: 'GPS update could not be confirmed. Please retry with the same event ID.' }, 500)
    }
    return json({
      location: result?.location,
      duplicate: result.duplicate,
      serverProcessingMs: performance.now() - startedAt,
    }, result.duplicate ? 200 : 201)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected GPS ingestion failure'
    console.error(JSON.stringify({ event: 'gps_ingestion_failed', tripId, driverUserId: userId, error: message }))
    return json({ error: 'GPS update could not be saved. Please try again.' }, 500)
  }
})