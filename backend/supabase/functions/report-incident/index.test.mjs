import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const edgeFunction = readFileSync(new URL('./index.ts', import.meta.url), 'utf8')
const migration = readFileSync(new URL('../../migrations/202612050002_transport_alert_reliability.sql', import.meta.url), 'utf8')

test('incident endpoint delegates side effects to the idempotent database transaction', () => {
  assert.match(edgeFunction, /db\.rpc\('report_transport_incident'/)
  assert.doesNotMatch(edgeFunction, /from\('incidents'\)|from\('notifications'\)|from\('trips'\)/)
  assert.match(migration, /create unique index if not exists incidents_client_event_id_unique/)
  assert.match(migration, /where client_event_id = p_client_event_id/)
  assert.match(migration, /for update/)
  assert.match(migration, /update public\.trips set status = 'incident'/)
  assert.match(migration, /insert into public\.notifications/)
  assert.match(migration, /insert into public\.audit_logs/)
  assert.match(migration, /grant execute on function public\.report_transport_incident/)
})
