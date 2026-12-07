type InvitationAuthError = {
  status?: number
  code?: string
  message?: string
}

export function getInvitationFailure(
  authError: InvitationAuthError | null,
  lookupFailed: boolean,
): { status: number; message: string } {
  if (lookupFailed) {
    return {
      status: 500,
      message: 'The invitation failed and account status could not be checked. Check the function logs before retrying.',
    }
  }

  const code = authError?.code?.toLowerCase() ?? ''
  const message = authError?.message?.toLowerCase() ?? ''
  if (authError?.status === 429 || code.includes('rate_limit') || message.includes('rate limit')) {
    return {
      status: 429,
      message: 'Supabase Auth has rate-limited invitation emails. Wait before retrying or configure a custom SMTP provider.',
    }
  }

  if (authError?.status && authError.status >= 500
    || /smtp|email|mail|send|deliver|not authorized/.test(`${code} ${message}`)) {
    return {
      status: 502,
      message: 'Supabase Auth could not send the invitation email. Check the project SMTP settings and invitation redirect URL, then review the function logs.',
    }
  }

  return {
    status: 400,
    message: 'Supabase Auth rejected the invitation. Check the Auth logs and confirm this email does not already have an account.',
  }
}
