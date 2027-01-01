import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountProfile } from '../../src/shared/types'

const electronMock = vi.hoisted(() => ({
  userData: '',
  openedUrls: [] as string[],
  onOpenExternal: null as ((url: string) => void) | null
}))

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? electronMock.userData : tmpdir())
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (buffer: Buffer) => buffer.toString('utf8')
  },
  shell: {
    openExternal: async (url: string) => {
      electronMock.openedUrls.push(url)
      electronMock.onOpenExternal?.(url)
      return true
    }
  }
}))

import {
  FORBIDDEN_SECRET_KEYS,
  composeAuthStatus,
  payloadContainsSecretKeys,
  publicAccountProfile,
  publicGoogleConfig
} from '../../src/main/auth/authStatus'
import {
  GOOGLE_CERTS_URL,
  GOOGLE_SCOPES,
  GOOGLE_TOKEN_ENDPOINT,
  GOOGLE_USERINFO_ENDPOINT,
  OAUTH_TIMEOUT_MS,
  base64Url,
  buildGoogleAuthUrl,
  buildGoogleClientDiagnostics,
  cleanCredentialText,
  cleanGoogleClientId,
  cleanGoogleClientSecret,
  createPkcePair,
  createState,
  googleClientIdTail,
  isValidPkceVerifier,
  loopbackRedirectUri,
  queryFromCallbackUrl,
  renderLoopbackPage,
  resolveGoogleCredentials,
  validateLoopbackCallback,
  verifyGoogleIdToken
} from '../../src/main/auth/googleOAuthCore'
import {
  cancelActiveGoogleLogin,
  clearMemoryTokens,
  googleClientConfig,
  resolveOAuthConfig,
  runGoogleOAuthFlow
} from '../../src/main/auth/googleAuth'
import { reloadAccountsRegistry, setByoClientId } from '../../src/main/auth/accounts'

function b64urlSha256(input: string): string {
  return createHash('sha256').update(input).digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

describe('Google OAuth PKCE (RFC 8252 / RFC 7636 S256)', () => {
  it('creates a 43-128 char verifier and a matching S256 challenge', () => {
    const pair = createPkcePair()
    expect(pair.method).toBe('S256')
    expect(pair.verifier.length).toBeGreaterThanOrEqual(43)
    expect(pair.verifier.length).toBeLessThanOrEqual(128)
    expect(isValidPkceVerifier(pair.verifier)).toBe(true)
    expect(pair.challenge).toBe(b64urlSha256(pair.verifier))
    expect(pair.challenge).not.toContain('=')
    expect(pair.challenge).not.toBe(pair.verifier)
  })

  it('matches the RFC 7636 Appendix B test vector', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'
    expect(isValidPkceVerifier(verifier)).toBe(true)
    expect(b64urlSha256(verifier)).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM')
  })

  it('generates a different verifier/state every time and validates verifier charset/length', () => {
    const a = createPkcePair()
    const b = createPkcePair()
    expect(a.verifier).not.toBe(b.verifier)
    expect(a.challenge).not.toBe(b.challenge)
    expect(createState()).not.toBe(createState())
    expect(isValidPkceVerifier('too-short')).toBe(false)
    expect(isValidPkceVerifier('x'.repeat(42))).toBe(false)
    expect(isValidPkceVerifier('x'.repeat(129))).toBe(false)
    expect(isValidPkceVerifier(`${'x'.repeat(42)}!`)).toBe(false)
    expect(isValidPkceVerifier('x'.repeat(43))).toBe(true)
    expect(isValidPkceVerifier('x'.repeat(128))).toBe(true)
  })

  it('builds the auth URL with S256, offline access, CSRF state and only the appDataFolder Drive scope', () => {
    const state = createState()
    const pair = createPkcePair()
    const url = new URL(
      buildGoogleAuthUrl({
        clientId: '1234-abc.apps.googleusercontent.com',
        redirectUri: loopbackRedirectUri(51234),
        state,
        codeChallenge: pair.challenge
      })
    )
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('code_challenge')).toBe(pair.challenge)
    expect(url.searchParams.get('state')).toBe(state)
    expect(url.searchParams.get('access_type')).toBe('offline')
    expect(url.searchParams.get('prompt')).toBe('consent')
    expect(url.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:51234')

    const scopes = (url.searchParams.get('scope') ?? '').split(' ')
    expect(scopes).toEqual([...GOOGLE_SCOPES])
    expect(scopes).toContain('openid')
    expect(scopes).toContain('email')
    expect(scopes).toContain('profile')
    expect(scopes).toContain('https://www.googleapis.com/auth/drive.appdata')
    // Never request the full Drive scope (which would expose visible Drive files).
    expect(scopes).not.toContain('https://www.googleapis.com/auth/drive')
    expect(url.searchParams.get('scope')).not.toContain('auth/drive ')
    expect(url.searchParams.get('scope')?.endsWith('auth/drive')).toBe(false)
  })

  it('always uses the 127.0.0.1 loopback literal, never localhost', () => {
    for (const port of [0, 65535, 51234]) {
      const uri = loopbackRedirectUri(port)
      expect(uri).toBe(`http://127.0.0.1:${port}`)
      expect(uri).not.toContain('localhost')
    }
  })
})

describe('Google OAuth loopback callback validation', () => {
  const startedAt = 1_800_000_000_000
  const expectedState = 'expected-state-value'

  function callbackUrl(params: Record<string, string>): URL {
    const url = new URL('http://127.0.0.1:50000/')
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
    return url
  }

  it('accepts a matching state + code inside the timeout window', () => {
    const query = queryFromCallbackUrl(callbackUrl({ code: 'auth-code-1', state: expectedState }))
    const result = validateLoopbackCallback({ query, expectedState, startedAt, now: startedAt + 5_000 })
    expect(result).toEqual({ ok: true, code: 'auth-code-1' })
  })

  it('rejects a CSRF state mismatch (wrong or missing state)', () => {
    const wrong = validateLoopbackCallback({
      query: { code: 'auth-code-1', state: 'attacker-state' },
      expectedState,
      startedAt,
      now: startedAt + 1_000
    })
    expect(wrong).toEqual({ ok: false, error: expect.stringContaining('state did not match'), reason: 'state_mismatch' })

    const missing = validateLoopbackCallback({
      query: { code: 'auth-code-1' },
      expectedState,
      startedAt,
      now: startedAt + 1_000
    })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.reason).toBe('state_mismatch')

    const missingExpected = validateLoopbackCallback({
      query: { code: 'auth-code-1', state: '' },
      expectedState: '',
      startedAt,
      now: startedAt + 1_000
    })
    expect(missingExpected.ok).toBe(false)
    if (!missingExpected.ok) expect(missingExpected.reason).toBe('state_mismatch')
  })

  it('rejects a callback that arrives after the 3 minute timeout', () => {
    expect(OAUTH_TIMEOUT_MS).toBe(180_000)
    const exact = validateLoopbackCallback({
      query: { code: 'auth-code-1', state: expectedState },
      expectedState,
      startedAt,
      now: startedAt + OAUTH_TIMEOUT_MS
    })
    expect(exact).toEqual({ ok: true, code: 'auth-code-1' })

    const expired = validateLoopbackCallback({
      query: { code: 'auth-code-1', state: expectedState },
      expectedState,
      startedAt,
      now: startedAt + OAUTH_TIMEOUT_MS + 1
    })
    expect(expired.ok).toBe(false)
    if (!expired.ok) {
      expect(expired.reason).toBe('timeout')
      expect(expired.error).toContain('timed out')
    }
    // Even a state mismatch is reported as a timeout once expired.
    const expiredMismatch = validateLoopbackCallback({
      query: { code: 'auth-code-1', state: 'wrong' },
      expectedState,
      startedAt,
      now: startedAt + OAUTH_TIMEOUT_MS + 500
    })
    expect(expiredMismatch.ok).toBe(false)
    if (!expiredMismatch.ok) expect(expiredMismatch.reason).toBe('timeout')
  })

  it('maps Google OAuth errors and missing codes', () => {
    const denied = validateLoopbackCallback({
      query: { error: 'access_denied', state: expectedState },
      expectedState,
      startedAt,
      now: startedAt + 1_000
    })
    expect(denied).toEqual({ ok: false, error: 'Google sign-in was cancelled.', reason: 'denied' })

    const other = validateLoopbackCallback({
      query: { error: 'server_error', error_description: 'try later', state: expectedState },
      expectedState,
      startedAt,
      now: startedAt + 1_000
    })
    expect(other.ok).toBe(false)
    if (!other.ok) {
      expect(other.reason).toBe('denied')
      expect(other.error).toContain('server_error')
      expect(other.error).toContain('try later')
    }

    const noCode = validateLoopbackCallback({
      query: { state: expectedState, code: '   ' },
      expectedState,
      startedAt,
      now: startedAt + 1_000
    })
    expect(noCode.ok).toBe(false)
    if (!noCode.ok) expect(noCode.reason).toBe('missing_code')
  })

  it('renders the warm-charcoal confirmation page without echoing untrusted HTML', () => {
    const success = renderLoopbackPage('success')
    expect(success).toContain('Signed in to Netty Code — you can close this tab.')
    expect(success).toContain('#181817')
    expect(success).toContain('#1F1F1D')
    expect(success).toContain('#D47454')

    const failure = renderLoopbackPage('error', '<script>alert("x")</script>')
    expect(failure).not.toContain('<script>alert("x")</script>')
    expect(failure).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;')

    // Default failure page: warm charcoal + terracotta accent, never says "Signed in".
    const failureDefault = renderLoopbackPage('error')
    // Escaped for HTML (&#39;), which renders as the apostrophe in the browser.
    expect(failureDefault).toContain("Sign-in didn&#39;t finish — return to Netty Code for details.")
    expect(failureDefault).not.toContain('Signed in to Netty Code')
    expect(failureDefault).toContain('#181817')
    expect(failureDefault).toContain('#1F1F1D')
    expect(failureDefault).toContain('#D47454')
  })
})

describe('Google id_token verification (RS256 + JWKS)', () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = publicKey.export({ format: 'jwk' }) as { kty: string; n?: string; e?: string }
  const jwks = [{ ...jwk, kid: 'key-1', alg: 'RS256', use: 'sig' }]

  function makeToken(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: 'RS256', typ: 'JWT', kid: 'key-1' }): string {
    const head = base64Url(Buffer.from(JSON.stringify(header)))
    const body = base64Url(Buffer.from(JSON.stringify(claims)))
    const signature = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey)
    return `${head}.${body}.${base64Url(signature)}`
  }

  const baseClaims = () => ({
    iss: 'https://accounts.google.com',
    sub: 'sub-abc-123',
    aud: 'client-123.apps.googleusercontent.com',
    email: 'ada@example.com',
    email_verified: true,
    name: 'Ada Lovelace',
    picture: 'https://lh3.googleusercontent.com/a/example',
    exp: Math.floor(Date.now() / 1000) + 3600,
    iat: Math.floor(Date.now() / 1000)
  })

  it('accepts a valid Google-signed token and returns sub/email/name', () => {
    const claims = verifyGoogleIdToken(makeToken(baseClaims()), { clientId: 'client-123.apps.googleusercontent.com', jwks })
    expect(claims).not.toBeNull()
    expect(claims?.sub).toBe('sub-abc-123')
    expect(claims?.email).toBe('ada@example.com')
    expect(claims?.name).toBe('Ada Lovelace')
  })

  it('rejects wrong audience, wrong issuer, expiry, tampering and unsigned tokens', () => {
    const clientId = 'client-123.apps.googleusercontent.com'
    expect(verifyGoogleIdToken(makeToken(baseClaims()), { clientId: 'other-client.apps.googleusercontent.com', jwks })).toBeNull()
    expect(verifyGoogleIdToken(makeToken({ ...baseClaims(), iss: 'https://evil.example' }), { clientId, jwks })).toBeNull()
    expect(verifyGoogleIdToken(makeToken({ ...baseClaims(), exp: Math.floor(Date.now() / 1000) - 5 }), { clientId, jwks })).toBeNull()
    expect(verifyGoogleIdToken(makeToken({ ...baseClaims(), sub: '' }), { clientId, jwks })).toBeNull()

    const valid = makeToken(baseClaims())
    const [head, body, sig] = valid.split('.')
    const tampered = `${head}.${base64Url(Buffer.from(JSON.stringify({ ...baseClaims(), sub: 'attacker' })))}.${sig}`
    expect(verifyGoogleIdToken(tampered, { clientId, jwks })).toBeNull()

    const unsigned = `${base64Url(Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })))}.${body}.`
    expect(verifyGoogleIdToken(unsigned, { clientId, jwks })).toBeNull()
    expect(verifyGoogleIdToken('not-a-jwt', { clientId, jwks })).toBeNull()
    expect(verifyGoogleIdToken(makeToken(baseClaims()), { clientId, jwks: [] })).toBeNull()
  })
})

describe('Renderer auth status allowlist (never carries tokens or secrets)', () => {
  const now = '2026-01-01T00:00:00.000Z'

  it('strips every non-allowlisted secret field, external avatar URLs and client secrets', () => {
    const pollutedActive = {
      id: 'google-sub-1',
      kind: 'google',
      sub: 'sub-1',
      email: 'ada@example.com',
      name: 'Ada',
      avatarDataUrl: 'https://evil.example/avatar.png',
      addedAt: now,
      accessToken: 'RAW_ACCESS_TOKEN_VALUE',
      refreshToken: 'RAW_REFRESH_TOKEN_VALUE',
      idToken: 'RAW_ID_TOKEN_VALUE',
      clientSecret: 'RAW_CLIENT_SECRET_VALUE',
      apiKey: 'RAW_API_KEY_VALUE'
    } as unknown as AccountProfile

    const pollutedGuest = {
      id: 'local-default',
      kind: 'local',
      name: 'Guest',
      addedAt: now,
      refresh_token: 'RAW_GUEST_REFRESH_VALUE'
    } as unknown as AccountProfile

    const status = composeAuthStatus({
      activeAccountId: 'google-sub-1',
      active: pollutedActive,
      accounts: [pollutedActive],
      guest: pollutedGuest,
      google: {
        configured: true,
        clientId: '1234-abc.apps.googleusercontent.com',
        clientIdSource: 'byo',
        clientSecretConfigured: true,
        clientIdTail: '4-abc',
        hasEnvClientId: false,
        byoMatchesEnv: null,
        hasClientSecret: true,
        clientSecretLength: 35,
        clientSecretPrefixOk: true,
        // @ts-expect-error defensive: a secret value mistakenly attached must never be projected.
        clientSecret: 'RAW_CLIENT_SECRET_VALUE',
        client_secret: 'RAW_CLIENT_SECRET_VALUE'
      },
      restricted: false,
      onboardingSeen: true,
      pendingMigration: { accountId: 'google-sub-1', from: 'local-default', sessions: 14, hasSettings: true, hasProviders: false },
      signingIn: false
    })

    const serialized = JSON.stringify(status)
    for (const secret of [
      'RAW_ACCESS_TOKEN_VALUE',
      'RAW_REFRESH_TOKEN_VALUE',
      'RAW_ID_TOKEN_VALUE',
      'RAW_CLIENT_SECRET_VALUE',
      'RAW_API_KEY_VALUE',
      'RAW_GUEST_REFRESH_VALUE'
    ]) {
      expect(serialized).not.toContain(secret)
    }
    expect(payloadContainsSecretKeys(status)).toBe(false)
    // Cacheable avatars must be data: URLs — external image URLs are dropped.
    expect(status.active.avatarDataUrl).toBeUndefined()
    expect(status.google.clientId).toBe('1234-abc.apps.googleusercontent.com')
    expect(status.google.clientSecretConfigured).toBe(true)
    expect(status.pendingMigration).toEqual({
      accountId: 'google-sub-1',
      from: 'local-default',
      sessions: 14,
      hasSettings: true,
      hasProviders: false
    })
    expect(Object.keys(status.active).sort()).toEqual(['addedAt', 'email', 'id', 'kind', 'name', 'sub'].sort())
    // Local/guest profiles only project id/kind/addedAt — no display-name passthrough.
    expect(Object.keys(status.guest).sort()).toEqual(['addedAt', 'id', 'kind'].sort())
    expect(status.guest.kind).toBe('local')
    expect(status.accounts).toHaveLength(1)
  })

  it('keeps CSP-safe data: URL avatars, forbidden-key list coverage and public profile shape', () => {
    const dataUrl = 'data:image/png;base64,iVBORw0KGgo='
    const profile = publicAccountProfile({
      id: 'google-sub-2',
      kind: 'google',
      sub: 'sub-2',
      email: 'grace@example.com',
      name: 'Grace',
      avatarDataUrl: dataUrl,
      addedAt: now,
      needsReconnect: true
    })
    expect(profile.avatarDataUrl).toBe(dataUrl)
    expect(profile.needsReconnect).toBe(true)
    expect(payloadContainsSecretKeys(profile)).toBe(false)

    for (const key of ['accessToken', 'refreshToken', 'idToken', 'clientSecret', 'apiKey', 'password', 'passphrase']) {
      expect(FORBIDDEN_SECRET_KEYS as readonly string[]).toContain(key)
    }
    expect(payloadContainsSecretKeys({ nested: [{ refreshToken: 'x' }] })).toBe(true)
    expect(payloadContainsSecretKeys({ safe: { email: 'a@b.c' } })).toBe(false)
  })
})

/* ------------------------------------------------------------------ */
/* Credential cleaning, BYO-vs-env mismatch and safe diagnostics        */
/* ------------------------------------------------------------------ */

describe('Google OAuth credential cleaning, resolution and mismatch diagnostics', () => {
  const SECRET_PREFIX = 'GO' + 'CSPX-'
  const ENV_ID = 'env-client-128t8tjpcmk4.apps.googleusercontent.com'
  const BYO_ID = 'byo-client-j1g2u3r53t2p.apps.googleusercontent.com'
  const SECRET = `${SECRET_PREFIX}credential-cleaning-test-12345`
  const SUFFIX = '.apps.googleusercontent.com'

  beforeEach(() => {
    electronMock.userData = mkdtempSync(join(tmpdir(), 'netty-oauth-cred-'))
    mkdirSync(join(electronMock.userData, 'accounts'), { recursive: true })
    reloadAccountsRegistry()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    try {
      setByoClientId(null)
    } catch {
      // ignore
    }
    try {
      rmSync(electronMock.userData, { recursive: true, force: true })
    } catch {
      // ignore
    }
  })

  it('trims whitespace/newlines and strips accidental surrounding quotes from client id and secret', () => {
    expect(cleanCredentialText('  "abc-def"  ')).toBe('abc-def')
    expect(cleanCredentialText("\n'abc-def'\r\n")).toBe('abc-def')
    expect(cleanCredentialText('  plain  ')).toBe('plain')
    expect(cleanCredentialText('   ')).toBe('')
    expect(cleanGoogleClientId(`  "${ENV_ID}"  `)).toBe(ENV_ID)
    expect(cleanGoogleClientId(`\n'${ENV_ID}'\n`)).toBe(ENV_ID)
    expect(cleanGoogleClientId('has space.apps.googleusercontent.com')).toBeNull()
    expect(cleanGoogleClientId('short')).toBeNull()
    expect(cleanGoogleClientId(null)).toBeNull()
    expect(cleanGoogleClientSecret(`  "${SECRET}"  `)).toBe(SECRET)
    expect(cleanGoogleClientSecret(` '${SECRET}' `)).toBe(SECRET)
    // A secret with inner whitespace/newline is malformed and rejected, never silently used.
    expect(cleanGoogleClientSecret(`${SECRET_PREFIX}abc\n123`)).toBeUndefined()
    expect(cleanGoogleClientSecret('   ')).toBeUndefined()
    expect(cleanGoogleClientSecret(undefined)).toBeUndefined()

    // clientIdTail = the 12 characters immediately before `.apps.googleusercontent.com`.
    const head = ENV_ID.slice(0, -SUFFIX.length)
    expect(googleClientIdTail(ENV_ID)).toBe(head.slice(-12))
    expect(googleClientIdTail(` "${ENV_ID}" `)).toBe(head.slice(-12))
    expect(googleClientIdTail(ENV_ID)).toHaveLength(12)
    expect(googleClientIdTail('not valid')).toBeNull()
  })

  it('resolves cleaned credentials and never attaches the env secret to a different saved BYO Client ID', () => {
    const mismatch = resolveGoogleCredentials({ byoClientId: ` "${BYO_ID}" `, envClientId: ENV_ID, envClientSecret: ` '${SECRET}' ` })
    expect(mismatch).toEqual({
      clientId: BYO_ID,
      source: 'byo',
      mismatch: true,
      byoMatchesEnv: false,
      clientIdTail: googleClientIdTail(BYO_ID),
      byoTail: googleClientIdTail(BYO_ID)
    })
    expect(mismatch?.clientSecret).toBeUndefined()

    const envOnly = resolveGoogleCredentials({ byoClientId: null, envClientId: `  "${ENV_ID}"  `, envClientSecret: `\n'${SECRET}'\n` })
    expect(envOnly).toEqual({
      clientId: ENV_ID,
      clientSecret: SECRET,
      source: 'env',
      mismatch: false,
      byoMatchesEnv: null,
      clientIdTail: googleClientIdTail(ENV_ID)
    })

    // A BYO Client ID identical to the env Client ID is the same client, so the env secret is usable.
    const same = resolveGoogleCredentials({ byoClientId: ENV_ID, envClientId: ENV_ID, envClientSecret: SECRET })
    expect(same).toMatchObject({ clientId: ENV_ID, clientSecret: SECRET, source: 'byo', mismatch: false, byoMatchesEnv: true })

    // BYO without any env client id keeps no env secret? (env secret alone still attaches only when there is no conflict)
    const byoOnly = resolveGoogleCredentials({ byoClientId: BYO_ID, envClientId: null, envClientSecret: null })
    expect(byoOnly).toMatchObject({ clientId: BYO_ID, source: 'byo', mismatch: false, byoMatchesEnv: null })
    expect(byoOnly?.clientSecret).toBeUndefined()

    // Invalid / quoted-only garbage resolves to nothing rather than mixing pieces.
    expect(resolveGoogleCredentials({ byoClientId: 'https://evil.example/x', envClientId: 'not a client id', envClientSecret: SECRET })).toBeNull()
    expect(resolveGoogleCredentials({ byoClientId: null, envClientId: null, envClientSecret: SECRET })).toBeNull()
  })

  it('detects the saved BYO-vs-env mismatch through auth resolution and clearing the override returns to the env pair', () => {
    vi.stubEnv('NETTY_GOOGLE_CLIENT_ID', `  "${ENV_ID}"  `)
    vi.stubEnv('NETTY_GOOGLE_CLIENT_SECRET', ` '${SECRET}' `)

    setByoClientId(`  "${BYO_ID}"  `) // cleaning happens when saving too
    const mismatch = resolveOAuthConfig()
    expect(mismatch).toMatchObject({
      clientId: BYO_ID,
      source: 'byo',
      mismatch: true,
      byoMatchesEnv: false,
      clientIdTail: googleClientIdTail(BYO_ID),
      byoTail: googleClientIdTail(BYO_ID)
    })
    expect(mismatch?.clientSecret).toBeUndefined()

    let config = googleClientConfig()
    expect(config).toEqual({
      configured: true,
      clientId: BYO_ID,
      clientIdSource: 'byo',
      clientSecretConfigured: true,
      clientIdTail: googleClientIdTail(BYO_ID),
      hasEnvClientId: true,
      byoMatchesEnv: false,
      hasClientSecret: true,
      clientSecretLength: SECRET.length,
      clientSecretPrefixOk: true
    })

    // Reset to env Client ID (clear override) → the env pair is used for authorize AND /token.
    setByoClientId(null)
    const resolved = resolveOAuthConfig()
    expect(resolved).toMatchObject({
      clientId: ENV_ID,
      clientSecret: SECRET,
      source: 'env',
      mismatch: false,
      byoMatchesEnv: null,
      clientIdTail: googleClientIdTail(ENV_ID)
    })
    config = googleClientConfig()
    expect(config).toMatchObject({
      configured: true,
      clientId: ENV_ID,
      clientIdSource: 'env',
      clientIdTail: googleClientIdTail(ENV_ID),
      hasEnvClientId: true,
      byoMatchesEnv: null,
      hasClientSecret: true,
      clientSecretLength: SECRET.length,
      clientSecretPrefixOk: true
    })

    // Saving a BYO Client ID identical to the env Client ID is no mismatch and keeps the env secret.
    setByoClientId(ENV_ID)
    expect(resolveOAuthConfig()).toMatchObject({ clientId: ENV_ID, clientSecret: SECRET, mismatch: false, byoMatchesEnv: true })
    expect(googleClientConfig().byoMatchesEnv).toBe(true)

    // Saving a quoted value via IPC/UI stores the cleaned value.
    setByoClientId(`  "${BYO_ID}"  `)
    expect(resolveOAuthConfig()?.clientId).toBe(BYO_ID)
  })

  it('projects only safe non-secret diagnostics on auth:status and never leaks raw secret values', () => {
    const diag = buildGoogleClientDiagnostics({
      byoClientId: BYO_ID,
      envClientId: ` "${ENV_ID}" `,
      envClientSecret: ` "${SECRET}" `
    })
    expect(diag).toEqual({
      configured: true,
      clientId: BYO_ID,
      clientIdSource: 'byo',
      clientSecretConfigured: true,
      clientIdTail: googleClientIdTail(BYO_ID),
      hasEnvClientId: true,
      byoMatchesEnv: false,
      hasClientSecret: true,
      clientSecretLength: SECRET.length,
      clientSecretPrefixOk: true
    })

    // Defensive: raw secret fields mistakenly attached to the status input must never be projected.
    const polluted = { ...diag, clientSecret: SECRET, client_secret: SECRET } as never
    const status = composeAuthStatus({
      activeAccountId: 'local-default',
      active: { id: 'local-default', kind: 'local', name: 'Guest', addedAt: '2026-01-01T00:00:00.000Z' },
      accounts: [],
      guest: { id: 'local-default', kind: 'local', name: 'Guest', addedAt: '2026-01-01T00:00:00.000Z' },
      google: polluted,
      restricted: false,
      onboardingSeen: false,
      pendingMigration: null,
      signingIn: false
    })
    const serialized = JSON.stringify(status)
    expect(serialized).not.toContain(SECRET)
    expect(serialized).not.toContain(`${SECRET_PREFIX}credential-cleaning-test`)
    expect(payloadContainsSecretKeys(status)).toBe(false)
    expect(status.google).toEqual({
      configured: true,
      clientId: BYO_ID,
      clientIdSource: 'byo',
      clientSecretConfigured: true,
      clientIdTail: googleClientIdTail(BYO_ID),
      hasEnvClientId: true,
      byoMatchesEnv: false,
      hasClientSecret: true,
      clientSecretLength: SECRET.length,
      clientSecretPrefixOk: true
    })
    expect(Object.keys(status.google).sort()).toEqual(
      [
        'byoMatchesEnv',
        'clientId',
        'clientIdSource',
        'clientIdTail',
        'clientSecretConfigured',
        'clientSecretLength',
        'clientSecretPrefixOk',
        'configured',
        'hasClientSecret',
        'hasEnvClientId'
      ].sort()
    )
    expect(publicGoogleConfig(polluted as never)).toEqual(status.google)

    // Missing env secret → zero length, prefix flag false.
    const missing = buildGoogleClientDiagnostics({ byoClientId: null, envClientId: ENV_ID, envClientSecret: null })
    expect(missing).toMatchObject({ hasClientSecret: false, clientSecretLength: 0, clientSecretPrefixOk: false, byoMatchesEnv: null })
  })
})

/* ------------------------------------------------------------------ */
/* Loopback holds the browser response until /token + id_token verify   */
/* ------------------------------------------------------------------ */

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

const sleepMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('Google OAuth loopback holds the browser response until /token + id_token verification', () => {
  const originalFetch = globalThis.fetch
  const CLIENT_ID = 'test-client-1234.apps.googleusercontent.com'
  const SECRET = `${'GO' + 'CSPX-'}flow-form-encoding-test-123456`
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = publicKey.export({ format: 'jwk' }) as { kty: string; n?: string; e?: string }
  const jwks = [{ ...jwk, kid: 'flow-key-1', alg: 'RS256', use: 'sig' }]

  function makeIdToken(aud: string): string {
    const nowSec = Math.floor(Date.now() / 1000)
    const head = base64Url(Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'flow-key-1' })))
    const body = base64Url(
      Buffer.from(
        JSON.stringify({
          iss: 'https://accounts.google.com',
          sub: 'sub-flow-1',
          aud,
          email: 'flow@example.com',
          email_verified: true,
          name: 'Flow Tester',
          exp: nowSec + 3600,
          iat: nowSec
        })
      )
    )
    const signature = sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey)
    return `${head}.${body}.${base64Url(signature)}`
  }

  function driveLoopbackFromOpen(url: string): Promise<{ status: number; text: string }> {
    const authUrl = new URL(url)
    const redirectUri = authUrl.searchParams.get('redirect_uri') as string
    const state = authUrl.searchParams.get('state') as string
    // Use the real fetch so the mocked token/userinfo/JWKS fetch never intercepts the loopback callback.
    return originalFetch(`${redirectUri}/?code=test-auth-code&state=${encodeURIComponent(state)}`).then(async (response) => ({
      status: response.status,
      text: await response.text()
    }))
  }

  beforeEach(() => {
    electronMock.userData = mkdtempSync(join(tmpdir(), 'netty-oauth-flow-'))
    mkdirSync(join(electronMock.userData, 'accounts'), { recursive: true })
    electronMock.openedUrls = []
    electronMock.onOpenExternal = null
    reloadAccountsRegistry()
    clearMemoryTokens()
    cancelActiveGoogleLogin()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.unstubAllEnvs()
    electronMock.onOpenExternal = null
    clearMemoryTokens()
    cancelActiveGoogleLogin()
    try {
      rmSync(electronMock.userData, { recursive: true, force: true })
    } catch {
      // Windows may briefly hold handles; temp folders are disposable.
    }
  })

  it('serves "Signed in" ONLY after the /token exchange and id_token verification succeed, and posts a clean URLSearchParams form body', async () => {
    // Env values deliberately padded with whitespace + surrounding quotes (copy/paste, setx style).
    vi.stubEnv('NETTY_GOOGLE_CLIENT_ID', `  "${CLIENT_ID}"  `)
    vi.stubEnv('NETTY_GOOGLE_CLIENT_SECRET', ` '${SECRET}' `)
    setByoClientId(null)

    const tokenRequests: { url: string; init: RequestInit }[] = []
    let releaseToken!: () => void
    const tokenGate = new Promise<void>((resolve) => {
      releaseToken = resolve
    })
    let userinfoCalls = 0
    let certCalls = 0

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url === GOOGLE_TOKEN_ENDPOINT) {
        tokenRequests.push({ url, init: init ?? {} })
        await tokenGate
        return jsonResponse({
          access_token: 'test-access-value',
          id_token: makeIdToken(CLIENT_ID),
          expires_in: 3600,
          token_type: 'Bearer',
          scope: 'openid email profile https://www.googleapis.com/auth/drive.appdata'
        })
      }
      if (url === GOOGLE_USERINFO_ENDPOINT) {
        userinfoCalls += 1
        return jsonResponse({ sub: 'sub-flow-1', email: 'flow@example.com', name: 'Flow Tester' })
      }
      if (url === GOOGLE_CERTS_URL) {
        certCalls += 1
        return jsonResponse({ keys: jwks })
      }
      throw new Error(`unexpected fetch ${url}`)
    }) as unknown as typeof fetch

    let browserPromise: Promise<{ status: number; text: string }> | null = null
    electronMock.onOpenExternal = (url) => {
      browserPromise = driveLoopbackFromOpen(url)
    }

    const flowPromise = runGoogleOAuthFlow({ timeoutMs: 30_000 })
    await waitFor(() => tokenRequests.length === 1 && browserPromise !== null)

    // /token is still in flight: the browser tab must NOT have been told "Signed in" yet.
    expect(userinfoCalls).toBe(0)
    expect(certCalls).toBe(0)
    const early = await Promise.race([
      browserPromise!.then(() => 'resolved' as const),
      sleepMs(75).then(() => 'held' as const)
    ])
    expect(early).toBe('held')

    // Let the token exchange finish → id_token verification (JWKS) → THEN the browser page.
    releaseToken()
    const browserResult = await browserPromise!
    expect(browserResult.status).toBe(200)
    expect(browserResult.text).toContain('Signed in to Netty Code — you can close this tab.')
    expect(browserResult.text).toContain('#D47454')
    expect(userinfoCalls).toBe(1)
    expect(certCalls).toBe(1)

    const outcome = await flowPromise
    expect(outcome.sub).toBe('sub-flow-1')
    expect(outcome.email).toBe('flow@example.com')
    expect(outcome.tokens.accessToken).toBe('test-access-value')

    // Authorize URL and /token request use the exact same cleaned client_id.
    expect(electronMock.openedUrls).toHaveLength(1)
    const authUrl = new URL(electronMock.openedUrls[0])
    expect(authUrl.searchParams.get('client_id')).toBe(CLIENT_ID)
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256')
    const redirectUri = authUrl.searchParams.get('redirect_uri') as string
    expect(redirectUri.startsWith('http://127.0.0.1:')).toBe(true)
    expect(redirectUri).not.toContain('localhost')

    // Exact POST form body via URLSearchParams, cleaned credentials, no Authorization/Basic header.
    const tokenInit = tokenRequests[0].init
    expect(tokenInit.body).toBeInstanceOf(URLSearchParams)
    const rawBody = (tokenInit.body as URLSearchParams).toString()
    const form = new URLSearchParams(rawBody)
    expect(form.get('grant_type')).toBe('authorization_code')
    expect(form.get('code')).toBe('test-auth-code')
    expect(form.get('client_id')).toBe(CLIENT_ID)
    expect(form.get('client_secret')).toBe(SECRET)
    expect(form.get('redirect_uri')).toBe(redirectUri)
    expect(isValidPkceVerifier(form.get('code_verifier') as string)).toBe(true)
    expect(rawBody).toContain(`client_id=${CLIENT_ID}`)
    expect(rawBody).toContain(`client_secret=${SECRET}`)
    // No stray quotes/newlines and no double-encoding of the client id.
    expect(rawBody).not.toContain('%22')
    expect(rawBody).not.toContain('%27')
    expect(rawBody).not.toContain('%25')
    expect(rawBody).not.toContain('+')
    expect([...form.keys()].sort()).toEqual(
      ['client_id', 'client_secret', 'code', 'code_verifier', 'grant_type', 'redirect_uri'].sort()
    )
    const headers = tokenInit.headers as Record<string, string>
    const headerNames = Object.keys(headers).map((name) => name.toLowerCase())
    expect(headerNames).toContain('content-type')
    expect(headers['content-type']).toBe('application/x-www-form-urlencoded')
    expect(headerNames).not.toContain('authorization')
    expect(JSON.stringify(headers)).not.toMatch(/basic/i)
  })

  it('serves the warm-charcoal failure page (never "Signed in") when /token returns invalid_client', async () => {
    vi.stubEnv('NETTY_GOOGLE_CLIENT_ID', CLIENT_ID)
    vi.stubEnv('NETTY_GOOGLE_CLIENT_SECRET', SECRET)
    setByoClientId(null)

    let tokenCalls = 0
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input)
      if (url === GOOGLE_TOKEN_ENDPOINT) {
        tokenCalls += 1
        return jsonResponse({ error: 'invalid_client', error_description: 'The provided client secret is invalid.' }, 401)
      }
      throw new Error(`unexpected fetch ${url}`)
    }) as unknown as typeof fetch

    let browserPromise: Promise<{ status: number; text: string }> | null = null
    electronMock.onOpenExternal = (url) => {
      browserPromise = driveLoopbackFromOpen(url)
    }

    const flowOutcome = runGoogleOAuthFlow({ timeoutMs: 30_000 }).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error })
    )
    await waitFor(() => browserPromise !== null)
    const browserResult = await browserPromise!
    expect(browserResult.status).toBe(400)
    expect(browserResult.text).toContain("Sign-in didn&#39;t finish — return to Netty Code for details.")
    expect(browserResult.text).not.toContain('Signed in to Netty Code')
    expect(browserResult.text).toContain('#181817')
    expect(browserResult.text).toContain('#1F1F1D')
    expect(browserResult.text).toContain('#D47454')

    const outcome = await flowOutcome
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect(outcome.error).toBeInstanceOf(Error)
      expect((outcome.error as Error).message).toBe('Google rejected the sign-in code: The provided client secret is invalid.')
      expect((outcome.error as { code?: string }).code).toBe('token_exchange_failed')
    }
    expect(tokenCalls).toBe(1)
  })

  it('refuses to run when a saved BYO Client ID differs from NETTY_GOOGLE_CLIENT_ID (never opens the browser or mixes the env secret)', async () => {
    vi.stubEnv('NETTY_GOOGLE_CLIENT_ID', CLIENT_ID)
    vi.stubEnv('NETTY_GOOGLE_CLIENT_SECRET', SECRET)
    setByoClientId('other-saved-client-9876.apps.googleusercontent.com')
    const fetchSpy = vi.fn()
    globalThis.fetch = fetchSpy as unknown as typeof fetch

    const outcome = await runGoogleOAuthFlow().then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error })
    )
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) {
      expect((outcome.error as { code?: string }).code).toBe('client_id_mismatch')
      expect((outcome.error as Error).message).toContain('differs from NETTY_GOOGLE_CLIENT_ID')
      expect((outcome.error as Error).message).toContain('Reset to env Client ID')
      // Only the safe 12-char tail appears — never the full saved Client ID or the secret.
      expect((outcome.error as Error).message).not.toContain('other-saved-client-9876.apps.googleusercontent.com')
      expect((outcome.error as Error).message).not.toContain(SECRET)
    }
    expect(electronMock.openedUrls).toEqual([])
    expect(fetchSpy).not.toHaveBeenCalled()

    // After the override is cleared, resolution returns the env pair again.
    setByoClientId(null)
    expect(resolveOAuthConfig()).toMatchObject({ clientId: CLIENT_ID, clientSecret: SECRET, source: 'env', mismatch: false })
  })
})
