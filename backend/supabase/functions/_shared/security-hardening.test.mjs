import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const migration = readFileSync(new URL('../../migrations/202612060001_operational_write_hardening.sql', import.meta.url), 'utf8')
const rollback = readFileSync(new URL('../../rollback/202612060001_operational_write_hardening.rollback.sql', import.meta.url), 'utf8')
const authSource = readFileSync(new URL('./auth.ts', import.meta.url), 'utf8')
const corsSource = readFileSync(new URL('./cors.ts', import.meta.url), 'utf8')
const adminWorkspace = readFileSync(new URL('../../../../frontend/src/components/AdminWorkspace.tsx', import.meta.url), 'utf8')

test('anonymous table grants are revoked without changing authenticated reads', () => {
  assert.match(migration, /revoke all privileges on table[\s\S]*?from anon;/i)
  assert.match(migration, /grant select on table[\s\S]*?public\.transport_fee_payments[\s\S]*?to authenticated;/i)
  assert.match(migration, /grant select, insert, update on table public\.transport_fees to authenticated;/i)
})

test('invariant-sensitive operational tables have no direct authenticated write policy', () => {
  for (const policy of [
    'staff manage trips',
    'staff manage trip passengers',
    'staff manage incidents',
    'staff manage transport assignments',
    'staff manage fee payments',
  ]) {
    assert.match(migration, new RegExp(`drop policy if exists "${policy}"`, 'i'))
  }
  assert.match(migration, /college administrators insert fees[\s\S]*?with check \(public\.is_admin\(\)\)/i)
  assert.match(migration, /college administrators update fees[\s\S]*?using \(public\.is_admin\(\)\)[\s\S]*?with check \(public\.is_admin\(\)\)/i)
  assert.doesNotMatch(migration, /grant[^;]*delete[^;]*transport_fees/i)
  assert.doesNotMatch(migration, /drop policy if exists "staff manage (vehicles|routes|route stops)"/i)
})

test('fee policy creation and incident administration are safe after write hardening', () => {
  assert.match(migration, /drop policy if exists "college administrators insert fees"[\s\S]*?drop policy if exists "college administrators update fees"[\s\S]*?create policy "college administrators insert fees"/i)
  assert.match(adminWorkspace, /module !== 'incidents' && module !== 'assignments'[\s\S]*?<button className="icon-button"/)
  assert.match(adminWorkspace, /resolved incident history is read-only/i)
})

test('rollback restores the prior grants and write policies', () => {
  for (const policy of [
    'staff manage trips',
    'staff manage trip passengers',
    'staff manage incidents',
    'staff manage transport assignments',
    'staff manage fee payments',
    'staff manage fees',
  ]) {
    assert.match(rollback, new RegExp(`create policy "${policy}"`, 'i'))
  }
  assert.match(rollback, /grant all privileges on table[\s\S]*?to anon;/i)
  assert.match(rollback, /grant all privileges on table[\s\S]*?public\.transport_fees[\s\S]*?to authenticated;/i)
})

test('CORS is bound to configured origins from CORS_ORIGINS or SJCIT_APP_URL, never a wildcard', () => {
  assert.match(authSource, /Deno\.env\.get\('CORS_ORIGINS'\)/)
  assert.match(authSource, /Deno\.env\.get\('SJCIT_APP_URL'\)/)
  assert.match(corsSource, /'Access-Control-Allow-Origin': matchedOrigin/)
  assert.doesNotMatch(authSource, /'Access-Control-Allow-Origin':\s*'\*'/)
  assert.doesNotMatch(corsSource, /'Access-Control-Allow-Origin':\s*'\*'/)
})
