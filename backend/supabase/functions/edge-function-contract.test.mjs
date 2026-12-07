import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const functionsRoot = new URL('./', import.meta.url)
const config = readFileSync(new URL('../config.toml', import.meta.url), 'utf8')
const migrationsRoot = new URL('../migrations/', import.meta.url)

const contracts = [
  { name: 'request-account', public: true, rpc: ['submit_access_request'] },
  { name: 'invite-account', rpc: ['find_auth_user_id', 'provision_account_profile'] },
  { name: 'create-trip', rpc: ['create_scheduled_trip'] },
  { name: 'start-trip', rpc: ['start_transport_trip'] },
  { name: 'finish-trip', rpc: ['finish_transport_trip'] },
  { name: 'update-location', rpc: ['ingest_driver_location'] },
  { name: 'record-attendance', rpc: ['record_transport_attendance'] },
  { name: 'record-payment', rpc: ['record_transport_fee_payment'] },
  { name: 'report-incident', rpc: ['report_transport_incident'] },
  {
    name: 'check-trip-delays',
    rpc: [
      'claim_transport_alert_jobs',
      'complete_transport_alert_job',
      'persist_transport_trip_alerts',
      'claim_transport_notification_jobs',
      'deliver_transport_late_alert',
      'record_transport_notification_failure',
    ],
  },
]

const migrations = [
  '202610220003_role_scope_hardening.sql',
  '202610220004_account_provisioning.sql',
  '202612050002_transport_alert_reliability.sql',
].map((name) => readFileSync(new URL(name, migrationsRoot), 'utf8')).join('\n')

test('all ten deployed function entrypoints exist, use bounded JSON parsing, and match JWT policy', () => {
  for (const contract of contracts) {
    const source = readFileSync(new URL(`${contract.name}/index.ts`, functionsRoot), 'utf8')
    assert.match(source, /Deno\.serve\(/, `${contract.name} should expose a Deno handler`)
    assert.match(config, new RegExp(`\\[functions\\.${contract.name}\\]\\s+verify_jwt = ${contract.public ? 'false' : 'true'}`))
    if (contract.public) {
      assert.match(source, /readBoundedJson\(request\)/)
    } else {
      assert.match(source, /requireUser\(request\)/, `${contract.name} must authenticate callers`)
      assert.match(source, /readJsonObject\(request\)/, `${contract.name} must bound and validate request JSON`)
    }
  }
})

test('Edge Function RPC names are present in migrations and key parameter mappings stay explicit', () => {
  for (const contract of contracts) {
    const source = readFileSync(new URL(`${contract.name}/index.ts`, functionsRoot), 'utf8')
    const sharedSource = contract.name === 'check-trip-delays'
      ? readFileSync(new URL('_shared/late-alert.ts', functionsRoot), 'utf8')
        + readFileSync(new URL('_shared/late-alert-logic.ts', functionsRoot), 'utf8')
      : ''
    for (const rpc of contract.rpc) {
      assert.ok(source.includes(`'${rpc}'`) || sharedSource.includes(`'${rpc}'`), `${contract.name} should call ${rpc}`)
      assert.match(migrations, new RegExp(`create (?:or replace )?function public\\.${rpc}\\s*\\(`, 'i'), `${rpc} should exist in migrations`)
    }
  }
  const source = readFileSync(new URL('request-account/index.ts', functionsRoot), 'utf8')
  for (const parameter of [
    'p_full_name',
    'p_email',
    'p_requested_role',
    'p_student_number',
    'p_linked_student_number',
    'p_requested_department',
    'p_source_ip',
  ]) {
    assert.ok(source.includes(`${parameter}:`), `submit_access_request mapping should include ${parameter}`)
  }
})

test('service-role credentials are not referenced in frontend source', () => {
  const sourceFiles = [
    '../../../frontend/src/App.tsx',
    '../../../frontend/src/lib/supabase.ts',
    '../../../frontend/src/components/AdminWorkspace.tsx',
  ]
  for (const path of sourceFiles) {
    assert.doesNotMatch(readFileSync(new URL(path, functionsRoot), 'utf8'), /SUPABASE_SERVICE_ROLE_KEY/)
  }
})

test('new account invitations redirect all roles to password setup', () => {
  const source = readFileSync(new URL('invite-account/index.ts', functionsRoot), 'utf8')
  const redirectHelper = readFileSync(new URL('_shared/invitation.ts', functionsRoot), 'utf8')
  const app = readFileSync(new URL('../../../frontend/src/App.tsx', functionsRoot), 'utf8')
  assert.match(source, /getInvitationRedirectUrl\(Deno\.env\.get\('SJCIT_APP_URL'\)\)/)
  assert.match(source, /inviteUserByEmail\(email,\s*\{[\s\S]*?redirectTo,/)
  assert.match(redirectHelper, /\/accept-invitation/)
  assert.match(app, /pathname === '\/accept-invitation'[\s\S]*?<ResetPasswordScreen invitation/)
})
