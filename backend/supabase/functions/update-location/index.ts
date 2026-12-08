import { authFailureResponse, corsPreflightResponse, json, requireUser } from '../_shared/auth.ts'
import type { SupabaseDbClient } from '../_shared/auth.ts'
import {
  buildIngestDriverLocationParams,
  mapGpsIngestionRpcError,
  validateGpsPayload,
} from '../_shared/gps-ingestion.ts'
import { readJsonObject } from '../_shared/http.ts'

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return corsPreflightResponse(request)
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, request)

  const startedAt = performance.now()
  let userId: string
  let db: SupabaseDbClient
  try {
    const auth = await requireUser(request)
    if (auth.profile.role !== 'driver') return json({ error: 'Only assigned drivers can publish GPS updates' }, 403, request)
    userId = auth.user.id
    db = auth.db
  } catch (error) {
    return authFailureResponse(error, request)
  }

  const parsed = await readJsonObject(request)
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status, request)
  const validation = validateGpsPayload(parsed.value)
  if (!validation.ok) return json({ error: validation.error }, validation.status, request)

  const { tripId, accuracyM } = validation.value

  try {
    const { data, error } = await db.rpc(
      'ingest_driver_location',
      buildIngestDriverLocationParams(userId, validation.value),
    )
    if (error) {
      const message = error.message
      let maxAccuracyMeters: number | null = null
      if (/accuracy/i.test(message)) {
        const { data: settingsRow } = await db
          .from('transport_delay_settings')
          .select('max_gps_accuracy_meters')
          .eq('id', true)
          .maybeSingle()
        maxAccuracyMeters = settingsRow?.max_gps_accuracy_meters ?? null
      }
      const mapped = mapGpsIngestionRpcError(message, { accuracyM, maxAccuracyMeters })
      console.error(JSON.stringify({ event: 'gps_ingestion_failed', tripId, driverUserId: userId, error: message }))
      return json(mapped.body, mapped.status, request)
    }
    const result = data && typeof data === 'object' && !Array.isArray(data) ? data : null
    if (!result || !('location' in result) || !('duplicate' in result) || typeof result.duplicate !== 'boolean') {
      console.error(JSON.stringify({ event: 'gps_ingestion_invalid_response', tripId, driverUserId: userId }))
      return json({ error: 'GPS update could not be confirmed. Please retry with the same event ID.' }, 500, request)
    }
    return json({
      location: result?.location,
      duplicate: result.duplicate,
      serverProcessingMs: performance.now() - startedAt,
    }, result.duplicate ? 200 : 201, request)
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected GPS ingestion failure'
    console.error(JSON.stringify({ event: 'gps_ingestion_failed', tripId, driverUserId: userId, error: message }))
    return json({ error: 'GPS update could not be saved. Please try again.' }, 500, request)
  }
})