import type { ProviderKeyStatus } from '@shared/types'

/**
 * Read-only environment fallback for providers whose key can live outside the
 * safeStorage vault. The secret is read only inside the main process by the
 * provider adapters; the renderer only ever sees `{ hasKey, source }`.
 */
export const ENV_KEY_FALLBACK: Readonly<Record<string, string>> = {
  dlnew: 'DL_API_KEY',
  apinex: 'APINEX_API_KEY'
}

export function envKeyNameForProvider(providerId: string): string | undefined {
  return ENV_KEY_FALLBACK[providerId]
}

/** Raw key from the environment, or null. Main-process use only — never send this to the renderer. */
export function envKeyForProvider(providerId: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const name = envKeyNameForProvider(providerId)
  if (!name) return null
  const value = env[name]
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** Renderer-safe key presence: vault first, then the read-only env fallback. */
export function keyStatusForProvider(
  providerId: string,
  hasVaultKey: boolean,
  env: NodeJS.ProcessEnv = process.env
): ProviderKeyStatus {
  if (hasVaultKey) return { hasKey: true, source: 'vault' }
  if (envKeyForProvider(providerId, env)) return { hasKey: true, source: 'env' }
  return { hasKey: false, source: 'none' }
}

/** Resolve the main-process key: vault value first, then the env fallback (never the reverse). */
export function resolveProviderKeyWithEnv(
  providerId: string,
  vaultKey: string | null | undefined,
  env: NodeJS.ProcessEnv = process.env
): string | null {
  if (vaultKey && vaultKey.trim()) return vaultKey.trim()
  return envKeyForProvider(providerId, env)
}