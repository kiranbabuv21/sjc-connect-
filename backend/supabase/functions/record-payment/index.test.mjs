import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const edgeFunction = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
const migration = readFileSync(new URL('../../migrations/202612050002_transport_alert_reliability.sql', import.meta.url), 'utf8')

test('payment retries use a fenced database transaction and cannot overpay', () => {
  assert.match(edgeFunction, /db\.rpc\('record_transport_fee_payment'/)
  assert.doesNotMatch(edgeFunction, /from\('transport_fee_payments'\)\.insert/)
  assert.match(migration, /create unique index if not exists transport_fee_payments_client_event_id_unique/)
  assert.match(migration, /pg_advisory_xact_lock\(hashtextextended\(p_client_event_id::text, 0\)\)/)
  assert.match(migration, /from public\.transport_fees[\s\S]*?for update/)
  assert.match(migration, /already_paid \+ p_amount > fee_total/)
  assert.match(migration, /grant execute on function public\.record_transport_fee_payment/)
})
