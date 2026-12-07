import assert from 'node:assert/strict'
import test from 'node:test'
import { writeAuditLog } from './audit.ts'

const record = {
  actor_user_id: 'actor-1',
  action: 'trip.started',
  entity_type: 'trip',
  entity_id: 'trip-1',
  details: { status: 'active' },
}

test('writes the complete audit record when insertion succeeds', async () => {
  let inserted
  await writeAuditLog(async (value) => {
    inserted = value
    return { error: null }
  }, record)
  assert.deepEqual(inserted, record)
})

test('surfaces an audit insertion failure without returning database details to callers', async () => {
  const originalError = console.error
  const logged = []
  console.error = (message) => logged.push(message)
  try {
    await assert.rejects(
      writeAuditLog(async () => ({ error: { message: 'private database detail' } }), record),
      { message: 'Audit log could not be recorded' },
    )
  } finally {
    console.error = originalError
  }
  assert.equal(logged.length, 1)
  assert.match(logged[0], /private database detail/)
})
