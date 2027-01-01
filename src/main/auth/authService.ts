import { existsSync, rmSync } from 'node:fs'
import type {
  AccountEvent,
  AccountProfile,
  AuthActionResult,
  AuthMigrationInput,
  AuthSignOutInput,
  AuthStatus,
  PendingMigration
} from '@shared/types'
import { accountDir, accountFile, googleAccountId, GUEST_ACCOUNT_ID } from './accountPaths'
import * as accounts from './accounts'
import { composeAuthStatus } from './authStatus'
import {
  cancelActiveGoogleLogin,
  clearMemoryTokens,
  clearTokenSet,
  googleClientConfig,
  isGoogleLoginActive,
  loadTokenSet,
  persistTokenSet,
  revokeGoogleToken,
  runGoogleOAuthFlow
} from './googleAuth'
import { guestDataSummary, mergeGuestIntoAccount } from './migration'
import { countSessionsInDbFile } from '../sessions/store'
import { isRestricted } from '../security/restricted'
import { appDiagnosticLog } from '../diagnostics/appDiagnostics'

type EventSink = (event: AccountEvent) => void

let sink: EventSink | null = null
let signingIn = false
const changeListeners: Array<(status: AuthStatus) => void | Promise<void>> = []

/** ipc.ts registers the window-bound sink that forwards events over `netty:event`. */
export function setAccountEventSink(fn: EventSink | null): void {
  sink = fn
}

/** Sync engine subscribes so it can reconcile / debounce when the active account changes. */
export function onAuthChanged(listener: (status: AuthStatus) => void | Promise<void>): void {
  changeListeners.push(listener)
}

/** Renderer-safe auth status (no tokens, no secrets — allowlisted by composeAuthStatus). */
export function authStatus(): AuthStatus {
  return composeAuthStatus({
    activeAccountId: accounts.activeAccountId(),
    active: accounts.activeProfile(),
    accounts: accounts.accountProfiles(),
    guest: accounts.guestProfile(),
    google: googleClientConfig(),
    restricted: isRestricted(),
    onboardingSeen: accounts.onboardingSeen(),
    pendingMigration: accounts.pendingMigration(),
    signingIn
  })
}

export function notifyAuthChanged(): AuthStatus {
  const status = authStatus()
  try {
    sink?.({ type: 'auth:changed', status })
  } catch {
    // renderer may be gone
  }
  for (const listener of changeListeners) {
    try {
      void listener(status)
    } catch {
      // listener errors must not break auth
    }
  }
  return status
}

/** Redacted diagnostic entry for a failed sign-in stage (never raw tokens/secrets/e-mails). */
function logSignInFailure(stage: string, error: unknown): void {
  try {
    const code =
      error && typeof error === 'object' && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : 'unknown'
    const message = error instanceof Error ? error.message : String(error ?? 'Unknown error')
    appDiagnosticLog().error('Google sign-in failed', { stage, code, message })
  } catch {
    // Diagnostics must never break sign-in.
  }
}

/** Google handles both sign-in and account creation (Sign-Up) on this one flow. */
export async function signInWithGoogleAccount(): Promise<AuthActionResult> {
  if (isRestricted()) {
    return { ok: false, status: authStatus(), error: 'Google sign-in is disabled in --restricted mode.' }
  }
  if (signingIn) {
    return { ok: false, status: authStatus(), error: 'A Google sign-in is already in progress.' }
  }
  signingIn = true
  notifyAuthChanged()
  let stage = 'oauth'
  try {
    const outcome = await runGoogleOAuthFlow()
    stage = 'persist_tokens'
    persistTokenSet(outcome.sub, outcome.tokens)
    stage = 'register_account'
    const accountId = googleAccountId(outcome.sub)
    const existed = accounts.profileForAccount(accountId) !== null
    const now = new Date().toISOString()
    accounts.registerGoogleAccount({
      id: accountId,
      kind: 'google',
      sub: outcome.sub,
      ...(outcome.email ? { email: outcome.email } : {}),
      ...(outcome.name ? { name: outcome.name } : {}),
      ...(outcome.avatarDataUrl ? { avatarDataUrl: outcome.avatarDataUrl } : {}),
      addedAt: now
    })
    accounts.updateAccountProfile(accountId, { needsReconnect: false, lastUsedAt: now })

    // First-sign-in migration: only when this Google account has no local data yet
    // and the guest profile has something worth migrating.
    stage = 'migration_check'
    const userData = accounts.activeUserData()
    let pending: PendingMigration | null = accounts.pendingMigration()
    if (!existed && !pending) {
      const targetHasData =
        countSessionsInDbFile(accountFile(userData, accountId, 'sessions.sqlite')) > 0 ||
        existsSync(accountFile(userData, accountId, 'settings.json')) ||
        existsSync(accountFile(userData, accountId, 'providers.json'))
      if (!targetHasData) {
        const summary = guestDataSummary(userData)
        if (summary.sessions > 0 || summary.hasSettings || summary.hasProviders) {
          pending = {
            accountId,
            from: GUEST_ACCOUNT_ID,
            sessions: summary.sessions,
            hasSettings: summary.hasSettings,
            hasProviders: summary.hasProviders
          }
          accounts.setPendingMigration(pending)
        }
      }
    }

    // Activate the account AND mark onboarding complete in one registry write so a
    // successful sign-in can never leave the UI trapped on the Welcome screen.
    stage = 'activate_account'
    await accounts.activateGoogleAccountAndMarkOnboarding(accountId)
    signingIn = false
    const status = notifyAuthChanged()
    return { ok: true, status, pendingMigration: accounts.pendingMigration() }
  } catch (error) {
    signingIn = false
    logSignInFailure(stage, error)
    const message =
      error instanceof Error && error.message.trim()
        ? error.message
        : 'Google sign-in could not be completed. Check the diagnostic log for details.'
    return { ok: false, status: notifyAuthChanged(), error: message }
  }
}

export function cancelGoogleSignIn(): void {
  cancelActiveGoogleLogin()
}

export function googleSignInActive(): boolean {
  return isGoogleLoginActive()
}

export async function switchAccount(accountId: string): Promise<AuthStatus> {
  await accounts.switchActiveAccount(accountId)
  return notifyAuthChanged()
}

/**
 * Sign out of the active Google account: clears in-memory tokens, flushes via
 * the switch hooks and returns to the Guest profile. `forgetDevice` also
 * deletes the local refresh token from safeStorage; `deleteLocalData` removes
 * the account's local cache folder.
 */
export async function signOutGoogle(input: AuthSignOutInput): Promise<AuthStatus> {
  const active = accounts.activeProfile()
  if (active.kind === 'google' && active.sub) {
    if (input.forgetDevice || input.deleteLocalData) {
      // Stop in-flight sync + close SQLite handles before removing local files or tokens.
      await accounts.flushSwitchHooks()
    }
    const tokens = loadTokenSet(active.sub)
    // Best-effort revocation with Google BEFORE deleting the local safeStorage token entry.
    await revokeGoogleToken(tokens?.refreshToken ?? tokens?.accessToken)
    clearMemoryTokens()
    if (input.forgetDevice) {
      clearTokenSet(active.sub)
    }
    if (input.deleteLocalData) {
      try {
        rmSync(accountDir(accounts.activeUserData(), active.id), { recursive: true, force: true })
      } catch {
        // best-effort cache removal
      }
    }
    if (input.forgetDevice || input.deleteLocalData) {
      accounts.removeAccountProfile(active.id)
    } else if (accounts.activeAccountId() !== GUEST_ACCOUNT_ID) {
      await accounts.switchActiveAccount(GUEST_ACCOUNT_ID)
    }
    return notifyAuthChanged()
  }
  if (accounts.activeAccountId() !== GUEST_ACCOUNT_ID) await accounts.switchActiveAccount(GUEST_ACCOUNT_ID)
  return notifyAuthChanged()
}

export async function resolveMigration(input: AuthMigrationInput): Promise<AuthStatus> {
  const profile = accounts.profileForAccount(input.accountId)
  if (!profile || profile.kind !== 'google') throw new Error('Unknown Google account.')
  const pending = accounts.pendingMigration()
  if (input.choice === 'merge' && pending && pending.accountId === input.accountId) {
    // Backs up local-default first, then merges newer sessions/settings/providers.
    mergeGuestIntoAccount(accounts.activeUserData(), input.accountId)
  }
  accounts.setPendingMigration(null)
  if (accounts.activeAccountId() !== input.accountId) await accounts.switchActiveAccount(input.accountId)
  // Resolving the first-sign-in migration also completes onboarding (self-heals stale registries).
  accounts.markOnboardingSeen()
  return notifyAuthChanged()
}

export function completeOnboarding(): AuthStatus {
  accounts.markOnboardingSeen()
  return notifyAuthChanged()
}

export function setGoogleClientId(clientId: string | null): AuthStatus {
  accounts.setByoClientId(clientId)
  return notifyAuthChanged()
}

/** Convenience for main-side callers that need the active Google subject id. */
export function activeGoogleSub(): string | null {
  const profile = accounts.activeProfile()
  return profile.kind === 'google' && profile.sub ? profile.sub : null
}

export function activeGoogleProfile(): AccountProfile | null {
  const profile = accounts.activeProfile()
  return profile.kind === 'google' ? profile : null
}