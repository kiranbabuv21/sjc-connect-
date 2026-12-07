import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  advanceRouteProgress,
  completeTransportAlertJob,
  deliverLateAlertNotification,
  evaluateStudentTrip,
  gpsSampleTimestamp,
  getScheduledStopTimes,
  isGpsSequenceAcceptable,
  matchesStudentTripAssignment,
  persistTransportTripAlerts,
  validateGpsSample,
} from './late-alert-logic.ts'

const settings = {
  thresholdMinutes: 15,
  stopGeofenceMeters: 150,
  maxGpsAgeSeconds: 120,
  futureClockSkewSeconds: 10,
  maxGpsAccuracyMeters: 100,
}

const trip = {
  id: 'trip-a',
  routeId: 'route-a',
  vehicleId: 'vehicle-a',
  status: 'active',
  scheduledAt: '2026-12-05T02:30:00.000Z',
  startedAt: '2026-12-05T02:30:00.000Z',
  expectedArrivalAt: '2026-12-05T03:30:00.000Z',
}

const stops = [
  { id: 'stop-a', routeId: 'route-a', sequence: 1, name: 'First', plannedTime: '08:00:00', latitude: 12, longitude: 77, active: true },
  { id: 'stop-b', routeId: 'route-a', sequence: 2, name: 'Second', plannedTime: '08:15:00', latitude: 12, longitude: 77.02, active: true },
]

const assignment = {
  studentId: 'student-a',
  routeId: 'route-a',
  vehicleId: 'vehicle-a',
  stopId: 'stop-a',
  active: true,
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
}

const sample = (eventId, latitude, longitude, capturedAt, accuracyM = 5) => ({
  eventId,
  latitude,
  longitude,
  capturedAt,
  accuracyM,
})

const stopTimes = getScheduledStopTimes(trip.scheduledAt, stops)

function evaluate(overrides = {}) {
  return evaluateStudentTrip({
    studentId: 'student-a',
    trip,
    assignment,
    stop: stops[0],
    stops,
    gpsSamples: [sample('gps-latest', 12, 77, '2026-12-05T02:45:00.000Z')],
    lastReachedStopSequence: 0,
    lastReachedStopId: null,
    lastReachedStopAt: null,
    boardingAt: null,
    now: new Date('2026-12-05T02:45:30.000Z'),
    settings,
    collegeGeofence: { latitude: null, longitude: null, radiusMeters: null },
    scheduledStopTimes: stopTimes,
    tripLocalDate: '2026-12-05',
    ...overrides,
  })
}

test('rejects same-route assignments for a different vehicle', () => {
  assert.equal(matchesStudentTripAssignment(
    'student-a',
    { ...assignment, vehicleId: 'vehicle-b' },
    trip,
    stops[0],
    '2026-12-05',
  ), false)
  assert.equal(evaluate({ assignment: { ...assignment, vehicleId: 'vehicle-b' } }).status, 'detection_unavailable')
})

test('accepts a matching student, active assignment, route, vehicle, and pickup stop', () => {
  assert.equal(matchesStudentTripAssignment('student-a', assignment, trip, stops[0], '2026-12-05'), true)
})

test('interprets planned pickup in Asia/Kolkata, not UTC', () => {
  assert.equal(stopTimes.get('stop-a'), '2026-12-05T02:30:00.000Z')
})

test('advances planned stop date across local midnight', () => {
  const nightTrip = { ...trip, scheduledAt: '2026-12-05T18:00:00.000Z' }
  const nightStops = [
    { ...stops[0], plannedTime: '23:45:00' },
    { ...stops[1], plannedTime: '00:10:00' },
  ]
  const times = getScheduledStopTimes(nightTrip.scheduledAt, nightStops)
  assert.equal(times.get('stop-a'), '2026-12-05T18:15:00.000Z')
  assert.equal(times.get('stop-b'), '2026-12-05T18:40:00.000Z')
})

test('rejects stale GPS', () => {
  assert.deepEqual(validateGpsSample(
    sample('old', 12, 77, '2026-12-05T02:00:00.000Z'),
    new Date('2026-12-05T02:05:00.000Z'),
    settings,
  ), { valid: false, reason: 'GPS sample is stale.' })
})

test('rejects a future timestamp beyond the configured clock skew', () => {
  assert.deepEqual(validateGpsSample(
    sample('future', 12, 77, '2026-12-05T02:00:20.000Z'),
    new Date('2026-12-05T02:00:00.000Z'),
    settings,
  ), { valid: false, reason: 'GPS timestamp is too far in the future.' })
})

test('rejects poor GPS accuracy', () => {
  assert.equal(validateGpsSample(
    sample('inaccurate', 12, 77, '2026-12-05T02:00:00.000Z', 101),
    new Date('2026-12-05T02:00:01.000Z'),
    settings,
  ).valid, false)
})

test('rejects duplicate and out-of-order GPS events', () => {
  const next = sample('event-2', 12, 77, '2026-12-05T02:01:00.000Z')
  assert.equal(isGpsSequenceAcceptable(next, null, new Set(['event-2'])).reason, 'duplicate')
  assert.equal(isGpsSequenceAcceptable(next, '2026-12-05T02:02:00.000Z', new Set()).reason, 'out_of_order')
  assert.equal(isGpsSequenceAcceptable(next, '2026-12-05T02:00:00.000Z', new Set()).accepted, true)
})

test('reads legacy GPS rows through recorded_at while capture-time backfill is incomplete', () => {
  assert.equal(gpsSampleTimestamp(null, '2026-12-05T02:30:00.000Z'), '2026-12-05T02:30:00.000Z')
  assert.equal(gpsSampleTimestamp('2026-12-05T02:29:59.000Z', '2026-12-05T02:30:00.000Z'), '2026-12-05T02:29:59.000Z')
})

test('identifies an approaching pickup using the configured stop geofence', () => {
  const approaching = sample('approach', 12, 77.017, '2026-12-05T02:44:00.000Z')
  const result = evaluate({
    assignment: { ...assignment, stopId: 'stop-b' },
    stop: stops[1],
    gpsSamples: [approaching],
    now: new Date('2026-12-05T02:44:30.000Z'),
  })
  assert.equal(result.status, 'approaching_pickup')
})

test('recognizes a passed stop only after a later route stop is reached', () => {
  assert.equal(advanceRouteProgress(stops, [
    sample('skip-ahead', 12, 77.02, '2026-12-05T02:40:00.000Z'),
  ], 0, settings.stopGeofenceMeters).sequence, 0)
  const progress = advanceRouteProgress(stops, [
    sample('first', 12, 77, '2026-12-05T02:30:00.000Z'),
    sample('second', 12, 77.02, '2026-12-05T02:40:00.000Z'),
  ], 0, settings.stopGeofenceMeters)
  assert.equal(progress.sequence, 2)
  const result = evaluate({
    gpsSamples: [
      sample('first', 12, 77, '2026-12-05T02:30:00.000Z'),
      sample('second', 12, 77.02, '2026-12-05T02:40:00.000Z'),
      sample('latest', 12, 77.02, '2026-12-05T02:49:30.000Z'),
    ],
    lastReachedStopSequence: progress.sequence,
    lastReachedStopId: progress.reachedStop.id,
    lastReachedStopAt: progress.reachedAt,
    now: new Date('2026-12-05T02:50:00.000Z'),
  })
  assert.equal(result.status, 'pickup_missed')
})

test('projects only an observed route-schedule delay and never invents an ETA', () => {
  const result = evaluate({
    assignment: { ...assignment, stopId: 'stop-a' },
    stop: stops[0],
    gpsSamples: [
      sample('first', 12, 77, '2026-12-05T02:50:00.000Z'),
      sample('second', 12, 77.02, '2026-12-05T03:10:00.000Z'),
    ],
    lastReachedStopSequence: 2,
    lastReachedStopId: 'stop-b',
    lastReachedStopAt: '2026-12-05T03:10:00.000Z',
    boardingAt: '2026-12-05T02:51:00.000Z',
    now: new Date('2026-12-05T03:10:30.000Z'),
  })
  assert.equal(result.status, 'predicted_arrival_delay')
  assert.equal(result.predictedCollegeArrivalAt, '2026-12-05T03:55:00.000Z')
  assert.equal(evaluate({
    trip: { ...trip, expectedArrivalAt: null },
    assignment: { ...assignment, stopId: 'stop-a' },
    stop: stops[0],
    gpsSamples: [
      sample('first', 12, 77, '2026-12-05T02:50:00.000Z'),
      sample('second', 12, 77.02, '2026-12-05T03:10:00.000Z'),
    ],
    lastReachedStopSequence: 2,
    lastReachedStopId: 'stop-b',
    lastReachedStopAt: '2026-12-05T03:10:00.000Z',
    boardingAt: '2026-12-05T02:51:00.000Z',
    now: new Date('2026-12-05T03:10:30.000Z'),
  }).predictedCollegeArrivalAt, null)
})

test('confirms late arrival only inside a configured, accurate college geofence', () => {
  const result = evaluate({
    gpsSamples: [sample('campus', 12, 77, '2026-12-05T03:35:00.000Z', 5)],
    collegeGeofence: { latitude: 12, longitude: 77, radiusMeters: 100 },
    now: new Date('2026-12-05T03:35:10.000Z'),
  })
  assert.equal(result.status, 'confirmed_late_arrival')
  assert.equal(result.actualCollegeArrivalAt, '2026-12-05T03:35:00.000Z')
  assert.equal(evaluate({
    gpsSamples: [sample('no-campus', 12, 77, '2026-12-05T03:35:00.000Z')],
    now: new Date('2026-12-05T03:35:10.000Z'),
  }).actualCollegeArrivalAt, null)
})

test('does not confirm arrival when the college geofence is absent', () => {
  assert.notEqual(evaluate({
    gpsSamples: [sample('campus', 12, 77, '2026-12-05T03:35:00.000Z')],
    now: new Date('2026-12-05T03:35:10.000Z'),
  }).status, 'confirmed_late_arrival')
})

test('completed and cancelled trips close detection instead of evaluating GPS', () => {
  assert.equal(evaluate({ trip: { ...trip, status: 'completed' }, gpsSamples: [] }).status, 'trip_completed')
  assert.equal(evaluate({ trip: { ...trip, status: 'cancelled' }, gpsSamples: [] }).status, 'trip_cancelled')
})

test('missing timetable, stop coordinates, assignment, or GPS is unavailable rather than an invented delay', () => {
  assert.equal(evaluate({ assignment: null }).status, 'detection_unavailable')
  assert.equal(evaluate({ stop: { ...stops[0], plannedTime: null } }).status, 'detection_unavailable')
  assert.equal(evaluate({ stop: { ...stops[0], latitude: null } }).status, 'detection_unavailable')
  assert.equal(evaluate({ gpsSamples: [] }).status, 'detection_unavailable')
})

function makeNotificationQueue() {
  let tripStatus = 'active'
  let token = 'delivery-claim-1'
  let pending = true
  let failNextDelivery = true
  let notificationExists = false
  let attempts = 0

  return {
    get state() {
      return { tripStatus, pending, notificationExists, attempts }
    },
    completeTrip(status) {
      tripStatus = status
    },
    async claim() {
      if (!pending || token) return null
      token = `delivery-claim-${attempts + 1}`
      return token
    },
    async rpc(name, args) {
      if (name === 'deliver_transport_late_alert') {
        if (!pending || args.target_claim_token !== token) return { data: null, error: { message: 'stale delivery claim' } }
        if (failNextDelivery) {
          failNextDelivery = false
          return { data: null, error: { message: 'temporary insert failure' } }
        }
        notificationExists = true
        pending = false
        token = ''
        return { data: { delivered: true }, error: null }
      }
      if (name === 'record_transport_notification_failure') {
        if (!pending || args.target_claim_token !== token) return { data: false, error: null }
        attempts += 1
        token = ''
        return { data: true, error: null }
      }
      return { data: null, error: null }
    },
  }
}

for (const terminalStatus of ['completed', 'cancelled']) {
  test(`notification failure remains retryable after trip ${terminalStatus}`, async () => {
    const queue = makeNotificationQueue()
    await assert.rejects(
      deliverLateAlertNotification({ rpc: queue.rpc.bind(queue) }, 'alert-a', 'delivery-claim-1'),
      /scheduled for retry/,
    )
    queue.completeTrip(terminalStatus)
    const retryToken = await queue.claim()
    assert.ok(retryToken)
    assert.equal((await deliverLateAlertNotification(
      { rpc: queue.rpc.bind(queue) },
      'alert-a',
      retryToken,
    )).delivered, true)
    assert.equal(queue.state.tripStatus, terminalStatus)
    assert.equal(queue.state.pending, false)
    assert.equal(queue.state.notificationExists, true)
  })
}

test('duplicate notification delivery cannot produce a second notification', async () => {
  let pending = true
  let inserts = 0
  let token = 'delivery-claim'
  const db = {
    async rpc(name, args) {
      if (name === 'deliver_transport_late_alert') {
        await new Promise((resolve) => setTimeout(resolve, 5))
        if (!pending || args.target_claim_token !== token) {
          return { data: null, error: { message: 'stale delivery claim' } }
        }
        pending = false
        token = ''
        inserts += 1
        return { data: { delivered: true }, error: null }
      }
      if (name === 'record_transport_notification_failure') return { data: false, error: null }
      return { data: null, error: null }
    },
  }
  const attempts = await Promise.allSettled([
    deliverLateAlertNotification(db, 'alert-a', 'delivery-claim'),
    deliverLateAlertNotification(db, 'alert-a', 'delivery-claim'),
  ])
  assert.equal(attempts.filter((attempt) => attempt.status === 'fulfilled').length, 1)
  assert.equal(inserts, 1)
})

test('expired trip-job lease fences stale completion and accepts the current worker', async () => {
  let now = 0
  let token = null
  let leaseUntil = 0
  let generation = 0
  const claim = () => {
    if (leaseUntil > now) return null
    generation += 1
    token = `worker-${generation}`
    leaseUntil = now + 10
    return token
  }
  const db = {
    async rpc(name, args) {
      assert.equal(name, 'complete_transport_alert_job')
      if (args.target_claim_token !== token || leaseUntil <= now) return { data: false, error: null }
      if (args.succeeded) {
        token = null
        return { data: true, error: null }
      }
      return { data: true, error: null }
    },
  }

  const workerA = claim()
  now += 11
  const workerB = claim()
  assert.equal(workerA, 'worker-1')
  assert.equal(workerB, 'worker-2')
  assert.equal(await completeTransportAlertJob(db, 'trip-a', workerA, true, null), false)
  assert.equal(token, workerB)
  assert.equal(await completeTransportAlertJob(db, 'trip-a', workerB, true, null), true)
  assert.equal(token, null)
})

test('stale worker progress is rejected without replacing the newer cursor or stop sequence', async () => {
  let claimToken = 'worker-b'
  const progress = { gpsId: 20, sequence: 4 }
  const db = {
    async rpc(name, args) {
      assert.equal(name, 'persist_transport_trip_alerts')
      if (args.target_claim_token !== claimToken) return { data: false, error: null }
      progress.gpsId = Math.max(progress.gpsId, args.progress_cursor_id)
      progress.sequence = Math.max(progress.sequence, args.reached_stop_sequence)
      return { data: true, error: null }
    },
  }
  await assert.rejects(persistTransportTripAlerts(db, {
    target_trip_id: 'trip-a',
    target_claim_token: 'worker-a',
    alert_payloads: [],
    progress_cursor_id: 8,
    progress_cursor_at: '2026-12-05T02:30:00.000Z',
    reached_stop_sequence: 2,
    reached_stop_id: 'stop-b',
    reached_stop_at: '2026-12-05T02:30:00.000Z',
  }), /claim expired/)
  assert.deepEqual(progress, { gpsId: 20, sequence: 4 })
})

test('migration RLS policies bind drivers to exact trips and HODs to their mapped active department', () => {
  const migration = readFileSync(new URL('../../migrations/202612050002_transport_alert_reliability.sql', import.meta.url), 'utf8')
  const policyBody = (name) => {
    const start = migration.indexOf(`create policy "${name}"`)
    assert.notEqual(start, -1, `missing ${name} policy`)
    return migration.slice(start, migration.indexOf(';', start))
  }
  const passengerPolicy = policyBody('trip passengers visible by exact relationship')
  assert.match(passengerPolicy, /t\.id = trip_passengers\.trip_id\s+and t\.driver_user_id = auth\.uid\(\)/)
  const alertPolicy = policyBody('late alerts visible by exact relationship')
  assert.match(alertPolicy, /t\.id = transport_late_alerts\.trip_id\s+and t\.driver_user_id = auth\.uid\(\)/)
  assert.match(alertPolicy, /s\.department_id = transport_late_alerts\.department_id/)
  assert.match(alertPolicy, /p\.active and p\.role = 'hod' and p\.department_id = s\.department_id/)
  assert.match(alertPolicy, /d\.hod_user_id = p\.id/)
  assert.match(migration, /create unique index if not exists notifications_transport_late_alert_unique_idx/)
  assert.match(migration, /for update of a/)
  assert.match(migration, /for update of j skip locked/)
  const tripFunctionStart = migration.indexOf('create or replace function public.can_view_trip')
  const tripFunctionEnd = migration.indexOf('$$;', tripFunctionStart)
  const tripFunction = migration.slice(tripFunctionStart, tripFunctionEnd)
  assert.match(tripFunction, /t\.id = target_trip_id and t\.driver_user_id = auth\.uid\(\)/)
  assert.doesNotMatch(tripFunction, /public\.can_view_student\(tp\.student_id\)/)
})

test('notification delivery jobs survive trip closure and use claim fencing', () => {
  const migration = readFileSync(new URL('../../migrations/202612050002_transport_alert_reliability.sql', import.meta.url), 'utf8')
  const lifecycleStart = migration.indexOf('create or replace function public.transport_trip_alert_lifecycle')
  const lifecycleEnd = migration.indexOf('$$;', lifecycleStart)
  const lifecycleFunction = migration.slice(lifecycleStart, lifecycleEnd)
  assert.match(lifecycleFunction, /delete from public\.transport_alert_jobs where trip_id = new\.id/)
  assert.doesNotMatch(lifecycleFunction, /delete from public\.transport_notification_jobs/)
  assert.match(migration, /a\.status in \([\s\S]*?'trip_completed', 'trip_cancelled'/)
  assert.match(migration, /j\.claim_token = target_claim_token[\s\S]*?j\.locked_until > clock_timestamp\(\)/)
  assert.match(migration, /for update of j skip locked/)
  const failureStart = migration.indexOf('create or replace function public.record_transport_notification_failure')
  const failureEnd = migration.indexOf('$$;', failureStart)
  const failureFunction = migration.slice(failureStart, failureEnd)
  assert.match(failureFunction, /j\.claim_token = target_claim_token/)
  assert.match(failureFunction, /j\.locked_until > clock_timestamp\(\)/)
  assert.match(migration, /on conflict \(transport_late_alert_id\) where transport_late_alert_id is not null\s+do nothing/)
  assert.match(migration, /create unique index if not exists notifications_transport_late_alert_unique_idx/)
})

test('trip progress persistence fences workers and prevents cursor or stop-sequence regression', () => {
  const migration = readFileSync(new URL('../../migrations/202612050002_transport_alert_reliability.sql', import.meta.url), 'utf8')
  const start = migration.indexOf('create or replace function public.persist_transport_trip_alerts')
  const end = migration.indexOf('$$;', start)
  const persistFunction = migration.slice(start, end)
  assert.match(persistFunction, /j\.claim_token = target_claim_token/)
  assert.match(persistFunction, /j\.locked_until > clock_timestamp\(\)/)
  assert.match(persistFunction, /for update of j/)
  assert.match(persistFunction, /greatest\(\s*transport_trip_progress\.last_reached_stop_sequence/)
  assert.match(persistFunction, /greatest\(transport_trip_progress\.last_processed_gps_id/)
})

test('GPS capture history uses bounded backfill without requiring old rows to be rewritten', () => {
  const migration = readFileSync(new URL('../../migrations/202612050002_transport_alert_reliability.sql', import.meta.url), 'utf8')
  const backfillStart = migration.indexOf('create or replace function public.backfill_gps_capture_timestamps')
  const backfillEnd = migration.indexOf('$$;', backfillStart)
  const backfillFunction = migration.slice(backfillStart, backfillEnd)
  assert.match(backfillFunction, /where g\.captured_at is null/)
  assert.match(backfillFunction, /order by g\.id\s+limit greatest\(1, least\(coalesce\(batch_limit, 500\), 5000\)\)/)
  assert.match(backfillFunction, /for update skip locked/)
  assert.match(backfillFunction, /set captured_at = g\.recorded_at/)
  assert.match(migration, /gps_locations_pending_capture_idx[\s\S]*?where captured_at is null/)
  assert.doesNotMatch(migration, /alter column captured_at set not null/i)
  assert.doesNotMatch(migration, /update public\.gps_locations\s+set captured_at = recorded_at/i)
})

test('the original notification immutability trigger remains without a duplicate trigger', () => {
  const migration = readFileSync(new URL('../../migrations/202612050002_transport_alert_reliability.sql', import.meta.url), 'utf8')
  const initialSchema = readFileSync(new URL('../../migrations/202610220001_initial_schema.sql', import.meta.url), 'utf8')
  assert.match(initialSchema, /create trigger notification_content_immutable/)
  assert.match(migration, /create or replace function public\.prevent_notification_content_update/)
  assert.doesNotMatch(migration, /create trigger[\s\S]*?execute function public\.prevent_notification_content_update/i)
  assert.doesNotMatch(migration, /drop trigger if exists notifications_prevent_content_update/)
  assert.doesNotMatch(migration, /drop trigger if exists notification_content_immutable/)
})
