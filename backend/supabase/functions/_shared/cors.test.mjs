import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildCorsHeaders,
  buildCorsPreflightResponse,
  normalizeAllowedOrigin,
  parseAllowedOrigins,
  resolveCorsOrigin,
} from './cors.ts'

test('parseAllowedOrigins splits comma-separated CORS_ORIGINS, trims whitespace, and validates origins', () => {
  const originalError = console.error
  console.error = () => {}
  try {
    const origins = parseAllowedOrigins(
      ' https://sjc-connectt.vercel.app , http://localhost:5173 , ',
      'https://fallback.example.edu',
    )
    assert.deepEqual([...origins], [
      'https://sjc-connectt.vercel.app',
      'http://localhost:5173',
    ])
  } finally {
    console.error = originalError
  }
})

test('parseAllowedOrigins falls back to SJCIT_APP_URL when CORS_ORIGINS is unset or blank', () => {
  const originalError = console.error
  console.error = () => {}
  try {
    assert.deepEqual(
      [...parseAllowedOrigins(undefined, 'https://sjc-connectt.vercel.app')],
      ['https://sjc-connectt.vercel.app'],
    )
    assert.deepEqual(
      [...parseAllowedOrigins('   ', 'https://sjc-connectt.vercel.app')],
      ['https://sjc-connectt.vercel.app'],
    )
  } finally {
    console.error = originalError
  }
})

test('normalizeAllowedOrigin rejects wildcards, non-loopback HTTP, paths, credentials, and queries', () => {
  assert.equal(normalizeAllowedOrigin('*'), null)
  assert.equal(normalizeAllowedOrigin('https://*.vercel.app'), null)
  assert.equal(normalizeAllowedOrigin('http://sjc-connectt.vercel.app'), null)
  assert.equal(normalizeAllowedOrigin('https://sjc-connectt.vercel.app/path'), null)
  assert.equal(normalizeAllowedOrigin('https://user:pass@sjc-connectt.vercel.app'), null)
  assert.equal(normalizeAllowedOrigin('https://sjc-connectt.vercel.app?foo=bar'), null)
  assert.equal(normalizeAllowedOrigin('http://127.0.0.1:5173'), 'http://127.0.0.1:5173')
})

test('buildCorsHeaders returns exact matching request Origin and omits Access-Control-Allow-Origin for disallowed origins', () => {
  const allowed = parseAllowedOrigins('https://sjc-connectt.vercel.app,http://localhost:5173')

  const localHeaders = buildCorsHeaders(
    new Request('https://example.supabase.co/functions/v1/record-attendance', {
      method: 'POST',
      headers: { Origin: 'http://localhost:5173' },
    }),
    allowed,
  )
  assert.equal(localHeaders['Access-Control-Allow-Origin'], 'http://localhost:5173')
  assert.equal(localHeaders['Vary'], 'Origin')

  const prodHeaders = buildCorsHeaders(
    new Request('https://example.supabase.co/functions/v1/record-attendance', {
      method: 'POST',
      headers: { Origin: 'https://sjc-connectt.vercel.app' },
    }),
    allowed,
  )
  assert.equal(prodHeaders['Access-Control-Allow-Origin'], 'https://sjc-connectt.vercel.app')
  assert.equal(prodHeaders['Vary'], 'Origin')

  const evilHeaders = buildCorsHeaders(
    new Request('https://example.supabase.co/functions/v1/record-attendance', {
      method: 'POST',
      headers: { Origin: 'https://sjc-connectt.vercel.app.evil.com' },
    }),
    allowed,
  )
  assert.equal(evilHeaders['Access-Control-Allow-Origin'], undefined)
  assert.equal(evilHeaders['Vary'], 'Origin')

  assert.equal(
    resolveCorsOrigin(
      new Request('https://example.supabase.co/functions/v1/record-attendance', {
        method: 'POST',
        headers: { Origin: 'http://localhost:5174' },
      }),
      allowed,
    ),
    null,
  )
})

test('buildCorsPreflightResponse allows matching origins and rejects disallowed origins', () => {
  const allowed = parseAllowedOrigins('https://sjc-connectt.vercel.app,http://localhost:5173')

  const okPreflight = buildCorsPreflightResponse(
    new Request('https://example.supabase.co/functions/v1/record-attendance', {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5173' },
    }),
    allowed,
  )
  assert.equal(okPreflight.status, 200)
  assert.equal(okPreflight.headers.get('Access-Control-Allow-Origin'), 'http://localhost:5173')
  assert.equal(okPreflight.headers.get('Access-Control-Allow-Methods'), 'POST, OPTIONS')
  assert.match(okPreflight.headers.get('Access-Control-Allow-Headers') ?? '', /authorization/i)

  const deniedPreflight = buildCorsPreflightResponse(
    new Request('https://example.supabase.co/functions/v1/record-attendance', {
      method: 'OPTIONS',
      headers: { Origin: 'https://untrusted.example' },
    }),
    allowed,
  )
  assert.equal(deniedPreflight.status, 403)
  assert.equal(deniedPreflight.headers.get('Access-Control-Allow-Origin'), null)
  assert.equal(deniedPreflight.headers.get('Vary'), 'Origin')
})
