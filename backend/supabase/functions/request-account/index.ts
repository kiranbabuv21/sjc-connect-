import { corsPreflightResponse, createServiceRoleClient, json } from '../_shared/auth.ts'
import { getTrustedClientIp, readBoundedJson, validateAccessRequest } from '../_shared/access-request.ts'

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return corsPreflightResponse(request)
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, request)

  const parsed = await readBoundedJson(request)
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status, request)
  const validation = validateAccessRequest(parsed.value)
  if (!validation.ok) {
    return json({ error: validation.reason === 'spam' ? 'The request could not be accepted' : 'Enter valid access request details' }, 400, request)
  }
  const { fullName, email, role, studentNumber, linkedStudentNumber, requestedDepartment } = validation.value

  const url = Deno.env.get('SUPABASE_URL')
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !serviceKey) return json({ error: 'Access requests are not configured on the server' }, 500, request)

  try {
    const adminClient = createServiceRoleClient()
    const { data, error } = await adminClient.rpc('submit_access_request', {
      p_full_name: fullName,
      p_email: email,
      p_requested_role: role,
      p_student_number: studentNumber,
      p_linked_student_number: linkedStudentNumber,
      p_requested_department: requestedDepartment,
      p_source_ip: getTrustedClientIp(request),
    })
    if (error) {
      console.error(JSON.stringify({ event: 'access_request_submission_failed', error: error.message }))
      return json({ error: 'The request could not be submitted. Please try again later.' }, 500, request)
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      console.error(JSON.stringify({ event: 'access_request_invalid_rpc_response' }))
      return json({ error: 'The request could not be submitted. Please try again later.' }, 500, request)
    }
    if (data.status === 'rate_limited') {
      return json({ error: 'Too many requests. Please try again later.' }, 429, request)
    }
    if (data.status === 'duplicate') {
      return json({ error: 'A request cannot be accepted at this time. Contact the College Administrator if needed.' }, 409, request)
    }
    if (data.status !== 'submitted' || typeof data.request_id !== 'string') {
      console.error(JSON.stringify({ event: 'access_request_unexpected_rpc_response' }))
      return json({ error: 'The request could not be submitted. Please try again later.' }, 500, request)
    }
    return json({ requestId: data.request_id }, 201, request)
  } catch (error) {
    console.error(JSON.stringify({
      event: 'access_request_submission_failed',
      error: error instanceof Error ? error.message : 'Unexpected error',
    }))
    return json({ error: 'The request could not be submitted. Please try again later.' }, 500, request)
  }
})
