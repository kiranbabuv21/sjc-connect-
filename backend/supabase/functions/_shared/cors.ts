const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

export const CORS_ALLOWED_HEADERS = 'authorization, x-client-info, apikey, content-type'
export const CORS_ALLOWED_METHODS = 'POST, OPTIONS'

/**
 * Validates and normalizes a single configured origin.
 * Allows HTTPS origins (and HTTP only for loopback development hosts),
 * rejecting wildcards, credentials, paths, queries, and fragments.
 */
export function normalizeAllowedOrigin(rawOrigin: string): string | null {
  const trimmed = rawOrigin.trim()
  if (!trimmed || trimmed.includes('*')) return null

  try {
    const url = new URL(trimmed)
    const isLoopback = LOOPBACK_HOSTS.has(url.hostname)
    if (
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback))
      || url.username
      || url.password
      || url.pathname !== '/'
      || url.search
      || url.hash
    ) {
      return null
    }
    return url.origin
  } catch {
    return null
  }
}

/**
 * Parses comma-separated origins from CORS_ORIGINS (falling back to SJCIT_APP_URL
 * when CORS_ORIGINS is unset or empty), trimming whitespace and keeping only valid origins.
 */
export function parseAllowedOrigins(
  corsOriginsEnv?: string,
  fallbackAppUrlEnv?: string,
): Set<string> {
  const hasCorsOrigins = Boolean(corsOriginsEnv?.trim())
  const rawList = hasCorsOrigins ? corsOriginsEnv : fallbackAppUrlEnv
  const allowed = new Set<string>()

  if (!rawList?.trim()) {
    console.error(JSON.stringify({
      event: 'cors_frontend_origin_missing',
      required: 'CORS_ORIGINS',
      fallback: 'SJCIT_APP_URL',
    }))
    return allowed
  }

  for (const entry of rawList.split(',')) {
    const trimmed = entry.trim()
    if (!trimmed) continue
    const normalized = normalizeAllowedOrigin(trimmed)
    if (normalized) {
      allowed.add(normalized)
    } else {
      console.error(JSON.stringify({
        event: 'cors_invalid_origin_ignored',
        origin: trimmed,
      }))
    }
  }
  return allowed
}

/**
 * Returns the exact request Origin header if it matches an allowed origin, or null.
 */
export function resolveCorsOrigin(
  request: Request | undefined,
  allowedOrigins: ReadonlySet<string>,
): string | null {
  const requestOrigin = request?.headers.get('origin')?.trim()
  if (!requestOrigin) return null
  return allowedOrigins.has(requestOrigin) ? requestOrigin : null
}

/**
 * Builds CORS headers for a request, returning Access-Control-Allow-Origin only
 * when the request Origin matches an exact configured origin.
 */
export function buildCorsHeaders(
  request: Request | undefined,
  allowedOrigins: ReadonlySet<string>,
): Record<string, string> {
  const matchedOrigin = resolveCorsOrigin(request, allowedOrigins)
  return {
    ...(matchedOrigin ? { 'Access-Control-Allow-Origin': matchedOrigin } : {}),
    'Vary': 'Origin',
    'Access-Control-Allow-Headers': CORS_ALLOWED_HEADERS,
    'Access-Control-Allow-Methods': CORS_ALLOWED_METHODS,
  }
}

/**
 * Builds a CORS preflight (OPTIONS) response for the incoming request.
 */
export function buildCorsPreflightResponse(
  request: Request,
  allowedOrigins: ReadonlySet<string>,
): Response {
  const requestOrigin = request.headers.get('origin')?.trim()
  const matchedOrigin = resolveCorsOrigin(request, allowedOrigins)
  if (requestOrigin && !matchedOrigin) {
    return new Response('Forbidden origin', {
      status: 403,
      headers: buildCorsHeaders(request, allowedOrigins),
    })
  }
  return new Response('ok', {
    status: 200,
    headers: buildCorsHeaders(request, allowedOrigins),
  })
}
