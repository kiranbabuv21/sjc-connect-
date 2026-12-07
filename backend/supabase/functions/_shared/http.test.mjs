import assert from 'node:assert/strict'
import test from 'node:test'
import { isIsoTimestamp, readBoundedJson, readJsonObject } from './http.ts'

function jsonRequest(value) {
  return new Request('https://example.test/function', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: value,
  })
}

test('bounded JSON reader accepts JSON objects and rejects non-object payloads', async () => {
  const parsed = await readJsonObject(jsonRequest('{"tripId":"valid"}'))
  assert.deepEqual(parsed, { ok: true, value: { tripId: 'valid' } })

  const array = await readJsonObject(jsonRequest('[]'))
  assert.equal(array.ok, false)
  if (!array.ok) assert.equal(array.status, 400)
})

test('bounded JSON reader rejects malformed, wrong-content-type, and oversized payloads', async () => {
  const malformed = await readBoundedJson(jsonRequest('{'))
  assert.equal(malformed.ok, false)
  if (!malformed.ok) assert.equal(malformed.status, 400)

  const wrongType = await readBoundedJson(new Request('https://example.test/function', {
    method: 'POST',
    body: '{}',
  }))
  assert.equal(wrongType.ok, false)
  if (!wrongType.ok) assert.equal(wrongType.status, 415)

  const oversized = await readBoundedJson(jsonRequest('"'.padEnd(8193, 'x')))
  assert.equal(oversized.ok, false)
  if (!oversized.ok) assert.equal(oversized.status, 413)
})

test('timestamp validation requires a real ISO date-time with an explicit timezone', () => {
  assert.equal(isIsoTimestamp('2026-12-06T08:30:00.000Z'), true)
  assert.equal(isIsoTimestamp('2026-12-06T08:30:00+05:30'), true)
  assert.equal(isIsoTimestamp('2026-02-30T08:30:00Z'), false)
  assert.equal(isIsoTimestamp('2026-12-06T08:30:00'), false)
})
