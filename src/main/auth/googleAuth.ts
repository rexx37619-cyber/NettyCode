import { app, safeStorage, shell } from 'electron'
import { createServer, type Server } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { GoogleClientConfigStatus } from '@shared/types'
import { byoClientId } from './accounts'
import { isRestricted } from '../security/restricted'
import { writeFileAtomicSync } from '../storage/atomicJson'
import {
  buildGoogleAuthUrl,
  buildGoogleClientDiagnostics,
  createPkcePair,
  createState,
  GOOGLE_CERTS_URL,
  GOOGLE_REVOKE_ENDPOINT,
  GOOGLE_SCOPES,
  GOOGLE_TOKEN_ENDPOINT,
  GOOGLE_USERINFO_ENDPOINT,
  GoogleAuthError,
  loopbackRedirectUri,
  OAUTH_TIMEOUT_MS,
  queryFromCallbackUrl,
  renderLoopbackPage,
  resolveGoogleCredentials,
  validateLoopbackCallback,
  verifyGoogleIdToken,
  type JwkLike,
  type ResolvedGoogleCredentials
} from './googleOAuthCore'

/* ------------------------------------------------------------------ */
/* Client configuration (public client id + optional client secret)   */
/* ------------------------------------------------------------------ */

export type GoogleOAuthConfig = ResolvedGoogleCredentials

/** Raw env inputs are cleaned (trim + strip surrounding quotes) by the pure resolver. */
function envCredentialInputs(): {
  byoClientId: string | null
  envClientId: string | null
  envClientSecret: string | null
} {
  return {
    byoClientId: byoClientId(),
    envClientId: process.env.NETTY_GOOGLE_CLIENT_ID ?? null,
    envClientSecret: process.env.NETTY_GOOGLE_CLIENT_SECRET ?? null
  }
}

/** Safe non-secret diagnostics for `auth:status` (never the raw client secret). */
export function googleClientConfig(): GoogleClientConfigStatus {
  return buildGoogleClientDiagnostics(envCredentialInputs())
}

export function resolveOAuthConfig(): GoogleOAuthConfig | null {
  return resolveGoogleCredentials(envCredentialInputs())
}

/* ------------------------------------------------------------------ */
/* Token storage — encrypted with safeStorage in main, keyed by sub    */
/* ------------------------------------------------------------------ */

export interface GoogleTokenSet {
  accessToken: string
  refreshToken?: string
  /** Epoch milliseconds. */
  expiresAt: number
  scope?: string
  tokenType?: string
  idToken?: string
}

interface TokenFile {
  version: 1
  accounts: Record<string, { encrypted: string; updatedAt: string }>
}

const memoryTokens = new Map<string, GoogleTokenSet>()

function tokenFilePath(): string {
  return join(app.getPath('userData'), 'google-auth.json')
}

function readTokenFile(): TokenFile {
  try {
    const raw = JSON.parse(readFileSync(tokenFilePath(), 'utf8')) as Partial<TokenFile>
    return {
      version: 1,
      accounts: raw.accounts && typeof raw.accounts === 'object' ? (raw.accounts as TokenFile['accounts']) : {}
    }
  } catch {
    return { version: 1, accounts: {} }
  }
}

function writeTokenFile(file: TokenFile): void {
  // Crash-safe: temp file + fsync + atomic rename (never truncate the token file in place).
  writeFileAtomicSync(tokenFilePath(), JSON.stringify(file, null, 2), { mode: 0o600 })
}

function encryptTokens(tokens: GoogleTokenSet): string | null {
  if (!safeStorage.isEncryptionAvailable()) return null
  try {
    return safeStorage.encryptString(JSON.stringify(tokens)).toString('base64')
  } catch {
    return null
  }
}

function decryptTokens(encrypted: string): GoogleTokenSet | null {
  if (!safeStorage.isEncryptionAvailable()) return null
  try {
    const parsed = JSON.parse(safeStorage.decryptString(Buffer.from(encrypted, 'base64'))) as Partial<GoogleTokenSet>
    if (!parsed || typeof parsed.accessToken !== 'string' || typeof parsed.expiresAt !== 'number') return null
    return {
      accessToken: parsed.accessToken,
      ...(typeof parsed.refreshToken === 'string' ? { refreshToken: parsed.refreshToken } : {}),
      expiresAt: parsed.expiresAt,
      ...(typeof parsed.scope === 'string' ? { scope: parsed.scope } : {}),
      ...(typeof parsed.tokenType === 'string' ? { tokenType: parsed.tokenType } : {}),
      ...(typeof parsed.idToken === 'string' ? { idToken: parsed.idToken } : {})
    }
  } catch {
    return null
  }
}

/** Persist tokens strictly inside main (safeStorage), keyed by immutable Google sub. */
export function persistTokenSet(sub: string, tokens: GoogleTokenSet): void {
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(sub)) throw new GoogleAuthError('invalid_sub', 'Invalid Google account identifier.')
  memoryTokens.set(sub, { ...tokens })
  const encrypted = encryptTokens(tokens)
  if (!encrypted) return
  const file = readTokenFile()
  file.accounts = { ...file.accounts, [sub]: { encrypted, updatedAt: new Date().toISOString() } }
  writeTokenFile(file)
}

export function loadTokenSet(sub: string): GoogleTokenSet | null {
  const cached = memoryTokens.get(sub)
  if (cached) return { ...cached }
  const entry = readTokenFile().accounts[sub]
  if (!entry) return null
  const decrypted = decryptTokens(entry.encrypted)
  if (decrypted) memoryTokens.set(sub, decrypted)
  return decrypted
}

export function hasTokenSet(sub: string): boolean {
  if (memoryTokens.has(sub)) return true
  return Boolean(readTokenFile().accounts[sub])
}

/** Remove the refresh/access tokens for one account (memory + safeStorage). */
export function clearTokenSet(sub: string): void {
  memoryTokens.delete(sub)
  const file = readTokenFile()
  if (file.accounts[sub]) {
    const next = { ...file.accounts }
    delete next[sub]
    writeTokenFile({ version: 1, accounts: next })
  }
}

/** Forget every in-memory token (used on sign-out / lock). */
export function clearMemoryTokens(): void {
  memoryTokens.clear()
}

/* ------------------------------------------------------------------ */
/* Loopback server + OAuth flow                                        */
/* ------------------------------------------------------------------ */

interface ActiveLogin {
  cancel: () => void
}

let activeLogin: ActiveLogin | null = null
/** Login lock: only one Google OAuth flow may be in flight at a time in this process. */
let loginInFlight = false

export function cancelActiveGoogleLogin(): void {
  activeLogin?.cancel()
  activeLogin = null
}

export function isGoogleLoginActive(): boolean {
  return activeLogin !== null
}

async function exchangeCode(input: {
  code: string
  codeVerifier: string
  redirectUri: string
  config: GoogleOAuthConfig
}): Promise<GoogleTokenSet> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: input.code,
    client_id: input.config.clientId,
    redirect_uri: input.redirectUri,
    code_verifier: input.codeVerifier
  })
  if (input.config.clientSecret) body.set('client_secret', input.config.clientSecret)
  const response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body
  })
  const parsed = (await response.json().catch(() => ({}))) as {
    access_token?: string
    refresh_token?: string
    expires_in?: number
    scope?: string
    token_type?: string
    id_token?: string
    error?: string
    error_description?: string
  }
  if (!response.ok || !parsed.access_token) {
    const reason = parsed.error_description || parsed.error || `HTTP ${response.status}`
    throw new GoogleAuthError('token_exchange_failed', `Google rejected the sign-in code: ${reason}`)
  }
  return {
    accessToken: parsed.access_token,
    ...(parsed.refresh_token ? { refreshToken: parsed.refresh_token } : {}),
    expiresAt: Date.now() + Math.max(0, Number(parsed.expires_in ?? 3600)) * 1000,
    ...(parsed.scope ? { scope: parsed.scope } : {}),
    ...(parsed.token_type ? { tokenType: parsed.token_type } : {}),
    ...(parsed.id_token ? { idToken: parsed.id_token } : {})
  }
}

async function fetchJwks(): Promise<JwkLike[] | null> {
  try {
    const response = await fetch(GOOGLE_CERTS_URL, { headers: { accept: 'application/json' } })
    if (!response.ok) return null
    const parsed = (await response.json()) as { keys?: JwkLike[] }
    return Array.isArray(parsed.keys) ? parsed.keys : null
  } catch {
    return null
  }
}

interface GoogleIdentity {
  sub: string
  email?: string
  name?: string
  picture?: string
}

async function fetchIdentity(tokens: GoogleTokenSet, clientId: string): Promise<GoogleIdentity> {
  const response = await fetch(GOOGLE_USERINFO_ENDPOINT, {
    headers: { authorization: `Bearer ${tokens.accessToken}`, accept: 'application/json' }
  })
  if (!response.ok) {
    throw new GoogleAuthError('userinfo_failed', `Google did not return profile details (HTTP ${response.status}).`)
  }
  const info = (await response.json()) as { sub?: string; email?: string; name?: string; picture?: string }
  if (typeof info.sub !== 'string' || !info.sub) {
    throw new GoogleAuthError('userinfo_failed', 'Google did not return an account id.')
  }
  if (tokens.idToken) {
    const jwks = await fetchJwks()
    if (jwks) {
      const claims = verifyGoogleIdToken(tokens.idToken, { clientId, jwks })
      if (!claims || claims.sub !== info.sub) {
        throw new GoogleAuthError('invalid_id_token', 'Google identity token could not be verified.')
      }
    }
  }
  return {
    sub: info.sub,
    ...(info.email ? { email: info.email } : {}),
    ...(info.name ? { name: info.name } : {}),
    ...(info.picture ? { picture: info.picture } : {})
  }
}

/** Avatar download is strictly optional: bounded by a short timeout and always fails soft to initials. */
export const AVATAR_FETCH_TIMEOUT_MS = 2500

/**
 * Fetch the Google avatar in main and inline it as a data: URL (CSP-safe, no external img-src).
 * Never blocks sign-in: short timeout + abort, any failure (including a hung request) resolves
 * to `undefined` so the account simply falls back to its initials avatar.
 */
export async function fetchAvatarDataUrl(
  picture: string | undefined,
  options: { timeoutMs?: number } = {}
): Promise<string | undefined> {
  if (!picture || !/^https:\/\//i.test(picture)) return undefined
  const timeoutMs = Math.max(1, options.timeoutMs ?? AVATAR_FETCH_TIMEOUT_MS)
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      try {
        controller.abort()
      } catch {
        // ignore
      }
      resolve(undefined)
    }, timeoutMs)
  })
  const load = (async (): Promise<string | undefined> => {
    try {
      const response = await fetch(picture, { headers: { accept: 'image/*' }, signal: controller.signal })
      if (!response.ok) return undefined
      const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
      if (!/^image\/(png|jpeg|jpg|webp|gif)$/.test(contentType)) return undefined
      const declaredLength = Number(response.headers.get('content-length') ?? '0')
      if (Number.isFinite(declaredLength) && declaredLength > 300_000) return undefined
      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.length === 0 || buffer.length > 300_000) return undefined
      return `data:${contentType};base64,${buffer.toString('base64')}`
    } catch {
      return undefined
    }
  })()
  try {
    return await Promise.race([load, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export interface GoogleSignInOutcome {
  sub: string
  email?: string
  name?: string
  avatarDataUrl?: string
  tokens: GoogleTokenSet
}

function withDeadline<T>(promise: Promise<T>, ms: number, onTimeout: () => GoogleAuthError): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(onTimeout()), Math.max(1, ms))
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

/**
 * Run one RFC 8252 desktop OAuth 2.0 + PKCE sign-in through the system browser:
 * ephemeral loopback listener on 127.0.0.1:0, CSRF state check, 3-minute timeout
 * and Cancel support. Google handles both sign-in and sign-up on this same flow.
 *
 * The loopback HTTP response is held open until the `/token` exchange AND id_token
 * verification succeed (bounded by the timeout), so the browser only ever shows
 * "Signed in" when sign-in genuinely succeeded.
 */
export async function runGoogleOAuthFlow(
  options: { timeoutMs?: number; avatarTimeoutMs?: number } = {}
): Promise<GoogleSignInOutcome> {
  if (isRestricted()) {
    throw new GoogleAuthError('restricted', 'Google sign-in is disabled in --restricted mode.')
  }
  const config = resolveOAuthConfig()
  if (!config) {
    throw new GoogleAuthError(
      'not_configured',
      'No Google OAuth Client ID is configured. Add your Desktop app Client ID in Settings → Account & Sync (or set NETTY_GOOGLE_CLIENT_ID).'
    )
  }
  if (config.mismatch) {
    // Never mix a stale saved BYO Client ID with NETTY_GOOGLE_CLIENT_SECRET — they belong to different clients.
    throw new GoogleAuthError(
      'client_id_mismatch',
      `Saved BYO Client ID (…${config.byoTail ?? 'unknown'}.apps.googleusercontent.com) differs from NETTY_GOOGLE_CLIENT_ID. Click “Reset to env Client ID” in Settings → Account & Sync, or save the matching Client ID, then try again.`
    )
  }
  if (loginInFlight || activeLogin) {
    throw new GoogleAuthError('login_in_progress', 'A Google sign-in is already in progress. Finish or cancel it first.')
  }
  loginInFlight = true
  const { verifier, challenge } = createPkcePair()
  const state = createState()
  const startedAt = Date.now()
  const timeoutMs = options.timeoutMs ?? OAUTH_TIMEOUT_MS

  let server: Server | null = null
  let pendingResponse: import('node:http').ServerResponse | null = null
  let settled = false
  let timer: ReturnType<typeof setTimeout> | null = null

  let resolveCode!: (code: string) => void
  let rejectCode!: (error: GoogleAuthError) => void
  const waitForCode = new Promise<string>((resolve, reject) => {
    resolveCode = resolve
    rejectCode = reject
  })

  const respond = (response: import('node:http').ServerResponse, status: number, html: string): void => {
    try {
      if (response.writableEnded) return
      response.writeHead(status, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"
      })
      response.end(html)
    } catch {
      // Browser tab was closed while the callback response was held open.
    }
  }
  const respondErrorPage = (): void => {
    const held = pendingResponse
    pendingResponse = null
    if (held) respond(held, 400, renderLoopbackPage('error'))
  }
  const closeServer = (): void => {
    try {
      server?.close()
    } catch {
      // already closed
    }
  }
  const failWait = (error: GoogleAuthError): void => {
    if (settled) return
    settled = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    activeLogin = null
    rejectCode(error)
  }
  const resolveWait = (code: string): void => {
    if (settled) return
    settled = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    activeLogin = null
    resolveCode(code)
  }
  const cancel = (): void => {
    failWait(new GoogleAuthError('cancelled', 'Google sign-in was cancelled.'))
  }

  // Bounds BOTH the browser wait and the held /token exchange + id_token verification.
  timer = setTimeout(() => {
    failWait(new GoogleAuthError('timeout', 'Google sign-in timed out after 3 minutes. Try again.'))
  }, timeoutMs)
  activeLogin = { cancel }

  server = createServer((request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === '/favicon.ico') {
        response.writeHead(204)
        response.end()
        return
      }
      if (url.pathname !== '/' && url.pathname !== '/callback') {
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        response.end('Not found')
        return
      }
      const validation = validateLoopbackCallback({
        query: queryFromCallbackUrl(url),
        expectedState: state,
        startedAt,
        timeoutMs
      })
      if (!validation.ok) {
        respond(response, 400, renderLoopbackPage('error', validation.error))
        failWait(new GoogleAuthError(validation.reason, validation.error))
        return
      }
      // Hold this browser response open until /token exchange AND id_token verification
      // finish — it must never say "Signed in" before sign-in actually succeeds.
      pendingResponse = response
      response.once('close', () => {
        if (pendingResponse === response) pendingResponse = null
      })
      resolveWait(validation.code)
    } catch {
      try {
        response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
        response.end('Bad request')
      } catch {
        // socket already gone
      }
      failWait(new GoogleAuthError('callback_error', 'Could not process the Google sign-in callback.'))
    }
  })
  server.on('error', (error) => {
    failWait(new GoogleAuthError('loopback_error', `Could not start the local sign-in listener: ${error.message}`))
  })

  try {
    await new Promise<void>((resolve, reject) => {
      server?.once('listening', () => resolve())
      server?.once('error', (error) => reject(new GoogleAuthError('loopback_error', error.message)))
      server?.listen(0, '127.0.0.1')
    })
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    if (!port) throw new GoogleAuthError('loopback_error', 'Could not allocate a local sign-in port.')
    const redirectUri = loopbackRedirectUri(port)
    // The exact same resolved clientId is used for the authorize URL and the /token request.
    const authUrl = buildGoogleAuthUrl({
      clientId: config.clientId,
      redirectUri,
      state,
      codeChallenge: challenge,
      scopes: GOOGLE_SCOPES
    })
    await shell.openExternal(authUrl)
    const code = await waitForCode
    const remainingMs = (): number => Math.max(1_000, startedAt + timeoutMs - Date.now())
    const tokens = await withDeadline(
      exchangeCode({ code, codeVerifier: verifier, redirectUri, config }),
      remainingMs(),
      () => new GoogleAuthError('timeout', 'Google sign-in timed out after 3 minutes. Try again.')
    )
    const identity = await withDeadline(
      fetchIdentity(tokens, config.clientId),
      remainingMs(),
      () => new GoogleAuthError('timeout', 'Google sign-in timed out after 3 minutes. Try again.')
    )
    // Token exchange AND id_token verification succeeded — only now confirm in the browser tab.
    const held = pendingResponse
    pendingResponse = null
    if (held) respond(held, 200, renderLoopbackPage('success'))
    // Optional avatar: short timeout, fail-soft to initials — never stalls sign-in.
    const avatarDataUrl = await fetchAvatarDataUrl(identity.picture, {
      timeoutMs: options.avatarTimeoutMs ?? AVATAR_FETCH_TIMEOUT_MS
    })
    return {
      sub: identity.sub,
      ...(identity.email ? { email: identity.email } : {}),
      ...(identity.name ? { name: identity.name } : {}),
      ...(avatarDataUrl ? { avatarDataUrl } : {}),
      tokens
    }
  } catch (error) {
    respondErrorPage()
    throw error
  } finally {
    // A browser tab still waiting on an unfinished flow must see the failure page, never "Signed in".
    respondErrorPage()
    if (timer) clearTimeout(timer)
    closeServer()
    activeLogin = null
    loginInFlight = false
  }
}

/**
 * Single-flight refresh mutex: concurrent callers that see an expired access token
 * (e.g. ten parallel Drive requests that all got a 401) share ONE refresh request
 * and its result instead of each triggering a refresh.
 */
const refreshInFlight = new Map<string, Promise<string>>()

export async function getFreshAccessToken(sub: string): Promise<string> {
  const tokens = loadTokenSet(sub)
  if (!tokens) throw new GoogleAuthError('reconnect_required', 'Google sign-in is required again — reconnect Google.')
  if (tokens.expiresAt - 60_000 > Date.now()) return tokens.accessToken
  const pending = refreshInFlight.get(sub)
  if (pending) return pending
  let guarded: Promise<string>
  guarded = refreshAccessToken(sub).finally(() => {
    if (refreshInFlight.get(sub) === guarded) refreshInFlight.delete(sub)
  })
  refreshInFlight.set(sub, guarded)
  return guarded
}

async function refreshAccessToken(sub: string): Promise<string> {
  const tokens = loadTokenSet(sub)
  if (!tokens) throw new GoogleAuthError('reconnect_required', 'Google sign-in is required again — reconnect Google.')
  if (tokens.expiresAt - 60_000 > Date.now()) return tokens.accessToken
  if (!tokens.refreshToken) throw new GoogleAuthError('reconnect_required', 'Google sign-in expired — reconnect Google.')
  const config = resolveOAuthConfig()
  if (!config) {
    throw new GoogleAuthError('not_configured', 'No Google OAuth Client ID is configured. Reconnect Google in Settings → Account & Sync.')
  }
  if (config.mismatch) {
    // Never refresh against a different client than the one the env secret belongs to.
    throw new GoogleAuthError(
      'client_id_mismatch',
      `Saved BYO Client ID (…${config.byoTail ?? 'unknown'}.apps.googleusercontent.com) differs from NETTY_GOOGLE_CLIENT_ID. Reset to the env Client ID in Settings → Account & Sync, then reconnect Google.`
    )
  }
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: tokens.refreshToken,
    client_id: config.clientId
  })
  if (config.clientSecret) body.set('client_secret', config.clientSecret)
  let response: Response
  try {
    response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body
    })
  } catch (error) {
    throw new GoogleAuthError('network', `Could not reach Google to refresh sign-in: ${error instanceof Error ? error.message : String(error)}`)
  }
  const parsed = (await response.json().catch(() => ({}))) as {
    access_token?: string
    expires_in?: number
    token_type?: string
    scope?: string
    refresh_token?: string
    error?: string
  }
  if (!response.ok || !parsed.access_token) {
    if (parsed.error === 'invalid_grant' || response.status === 400 || response.status === 401) {
      // Revoked / expired refresh token (e.g. 7-day Testing-mode expiry): keep the
      // refresh token record until the user reconnects, but force a reconnect prompt.
      throw new GoogleAuthError('reconnect_required', 'Google sign-in expired — reconnect Google to resume sync.')
    }
    throw new GoogleAuthError('network', `Google token refresh failed (HTTP ${response.status}).`)
  }
  const next: GoogleTokenSet = {
    ...tokens,
    accessToken: parsed.access_token,
    expiresAt: Date.now() + Math.max(0, Number(parsed.expires_in ?? 3600)) * 1000,
    ...(parsed.refresh_token ? { refreshToken: parsed.refresh_token } : {}),
    ...(parsed.scope ? { scope: parsed.scope } : {}),
    ...(parsed.token_type ? { tokenType: parsed.token_type } : {})
  }
  persistTokenSet(sub, next)
  return next.accessToken
}

/** Best-effort revoke on sign-out (never logs the token). */
export async function revokeGoogleToken(token: string | undefined): Promise<void> {
  if (!token) return
  try {
    await fetch(GOOGLE_REVOKE_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(5000)
    })
  } catch {
    // Offline / already revoked / timed out — local deletion still happens.
  }
}

export function hasStoredTokenFile(): boolean {
  return existsSync(tokenFilePath())
}