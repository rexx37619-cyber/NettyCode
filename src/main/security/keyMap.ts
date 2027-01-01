/** Pure helpers for the per-provider encrypted key map stored in vault.json. */
export interface EncryptedKeyEntry {
  encrypted: string
  updatedAt: string
}

export type ProviderKeyMap = Record<string, EncryptedKeyEntry>

export function upsertProviderKey(
  map: ProviderKeyMap | undefined,
  providerId: string,
  encrypted: string,
  updatedAt: string
): ProviderKeyMap {
  // Only the target provider entry is replaced; every other provider's ciphertext is untouched.
  return { ...(map ?? {}), [providerId]: { encrypted, updatedAt } }
}

export function removeProviderKeyEntry(map: ProviderKeyMap | undefined, providerId: string): ProviderKeyMap {
  const next = { ...(map ?? {}) }
  delete next[providerId]
  return next
}

export function getProviderKeyEntry(map: ProviderKeyMap | undefined, providerId: string): EncryptedKeyEntry | null {
  return map?.[providerId] ?? null
}
