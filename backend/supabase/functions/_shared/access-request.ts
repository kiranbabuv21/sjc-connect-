export const MAX_ACCESS_REQUEST_BYTES = 8192
export { readBoundedJson } from './http.ts'
export type { BoundedJsonResult } from './http.ts'

export type AccessRequestInput = {
  fullName: string
  email: string
  role: 'transport_manager' | 'driver' | 'hod' | 'student' | 'parent'
  studentNumber: string | null
  linkedStudentNumber: string | null
  requestedDepartment: string | null
}

const requestableRoles = ['transport_manager', 'driver', 'hod', 'student', 'parent'] as const

function isRequestableRole(value: unknown): value is AccessRequestInput['role'] {
  return typeof value === 'string' && requestableRoles.some((role) => role === value)
}

function boundedText(value: unknown, maxLength: number): string | null | undefined {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (!text || text.length > maxLength) return undefined
  return text
}

export function validateAccessRequest(input: unknown):
  | { ok: true; value: AccessRequestInput }
  | { ok: false; reason: 'invalid' | 'spam' } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, reason: 'invalid' }
  const body = input as Record<string, unknown>
  if (typeof body.website === 'string' && body.website.trim()) return { ok: false, reason: 'spam' }

  const fullName = boundedText(body.fullName, 120)
  const email = boundedText(body.email, 320)?.toLowerCase()
  const studentNumber = boundedText(body.studentNumber, 80)
  const linkedStudentNumber = boundedText(body.linkedStudentNumber, 80)
  const requestedDepartment = boundedText(body.requestedDepartment, 120)
  const role = body.role
  if (typeof fullName !== 'string' || fullName.length < 2
    || typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    || !isRequestableRole(role)
    || studentNumber === undefined || linkedStudentNumber === undefined || requestedDepartment === undefined) {
    return { ok: false, reason: 'invalid' }
  }
  if ((role === 'student' && !studentNumber)
    || (role === 'parent' && !linkedStudentNumber)
    || (role === 'hod' && !requestedDepartment)) {
    return { ok: false, reason: 'invalid' }
  }

  return {
    ok: true,
    value: {
      fullName,
      email,
      role,
      studentNumber: role === 'student' ? studentNumber : null,
      linkedStudentNumber: role === 'parent' ? linkedStudentNumber : null,
      requestedDepartment: role === 'hod' ? requestedDepartment : null,
    },
  }
}

export function getTrustedClientIp(request: Request) {
  const value = request.headers.get('cf-connecting-ip')?.trim()
  if (!value || value.length > 64 || !/^[0-9a-fA-F:.]+$/.test(value)) return null
  return value.toLowerCase()
}
