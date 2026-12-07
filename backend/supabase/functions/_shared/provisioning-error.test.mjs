import assert from 'node:assert/strict'
import test from 'node:test'
import { getProvisioningFailure } from './provisioning-error.ts'

test('explains when a student number has no matching active unlinked student record', () => {
  const failure = getProvisioningFailure('No unlinked active student record matches that student number')
  assert.equal(failure.status, 400)
  assert.match(failure.message, /Administration → Students/)
})

test('directs existing profiles to account management', () => {
  const failure = getProvisioningFailure('This Auth account already has an SJCIT profile; manage its access in User accounts')
  assert.equal(failure.status, 409)
  assert.match(failure.message, /User accounts/)
})

test('does not expose unexpected database errors', () => {
  const failure = getProvisioningFailure('internal database details')
  assert.equal(failure.status, 400)
  assert.doesNotMatch(failure.message, /internal database details/)
})
