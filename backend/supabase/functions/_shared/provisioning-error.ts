type ProvisioningFailure = {
  status: number
  message: string
}

export function getProvisioningFailure(databaseMessage: string): ProvisioningFailure {
  if (databaseMessage.includes('No unlinked active student record matches that student number')) {
    return {
      status: 400,
      message: 'No active, unlinked student record matches this student number. Check it carefully and make sure the student is listed as active under Administration → Students before inviting.',
    }
  }
  if (databaseMessage.includes('No active student record matches that linked student number')) {
    return {
      status: 400,
      message: 'No active student record matches the linked student number. Check the number and confirm the student is active under Administration → Students.',
    }
  }
  if (databaseMessage.includes('selected department is inactive, missing, or already assigned')) {
    return {
      status: 409,
      message: 'The selected HOD department is inactive, missing, or already assigned to another HOD. Choose an available active department.',
    }
  }
  if (databaseMessage.includes('already has an SJCIT profile')) {
    return {
      status: 409,
      message: 'This Auth account already has an SJCIT profile. Find and manage the existing account under Administration → User accounts.',
    }
  }
  if (databaseMessage.includes('does not match the supplied email')) {
    return {
      status: 409,
      message: 'The existing Auth account does not match this email. Verify the email address before linking the account.',
    }
  }
  if (databaseMessage.includes('does not match this account role')) {
    return {
      status: 400,
      message: 'The supplied student or department details do not match the selected role. Check the form and try again.',
    }
  }
  return {
    status: 400,
    message: 'The account could not be provisioned. Check that the selected role has a valid active college record, then review the function logs if it still fails.',
  }
}
