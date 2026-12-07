import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const initialSchema = readFileSync(new URL('../../migrations/202610220001_initial_schema.sql', import.meta.url), 'utf8')
const operationsMigration = readFileSync(new URL('../../migrations/202610220002_sjcit_operations.sql', import.meta.url), 'utf8')
const roleMigration = readFileSync(new URL('../../migrations/202610220003_role_scope_hardening.sql', import.meta.url), 'utf8')
const accountMigration = readFileSync(new URL('../../migrations/202610220004_account_provisioning.sql', import.meta.url), 'utf8')
const latestMigration = readFileSync(new URL('../../migrations/202612050002_transport_alert_reliability.sql', import.meta.url), 'utf8')

function functionBody(sql, name) {
  const start = sql.indexOf(`create or replace function public.${name}(`)
  assert.notEqual(start, -1, `${name} definition should exist`)
  const end = sql.indexOf('$$;', start)
  assert.notEqual(end, -1, `${name} definition should be closed`)
  return sql.slice(start, end)
}

function policyBody(name) {
  const start = latestMigration.indexOf(`create policy "${name}"`)
  assert.notEqual(start, -1, `${name} policy should exist`)
  const end = latestMigration.indexOf(';', start)
  return latestMigration.slice(start, end)
}

test('active profiles scope student reads to self, verified guardians, department HODs, or their own trips', () => {
  const body = functionBody(latestMigration, 'can_view_student')
  assert.match(body, /public\.current_user_active\(\)/)
  assert.match(body, /s\.user_id = auth\.uid\(\)/)
  assert.match(body, /gl\.verified_at is not null/)
  assert.match(body, /p\.role = 'hod'/)
  assert.match(body, /d\.hod_user_id = p\.id/)
  assert.match(body, /t\.driver_user_id = auth\.uid\(\)/)
  assert.match(body, /t\.status in \('scheduled', 'active', 'delayed', 'incident'\)/)
})

test('HOD, guardian, and driver trip visibility is relationship-scoped', () => {
  const tripVisibility = functionBody(latestMigration, 'can_view_trip')
  assert.match(tripVisibility, /t\.id = target_trip_id and t\.driver_user_id = auth\.uid\(\)/)
  assert.match(tripVisibility, /p\.role = 'hod'/)
  assert.match(tripVisibility, /d\.hod_user_id = p\.id/)
  assert.match(tripVisibility, /public\.can_view_family_student\(tp\.student_id\)/)

  const passengerPolicy = policyBody('trip passengers visible by exact relationship')
  assert.match(passengerPolicy, /t\.id = trip_passengers\.trip_id/)
  assert.match(passengerPolicy, /t\.driver_user_id = auth\.uid\(\)/)
  assert.match(passengerPolicy, /d\.hod_user_id = p\.id/)
})

test('student and parent scope requires own identity or a verified guardian link', () => {
  const familyVisibility = functionBody(accountMigration, 'can_view_family_student')
  assert.match(familyVisibility, /public\.current_user_active\(\)/)
  assert.match(familyVisibility, /s\.user_id = auth\.uid\(\)/)
  assert.match(familyVisibility, /gl\.guardian_user_id = auth\.uid\(\)/)
  assert.match(familyVisibility, /gl\.verified_at is not null/)
})

test('HOD alerts and notifications are department- and recipient-scoped', () => {
  const alerts = policyBody('late alerts visible by exact relationship')
  assert.match(alerts, /s\.department_id = transport_late_alerts\.department_id/)
  assert.match(alerts, /p\.role = 'hod'/)
  assert.match(alerts, /d\.hod_user_id = p\.id/)

  const notifications = policyBody('active users see their own notifications')
  assert.match(notifications, /public\.current_user_active\(\)/)
  assert.match(notifications, /recipient_user_id = auth\.uid\(\)/)
})

test('administrator and transport-manager capabilities remain distinct', () => {
  const staff = functionBody(initialSchema, 'is_staff')
  const admin = functionBody(initialSchema, 'is_admin')
  assert.match(staff, /'college_admin', 'transport_manager'/)
  assert.match(admin, /current_role\(\) = 'college_admin'/)
  assert.match(roleMigration, /create policy "college admin manages student records"/)
  assert.match(operationsMigration, /create policy "college admin manages departments"/)
  assert.match(operationsMigration, /create policy "staff manage route stops"/)
})

test('database mutation RPCs are not executable by anon or authenticated roles', () => {
  for (const name of [
    'start_transport_trip',
    'finish_transport_trip',
    'record_transport_attendance',
    'record_transport_fee_payment',
    'report_transport_incident',
    'submit_access_request',
  ]) {
    assert.match(latestMigration, new RegExp(`revoke all on function public\\.${name}[\\s\\S]*?from public, anon, authenticated`))
    assert.match(latestMigration, new RegExp(`grant execute on function public\\.${name}[\\s\\S]*?to service_role`))
  }
})
