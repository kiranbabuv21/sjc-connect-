export function getInvitationRedirectUrl(appUrl: string | undefined): string | null {
  if (!appUrl?.trim()) return null

  try {
    const url = new URL(appUrl.trim())
    const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && localHost))
      || url.username
      || url.password
      || url.pathname !== '/'
      || url.search
      || url.hash) {
      return null
    }

    return new URL('/accept-invitation', url.origin).toString()
  } catch {
    return null
  }
}
