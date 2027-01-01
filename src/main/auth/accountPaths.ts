import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** The local/guest profile id. Always available, requires zero Google setup. */
export const GUEST_ACCOUNT_ID = 'local-default'

/** Folder suffix is `sha256(sub).slice(0, 24)` — fixed length, never leaks the raw identifier. */
export const GOOGLE_ACCOUNT_HASH_LENGTH = 24
const SAFE_ACCOUNT_ID = /^google-[a-f0-9]{24}$/
/** Older builds stored the raw subject id: `google-<sub>`. Matched only for migration. */
const LEGACY_ACCOUNT_ID = /^google-[A-Za-z0-9_-]{1,80}$/
const SAFE_SUB = /^[A-Za-z0-9_-]{1,80}$/

export function isValidGoogleSub(sub: unknown): sub is string {
  return typeof sub === 'string' && SAFE_SUB.test(sub.trim())
}

/** `sha256(sub).slice(0, 24)` — also used as the key-vault AAD account binding. */
export function accountSubHash(sub: string): string {
  const clean = String(sub ?? '').trim()
  if (!SAFE_SUB.test(clean)) throw new Error('Invalid Google account identifier.')
  return createHash('sha256').update(clean).digest('hex').slice(0, GOOGLE_ACCOUNT_HASH_LENGTH)
}

/** Google accounts are keyed strictly by the immutable Google `sub` (never by email). */
export function googleAccountId(sub: string): string {
  return `google-${accountSubHash(sub)}`
}

/** True for the pre-hardening `google-<raw sub>` layout (never produced anymore). */
export function isLegacyGoogleAccountId(id: unknown): id is string {
  return typeof id === 'string' && LEGACY_ACCOUNT_ID.test(id) && !SAFE_ACCOUNT_ID.test(id)
}

export function legacyGoogleAccountId(sub: string): string | null {
  if (!isValidGoogleSub(sub)) return null
  return `google-${sub.trim()}`
}

export function isSafeAccountId(id: unknown): id is string {
  return typeof id === 'string' && (id === GUEST_ACCOUNT_ID || SAFE_ACCOUNT_ID.test(id))
}

export function sanitizeAccountId(id: unknown): string {
  if (!isSafeAccountId(id)) throw new Error('Invalid account id.')
  return id
}

/** Root directory holding every account's isolated local state. */
export function accountsRoot(userData: string): string {
  return join(userData, 'accounts')
}

/** `<userData>/accounts/<accountId>/` — the isolation boundary for one account. */
export function accountDir(userData: string, accountId: string): string {
  return join(accountsRoot(userData), sanitizeAccountId(accountId))
}

/** A file inside one account's directory. Extra segments may not traverse or use separators. */
export function accountFile(userData: string, accountId: string, ...segments: string[]): string {
  for (const segment of segments) {
    if (!segment || segment.includes('..') || /[\\/]/.test(segment)) throw new Error('Invalid account file path.')
  }
  return join(accountDir(userData, accountId), ...segments)
}

/** Backups of the guest profile kept before a first-sign-in migration. */
export function accountBackupsRoot(userData: string): string {
  return join(userData, 'accounts-backups')
}

export function accountBackupDir(userData: string, accountId: string, stamp: string): string {
  const safeStamp = stamp.replace(/[^0-9A-Za-z_-]/g, '-')
  return join(accountBackupsRoot(userData), `${sanitizeAccountId(accountId)}-${safeStamp}`)
}

/** Recursively copy files that do not exist in the destination directory yet. */
function copyMissingRecursive(source: string, destination: string): void {
  if (!existsSync(destination)) mkdirSync(destination, { recursive: true })
  for (const entry of readdirSync(source)) {
    const from = join(source, entry)
    const to = join(destination, entry)
    let isDirectory = false
    try {
      isDirectory = statSync(from).isDirectory()
    } catch {
      continue
    }
    if (isDirectory) copyMissingRecursive(from, to)
    else if (!existsSync(to)) cpSync(from, to)
  }
}

export interface LegacyDirMigration {
  from: string
  to: string
  outcome: 'renamed' | 'merged' | 'absent'
}

/**
 * Migrate pre-hardening `accounts/google-<raw sub>/` folders to the hashed
 * `accounts/google-<sha256(sub).slice(0, 24)>/` layout without losing data.
 * - No legacy folder → no-op.
 * - Target missing → atomic rename (keeps SQLite files, sync state, backup files).
 * - Target already exists → copy any missing files across, then keep the legacy
 *   folder renamed as `<legacy>.migrated-<stamp>` (never deleted).
 */
export function migrateLegacyGoogleAccountDir(userData: string, sub: string, stamp = new Date().toISOString()): LegacyDirMigration | null {
  const legacy = legacyGoogleAccountId(sub)
  if (!legacy) return null
  const root = accountsRoot(userData)
  const from = join(root, legacy)
  if (!existsSync(from)) return null
  const targetId = googleAccountId(sub)
  const to = join(root, targetId)
  try {
    if (!existsSync(to)) {
      mkdirSync(root, { recursive: true })
      renameSync(from, to)
      return { from, to, outcome: 'renamed' }
    }
    copyMissingRecursive(from, to)
    const safeStamp = stamp.replace(/[^0-9A-Za-z_-]/g, '-')
    try {
      renameSync(from, join(root, `${legacy}.migrated-${safeStamp}`))
    } catch {
      // leaving the legacy copy in place is still lossless
    }
    return { from, to, outcome: 'merged' }
  } catch {
    return { from, to, outcome: 'absent' }
  }
}

/** Scan the accounts folder for legacy raw-sub directories (including orphans) and migrate them. */
export function migrateLegacyAccountDirs(userData: string, stamp?: string): LegacyDirMigration[] {
  const root = accountsRoot(userData)
  const results: LegacyDirMigration[] = []
  if (!existsSync(root)) return results
  let entries: string[] = []
  try {
    entries = readdirSync(root)
  } catch {
    return results
  }
  for (const entry of entries) {
    if (!isLegacyGoogleAccountId(entry)) continue
    const sub = entry.slice('google-'.length)
    if (!SAFE_SUB.test(sub)) continue
    const migration = migrateLegacyGoogleAccountDir(userData, sub, stamp)
    if (migration) results.push(migration)
  }
  return results
}
