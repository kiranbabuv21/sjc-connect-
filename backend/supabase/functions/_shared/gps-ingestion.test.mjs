import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildIngestDriverLocationParams,
  mapGpsIngestionRpcError,
  validateGpsPayload,
} from './gps-ingestion.ts'

const validPayload = {
  tripId: '05a5880c-e629-466c-ac14-a94914b64675',
  eventId: '11111111-2222-4333-8444-555555555555',
  latitude: 13.4357,
  longitude: 77.7276,
  accuracyM: 18.5,
  capturedAt: '2026-12-08T17:41:39.000Z',
}

test('validateGpsPayload accepts valid GPS payloads and maps exact RPC parameter names', () => {
  const result = validateGpsPayload(validPayload)
  assert.equal(result.ok, true)
  if (!result.ok) return

  assert.deepEqual(
    buildIngestDriverLocationParams('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee', result.value),
    {
      actor_user_id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      target_trip_id: '05a5880c-e629-466c-ac14-a94914b64675',
      event_id: '11111111-2222-4333-8444-555555555555',
      location_latitude: 13.4357,
      location_longitude: 77.7276,
      location_accuracy_m: 18.5,
      location_captured_at: '2026-12-08T17:41:39.000Z',
    },
  )
})

test('validateGpsPayload rejects invalid tripId, eventId, coordinates, accuracy, and timestamps with 400', () => {
  const invalidCases = [
    { ...validPayload, tripId: 'not-a-uuid' },
    { ...validPayload, eventId: 'not-a-uuid' },
    { ...validPayload, latitude: 91 },
    { ...validPayload, latitude: -91 },
    { ...validPayload, longitude: 181 },
    { ...validPayload, longitude: -181 },
    { ...validPayload, accuracyM: -1 },
    { ...validPayload, accuracyM: 1001 },
    { ...validPayload, accuracyM: Number.NaN },
    { ...validPayload, capturedAt: '2026-12-08T17:41:39' },
    { studentId: validPayload.tripId, ...validPayload, tripId: undefined },
  ]

  for (const payload of invalidCases) {
    const result = validateGpsPayload(payload)
    assert.equal(result.ok, false)
    if (!result.ok) assert.equal(result.status, 400)
  }
})

test('mapGpsIngestionRpcError maps accuracy, timestamp, authorization, and duplicate errors accurately', () => {
  const accuracyError = mapGpsIngestionRpcError('GPS accuracy exceeds the configured limit', {
    accuracyM: 245.4,
    maxAccuracyMeters: 100,
  })
  assert.equal(accuracyError.status, 422)
  assert.equal(accuracyError.body.code, 'gps_accuracy_exceeded')
  assert.equal(accuracyError.body.maxAccuracyMeters, 100)
  assert.equal(accuracyError.body.receivedAccuracyMeters, 245.4)
  assert.match(accuracyError.body.error, /245m.*100m/)

  const timestampError = mapGpsIngestionRpcError('GPS capture timestamp is stale or too far in the future', {
    serverTime: '2026-12-08T17:45:00.000Z',
  })
  assert.equal(timestampError.status, 422)
  assert.equal(timestampError.body.code, 'gps_timestamp_invalid')
  assert.equal(timestampError.body.serverTime, '2026-12-08T17:45:00.000Z')

  const authError = mapGpsIngestionRpcError('Trip is not active and assigned to this driver and vehicle')
  assert.equal(authError.status, 403)

  const duplicateError = mapGpsIngestionRpcError('GPS event is duplicate or out of order')
  assert.equal(duplicateError.status, 409)
})
