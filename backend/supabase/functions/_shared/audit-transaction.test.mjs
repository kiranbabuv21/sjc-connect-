import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const migration = readFileSync(new URL('../../migrations/202612050002_transport_alert_reliability.sql', import.meta.url), 'utf8')

function functionBody(name) {
  const start = migration.indexOf(`create or replace function public.${name}(`)
  assert.notEqual(start, -1, `${name} should be defined in the pending migration`)
  const end = migration.indexOf('$$;', start)
  assert.notEqual(end, -1, `${name} should have a closed function body`)
  return migration.slice(start, end)
}

test('attendance, trip lifecycle, fee payment, and incident RPCs write audit records in the same transaction', () => {
  for (const name of [
    'record_transport_attendance',
    'start_transport_trip',
    'finish_transport_trip',
    'record_transport_fee_payment',
    'report_transport_incident',
  ]) {
    assert.match(functionBody(name), /insert into public\.audit_logs/i)
  }
})

test('business-operation RPCs are executable only by the trusted Edge Function role', () => {
  for (const name of [
    'start_transport_trip',
    'finish_transport_trip',
    'record_transport_attendance',
    'record_transport_fee_payment',
    'report_transport_incident',
  ]) {
    assert.match(migration, new RegExp(`revoke all on function public\\.${name}[\\s\\S]*?from public, anon, authenticated`))
    assert.match(migration, new RegExp(`grant execute on function public\\.${name}[\\s\\S]*?to service_role`))
  }
})
