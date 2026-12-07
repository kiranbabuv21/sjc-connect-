import assert from 'node:assert/strict'
import test from 'node:test'
import { getInvitationRedirectUrl } from './invitation.ts'

test('builds the password-setup redirect from an HTTPS app origin', () => {
  assert.equal(
    getInvitationRedirectUrl('https://sjc.example.edu'),
    'https://sjc.example.edu/accept-invitation',
  )
})

test('allows localhost HTTP for local development', () => {
  assert.equal(
    getInvitationRedirectUrl('http://localhost:5173'),
    'http://localhost:5173/accept-invitation',
  )
})

test('rejects missing, insecure, or non-origin app URLs', () => {
  for (const appUrl of [
    undefined,
    '',
    'http://sjc.example.edu',
    'https://sjc.example.edu/path',
    'https://user:password@sjc.example.edu',
    'not a URL',
  ]) {
    assert.equal(getInvitationRedirectUrl(appUrl), null)
  }
})
