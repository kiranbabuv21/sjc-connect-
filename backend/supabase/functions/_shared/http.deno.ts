import { isIsoTimestamp, readBoundedJson, readJsonObject } from './http.ts'

Deno.test('Deno bounded JSON parsing rejects invalid and oversized request bodies', async () => {
  const invalid = await readJsonObject(new Request('https://example.test/function', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '[]',
  }))
  if (invalid.ok || invalid.status !== 400) throw new Error('Expected non-object JSON to be rejected')

  const oversized = await readBoundedJson(new Request('https://example.test/function', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ value: 'x'.repeat(8192) }),
  }))
  if (oversized.ok || oversized.status !== 413) throw new Error('Expected oversized JSON to be rejected')
})

Deno.test('ISO timestamp validation rejects normalized or timezone-free values', () => {
  if (!isIsoTimestamp('2026-12-06T08:30:00.000Z')) throw new Error('Expected valid ISO timestamp')
  if (isIsoTimestamp('2026-02-30T08:30:00Z')) throw new Error('Expected invalid calendar date to be rejected')
  if (isIsoTimestamp('2026-12-06T08:30:00')) throw new Error('Expected missing timezone to be rejected')
})
