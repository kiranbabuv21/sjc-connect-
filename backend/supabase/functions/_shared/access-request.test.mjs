import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { getTrustedClientIp, readBoundedJson, validateAccessRequest } from './access-request.ts'

const sampleStudent = {
  fullName: 'Alex Student',
  email: 'ALEX@example.edu',
  role: 'student',
  studentNumber: 'S12345',
}

test('accepts a bounded JSON access request with role-specific student details', async () => {
  const request = new Request('https://example.test/request', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(sampleStudent),
  })
  const parsed = await readBoundedJson(request)
  assert.equal(parsed.ok, true)
  assert.deepEqual(validateAccessRequest(parsed.value), {
    ok: true,
    value: {
      fullName: 'Alex Student',
      email: 'alex@example.edu',
      role: 'student',
      studentNumber: 'S12345',
      linkedStudentNumber: null,
      requestedDepartment: null,
    },
  })
})

test('rejects invalid roles, missing relationship fields, and honeypot submissions', () => {
  assert.equal(validateAccessRequest({ ...sampleStudent, role: 'college_admin' }).ok, false)
  assert.equal(validateAccessRequest({ fullName: 'Parent', email: 'p@example.edu', role: 'parent' }).ok, false)
  assert.deepEqual(
    validateAccessRequest({ ...sampleStudent, website: 'automated submission' }),
    { ok: false, reason: 'spam' },
  )
})

test('rejects incorrect content types, malformed JSON, and oversized bodies', async () => {
  const wrongType = await readBoundedJson(new Request('https://example.test/request', { method: 'POST', body: '{}' }))
  assert.equal(wrongType.ok, false)
  if (!wrongType.ok) assert.equal(wrongType.status, 415)

  const malformed = await readBoundedJson(new Request('https://example.test/request', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{',
  }))
  assert.equal(malformed.ok, false)
  if (!malformed.ok) assert.equal(malformed.status, 400)

  const oversized = await readBoundedJson(new Request('https://example.test/request', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: 'x'.repeat(8193),
  }))
  assert.equal(oversized.ok, false)
  if (!oversized.ok) assert.equal(oversized.status, 413)
})

test('uses only the trusted Cloudflare client-IP header for the IP bucket', () => {
  const request = new Request('https://example.test/request', {
    headers: { 'cf-connecting-ip': '203.0.113.8', 'x-forwarded-for': '198.51.100.4' },
  })
  assert.equal(getTrustedClientIp(request), '203.0.113.8')
  assert.equal(getTrustedClientIp(new Request('https://example.test/request', {
    headers: { 'x-forwarded-for': '198.51.100.4' },
  })), null)
})

test('rate-limit RPC is service-role-only and serializes email and IP buckets', () => {
  const migration = readFileSync(new URL('../../migrations/202612050002_transport_alert_reliability.sql', import.meta.url), 'utf8')
  const start = migration.indexOf('create or replace function public.submit_access_request(')
  assert.notEqual(start, -1)
  const end = migration.indexOf('$$;', start)
  const functionSql = migration.slice(start, end)
  assert.match(functionSql, /pg_advisory_xact_lock/)
  assert.match(functionSql, /coalesce\(email_count, 0\) >= 3/)
  assert.match(functionSql, /ip_limit := case when source_ip is null then 100 else 30 end/)
  assert.match(functionSql, /coalesce\(ip_count, 0\) >= ip_limit/)
  assert.match(functionSql, /global:access-requests/)
  assert.match(migration, /revoke all on function public\.submit_access_request[\s\S]*?from public, anon, authenticated/)
  assert.match(migration, /grant execute on function public\.submit_access_request[\s\S]*?to service_role/)
})
