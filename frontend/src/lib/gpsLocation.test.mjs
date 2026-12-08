import assert from 'node:assert/strict'
import test from 'node:test'
import { buildLocationPayload, parseFunctionError } from './gpsLocation.ts'

test('buildLocationPayload constructs the expected update-location request payload', () => {
  const result = buildLocationPayload(
    '05a5880c-e629-466c-ac14-a94914b64675',
    {
      coords: { latitude: 13.4357, longitude: 77.7276, accuracy: 24 },
      timestamp: Date.parse('2026-12-08T17:41:39.000Z'),
    },
    { eventId: '11111111-2222-4333-8444-555555555555' },
  )

  assert.deepEqual(result, {
    ok: true,
    payload: {
      tripId: '05a5880c-e629-466c-ac14-a94914b64675',
      eventId: '11111111-2222-4333-8444-555555555555',
      latitude: 13.4357,
      longitude: 77.7276,
      accuracyM: 24,
      capturedAt: '2026-12-08T17:41:39.000Z',
    },
  })
})

test('buildLocationPayload rejects excessive accuracy and invalid timestamps before invoking the function', () => {
  const highAccuracy = buildLocationPayload('05a5880c-e629-466c-ac14-a94914b64675', {
    coords: { latitude: 13.4357, longitude: 77.7276, accuracy: 1500 },
    timestamp: Date.parse('2026-12-08T17:41:39.000Z'),
  })
  assert.equal(highAccuracy.ok, false)
  if (!highAccuracy.ok) assert.match(highAccuracy.error, /1500m.*1000m/)

  const badTimestamp = buildLocationPayload('05a5880c-e629-466c-ac14-a94914b64675', {
    coords: { latitude: 13.4357, longitude: 77.7276, accuracy: 20 },
    timestamp: 0,
  })
  assert.equal(badTimestamp.ok, false)
})

test('buildLocationPayload applies server clock offset while preserving fix age', () => {
  const result = buildLocationPayload(
    '05a5880c-e629-466c-ac14-a94914b64675',
    {
      coords: { latitude: 13.4357, longitude: 77.7276, accuracy: 20 },
      timestamp: Date.parse('2026-12-08T17:41:39.000Z'),
    },
    {
      eventId: '11111111-2222-4333-8444-555555555555',
      clockOffsetMs: -30_000,
    },
  )
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.payload.capturedAt, '2026-12-08T17:41:09.000Z')
  }
})

test('parseFunctionError extracts structured 422 message, code, and serverTime from Response context', async () => {
  const error = Object.assign(new Error('Edge Function returned a non-2xx status code'), {
    context: new Response(
      JSON.stringify({
        error: 'GPS capture timestamp is stale or outside the allowed server clock window.',
        code: 'gps_timestamp_invalid',
        serverTime: '2026-12-08T17:45:00.000Z',
      }),
      { status: 422, headers: { 'content-type': 'application/json' } },
    ),
  })

  const parsed = await parseFunctionError(error)
  assert.deepEqual(parsed, {
    message: 'GPS capture timestamp is stale or outside the allowed server clock window.',
    code: 'gps_timestamp_invalid',
    serverTime: '2026-12-08T17:45:00.000Z',
  })

  const accuracyError = Object.assign(new Error('Edge Function returned a non-2xx status code'), {
    context: new Response(
      JSON.stringify({
        error: 'GPS accuracy (245m) exceeds the configured 100m limit.',
        code: 'gps_accuracy_exceeded',
        maxAccuracyMeters: 100,
        receivedAccuracyMeters: 245.4,
      }),
      { status: 422, headers: { 'content-type': 'application/json' } },
    ),
  })

  assert.deepEqual(await parseFunctionError(accuracyError), {
    message: 'GPS accuracy (245m) exceeds the configured 100m limit.',
    code: 'gps_accuracy_exceeded',
    maxAccuracyMeters: 100,
    receivedAccuracyMeters: 245.4,
  })
})
