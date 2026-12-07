import { useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowRight, Check } from 'lucide-react'
import { supabase } from '../lib/supabase'
import './SignUpScreen.css'

const requestableRoles = [
  { id: 'student', label: 'Student' },
  { id: 'parent', label: 'Parent / Guardian' },
  { id: 'driver', label: 'Driver' },
  { id: 'hod', label: 'Head of Department' },
  { id: 'transport_manager', label: 'Transport Manager' },
] as const

type RequestableRole = typeof requestableRoles[number]['id']

export default function SignUpScreen() {
  const [role, setRole] = useState<RequestableRole>('student')
  const [error, setError] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [sending, setSending] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase) {
      setError('Access requests are not configured. Contact the project administrator.')
      return
    }

    const form = event.currentTarget
    const data = new FormData(form)
    setError('')
    setSending(true)
    try {
      const { data: requestResult, error: requestError } = await supabase.functions.invoke('request-account', {
        body: {
          fullName: data.get('full_name'),
          email: data.get('email'),
          role,
          studentNumber: data.get('student_number'),
          linkedStudentNumber: data.get('linked_student_number'),
          requestedDepartment: data.get('requested_department'),
          website: data.get('website'),
        },
      })
      if (requestError) {
        let message = requestError.message
        if ('context' in requestError && requestError.context instanceof Response) {
          const responseBody: unknown = await requestError.context.clone().json().catch(() => null)
          if (responseBody && typeof responseBody === 'object' && 'error' in responseBody && typeof responseBody.error === 'string') {
            message = responseBody.error
          }
        }
        setError(message)
        return
      }
      if (!requestResult || typeof requestResult.requestId !== 'string') {
        setError('The server did not confirm your request. Check with the College Administrator before submitting again.')
        return
      }
      form.reset()
      setRole('student')
      setSubmitted(true)
    } catch (requestError) {
      setError(requestError instanceof Error
        ? `Your request could not be submitted (${requestError.message}). Try again or contact the College Administrator.`
        : 'Your request could not be submitted. Try again or contact the College Administrator.')
    } finally {
      setSending(false)
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-brand"><span className="brand-period">SJC Institute of Technology</span></div>
      <section className="auth-panel">
        <span className="eyebrow">SJCIT · REQUEST ACCESS</span>
        <h1>Request an account.</h1>
        <p>Choose your account type and submit your details for College Administrator review.</p>
        {submitted ? (
          <>
            <div className="success-banner"><Check size={15} />Request submitted. No account has been created yet. The College Administrator will verify your details and send an invitation if approved.</div>
            <p className="account-help-note">After you accept the invitation and set your password, return here and use the same sign-in page as every other account type.</p>
          </>
        ) : (
          <form onSubmit={(event) => void submit(event)} className="auth-form">
            <label>Full name<input name="full_name" autoComplete="name" required minLength={2} maxLength={120} /></label>
            <label>Email address<input name="email" type="email" autoComplete="email" required maxLength={320} /></label>
            <label>Account type
              <select name="role" value={role} onChange={(event) => setRole(event.target.value as RequestableRole)}>
                {requestableRoles.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
              </select>
            </label>
            {role === 'student' && <label>Existing student number<input name="student_number" required maxLength={80} /></label>}
            {role === 'parent' && <label>Student number to link<input name="linked_student_number" required maxLength={80} /></label>}
            {role === 'hod' && <label>Department name<input name="requested_department" required maxLength={120} /></label>}
            <label className="request-trap" aria-hidden="true">Website<input name="website" tabIndex={-1} autoComplete="off" /></label>
            {error && <div className="error-banner">{error}</div>}
            <button className="primary-button" type="submit" disabled={sending}>
              {sending ? 'Submitting request…' : 'Submit access request'} <ArrowRight size={16} />
            </button>
            <small className="form-note">Requesting access does not create an account or grant access. Administrator approval and an email invitation are required.</small>
          </form>
        )}
        {!submitted && <p className="account-help-note">College Administrator access is assigned only by the SJCIT project owner.</p>}
        <a className="text-button" href="/">Back to sign in</a>
      </section>
    </main>
  )
}
