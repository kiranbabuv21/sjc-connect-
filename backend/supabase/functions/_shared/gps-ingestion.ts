import { isIsoTimestamp, isUuid } from './http.ts'

export const MAX_EDGE_GPS_ACCURACY_METERS = 1000

export interface ValidatedGpsPayload {
  tripId: string
  eventId: string
  latitude: number
  longitude: number
  accuracyM: number
  capturedAt: string
}

export type GpsPayloadValidationResult =
  | { ok: true; value: ValidatedGpsPayload }
  | { ok: false; status: 400; error: string }

export interface GpsRpcErrorResponse {
  status: 403 | 409 | 422 | 500
  body: {
    error: string
    code?: 'gps_accuracy_exceeded' | 'gps_timestamp_invalid' | 'gps_coordinates_invalid'
    maxAccuracyMeters?: number
    receivedAccuracyMeters?: number
    serverTime?: string
  }
}

/**
 * Validates the incoming update-location JSON payload against required field types and ranges.
 */
export function validateGpsPayload(body: Record<string, unknown>): GpsPayloadValidationResult {
  const { tripId, eventId, latitude, longitude, accuracyM, capturedAt } = body
  if (
    !isUuid(tripId)
    || !isUuid(eventId)
    || typeof latitude !== 'number'
    || !Number.isFinite(latitude)
    || latitude < -90
    || latitude > 90
    || typeof longitude !== 'number'
    || !Number.isFinite(longitude)
    || longitude < -180
    || longitude > 180
    || typeof accuracyM !== 'number'
    || !Number.isFinite(accuracyM)
    || accuracyM < 0
    || accuracyM > MAX_EDGE_GPS_ACCURACY_METERS
    || !isIsoTimestamp(capturedAt)
  ) {
    return {
      ok: false,
      status: 400,
      error: 'A trip ID, unique event ID, valid coordinates, accuracy, and capture timestamp are required',
    }
  }

  return {
    ok: true,
    value: {
      tripId,
      eventId,
      latitude,
      longitude,
      accuracyM,
      capturedAt,
    },
  }
}

/**
 * Maps validated Edge Function GPS fields to the ingest_driver_location SQL RPC signature.
 */
export function buildIngestDriverLocationParams(userId: string, payload: ValidatedGpsPayload) {
  return {
    actor_user_id: userId,
    target_trip_id: payload.tripId,
    event_id: payload.eventId,
    location_latitude: payload.latitude,
    location_longitude: payload.longitude,
    location_accuracy_m: payload.accuracyM,
    location_captured_at: payload.capturedAt,
  }
}

/**
 * Maps database RPC error messages to safe HTTP status codes and actionable error payloads.
 */
export function mapGpsIngestionRpcError(
  message: string,
  context: { accuracyM?: number; maxAccuracyMeters?: number | null; serverTime?: string } = {},
): GpsRpcErrorResponse {
  if (/not assigned|not active|inactive driver|active driver profile/i.test(message)) {
    return {
      status: 403,
      body: { error: 'This GPS update is not authorized for the assigned active trip.' },
    }
  }
  if (/out of order|duplicate/i.test(message)) {
    return {
      status: 409,
      body: { error: 'This GPS update is duplicate or out of order.' },
    }
  }
  if (/accuracy/i.test(message)) {
    const received = typeof context.accuracyM === 'number' && Number.isFinite(context.accuracyM)
      ? Math.round(context.accuracyM)
      : null
    const limit = typeof context.maxAccuracyMeters === 'number' && Number.isFinite(context.maxAccuracyMeters)
      ? context.maxAccuracyMeters
      : null
    const error = received !== null && limit !== null
      ? `GPS accuracy (${received}m) exceeds the configured ${limit}m limit.`
      : 'GPS accuracy exceeds the configured limit.'
    return {
      status: 422,
      body: {
        error,
        code: 'gps_accuracy_exceeded',
        ...(limit !== null ? { maxAccuracyMeters: limit } : {}),
        ...(typeof context.accuracyM === 'number' ? { receivedAccuracyMeters: context.accuracyM } : {}),
      },
    }
  }
  if (/stale|future|timestamp|capture timestamp/i.test(message)) {
    return {
      status: 422,
      body: {
        error: 'GPS capture timestamp is stale or outside the allowed server clock window.',
        code: 'gps_timestamp_invalid',
        serverTime: context.serverTime ?? new Date().toISOString(),
      },
    }
  }
  if (/coordinates/i.test(message)) {
    return {
      status: 422,
      body: {
        error: 'GPS coordinates are outside valid ranges.',
        code: 'gps_coordinates_invalid',
      },
    }
  }
  return {
    status: 500,
    body: { error: 'GPS update could not be saved. Please try again.' },
  }
}
