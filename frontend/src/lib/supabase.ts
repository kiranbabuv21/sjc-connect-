import { createClient, type SupabaseClient } from '@supabase/supabase-js'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim() ?? ''
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() ?? ''

function keyIsPublishable(key: string): boolean {
  if (key.startsWith('sb_publishable_')) return true
  if (!key.startsWith('eyJ')) return false

  try {
    const payload = key.split('.')[1]
    if (!payload) return false
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const claims: unknown = JSON.parse(atob(base64))
    return typeof claims === 'object' && claims !== null && 'role' in claims && claims.role === 'anon'
  } catch {
    return false
  }
}

function isValidProjectUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'https:' || url.protocol === 'http:') && Boolean(url.hostname)
  } catch {
    return false
  }
}

export const supabaseConfigError = !supabaseUrl
  ? 'Set VITE_SUPABASE_URL in frontend/.env.'
  : !isValidProjectUrl(supabaseUrl)
    ? 'VITE_SUPABASE_URL must be a valid Supabase project URL.'
    : !supabaseKey
      ? 'Set VITE_SUPABASE_ANON_KEY to a Supabase publishable key or legacy anon key.'
      : !keyIsPublishable(supabaseKey)
        ? 'VITE_SUPABASE_ANON_KEY must be a publishable key or legacy anon key. Never use a secret or service-role key in the frontend.'
        : ''

export const supabase: SupabaseClient | null = supabaseConfigError
  ? null
  : createClient(supabaseUrl, supabaseKey, {
    auth: {
      autoRefreshToken: true,
      detectSessionInUrl: true,
      persistSession: true,
    },
  })

export const isSupabaseConfigured = supabase !== null