import assert from 'node:assert/strict'
import test from 'node:test'
import { getInvitationFailure } from './invitation-error.ts'

test('reports mail delivery failures as an Auth SMTP configuration issue', () => {
  assert.deepEqual(getInvitationFailure({
    status: 500,
    message: 'Error sending invite email',
  }, false), {
    status: 502,
    message: 'Supabase Auth could not send the invitation email. Check the project SMTP settings and invitation redirect URL, then review the function logs.',
  })
})

test('does not tell users with non-team email addresses their address is invalid', () => {
  const result = getInvitationFailure({
    status: 400,
    message: 'Email address not authorized',
  }, false)
  assert.equal(result.status, 502)
  assert.match(result.message, /SMTP settings/)
})

test('reports invitation throttling with a retryable status', () => {
  assert.equal(getInvitationFailure({
    status: 429,
    code: 'over_email_send_rate_limit',
  }, false).status, 429)
})

test('does not expose Auth errors when account lookup also fails', () => {
  const result = getInvitationFailure({ status: 500, message: 'internal details' }, true)
  assert.equal(result.status, 500)
  assert.doesNotMatch(result.message, /internal details/)
})
