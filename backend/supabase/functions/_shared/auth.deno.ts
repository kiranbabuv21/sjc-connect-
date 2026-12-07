import { authFailureResponse, AuthError } from './auth.ts'

Deno.test('authentication failures use safe status codes and do not expose internal errors', async () => {
  const unauthenticated = authFailureResponse(new AuthError('Authentication required', 401))
  const forbidden = authFailureResponse(new AuthError('This SJCIT account is inactive.', 403))

  const originalError = console.error
  console.error = () => {}
  try {
    const unexpected = authFailureResponse(new Error('secret database detail'))
    const body = await unexpected.text()
    if (unauthenticated.status !== 401) throw new Error('Expected missing credentials to return 401')
    if (forbidden.status !== 403) throw new Error('Expected inactive accounts to return 403')
    if (unexpected.status !== 500) throw new Error('Expected unexpected auth failures to return 500')
    if (body.includes('secret database detail')) throw new Error('Internal error details were exposed')
  } finally {
    console.error = originalError
  }
})
