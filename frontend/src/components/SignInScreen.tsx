import { useRef, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { supabase } from '../lib/supabase'
import AuthLoadingScreen from './AuthLoadingScreen'

export default function SignInScreen({ initialError = '', initialNotice = '' }: { initialError?: string; initialNotice?: string }) {
  const [error, setError] = useState(initialError)
  const [notice, setNotice] = useState(initialNotice)
  const [loading, setLoading] = useState(false)
  const [resetLoading, setResetLoading] = useState(false)
  const emailInput = useRef<HTMLInputElement>(null)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) {
      setError('SJCIT sign-in is not configured. Ask the project administrator to configure the Supabase connection.')
      return
    }
    setError('')
    setNotice('')
    setLoading(true)
    const form = new FormData(event.currentTarget)
    try {
      const { error: authError } = await supabase.auth.signInWithPassword({
        email: String(form.get('email')).trim(),
        password: String(form.get('password')),
      })
      if (authError) {
        setError(authError.message.toLowerCase() === 'invalid login credentials'
          ? 'SJCIT could not verify this email and password. If you have not received an account invitation, contact the College Administrator. If this is your existing account, use Forgot password to set a new password.'
          : authError.message.toLowerCase().includes('email not confirmed')
            ? 'Confirm your SJCIT invitation from your email before signing in. Ask the College Administrator to resend the invitation if it has expired.'
            : authError.message)
        return
      }
      window.location.assign('/')
    } catch (authError) {
      setError(authError instanceof Error
        ? `Sign-in could not be completed (${authError.message}). Check your connection and try again.`
        : 'Sign-in could not be completed. Check your connection and try again.')
    } finally {
      setLoading(false)
    }
  }

  async function requestPasswordReset() {
    if (!supabase) {
      setError('Password recovery is not configured. Ask the project administrator to configure the Supabase connection.')
      return
    }
    const email = emailInput.current?.value.trim()
    if (!email) {
      setError('Enter your email address first, then request a password reset.')
      emailInput.current?.focus()
      return
    }
    setError('')
    setNotice('')
    setResetLoading(true)
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: `${window.location.origin}/reset-password`,
      })
      if (resetError) setError(resetError.message)
      else setNotice('If that email is registered with SJCIT, a password reset link has been sent.')
    } catch (resetError) {
      setError(resetError instanceof Error
        ? `Password reset could not be requested (${resetError.message}). Check your connection and try again.`
        : 'Password reset could not be requested. Check your connection and try again.')
    } finally {
      setResetLoading(false)
    }
  }

  if (loading) {
    return <AuthLoadingScreen
      message="Signing in securely"
      detail="Verifying your SJCIT account and preparing your authorized workspace."
    />
  }

  return (
    <main className="auth-page">
      <div className="auth-brand"><span className="brand-period">SJC Institute of Technology</span></div>
      <section className="auth-panel"><span className="eyebrow">SJCIT · SECURE ACCESS</span><h1>Welcome back.</h1><p>Sign in with your SJCIT-issued account.</p>
        <form onSubmit={submit} className="auth-form"><label>Email address<input ref={emailInput} name="email" type="email" autoComplete="username" required placeholder="Email provided by SJCIT" /></label><label>Password<input name="password" type="password" autoComplete="current-password" required placeholder="Enter your password" /></label>{error && <div className="error-banner">{error}</div>}{notice && <div className="success-banner">{notice}</div>}<button className="primary-button" type="submit" disabled={loading}>{loading ? 'Signing in…' : 'Sign in'} <ArrowRight size={16} /></button><button className="text-button" type="button" onClick={() => void requestPasswordReset()} disabled={resetLoading}>{resetLoading ? 'Sending reset link…' : 'Forgot password?'}</button></form>
        <p className="account-help-note">Administrators use this same sign-in. Access is determined by your SJCIT-approved account role.</p>
        <a className="text-button" href="/request-account">How do I get an account?</a>
      </section>
    </main>
  )
}