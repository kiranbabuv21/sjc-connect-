import type { SupabaseDbClient } from './auth.ts'
import type { Database } from './database.types.ts'

export const INSTITUTION_TIME_ZONE = 'Asia/Kolkata'

export type LateAlertStatus =
  | 'on_schedule'
  | 'approaching_pickup'
  | 'pickup_missed'
  | 'predicted_arrival_delay'
  | 'confirmed_late_arrival'
  | 'trip_completed'
  | 'trip_cancelled'
  | 'detection_unavailable'

export type LateAlertType = 'none' | 'unavailable' | 'predicted' | 'confirmed'

export interface ScheduledStop {
  id: string
  routeId: string
  sequence: number
  name: string
  plannedTime: string | null
  latitude: number | null
  longitude: number | null
  active: boolean
}

export interface StudentTripAssignment {
  studentId: string
  routeId: string
  vehicleId: string | null
  stopId: string | null
  active: boolean
  effectiveFrom: string
  effectiveTo: string | null
}

export interface TripForLateDetection {
  id: string
  routeId: string
  vehicleId: string
  status: string
  scheduledAt: string
  startedAt: string | null
  expectedArrivalAt: string | null
}

export interface GpsSample {
  eventId: string
  latitude: number
  longitude: number
  accuracyM: number
  capturedAt: string
}

export function gpsSampleTimestamp(capturedAt: string | null, recordedAt: string) {
  return capturedAt ?? recordedAt
}

export interface LateDetectionSettings {
  thresholdMinutes: number
  stopGeofenceMeters: number
  maxGpsAgeSeconds: number
  futureClockSkewSeconds: number
  maxGpsAccuracyMeters: number
}

export interface CollegeGeofence {
  latitude: number | null
  longitude: number | null
  radiusMeters: number | null
}

export interface LateDetectionResult {
  status: LateAlertStatus
  alertType: LateAlertType
  reason: string
  scheduledPickupAt: string | null
  actualPickupAt: string | null
  expectedCollegeArrivalAt: string | null
  predictedCollegeArrivalAt: string | null
  actualCollegeArrivalAt: string | null
  delayMinutes: number
}

function zonedParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date)
  const values = new Map(parts.map(({ type, value }) => [type, value]))
  return {
    year: Number(values.get('year')),
    month: Number(values.get('month')),
    day: Number(values.get('day')),
    hour: Number(values.get('hour')),
    minute: Number(values.get('minute')),
    second: Number(values.get('second')),
  }
}

export function getInstitutionLocalDate(date: Date, timeZone = INSTITUTION_TIME_ZONE) {
  const parts = zonedParts(date, timeZone)
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`
}

function localDateTimeToUtc(localDate: string, localTime: string, timeZone: string) {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate)
  const timeMatch = /^([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.\d+)?)?$/.exec(localTime)
  if (!dateMatch || !timeMatch) return null

  const [year, month, day] = dateMatch.slice(1).map(Number)
  const hour = Number(timeMatch[1])
  const minute = Number(timeMatch[2])
  const second = Number(timeMatch[3] ?? 0)
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, second)
  let candidate = targetAsUtc

  for (let iteration = 0; iteration < 3; iteration += 1) {
    const observed = zonedParts(new Date(candidate), timeZone)
    const observedAsUtc = Date.UTC(
      observed.year,
      observed.month - 1,
      observed.day,
      observed.hour,
      observed.minute,
      observed.second,
    )
    candidate += targetAsUtc - observedAsUtc
  }

  return new Date(candidate).toISOString()
}

function addCalendarDay(date: string) {
  const [year, month, day] = date.split('-').map(Number)
  const next = new Date(Date.UTC(year, month - 1, day + 1))
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-${String(next.getUTCDate()).padStart(2, '0')}`
}

export function getScheduledStopTimes(
  tripScheduledAt: string,
  stops: readonly ScheduledStop[],
  timeZone = INSTITUTION_TIME_ZONE,
) {
  const scheduledDate = new Date(tripScheduledAt)
  if (!Number.isFinite(scheduledDate.getTime())) return new Map<string, string>()
  const scheduledParts = zonedParts(scheduledDate, timeZone)
  let localDate = getInstitutionLocalDate(scheduledDate, timeZone)
  let previousMinuteOfDay = scheduledParts.hour * 60 + scheduledParts.minute
  const result = new Map<string, string>()

  for (const stop of [...stops].filter((item) => item.active).sort((a, b) => a.sequence - b.sequence)) {
    if (!stop.plannedTime) continue
    const match = /^([01]\d|2[0-3]):([0-5]\d)/.exec(stop.plannedTime)
    if (!match) continue
    const minuteOfDay = Number(match[1]) * 60 + Number(match[2])
    if (minuteOfDay < previousMinuteOfDay) localDate = addCalendarDay(localDate)
    const instant = localDateTimeToUtc(localDate, stop.plannedTime, timeZone)
    if (instant) result.set(stop.id, instant)
    previousMinuteOfDay = minuteOfDay
  }
  return result
}

export function matchesStudentTripAssignment(
  studentId: string,
  assignment: StudentTripAssignment | null,
  trip: TripForLateDetection,
  stop: ScheduledStop | null,
  institutionLocalDate: string,
) {
  return Boolean(
    assignment
      && assignment.active
      && assignment.studentId === studentId
      && assignment.routeId === trip.routeId
      && assignment.vehicleId === trip.vehicleId
      && assignment.stopId
      && stop?.id === assignment.stopId
      && stop.routeId === trip.routeId
      && stop.active
      && assignment.effectiveFrom <= institutionLocalDate
      && (!assignment.effectiveTo || assignment.effectiveTo >= institutionLocalDate),
  )
}

export function validateGpsSample(
  sample: GpsSample,
  now: Date,
  settings: LateDetectionSettings,
): { valid: true } | { valid: false; reason: string } {
  const capturedAt = new Date(sample.capturedAt).getTime()
  if (!Number.isFinite(capturedAt)) return { valid: false, reason: 'GPS capture timestamp is invalid.' }
  const ageMs = now.getTime() - capturedAt
  if (ageMs > settings.maxGpsAgeSeconds * 1000) return { valid: false, reason: 'GPS sample is stale.' }
  if (ageMs < -settings.futureClockSkewSeconds * 1000) return { valid: false, reason: 'GPS timestamp is too far in the future.' }
  if (!Number.isFinite(sample.accuracyM) || sample.accuracyM < 0 || sample.accuracyM > settings.maxGpsAccuracyMeters) {
    return { valid: false, reason: 'GPS accuracy is outside the permitted range.' }
  }
  if (!Number.isFinite(sample.latitude) || sample.latitude < -90 || sample.latitude > 90
    || !Number.isFinite(sample.longitude) || sample.longitude < -180 || sample.longitude > 180) {
    return { valid: false, reason: 'GPS coordinates are invalid.' }
  }
  return { valid: true }
}

export function isGpsSequenceAcceptable(
  sample: GpsSample,
  latestCapturedAt: string | null,
  knownEventIds: ReadonlySet<string>,
) {
  const capturedAt = new Date(sample.capturedAt).getTime()
  const latest = latestCapturedAt ? new Date(latestCapturedAt).getTime() : Number.NEGATIVE_INFINITY
  if (knownEventIds.has(sample.eventId)) return { accepted: false, reason: 'duplicate' as const }
  if (!Number.isFinite(capturedAt) || capturedAt <= latest) return { accepted: false, reason: 'out_of_order' as const }
  return { accepted: true as const }
}

export function haversineMeters(latitudeA: number, longitudeA: number, latitudeB: number, longitudeB: number) {
  const earthRadiusMeters = 6_371_000
  const toRadians = (degrees: number) => degrees * Math.PI / 180
  const latitudeDelta = toRadians(latitudeB - latitudeA)
  const longitudeDelta = toRadians(longitudeB - longitudeA)
  const a = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(toRadians(latitudeA)) * Math.cos(toRadians(latitudeB))
    * Math.sin(longitudeDelta / 2) ** 2
  return 2 * earthRadiusMeters * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

export function advanceRouteProgress(
  stops: readonly ScheduledStop[],
  samples: readonly GpsSample[],
  startingSequence: number,
  geofenceMeters: number,
) {
  const orderedStops = [...stops].filter((stop) => stop.active && stop.latitude !== null && stop.longitude !== null)
    .sort((a, b) => a.sequence - b.sequence)
  let sequence = startingSequence
  let reachedStop: ScheduledStop | null = null
  let reachedAt: string | null = null
  const orderedSamples = [...samples].sort((a, b) => new Date(a.capturedAt).getTime() - new Date(b.capturedAt).getTime())

  for (const sample of orderedSamples) {
    const nextStop = orderedStops.find((stop) => stop.sequence > sequence)
    if (!nextStop) continue
    const distance = haversineMeters(sample.latitude, sample.longitude, nextStop.latitude!, nextStop.longitude!)
    if (distance + sample.accuracyM <= geofenceMeters) {
      sequence = nextStop.sequence
      reachedStop = nextStop
      reachedAt = sample.capturedAt
    }
  }

  return { sequence, reachedStop, reachedAt }
}

function emptyResult(status: LateAlertStatus, alertType: LateAlertType, reason: string): LateDetectionResult {
  return {
    status,
    alertType,
    reason,
    scheduledPickupAt: null,
    actualPickupAt: null,
    expectedCollegeArrivalAt: null,
    predictedCollegeArrivalAt: null,
    actualCollegeArrivalAt: null,
    delayMinutes: 0,
  }
}

export function evaluateStudentTrip(input: {
  studentId: string
  trip: TripForLateDetection
  assignment: StudentTripAssignment | null
  stop: ScheduledStop | null
  stops: readonly ScheduledStop[]
  gpsSamples: readonly GpsSample[]
  lastReachedStopSequence: number
  lastReachedStopId: string | null
  lastReachedStopAt: string | null
  boardingAt: string | null
  now: Date
  settings: LateDetectionSettings
  collegeGeofence: CollegeGeofence
  scheduledStopTimes: ReadonlyMap<string, string>
  tripLocalDate: string
}): LateDetectionResult {
  const { trip, assignment, stop, settings, now } = input
  if (trip.status === 'completed') return emptyResult('trip_completed', 'none', 'Trip completed.')
  if (trip.status === 'cancelled') return emptyResult('trip_cancelled', 'none', 'Trip cancelled.')

  if (!matchesStudentTripAssignment(input.studentId, assignment, trip, stop, input.tripLocalDate)) {
    return emptyResult('detection_unavailable', 'unavailable', 'Student assignment does not match this trip, vehicle, route, or active pickup stop.')
  }
  if (stop?.latitude === null || stop?.longitude === null || !stop?.plannedTime) {
    return emptyResult('detection_unavailable', 'unavailable', 'Assigned stop is missing coordinates or a scheduled pickup time.')
  }

  const pickupAt = input.scheduledStopTimes.get(stop.id)
  if (!pickupAt) return emptyResult('detection_unavailable', 'unavailable', 'Could not resolve the pickup time in the institution timezone.')

  const orderedSamples = [...input.gpsSamples]
    .sort((a, b) => new Date(a.capturedAt).getTime() - new Date(b.capturedAt).getTime())
  const latest = orderedSamples.at(-1)
  if (!latest) return emptyResult('detection_unavailable', 'unavailable', 'No GPS samples are available for this trip.')
  const latestValidation = validateGpsSample(latest, now, settings)
  if (!latestValidation.valid) return emptyResult('detection_unavailable', 'unavailable', latestValidation.reason)

  const progressSamples = orderedSamples.filter((sample) =>
    Number.isFinite(sample.accuracyM)
    && sample.accuracyM >= 0
    && sample.accuracyM <= settings.maxGpsAccuracyMeters
    && Number.isFinite(sample.latitude)
    && Number.isFinite(sample.longitude)
  )
  const progress = advanceRouteProgress(input.stops, progressSamples, input.lastReachedStopSequence, settings.stopGeofenceMeters)
  const currentSequence = progress.sequence
  const reachedStop = progress.reachedStop
    ?? input.stops.find((item) => item.id === input.lastReachedStopId)
    ?? null
  const reachedAt = progress.reachedAt ?? input.lastReachedStopAt
  const passedPickup = currentSequence > stop.sequence
  const distanceToPickup = haversineMeters(latest.latitude, latest.longitude, stop.latitude, stop.longitude)
  const approachRadius = settings.stopGeofenceMeters * 3
  const pickupDeadline = new Date(new Date(pickupAt).getTime() + settings.thresholdMinutes * 60_000)

  const college = input.collegeGeofence
  const hasCollegeGeofence = college.latitude !== null && college.longitude !== null && college.radiusMeters !== null
  const collegeDistance = hasCollegeGeofence
    ? haversineMeters(latest.latitude, latest.longitude, college.latitude!, college.longitude!)
    : Number.POSITIVE_INFINITY
  const atCollege = hasCollegeGeofence
    && collegeDistance + latest.accuracyM <= college.radiusMeters!
    && Boolean(trip.expectedArrivalAt)

  if (atCollege && trip.expectedArrivalAt) {
    const lateByMs = new Date(latest.capturedAt).getTime() - new Date(trip.expectedArrivalAt).getTime()
    if (lateByMs > 0) {
      return {
        ...emptyResult('confirmed_late_arrival', 'confirmed', 'A valid GPS sample was inside the configured college arrival geofence after the scheduled college arrival time.'),
        scheduledPickupAt: pickupAt,
        actualPickupAt: input.boardingAt,
        expectedCollegeArrivalAt: trip.expectedArrivalAt,
        actualCollegeArrivalAt: latest.capturedAt,
        delayMinutes: Math.ceil(lateByMs / 60_000),
      }
    }
    return {
      ...emptyResult('on_schedule', 'none', 'A valid GPS sample reached the configured college geofence on or before the scheduled arrival time.'),
      scheduledPickupAt: pickupAt,
      actualPickupAt: input.boardingAt,
      expectedCollegeArrivalAt: trip.expectedArrivalAt,
      actualCollegeArrivalAt: latest.capturedAt,
    }
  }

  if (!input.boardingAt && passedPickup && now >= pickupDeadline) {
    return {
      ...emptyResult('pickup_missed', 'predicted', 'A later route stop was reached after the pickup grace period, with no boarding event for this student.'),
      scheduledPickupAt: pickupAt,
      expectedCollegeArrivalAt: trip.expectedArrivalAt,
      delayMinutes: Math.ceil((now.getTime() - pickupDeadline.getTime()) / 60_000),
    }
  }

  if (input.boardingAt && passedPickup && trip.expectedArrivalAt && reachedStop && reachedAt) {
    const scheduledAtStop = input.scheduledStopTimes.get(reachedStop.id)
    if (scheduledAtStop) {
      const observedDelayMs = new Date(reachedAt).getTime() - new Date(scheduledAtStop).getTime()
      const observedDelayMinutes = Math.max(0, Math.ceil(observedDelayMs / 60_000))
      if (observedDelayMinutes > settings.thresholdMinutes) {
        return {
          ...emptyResult('predicted_arrival_delay', 'predicted', 'Arrival projection carries forward the observed schedule delay at the latest reached route stop; it is not a road-routed ETA.'),
          scheduledPickupAt: pickupAt,
          actualPickupAt: input.boardingAt,
          expectedCollegeArrivalAt: trip.expectedArrivalAt,
          predictedCollegeArrivalAt: new Date(new Date(trip.expectedArrivalAt).getTime() + observedDelayMinutes * 60_000).toISOString(),
          delayMinutes: observedDelayMinutes,
        }
      }
    }
  }

  if (!passedPickup && distanceToPickup <= approachRadius) {
    return {
      ...emptyResult('approaching_pickup', 'none', 'Current GPS position is within three configured stop-geofence radii of the assigned pickup.'),
      scheduledPickupAt: pickupAt,
      expectedCollegeArrivalAt: trip.expectedArrivalAt,
    }
  }

  if (!passedPickup && now >= pickupDeadline) {
    return emptyResult('detection_unavailable', 'unavailable', 'The pickup deadline passed, but route progress does not establish whether the vehicle passed this stop.')
  }

  return {
    ...emptyResult('on_schedule', 'none', 'No student-specific delay condition is currently established.'),
    scheduledPickupAt: pickupAt,
    expectedCollegeArrivalAt: trip.expectedArrivalAt,
  }
}

type RpcDb = Pick<SupabaseDbClient, 'rpc'>

export async function completeTransportAlertJob(
  db: RpcDb,
  tripId: string,
  claimToken: string,
  succeeded: boolean,
  failureMessage: string | null,
) {
  const { data, error } = await db.rpc('complete_transport_alert_job', {
    target_trip_id: tripId,
    target_claim_token: claimToken,
    succeeded,
    failure_message: failureMessage,
  })
  if (error) throw new Error(`Could not update transport alert job: ${error.message}`)
  return data === true
}

export async function persistTransportTripAlerts(
  db: RpcDb,
  args: Database['public']['Functions']['persist_transport_trip_alerts']['Args'],
) {
  const { data, error } = await db.rpc('persist_transport_trip_alerts', args)
  if (error) throw new Error(`Could not persist trip alert state: ${error.message}`)
  if (data !== true) throw new Error('Trip alert job claim expired before alert progress could be persisted.')
}

export async function deliverLateAlertNotification(db: RpcDb, alertId: string, claimToken: string) {
  const { data, error } = await db.rpc('deliver_transport_late_alert', {
    target_alert_id: alertId,
    target_claim_token: claimToken,
  })
  if (error || !data || typeof data !== 'object' || !('delivered' in data) || data.delivered !== true) {
    const reason = error?.message ?? 'Notification delivery was not confirmed.'
    const { data: recorded, error: recordError } = await db.rpc('record_transport_notification_failure', {
      target_alert_id: alertId,
      target_claim_token: claimToken,
      failure_message: reason,
    })
    if (recordError) throw new Error(`Notification delivery failed (${reason}); retry state could not be recorded (${recordError.message}).`)
    if (recorded !== true) throw new Error(`Notification delivery failed (${reason}); its claim expired before retry state could be recorded.`)
    throw new Error(`Notification delivery failed and was scheduled for retry: ${reason}`)
  }
  return data
}

