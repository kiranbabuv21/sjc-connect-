import assert from 'node:assert/strict'
import test from 'node:test'
import { getMissingPassengerDropoffs, getPredictedDelayMinutes, isAttendanceEligibleTripStatus, isPickupDeadlineMissed, isStudentAssignedToTrip } from './trip-workflow.ts'

test('attendance is allowed only for active and delayed trips', () => {
  assert.equal(isAttendanceEligibleTripStatus('scheduled'), false)
  assert.equal(isAttendanceEligibleTripStatus('active'), true)
  assert.equal(isAttendanceEligibleTripStatus('delayed'), true)
  assert.equal(isAttendanceEligibleTripStatus('incident'), false)
  assert.equal(isAttendanceEligibleTripStatus('completed'), false)
})

test('completion requires drop-off for every assigned passenger', () => {
  assert.deepEqual(
    getMissingPassengerDropoffs(['student-a', 'student-b', 'student-c'], ['student-a']),
    ['student-b', 'student-c'],
  )
  assert.deepEqual(
    getMissingPassengerDropoffs(['student-a', 'student-b'], ['student-a', 'student-b']),
    [],
  )
})

test('trip creation requires active student assignments matching route, vehicle, and trip date', () => {
  const assignment = {
    active: true,
    routeId: 'route-1',
    vehicleId: 'vehicle-1',
    effectiveFrom: '2026-12-01',
    effectiveTo: '2026-12-31',
  }
  assert.equal(isStudentAssignedToTrip(assignment, 'route-1', 'vehicle-1', '2026-12-06'), true)
  assert.equal(isStudentAssignedToTrip(assignment, 'route-2', 'vehicle-1', '2026-12-06'), false)
  assert.equal(isStudentAssignedToTrip(assignment, 'route-1', 'vehicle-2', '2026-12-06'), false)
  assert.equal(isStudentAssignedToTrip(assignment, 'route-1', 'vehicle-1', '2027-01-01'), false)
  assert.equal(isStudentAssignedToTrip(null, 'route-1', 'vehicle-1', '2026-12-06'), false)
})

test('student is not late before the configurable pickup deadline', () => {
  assert.equal(
    isPickupDeadlineMissed('2026-12-05T08:00:00.000Z', '2026-12-05T08:14:59.000Z', 15),
    false,
  )
  assert.equal(
    isPickupDeadlineMissed('2026-12-05T08:00:00.000Z', '2026-12-05T08:15:00.000Z', 15),
    true,
  )
})

test('predicted college delay is computed only after the configured arrival deadline', () => {
  assert.equal(getPredictedDelayMinutes('2026-12-05T09:10:00.000Z', '2026-12-05T09:09:00.000Z'), 0)
  assert.equal(getPredictedDelayMinutes('2026-12-05T09:10:00.000Z', '2026-12-05T09:25:20.000Z'), 16)
  assert.equal(getPredictedDelayMinutes(null, '2026-12-05T09:25:20.000Z'), 0)
})
