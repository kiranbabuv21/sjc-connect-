import test from 'node:test'
import assert from 'node:assert/strict'
import { dateTimeLocalInZoneToUtc, formatDateTimeLocalInZone, formatInstitutionTime } from './institutionTime.ts'

test('interprets planned trip times in India Standard Time', () => {
  assert.equal(dateTimeLocalInZoneToUtc('2026-12-05T08:00'), '2026-12-05T02:30:00.000Z')
  assert.equal(formatInstitutionTime('2026-12-05T02:30:00.000Z'), '08:00 am')
})

test('keeps the India-local date across a UTC midnight boundary', () => {
  assert.equal(dateTimeLocalInZoneToUtc('2026-12-06T00:10'), '2026-12-05T18:40:00.000Z')
  assert.equal(formatDateTimeLocalInZone(new Date('2026-12-05T18:40:00.000Z')), '2026-12-06T00:10')
})

test('rejects invalid local date-time values instead of normalizing them', () => {
  assert.equal(dateTimeLocalInZoneToUtc('2026-02-30T09:00'), null)
  assert.equal(dateTimeLocalInZoneToUtc('2026-12-05T24:00'), null)
})
