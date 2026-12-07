import { useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { supabase } from '../lib/supabase'

export default function ResetPasswordScreen({ invitation = false }: { invitation?: boolean }) {
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) {
      setError('Password recovery is not configured. Ask the project administrator to configure the Supabase connection.')
      return
    }
    setError('')
    setLoading(true)
    const form = new FormData(event.currentTarget)
    const password = String(form.get('password'))
    const confirmation = String(form.get('confirmPassword'))
    if (password.length < 8) {
      setError('Choose a password with at least 8 characters.')
      setLoading(false)
      return
    }
    if (password !== confirmation) {
      setError('The passwords do not match.')
      setLoading(false)
      return
    }
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password })
      if (updateError) {
        setError(updateError.message)
        return
      }
      window.location.assign('/')
    } catch (updateError) {
      setError(updateError instanceof Error
        ? `Password could not be updated (${updateError.message}). Request a new ${invitation ? 'invitation' : 'reset link'} and try again.`
        : `Password could not be updated. Request a new ${invitation ? 'invitation' : 'reset link'} and try again.`)
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-brand"><span className="brand-period">SJC Institute of Technology</span></div>
      <section className="auth-panel"><span className="eyebrow">SJCIT · ACCOUNT SECURITY</span><h1>{invitation ? 'Create your password.' : 'Set a new password.'}</h1><p>{invitation ? 'Choose a password to activate your SJCIT account.' : 'Choose a new password for your SJCIT account.'}</p>
        <form onSubmit={(event) => void submit(event)} className="auth-form"><label>New password<input name="password" type="password" autoComplete="new-password" minLength={8} required /></label><label>Confirm new password<input name="confirmPassword" type="password" autoComplete="new-password" minLength={8} required /></label>{error && <div className="error-banner">{error}</div>}<button className="primary-button" type="submit" disabled={loading}>{loading ? 'Saving…' : invitation ? 'Create password' : 'Update password'} <ArrowRight size={16} /></button></form>
      </section>
    </main>
  )
}
