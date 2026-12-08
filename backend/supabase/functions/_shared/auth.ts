import { createClient, type SupabaseClient, type User } from 'https://esm.sh/@supabase/supabase-js@2'
import { writeAuditLog } from './audit.ts'
import { buildCorsHeaders, buildCorsPreflightResponse, parseAllowedOrigins } from './cors.ts'
import type { Database, Json } from './database.types.ts'

export type SupabaseDbClient = SupabaseClient<Database>

const edgeClientOptions = {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
    detectSessionInUrl: false,
  },
}

export class AuthError extends Error {
  constructor(message: string, readonly status: 401 | 403 | 503) {
    super(message)
    this.name = 'AuthError'
  }
}

export function authFailureResponse(error: unknown, request?: Request) {
  if (error instanceof AuthError) return json({ error: error.message }, error.status, request)
  console.error(JSON.stringify({
    event: 'edge_authentication_failed',
    error: error instanceof Error ? error.message : 'Unexpected authentication failure',
  }))
  return json({ error: 'Authentication could not be verified. Please try again.' }, 500, request)
}

function requiredEnvironment(name: string) {
  const value = Deno.env.get(name)
  if (!value) throw new Error(`Missing required Edge Function environment variable: ${name}`)
  return value
}

export function createServiceRoleClient() {
  return createClient<Database>(
    requiredEnvironment('SUPABASE_URL'),
    requiredEnvironment('SUPABASE_SERVICE_ROLE_KEY'),
    edgeClientOptions,
  )
}

export function isServiceRoleRequest(request: Request) {
  const authorization = request.headers.get('Authorization')
  if (!authorization?.startsWith('Bearer ')) return false
  const configuredKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  return Boolean(configuredKey && authorization.slice('Bearer '.length) === configuredKey)
}

let cachedCorsConfig: { key: string; origins: Set<string> } | null = null

function getAllowedOrigins() {
  const corsOrigins = Deno.env.get('CORS_ORIGINS') ?? ''
  const appUrl = Deno.env.get('SJCIT_APP_URL') ?? ''
  const key = `${corsOrigins}\0${appUrl}`
  if (!cachedCorsConfig || cachedCorsConfig.key !== key) {
    cachedCorsConfig = { key, origins: parseAllowedOrigins(corsOrigins, appUrl) }
  }
  return cachedCorsConfig.origins
}

export function corsHeaders(request?: Request) {
  return buildCorsHeaders(request, getAllowedOrigins())
}

export function corsPreflightResponse(request: Request) {
  return buildCorsPreflightResponse(request, getAllowedOrigins())
}

export function json(body: unknown, status = 200, request?: Request) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(request), 'Content-Type': 'application/json' },
  })
}

export async function requireUser(request: Request) {
  const authorization = request.headers.get('Authorization')
  if (!authorization?.startsWith('Bearer ')) throw new AuthError('Authentication required', 401)

  const url = requiredEnvironment('SUPABASE_URL')
  const anonKey = requiredEnvironment('SUPABASE_ANON_KEY')
  const serviceKey = requiredEnvironment('SUPABASE_SERVICE_ROLE_KEY')
  const token = authorization.slice('Bearer '.length)
  const authClient = createClient<Database>(url, anonKey, {
    ...edgeClientOptions,
    global: { headers: { Authorization: authorization } },
  })
  let user: User
  try {
    const result = await authClient.auth.getUser(token)
    if (result.error || !result.data.user) throw new AuthError('Invalid or expired session', 401)
    user = result.data.user
  } catch (error) {
    if (error instanceof AuthError) throw error
    throw new AuthError('Authentication service is temporarily unavailable.', 503)
  }

  const db = createClient<Database>(url, serviceKey, edgeClientOptions)
  const { data: profile, error: profileError } = await db
    .from('profiles').select('id, role, active, department_id').eq('id', user.id).maybeSingle()
  if (profileError) {
    console.error(JSON.stringify({
      event: 'edge_profile_lookup_failed',
      userId: user.id,
      error: profileError.message,
    }))
    throw new AuthError('SJCIT account verification is temporarily unavailable.', 503)
  }
  if (!profile) {
    throw new AuthError('This sign-in does not have a provisioned SJCIT account.', 403)
  }
  if (!profile.active) {
    throw new AuthError('This SJCIT account is inactive.', 403)
  }
  return { db, user, profile }
}

export async function audit(db: SupabaseDbClient, userId: string, action: string, entityType: string, entityId: string, details: Record<string, Json> = {}) {
  await writeAuditLog(async (record) => {
    const { error } = await db.from('audit_logs').insert(record)
    return { error }
  }, {
    actor_user_id: userId,
    action,
    entity_type: entityType,
    entity_id: entityId,
    details,
  })
}

export function isStaff(role: string) {
  return role === 'college_admin' || role === 'transport_manager'
}