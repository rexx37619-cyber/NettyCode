import { createHash, createPublicKey, randomBytes, verify as cryptoVerify } from 'node:crypto'

/**
 * Pure RFC 8252 desktop OAuth 2.0 + PKCE (S256) helpers for Google Sign-In.
 * No Electron imports here so the security-critical pieces are unit-testable.
 */

export const GOOGLE_AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth'
export const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
export const GOOGLE_USERINFO_ENDPOINT = 'https://openidconnect.googleapis.com/v1/userinfo'
export const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs'
export const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke'

/** Minimal scopes: identity + the hidden Drive appDataFolder only (never full `drive`). */
export const GOOGLE_SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/drive.appdata'
] as const

export const OAUTH_TIMEOUT_MS = 3 * 60 * 1000

export class GoogleAuthError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'GoogleAuthError'
    this.code = code
  }
}

/* ---------------- Client credential cleaning + resolution ---------------- */

const GOOGLE_CLIENT_SUFFIX = '.apps.googleusercontent.com'
const GOOGLE_CLIENT_ID_PATTERN = /^[A-Za-z0-9._-]{8,200}$/

/**
 * Trim and strip accidental surrounding quotes/newlines from a copied credential
 * (Windows `setx` values, copy-paste with quotes, `.env` style values). Never logs.
 */
export function cleanCredentialText(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  let value = raw.replace(/^[\s\uFEFF]+|[\s\uFEFF]+$/g, '')
  for (let i = 0; i < 3; i += 1) {
    if (value.length >= 2) {
      const first = value[0]
      const last = value[value.length - 1]
      if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
        value = value.slice(1, -1).trim()
        continue
      }
    }
    break
  }
  return value
}

export function cleanGoogleClientId(raw: unknown): string | null {
  const value = cleanCredentialText(raw)
  return GOOGLE_CLIENT_ID_PATTERN.test(value) ? value : null
}

/** Client secrets never contain whitespace; anything that does after cleaning is rejected. */
export function cleanGoogleClientSecret(raw: unknown): string | undefined {
  const value = cleanCredentialText(raw)
  if (!value || /\s/.test(value)) return undefined
  return value
}

/** Safe non-secret client id tail: the 12 chars immediately before `.apps.googleusercontent.com`. */
export function googleClientIdTail(clientId: string | null | undefined): string | null {
  const clean = cleanGoogleClientId(clientId)
  if (!clean) return null
  const head = clean.endsWith(GOOGLE_CLIENT_SUFFIX) ? clean.slice(0, -GOOGLE_CLIENT_SUFFIX.length) : clean
  return head.slice(-12)
}

export interface GoogleCredentialInputs {
  byoClientId?: string | null
  envClientId?: string | null
  envClientSecret?: string | null
}

export interface ResolvedGoogleCredentials {
  clientId: string
  clientSecret?: string
  source: 'byo' | 'env'
  /** True when a saved BYO Client ID differs from NETTY_GOOGLE_CLIENT_ID. */
  mismatch: boolean
  byoMatchesEnv: boolean | null
  clientIdTail: string | null
  /** Safe diagnostic tail of the saved BYO Client ID when it differs (never the full value). */
  byoTail?: string
}

/**
 * Resolve the OAuth client credentials used for BOTH the authorize URL and the
 * `/token` request. A saved BYO Client ID that differs from NETTY_GOOGLE_CLIENT_ID
 * is never mixed with NETTY_GOOGLE_CLIENT_SECRET (the secret belongs to the env client).
 */
export function resolveGoogleCredentials(input: GoogleCredentialInputs): ResolvedGoogleCredentials | null {
  const byo = cleanGoogleClientId(input.byoClientId)
  const envId = cleanGoogleClientId(input.envClientId)
  const envSecret = cleanGoogleClientSecret(input.envClientSecret)
  const clientId = byo ?? envId
  if (!clientId) return null
  const byoMatchesEnv = byo && envId ? byo === envId : null
  const mismatch = Boolean(byo && envId && byo !== envId)
  const attachSecret = Boolean(envSecret) && !mismatch
  return {
    clientId,
    source: byo ? 'byo' : 'env',
    mismatch,
    byoMatchesEnv,
    clientIdTail: googleClientIdTail(clientId),
    ...(attachSecret ? { clientSecret: envSecret } : {}),
    ...(mismatch && byo ? { byoTail: googleClientIdTail(byo) ?? undefined } : {})
  }
}

export interface GoogleClientDiagnostics {
  configured: boolean
  clientId: string | null
  clientIdSource: 'byo' | 'env' | 'none'
  clientSecretConfigured: boolean
  clientIdTail: string | null
  hasEnvClientId: boolean
  byoMatchesEnv: boolean | null
  hasClientSecret: boolean
  clientSecretLength: number
  clientSecretPrefixOk: boolean
}

/** Safe, non-secret projection safe to cross IPC (`auth:status`). No raw secret values. */
export function buildGoogleClientDiagnostics(input: GoogleCredentialInputs): GoogleClientDiagnostics {
  const byo = cleanGoogleClientId(input.byoClientId)
  const envId = cleanGoogleClientId(input.envClientId)
  const envSecret = cleanGoogleClientSecret(input.envClientSecret)
  const clientId = byo ?? envId ?? null
  const byoMatchesEnv = byo && envId ? byo === envId : null
  return {
    configured: Boolean(clientId),
    clientId,
    clientIdSource: byo ? 'byo' : envId ? 'env' : 'none',
    clientSecretConfigured: Boolean(envSecret),
    clientIdTail: googleClientIdTail(clientId),
    hasEnvClientId: Boolean(envId),
    byoMatchesEnv,
    hasClientSecret: Boolean(envSecret),
    clientSecretLength: envSecret ? envSecret.length : 0,
    clientSecretPrefixOk: Boolean(envSecret && envSecret.startsWith('GOCSPX-'))
  }
}

export function base64Url(buffer: Buffer): string {
  return buffer.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

export interface PkcePair {
  verifier: string
  challenge: string
  method: 'S256'
}

/** RFC 7636 PKCE pair: 64-char verifier (43–128 allowed) + S256 code challenge. */
export function createPkcePair(): PkcePair {
  const verifier = base64Url(randomBytes(48))
  const challenge = base64Url(createHash('sha256').update(verifier).digest())
  return { verifier, challenge, method: 'S256' }
}

export function createState(): string {
  return base64Url(randomBytes(24))
}

export function isValidPkceVerifier(verifier: string): boolean {
  return /^[A-Za-z0-9._~-]{43,128}$/.test(verifier)
}

export interface AuthUrlInput {
  clientId: string
  redirectUri: string
  state: string
  codeChallenge: string
  scopes?: readonly string[]
}

export function buildGoogleAuthUrl(input: AuthUrlInput): string {
  const url = new URL(GOOGLE_AUTH_ENDPOINT)
  url.searchParams.set('client_id', input.clientId)
  url.searchParams.set('redirect_uri', input.redirectUri)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', (input.scopes ?? GOOGLE_SCOPES).join(' '))
  url.searchParams.set('code_challenge', input.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', input.state)
  url.searchParams.set('access_type', 'offline')
  // `consent` guarantees a refresh_token on first and subsequent sign-ins.
  url.searchParams.set('prompt', 'consent')
  url.searchParams.set('include_granted_scopes', 'true')
  return url.toString()
}

export interface CallbackQuery {
  code?: string
  state?: string
  error?: string
  error_description?: string
}

export function queryFromCallbackUrl(url: URL): CallbackQuery {
  const read = (key: string): string | undefined => {
    const value = url.searchParams.get(key)
    return value === null ? undefined : value
  }
  return {
    code: read('code'),
    state: read('state'),
    error: read('error'),
    error_description: read('error_description')
  }
}

export interface CallbackValidationInput {
  query: CallbackQuery
  expectedState: string
  startedAt: number
  now?: number
  timeoutMs?: number
}

export type CallbackValidation =
  | { ok: true; code: string }
  | { ok: false; error: string; reason: 'timeout' | 'denied' | 'state_mismatch' | 'missing_code' }

/** Validate the loopback callback: timeout, OAuth error, CSRF state, then code. */
export function validateLoopbackCallback(input: CallbackValidationInput): CallbackValidation {
  const now = input.now ?? Date.now()
  const timeoutMs = input.timeoutMs ?? OAUTH_TIMEOUT_MS
  if (now - input.startedAt > timeoutMs) {
    return { ok: false, error: 'Google sign-in timed out after 3 minutes. Try again.', reason: 'timeout' }
  }
  const { query } = input
  if (query.error) {
    const detail = query.error_description ? ` — ${query.error_description}` : ''
    return {
      ok: false,
      error: query.error === 'access_denied' ? 'Google sign-in was cancelled.' : `Google sign-in failed (${query.error})${detail}`,
      reason: 'denied'
    }
  }
  if (!query.state || !input.expectedState || query.state !== input.expectedState) {
    return { ok: false, error: 'Sign-in state did not match this attempt. The callback was rejected.', reason: 'state_mismatch' }
  }
  if (!query.code || !query.code.trim()) {
    return { ok: false, error: 'Google did not return an authorization code.', reason: 'missing_code' }
  }
  return { ok: true, code: query.code }
}

/** Loopback redirect URI: always numeric 127.0.0.1 with an ephemeral port. */
export function loopbackRedirectUri(port: number): string {
  return `http://127.0.0.1:${port}`
}

/* ---------------- id_token verification (RS256 + JWKS) ---------------- */

export interface IdTokenClaims {
  iss: string
  sub: string
  aud: string | string[]
  email?: string
  email_verified?: boolean
  name?: string
  picture?: string
  exp: number
  iat?: number
  [key: string]: unknown
}

export interface JwkLike {
  kty?: string
  kid?: string
  n?: string
  e?: string
  alg?: string
  use?: string
}

export function decodeJwtParts(token: string): { header: Record<string, unknown>; payload: Record<string, unknown>; signed: string; signature: Buffer } | null {
  const parts = String(token ?? '').split('.')
  if (parts.length !== 3) return null
  try {
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) as Record<string, unknown>
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>
    return { header, payload, signed: `${parts[0]}.${parts[1]}`, signature: Buffer.from(parts[2], 'base64url') }
  } catch {
    return null
  }
}

/**
 * Verify a Google id_token against the JWKS and expected client id, then
 * return its claims. Returns null for anything malformed, unsigned or expired.
 */
export function verifyGoogleIdToken(
  idToken: string,
  options: { clientId: string; jwks: JwkLike[]; now?: number }
): IdTokenClaims | null {
  const decoded = decodeJwtParts(idToken)
  if (!decoded) return null
  const { header, payload, signed, signature } = decoded
  if (header.alg !== 'RS256') return null
  const keys = options.jwks.filter((key) => key.kty === 'RSA' && key.n && key.e)
  const candidates = header.kid ? keys.filter((key) => key.kid === header.kid) : keys
  let verified = false
  for (const jwk of candidates) {
    try {
      const publicKey = createPublicKey({ key: jwk as never, format: 'jwk' })
      if (cryptoVerify('RSA-SHA256', Buffer.from(signed), publicKey, signature)) {
        verified = true
        break
      }
    } catch {
      // try the next key
    }
  }
  if (!verified) return null
  const claims = payload as unknown as IdTokenClaims
  const nowSec = Math.floor((options.now ?? Date.now()) / 1000)
  const issuers = new Set(['accounts.google.com', 'https://accounts.google.com'])
  if (typeof claims.iss !== 'string' || !issuers.has(claims.iss)) return null
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud]
  if (!audiences.includes(options.clientId)) return null
  if (typeof claims.exp !== 'number' || claims.exp <= nowSec) return null
  if (typeof claims.sub !== 'string' || !claims.sub) return null
  return claims
}

/* ---------------- warm-charcoal loopback pages ---------------- */

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] as string)
}

export function renderLoopbackPage(kind: 'success' | 'error', detail?: string): string {
  const title = kind === 'success' ? 'Signed in to Netty Code' : 'Netty Code sign-in'
  const message =
    kind === 'success'
      ? 'Signed in to Netty Code — you can close this tab.'
      : detail?.trim() || "Sign-in didn't finish — return to Netty Code for details."
  const accent = '#D47454'
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  html,body{height:100%;margin:0;background:#181817;color:#f3efe9;font-family:"Source Sans 3","Segoe UI",system-ui,sans-serif}
  .wrap{min-height:100%;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}
  .card{max-width:460px;width:100%;background:#1F1F1D;border:1px solid #2e2c29;border-radius:18px;padding:34px 32px;box-shadow:0 24px 60px rgba(0,0,0,.45)}
  .mark{width:38px;height:38px;border-radius:11px;background:${accent};display:flex;align-items:center;justify-content:center;color:#181817;font-weight:800;font-size:18px;margin-bottom:18px}
  h1{font-family:"Source Serif 4",Georgia,serif;font-size:23px;line-height:1.25;margin:0 0 10px;font-weight:600}
  p{margin:0;color:#b9b2a8;font-size:14.5px;line-height:1.55}
  small{display:block;margin-top:20px;color:#7c766e;font-size:12px}
</style></head>
<body><div class="wrap"><div class="card">
  <div class="mark">N</div>
  <h1>${escapeHtml(message)}</h1>
  <p>Netty Code stores your chats locally and syncs only to your own hidden Google Drive appDataFolder. No Netty telemetry server is involved.</p>
  <small>${kind === 'success' ? 'You can close this tab now.' : 'You can close this tab and return to Netty Code.'}</small>
</div></div></body></html>`
}