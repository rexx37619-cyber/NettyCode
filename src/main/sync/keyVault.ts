import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { z } from 'zod'

/**
 * Opt-in encrypted key vault for cloud sync (`vault.enc.json`).
 *
 * - 256-bit key derived in main with Node `crypto.scrypt` + random per-vault salt
 * - Explicit versioned KDF parameters (`kdfParams: { N, r, p, dkLen }`) stored in the bundle
 * - AES-256-GCM with a random 12-byte IV, 16-byte auth tag and account-bound AAD
 *   (`version + accountSubHash = sha256(google sub).slice(0, 24)`) so a ciphertext
 *   cannot be swapped from one Google account to another
 * - The passphrase is never stored, never uploaded and never logged
 * - Only provider API keys may go in here — OAuth tokens never do
 */

export const KEY_VAULT_VERSION = 1
export const KEY_SYNC_PASSPHRASE_MIN = 12
export const SCRYPT_N = 16384
export const SCRYPT_R = 8
export const SCRYPT_P = 1
export const KEY_BYTES = 32

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/
const ACCOUNT_BINDING = /^[a-f0-9]{16,64}$/

export const kdfParamsSchema = z
  .object({
    N: z.number().int().min(1024).max(1_048_576),
    r: z.number().int().min(1).max(16),
    p: z.number().int().min(1).max(16),
    dkLen: z.number().int().min(16).max(64)
  })
  .strict()

export type KdfParams = z.infer<typeof kdfParamsSchema>

export const DEFAULT_KDF_PARAMS: KdfParams = { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P, dkLen: KEY_BYTES }

export const encryptedKeyBundleSchema = z
  .object({
    version: z.literal(1),
    kdf: z.literal('scrypt'),
    kdfParams: kdfParamsSchema,
    salt: z.string().min(16).max(200).regex(BASE64),
    iv: z.string().min(12).max(64).regex(BASE64),
    tag: z.string().min(16).max(64).regex(BASE64),
    ciphertext: z.string().min(2).max(2_000_000).regex(BASE64)
  })
  .strict()

export type EncryptedKeyBundle = z.infer<typeof encryptedKeyBundleSchema>

export class KeyVaultError extends Error {
  code: 'weak_passphrase' | 'wrong_passphrase' | 'invalid_bundle'
  constructor(code: KeyVaultError['code'], message: string) {
    super(message)
    this.name = 'KeyVaultError'
    this.code = code
  }
}

/** Returns an error message when the passphrase is unusable, otherwise null. */
export function validateSyncPassphrase(passphrase: string | undefined | null): string | null {
  const value = typeof passphrase === 'string' ? passphrase : ''
  if (value.length < KEY_SYNC_PASSPHRASE_MIN) {
    return `The sync passphrase must be at least ${KEY_SYNC_PASSPHRASE_MIN} characters.`
  }
  if (value.length > 400) return 'The sync passphrase is too long (400 characters max).'
  return null
}

/** AAD binds the ciphertext to the vault version AND the hashed Google account id. */
export function keyVaultAad(version: number, accountSubHash: string): Buffer {
  const binding = String(accountSubHash ?? '').trim()
  if (!ACCOUNT_BINDING.test(binding)) {
    throw new KeyVaultError('invalid_bundle', 'The key vault is not bound to a valid account hash.')
  }
  return Buffer.from(`netty-code-key-vault-v${version}:${binding}`, 'utf8')
}

export function deriveVaultKey(passphrase: string, salt: Buffer, params: KdfParams = DEFAULT_KDF_PARAMS): Buffer {
  return scryptSync(passphrase, salt, params.dkLen, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: 128 * 1024 * 1024
  })
}

function cleanKeyMap(keys: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [providerId, value] of Object.entries(keys ?? {})) {
    if (!/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(providerId)) continue
    if (typeof value !== 'string' || !value.trim()) continue
    // Defensive: never let OAuth/Puter tokens into the provider key bundle.
    if (/^(google|puter|oauth)/i.test(providerId)) continue
    out[providerId] = value
  }
  return out
}

/** Only provider keys may enter the vault — OAuth/Puter/Google tokens are filtered out here. */
export function selectVaultKeys(keys: Record<string, string>): Record<string, string> {
  return cleanKeyMap(keys)
}

export function encryptKeyBundle(keys: Record<string, string>, passphrase: string, accountSubHash: string): EncryptedKeyBundle {
  const weak = validateSyncPassphrase(passphrase)
  if (weak) throw new KeyVaultError('weak_passphrase', weak)
  const aad = keyVaultAad(KEY_VAULT_VERSION, accountSubHash)
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const kdfParams: KdfParams = { ...DEFAULT_KDF_PARAMS }
  const key = deriveVaultKey(passphrase, salt, kdfParams)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad)
  const plaintext = Buffer.from(JSON.stringify({ keys: selectVaultKeys(keys) }), 'utf8')
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    version: KEY_VAULT_VERSION,
    kdf: 'scrypt',
    kdfParams,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: ciphertext.toString('base64')
  }
}

/**
 * Decrypt a key bundle. Throws KeyVaultError('wrong_passphrase') for a bad
 * passphrase OR when the ciphertext was swapped in from a different account
 * (the account-bound AAD fails the GCM tag check).
 */
export function decryptKeyBundle(bundle: EncryptedKeyBundle, passphrase: string, accountSubHash: string): Record<string, string> {
  const parsed = encryptedKeyBundleSchema.safeParse(bundle)
  if (!parsed.success) throw new KeyVaultError('invalid_bundle', 'The cloud key vault file is malformed.')
  const aad = keyVaultAad(parsed.data.version, accountSubHash)
  try {
    const salt = Buffer.from(parsed.data.salt, 'base64')
    const iv = Buffer.from(parsed.data.iv, 'base64')
    const tag = Buffer.from(parsed.data.tag, 'base64')
    const ciphertext = Buffer.from(parsed.data.ciphertext, 'base64')
    const key = deriveVaultKey(passphrase, salt, parsed.data.kdfParams)
    const decipher = createDecipheriv('aes-256-gcm', key, iv)
    decipher.setAAD(aad)
    decipher.setAuthTag(tag)
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
    const payload = JSON.parse(plaintext) as { keys?: Record<string, string> }
    return cleanKeyMap(payload?.keys ?? {})
  } catch {
    throw new KeyVaultError('wrong_passphrase', 'Incorrect sync passphrase — the cloud key vault could not be unlocked.')
  }
}

export function isEncryptedKeyBundle(value: unknown): boolean {
  return encryptedKeyBundleSchema.safeParse(value).success
}
