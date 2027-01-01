import type { GoogleClientConfigStatus } from '@shared/types'

/**
 * Compact muted diagnostic line for Google OAuth credentials. Uses only the safe
 * non-secret fields on `auth.google` (source, 12-char client-id tail, secret length/shape).
 */
export function googleCredentialDiagnosticLine(google: GoogleClientConfigStatus | null | undefined): string {
  if (!google) return ''
  const source =
    google.clientIdSource === 'byo' ? 'saved override' : google.clientIdSource === 'env' ? 'env' : 'not configured'
  const masked = google.clientIdTail ? ` (...${google.clientIdTail}.apps.googleusercontent.com)` : ''
  const secret = google.hasClientSecret
    ? `Secret: loaded (${google.clientSecretLength} chars${google.clientSecretPrefixOk ? ', GOCSPX format ok' : ''})`
    : 'Secret: not set'
  return `Client: ${source}${masked} · ${secret}`
}

/** True when a saved BYO Client ID differs from NETTY_GOOGLE_CLIENT_ID (never mix with the env secret). */
export function googleClientMismatch(google: GoogleClientConfigStatus | null | undefined): boolean {
  return Boolean(google && google.byoMatchesEnv === false)
}
