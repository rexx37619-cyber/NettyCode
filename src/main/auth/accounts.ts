import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AccountProfile, PendingMigration } from '@shared/types'
import {
  accountDir,
  googleAccountId,
  isLegacyGoogleAccountId,
  isSafeAccountId,
  isValidGoogleSub,
  migrateLegacyAccountDirs,
  sanitizeAccountId,
  GUEST_ACCOUNT_ID
} from './accountPaths'
import { writeJsonAtomicSync } from '../storage/atomicJson'
import { cleanGoogleClientId } from './googleOAuthCore'

interface RegistryFile {
  version: 1
  activeAccountId: string
  onboardingSeen: boolean
  accounts: AccountProfile[]
  pendingMigration: PendingMigration | null
  byoClientId: string | null
  guestAddedAt: string
  updatedAt: string
}

let registry: RegistryFile | null = null
const switchHooks: Array<() => void | Promise<void>> = []

function userData(): string {
  return app.getPath('userData')
}

function registryPath(): string {
  return join(userData(), 'accounts', 'registry.json')
}

function freshRegistry(): RegistryFile {
  const now = new Date().toISOString()
  return {
    version: 1,
    activeAccountId: GUEST_ACCOUNT_ID,
    onboardingSeen: false,
    accounts: [],
    pendingMigration: null,
    byoClientId: null,
    guestAddedAt: now,
    updatedAt: now
  }
}

function normalizeRegistry(raw: unknown): RegistryFile {
  const base = freshRegistry()
  if (!raw || typeof raw !== 'object') return base
  const input = raw as Partial<RegistryFile>
  const accounts: AccountProfile[] = []
  if (Array.isArray(input.accounts)) {
    for (const entry of input.accounts) {
      if (!entry || typeof entry !== 'object') continue
      const profile = entry as Partial<AccountProfile>
      if (typeof profile.id !== 'string' || profile.id === GUEST_ACCOUNT_ID) continue
      // Pre-hardening registries stored raw `google-<sub>` ids: remap to the hashed id.
      const rawId: unknown = profile.id
      let id: string | null = null
      if (isSafeAccountId(rawId)) id = rawId
      else if (isLegacyGoogleAccountId(rawId)) {
        const rawSub = typeof profile.sub === 'string' && isValidGoogleSub(profile.sub) ? profile.sub : rawId.slice('google-'.length)
        if (isValidGoogleSub(rawSub)) id = googleAccountId(rawSub)
      }
      if (!id || id === GUEST_ACCOUNT_ID) continue
      if (accounts.some((existing) => existing.id === id)) continue
      accounts.push({
        id,
        kind: 'google',
        ...(typeof profile.sub === 'string' ? { sub: profile.sub } : {}),
        ...(typeof profile.email === 'string' ? { email: profile.email } : {}),
        ...(typeof profile.name === 'string' ? { name: profile.name } : {}),
        ...(typeof profile.avatarDataUrl === 'string' && profile.avatarDataUrl.startsWith('data:image/')
          ? { avatarDataUrl: profile.avatarDataUrl }
          : {}),
        addedAt: typeof profile.addedAt === 'string' ? profile.addedAt : base.guestAddedAt,
        ...(typeof profile.lastUsedAt === 'string' ? { lastUsedAt: profile.lastUsedAt } : {}),
        ...(profile.needsReconnect ? { needsReconnect: true } : {})
      })
    }
  }
  let activeCandidate = typeof input.activeAccountId === 'string' ? input.activeAccountId : GUEST_ACCOUNT_ID
  if (isLegacyGoogleAccountId(activeCandidate)) {
    const rawSub = activeCandidate.slice('google-'.length)
    if (isValidGoogleSub(rawSub)) {
      const hashed = googleAccountId(rawSub)
      if (accounts.some((account) => account.id === hashed)) activeCandidate = hashed
    }
  }
  const activeAccountId =
    activeCandidate === GUEST_ACCOUNT_ID || accounts.some((account) => account.id === activeCandidate)
      ? activeCandidate
      : GUEST_ACCOUNT_ID
  return {
    version: 1,
    activeAccountId,
    onboardingSeen: Boolean(input.onboardingSeen),
    accounts,
    pendingMigration:
      input.pendingMigration && typeof input.pendingMigration === 'object' && typeof input.pendingMigration.accountId === 'string'
        ? input.pendingMigration
        : null,
    byoClientId: typeof input.byoClientId === 'string' ? cleanGoogleClientId(input.byoClientId) : null,
    guestAddedAt: typeof input.guestAddedAt === 'string' ? input.guestAddedAt : base.guestAddedAt,
    updatedAt: typeof input.updatedAt === 'string' ? input.updatedAt : base.guestAddedAt
  }
}

function load(): RegistryFile {
  if (registry) return registry
  try {
    if (existsSync(registryPath())) {
      registry = normalizeRegistry(JSON.parse(readFileSync(registryPath(), 'utf8')))
    } else {
      registry = freshRegistry()
    }
  } catch {
    registry = freshRegistry()
  }
  return registry
}

function save(): void {
  const current = load()
  current.updatedAt = new Date().toISOString()
  writeJsonAtomicSync(registryPath(), current, { mode: 0o600, pretty: true })
}

function ensureAccountDir(accountId: string): void {
  try {
    mkdirSync(accountDir(userData(), accountId), { recursive: true })
  } catch {
    // Directory creation is retried lazily by the stores that need it.
  }
}

export function initializeAccounts(): void {
  // Move any pre-hardening `accounts/google-<raw sub>/` folders onto the hashed
  // `accounts/google-<sha256(sub).slice(0,24)>/` layout before creating dirs.
  try {
    migrateLegacyAccountDirs(userData())
  } catch {
    // Migration is lossless best-effort; an unreachable legacy folder never blocks startup.
  }
  const current = load()
  ensureAccountDir(GUEST_ACCOUNT_ID)
  for (const account of current.accounts) ensureAccountDir(account.id)
}

/** Re-read the registry from disk (used by tests/debug tools). */
export function reloadAccountsRegistry(): void {
  registry = null
  load()
}

export function guestProfile(): AccountProfile {
  const current = load()
  return {
    id: GUEST_ACCOUNT_ID,
    kind: 'local',
    name: 'Guest',
    addedAt: current.guestAddedAt
  }
}

export function accountProfiles(): AccountProfile[] {
  return load().accounts.map((account) => ({ ...account }))
}

export function profileForAccount(accountId: string): AccountProfile | null {
  const current = load()
  if (accountId === GUEST_ACCOUNT_ID) return guestProfile()
  const found = current.accounts.find((account) => account.id === accountId)
  return found ? { ...found } : null
}

export function activeAccountId(): string {
  return load().activeAccountId
}

export function activeProfile(): AccountProfile {
  return profileForAccount(activeAccountId()) ?? guestProfile()
}

export function activeUserData(): string {
  return userData()
}

/** Register a hook that flushes/clears module caches whenever the active account changes. */
export function registerAccountSwitchHook(hook: () => void | Promise<void>): void {
  if (!switchHooks.includes(hook)) switchHooks.push(hook)
}

async function runSwitchHooks(): Promise<void> {
  for (const hook of switchHooks) {
    try {
      await hook()
    } catch {
      // A failing reset hook must never block switching accounts.
    }
  }
}

/** Wait for every switch hook (cache resets + bounded sync flush). Call before removing account files. */
export async function flushSwitchHooks(): Promise<void> {
  await runSwitchHooks()
}

/** Low-level switch used after the caller has already flushed pending writes. */
export function applyActiveAccount(accountId: string): void {
  const current = load()
  const id = sanitizeAccountId(accountId)
  if (id !== GUEST_ACCOUNT_ID && !current.accounts.some((account) => account.id === id)) {
    throw new Error('Unknown account.')
  }
  if (current.activeAccountId === id) return
  current.activeAccountId = id
  const account = current.accounts.find((entry) => entry.id === id)
  if (account) account.lastUsedAt = new Date().toISOString()
  save()
  ensureAccountDir(id)
  void runSwitchHooks()
}

/** Switch the active account and wait for every reset/flush hook to finish. */
export async function switchActiveAccount(accountId: string): Promise<void> {
  const id = sanitizeAccountId(accountId)
  const current = load()
  if (id !== GUEST_ACCOUNT_ID && !current.accounts.some((account) => account.id === id)) {
    throw new Error('Unknown account.')
  }
  if (current.activeAccountId !== id) {
    // Flush under the previous account before changing the active id.
    await runSwitchHooks()
    current.activeAccountId = id
    const account = current.accounts.find((entry) => entry.id === id)
    if (account) account.lastUsedAt = new Date().toISOString()
    save()
    ensureAccountDir(id)
  }
  await runSwitchHooks()
}

/** Register a Google account keyed strictly by its immutable `sub` (id = google-<sha256(sub).slice(0,24)>). */
export function registerGoogleAccount(profile: AccountProfile): AccountProfile {
  const current = load()
  const id = sanitizeAccountId(profile.id)
  if (id === GUEST_ACCOUNT_ID) throw new Error('Invalid Google account id.')
  const existing = current.accounts.find((account) => account.id === id)
  const now = new Date().toISOString()
  const next: AccountProfile = {
    id,
    kind: 'google',
    ...(profile.sub ? { sub: profile.sub } : existing?.sub ? { sub: existing.sub } : {}),
    ...(profile.email ? { email: profile.email } : existing?.email ? { email: existing.email } : {}),
    ...(profile.name ? { name: profile.name } : existing?.name ? { name: existing.name } : {}),
    ...(profile.avatarDataUrl && profile.avatarDataUrl.startsWith('data:image/')
      ? { avatarDataUrl: profile.avatarDataUrl }
      : existing?.avatarDataUrl
        ? { avatarDataUrl: existing.avatarDataUrl }
        : {}),
    addedAt: existing?.addedAt ?? profile.addedAt ?? now,
    lastUsedAt: now
  }
  current.accounts = existing
    ? current.accounts.map((account) => (account.id === id ? next : account))
    : [...current.accounts, next]
  save()
  ensureAccountDir(id)
  return { ...next }
}

export function updateAccountProfile(accountId: string, patch: Partial<AccountProfile>): AccountProfile | null {
  const current = load()
  const id = sanitizeAccountId(accountId)
  if (id === GUEST_ACCOUNT_ID) return guestProfile()
  const existing = current.accounts.find((account) => account.id === id)
  if (!existing) return null
  const next: AccountProfile = {
    ...existing,
    ...(patch.email !== undefined ? { email: patch.email } : {}),
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.avatarDataUrl !== undefined && (patch.avatarDataUrl === undefined || patch.avatarDataUrl.startsWith('data:image/'))
      ? { avatarDataUrl: patch.avatarDataUrl }
      : {}),
    ...(patch.needsReconnect !== undefined ? { needsReconnect: patch.needsReconnect || undefined } : {}),
    ...(patch.lastUsedAt !== undefined ? { lastUsedAt: patch.lastUsedAt } : {})
  }
  if (next.needsReconnect === undefined) delete next.needsReconnect
  current.accounts = current.accounts.map((account) => (account.id === id ? next : account))
  save()
  return { ...next }
}

export function removeAccountProfile(accountId: string): void {
  const current = load()
  const id = sanitizeAccountId(accountId)
  if (id === GUEST_ACCOUNT_ID) return
  current.accounts = current.accounts.filter((account) => account.id !== id)
  if (current.activeAccountId === id) current.activeAccountId = GUEST_ACCOUNT_ID
  if (current.pendingMigration?.accountId === id) current.pendingMigration = null
  save()
  void runSwitchHooks()
}

export function onboardingSeen(): boolean {
  return load().onboardingSeen
}

export function markOnboardingSeen(): void {
  const current = load()
  if (!current.onboardingSeen) {
    current.onboardingSeen = true
    save()
  }
}

/**
 * Finish a successful Google sign-in atomically: make the Google account active AND
 * mark onboarding seen in one registry write, so the app can never persist the account
 * switch but leave the onboarding flag false (which trapped the UI on "Welcome").
 */
export async function activateGoogleAccountAndMarkOnboarding(accountId: string): Promise<void> {
  const id = sanitizeAccountId(accountId)
  const current = load()
  if (id === GUEST_ACCOUNT_ID || !current.accounts.some((account) => account.id === id)) {
    throw new Error('Unknown account.')
  }
  if (current.activeAccountId !== id) {
    // Flush under the previous account before changing the active id.
    await runSwitchHooks()
    current.activeAccountId = id
  }
  current.onboardingSeen = true
  const account = current.accounts.find((entry) => entry.id === id)
  if (account) account.lastUsedAt = new Date().toISOString()
  save()
  ensureAccountDir(id)
  await runSwitchHooks()
}

export function pendingMigration(): PendingMigration | null {
  const value = load().pendingMigration
  return value ? { ...value } : null
}

export function setPendingMigration(value: PendingMigration | null): void {
  const current = load()
  current.pendingMigration = value
  save()
}

/** BYO Google OAuth client id (public, not a secret) — device-level override. */
export function byoClientId(): string | null {
  return load().byoClientId
}

export function setByoClientId(clientId: string | null): void {
  const current = load()
  // Trim + strip accidental surrounding quotes before validating; invalid → clear the override.
  current.byoClientId = typeof clientId === 'string' ? cleanGoogleClientId(clientId) : null
  save()
}
