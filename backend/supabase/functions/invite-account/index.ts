import { authFailureResponse, corsPreflightResponse, createServiceRoleClient, json, requireUser } from '../_shared/auth.ts'
import { isUuid, readJsonObject } from '../_shared/http.ts'
import { getInvitationRedirectUrl } from '../_shared/invitation.ts'
import { getInvitationFailure } from '../_shared/invitation-error.ts'
import { getProvisioningFailure } from '../_shared/provisioning-error.ts'

const roles = ['college_admin', 'transport_manager', 'driver', 'hod', 'student', 'parent'] as const

function isRole(value: unknown): value is typeof roles[number] {
  return typeof value === 'string' && roles.some((candidate) => candidate === value)
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return corsPreflightResponse(request)
  if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405, request)

  let actor: Awaited<ReturnType<typeof requireUser>>
  try {
    actor = await requireUser(request)
  } catch (error) {
    return authFailureResponse(error, request)
  }
  if (actor.profile.role !== 'college_admin') {
    return json({ error: 'Only the College Administrator can provision accounts' }, 403, request)
  }

  const parsed = await readJsonObject(request)
  if (!parsed.ok) return json({ error: parsed.error }, parsed.status, request)
  const input = parsed.value

  const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
  const fullName = typeof input.fullName === 'string' ? input.fullName.trim() : ''
  const role = input.role
  const requestId = typeof input.requestId === 'string' && input.requestId.trim() ? input.requestId.trim() : null
  const departmentId = typeof input.departmentId === 'string' && input.departmentId.trim()
    ? input.departmentId.trim()
    : null
  const studentNumber = typeof input.studentNumber === 'string' && input.studentNumber.trim()
    ? input.studentNumber.trim()
    : null
  const linkedStudentNumber = typeof input.linkedStudentNumber === 'string' && input.linkedStudentNumber.trim()
    ? input.linkedStudentNumber.trim()
    : null
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 320
    || fullName.length < 2 || fullName.length > 120
    || !isRole(role)) {
    return json({ error: 'A valid email, full name, and supported role are required' }, 400, request)
  }
  if ((requestId !== null && !isUuid(requestId))
    || (departmentId !== null && !isUuid(departmentId))
    || (studentNumber !== null && studentNumber.length > 80)
    || (linkedStudentNumber !== null && linkedStudentNumber.length > 80)
    || (role === 'hod' && !departmentId)
    || (role === 'student' && !studentNumber)
    || (role === 'parent' && !linkedStudentNumber)) {
    return json({ error: 'Provide valid role-specific account details' }, 400, request)
  }

  const redirectTo = getInvitationRedirectUrl(Deno.env.get('SJCIT_APP_URL'))
  if (!redirectTo) {
    return json({ error: 'Account invitations are not configured. Contact the project administrator.' }, 503, request)
  }

  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const url = Deno.env.get('SUPABASE_URL')
  if (!serviceKey || !url) return json({ error: 'Account provisioning is not configured on the server' }, 500, request)

  try {
    const adminClient = createServiceRoleClient()
    if (requestId) {
      const { data: accessRequest, error: requestError } = await adminClient.from('access_requests')
        .select('full_name,email,requested_role,student_number,linked_student_number,status')
        .eq('id', requestId).maybeSingle()
      if (requestError) {
        console.error(JSON.stringify({ event: 'account_access_request_lookup_failed', error: requestError.message }))
        return json({ error: 'The access request could not be verified. Please retry.' }, 500, request)
      }
      if (!accessRequest || accessRequest.status !== 'pending') {
        return json({ error: 'This access request is no longer pending. Refresh the request list before continuing.' }, 409, request)
      }
      if (accessRequest.email.toLowerCase() !== email || accessRequest.full_name !== fullName
        || accessRequest.requested_role !== role
        || accessRequest.student_number !== studentNumber
        || accessRequest.linked_student_number !== linkedStudentNumber) {
        return json({ error: 'The invitation details do not match this access request. Refresh it and verify the submitted information.' }, 400, request)
      }
    }
    const { data: existingUserId, error: lookupError } = await adminClient.rpc('find_auth_user_id', { p_email: email })
    if (lookupError) {
      console.error(JSON.stringify({ event: 'account_auth_lookup_failed', error: lookupError.message }))
      return json({ error: 'The Auth account could not be checked. Please retry.' }, 500, request)
    }

    let userId: string | null = existingUserId
    let createdAuthUser = false
    if (!userId) {
      const { data: invitation, error: inviteError } = await adminClient.auth.admin.inviteUserByEmail(email, {
        data: { full_name: fullName },
        redirectTo,
      })
      if (inviteError || !invitation.user) {
        const { data: racedUserId, error: retryLookupError } = await adminClient.rpc('find_auth_user_id', { p_email: email })
        if (retryLookupError || !racedUserId) {
          console.error(JSON.stringify({
            event: 'account_invitation_failed',
            error: inviteError?.message ?? retryLookupError?.message ?? 'Auth invitation returned no user',
          }))
          const failure = getInvitationFailure(inviteError, Boolean(retryLookupError))
          return json({ error: failure.message }, failure.status, request)
        }
        userId = racedUserId
      } else {
        userId = invitation.user.id
        createdAuthUser = true
      }
    }
    if (!userId) return json({ error: 'Auth account could not be resolved. Please retry or contact the administrator.' }, 500, request)

    const { error: profileError } = await adminClient.rpc('provision_account_profile', {
      p_user_id: userId,
      p_email: email,
      p_full_name: fullName,
      p_role: role,
      p_department_id: role === 'hod' ? departmentId : null,
      p_student_number: role === 'student' ? studentNumber : null,
      p_linked_student_number: role === 'parent' ? linkedStudentNumber : null,
    })
    if (profileError) {
      console.error(JSON.stringify({ event: 'account_profile_provision_failed', userId, error: profileError.message }))
      if (createdAuthUser && userId) {
        const { error: cleanupError } = await adminClient.auth.admin.deleteUser(userId)
        if (cleanupError) {
          console.error(JSON.stringify({ event: 'account_invitation_cleanup_failed', userId, error: cleanupError.message }))
          return json({ error: 'Provisioning failed and the new invitation could not be removed. Contact the project administrator before retrying.' }, 500, request)
        }
      }
      const failure = getProvisioningFailure(profileError.message)
      return json({ error: failure.message }, failure.status, request)
    }

    if (requestId) {
      const { data: reviewedRequest, error: reviewError } = await adminClient.from('access_requests')
        .update({ status: 'approved', reviewed_at: new Date().toISOString(), reviewed_by: actor.user.id })
        .eq('id', requestId).eq('status', 'pending').select('id').maybeSingle()
      if (reviewError || !reviewedRequest) {
        console.error(JSON.stringify({
          event: 'account_access_request_review_failed',
          requestId,
          error: reviewError?.message ?? 'Pending request was not updated',
        }))
        return json({
          error: 'The account was provisioned, but the access request was not marked approved. Verify the account and request before retrying.',
        }, 500, request)
      }
    }

    const { error: auditError } = await actor.db.from('audit_logs').insert({
      actor_user_id: actor.user.id,
      action: createdAuthUser ? 'account.invited' : 'account.provisioned',
      entity_type: 'profile',
      entity_id: userId,
      details: requestId ? { role, accessRequestId: requestId } : { role },
    })
    if (auditError) {
      console.error(JSON.stringify({ event: 'account_audit_write_failed', userId, error: auditError.message }))
      return json({ error: 'The account was provisioned, but its audit record was not saved. Verify the account before retrying.' }, 500, request)
    }
    return json({ userId, invited: createdAuthUser, provisioned: true }, createdAuthUser ? 201 : 200, request)
  } catch (error) {
    console.error(JSON.stringify({
      event: 'account_provisioning_failed',
      error: error instanceof Error ? error.message : 'Unexpected account provisioning error',
    }))
    return json({ error: 'Account provisioning failed. Please retry or contact the project administrator.' }, 500, request)
  }
})
