import { app, safeStorage } from 'electron'
import { readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { VaultStatus } from '@shared/types'
import { accountFile, GUEST_ACCOUNT_ID } from '../auth/accountPaths'
import { activeAccountId, activeUserData } from '../auth/accounts'
import { getProviderKeyEntry, removeProviderKeyEntry, upsertProviderKey } from './keyMap'
import { markAccountDataDirty } from '../sync/dirtyBus'
import { writeJsonAtomic } from '../storage/atomicJson'

/**
 * Credential storage.
 *
 * - Provider API keys are scoped PER ACCOUNT: `<userData>/accounts/<accountId>/vault.json`.
 *   Google OAuth tokens never live here (they are keyed by immutable Google `sub` in
 *   `google-auth.json`) and are never exported into `vault.enc.json` / cloud sync.
 * - The legacy device-level `<userData>/vault.json` is kept only for the Puter session
 *   token, plus a one-time backward-read for the guest profile (`local-default`): on the
 *   first read after upgrading, legacy provider keys are copied into the guest account's
 *   vault and removed from the legacy copy.
 */

interface VaultFile {
  apiKey?: string
  apiKeyUpdatedAt?: string
  providerKeys?: Record<string, { encrypted: string; updatedAt: string }>
  puterToken?: string
  puterTokenUpdatedAt?: string
}

function deviceVaultPath(): string {
  return join(app.getPath('userData'), 'vault.json')
}

function accountVaultPath(): string {
  return accountFile(activeUserData(), activeAccountId(), 'vault.json')
}

async function readJson(path: string): Promise<VaultFile | null> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as VaultFile
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function hasProviderKeys(value: VaultFile | null): boolean {
  return Boolean(value && (value.apiKey || Object.keys(value.providerKeys ?? {}).length))
}

function requireEncryption(): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('OS key encryption is unavailable. Netty Code will not store credentials.')
  }
}

async function writeAccountVault(value: VaultFile): Promise<void> {
  requireEncryption()
  await writeJsonAtomic(accountVaultPath(), value)
}

async function writeDeviceVault(value: VaultFile): Promise<void> {
  requireEncryption()
  await writeJsonAtomic(deviceVaultPath(), value)
}

/** Per-account provider-key vault (guest gets a one-time backward-read from the legacy file). */
async function readAccountVault(): Promise<VaultFile | null> {
  const current = await readJson(accountVaultPath())
  if (current) return current
  if (activeAccountId() !== GUEST_ACCOUNT_ID) return null
  const legacy = await readJson(deviceVaultPath())
  if (!legacy || !hasProviderKeys(legacy)) return null
  const migrated: VaultFile = {
    ...(legacy.apiKey ? { apiKey: legacy.apiKey } : {}),
    ...(legacy.apiKeyUpdatedAt ? { apiKeyUpdatedAt: legacy.apiKeyUpdatedAt } : {}),
    ...(legacy.providerKeys ? { providerKeys: { ...legacy.providerKeys } } : {})
  }
  try {
    await writeAccountVault(migrated)
  } catch {
    // Still readable from the legacy file even if the copy could not be written.
    return migrated
  }
  // Strip provider keys from the legacy device file so clearing guest keys never resurrects them;
  // the Puter token stays device-level.
  try {
    const device: VaultFile = { ...legacy }
    delete device.apiKey
    delete device.apiKeyUpdatedAt
    delete device.providerKeys
    await writeDeviceVault(device)
  } catch {
    // best-effort cleanup
  }
  return migrated
}

async function readDeviceVault(): Promise<VaultFile | null> {
  return readJson(deviceVaultPath())
}

function encrypt(value: string): string {
  return safeStorage.encryptString(value).toString('base64')
}

function decrypt(value?: string): string | null {
  if (!value || !safeStorage.isEncryptionAvailable()) return null
  try {
    return safeStorage.decryptString(Buffer.from(value, 'base64'))
  } catch {
    return null
  }
}

/* ---------------- Per-provider API keys (scoped per account, encrypted independently) ---------------- */

const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]{0,99}$/i

export async function setProviderKey(providerId: string, apiKey: string): Promise<void> {
  if (!PROVIDER_ID.test(providerId)) throw new Error('Invalid provider id.')
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('OS key encryption is unavailable. Netty Code will not store the API key.')
  }
  const current = (await readAccountVault()) ?? {}
  const keys = upsertProviderKey(current.providerKeys, providerId, encrypt(apiKey), new Date().toISOString())
  const next: VaultFile = { ...current, providerKeys: keys }
  // Keep the legacy top-level key in sync for TokenRouter so older flows keep working.
  if (providerId === 'tokenrouter') {
    next.apiKey = encrypt(apiKey)
    next.apiKeyUpdatedAt = new Date().toISOString()
  }
  await writeAccountVault(next)
  markAccountDataDirty('vault')
}

export async function clearProviderKey(providerId: string): Promise<void> {
  const current = await readAccountVault()
  if (!current) return
  const keys = removeProviderKeyEntry(current.providerKeys, providerId)
  const next: VaultFile = { ...current, providerKeys: keys }
  if (providerId === 'tokenrouter') {
    delete next.apiKey
    delete next.apiKeyUpdatedAt
  }
  const hasAny = hasProviderKeys(next)
  if (!hasAny) await unlink(accountVaultPath()).catch(() => undefined)
  else await writeAccountVault(next)
  if (providerId !== 'tokenrouter') markAccountDataDirty('vault')
}

export async function getDecryptedProviderKey(providerId: string): Promise<string | null> {
  const value = await readAccountVault()
  if (!value) return null
  const entry = getProviderKeyEntry(value.providerKeys, providerId)
  if (entry) return decrypt(entry.encrypted)
  if (providerId === 'tokenrouter') return decrypt(value.apiKey)
  return null
}

/**
 * Decrypted provider API key map (main-process only) for the opt-in encrypted
 * key-vault sync. Deliberately excludes the Puter session token and any OAuth
 * tokens — only provider credentials under `providerKeys` (+ legacy TokenRouter).
 */
export async function exportProviderKeyMap(): Promise<Record<string, string>> {
  const value = await readAccountVault()
  const out: Record<string, string> = {}
  if (!value) return out
  for (const [id, entry] of Object.entries(value.providerKeys ?? {})) {
    if (/^(google|puter|oauth)/i.test(id)) continue
    const plain = decrypt(entry.encrypted)
    if (plain) out[id] = plain
  }
  if (value.apiKey) {
    const legacy = decrypt(value.apiKey)
    if (legacy && !out.tokenrouter) out.tokenrouter = legacy
  }
  return out
}

/** Import provider keys decrypted from the cloud key vault (never Puter/OAuth tokens). */
export async function importProviderKeyMap(keys: Record<string, string>): Promise<number> {
  let imported = 0
  for (const [id, value] of Object.entries(keys ?? {})) {
    if (!PROVIDER_ID.test(id) || /^(google|puter|oauth)/i.test(id)) continue
    if (typeof value !== 'string' || !value.trim()) continue
    await setProviderKey(id, value.trim())
    imported += 1
  }
  return imported
}

export async function listProvidersWithKeys(): Promise<string[]> {
  const value = await readAccountVault()
  if (!value) return []
  const ids = new Set(Object.keys(value.providerKeys ?? {}))
  if (value.apiKey) ids.add('tokenrouter')
  return [...ids].sort()
}

/* ---------------- Legacy single-key helpers (TokenRouter / general) ---------------- */

export async function vaultStatus(): Promise<VaultStatus> {
  const value = await readAccountVault()
  return {
    hasApiKey: Boolean(value?.apiKey),
    encryptionAvailable: safeStorage.isEncryptionAvailable(),
    updatedAt: value?.apiKeyUpdatedAt
  }
}

export async function setApiKey(apiKey: string): Promise<VaultStatus> {
  await setProviderKey('tokenrouter', apiKey)
  return vaultStatus()
}

export async function clearApiKey(): Promise<VaultStatus> {
  await clearProviderKey('tokenrouter')
  return vaultStatus()
}

export async function getDecryptedApiKey(): Promise<string | null> {
  return getDecryptedProviderKey('tokenrouter')
}

/* ---------------- Puter session token (device-level, private builds only) ---------------- */

export async function setPuterToken(token: string): Promise<void> {
  const current = (await readDeviceVault()) ?? {}
  await writeDeviceVault({
    ...current,
    puterToken: encrypt(token),
    puterTokenUpdatedAt: new Date().toISOString()
  })
}

export async function clearPuterToken(): Promise<void> {
  const current = await readDeviceVault()
  if (!current?.puterToken) return
  const next: VaultFile = { ...current }
  delete next.puterToken
  delete next.puterTokenUpdatedAt
  const hasAny = Boolean(next.apiKey || next.puterToken || Object.keys(next.providerKeys ?? {}).length)
  if (!hasAny) await unlink(deviceVaultPath()).catch(() => undefined)
  else await writeDeviceVault(next)
}

export async function getDecryptedPuterToken(): Promise<string | null> {
  const value = await readDeviceVault()
  return decrypt(value?.puterToken)
}
