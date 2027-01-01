import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoogleSignInOutcome } from '../../src/main/auth/googleAuth'

const electronState = vi.hoisted(() => ({ userData: '' }))
const flowState = vi.hoisted(() => ({
  outcome: null as GoogleSignInOutcome | null,
  error: null as Error | null,
  calls: 0
}))

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? electronState.userData : tmpdir())
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (buffer: Buffer) => buffer.toString('utf8')
  },
  shell: {
    openExternal: async () => true
  }
}))

// Keep the real token persistence / account registry / diagnostics, and stub only the
// browser OAuth exchange so each post-/token stage can be exercised deterministically.
vi.mock('../../src/main/auth/googleAuth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/main/auth/googleAuth')>()
  return {
    ...actual,
    runGoogleOAuthFlow: vi.fn(async () => {
      flowState.calls += 1
      if (flowState.error) throw flowState.error
      if (!flowState.outcome) throw new Error('flowState.outcome not configured')
      return flowState.outcome
    })
  }
})

import {
  activateGoogleAccountAndMarkOnboarding,
  activeAccountId,
  initializeAccounts,
  onboardingSeen,
  registerGoogleAccount,
  reloadAccountsRegistry
} from '../../src/main/auth/accounts'
import { googleAccountId } from '../../src/main/auth/accountPaths'
import { authStatus, resolveMigration, signInWithGoogleAccount } from '../../src/main/auth/authService'
import { AVATAR_FETCH_TIMEOUT_MS, fetchAvatarDataUrl } from '../../src/main/auth/googleAuth'
import { GoogleAuthError } from '../../src/main/auth/googleOAuthCore'
import { payloadContainsSecretKeys } from '../../src/main/auth/authStatus'

const originalFetch = globalThis.fetch
const NOW = '2026-03-01T12:00:00.000Z'
const ACCESS_TOKEN = 'ya29.unit-test-access-token-value-1234567890'
const REFRESH_TOKEN = '1//unit-test-refresh-token-value-1234567890'
const GOOGLE_SECRET_MARKER = `${'GO' + 'CSPX-'}not-a-real-secret-marker-000000`

function makeOutcome(overrides: Partial<GoogleSignInOutcome> = {}): GoogleSignInOutcome {
  return {
    sub: 'sub-signin-1',
    email: 'flow@example.com',
    name: 'Flow Tester',
    tokens: {
      accessToken: ACCESS_TOKEN,
      refreshToken: REFRESH_TOKEN,
      expiresAt: Date.now() + 3_600_000,
      tokenType: 'Bearer',
      scope: 'openid email profile https://www.googleapis.com/auth/drive.appdata'
    },
    ...overrides
  }
}

function registryPath(): string {
  return join(electronState.userData, 'accounts', 'registry.json')
}

// The diagnostic logger is an app-wide singleton bound to one userData dir, so keep a
// single temp userData for this file and wipe its contents between tests.
let sharedDir = ''

function wipeUserData(): void {
  rmSync(join(sharedDir, 'accounts'), { recursive: true, force: true })
  rmSync(join(sharedDir, 'logs'), { recursive: true, force: true })
  rmSync(join(sharedDir, 'google-auth.json'), { force: true })
}

beforeAll(() => {
  sharedDir = mkdtempSync(join(tmpdir(), 'netty-signin-'))
  electronState.userData = sharedDir
})

afterAll(() => {
  try {
    rmSync(sharedDir, { recursive: true, force: true })
  } catch {
    // temp folder is disposable
  }
})

beforeEach(() => {
  wipeUserData()
  flowState.outcome = null
  flowState.error = null
  flowState.calls = 0
  reloadAccountsRegistry()
  initializeAccounts()
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('Google sign-in completion gate (onboarding + migration)', () => {
  it('marks onboarding seen and activates the Google account on a successful sign-in', async () => {
    flowState.outcome = makeOutcome()
    expect(onboardingSeen()).toBe(false)

    const result = await signInWithGoogleAccount()
    expect(result.ok).toBe(true)
    const accountId = googleAccountId('sub-signin-1')
    expect(result.status.activeAccountId).toBe(accountId)
    expect(result.status.active.kind).toBe('google')
    expect(result.status.onboardingSeen).toBe(true)
    expect(result.status.pendingMigration).toBeNull()
    expect(result.pendingMigration).toBeNull()
    expect(result.error).toBeUndefined()

    // Registry persisted the account AND the onboarding flag (field name is `onboardingSeen`).
    expect(activeAccountId()).toBe(accountId)
    expect(onboardingSeen()).toBe(true)
    const raw = JSON.parse(readFileSync(registryPath(), 'utf8')) as Record<string, unknown>
    expect(raw.onboardingSeen).toBe(true)
    expect('onboardingCompleted' in raw).toBe(false)
    expect(raw.activeAccountId).toBe(accountId)

    // The renderer-safe status never carries token material.
    expect(payloadContainsSecretKeys(result.status)).toBe(false)
    const serialized = JSON.stringify(result.status)
    expect(serialized).not.toContain(ACCESS_TOKEN)
    expect(serialized).not.toContain(REFRESH_TOKEN)
  })

  it('completes onboarding even when the Guest profile has local data pending migration, and keeps MigrationPrompt pending', async () => {
    // Guest has local settings → first Google sign-in creates a pending local-default migration.
    mkdirSync(join(electronState.userData, 'accounts', 'local-default'), { recursive: true })
    writeFileSync(join(electronState.userData, 'accounts', 'local-default', 'settings.json'), JSON.stringify({ theme: 'dark' }))

    flowState.outcome = makeOutcome({ sub: 'sub-signin-2', email: 'second@example.com', name: 'Second User' })
    const result = await signInWithGoogleAccount()
    const accountId = googleAccountId('sub-signin-2')
    expect(result.ok).toBe(true)
    expect(result.status.onboardingSeen).toBe(true)
    expect(result.status.active.kind).toBe('google')
    expect(result.status.pendingMigration).toEqual({
      accountId,
      from: 'local-default',
      sessions: 0,
      hasSettings: true,
      hasProviders: false
    })

    // The migration prompt is resolved independently; resolving it also marks onboarding seen.
    const resolved = await resolveMigration({ accountId, choice: 'fresh' })
    expect(resolved.pendingMigration).toBeNull()
    expect(resolved.onboardingSeen).toBe(true)
    expect(onboardingSeen()).toBe(true)
  })

  it('reproduces the stale live registry shape (active Google account, onboardingSeen false) and self-heals via migration', async () => {
    const accountId = googleAccountId('sub-stale-live')
    writeFileSync(
      registryPath(),
      JSON.stringify({
        version: 1,
        activeAccountId: accountId,
        onboardingSeen: false,
        accounts: [
          {
            id: accountId,
            kind: 'google',
            sub: 'sub-stale-live',
            email: 'stale@example.com',
            name: 'Stale User',
            addedAt: NOW
          }
        ],
        pendingMigration: {
          accountId,
          from: 'local-default',
          sessions: 2,
          hasSettings: true,
          hasProviders: false
        },
        byoClientId: null,
        guestAddedAt: NOW,
        updatedAt: NOW
      }),
      null,
      { mode: 0o600 }
    )
    reloadAccountsRegistry()
    initializeAccounts()

    const before = authStatus()
    expect(before.active.kind).toBe('google')
    expect(before.activeAccountId).toBe(accountId)
    expect(before.onboardingSeen).toBe(false)
    expect(before.pendingMigration?.accountId).toBe(accountId)

    // A re-sign-in of an existing account marks onboarding without creating a second profile.
    flowState.outcome = makeOutcome({ sub: 'sub-stale-live', email: 'stale@example.com', name: 'Stale User' })
    const result = await signInWithGoogleAccount()
    expect(result.ok).toBe(true)
    expect(result.status.onboardingSeen).toBe(true)
    expect(result.status.accounts).toHaveLength(1)
    expect(result.status.activeAccountId).toBe(accountId)

    // Simulate stale flag again + resolve migration → also self-heals onboarding.
    const raw = JSON.parse(readFileSync(registryPath(), 'utf8')) as Record<string, unknown>
    raw.onboardingSeen = false
    writeFileSync(registryPath(), JSON.stringify(raw), { mode: 0o600 })
    reloadAccountsRegistry()
    const resolved = await resolveMigration({ accountId, choice: 'fresh' })
    expect(resolved.onboardingSeen).toBe(true)
    expect(onboardingSeen()).toBe(true)
  })

  it('registers an account and activation atomically via activateGoogleAccountAndMarkOnboarding', async () => {
    const accountId = googleAccountId('sub-atomic')
    registerGoogleAccount({ id: accountId, kind: 'google', sub: 'sub-atomic', name: 'Atomic', addedAt: NOW })
    expect(activeAccountId()).toBe('local-default')
    await activateGoogleAccountAndMarkOnboarding(accountId)
    expect(activeAccountId()).toBe(accountId)
    expect(onboardingSeen()).toBe(true)
    await expect(activateGoogleAccountAndMarkOnboarding('local-default')).rejects.toThrow('Unknown account.')
  })
})

describe('post-/token failures are logged (redacted) and returned as inline errors', () => {
  it('writes a redacted diagnostic entry and returns a clear error when a post-token step fails', async () => {
    // Invalid subject passes the OAuth flow but fails token persistence after /token succeeded.
    flowState.outcome = makeOutcome({
      sub: 'bad sub/with/slash',
      email: 'private@example.com',
      name: 'Private Person'
    })
    const result = await signInWithGoogleAccount()
    expect(result.ok).toBe(false)
    expect(result.error).toBe('Invalid Google account identifier.')
    expect(flowState.calls).toBe(1)

    // Nothing was activated and onboarding is still pending for the inline error screen.
    expect(result.status.active.kind).toBe('local')
    expect(result.status.activeAccountId).toBe('local-default')
    expect(result.status.onboardingSeen).toBe(false)
    expect(onboardingSeen()).toBe(false)

    const logPath = join(electronState.userData, 'logs', 'diagnostic.log')
    expect(existsSync(logPath)).toBe(true)
    const log = readFileSync(logPath, 'utf8')
    expect(log).toContain('Google sign-in failed')
    expect(log).toContain('"stage":"persist_tokens"')
    expect(log).toContain('"code":"invalid_sub"')
    expect(log).toContain('Invalid Google account identifier.')
    // Never raw tokens, e-mails or full client credentials.
    expect(log).not.toContain(ACCESS_TOKEN)
    expect(log).not.toContain(REFRESH_TOKEN)
    expect(log).not.toContain('private@example.com')
    expect(log).not.toContain('ya29.')
    expect(log).not.toContain(GOOGLE_SECRET_MARKER)
  })

  it('logs an OAuth-flow failure (e.g. token/id_token stage) and surfaces its message', async () => {
    flowState.error = new GoogleAuthError('token_exchange_failed', 'Google rejected the sign-in code: The provided client secret is invalid.')
    const result = await signInWithGoogleAccount()
    expect(result.ok).toBe(false)
    expect(result.error).toBe('Google rejected the sign-in code: The provided client secret is invalid.')
    expect(result.status.onboardingSeen).toBe(false)

    const log = readFileSync(join(electronState.userData, 'logs', 'diagnostic.log'), 'utf8')
    expect(log).toContain('Google sign-in failed')
    expect(log).toContain('"stage":"oauth"')
    expect(log).toContain('"code":"token_exchange_failed"')
  })
})

describe('avatar download is strictly non-blocking (short timeout, fail soft to initials)', () => {
  it('uses a short timeout constant and resolves undefined when the request hangs', async () => {
    expect(AVATAR_FETCH_TIMEOUT_MS).toBeLessThanOrEqual(3000)
    globalThis.fetch = (() => new Promise<Response>(() => undefined)) as typeof fetch
    const started = Date.now()
    const avatar = await fetchAvatarDataUrl('https://lh3.googleusercontent.com/avatar.png', { timeoutMs: 30 })
    const elapsed = Date.now() - started
    expect(avatar).toBeUndefined()
    expect(elapsed).toBeGreaterThanOrEqual(15)
    expect(elapsed).toBeLessThan(1500)
  })

  it('falls back to undefined on HTTP errors, bad content types, oversized payloads and non-https URLs', async () => {
    globalThis.fetch = (async () => new Response('nope', { status: 500 })) as unknown as typeof fetch
    expect(await fetchAvatarDataUrl('https://cdn.example.com/a.png', { timeoutMs: 100 })).toBeUndefined()

    globalThis.fetch = (async () =>
      new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch
    expect(await fetchAvatarDataUrl('https://cdn.example.com/a.png', { timeoutMs: 100 })).toBeUndefined()

    const big = new Uint8Array(300_001)
    globalThis.fetch = (async () =>
      new Response(big, { status: 200, headers: { 'content-type': 'image/png' } })) as unknown as typeof fetch
    expect(await fetchAvatarDataUrl('https://cdn.example.com/big.png', { timeoutMs: 100 })).toBeUndefined()

    const fetchSpy = vi.fn()
    globalThis.fetch = fetchSpy as unknown as typeof fetch
    expect(await fetchAvatarDataUrl('http://insecure.example.com/a.png')).toBeUndefined()
    expect(await fetchAvatarDataUrl(undefined)).toBeUndefined()
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('inlines a small valid image as a CSP-safe data: URL', async () => {
    globalThis.fetch = (async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png; charset=binary' }
      })) as unknown as typeof fetch
    expect(await fetchAvatarDataUrl('https://cdn.example.com/ok.png', { timeoutMs: 200 })).toBe(
      'data:image/png;base64,AQID'
    )
  })
})
