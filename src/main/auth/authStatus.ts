import type { AccountProfile, AuthStatus, GoogleClientConfigStatus, PendingMigration } from '@shared/types'

/**
 * Renderer-facing account projection. Only these fields may ever cross IPC:
 * tokens (access/refresh/id), client secrets and API keys are never allowed here.
 */
export function publicAccountProfile(profile: AccountProfile): AccountProfile {
  const safe: AccountProfile = {
    id: String(profile.id),
    kind: profile.kind === 'google' ? 'google' : 'local',
    addedAt: typeof profile.addedAt === 'string' ? profile.addedAt : new Date(0).toISOString()
  }
  if (profile.kind === 'google') {
    if (typeof profile.sub === 'string' && profile.sub) safe.sub = profile.sub
    if (typeof profile.email === 'string' && profile.email) safe.email = profile.email
    if (typeof profile.name === 'string' && profile.name) safe.name = profile.name
    // Avatars are only ever CSP-safe data: URLs — never external https URLs.
    if (typeof profile.avatarDataUrl === 'string' && profile.avatarDataUrl.startsWith('data:image/')) {
      safe.avatarDataUrl = profile.avatarDataUrl
    }
    if (typeof profile.lastUsedAt === 'string') safe.lastUsedAt = profile.lastUsedAt
    if (profile.needsReconnect === true) safe.needsReconnect = true
  }
  return safe
}

export function publicGoogleConfig(config: GoogleClientConfigStatus): GoogleClientConfigStatus {
  return {
    configured: Boolean(config.configured),
    clientId: typeof config.clientId === 'string' ? config.clientId : null,
    clientIdSource: config.clientIdSource === 'byo' || config.clientIdSource === 'env' ? config.clientIdSource : 'none',
    clientSecretConfigured: Boolean(config.clientSecretConfigured),
    // Safe, non-secret diagnostics only — never a raw client secret, only shape/length booleans.
    clientIdTail: typeof config.clientIdTail === 'string' ? config.clientIdTail.slice(0, 24) : null,
    hasEnvClientId: Boolean(config.hasEnvClientId),
    byoMatchesEnv: typeof config.byoMatchesEnv === 'boolean' ? config.byoMatchesEnv : null,
    hasClientSecret: Boolean(config.hasClientSecret),
    clientSecretLength: Math.max(0, Math.min(4096, Math.round(Number(config.clientSecretLength) || 0))),
    clientSecretPrefixOk: Boolean(config.clientSecretPrefixOk)
  }
}

export function publicPendingMigration(value: PendingMigration | null): PendingMigration | null {
  if (!value) return null
  return {
    accountId: String(value.accountId),
    from: 'local-default',
    sessions: Math.max(0, Math.round(Number(value.sessions) || 0)),
    hasSettings: Boolean(value.hasSettings),
    hasProviders: Boolean(value.hasProviders)
  }
}

export interface ComposeAuthStatusInput {
  activeAccountId: string
  active: AccountProfile
  accounts: AccountProfile[]
  guest: AccountProfile
  google: GoogleClientConfigStatus
  restricted: boolean
  onboardingSeen: boolean
  pendingMigration: PendingMigration | null
  signingIn: boolean
}

/** Build the exact renderer-safe AuthStatus payload (explicit allowlist, no secrets). */
export function composeAuthStatus(input: ComposeAuthStatusInput): AuthStatus {
  return {
    activeAccountId: String(input.activeAccountId),
    active: publicAccountProfile(input.active),
    accounts: input.accounts.filter((account) => account.id !== input.guest.id).map(publicAccountProfile),
    guest: publicAccountProfile(input.guest),
    google: publicGoogleConfig(input.google),
    restricted: Boolean(input.restricted),
    onboardingSeen: Boolean(input.onboardingSeen),
    pendingMigration: publicPendingMigration(input.pendingMigration),
    signingIn: Boolean(input.signingIn)
  }
}

/** Keys that must never appear anywhere in an auth/sync IPC payload. */
export const FORBIDDEN_SECRET_KEYS = [
  'accessToken',
  'refreshToken',
  'idToken',
  'access_token',
  'refresh_token',
  'id_token',
  'clientSecret',
  'client_secret',
  'apiKey',
  'api_key',
  'password',
  'passphrase',
  'ciphertext'
] as const

/** Deep scan a renderer payload for forbidden secret keys (used by tests + as a guard). */
export function payloadContainsSecretKeys(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some((item) => payloadContainsSecretKeys(item, depth + 1))
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if ((FORBIDDEN_SECRET_KEYS as readonly string[]).includes(key)) return true
    if (payloadContainsSecretKeys(item, depth + 1)) return true
  }
  return false
}