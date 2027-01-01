import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Hardening delta unit tests:
 *  - atomic JSON helper (temp + fsync + rename)
 *  - SQLite WAL / pre-migration backup / corrupt quarantine / clean-backup restore
 *  - per-account provider key isolation
 *  - Google OAuth single-flight refresh mutex
 *  - key vault AAD (wrong passphrase AND swapped accountSubHash)
 *  - diagnostic log secret redaction + rotation
 */

const electronState = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? electronState.userData : tmpdir())
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`enc:${Buffer.from(value, 'utf8').toString('base64')}`, 'utf8'),
    decryptString: (buffer: Buffer) => {
      const text = buffer.toString('utf8')
      if (!text.startsWith('enc:')) throw new Error('bad ciphertext')
      return Buffer.from(text.slice(4), 'base64').toString('utf8')
    }
  },
  shell: { openExternal: async () => true }
}))

import {
  readJsonSafe,
  writeFileAtomic,
  writeFileAtomicSync,
  writeJsonAtomic,
  writeJsonAtomicSync
} from '../../src/main/storage/atomicJson'
import {
  DIAGNOSTIC_LOG_MAX_BYTES,
  DIAGNOSTIC_LOG_MAX_FILES,
  RotatingDiagnosticLog,
  redactDiagnostics
} from '../../src/main/diagnostics/diagnosticLog'
import {
  GUEST_ACCOUNT_ID,
  accountDir,
  accountFile,
  accountSubHash,
  googleAccountId
} from '../../src/main/auth/accountPaths'
import {
  activeAccountId,
  initializeAccounts,
  registerGoogleAccount,
  reloadAccountsRegistry,
  switchActiveAccount
} from '../../src/main/auth/accounts'
import {
  clearProviderKey,
  exportProviderKeyMap,
  getDecryptedProviderKey,
  getDecryptedPuterToken,
  importProviderKeyMap,
  listProvidersWithKeys,
  setProviderKey
} from '../../src/main/security/vault'
import {
  LOCAL_SCHEMA_VERSION,
  clearSyncQueue,
  listAllSessionRecords,
  listSyncQueue,
  readSessionRecordsFromDbFile,
  repairCurrentAccountDb,
  resetSessionStore,
  saveSession,
  syncQueueCount
} from '../../src/main/sessions/store'
import {
  clearMemoryTokens,
  getFreshAccessToken,
  persistTokenSet
} from '../../src/main/auth/googleAuth'
import {
  KEY_VAULT_VERSION,
  KeyVaultError,
  decryptKeyBundle,
  encryptKeyBundle,
  encryptedKeyBundleSchema,
  keyVaultAad
} from '../../src/main/sync/keyVault'
import type { SessionRecord } from '../../src/shared/types'

const NOW = '2026-03-01T12:00:00.000Z'
const SESSION_ID = '44444444-4444-4444-8444-444444444444'
const PASSPHRASE = 'netty-correct-horse-battery'

function makeRecord(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: SESSION_ID,
    title: 'Hardening chat',
    createdAt: '2026-02-01T10:00:00.000Z',
    updatedAt: '2026-02-10T10:00:00.000Z',
    messages: [{ id: 'm1', role: 'user', content: 'hello hardening', createdAt: '2026-02-01T10:00:00.000Z' }],
    ...overrides
  }
}

/** Mirrors what the mocked safeStorage + vault.ts produce for an encrypted value. */
function fakeEncrypt(value: string): string {
  return Buffer.from(`enc:${Buffer.from(value, 'utf8').toString('base64')}`, 'utf8').toString('base64')
}

const tempDirs: string[] = []

function trackTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

beforeEach(() => {
  electronState.userData = trackTempDir('netty-hardening-userdata-')
  reloadAccountsRegistry()
  initializeAccounts()
})

afterEach(() => {
  resetSessionStore()
  clearMemoryTokens()
  vi.unstubAllEnvs()
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // Windows may briefly hold SQLite handles; temp folders are disposable.
    }
  }
})

/* ------------------------------------------------------------------ */
/* Atomic JSON helper                                                   */
/* ------------------------------------------------------------------ */

describe('Atomic file/JSON write helper (temp + fsync + rename)', () => {
  it('writes, overwrites and leaves no temp files behind (sync + async)', async () => {
    const dir = trackTempDir('netty-atomic-')
    const jsonPath = join(dir, 'nested', 'state.json')

    writeJsonAtomicSync(jsonPath, { version: 1, value: 'first' }, { pretty: true })
    expect(readJsonSafe<{ version: number; value: string }>(jsonPath)).toEqual({ version: 1, value: 'first' })
    expect(JSON.parse(readFileSync(jsonPath, 'utf8'))).toEqual({ version: 1, value: 'first' })

    writeJsonAtomicSync(jsonPath, { version: 1, value: 'second' })
    expect(readJsonSafe<{ value: string }>(jsonPath)?.value).toBe('second')

    await writeJsonAtomic(jsonPath, { version: 1, value: 'third' })
    expect(readJsonSafe<{ value: string }>(jsonPath)?.value).toBe('third')

    writeFileAtomicSync(join(dir, 'plain.txt'), 'raw-sync')
    await writeFileAtomic(join(dir, 'plain-async.txt'), 'raw-async')
    expect(readFileSync(join(dir, 'plain.txt'), 'utf8')).toBe('raw-sync')
    expect(readFileSync(join(dir, 'plain-async.txt'), 'utf8')).toBe('raw-async')

    const leftovers = [
      ...readdirSync(dir),
      ...readdirSync(join(dir, 'nested'))
    ].filter((name) => name.endsWith('.tmp'))
    expect(leftovers).toEqual([])
  })

  it('keeps the previous file intact when a crash happens before the rename (sync + async)', async () => {
    const dir = trackTempDir('netty-atomic-crash-')
    const destination = join(dir, 'state.json')
    writeJsonAtomicSync(destination, { value: 'committed' })

    const hooks = {
      beforeRename: (): void => {
        throw new Error('simulated crash before rename')
      }
    }
    expect(() => writeJsonAtomicSync(destination, { value: 'torn-write' }, { hooks })).toThrow('simulated crash before rename')
    // Destination still holds the previous committed version, and the temp file was cleaned up.
    expect(readJsonSafe<{ value: string }>(destination)?.value).toBe('committed')
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])

    await expect(writeFileAtomic(destination, '{"value":"torn-async"}', { hooks })).rejects.toThrow('simulated crash before rename')
    expect(readJsonSafe<{ value: string }>(destination)?.value).toBe('committed')
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])

    // And a successful write afterwards still works.
    writeJsonAtomicSync(destination, { value: 'after-recovery' })
    expect(readJsonSafe<{ value: string }>(destination)?.value).toBe('after-recovery')
    expect(readJsonSafe<{ value: string }>(destination)?.value).toBe('after-recovery')
  })

  it('readJsonSafe returns null for missing or malformed JSON', () => {
    const dir = trackTempDir('netty-atomic-read-')
    expect(readJsonSafe(join(dir, 'missing.json'))).toBeNull()
    writeFileSync(join(dir, 'broken.json'), '{ not valid json')
    expect(readJsonSafe(join(dir, 'broken.json'))).toBeNull()
  })
})

/* ------------------------------------------------------------------ */
/* SQLite: WAL, pre-migration backup, corrupt quarantine/restore        */
/* ------------------------------------------------------------------ */

describe('Durable SQLite storage: pre-migration backup + corrupt quarantine', () => {
  it('takes a timestamped pre-migration backup of a v1 database before adding sync_queue + localSchemaVersion', () => {
    const dir = trackTempDir('netty-migrate-')
    const path = join(dir, 'old.sqlite')
    const legacy = new DatabaseSync(path)
    legacy.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        model_id TEXT,
        reasoning_level TEXT,
        workspace_root TEXT,
        mode TEXT,
        total_usage TEXT,
        messages TEXT NOT NULL,
        dirty INTEGER NOT NULL DEFAULT 1,
        synced_hash TEXT
      );
    `)
    legacy
      .prepare('INSERT INTO sessions (id, title, created_at, updated_at, messages, dirty) VALUES (?, ?, ?, ?, ?, 1)')
      .run(
        SESSION_ID,
        'Legacy chat',
        '2025-12-01T00:00:00.000Z',
        '2025-12-02T00:00:00.000Z',
        JSON.stringify([{ id: 'm1', role: 'user', content: 'legacy hello', createdAt: '2025-12-01T00:00:00.000Z' }])
      )
    legacy.close()

    // Opening through the store migrates v1 → v2.
    const records = readSessionRecordsFromDbFile(path)
    expect(records.map((record) => record.title)).toEqual(['Legacy chat'])
    expect(LOCAL_SCHEMA_VERSION).toBe(2)

    const backups = readdirSync(dir).filter((name) => name.startsWith('old.sqlite.pre-migration-'))
    expect(backups).toHaveLength(1)
    const backupDb = new DatabaseSync(join(dir, backups[0]))
    const backupTables = (backupDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
      (row) => row.name
    )
    backupDb.close()
    // The backup is the untouched pre-migration schema.
    expect(backupTables).toContain('sessions')
    expect(backupTables).not.toContain('sync_queue')

    const migrated = new DatabaseSync(path)
    const tables = (migrated.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map(
      (row) => row.name
    )
    const versionRow = migrated.prepare("SELECT value FROM meta WHERE key = 'local_schema_version'").get() as { value?: string } | undefined
    const journalRow = migrated.prepare('PRAGMA journal_mode').get() as { journal_mode?: string } | undefined
    migrated.close()
    expect(tables).toEqual(expect.arrayContaining(['sessions', 'ui_state', 'session_tombstones', 'sync_queue', 'meta']))
    expect(versionRow?.value).toBe(String(LOCAL_SCHEMA_VERSION))
    expect(String(journalRow?.journal_mode).toLowerCase()).toBe('wal')
  })

  it('quarantines a corrupt SQLite file as *.corrupt-<timestamp>, restores the clean backup and never boot-loops', async () => {
    await saveSession({
      id: SESSION_ID,
      title: 'Repairable chat',
      messages: [{ id: 'm1', role: 'user', content: 'survive corruption', createdAt: NOW }]
    })
    expect(syncQueueCount()).toBeGreaterThanOrEqual(1)
    expect(listSyncQueue()[0]).toMatchObject({ kind: 'sessions', operation: 'upsert', entityId: SESSION_ID })

    // Healthy repair: passes quick_check, refreshes the rolling clean backup (.bak).
    const healthy = repairCurrentAccountDb()
    expect(healthy.ok).toBe(true)
    expect(healthy.repaired).toBe(false)
    expect(healthy.quarantined).toBe(false)
    expect(healthy.restoredFromBackup).toBe(false)
    expect(healthy.localSchemaVersion).toBe(LOCAL_SCHEMA_VERSION)
    expect(healthy.message).toContain('healthy')

    // Simulate a corrupt database on disk (app killed mid-write / disk damage).
    resetSessionStore()
    const dbPath = accountFile(electronState.userData, GUEST_ACCOUNT_ID, 'sessions.sqlite')
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${dbPath}${suffix}`
      if (existsSync(sidecar)) rmSync(sidecar, { force: true })
    }
    writeFileSync(dbPath, 'THIS IS NOT A SQLITE DATABASE — corrupted bytes', 'utf8')

    const repaired = repairCurrentAccountDb()
    expect(repaired.ok).toBe(true)
    expect(repaired.repaired).toBe(true)
    expect(repaired.quarantined).toBe(true)
    expect(repaired.restoredFromBackup).toBe(true)
    expect(repaired.localSchemaVersion).toBe(LOCAL_SCHEMA_VERSION)
    expect(repaired.message).toContain('restored from the last clean backup')

    // Corrupt file was renamed aside, not deleted, and the restored DB holds the session + durable queue.
    const quarantinedFiles = readdirSync(accountDir(electronState.userData, GUEST_ACCOUNT_ID)).filter((name) =>
      name.includes('.corrupt-')
    )
    expect(quarantinedFiles.length).toBeGreaterThanOrEqual(1)
    expect(readFileSync(join(accountDir(electronState.userData, GUEST_ACCOUNT_ID), quarantinedFiles[0]), 'utf8')).toContain(
      'corrupted bytes'
    )
    const restoredRecords = listAllSessionRecords()
    expect(restoredRecords.map((record) => record.id)).toContain(SESSION_ID)
    expect(restoredRecords[0].messages[0].content).toBe('survive corruption')
    expect(listSyncQueue().some((entry) => entry.entityId === SESSION_ID && entry.operation === 'upsert')).toBe(true)

    // No boot-loop: the next check is clean.
    const second = repairCurrentAccountDb()
    expect(second.repaired).toBe(false)
    expect(second.quarantined).toBe(false)
    expect(second.message).toContain('healthy')
  })

  it('creates a fresh database when the corrupt file has no clean backup and quarantines the old one', () => {
    const dbPath = accountFile(electronState.userData, GUEST_ACCOUNT_ID, 'sessions.sqlite')
    expect(existsSync(dbPath)).toBe(false)
    expect(existsSync(`${dbPath}.bak`)).toBe(false)
    writeFileSync(dbPath, 'garbage-not-sqlite', 'utf8')

    const result = repairCurrentAccountDb()
    expect(result.ok).toBe(true)
    expect(result.repaired).toBe(true)
    expect(result.quarantined).toBe(true)
    expect(result.restoredFromBackup).toBe(false)
    expect(result.localSchemaVersion).toBe(LOCAL_SCHEMA_VERSION)
    expect(result.message).toContain('fresh database was created')
    expect(readdirSync(accountDir(electronState.userData, GUEST_ACCOUNT_ID)).some((name) => name.includes('.corrupt-'))).toBe(true)

    // The fresh DB is healthy on the next boot.
    const next = repairCurrentAccountDb()
    expect(next.repaired).toBe(false)
    expect(next.message).toContain('healthy')
  })

  it('keeps the sync queue durable across a store restart and clears it explicitly', async () => {
    await saveSession({
      id: SESSION_ID,
      title: 'Queued chat',
      messages: [{ id: 'm1', role: 'user', content: 'queued', createdAt: NOW }]
    })
    const beforeRestart = syncQueueCount()
    expect(beforeRestart).toBeGreaterThanOrEqual(1)
    resetSessionStore()
    expect(syncQueueCount()).toBe(beforeRestart)
    clearSyncQueue()
    expect(syncQueueCount()).toBe(0)
  })

  it('reads a corrupt arbitrary DB file as empty instead of throwing (quarantine path)', () => {
    const dir = trackTempDir('netty-corrupt-')
    const path = join(dir, 'broken.sqlite')
    writeFileSync(path, Buffer.from([0x00, 0x01, 0x02, 0x03, 0xff, 0xfe, 0x00, 0x42, 0x13, 0x37]))
    expect(readSessionRecordsFromDbFile(path)).toEqual([])
    expect(readdirSync(dir).some((name) => name.startsWith('broken.sqlite.corrupt-'))).toBe(true)
  })
})

/* ------------------------------------------------------------------ */
/* Per-account provider key isolation                                   */
/* ------------------------------------------------------------------ */

describe('Per-account provider key isolation', () => {
  it('scopes provider keys per account, migrates the guest legacy device file once, and never mixes accounts', async () => {
    const userData = electronState.userData
    // Legacy device-level vault from before the hardening change (guest keys + Puter session token).
    writeFileSync(
      join(userData, 'vault.json'),
      JSON.stringify({
        apiKey: fakeEncrypt('sk-legacy-tokenrouter'),
        apiKeyUpdatedAt: NOW,
        providerKeys: {
          anthropic: { encrypted: fakeEncrypt('sk-legacy-anthropic'), updatedAt: NOW }
        },
        puterToken: fakeEncrypt('puter-device-token'),
        puterTokenUpdatedAt: NOW
      }),
      'utf8'
    )

    // Guest: one-time backward-read copies legacy provider keys into the guest account vault.
    expect(await getDecryptedProviderKey('tokenrouter')).toBe('sk-legacy-tokenrouter')
    expect(await getDecryptedProviderKey('anthropic')).toBe('sk-legacy-anthropic')
    const guestVaultPath = accountFile(userData, GUEST_ACCOUNT_ID, 'vault.json')
    expect(existsSync(guestVaultPath)).toBe(true)
    expect(readFileSync(guestVaultPath, 'utf8')).not.toContain('sk-legacy')
    // Legacy device file keeps only the device-level Puter token (provider keys stripped).
    const legacyAfter = JSON.parse(readFileSync(join(userData, 'vault.json'), 'utf8')) as Record<string, unknown>
    expect(legacyAfter.apiKey).toBeUndefined()
    expect(legacyAfter.providerKeys).toBeUndefined()
    expect(legacyAfter.puterToken).toEqual(expect.any(String))
    expect(await getDecryptedPuterToken()).toBe('puter-device-token')

    await setProviderKey('openai', 'sk-guest-openai')

    // Two Google accounts: distinct sha256(sub).slice(0,24) folders.
    const idA = googleAccountId('sub-A')
    const idB = googleAccountId('sub-B')
    expect(idA).toBe(`google-${accountSubHash('sub-A')}`)
    expect(idA).toMatch(/^google-[a-f0-9]{24}$/)
    registerGoogleAccount({ id: idA, kind: 'google', sub: 'sub-A', email: 'a@example.com', name: 'Account A', addedAt: NOW })
    registerGoogleAccount({ id: idB, kind: 'google', sub: 'sub-B', email: 'b@example.com', name: 'Account B', addedAt: NOW })

    await switchActiveAccount(idA)
    expect(activeAccountId()).toBe(idA)
    // Account A starts empty: the guest's keys are invisible.
    expect(await getDecryptedProviderKey('openai')).toBeNull()
    expect(await getDecryptedProviderKey('tokenrouter')).toBeNull()
    expect(await exportProviderKeyMap()).toEqual({})
    await setProviderKey('openai', 'sk-account-a-openai')
    await setProviderKey('anthropic', 'sk-account-a-anthropic')
    expect(await listProvidersWithKeys()).toEqual(['anthropic', 'openai'])

    await switchActiveAccount(idB)
    // Account B starts empty too and cannot see account A's keys.
    expect(await getDecryptedProviderKey('openai')).toBeNull()
    expect(await exportProviderKeyMap()).toEqual({})
    await setProviderKey('openai', 'sk-account-b-openai')
    expect(await getDecryptedProviderKey('openai')).toBe('sk-account-b-openai')
    expect(await getDecryptedProviderKey('anthropic')).toBeNull()
    // Device-level Puter token is shared (not per-account, not a provider key).
    expect(await getDecryptedPuterToken()).toBe('puter-device-token')

    await switchActiveAccount(idA)
    expect(await getDecryptedProviderKey('openai')).toBe('sk-account-a-openai')
    expect(await getDecryptedProviderKey('anthropic')).toBe('sk-account-a-anthropic')
    expect(Object.values(await exportProviderKeyMap())).not.toContain('sk-account-b-openai')
    expect(await getDecryptedProviderKey('tokenrouter')).toBeNull()

    await switchActiveAccount(GUEST_ACCOUNT_ID)
    expect(await getDecryptedProviderKey('openai')).toBe('sk-guest-openai')
    expect(await getDecryptedProviderKey('anthropic')).toBe('sk-legacy-anthropic')
    expect(Object.values(await exportProviderKeyMap())).not.toContain('sk-account-a-openai')
    expect(Object.values(await exportProviderKeyMap())).not.toContain('sk-account-b-openai')

    // Each account has its own vault.json on disk; nothing is stored in plaintext.
    expect(existsSync(accountFile(userData, idA, 'vault.json'))).toBe(true)
    expect(existsSync(accountFile(userData, idB, 'vault.json'))).toBe(true)
    expect(accountFile(userData, idA, 'vault.json')).not.toBe(accountFile(userData, idB, 'vault.json'))
    for (const [account, secret] of [
      [idA, 'sk-account-a-openai'],
      [idB, 'sk-account-b-openai'],
      [GUEST_ACCOUNT_ID, 'sk-guest-openai']
    ] as const) {
      expect(readFileSync(accountFile(userData, account, 'vault.json'), 'utf8')).not.toContain(secret)
    }

    // Clearing one account's key never touches another account.
    await switchActiveAccount(idB)
    await clearProviderKey('openai')
    expect(await getDecryptedProviderKey('openai')).toBeNull()
    await switchActiveAccount(idA)
    expect(await getDecryptedProviderKey('openai')).toBe('sk-account-a-openai')
  })

  it('keeps Google OAuth tokens out of per-account vaults/export and filters google/puter/oauth ids on import', async () => {
    const userData = electronState.userData
    const idA = googleAccountId('sub-A')
    registerGoogleAccount({ id: idA, kind: 'google', sub: 'sub-A', email: 'a@example.com', name: 'Account A', addedAt: NOW })
    await switchActiveAccount(idA)

    // Google OAuth tokens are keyed by `sub` in google-auth.json, never in the account vault.
    persistTokenSet('sub-A', {
      accessToken: 'ya29.placeholder-access-value',
      refreshToken: '1//placeholder-refresh-value',
      expiresAt: Date.now() + 3_600_000
    })
    expect(existsSync(join(userData, 'google-auth.json'))).toBe(true)
    await setProviderKey('openai', 'sk-account-a-openai')
    const exported = await exportProviderKeyMap()
    expect(Object.keys(exported)).toEqual(['openai'])
    expect(JSON.stringify(exported)).not.toContain('ya29')
    expect(await listProvidersWithKeys()).not.toContain('google')
    const vaultText = readFileSync(accountFile(userData, idA, 'vault.json'), 'utf8')
    expect(vaultText).not.toContain('ya29')
    expect(vaultText).not.toContain('placeholder-refresh-value')

    // Import from the cloud key vault never accepts OAuth / Puter / Google entries.
    const imported = await importProviderKeyMap({
      openai: 'sk-imported-openai',
      anthropic: '  ',
      google: 'ya29.oauth-token-should-be-filtered',
      'google-drive': 'refresh-token-should-be-filtered',
      puter: 'puter-token-should-be-filtered',
      oauth: 'oauth-token-should-be-filtered',
      'bad id!': 'sk-bad'
    })
    expect(imported).toBe(1)
    expect(await getDecryptedProviderKey('openai')).toBe('sk-imported-openai')
    expect(await getDecryptedProviderKey('google')).toBeNull()
    expect(await getDecryptedProviderKey('google-drive')).toBeNull()
    expect(await getDecryptedProviderKey('puter')).toBeNull()
    expect(await getDecryptedProviderKey('oauth')).toBeNull()
    expect(await getDecryptedProviderKey('anthropic')).toBeNull()
  })
})

/* ------------------------------------------------------------------ */
/* Google OAuth single-flight refresh mutex                             */
/* ------------------------------------------------------------------ */

describe('Single-flight Google OAuth refresh mutex', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('collapses 10 concurrent expired-token callers (parallel 401s) into ONE refresh request', async () => {
    vi.stubEnv('NETTY_GOOGLE_CLIENT_ID', 'test-client-id.apps.googleusercontent.com')
    const sub = 'sub-refresh'
    persistTokenSet(sub, {
      accessToken: 'stale-access',
      refreshToken: 'placeholder-refresh-value',
      expiresAt: Date.now() - 5000
    })

    const fetchCalls: { url: string; body: string }[] = []
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      fetchCalls.push({ url: String(input), body: String(init?.body ?? '') })
      await new Promise((resolve) => setTimeout(resolve, 20))
      return new Response(JSON.stringify({ access_token: 'fresh-access', expires_in: 3600, token_type: 'Bearer' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }) as unknown as typeof fetch

    const results = await Promise.all(Array.from({ length: 10 }, () => getFreshAccessToken(sub)))
    expect(results).toEqual(Array.from({ length: 10 }, () => 'fresh-access'))
    expect(fetchCalls).toHaveLength(1)
    expect(fetchCalls[0].url).toContain('oauth2.googleapis.com/token')
    expect(fetchCalls[0].body).toContain('grant_type=refresh_token')

    // Fresh token is reused from memory — no further refresh until it is near expiry.
    expect(await getFreshAccessToken(sub)).toBe('fresh-access')
    expect(fetchCalls).toHaveLength(1)
  })

  it('releases the mutex after a failed refresh so the next caller can retry', async () => {
    vi.stubEnv('NETTY_GOOGLE_CLIENT_ID', 'test-client-id.apps.googleusercontent.com')
    const sub = 'sub-refresh-retry'
    persistTokenSet(sub, {
      accessToken: 'stale-access',
      refreshToken: 'placeholder-refresh-value',
      expiresAt: Date.now() - 5000
    })

    let calls = 0
    globalThis.fetch = (async () => {
      calls += 1
      await new Promise((resolve) => setTimeout(resolve, 10))
      if (calls === 1) {
        return new Response('{"error":"server_error"}', { status: 500, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({ access_token: 'recovered-access', expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }) as unknown as typeof fetch

    const failures = await Promise.allSettled(Array.from({ length: 5 }, () => getFreshAccessToken(sub)))
    expect(failures.every((entry) => entry.status === 'rejected')).toBe(true)
    expect(calls).toBe(1)

    expect(await getFreshAccessToken(sub)).toBe('recovered-access')
    expect(calls).toBe(2)
  })
})

/* ------------------------------------------------------------------ */
/* Key vault AAD + versioned KDF params                                 */
/* ------------------------------------------------------------------ */

describe('Key vault AAD + versioned KDF params', () => {
  it('rejects a wrong passphrase AND a vault swapped to a different accountSubHash', () => {
    const hashA = accountSubHash('sub-A')
    const hashB = accountSubHash('sub-B')
    expect(hashA).toMatch(/^[a-f0-9]{24}$/)
    expect(hashA).not.toBe(hashB)

    const bundle = encryptKeyBundle({ openai: 'sk-1' }, PASSPHRASE, hashA)
    expect(bundle.version).toBe(KEY_VAULT_VERSION)
    expect(bundle.kdfParams).toEqual({ N: 16384, r: 8, p: 1, dkLen: 32 })
    expect(encryptedKeyBundleSchema.safeParse(bundle).success).toBe(true)
    expect(decryptKeyBundle(bundle, PASSPHRASE, hashA)).toEqual({ openai: 'sk-1' })

    // Wrong passphrase → distinct wrong_passphrase error.
    try {
      decryptKeyBundle(bundle, 'this-is-the-wrong-passphrase', hashA)
      throw new Error('should have thrown')
    } catch (error) {
      expect(error).toBeInstanceOf(KeyVaultError)
      expect((error as KeyVaultError).code).toBe('wrong_passphrase')
      expect((error as KeyVaultError).message).toContain('Incorrect sync passphrase')
    }

    // Swapped account binding: the SAME passphrase and ciphertext from account A cannot be
    // decrypted as account B (GCM tag check fails on the account-bound AAD).
    try {
      decryptKeyBundle(bundle, PASSPHRASE, hashB)
      throw new Error('cross-account vault should have been rejected')
    } catch (error) {
      expect(error).toBeInstanceOf(KeyVaultError)
      expect((error as KeyVaultError).code).toBe('wrong_passphrase')
    }

    // AAD string binds vault version + account hash.
    expect(keyVaultAad(KEY_VAULT_VERSION, hashA).toString('utf8')).toBe(`netty-code-key-vault-v${KEY_VAULT_VERSION}:${hashA}`)
    expect(() => keyVaultAad(KEY_VAULT_VERSION, 'not-a-hex-hash')).toThrow(KeyVaultError)
    expect(() => encryptKeyBundle({ openai: 'sk-1' }, PASSPHRASE, 'not-a-hex-hash')).toThrow(KeyVaultError)
    expect(() => decryptKeyBundle(bundle, PASSPHRASE, '')).toThrow(KeyVaultError)

    // Versioned kdfParams are required; malformed / unknown bundles fail closed.
    expect(encryptedKeyBundleSchema.safeParse({ ...bundle, kdfParams: undefined }).success).toBe(false)
    expect(encryptedKeyBundleSchema.safeParse({ ...bundle, version: 2 }).success).toBe(false)
    expect(() => decryptKeyBundle({ ...bundle, kdf: 'pbkdf2' } as never, PASSPHRASE, hashA)).toThrow(KeyVaultError)
    // Tampering with the KDF parameters changes the derived key → authentication fails.
    expect(() => decryptKeyBundle({ ...bundle, kdfParams: { ...bundle.kdfParams, N: 2048 } }, PASSPHRASE, hashA)).toThrow(KeyVaultError)
  })
})

/* ------------------------------------------------------------------ */
/* Diagnostic log: redaction + rotation                                 */
/* ------------------------------------------------------------------ */

describe('Diagnostic log redaction + rotation', () => {
  it('redacts bearer tokens, sk-/nvapi- keys, PUTER values, Authorization, cookies, e-mails, OAuth tokens and prompt bodies', () => {
    const raw = [
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature',
      'upstream rejected Bearer abcDEF123.xyz',
      'key sk-live-secret-1234567890 and nvapi-secretNA1234567890',
      'PUTER_AUTH_TOKEN=puter-secret-value-987654 puter_api_key=puter-key-abcdef123',
      'Cookie: sessionid=abc123cookie; HSID=secretHSID',
      'user ada.lovelace@example.com signed in',
      'access ya29.a0AfH6SMBsecretAccessToken refresh 1//0gSecretRefreshToken',
      '{"prompt":"my private prompt text","content":"my secret chat body","instructions":"do the secret thing"}',
      'prompt: tell me the hidden answer'
    ].join('\n')
    const safe = redactDiagnostics(raw)
    for (const secret of [
      'eyJhbGciOiJIUzI1NiJ9',
      'sk-live-secret-1234567890',
      'nvapi-secretNA1234567890',
      'puter-secret-value-987654',
      'puter-key-abcdef123',
      'abc123cookie',
      'secretHSID',
      'ada.lovelace@example.com',
      'ya29.a0AfH6SMBsecretAccessToken',
      '1//0gSecretRefreshToken',
      'my private prompt text',
      'my secret chat body',
      'do the secret thing',
      'tell me the hidden answer'
    ]) {
      expect(safe).not.toContain(secret)
    }
    expect(safe).not.toContain('abcDEF123.xyz')
    expect(safe).toContain('Bearer [REDACTED]')
    expect(safe).toContain('Authorization: [REDACTED]')
    expect(safe).toContain('sk-[REDACTED]')
    expect(safe).toContain('nvapi-[REDACTED]')
    expect(safe).toContain('[redacted-email]')
    expect(safe).toContain('[redacted-body]')
  })

  it('redacts secrets in appended details and reads the log tail safely', () => {
    const dir = trackTempDir('netty-diag-append-')
    const log = new RotatingDiagnosticLog(dir)
    expect(log.filePath).toBe(join(dir, 'diagnostic.log'))
    log.warn('refresh failed', {
      authorization: 'Bearer super-secret-refresh-token',
      prompt: 'private user prompt',
      email: 'ada@example.com',
      apiKey: 'sk-live-abcdef123456'
    })
    const tail = log.readTail()
    expect(tail).toContain('refresh failed')
    for (const raw of ['super-secret-refresh-token', 'private user prompt', 'ada@example.com', 'sk-live-abcdef123456']) {
      expect(tail).not.toContain(raw)
    }
  })

  it('rotates at the size cap keeping at most 2 backups (5 MB default)', () => {
    expect(DIAGNOSTIC_LOG_MAX_BYTES).toBe(5 * 1024 * 1024)
    expect(DIAGNOSTIC_LOG_MAX_FILES).toBe(2)
    const dir = trackTempDir('netty-diag-rotate-')
    const log = new RotatingDiagnosticLog(dir, { maxBytes: 400, maxBackups: 2 })
    for (let i = 0; i < 40; i += 1) {
      log.info(`marker-${String(i).padStart(3, '0')} ${'x'.repeat(40)}`)
    }
    const files = readdirSync(dir).sort()
    expect(files).toEqual(['diagnostic.log', 'diagnostic.log.1', 'diagnostic.log.2'])
    for (const file of files) {
      expect(statSync(join(dir, file)).size).toBeLessThanOrEqual(400)
    }
    const active = readFileSync(join(dir, 'diagnostic.log'), 'utf8')
    expect(active).toContain('marker-039')
    expect(log.sizeBytes()).toBeLessThanOrEqual(400)
    // Oldest entries aged out completely and never accumulate past the cap.
    const combined = files.map((file) => readFileSync(join(dir, file), 'utf8')).join('')
    expect(combined).not.toContain('marker-000')
    expect(combined).toContain('marker-039')
    // readTail is capped by bytes.
    expect(Buffer.byteLength(log.readTail(100), 'utf8')).toBeLessThanOrEqual(100)
  })
})
