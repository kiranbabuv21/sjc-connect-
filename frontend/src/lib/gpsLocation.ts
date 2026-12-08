export const MAX_CLIENT_GPS_ACCURACY_METERS = 1000

export interface GpsPositionInput {
  coords: {
    latitude: number
    longitude: number
    accuracy: number
  }
  timestamp: number
}

export interface UpdateLocationPayload {
  tripId: string
  eventId: string
  latitude: number
  longitude: number
  accuracyM: number
  capturedAt: string
}

export type BuildLocationPayloadResult =
  | { ok: true; payload: UpdateLocationPayload }
  | { ok: false; error: string }

export interface ParsedFunctionError {
  message: string
  code?: string
  serverTime?: string
  maxAccuracyMeters?: number
  receivedAccuracyMeters?: number
}

/**
 * Builds and validates the update-location Edge Function request payload from a browser GeolocationPosition.
 */
export function buildLocationPayload(
  tripId: string,
  position: GpsPositionInput,
  options: { eventId?: string; clockOffsetMs?: number } = {},
): BuildLocationPayloadResult {
  const { latitude, longitude, accuracy } = position.coords
  if (!tripId) return { ok: false, error: 'Select an active trip before sharing GPS.' }
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90
    || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    return { ok: false, error: 'Device reported invalid GPS coordinates.' }
  }
  if (typeof accuracy !== 'number' || !Number.isFinite(accuracy) || accuracy < 0) {
    return { ok: false, error: 'Device reported an invalid GPS accuracy value.' }
  }
  if (accuracy > MAX_CLIENT_GPS_ACCURACY_METERS) {
    return {
      ok: false,
      error: `GPS accuracy (${Math.round(accuracy)}m) exceeds the ${MAX_CLIENT_GPS_ACCURACY_METERS}m tracking limit. Enable device GPS or move to an open area.`,
    }
  }
  if (typeof position.timestamp !== 'number' || !Number.isFinite(position.timestamp) || position.timestamp <= 0) {
    return { ok: false, error: 'Device did not provide a valid GPS capture timestamp.' }
  }

  const clockOffsetMs = typeof options.clockOffsetMs === 'number' && Number.isFinite(options.clockOffsetMs)
    ? options.clockOffsetMs
    : 0
  const calibratedTime = new Date(position.timestamp + clockOffsetMs)
  if (Number.isNaN(calibratedTime.getTime())) {
    return { ok: false, error: 'Device GPS capture timestamp could not be serialized.' }
  }

  return {
    ok: true,
    payload: {
      tripId,
      eventId: options.eventId ?? crypto.randomUUID(),
      latitude,
      longitude,
      accuracyM: accuracy,
      capturedAt: calibratedTime.toISOString(),
    },
  }
}

/**
 * Extracts structured error details from a Supabase Edge Function error response when present.
 */
export async function parseFunctionError(error: unknown): Promise<ParsedFunctionError> {
  const fallbackMessage = error instanceof Error ? error.message : 'Unexpected network error'
  const context = error && typeof error === 'object' && 'context' in error
    ? (error as { context?: unknown }).context
    : null

  if (context && typeof context === 'object' && 'json' in context && typeof (context as Response).json === 'function') {
    const response = context as Response
    try {
      const target = typeof response.clone === 'function' ? response.clone() : response
      const body = await target.json() as {
        error?: unknown
        code?: unknown
        serverTime?: unknown
        maxAccuracyMeters?: unknown
        receivedAccuracyMeters?: unknown
      } | null
      if (body && typeof body === 'object') {
        return {
          message: typeof body.error === 'string' && body.error.trim() ? body.error : fallbackMessage,
          ...(typeof body.code === 'string' ? { code: body.code } : {}),
          ...(typeof body.serverTime === 'string' ? { serverTime: body.serverTime } : {}),
          ...(typeof body.maxAccuracyMeters === 'number' ? { maxAccuracyMeters: body.maxAccuracyMeters } : {}),
          ...(typeof body.receivedAccuracyMeters === 'number' ? { receivedAccuracyMeters: body.receivedAccuracyMeters } : {}),
        }
      }
    } catch {
      // Fall back to the wrapper error message if the error response body is not JSON.
    }
  }

  return { message: fallbackMessage }
}

// GPS_DIAGNOSTIC: Temporary helpers for troubleshooting GPS accuracy/timestamp rejections.
export function logGpsDiagnosticPosition(position: GpsPositionInput) {
  console.info('[GPS diagnostic] browser position', {
    latitude: position.coords.latitude,
    longitude: position.coords.longitude,
    accuracyMeters: position.coords.accuracy,
    timestamp: position.timestamp,
    timestampIso: Number.isFinite(position.timestamp) ? new Date(position.timestamp).toISOString() : null,
  })
}

export function logGpsDiagnosticOutgoing(payload: Pick<UpdateLocationPayload, 'accuracyM' | 'capturedAt'>, retriedClockSkew: boolean) {
  console.info('[GPS diagnostic] outgoing update-location', {
    accuracyM: payload.accuracyM,
    capturedAt: payload.capturedAt,
    retriedClockSkew,
  })
}

export function logGpsDiagnosticError(parsedError: ParsedFunctionError) {
  console.warn('[GPS diagnostic] update-location error', parsedError)
}
