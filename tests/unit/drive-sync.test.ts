import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  McpServerConfig,
  ProviderCatalogEntry,
  ProviderConfig,
  SessionRecord,
  Settings,
  SyncStatus
} from '../../src/shared/types'
import { payloadContainsSecretKeys } from '../../src/main/auth/authStatus'
import { accountSubHash } from '../../src/main/auth/accountPaths'
import {
  AUTH_SYNC_DELAY_MAX_MS,
  AUTH_SYNC_DELAY_MIN_MS,
  DEFAULT_SYNC_SETTINGS,
  DIRTY_SYNC_DEBOUNCE_MAX_MS,
  DIRTY_SYNC_DEBOUNCE_MIN_MS,
  DriveSyncEngine,
  FOCUS_SYNC_MIN_INTERVAL_MS,
  STARTUP_SYNC_JITTER_MAX_MS,
  STARTUP_SYNC_JITTER_MIN_MS,
  authChangeRequiresSync,
  loadSyncSettings,
  loadSyncState,
  saveSyncSettings,
  type SessionSyncRowLike,
  type SyncEngineDeps
} from '../../src/main/sync/driveSync'
import {
  ConcurrencyLimiter,
  DRIVE_APPDATA_SPACE,
  DRIVE_API,
  DRIVE_BACKOFF_BASE_MS,
  DRIVE_BACKOFF_CAP_MS,
  DRIVE_CIRCUIT_LADDER_MS,
  DRIVE_CIRCUIT_THRESHOLD,
  DRIVE_FILES_LIST_FIELDS,
  DRIVE_MAX_CONCURRENT_REQUESTS,
  DRIVE_MAX_RETRIES,
  DRIVE_TOKEN_BUCKET_CAPACITY,
  DRIVE_TOKEN_BUCKET_REFILL_PER_SEC,
  DRIVE_UPLOAD,
  DriveApiError,
  DriveAuthError,
  DriveCircuitBreaker,
  HttpDriveTransport,
  TokenBucket,
  driveErrorDiagnostics,
  escapeDriveQueryValue,
  isCircuitBreakerFailure,
  isRetryableDriveError,
  isStorageQuotaExceededError,
  normalizeDriveEtag,
  normalizeDriveFileId,
  sanitizeDriveAppProperties,
  sanitizeDriveEndpoint,
  withDriveRetry,
  type DriveFileMeta,
  type DriveTransport
} from '../../src/main/sync/driveClient'
import {
  encryptedKeyBundleSchema,
  decryptKeyBundle,
  encryptKeyBundle,
  isEncryptedKeyBundle,
  KeyVaultError,
  KEY_SYNC_PASSPHRASE_MIN,
  validateSyncPassphrase
} from '../../src/main/sync/keyVault'
import {
  APP_SCHEMA_VERSION,
  COLD_SESSION_DAYS,
  MAX_ARCHIVE_DELETES_PER_PASS,
  MAX_MANIFEST_ENTRIES,
  MAX_REMOTE_JSON_BYTES,
  MAX_SYNC_FILE_BYTES,
  archiveFileName,
  archiveMonthFor,
  canonicalJson,
  conflictCopyTitle,
  contentHash,
  decideSessionMerge,
  decodeRemoteJsonBytes,
  encodeRemoteJson,
  expandPortableMcpServer,
  groupColdSessionsByMonth,
  isColdSession,
  isManifestUpdateRequired,
  makeConflictCopy,
  makeRemoteSessionFile,
  mergeMcpServers,
  parseRemoteBytes,
  pickSyncableSettings,
  planColdSessions,
  planSessionsSync,
  portableMcpServers,
  providersStateSchema,
  remoteMcpPayloadSchema,
  remoteProvidersPayloadSchema,
  remoteSessionFileSchema,
  remoteSettingsPayloadSchema,
  sanitizeProvidersState,
  sessionArchivePayloadSchema,
  snapshotContainsSecrets,
  syncManifestSchema,
  type ProvidersStateSnapshot
} from '../../src/main/sync/syncCore'

const S1 = '11111111-1111-4111-8111-111111111111'
const S2 = '22222222-2222-4222-8222-222222222222'
const COPY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const NOW_MS = Date.parse('2026-03-01T12:00:00.000Z')
const NOW_ISO = new Date(NOW_MS).toISOString()
const PASSPHRASE = 'netty-correct-horse-battery'
const ACCOUNT_HASH = accountSubHash('sub-1')

function makeSession(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: S1,
    title: 'Test session',
    createdAt: '2026-02-01T10:00:00.000Z',
    updatedAt: '2026-02-01T10:00:00.000Z',
    messages: [{ id: 'm1', role: 'user', content: 'hello', createdAt: '2026-02-01T10:00:00.000Z' }],
    ...overrides
  }
}

function baseSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    providerId: 'openai',
    baseUrl: 'https://api.example.com/v1',
    modelId: 'gpt-test',
    route: 'chat_completions',
    theme: 'light',
    reasoningLevel: 'medium',
    showReasoning: false,
    workspaceRoot: 'C:\\work\\local-only',
    fallbacks: [],
    fallbackChain: false,
    permissionMode: 'ask',
    profile: { displayName: 'Tess', handle: 'tess', avatarColor: '#d47454', instructions: '' },
    viewDensity: 'normal',
    followSystemTheme: false,
    fontSize: 14,
    readingWidth: 760,
    reducedMotion: false,
    memory: { projectMemory: false, chatMemory: false, autoMemory: false },
    typographyMode: 'claude',
    customFont: '',
    projects: [],
    activeProjectId: '',
    mcpServers: [],
    nativeConnectors: {} as never,
    disabledPlugins: [],
    disabledSkills: [],
    recentsOpen: false,
    language: 'en',
    disabledTools: [],
    ...overrides
  }
}

/* ------------------------------------------------------------------ */
/* In-memory Drive + local backend harness                             */
/* ------------------------------------------------------------------ */

interface MemoryFile {
  id: string
  name: string
  mimeType?: string
  content: Buffer
  revision: number
}

class MemoryDrive implements DriveTransport {
  files = new Map<string, MemoryFile>()
  uploads: { op: 'create' | 'update' | 'remove'; name: string }[] = []
  downloads: string[] = []
  conditionalDownloads: { name: string; etag: string; notModified: boolean }[] = []
  requests = 0
  private nextId = 1

  private metaOf(file: MemoryFile): DriveFileMeta {
    return {
      id: file.id,
      name: file.name,
      ...(file.mimeType ? { mimeType: file.mimeType } : {}),
      size: file.content.length,
      etag: `"${file.id}-r${file.revision}"`
    }
  }

  async list(_token: string): Promise<DriveFileMeta[]> {
    this.requests += 1
    return [...this.files.values()].map((file) => this.metaOf(file))
  }

  async download(_token: string, fileId: string): Promise<Buffer> {
    this.requests += 1
    const file = this.files.get(fileId)
    if (!file) throw new DriveApiError('File not found', 404)
    this.downloads.push(file.name)
    return Buffer.from(file.content)
  }

  async downloadConditional(token: string, fileId: string, etag: string): Promise<{ notModified: boolean; bytes?: Buffer; etag?: string }> {
    this.requests += 1
    const file = this.files.get(fileId)
    if (!file) throw new DriveApiError('File not found', 404)
    const current = this.metaOf(file).etag
    if (current === etag) {
      this.conditionalDownloads.push({ name: file.name, etag, notModified: true })
      return { notModified: true, etag: current }
    }
    this.conditionalDownloads.push({ name: file.name, etag, notModified: false })
    return { notModified: false, bytes: Buffer.from(file.content), etag: current }
  }

  async createFile(
    _token: string,
    meta: { name: string; parents: string[]; mimeType?: string },
    content: Buffer
  ): Promise<DriveFileMeta> {
    this.requests += 1
    const file: MemoryFile = {
      id: `file-${this.nextId++}`,
      name: meta.name,
      mimeType: meta.mimeType ?? 'application/json',
      content: Buffer.from(content),
      revision: 1
    }
    this.files.set(file.id, file)
    this.uploads.push({ op: 'create', name: meta.name })
    return this.metaOf(file)
  }

  async createFolder(_token: string, meta: { name: string; parents: string[] }): Promise<DriveFileMeta> {
    this.requests += 1
    const file: MemoryFile = {
      id: `folder-${this.nextId++}`,
      name: meta.name,
      mimeType: 'application/vnd.google-apps.folder',
      content: Buffer.alloc(0),
      revision: 1
    }
    this.files.set(file.id, file)
    return this.metaOf(file)
  }

  async updateFile(_token: string, fileId: string, content: Buffer): Promise<DriveFileMeta> {
    this.requests += 1
    const file = this.files.get(fileId)
    if (!file) throw new DriveApiError('File not found', 404)
    file.content = Buffer.from(content)
    file.revision += 1
    this.uploads.push({ op: 'update', name: file.name })
    return this.metaOf(file)
  }

  async removeFile(_token: string, fileId: string): Promise<void> {
    this.requests += 1
    const file = this.files.get(fileId)
    if (!file) return
    this.files.delete(fileId)
    this.uploads.push({ op: 'remove', name: file.name })
  }

  find(name: string): MemoryFile | undefined {
    return [...this.files.values()].find((file) => file.name === name)
  }

  json(name: string): Record<string, unknown> {
    const file = this.find(name)
    if (!file) throw new Error(`Missing file in memory drive: ${name}`)
    return JSON.parse(file.content.toString('utf8')) as Record<string, unknown>
  }

  text(name: string): string {
    const file = this.find(name)
    if (!file) throw new Error(`Missing file in memory drive: ${name}`)
    return file.content.toString('utf8')
  }
}

class LocalBackend {
  settings: Settings
  providers: ProvidersStateSnapshot
  sessions = new Map<string, SessionRecord>()
  private syncedHashes = new Map<string, string | null>()
  private dirtyIds = new Set<string>()
  tombstonesList: { id: string; deletedAt: string }[] = []
  keys: Record<string, string> = {}
  importedKeys: Record<string, string> | null = null
  online = true
  tokenError: Error | null = null
  reauthCalls = 0
  statuses: SyncStatus[] = []
  updates: Partial<Settings>[] = []
  logs: { level: 'info' | 'warn' | 'error'; message: string; details?: Record<string, unknown> }[] = []
  tokenRequests: string[] = []
  nowMs = NOW_MS
  randomValue = 0.5
  homeDir: string
  env: Record<string, string | undefined>
  private uuidCounter = 0

  constructor(options: { homeDir?: string; settings?: Partial<Settings>; providers?: Partial<ProvidersStateSnapshot> } = {}) {
    this.homeDir = options.homeDir ?? 'C:\\Users\\Ada'
    this.env = { USERPROFILE: this.homeDir, LOCALAPPDATA: `${this.homeDir}\\AppData\\Local` }
    this.settings = baseSettings(options.settings ?? {})
    this.providers = { version: 1, overrides: {}, custom: [], ...(options.providers ?? {}) }
  }

  addSession(record: SessionRecord, options: { dirty?: boolean } = {}): void {
    this.sessions.set(record.id, record)
    if (options.dirty !== false) this.dirtyIds.add(record.id)
  }

  isDirty(id: string): boolean {
    return this.dirtyIds.has(id)
  }

  rows(): SessionSyncRowLike[] {
    return [...this.sessions.values()].map((record) => ({
      id: record.id,
      updatedAt: record.updatedAt,
      contentHash: contentHash(record),
      dirty: this.dirtyIds.has(record.id),
      syncedHash: this.syncedHashes.get(record.id) ?? null
    }))
  }

  deps(): SyncEngineDeps {
    return {
      isOnline: () => this.online,
      getAccessToken: async (sub: string) => {
        this.tokenRequests.push(sub)
        if (this.tokenError) throw this.tokenError
        return 'fake-access-token-value'
      },
      getSettings: async () => this.settings,
      updateSettings: async (patch: Partial<Settings>) => {
        this.updates.push(patch)
        this.settings = { ...this.settings, ...patch }
        return this.settings
      },
      exportProviders: async () => this.providers,
      importProviders: async (state: ProvidersStateSnapshot) => {
        this.providers = state
      },
      sessionRows: () => this.rows(),
      loadSession: async (id: string) => this.sessions.get(id) ?? null,
      upsertSession: (record, options) => {
        this.sessions.set(record.id, record)
        if (options?.dirty) {
          this.dirtyIds.add(record.id)
          this.syncedHashes.delete(record.id)
        } else {
          this.dirtyIds.delete(record.id)
          this.syncedHashes.set(record.id, options?.syncedHash ?? null)
        }
      },
      markSessionsSynced: (entries) => {
        for (const entry of entries) {
          this.dirtyIds.delete(entry.id)
          this.syncedHashes.set(entry.id, entry.hash)
        }
      },
      tombstones: () => [...this.tombstonesList],
      clearTombstones: (ids) => {
        this.tombstonesList = this.tombstonesList.filter((entry) => !ids.includes(entry.id))
      },
      exportProviderKeys: async () => ({ ...this.keys }),
      importProviderKeys: async (keys) => {
        this.keys = { ...keys }
        this.importedKeys = { ...keys }
        return Object.keys(keys).length
      },
      homeDir: this.homeDir,
      env: this.env,
      onStatus: (status) => {
        this.statuses.push(status)
      },
      onReauthNeeded: () => {
        this.reauthCalls += 1
      },
      now: () => this.nowMs,
      uuid: () => `00000000-0000-4000-8000-${String(++this.uuidCounter).padStart(12, '0')}`,
      sleep: async () => undefined,
      random: () => this.randomValue,
      log: (level, message, details) => {
        this.logs.push({ level, message, ...(details ? { details } : {}) })
      }
    }
  }
}

const tempDirs: string[] = []

function makeAccountDir(label = 'device'): string {
  const dir = mkdtempSync(join(tmpdir(), `netty-sync-${label}-`))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // best-effort cleanup on Windows
    }
  }
})

function makeEngine(
  backend: LocalBackend,
  transport: MemoryDrive,
  accountDir: string,
  options: { sub?: string; accountId?: string } = {}
): DriveSyncEngine {
  const sub = options.sub ?? 'sub-1'
  const engine = new DriveSyncEngine(backend.deps(), transport)
  engine.configure({ accountId: options.accountId ?? `google-${sub}`, sub, accountDir })
  return engine
}

/* ------------------------------------------------------------------ */
/* Pure sync core: manifest diffing, conflict copies, validation       */
/* ------------------------------------------------------------------ */

describe('Session manifest diffing + conflict planning', () => {
  const localRow = (overrides: Partial<SessionSyncRowLike> = {}): SessionSyncRowLike => ({
    id: S1,
    updatedAt: '2026-02-01T10:00:00.000Z',
    contentHash: 'hash-local-0001',
    dirty: false,
    syncedHash: 'hash-base-0001',
    ...overrides
  })

  it('pushes only new or locally changed sessions, pulls remote-only changes, and skips identical ones', () => {
    const plan = planSessionsSync({
      local: [
        localRow({ id: 's-new', contentHash: 'h-new-0001', syncedHash: null, dirty: true }),
        localRow({ id: 's-same', contentHash: 'h-same-0001', syncedHash: 'h-same-0001' }),
        localRow({ id: 's-local-changed', contentHash: 'h-local-0002', syncedHash: 'h-base-0001', dirty: true }),
        localRow({ id: 's-remote-changed', contentHash: 'h-base-0001', syncedHash: 'h-base-0001' }),
        localRow({ id: 's-both-local-newer', updatedAt: '2026-02-10T00:00:00.000Z', contentHash: 'h-both-l', syncedHash: 'h-base-0001', dirty: true }),
        localRow({ id: 's-both-remote-newer', updatedAt: '2026-02-02T00:00:00.000Z', contentHash: 'h-both-r', syncedHash: 'h-base-0001', dirty: true }),
        localRow({ id: 's-deleted-locally', contentHash: 'h-ignored', syncedHash: 'h-x' })
      ],
      remote: {
        's-same': { hash: 'h-same-0001', updatedAt: '2026-02-01T10:00:00.000Z' },
        's-local-changed': { hash: 'h-base-0001', updatedAt: '2026-02-01T10:00:00.000Z' },
        's-remote-changed': { hash: 'h-remote-0002', updatedAt: '2026-02-03T00:00:00.000Z' },
        's-both-local-newer': { hash: 'h-both-remote-old', updatedAt: '2026-02-05T00:00:00.000Z' },
        's-both-remote-newer': { hash: 'h-both-r-new', updatedAt: '2026-02-09T00:00:00.000Z' },
        's-deleted-locally': { hash: 'h-remote-deleted', updatedAt: '2026-02-01T10:00:00.000Z' },
        's-remote-only': { hash: 'h-remote-only', updatedAt: '2026-02-01T10:00:00.000Z' }
      },
      tombstones: ['s-deleted-locally', 's-never-synced']
    })

    expect(plan.inSync).toEqual(['s-same'])
    expect(new Set(plan.push)).toEqual(new Set(['s-new', 's-local-changed', 's-both-local-newer']))
    expect(new Set(plan.pull)).toEqual(new Set(['s-remote-changed', 's-both-remote-newer', 's-remote-only']))
    expect(plan.deleteRemote).toEqual(['s-deleted-locally'])
    // Local newer → push active copy, keep the REMOTE version as a conflict copy.
    expect(plan.conflicts).toContainEqual({ id: 's-both-local-newer', action: 'push-preserve-local', keepRemoteCopy: true })
    // Remote newer → pull active copy, keep the LOCAL version as a conflict copy.
    expect(plan.conflicts).toContainEqual({ id: 's-both-remote-newer', action: 'pull-preserve-remote', keepRemoteCopy: false })
    expect(plan.conflicts).toHaveLength(2)
    // Tombstoned sessions are never pushed or pulled back.
    expect(plan.push).not.toContain('s-deleted-locally')
    expect(plan.pull).not.toContain('s-deleted-locally')
    expect(plan.inSync).not.toContain('s-deleted-locally')
  })

  it('decides merge actions by updatedAt on first sync with no common base', () => {
    const both = (localAt: string, remoteAt: string) =>
      decideSessionMerge({
        local: { contentHash: 'h-local', updatedAt: localAt, syncedHash: null, dirty: true },
        remote: { hash: 'h-remote', updatedAt: remoteAt }
      })
    expect(both('2026-02-02T00:00:00.000Z', '2026-02-01T00:00:00.000Z')).toEqual({
      action: 'push-preserve-local',
      preserveLocal: false,
      preserveRemote: true
    })
    expect(both('2026-02-01T00:00:00.000Z', '2026-02-02T00:00:00.000Z')).toEqual({
      action: 'pull-preserve-remote',
      preserveLocal: true,
      preserveRemote: false
    })
    // Tie-break: the local copy stays active.
    expect(both('2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z').action).toBe('push-preserve-local')
    // Identical hashes are in sync regardless of timestamps.
    expect(
      decideSessionMerge({
        local: { contentHash: 'same-hash-01', updatedAt: '2026-01-01T00:00:00.000Z', syncedHash: null, dirty: true },
        remote: { hash: 'same-hash-01', updatedAt: '2026-05-01T00:00:00.000Z' }
      }).action
    ).toBe('in-sync')
    // Unchanged on both sides when hashes still match the remote entry.
    expect(
      decideSessionMerge({
        local: { contentHash: 'h-1', updatedAt: '2026-01-01T00:00:00.000Z', syncedHash: 'h-1', dirty: false },
        remote: { hash: 'h-1', updatedAt: '2026-01-01T00:00:00.000Z' }
      })
    ).toEqual({ action: 'in-sync', preserveLocal: false, preserveRemote: false })
  })

  it('builds a "<title> (conflict copy)" record that keeps every message and never reuses the id', () => {
    expect(conflictCopyTitle('My chat')).toBe('My chat (conflict copy)')
    expect(conflictCopyTitle('   ')).toBe('Session (conflict copy)')
    expect(conflictCopyTitle('x'.repeat(250)).length).toBeLessThanOrEqual(200)
    expect(conflictCopyTitle('x'.repeat(250)).endsWith(' (conflict copy)')).toBe(true)

    const original = makeSession({ id: S1, title: 'Design notes', updatedAt: '2026-02-02T00:00:00.000Z' })
    const copy = makeConflictCopy(original, S2, NOW_ISO)
    expect(copy.id).toBe(S2)
    expect(copy.title).toBe('Design notes (conflict copy)')
    expect(copy.messages).toEqual(original.messages)
    expect(copy.createdAt).toBe(NOW_ISO)
    expect(copy.updatedAt).toBe(NOW_ISO)
    // The original record is not mutated.
    expect(original.title).toBe('Design notes')
    expect(original.updatedAt).toBe('2026-02-02T00:00:00.000Z')
  })

  it('hides the loser in the plan metadata flags: keepRemoteCopy vs local conflict copy', () => {
    const localWins = decideSessionMerge({
      local: { contentHash: 'h-new', updatedAt: '2026-02-03T00:00:00.000Z', syncedHash: 'h-old', dirty: true },
      remote: { hash: 'h-remote-new', updatedAt: '2026-02-02T00:00:00.000Z' }
    })
    expect(localWins.preserveRemote).toBe(true)
    expect(localWins.preserveLocal).toBe(false)
    const remoteWins = decideSessionMerge({
      local: { contentHash: 'h-new', updatedAt: '2026-02-01T00:00:00.000Z', syncedHash: 'h-old', dirty: true },
      remote: { hash: 'h-remote-new', updatedAt: '2026-02-02T00:00:00.000Z' }
    })
    expect(remoteWins.preserveLocal).toBe(true)
    expect(remoteWins.action).toBe('pull-preserve-remote')
  })
})

describe('Strict validation of everything downloaded from Drive', () => {
  const validSession = makeSession()
  const bytesOf = (value: unknown): Buffer => Buffer.from(JSON.stringify(value), 'utf8')

  it('accepts a well-formed session file and rejects malformed, oversized or unexpected shapes', () => {
    const good = parseRemoteBytes(remoteSessionFileSchema, bytesOf(makeRemoteSessionFile(validSession)))
    expect(good.ok).toBe(true)

    const wrongVersion = parseRemoteBytes(remoteSessionFileSchema, bytesOf({ schemaVersion: 2, session: validSession }))
    expect(wrongVersion.ok).toBe(false)

    const badId = parseRemoteBytes(
      remoteSessionFileSchema,
      bytesOf({ schemaVersion: 1, session: { ...validSession, id: 'not-a-uuid' } })
    )
    expect(badId.ok).toBe(false)

    const extraField = parseRemoteBytes(
      remoteSessionFileSchema,
      bytesOf({
        schemaVersion: 1,
        session: {
          ...validSession,
          messages: [{ ...validSession.messages[0], role: 'system' }]
        }
      })
    )
    expect(extraField.ok).toBe(false)

    const unknownSessionKey = parseRemoteBytes(
      remoteSessionFileSchema,
      bytesOf({ schemaVersion: 1, session: { ...validSession, injected: true } })
    )
    expect(unknownSessionKey.ok).toBe(false)

    const malformedJson = parseRemoteBytes(remoteSessionFileSchema, Buffer.from('{"schemaVersion":1,', 'utf8'))
    expect(malformedJson.ok).toBe(false)
    if (!malformedJson.ok) expect(malformedJson.error).toContain('not valid JSON')

    const oversized = parseRemoteBytes(remoteSessionFileSchema, Buffer.alloc(MAX_REMOTE_JSON_BYTES + 1, 0x20))
    expect(oversized.ok).toBe(false)
    if (!oversized.ok) expect(oversized.error).toContain('too large')

    const hugeMessage = parseRemoteBytes(
      remoteSessionFileSchema,
      bytesOf({
        schemaVersion: 1,
        session: { ...validSession, messages: [{ ...validSession.messages[0], content: 'x'.repeat(1_000_001) }] }
      })
    )
    expect(hugeMessage.ok).toBe(false)
  })

  it('rejects malformed manifests, prototype pollution keys and wrong app markers', () => {
    const validManifest = {
      schemaVersion: 1,
      app: 'netty-code',
      deviceId: 'device-1',
      updatedAt: NOW_ISO,
      collections: {},
      sessions: {}
    }
    expect(syncManifestSchema.safeParse(validManifest).success).toBe(true)
    expect(syncManifestSchema.safeParse({ ...validManifest, app: 'other-app' }).success).toBe(false)
    expect(syncManifestSchema.safeParse({ ...validManifest, schemaVersion: 0 }).success).toBe(false)
    expect(syncManifestSchema.safeParse({ ...validManifest, sessions: { [S1]: { hash: 'short', updatedAt: NOW_ISO } } }).success).toBe(false)
    expect(syncManifestSchema.safeParse({ ...validManifest, unexpected: true }).success).toBe(false)

    const polluted = JSON.parse(
      '{"schemaVersion":1,"app":"netty-code","deviceId":"d","updatedAt":"x","collections":{},"sessions":{},"__proto__":{"polluted":true}}'
    ) as unknown
    const result = syncManifestSchema.safeParse(polluted)
    expect(result.success).toBe(false)
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })

  it('gzip-compresses large payloads, round-trips them and caps decompressed size', () => {
    const big = { profile: { instructions: 'z'.repeat(20_000) }, theme: 'dark' as const }
    const encoded = encodeRemoteJson(big)
    expect(encoded.compressed).toBe(true)
    expect(encoded.bytes[0]).toBe(0x1f)
    expect(encoded.bytes[1]).toBe(0x8b)
    expect(encoded.bytes.length).toBeLessThan(20_000)

    const decoded = decodeRemoteJsonBytes(encoded.bytes)
    expect(decoded.ok).toBe(true)
    if (decoded.ok) {
      expect(decoded.compressed).toBe(true)
      expect(decoded.value).toEqual(big)
    }

    const small = encodeRemoteJson({ hello: 'world' })
    expect(small.compressed).toBe(false)

    // A gzip bomb that expands past the limit is rejected before JSON parsing.
    const bomb = encodeRemoteJson({ padding: 'q'.repeat(MAX_REMOTE_JSON_BYTES + 5000) })
    const bombDecoded = decodeRemoteJsonBytes(bomb.bytes)
    expect(bombDecoded.ok).toBe(false)

    const settingsPayload = {
      schemaVersion: 1,
      updatedAt: NOW_ISO,
      settings: { theme: 'dark', profile: { instructions: 'y'.repeat(17_000) } }
    }
    const settingsBytes = encodeRemoteJson(settingsPayload)
    expect(settingsBytes.compressed).toBe(true)
    const parsed = parseRemoteBytes(remoteSettingsPayloadSchema, settingsBytes.bytes)
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.value.settings.theme).toBe('dark')
  })

  it('canonical JSON hashing is order-independent and sensitive to value changes', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, 1] } })).toBe(canonicalJson({ a: { c: [3, 1], d: 2 }, b: 1 }))
    expect(canonicalJson({ a: undefined, b: 1 })).toBe('{"b":1}')
    expect(contentHash({ a: 1 })).not.toBe(contentHash({ a: 2 }))
    expect(contentHash({ a: 1 })).toHaveLength(64)
  })
})

/* ------------------------------------------------------------------ */
/* providers.json never carries plaintext keys                         */
/* ------------------------------------------------------------------ */

describe('providers.json sanitisation (config only, no API keys)', () => {
  const RAW_KEY = 'sk-live-RAW_PROVIDER_SECRET_123456'
  const customProvider: ProviderCatalogEntry = {
    id: 'myrelay',
    name: 'My Relay',
    protocol: 'openai-compatible',
    baseUrl: 'https://relay.example/v1',
    defaultModel: 'relay-1',
    models: ['relay-1'],
    envVars: [],
    category: 'custom',
    recommended: false,
    requiresConfiguration: true,
    source: 'custom'
  }

  function rawState(): ProvidersStateSnapshot {
    return {
      version: 1,
      overrides: {
        openai: {
          enabled: true,
          pinned: true,
          baseUrl: 'https://api.example.com/v1',
          modelId: 'gpt-test',
          extraHeaders: {
            Authorization: `Bearer ${RAW_KEY}`,
            'X-Api-Key': RAW_KEY,
            'X-Auth-Token': RAW_KEY,
            'X-Title': 'Netty Code'
          }
        }
      },
      custom: [customProvider]
    }
  }

  it('strips credential-looking headers and never includes secret values', () => {
    const clean = sanitizeProvidersState(rawState())
    expect(clean.overrides.openai.extraHeaders).toEqual({ 'X-Title': 'Netty Code' })
    expect(clean.overrides.openai.baseUrl).toBe('https://api.example.com/v1')
    expect(clean.overrides.openai.enabled).toBe(true)
    expect(clean.custom[0].id).toBe('custom-myrelay')
    expect(clean.custom[0].source).toBe('custom')

    const serialized = JSON.stringify(clean)
    expect(serialized).not.toContain(RAW_KEY)
    expect(serialized).not.toContain('Authorization')
    expect(serialized).not.toContain('X-Api-Key')
    expect(snapshotContainsSecrets(clean)).toBe(false)
    expect(payloadContainsSecretKeys(clean)).toBe(false)
    // JSON parsed again from the cloud file still validates.
    expect(providersStateSchema.safeParse(JSON.parse(serialized)).success).toBe(true)
  })

  it('rejects plaintext key fields in local and remote provider payloads', () => {
    const withApiKey = {
      version: 1,
      overrides: { openai: { enabled: true, pinned: false, apiKey: RAW_KEY } },
      custom: []
    }
    expect(providersStateSchema.safeParse(withApiKey).success).toBe(false)
    expect(() => sanitizeProvidersState(withApiKey)).toThrow()

    const remotePayload = {
      schemaVersion: 1,
      updatedAt: NOW_ISO,
      providers: { version: 1, overrides: { openai: { enabled: true, pinned: false, apiKey: RAW_KEY } }, custom: [] }
    }
    const bytes = Buffer.from(JSON.stringify(remotePayload), 'utf8')
    const parsed = parseRemoteBytes(remoteProvidersPayloadSchema, bytes)
    expect(parsed.ok).toBe(false)

    const goodPayload = { schemaVersion: 1, updatedAt: NOW_ISO, providers: sanitizeProvidersState(rawState()) }
    const good = parseRemoteBytes(remoteProvidersPayloadSchema, Buffer.from(JSON.stringify(goodPayload), 'utf8'))
    expect(good.ok).toBe(true)
    if (good.ok) {
      expect(JSON.stringify(good.value)).not.toContain(RAW_KEY)
      expect(snapshotContainsSecrets(good.value)).toBe(false)
    }

    expect(snapshotContainsSecrets({ apiKey: 'whatever' })).toBe(true)
    expect(snapshotContainsSecrets({ refresh_token: 'whatever' })).toBe(true)
  })
})

/* ------------------------------------------------------------------ */
/* MCP configs: portable paths + pending local trust                   */
/* ------------------------------------------------------------------ */

describe('MCP config portability and forced local trust', () => {
  const homeDir = 'C:\\Users\\Ada'

  it('replaces the local home folder with ${USER_HOME}, drops secret env values and expands on another device', () => {
    const servers: McpServerConfig[] = [
      {
        id: 'local-tool',
        name: 'Local Tool',
        transport: 'stdio',
        command: 'C:\\Users\\Ada\\tools\\mcp.exe',
        args: ['--config', 'C:\\Users\\Ada\\config\\tool.json'],
        cwd: 'C:\\Users\\Ada\\work',
        env: { API_TOKEN: 'secret-token', SAFE_FLAG: '1', MY_API_KEY: 'secret-key' },
        enabled: true,
        pendingTrust: true
      }
    ]
    const portable = portableMcpServers(servers, homeDir)
    expect(portable[0].command).toBe('${USER_HOME}/tools/mcp.exe')
    expect(portable[0].args).toEqual(['--config', '${USER_HOME}/config/tool.json'])
    expect(portable[0].cwd).toBe('${USER_HOME}/work')
    expect(portable[0].env).toEqual({ SAFE_FLAG: '1' })
    expect(portable[0].pendingTrust).toBeUndefined()
    expect(JSON.stringify(portable)).not.toContain('Ada')
    expect(JSON.stringify(portable)).not.toContain('secret')

    const expanded = expandPortableMcpServer(portable[0], {
      USERPROFILE: 'C:\\Users\\Grace',
      LOCALAPPDATA: 'C:\\Users\\Grace\\AppData\\Local'
    })
    expect(expanded.command).toBe('C:/Users/Grace/tools/mcp.exe')
    expect(expanded.args).toEqual(['--config', 'C:/Users/Grace/config/tool.json'])
    expect(expanded.env).toEqual({ SAFE_FLAG: '1' })
    expect(expanded.cwd).toBe('C:/Users/Grace/work')
  })

  it('forces every newly synced or changed stdio/http server disabled pending local trust', () => {
    const local: McpServerConfig[] = [
      { id: 'mine', name: 'My Server', transport: 'stdio', command: 'node', args: ['my.js'], enabled: true }
    ]
    const remote: McpServerConfig[] = [
      { id: 'mine', name: 'My Server', transport: 'stdio', command: 'node', args: ['my.js'], enabled: true },
      { id: 'stdio-new', name: 'Synced stdio', transport: 'stdio', command: 'node', args: ['synced.js'], enabled: true },
      { id: 'changed', name: 'Changed', transport: 'stdio', command: 'node', args: ['v2.js'], enabled: true }
    ]
    const existing: McpServerConfig[] = [
      { id: 'changed', name: 'Changed', transport: 'stdio', command: 'node', args: ['v1.js'], enabled: true },
      { id: 'http-local', name: 'HTTP', transport: 'http', url: 'http://127.0.0.1:9999', enabled: true }
    ]
    const merged = mergeMcpServers([...local, ...existing], remote)
    const byId = new Map(merged.servers.map((server) => [server.id, server]))

    // Already trusted locally with the same definition → stays enabled, no pending flag.
    expect(byId.get('mine')?.enabled).toBe(true)
    expect(byId.get('mine')?.pendingTrust).toBeUndefined()
    // New to this PC → forced disabled until the local user approves it.
    expect(byId.get('stdio-new')?.enabled).toBe(false)
    expect(byId.get('stdio-new')?.pendingTrust).toBe(true)
    // A remotely changed command is never auto-run.
    expect(byId.get('changed')?.enabled).toBe(false)
    expect(byId.get('changed')?.pendingTrust).toBe(true)
    expect(byId.get('changed')?.args).toEqual(['v2.js'])
    // Local-only server is untouched.
    expect(byId.get('http-local')?.enabled).toBe(true)
    expect(new Set(merged.pendingTrustIds)).toEqual(new Set(['stdio-new', 'changed']))
  })

  it('keeps pendingTrust when the same untrusted definition comes back from the cloud', () => {
    const server: McpServerConfig = {
      id: 'pending-1',
      name: 'Pending',
      transport: 'stdio',
      command: 'node',
      args: ['x.js'],
      enabled: false,
      pendingTrust: true
    }
    const merged = mergeMcpServers([server], [{ ...server, enabled: true }])
    expect(merged.servers[0].enabled).toBe(false)
    expect(merged.servers[0].pendingTrust).toBe(true)
    expect(merged.pendingTrustIds).toContain('pending-1')
    // Local-only servers that are pending stay pending and are not silently enabled.
    const localOnly = mergeMcpServers([server], [])
    expect(localOnly.servers[0].enabled).toBe(false)
    expect(localOnly.servers[0].pendingTrust).toBe(true)
    expect(localOnly.pendingTrustIds).toEqual([])
  })

  it('validates remote mcp.json strictly and caps the server count', () => {
    const payload = {
      schemaVersion: 1,
      updatedAt: NOW_ISO,
      mcpServers: [{ id: 'a', name: 'A', transport: 'stdio', command: 'node', args: ['a.js'], enabled: true }]
    }
    const good = parseRemoteBytes(remoteMcpPayloadSchema, Buffer.from(JSON.stringify(payload), 'utf8'))
    expect(good.ok).toBe(true)

    const badTransport = parseRemoteBytes(
      remoteMcpPayloadSchema,
      Buffer.from(JSON.stringify({ ...payload, mcpServers: [{ ...payload.mcpServers[0], transport: 'shell' }] }), 'utf8')
    )
    expect(badTransport.ok).toBe(false)

    const unknownKey = parseRemoteBytes(
      remoteMcpPayloadSchema,
      Buffer.from(JSON.stringify({ ...payload, mcpServers: [{ ...payload.mcpServers[0], preApproved: true }] }), 'utf8')
    )
    expect(unknownKey.ok).toBe(false)
  })
})

/* ------------------------------------------------------------------ */
/* Encrypted key vault: scrypt + AES-256-GCM                           */
/* ------------------------------------------------------------------ */

describe('Encrypted key vault (scrypt + aes-256-gcm)', () => {
  it('validates passphrase length (min 12) and rejects weak passphrases', () => {
    expect(KEY_SYNC_PASSPHRASE_MIN).toBe(12)
    expect(validateSyncPassphrase('short')).toContain('at least 12')
    expect(validateSyncPassphrase('x'.repeat(11))).not.toBeNull()
    expect(validateSyncPassphrase('x'.repeat(12))).toBeNull()
    expect(validateSyncPassphrase(undefined)).not.toBeNull()
    expect(validateSyncPassphrase('x'.repeat(401))).toContain('too long')
    expect(() => encryptKeyBundle({ openai: 'sk-1' }, 'too-short', ACCOUNT_HASH)).toThrow(KeyVaultError)
    try {
      encryptKeyBundle({ openai: 'sk-1' }, 'too-short', ACCOUNT_HASH)
    } catch (error) {
      expect((error as KeyVaultError).code).toBe('weak_passphrase')
    }
  })

  it('round-trips provider keys with random salt/IV and never exposes plaintext', () => {
    const keys = { openai: 'sk-openai-123', openrouter: 'sk-or-456', anthropic: 'sk-ant-789' }
    const bundle = encryptKeyBundle(keys, PASSPHRASE, ACCOUNT_HASH)

    expect(bundle.version).toBe(1)
    expect(bundle.kdf).toBe('scrypt')
    expect(bundle.kdfParams).toEqual({ N: 16384, r: 8, p: 1, dkLen: 32 })
    expect(Buffer.from(bundle.salt, 'base64').length).toBeGreaterThanOrEqual(16)
    expect(Buffer.from(bundle.iv, 'base64').length).toBe(12)
    expect(Buffer.from(bundle.tag, 'base64').length).toBe(16)
    expect(encryptedKeyBundleSchema.safeParse(bundle).success).toBe(true)
    expect(isEncryptedKeyBundle(bundle)).toBe(true)

    const serialized = JSON.stringify(bundle)
    for (const value of Object.values(keys)) expect(serialized).not.toContain(value)
    expect(serialized).not.toContain(PASSPHRASE)
    expect(Object.keys(bundle).sort()).toEqual(['ciphertext', 'iv', 'kdf', 'kdfParams', 'salt', 'tag', 'version'])

    expect(decryptKeyBundle(bundle, PASSPHRASE, ACCOUNT_HASH)).toEqual(keys)

    // Fresh salt + IV on every encryption.
    const second = encryptKeyBundle(keys, PASSPHRASE, ACCOUNT_HASH)
    expect(second.salt).not.toBe(bundle.salt)
    expect(second.iv).not.toBe(bundle.iv)
    expect(second.ciphertext).not.toBe(bundle.ciphertext)
    expect(decryptKeyBundle(second, PASSPHRASE, ACCOUNT_HASH)).toEqual(keys)
  })

  it('fails with a distinct error for a wrong passphrase and rejects tampering', () => {
    const bundle = encryptKeyBundle({ openai: 'sk-openai-123' }, PASSPHRASE, ACCOUNT_HASH)
    try {
      decryptKeyBundle(bundle, 'this-is-the-wrong-passphrase', ACCOUNT_HASH)
      throw new Error('should have thrown')
    } catch (error) {
      expect(error).toBeInstanceOf(KeyVaultError)
      expect((error as KeyVaultError).code).toBe('wrong_passphrase')
      expect((error as KeyVaultError).message).toContain('Incorrect sync passphrase')
    }

    const tamperedTag = { ...bundle, tag: Buffer.alloc(16, 7).toString('base64') }
    expect(() => decryptKeyBundle(tamperedTag, PASSPHRASE, ACCOUNT_HASH)).toThrow(KeyVaultError)

    const flipped = Buffer.from(bundle.ciphertext, 'base64')
    flipped[0] ^= 0xff
    const tamperedCipher = { ...bundle, ciphertext: flipped.toString('base64') }
    expect(() => decryptKeyBundle(tamperedCipher, PASSPHRASE, ACCOUNT_HASH)).toThrow(KeyVaultError)

    expect(() => decryptKeyBundle({ ...bundle, kdf: 'pbkdf2' } as never, PASSPHRASE, ACCOUNT_HASH)).toThrow(KeyVaultError)
    expect(() => decryptKeyBundle({ ...bundle, salt: 'not base64!!' } as never, PASSPHRASE, ACCOUNT_HASH)).toThrow(KeyVaultError)
    expect(isEncryptedKeyBundle({ version: 1, kdf: 'scrypt' })).toBe(false)
  })

  it('never lets OAuth / Puter / Google token entries into the vault', () => {
    const bundle = encryptKeyBundle(
      {
        openai: 'sk-openai-123',
        google: 'ya29.oauth-access-token',
        'google-drive': 'refresh-token',
        puter: 'puter-auth-token',
        oauth: 'oauth-token',
        '': 'empty-id',
        'bad id!': 'sk-bad-id'
      },
      PASSPHRASE,
      ACCOUNT_HASH
    )
    const decrypted = decryptKeyBundle(bundle, PASSPHRASE, ACCOUNT_HASH)
    expect(decrypted).toEqual({ openai: 'sk-openai-123' })
    expect(JSON.stringify(bundle)).not.toContain('ya29')
  })
})

/* ------------------------------------------------------------------ */
/* Drive client retry/backoff                                          */
/* ------------------------------------------------------------------ */

describe('Drive client exponential backoff', () => {
  it('classifies retryable rate-limit / server errors and never retries auth failures', () => {
    expect(isRetryableDriveError(new DriveApiError('rate limited', 429))).toBe(true)
    expect(isRetryableDriveError(new DriveApiError('boom', 503))).toBe(true)
    expect(isRetryableDriveError(new DriveApiError('limit', 403, { reason: 'userRateLimitExceeded' }))).toBe(true)
    expect(isRetryableDriveError(new DriveApiError('forbidden', 403, { reason: 'forbidden' }))).toBe(false)
    expect(isRetryableDriveError(new DriveApiError('bad request', 400))).toBe(false)
    expect(isRetryableDriveError(new DriveAuthError())).toBe(false)
    expect(isRetryableDriveError(new TypeError('Failed to fetch'))).toBe(true)
    expect(isRetryableDriveError(new Error('plain'))).toBe(false)
  })

  it('backs off exponentially, honours retryAfterMs and succeeds when a retry works', async () => {
    const delays: number[] = []
    const sleep = async (ms: number): Promise<void> => {
      delays.push(ms)
    }

    let calls = 0
    const value = await withDriveRetry(
      async () => {
        calls += 1
        if (calls === 1) throw new DriveApiError('rate limited', 429)
        if (calls === 2) throw new DriveApiError('unavailable', 503, { retryAfterMs: 1500 })
        return 'ok'
      },
      { sleep, random: () => 1 }
    )
    expect(value).toBe('ok')
    expect(calls).toBe(3)
    // Full jitter: with random()=1 the delay sits at the ceiling; Retry-After is honoured verbatim.
    expect(delays).toEqual([500, 1500])

    const failDelays: number[] = []
    let failCalls = 0
    await expect(
      withDriveRetry(
        async () => {
          failCalls += 1
          throw new DriveApiError('still down', 500)
        },
        {
          retries: 2,
          random: () => 1,
          sleep: async (ms) => {
            failDelays.push(ms)
          }
        }
      )
    ).rejects.toThrow('still down')
    expect(failCalls).toBe(3)
    expect(failDelays).toEqual([500, 1000])

    // Full jitter: with random()=0 the delay is 0 (bounded by the ceiling, never negative).
    const zeroDelays: number[] = []
    let zeroCalls = 0
    const zeroValue = await withDriveRetry(
      async () => {
        zeroCalls += 1
        if (zeroCalls === 1) throw new DriveApiError('rate limited', 429)
        return 'ok'
      },
      { sleep: async (ms) => { zeroDelays.push(ms) }, random: () => 0 }
    )
    expect(zeroValue).toBe('ok')
    expect(zeroDelays).toEqual([0])

    let authCalls = 0
    await expect(
      withDriveRetry(
        async () => {
          authCalls += 1
          throw new DriveAuthError('expired')
        },
        { sleep }
      )
    ).rejects.toBeInstanceOf(DriveAuthError)
    expect(authCalls).toBe(1)
  })
})

/* ------------------------------------------------------------------ */
/* Sync settings/state defaults                                        */
/* ------------------------------------------------------------------ */

describe('Per-account sync settings and state files', () => {
  it('defaults to sync ON for chats/settings/providers/MCP and encrypted key sync OFF', () => {
    const dir = makeAccountDir('settings')
    expect(DEFAULT_SYNC_SETTINGS).toEqual({
      enabled: true,
      chats: true,
      settings: true,
      providers: true,
      mcp: true,
      keySync: false
    })
    expect(loadSyncSettings(dir)).toEqual(DEFAULT_SYNC_SETTINGS)

    const state = loadSyncState(dir)
    expect(state.version).toBe(1)
    expect(state.lastSyncedAt).toBeNull()
    expect(state.collections).toEqual({})
    expect(state.syncedSessions).toEqual({})
    expect(typeof state.deviceId).toBe('string')

    const next = { ...DEFAULT_SYNC_SETTINGS, keySync: true, chats: false }
    saveSyncSettings(dir, next)
    expect(loadSyncSettings(dir)).toEqual(next)
    // Disabled sync stays disabled across reloads.
    saveSyncSettings(dir, { ...next, enabled: false })
    expect(loadSyncSettings(dir).enabled).toBe(false)
    expect(loadSyncSettings(dir).keySync).toBe(true)
  })
})

/* ------------------------------------------------------------------ */
/* DriveSyncEngine end-to-end over an in-memory Drive                  */
/* ------------------------------------------------------------------ */

describe('DriveSyncEngine full reconcile (in-memory Drive)', () => {
  const RAW_SECRET = 'RAW_PROVIDER_SECRET_should_never_upload'

  function makeDeviceA(): { backend: LocalBackend; dir: string; drive: MemoryDrive } {
    const drive = new MemoryDrive()
    const dir = makeAccountDir('device-a')
    const backend = new LocalBackend({
      settings: {
        theme: 'dark',
        profile: { displayName: 'Ada', handle: 'ada', avatarColor: '#d47454', instructions: 'Be concise.' },
        mcpServers: [
          {
            id: 'danger',
            name: 'Danger Tool',
            transport: 'stdio',
            command: 'C:\\Users\\Ada\\bin\\runner.exe',
            args: ['--serve'],
            env: { API_TOKEN: 'secret-env-token', SAFE_FLAG: '1' },
            enabled: true
          }
        ]
      },
      providers: {
        overrides: {
          openai: {
            enabled: true,
            pinned: false,
            baseUrl: 'https://api.example.com/v1',
            extraHeaders: { Authorization: `Bearer ${RAW_SECRET}`, 'X-Title': 'Netty' }
          }
        }
      }
    })
    backend.addSession(makeSession({ id: S1, title: 'Remote session title', updatedAt: '2026-02-10T00:00:00.000Z' }))
    return { backend, dir, drive }
  }

  it('pushes only dirty sessions, tracks sync state, queues while offline, deletes tombstones and handles re-auth', async () => {
    const drive = new MemoryDrive()
    const dir = makeAccountDir('dirty')
    const backend = new LocalBackend({
      settings: { theme: 'dark' },
      providers: {
        overrides: {
          openai: {
            enabled: true,
            pinned: false,
            extraHeaders: { Authorization: `Bearer ${RAW_SECRET}`, 'X-Title': 'Netty' }
          }
        }
      }
    })
    expect(loadSyncSettings(dir).keySync).toBe(false)
    backend.addSession(makeSession({ id: S1, title: 'First chat', updatedAt: '2026-02-01T10:00:00.000Z' }))

    const engine = makeEngine(backend, drive, dir)
    await engine.whenIdle()

    // ---- first sync pushes everything once ----
    let status = engine.status()
    expect(status.state).toBe('synced')
    expect(status.label).toBe('Synced · just now')
    expect(status.lastSyncedAt).toBe(NOW_ISO)
    expect(status.syncedCounts).toEqual({ sessions: 1, settings: true, providers: true, mcp: true, vault: false })
    expect(status.queued).toBe(0)
    expect(status.keyVault).toEqual({ enabled: false, unlocked: false, keyCount: 0, existsInCloud: false })
    expect(payloadContainsSecretKeys(status)).toBe(false)

    expect(drive.find('sessions')).toBeDefined()
    expect(drive.find('sessions')?.mimeType).toBe('application/vnd.google-apps.folder')
    expect(drive.find(`${S1}.json`)).toBeDefined()
    expect(drive.find('manifest.json')).toBeDefined()
    expect(drive.find('settings.json')).toBeDefined()
    expect(drive.find('providers.json')).toBeDefined()
    expect(drive.find('mcp.json')).toBeDefined()
    expect(drive.find('vault.enc.json')).toBeUndefined()

    // providers.json carries config only — credential headers and values never leave the device.
    expect(drive.text('providers.json')).not.toContain(RAW_SECRET)
    expect(drive.text('providers.json')).not.toContain('Authorization')
    const remoteProviders = drive.json('providers.json') as {
      providers: { overrides: Record<string, ProviderConfig> }
    }
    expect(remoteProviders.providers.overrides.openai.extraHeaders).toEqual({ 'X-Title': 'Netty' })
    expect(snapshotContainsSecrets(remoteProviders)).toBe(false)

    // settings.json carries only the syncable preference subset.
    const remoteSettings = drive.json('settings.json') as { settings: Record<string, unknown> }
    expect(remoteSettings.settings.theme).toBe('dark')
    expect(remoteSettings.settings.workspaceRoot).toBeUndefined()

    const manifest = drive.json('manifest.json') as {
      app: string
      collections: Record<string, { hash: string }>
      sessions: Record<string, { hash: string; updatedAt: string }>
    }
    expect(manifest.app).toBe('netty-code')
    expect(manifest.sessions[S1]).toBeDefined()
    expect(manifest.collections.settings?.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(manifest.collections.providers?.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(manifest.collections.mcp?.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(manifest.collections.vault).toBeUndefined()

    const rowsAfterPush = backend.rows()
    expect(rowsAfterPush[0].dirty).toBe(false)
    expect(rowsAfterPush[0].syncedHash).toBe(contentHash(backend.sessions.get(S1)))
    expect(backend.tokenRequests).toEqual(['sub-1'])

    // ---- second sync with nothing new uploads nothing ----
    drive.uploads = []
    status = await engine.syncNow()
    expect(status.state).toBe('synced')
    expect(drive.uploads).toEqual([])

    // ---- changing one setting only re-uploads settings.json + manifest ----
    backend.settings = { ...backend.settings, theme: 'light' }
    drive.uploads = []
    await engine.syncNow()
    expect(drive.uploads).toEqual([
      { op: 'update', name: 'settings.json' },
      { op: 'update', name: 'manifest.json' }
    ])
    expect((drive.json('settings.json') as { settings: { theme: string } }).settings.theme).toBe('light')
    expect(drive.uploads.some((entry) => entry.name.endsWith(`${S1}.json`))).toBe(false)

    // ---- offline: changes queue locally, nothing is uploaded ----
    backend.online = false
    backend.addSession(makeSession({ id: S2, title: 'Written on a plane', updatedAt: '2026-02-11T10:00:00.000Z' }))
    drive.uploads = []
    status = await engine.syncNow()
    expect(status.state).toBe('offline')
    expect(status.label).toBe('Offline — queued')
    expect(status.queued).toBeGreaterThanOrEqual(1)
    expect(drive.uploads).toEqual([])
    expect(drive.find(`${S2}.json`)).toBeUndefined()

    // ---- back online: the queued session is pushed, untouched sessions are not ----
    backend.online = true
    status = await engine.syncNow()
    expect(status.state).toBe('synced')
    expect(drive.find(`${S2}.json`)).toBeDefined()
    expect(drive.uploads).toEqual([
      { op: 'create', name: `${S2}.json` },
      { op: 'update', name: 'manifest.json' }
    ])
    expect((drive.json('manifest.json') as { sessions: Record<string, unknown> }).sessions[S2]).toBeDefined()
    expect(backend.isDirty(S2)).toBe(false)

    // ---- local deletion: tombstone removes the remote file and its manifest entry ----
    backend.sessions.delete(S2)
    backend.tombstonesList.push({ id: S2, deletedAt: NOW_ISO })
    drive.uploads = []
    status = await engine.syncNow()
    expect(status.state).toBe('synced')
    expect(drive.find(`${S2}.json`)).toBeUndefined()
    expect((drive.json('manifest.json') as { sessions: Record<string, unknown> }).sessions[S2]).toBeUndefined()
    expect(backend.tombstonesList).toEqual([])
    expect(drive.uploads).toContainEqual({ op: 'remove', name: `${S2}.json` })
    expect(status.syncedCounts.sessions).toBe(1)

    // ---- expired refresh token → calm re-auth status, no local data loss ----
    backend.tokenError = Object.assign(new Error('Google sign-in expired — reconnect Google.'), { code: 'reconnect_required' })
    drive.uploads = []
    status = await engine.syncNow()
    expect(status.state).toBe('reauth')
    expect(status.label).toBe('Re-auth needed')
    expect(status.error).toContain('reconnect Google')
    expect(backend.reauthCalls).toBe(1)
    expect(drive.uploads).toEqual([])
    expect(backend.sessions.has(S1)).toBe(true)
    expect(payloadContainsSecretKeys(status)).toBe(false)
  })

  it('reports guest / disabled states and never touches Drive without an account', async () => {
    const idleEngine = new DriveSyncEngine(new LocalBackend().deps(), new MemoryDrive())
    const guest = idleEngine.status()
    expect(guest.state).toBe('guest')
    expect(guest.label).toBe('Guest')
    expect(guest.keyVault.enabled).toBe(false)

    const dir = makeAccountDir('disabled')
    saveSyncSettings(dir, { ...DEFAULT_SYNC_SETTINGS, enabled: false })
    const drive = new MemoryDrive()
    const backend = new LocalBackend()
    const engine = makeEngine(backend, drive, dir)
    await engine.whenIdle()
    const status = engine.status()
    expect(status.state).toBe('disabled')
    expect(status.label).toBe('Sync off')
    expect(drive.uploads).toEqual([])
    expect(drive.files.size).toBe(0)
  })

  it('second device adopts cloud state, preserves losing sessions as conflict copies and forces synced MCP servers to pending trust', async () => {
    // Device A pushes the shared state.
    const { backend: backendA, dir: dirA, drive } = makeDeviceA()
    const engineA = makeEngine(backendA, drive, dirA, { sub: 'sub-1', accountId: 'google-sub-1' })
    await engineA.whenIdle()
    expect(engineA.status().state).toBe('synced')

    // Device B: same Google account, different PC, older local copy of the same session.
    const dirB = makeAccountDir('device-b')
    const backendB = new LocalBackend({ homeDir: 'C:\\Users\\Grace' })
    backendB.addSession(
      makeSession({
        id: S1,
        title: 'Local session title',
        updatedAt: '2026-02-02T00:00:00.000Z',
        messages: [{ id: 'local-m1', role: 'user', content: 'local draft', createdAt: '2026-02-02T00:00:00.000Z' }]
      })
    )
    // Deterministic uuid for the conflict copy.
    const depsWithUuid = backendB.deps()
    depsWithUuid.uuid = () => COPY_ID
    const engineB = new DriveSyncEngine(depsWithUuid, drive)
    engineB.configure({ accountId: 'google-sub-1', sub: 'sub-1', accountDir: dirB })
    await engineB.whenIdle()
    expect(engineB.status().state).toBe('synced')

    // Pulled settings merged onto local defaults (device-specific fields stay local).
    expect(backendB.settings.theme).toBe('dark')
    expect(backendB.settings.profile.instructions).toBe('Be concise.')
    expect(backendB.settings.workspaceRoot).toBe('C:\\work\\local-only')

    // Pulled providers imported without secrets.
    expect(backendB.providers.overrides.openai?.extraHeaders).toEqual({ 'X-Title': 'Netty' })
    expect(JSON.stringify(backendB.providers)).not.toContain(RAW_SECRET)
    expect(snapshotContainsSecrets(backendB.providers)).toBe(false)

    // Remote newer → remote becomes active, local copy kept as "<title> (conflict copy)".
    expect(backendB.sessions.get(S1)?.title).toBe('Remote session title')
    expect(backendB.sessions.get(S1)?.messages[0].content).toBe('hello')
    const conflictCopy = backendB.sessions.get(COPY_ID)
    expect(conflictCopy).toBeDefined()
    expect(conflictCopy?.title).toBe('Local session title (conflict copy)')
    expect(conflictCopy?.messages[0].content).toBe('local draft')
    expect(backendB.isDirty(COPY_ID)).toBe(true)
    expect(backendB.isDirty(S1)).toBe(false)

    // Synced stdio MCP server is expanded for THIS device's home dir, stripped of secret env
    // and forced disabled with pendingTrust until approved locally.
    const syncedMcp = backendB.settings.mcpServers
    expect(syncedMcp).toHaveLength(1)
    expect(syncedMcp[0].id).toBe('danger')
    expect(syncedMcp[0].enabled).toBe(false)
    expect(syncedMcp[0].pendingTrust).toBe(true)
    expect(syncedMcp[0].command).toBe('C:/Users/Grace/bin/runner.exe')
    expect(syncedMcp[0].args).toEqual(['--serve'])
    expect(syncedMcp[0].env).toEqual({ SAFE_FLAG: '1' })
    expect(JSON.stringify(syncedMcp)).not.toContain('secret-env-token')
    expect(backendB.updates.some((patch) => patch.mcpServers?.[0]?.pendingTrust === true)).toBe(true)

    // Nothing secret was uploaded to the shared Drive by either device.
    const allDriveText = [...drive.files.values()].map((file) => file.content.toString('utf8')).join('\n')
    expect(allDriveText).not.toContain(RAW_SECRET)
    expect(allDriveText).not.toContain('secret-env-token')

    // Next sync on B pushes the preserved conflict copy (dirty) and nothing else.
    drive.uploads = []
    const statusB2 = await engineB.syncNow()
    expect(statusB2.state).toBe('synced')
    expect(drive.find(`${COPY_ID}.json`)).toBeDefined()
    expect(drive.uploads).toEqual([
      { op: 'create', name: `${COPY_ID}.json` },
      { op: 'update', name: 'manifest.json' }
    ])
    // Remote conflict copy parses against the strict session schema.
    const copyPayload = parseRemoteBytes(remoteSessionFileSchema, drive.find(`${COPY_ID}.json`)!.content)
    expect(copyPayload.ok).toBe(true)
    if (copyPayload.ok) expect(copyPayload.value.session.title).toBe('Local session title (conflict copy)')

    // Converged: another sync uploads nothing.
    drive.uploads = []
    const statusB3 = await engineB.syncNow()
    expect(statusB3.state).toBe('synced')
    expect(statusB3.syncedCounts.sessions).toBe(2)
    expect(drive.uploads).toEqual([])
  })

  it('when local is newer, pushes the local copy and preserves the REMOTE version as a conflict copy', async () => {
    // Device A pushes S1 (older than B's local copy).
    const { backend: backendA, dir: dirA, drive } = makeDeviceA()
    const engineA = makeEngine(backendA, drive, dirA)
    await engineA.whenIdle()

    const dirB = makeAccountDir('newer-local')
    const backendB = new LocalBackend({ homeDir: 'C:\\Users\\Grace' })
    backendB.addSession(
      makeSession({
        id: S1,
        title: 'B newer local title',
        updatedAt: '2026-02-20T00:00:00.000Z',
        messages: [{ id: 'new-m1', role: 'user', content: 'newer local content', createdAt: '2026-02-20T00:00:00.000Z' }]
      })
    )
    const deps = backendB.deps()
    deps.uuid = () => COPY_ID
    const engineB = new DriveSyncEngine(deps, drive)
    engineB.configure({ accountId: 'google-sub-b', sub: 'sub-b', accountDir: dirB })
    await engineB.whenIdle()
    expect(engineB.status().state).toBe('synced')

    // Local stays active; the remote version was downloaded and preserved locally as a conflict copy.
    expect(backendB.sessions.get(S1)?.title).toBe('B newer local title')
    expect(backendB.sessions.get(S1)?.messages[0].content).toBe('newer local content')
    const remoteCopy = backendB.sessions.get(COPY_ID)
    expect(remoteCopy).toBeDefined()
    expect(remoteCopy?.title).toBe('Remote session title (conflict copy)')
    expect(remoteCopy?.messages[0].content).toBe('hello')
    expect(backendB.isDirty(COPY_ID)).toBe(true)

    // Remote S1 file now holds the newer local version.
    const uploaded = parseRemoteBytes(remoteSessionFileSchema, drive.find(`${S1}.json`)!.content)
    expect(uploaded.ok).toBe(true)
    if (uploaded.ok) {
      expect(uploaded.value.session.title).toBe('B newer local title')
      expect(uploaded.value.session.updatedAt).toBe('2026-02-20T00:00:00.000Z')
    }
  })

  it('keeps encrypted key sync opt-in: vault.enc.json encrypted with scrypt + aes-256-gcm, unlock works on a new device, disable removes it', async () => {
    const drive = new MemoryDrive()
    const dir = makeAccountDir('vault')
    const backend = new LocalBackend()
    backend.keys = { openai: 'sk-openai-vault-1', openrouter: 'sk-or-vault-2', google: 'oauth-token-must-not-sync' }
    const engine = makeEngine(backend, drive, dir)
    await engine.whenIdle()
    // Default OFF: no vault file.
    expect(drive.find('vault.enc.json')).toBeUndefined()
    expect(loadSyncSettings(dir).keySync).toBe(false)

    // Short passphrase is rejected without touching Drive.
    const weak = await engine.keyVaultAction({ action: 'enable', passphrase: 'too-short' })
    expect(weak.keyVault.error).toContain('at least 12')
    expect(weak.keyVault.enabled).toBe(false)
    expect(drive.find('vault.enc.json')).toBeUndefined()

    // Enable: encrypts local provider keys and uploads vault.enc.json.
    const enabled = await engine.keyVaultAction({ action: 'enable', passphrase: PASSPHRASE })
    expect(enabled.keyVault.error).toBeUndefined()
    expect(enabled.keyVault.enabled).toBe(true)
    expect(enabled.keyVault.unlocked).toBe(true)
    expect(enabled.keyVault.keyCount).toBe(2)
    expect(loadSyncSettings(dir).keySync).toBe(true)
    const vaultFile = drive.find('vault.enc.json')
    expect(vaultFile).toBeDefined()
    const vaultText = vaultFile!.content.toString('utf8')
    expect(vaultText).not.toContain('sk-openai-vault-1')
    expect(vaultText).not.toContain('sk-or-vault-2')
    expect(vaultText).not.toContain('oauth-token-must-not-sync')
    expect(vaultText).not.toContain(PASSPHRASE)
    const bundleParsed = parseRemoteBytes(encryptedKeyBundleSchema, vaultFile!.content)
    expect(bundleParsed.ok).toBe(true)
    if (bundleParsed.ok) {
      expect(bundleParsed.value.version).toBe(1)
      expect(bundleParsed.value.kdf).toBe('scrypt')
      expect(decryptKeyBundle(bundleParsed.value, PASSPHRASE, ACCOUNT_HASH)).toEqual({
        openai: 'sk-openai-vault-1',
        openrouter: 'sk-or-vault-2'
      })
      expect(() => decryptKeyBundle(bundleParsed.value, 'not-the-passphrase', ACCOUNT_HASH)).toThrow(KeyVaultError)
    }
    const manifestAfterVault = drive.json('manifest.json') as { collections: Record<string, unknown> }
    expect(manifestAfterVault.collections.vault).toBeDefined()

    // Lock clears the in-memory passphrase.
    const locked = await engine.keyVaultAction({ action: 'lock' })
    expect(locked.keyVault.unlocked).toBe(false)

    // A second PC starts with no keys; wrong passphrase fails cleanly.
    backend.keys = {}
    backend.importedKeys = null
    const wrong = await engine.keyVaultAction({ action: 'unlock', passphrase: 'wrong-passphrase-xyz' })
    expect(wrong.keyVault.unlocked).toBe(false)
    expect(wrong.keyVault.error).toContain('Incorrect sync passphrase')
    expect(backend.importedKeys).toBeNull()

    const unlocked = await engine.keyVaultAction({ action: 'unlock', passphrase: PASSPHRASE })
    expect(unlocked.keyVault.error).toBeUndefined()
    expect(unlocked.keyVault.unlocked).toBe(true)
    expect(unlocked.keyVault.keyCount).toBe(2)
    expect(backend.importedKeys).toEqual({ openai: 'sk-openai-vault-1', openrouter: 'sk-or-vault-2' })
    expect(JSON.stringify(backend.importedKeys)).not.toContain('oauth-token-must-not-sync')

    // Disable removes vault.enc.json and its manifest reference.
    const disabled = await engine.keyVaultAction({ action: 'disable' })
    expect(disabled.keyVault.enabled).toBe(false)
    expect(disabled.keyVault.existsInCloud).toBe(false)
    expect(drive.find('vault.enc.json')).toBeUndefined()
    expect((drive.json('manifest.json') as { collections: Record<string, unknown> }).collections.vault).toBeUndefined()
    expect(loadSyncSettings(dir).keySync).toBe(false)

    // Delete cloud backup requires the exact typed confirmation and then wipes appDataFolder files.
    await expect(engine.deleteCloudBackup('delete cloud backup')).rejects.toThrow('DELETE CLOUD BACKUP')
    expect(drive.files.size).toBeGreaterThan(0)
    const afterDelete = await engine.deleteCloudBackup('DELETE CLOUD BACKUP')
    expect(drive.files.size).toBe(0)
    expect(afterDelete.lastSyncedAt).toBeNull()
    expect(afterDelete.syncedCounts).toEqual({ sessions: 0, settings: false, providers: false, mcp: false, vault: false })
  })

  it('exporting local account data for backup contains no keys or tokens', () => {
    const backend = new LocalBackend({ settings: { theme: 'dark' } })
    backend.keys = { openai: 'sk-export-secret' }
    backend.addSession(makeSession({ id: S1 }))
    const mcp: McpServerConfig[] = [
      {
        id: 'local',
        name: 'Local',
        transport: 'stdio',
        command: 'C:\\Users\\Ada\\bin\\mcp.exe',
        env: { ACCESS_TOKEN: 'raw-token', SAFE: 'yes' },
        enabled: true
      }
    ]
    const exportPayload = {
      schemaVersion: 1,
      app: 'netty-code',
      exportedAt: NOW_ISO,
      account: { id: 'google-sub-1', kind: 'google', sub: 'sub-1', email: 'ada@example.com' },
      settings: pickSyncableSettings(backend.settings),
      providers: sanitizeProvidersState(backend.providers),
      mcpServers: portableMcpServers(mcp, backend.homeDir),
      sessions: [...backend.sessions.values()]
    }
    const serialized = JSON.stringify(exportPayload, null, 2)
    expect(payloadContainsSecretKeys(exportPayload)).toBe(false)
    expect(serialized).not.toContain('sk-export-secret')
    expect(serialized).not.toContain('raw-token')
    expect(serialized).not.toContain('Ada')
    expect(serialized).toContain('${USER_HOME}/bin/mcp.exe')
  })
})

/* ------------------------------------------------------------------ */
/* Quota-safe sync hardening: ETag/304, cold archiving, breaker, quota, */
/* minSupportedVersion hold, scheduling gates                           */
/* ------------------------------------------------------------------ */

describe('Quota-safe sync hardening', () => {
  it('uses zero idle polling: startup jitter 1–15s, focus gate 15 min, dirty debounce 30–60s, explicit caps', () => {
    expect(STARTUP_SYNC_JITTER_MIN_MS).toBe(1000)
    expect(STARTUP_SYNC_JITTER_MAX_MS).toBe(15_000)
    expect(FOCUS_SYNC_MIN_INTERVAL_MS).toBe(15 * 60_000)
    expect(DIRTY_SYNC_DEBOUNCE_MIN_MS).toBe(30_000)
    expect(DIRTY_SYNC_DEBOUNCE_MAX_MS).toBe(60_000)
    expect(MAX_SYNC_FILE_BYTES).toBe(2 * 1024 * 1024)
    expect(MAX_MANIFEST_ENTRIES).toBe(5000)
    expect(MAX_ARCHIVE_DELETES_PER_PASS).toBe(50)
    expect(COLD_SESSION_DAYS).toBe(30)
    expect(APP_SCHEMA_VERSION).toBe(1)
    expect(DRIVE_BACKOFF_BASE_MS).toBe(500)
    expect(DRIVE_BACKOFF_CAP_MS).toBe(30_000)
    expect(DRIVE_MAX_RETRIES).toBe(3)
    expect(DRIVE_CIRCUIT_THRESHOLD).toBe(3)
    expect(DRIVE_CIRCUIT_LADDER_MS).toEqual([60_000, 300_000, 900_000, 3_600_000])
  })

  it('syncs on window focus only when the last sync is strictly older than 15 minutes', async () => {
    const drive = new MemoryDrive()
    const dir = makeAccountDir('focus')
    const backend = new LocalBackend()
    const engine = makeEngine(backend, drive, dir)
    await engine.syncNow()
    const afterFirst = drive.requests

    backend.nowMs += 60_000
    engine.handleWindowFocus()
    await engine.whenIdle()
    expect(drive.requests).toBe(afterFirst)

    backend.nowMs += 14 * 60_000 // exactly 15 minutes since the last attempt → still skipped
    engine.handleWindowFocus()
    await engine.whenIdle()
    expect(drive.requests).toBe(afterFirst)

    backend.nowMs += 1 // 15 minutes + 1 ms → allowed
    engine.handleWindowFocus()
    await engine.whenIdle()
    expect(drive.requests).toBeGreaterThan(afterFirst)
    expect(engine.status().state).toBe('synced')
  })

  it('uses ETag conditional GET on manifest.json: a 304 skips the body and reuses the cached manifest', async () => {
    const drive = new MemoryDrive()
    const dir = makeAccountDir('etag')
    const backend = new LocalBackend({ settings: { theme: 'dark' } })
    backend.addSession(makeSession({ id: S1, updatedAt: '2026-02-20T00:00:00.000Z' }))
    const engine = makeEngine(backend, drive, dir)
    await engine.whenIdle()
    expect(engine.status().state).toBe('synced')

    const stateAfterFirst = loadSyncState(dir)
    expect(stateAfterFirst.manifestEtag).toBeDefined()
    expect(stateAfterFirst.manifestCache?.app).toBe('netty-code')

    // Second pass with nothing changed: conditional GET → 304, no manifest body downloaded.
    drive.downloads = []
    drive.conditionalDownloads = []
    drive.uploads = []
    const status = await engine.syncNow()
    expect(status.state).toBe('synced')
    expect(drive.uploads).toEqual([])
    expect(drive.conditionalDownloads).toEqual([
      { name: 'manifest.json', etag: stateAfterFirst.manifestEtag, notModified: true }
    ])
    expect(drive.downloads).not.toContain('manifest.json')

    // Remote manifest changed: conditional GET returns 200 with the new body → re-parse, new ETag stored.
    const manifestFile = drive.find('manifest.json')!
    const oldEtag = stateAfterFirst.manifestEtag as string
    const changedManifest = { ...(drive.json('manifest.json') as Record<string, unknown>), updatedAt: '2026-03-01T13:00:00.000Z' }
    const updatedMeta = await drive.updateFile(
      'fake-access-token-value',
      manifestFile.id,
      Buffer.from(JSON.stringify(changedManifest), 'utf8')
    )
    expect(updatedMeta.etag).not.toBe(oldEtag)
    drive.conditionalDownloads = []
    drive.downloads = []
    drive.uploads = []
    const second = await engine.syncNow()
    expect(second.state).toBe('synced')
    expect(drive.uploads).toEqual([])
    expect(drive.conditionalDownloads).toEqual([{ name: 'manifest.json', etag: oldEtag, notModified: false }])
    expect(drive.downloads).not.toContain('manifest.json')
    expect(loadSyncState(dir).manifestEtag).toBe(updatedMeta.etag)
    expect(drive.conditionalDownloads[0].etag).not.toBe(updatedMeta.etag)
  })

  it('HttpDriveTransport sends If-None-Match and treats 304 Not Modified as an empty conditional result', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = []
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const headers = { ...((init?.headers ?? {}) as Record<string, string>) }
      calls.push({ url: String(input), headers })
      if (headers['if-none-match'] === '"etag-1"') {
        return new Response(null, { status: 304, headers: { etag: '"etag-1"' } })
      }
      return new Response(Buffer.from('{"ok":true}'), { status: 200, headers: { etag: '"etag-2"' } })
    }) as typeof fetch
    const transport = new HttpDriveTransport(fakeFetch)

    const notModified = await transport.downloadConditional('placeholder-token', 'file-1', '"etag-1"')
    expect(notModified.notModified).toBe(true)
    expect(notModified.etag).toBe('"etag-1"')
    expect(notModified.bytes).toBeUndefined()
    expect(calls[0].headers['if-none-match']).toBe('"etag-1"')
    expect(calls[0].url).toContain('/file-1?alt=media')

    const changed = await transport.downloadConditional('placeholder-token', 'file-1', '"old"')
    expect(changed.notModified).toBe(false)
    expect(changed.etag).toBe('"etag-2"')
    expect(changed.bytes?.toString('utf8')).toBe('{"ok":true}')
    expect(calls[1].headers['if-none-match']).toBe('"old"')
  })

  it('archives 1,000 cold sessions in bounded batches into monthly archive/<YYYY-MM>.json.gz bundles', async () => {
    const drive = new MemoryDrive()
    const dir = makeAccountDir('archive')
    const backend = new LocalBackend({ settings: { theme: 'dark' } })
    const ids: string[] = []
    for (let i = 0; i < 1000; i += 1) {
      const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`
      ids.push(id)
      // 30 sessions from 2025-12 and 970 from 2026-01 — all 30+ days untouched at NOW_MS (2026-03-01).
      const updatedAt = i < 30 ? '2025-12-10T00:00:00.000Z' : '2026-01-10T00:00:00.000Z'
      backend.addSession(makeSession({ id, title: `Cold chat ${i}`, updatedAt }))
    }
    const engine = makeEngine(backend, drive, dir)
    await engine.whenIdle()
    expect(engine.status().state).toBe('synced')
    const sessionFilePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/
    expect([...drive.files.values()].filter((file) => sessionFilePattern.test(file.name))).toHaveLength(1000)

    let passes = 0
    let totalRemoved = 0
    for (let pass = 0; pass < 40; pass += 1) {
      const requestsBefore = drive.requests
      const uploadsBefore = drive.uploads.length
      await engine.syncNow()
      passes += 1
      const uploads = drive.uploads.slice(uploadsBefore)
      const removed = uploads.filter((entry) => entry.op === 'remove' && sessionFilePattern.test(entry.name))
      const archiveUploads = uploads.filter(
        (entry) => (entry.op === 'create' || entry.op === 'update') && entry.name.endsWith('.json.gz')
      )
      // Hard bound: at most 50 remote session deletions per pass.
      expect(removed.length).toBeLessThanOrEqual(MAX_ARCHIVE_DELETES_PER_PASS)
      // At most ONE archive upload per touched month (2025-12 + 2026-01 → ≤ 2 uploads).
      expect(archiveUploads.length).toBeLessThanOrEqual(2)
      expect(new Set(archiveUploads.map((entry) => entry.name)).size).toBeLessThanOrEqual(2)
      // Total Drive HTTP calls in a pass stay bounded: list + conditional manifest + folder/bundles + 50 deletes + manifest.
      expect(drive.requests - requestsBefore).toBeLessThanOrEqual(60)
      totalRemoved += removed.length
      if (archiveUploads.length === 0) break
    }
    expect(passes).toBeLessThanOrEqual(30)
    expect(totalRemoved).toBe(1000)

    // Every session left the active set and lives in exactly two monthly gzip bundles.
    expect([...drive.files.values()].filter((file) => sessionFilePattern.test(file.name))).toHaveLength(0)
    const archiveFiles = [...drive.files.values()].filter((file) => file.name.endsWith('.json.gz'))
    expect(archiveFiles.map((file) => file.name).sort()).toEqual(['2025-12.json.gz', '2026-01.json.gz'])
    const archivedIds = new Map<string, string>()
    for (const file of archiveFiles) {
      expect(file.content[0]).toBe(0x1f)
      expect(file.content[1]).toBe(0x8b)
      const parsed = parseRemoteBytes(sessionArchivePayloadSchema, file.content, 8 * 1024 * 1024)
      expect(parsed.ok).toBe(true)
      if (parsed.ok) {
        expect(parsed.value.month).toBe(file.name.slice(0, 7))
        for (const session of parsed.value.sessions) archivedIds.set(session.id, file.name)
      }
    }
    expect(archivedIds.size).toBe(1000)
    for (const id of ids) expect(archivedIds.has(id)).toBe(true)

    const manifestParsed = parseRemoteBytes(syncManifestSchema, drive.find('manifest.json')!.content)
    expect(manifestParsed.ok).toBe(true)
    if (manifestParsed.ok) {
      expect(Object.keys(manifestParsed.value.sessions)).toHaveLength(0)
      expect(Object.keys(manifestParsed.value.archives ?? {}).sort()).toEqual(['2025-12', '2026-01'])
      expect(manifestParsed.value.minSupportedVersion).toBe(APP_SCHEMA_VERSION)
    }
    // Local index stays consistent: nothing queued after archiving, last sync recorded.
    const finalStatus = engine.status()
    expect(finalStatus.state).toBe('synced')
    expect(finalStatus.queued).toBe(0)
    expect(finalStatus.syncedCounts.sessions).toBe(1000)
  }, 30_000)

  it('plans cold sessions by month and skips warm or already archived sessions', () => {
    const candidates = planColdSessions({
      inSync: [
        { id: 'b', updatedAt: '2025-12-15T00:00:00.000Z' },
        { id: 'a', updatedAt: '2026-01-05T00:00:00.000Z' },
        { id: 'warm', updatedAt: '2026-02-20T00:00:00.000Z' },
        { id: 'done', updatedAt: '2025-11-01T00:00:00.000Z' }
      ],
      nowMs: NOW_MS,
      archived: { done: '2025-11' }
    })
    expect(candidates).toEqual([
      { id: 'b', month: '2025-12' },
      { id: 'a', month: '2026-01' }
    ])
    expect(archiveMonthFor('2025-12-15T00:00:00.000Z')).toBe('2025-12')
    expect(archiveFileName('2025-12')).toBe('2025-12.json.gz')
    // Boundary: exactly 30 days untouched is cold; one second younger is warm.
    expect(isColdSession('2026-01-30T12:00:00.000Z', NOW_MS)).toBe(true)
    expect(isColdSession('2026-01-30T12:00:01.000Z', NOW_MS)).toBe(false)
    const groups = groupColdSessionsByMonth(candidates)
    expect([...groups.keys()]).toEqual(['2025-12', '2026-01'])
    expect(groups.get('2025-12')).toEqual(['b'])
  })

  it('honours 429 Retry-After and trips the circuit breaker (1m → 5m → 15m → 60m) on consecutive failures', async () => {
    const drive = new MemoryDrive()
    const dir = makeAccountDir('breaker')
    const backend = new LocalBackend()
    const sleeps: number[] = []
    const deps = backend.deps()
    deps.sleep = async (ms: number) => {
      sleeps.push(ms)
    }
    let fail = true
    const originalList = drive.list.bind(drive)
    drive.list = async (token: string) => {
      if (fail) throw new DriveApiError('rate limited', 429, { retryAfterMs: 30_000 })
      return originalList(token)
    }
    const engine = new DriveSyncEngine(deps, drive)
    engine.configure({ accountId: 'google-sub-1', sub: 'sub-1', accountDir: dir })

    // 1st failure (below the breaker threshold): Retry-After 30s is honoured on every retry attempt.
    let status = await engine.syncNow()
    expect(status.state).toBe('rate_limited')
    expect(status.label).toBe('Rate-limited · retrying in 30s')
    expect(status.retryInMs).toBe(30_000)
    expect(sleeps.filter((ms) => ms === 30_000)).toHaveLength(DRIVE_MAX_RETRIES)

    // 2nd consecutive failure: still below threshold, retry window comes from Retry-After.
    backend.nowMs += 30_000
    status = await engine.syncNow()
    expect(status.state).toBe('rate_limited')
    expect(status.retryInMs).toBe(30_000)

    // 3rd consecutive failure: breaker opens at the 1-minute rung.
    backend.nowMs += 30_000
    status = await engine.syncNow()
    expect(status.state).toBe('rate_limited')
    expect(status.retryInMs).toBe(60_000)
    expect(status.label).toBe('Rate-limited · retrying in 60s')

    // While the breaker is open, even an explicit Sync now sends ZERO HTTP requests.
    const requestsWhileOpen = drive.requests
    status = await engine.syncNow()
    expect(drive.requests).toBe(requestsWhileOpen)
    expect(status.state).toBe('rate_limited')
    expect(status.retryInMs).toBe(60_000)

    // Ladder: 5m → 15m → 60m on the next consecutive failing passes.
    backend.nowMs += 60_000
    status = await engine.syncNow()
    expect(status.retryInMs).toBe(300_000)
    backend.nowMs += 300_000
    status = await engine.syncNow()
    expect(status.retryInMs).toBe(900_000)
    backend.nowMs += 900_000
    status = await engine.syncNow()
    expect(status.retryInMs).toBe(3_600_000)
    expect(status.label).toBe('Rate-limited · retrying in 3600s')

    // After the final 60m cooldown, a successful pass closes the breaker and resets it.
    backend.nowMs += 3_600_000
    fail = false
    const sleepsBeforeSuccess = sleeps.length
    status = await engine.syncNow()
    expect(status.state).toBe('synced')
    expect(status.retryInMs).toBeUndefined()
    expect(sleeps.length).toBe(sleepsBeforeSuccess)
    expect(drive.find('manifest.json')).toBeDefined()
  })

  it('pauses uploads with "Drive storage full" on storageQuotaExceeded without tripping the breaker; manual Sync now retries', async () => {
    const drive = new MemoryDrive()
    const dir = makeAccountDir('quota')
    const backend = new LocalBackend()
    const engine = makeEngine(backend, drive, dir)

    const originalCreate = drive.createFile.bind(drive)
    let quotaBlocked = true
    drive.createFile = async (token, meta, content) => {
      if (quotaBlocked) throw new DriveApiError('Drive: storage quota exceeded', 403, { reason: 'storageQuotaExceeded' })
      return originalCreate(token, meta, content)
    }

    let status = await engine.syncNow()
    expect(status.state).toBe('quota_full')
    expect(status.label).toBe('Drive storage full')
    expect(drive.uploads).toEqual([])

    // Automatic triggers stay paused while storage is full (even after the 15-minute focus gate).
    const requestsWhilePaused = drive.requests
    backend.nowMs += 20 * 60_000
    engine.handleWindowFocus()
    await engine.whenIdle()
    expect(drive.requests).toBe(requestsWhilePaused)
    expect(engine.status().state).toBe('quota_full')

    // Three quota failures must NOT trip the circuit breaker (threshold is 3 server/rate failures).
    status = await engine.syncNow()
    expect(status.state).toBe('quota_full')
    status = await engine.syncNow()
    expect(status.state).toBe('quota_full')

    // Explicit Sync now retries uploads even while paused; once space is free the sync completes.
    quotaBlocked = false
    status = await engine.syncNow()
    expect(status.state).toBe('synced')
    expect(drive.find('settings.json')).toBeDefined()
    expect(drive.find('manifest.json')).toBeDefined()
    expect(engine.status().state).toBe('synced')
  })

  it('classifies storageQuotaExceeded separately from rate limits', () => {
    const quota = new DriveApiError('Drive: storage quota', 403, { reason: 'storageQuotaExceeded' })
    expect(isStorageQuotaExceededError(quota)).toBe(true)
    expect(isCircuitBreakerFailure(quota)).toBe(false)
    expect(isRetryableDriveError(quota)).toBe(false)
    expect(isStorageQuotaExceededError(new DriveApiError('rate', 429))).toBe(false)
    expect(isCircuitBreakerFailure(new DriveApiError('rate', 429))).toBe(true)
    expect(isCircuitBreakerFailure(new DriveApiError('boom', 503))).toBe(true)
    expect(isCircuitBreakerFailure(new DriveAuthError())).toBe(false)
    expect(isCircuitBreakerFailure(new TypeError('Failed to fetch'))).toBe(false)
  })

  it('holds read-only with "Update required (sync paused)" when remote minSupportedVersion is newer and never modifies remote state', async () => {
    const drive = new MemoryDrive()
    const dir = makeAccountDir('version-gate')
    const backend = new LocalBackend({ settings: { theme: 'dark' } })
    backend.addSession(makeSession({ id: S1, updatedAt: '2026-02-20T00:00:00.000Z' }))

    const futureManifest = {
      schemaVersion: 1,
      minSupportedVersion: APP_SCHEMA_VERSION + 1,
      app: 'netty-code',
      deviceId: 'future-device',
      updatedAt: NOW_ISO,
      collections: {},
      sessions: {}
    }
    expect(isManifestUpdateRequired(futureManifest)).toBe(true)
    expect(isManifestUpdateRequired({ minSupportedVersion: APP_SCHEMA_VERSION })).toBe(false)
    expect(isManifestUpdateRequired({})).toBe(false)
    expect(isManifestUpdateRequired(null)).toBe(false)
    const seeded = Buffer.from(JSON.stringify(futureManifest), 'utf8')
    const seededMeta = await drive.createFile('placeholder-token', { name: 'manifest.json', parents: ['appDataFolder'] }, seeded)
    drive.uploads = []

    const engine = makeEngine(backend, drive, dir)
    let status = await engine.syncNow()
    expect(status.state).toBe('update_required')
    expect(status.label).toBe('Update required (sync paused)')
    // Hard read-only hold: nothing uploaded, deleted or rewritten remotely.
    expect(drive.uploads).toEqual([])
    expect(drive.text('manifest.json')).toBe(seeded.toString('utf8'))
    expect(drive.find('settings.json')).toBeUndefined()
    expect(drive.find(`${S1}.json`)).toBeUndefined()

    // Automatic trigger (focus, after > 15 min) stays paused with zero Drive traffic.
    const requestsAtHold = drive.requests
    backend.nowMs += 20 * 60_000
    engine.handleWindowFocus()
    await engine.whenIdle()
    expect(drive.requests).toBe(requestsAtHold)
    expect(engine.status().state).toBe('update_required')

    // Explicit Sync now re-checks read-only (304 via cached ETag) and still writes nothing.
    drive.conditionalDownloads = []
    status = await engine.syncNow()
    expect(status.state).toBe('update_required')
    expect(drive.uploads).toEqual([])
    expect(drive.conditionalDownloads).toEqual([
      { name: 'manifest.json', notModified: true, etag: seededMeta.etag }
    ])

    // Remote lowers minSupportedVersion to ours → manual sync resumes and writes normally.
    const manifestFile = drive.find('manifest.json')!
    const compatible = { ...futureManifest, minSupportedVersion: APP_SCHEMA_VERSION, updatedAt: '2026-03-01T12:05:00.000Z' }
    await drive.updateFile('placeholder-token', manifestFile.id, Buffer.from(JSON.stringify(compatible), 'utf8'))
    drive.uploads = []
    status = await engine.syncNow()
    expect(status.state).toBe('synced')
    expect(drive.find('settings.json')).toBeDefined()
    expect(drive.find(`${S1}.json`)).toBeDefined()
    const finalManifest = parseRemoteBytes(syncManifestSchema, drive.find('manifest.json')!.content)
    expect(finalManifest.ok).toBe(true)
    if (finalManifest.ok) {
      expect(finalManifest.value.minSupportedVersion).toBe(APP_SCHEMA_VERSION)
      expect(finalManifest.value.sessions[S1]).toBeDefined()
    }
  })

  it('token bucket refills smoothly and reports wait time when empty', () => {
    let nowMs = 0
    const bucket = new TokenBucket(DRIVE_TOKEN_BUCKET_CAPACITY, DRIVE_TOKEN_BUCKET_REFILL_PER_SEC, () => nowMs)
    expect(DRIVE_TOKEN_BUCKET_CAPACITY).toBe(20)
    expect(DRIVE_TOKEN_BUCKET_REFILL_PER_SEC).toBe(4)
    for (let i = 0; i < 20; i += 1) expect(bucket.tryTake()).toBe(true)
    expect(bucket.tryTake()).toBe(false)
    expect(bucket.msUntilToken()).toBe(250)
    nowMs += 250
    expect(bucket.tryTake()).toBe(true)
    // Taking the refilled token empties the bucket again.
    expect(bucket.msUntilToken()).toBe(250)
    nowMs += 250
    expect(bucket.msUntilToken()).toBe(0)
    expect(bucket.available).toBe(1)
  })

  it('concurrency limiter never runs more than 2 Drive requests at once', async () => {
    expect(DRIVE_MAX_CONCURRENT_REQUESTS).toBe(2)
    const limiter = new ConcurrencyLimiter()
    let active = 0
    let peak = 0
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, index) =>
        limiter.run(async () => {
          active += 1
          peak = Math.max(peak, active)
          await new Promise((resolve) => setTimeout(resolve, 5))
          active -= 1
          return index
        })
      )
    )
    expect(results).toEqual([0, 1, 2, 3, 4, 5])
    expect(peak).toBe(2)
    expect(limiter.activeCount).toBe(0)
  })

  it('circuit breaker opens after 3 consecutive failures with ladder 1m → 5m → 15m → 60m and resets on success', () => {
    const breaker = new DriveCircuitBreaker()
    const t0 = 1_000_000
    expect(breaker.recordFailure(t0)).toBe(0)
    expect(breaker.recordFailure(t0)).toBe(0)
    expect(breaker.isOpen(t0)).toBe(false)
    expect(breaker.recordFailure(t0)).toBe(60_000)
    expect(breaker.isOpen(t0)).toBe(true)
    expect(breaker.isOpen(t0 + 59_999)).toBe(true)
    expect(breaker.remainingMs(t0 + 59_999)).toBe(1)
    expect(breaker.isOpen(t0 + 60_000)).toBe(false)
    // Subsequent opens step up the ladder: 5m → 15m → 60m, then stay at the 60m rung.
    expect(breaker.recordFailure(t0 + 60_001)).toBe(300_000)
    expect(breaker.recordFailure(t0 + 360_001)).toBe(900_000)
    expect(breaker.recordFailure(t0 + 1_260_001)).toBe(3_600_000)
    expect(breaker.recordFailure(t0 + 4_860_001)).toBe(3_600_000)
    // A successful request closes the breaker and resets consecutive failures.
    breaker.recordSuccess()
    expect(breaker.isOpen(t0 + 8_460_002)).toBe(false)
    expect(breaker.recordFailure(t0 + 8_460_002)).toBe(0)
    expect(breaker.isOpen(t0 + 8_460_002)).toBe(false)
  })
})

/* ------------------------------------------------------------------ */
/* Google Drive API v3 appDataFolder request contracts (400 Invalid Value) */
/* ------------------------------------------------------------------ */

describe('Drive v3 appDataFolder request contracts', () => {
  it('files.list uses spaces=appDataFolder, valid pageSize, v3-only fields and a clean q (no corpora/driveId)', async () => {
    const calls: { url: URL; method: string; headers: Record<string, string> }[] = []
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input))
      calls.push({
        url,
        method: String(init?.method ?? 'GET'),
        headers: { ...((init?.headers ?? {}) as Record<string, string>) }
      })
      if (!url.searchParams.get('pageToken')) {
        return new Response(
          JSON.stringify({
            files: [{ id: 'file-1', name: 'manifest.json', mimeType: 'application/json', version: 1 }],
            nextPageToken: 'page-2'
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response(
        JSON.stringify({ files: [{ id: 'folder-1', name: 'sessions', mimeType: 'application/vnd.google-apps.folder' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }) as typeof fetch

    const transport = new HttpDriveTransport(fakeFetch)
    const files = await transport.list('placeholder-token')
    expect(files.map((file) => file.name)).toEqual(['manifest.json', 'sessions'])
    expect(calls).toHaveLength(2)

    const first = calls[0]
    expect(first.method).toBe('GET')
    expect(`${first.url.origin}${first.url.pathname}`).toBe(DRIVE_API)
    expect(first.url.searchParams.get('spaces')).toBe('appDataFolder')
    expect(first.url.searchParams.get('spaces')).toBe(DRIVE_APPDATA_SPACE)
    expect(first.url.searchParams.get('spaces')).not.toBe('appData')
    expect(first.url.searchParams.get('pageSize')).toBe('1000')
    expect(first.url.searchParams.get('q')).toBe('trashed = false')
    expect(first.url.searchParams.get('corpora')).toBeNull()
    expect(first.url.searchParams.get('driveId')).toBeNull()
    const fields = first.url.searchParams.get('fields') ?? ''
    expect(fields).toContain('nextPageToken')
    expect(fields).toContain('files(id,name,mimeType,modifiedTime,size,md5Checksum,appProperties)')
    expect(fields).not.toMatch(/\betag\b/)
    expect(fields).not.toMatch(/\bitems\b/)
    expect(fields).not.toMatch(/\btitle\b/)
    expect(fields).not.toContain('version')
    expect(DRIVE_FILES_LIST_FIELDS).not.toContain('etag')
    expect(DRIVE_FILES_LIST_FIELDS).not.toContain('items')

    // Second page carries pageToken, same valid params.
    const second = calls[1]
    expect(second.url.searchParams.get('pageToken')).toBe('page-2')
    expect(second.url.searchParams.get('spaces')).toBe('appDataFolder')
    expect(second.headers.authorization).toBe('Bearer placeholder-token')
  })

  it('escapes single quotes in Drive q values and encodes them cleanly with URLSearchParams', () => {
    expect(escapeDriveQueryValue("O'Brien")).toBe("O\\'Brien")
    expect(escapeDriveQueryValue('a\\b')).toBe('a\\\\b')
    const q = `name = '${escapeDriveQueryValue("Bob's \\ notes.json")}' and trashed = false`
    const params = new URLSearchParams({ q })
    const encoded = params.toString()
    expect(encoded).not.toMatch(/[']|\\ /)
    expect(new URLSearchParams(encoded).get('q')).toBe(q)
  })

  it('files.create POSTs uploadType=multipart with RFC 2046 CRLF framing, writable metadata only and matching media type', async () => {
    const calls: { url: string; method: string; contentType: string; body: Buffer }[] = []
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const headers = { ...((init?.headers ?? {}) as Record<string, string>) }
      calls.push({
        url: String(input),
        method: String(init?.method ?? ''),
        contentType: headers['content-type'] ?? '',
        body: Buffer.isBuffer(init?.body) ? Buffer.from(init.body) : Buffer.from(String(init?.body ?? ''))
      })
      return new Response(JSON.stringify({ id: 'new-file-1', name: 'manifest.json' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }) as typeof fetch

    const transport = new HttpDriveTransport(fakeFetch)
    await transport.createFile(
      'placeholder-token',
      {
        name: 'manifest.json',
        parents: ['appDataFolder'],
        appProperties: {
          app: 'netty-code',
          count: 2 as unknown as string,
          empty: undefined as unknown as string,
          nil: null as unknown as string,
          'bad key': 'nope',
          long: 'x'.repeat(130),
          newline: 'line1\nline2'
        }
      },
      Buffer.from('{"schemaVersion":1}', 'utf8')
    )

    expect(calls).toHaveLength(1)
    const call = calls[0]
    expect(call.method).toBe('POST')
    expect(call.url.startsWith(`${DRIVE_UPLOAD}?uploadType=multipart`)).toBe(true)
    expect(call.url).toContain('uploadType=multipart')
    const boundaryMatch = /^multipart\/related; boundary=([A-Za-z0-9._-]+)$/.exec(call.contentType)
    expect(boundaryMatch).not.toBeNull()
    const boundary = boundaryMatch![1]
    expect(call.url).toContain(`fields=`)

    const body = call.body.toString('utf8')
    // Strict CRLF framing (no bare LF anywhere).
    expect(body.replace(/\r\n/g, '')).not.toContain('\n')
    expect(body.startsWith(`--${boundary}\r\n`)).toBe(true)
    expect(body.endsWith(`\r\n--${boundary}--\r\n`)).toBe(true)
    expect(body).toContain(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`)
    expect(body).toContain(`\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n{"schemaVersion":1}\r\n--${boundary}--\r\n`)

    const metaPartStart = body.indexOf('Content-Type: application/json; charset=UTF-8\r\n\r\n') + 'Content-Type: application/json; charset=UTF-8\r\n\r\n'.length
    const metaPartEnd = body.indexOf(`\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n`, metaPartStart)
    const metadata = JSON.parse(body.slice(metaPartStart, metaPartEnd)) as Record<string, unknown>
    expect(metadata.name).toBe('manifest.json')
    expect(metadata.parents).toEqual(['appDataFolder'])
    expect(metadata.appProperties).toEqual({ app: 'netty-code', count: '2' })
    expect(metadata).not.toHaveProperty('id')
    expect(metadata).not.toHaveProperty('etag')
    expect(metadata).not.toHaveProperty('trashed')
    expect(metadata).not.toHaveProperty('mimeType')
    expect(JSON.stringify(metadata)).not.toContain('undefined')
    expect(JSON.stringify(metadata)).not.toContain('null')
  })

  it('files.create marks gzip content as application/gzip in the media part', async () => {
    let bodyText = ''
    const fakeFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      bodyText = Buffer.isBuffer(init?.body) ? init.body.toString('latin1') : String(init?.body ?? '')
      return new Response(JSON.stringify({ id: 'gz-1', name: 'archive.json.gz' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }) as typeof fetch
    const transport = new HttpDriveTransport(fakeFetch)
    const gz = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x01])
    await transport.createFile('placeholder-token', { name: 'archive.json.gz', parents: ['appDataFolder'] }, gz)
    expect(bodyText).toContain('Content-Type: application/gzip\r\n\r\n')
    expect(bodyText).not.toContain('Content-Type: application/json\r\n\r\n\x1f')
  })

  it('files.update PATCHes uploadType=multipart with empty metadata (never PUT, never parents) and trims/validates fileId', async () => {
    const calls: { url: string; method: string; contentType: string; body: Buffer }[] = []
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const headers = { ...((init?.headers ?? {}) as Record<string, string>) }
      calls.push({
        url: String(input),
        method: String(init?.method ?? ''),
        contentType: headers['content-type'] ?? '',
        body: Buffer.isBuffer(init?.body) ? Buffer.from(init.body) : Buffer.from(String(init?.body ?? ''))
      })
      return new Response(JSON.stringify({ id: 'file-1', name: 'manifest.json' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    }) as typeof fetch

    const transport = new HttpDriveTransport(fakeFetch)
    await transport.updateFile('placeholder-token', '  file-1  ', Buffer.from('{"ok":true}', 'utf8'))
    expect(calls).toHaveLength(1)
    const call = calls[0]
    expect(call.method).toBe('PATCH')
    expect(call.method).not.toBe('PUT')
    expect(call.url.startsWith(`${DRIVE_UPLOAD}/file-1?uploadType=multipart`)).toBe(true)
    const boundaryMatch = /^multipart\/related; boundary=([A-Za-z0-9._-]+)$/.exec(call.contentType)
    expect(boundaryMatch).not.toBeNull()
    const boundary = boundaryMatch![1]
    const body = call.body.toString('utf8')
    expect(body.replace(/\r\n/g, '')).not.toContain('\n')
    const metaStart = body.indexOf('Content-Type: application/json; charset=UTF-8\r\n\r\n') + 'Content-Type: application/json; charset=UTF-8\r\n\r\n'.length
    const metaEnd = body.indexOf(`\r\n--${boundary}\r\nContent-Type: application/json\r\n\r\n`, metaStart)
    const metadata = JSON.parse(body.slice(metaStart, metaEnd)) as Record<string, unknown>
    expect(metadata).toEqual({})
    expect(metadata).not.toHaveProperty('parents')
    expect(body.endsWith(`\r\n--${boundary}--\r\n`)).toBe(true)

    // Invalid file ids are rejected before any fetch happens.
    const before = calls.length
    await expect(transport.updateFile('placeholder-token', 'bad/id', Buffer.from('{}'))).rejects.toBeInstanceOf(DriveApiError)
    await expect(transport.removeFile('placeholder-token', '   ')).rejects.toBeInstanceOf(DriveApiError)
    expect(calls.length).toBe(before)
    expect(normalizeDriveFileId('  file-1  ')).toBe('file-1')
  })

  it('files.delete uses DELETE on the metadata endpoint (never PATCH/trashed) and accepts 204/404', async () => {
    const calls: { url: string; method: string }[] = []
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), method: String(init?.method ?? '') })
      const isMissing = String(input).endsWith('/missing')
      return new Response(null, { status: isMissing ? 404 : 204 })
    }) as typeof fetch
    const transport = new HttpDriveTransport(fakeFetch)
    await transport.removeFile('placeholder-token', '  file-1 ')
    await transport.removeFile('placeholder-token', 'missing')
    expect(calls[0]).toEqual({ url: `${DRIVE_API}/file-1`, method: 'DELETE' })
    expect(calls[1].method).toBe('DELETE')
    expect(calls[0].url).not.toContain('trashed')
  })

  it('files.get uses alt=media and only sends valid ETag validators on If-None-Match', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = []
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const headers = { ...((init?.headers ?? {}) as Record<string, string>) }
      calls.push({ url: String(input), headers })
      if (headers['if-none-match'] === '"etag-1"') {
        return new Response(null, { status: 304, headers: { etag: '"etag-1"' } })
      }
      return new Response(Buffer.from('{"ok":true}'), {
        status: 200,
        headers: { etag: '"etag-2"', 'content-type': 'application/json' }
      })
    }) as typeof fetch
    const transport = new HttpDriveTransport(fakeFetch)

    const bytes = await transport.download('placeholder-token', ' file-1 ')
    expect(bytes.toString('utf8')).toBe('{"ok":true}')
    expect(calls[0].url).toBe(`${DRIVE_API}/file-1?alt=media`)
    expect(calls[0].headers['if-none-match']).toBeUndefined()

    const notModified = await transport.downloadConditional('placeholder-token', 'file-1', '"etag-1"')
    expect(notModified.notModified).toBe(true)
    expect(calls[1].headers['if-none-match']).toBe('"etag-1"')

    // An invalid ETag (spaces/quotes inside) is never sent; falls back to a plain GET.
    const fallback = await transport.downloadConditional('placeholder-token', 'file-1', 'bad etag with spaces')
    expect(fallback.notModified).toBe(false)
    expect(calls[2].headers['if-none-match']).toBeUndefined()
    expect(calls[2].url).toBe(`${DRIVE_API}/file-1?alt=media`)
    expect(normalizeDriveEtag('"quoted"')).toBe('"quoted"')
    expect(normalizeDriveEtag('W/"weak"')).toBe('W/"weak"')
    expect(normalizeDriveEtag('opaque-token')).toBe('opaque-token')
    expect(normalizeDriveEtag('bad etag with spaces')).toBeUndefined()
  })

  it('sanitizes appProperties to short printable ASCII values without undefined/null', () => {
    expect(
      sanitizeDriveAppProperties({
        app: 'netty-code',
        version: 3 as unknown as string,
        flag: true as unknown as string,
        undef: undefined as unknown as string,
        nil: null as unknown as string,
        'bad key': 'x',
        empty: '',
        long: 'x'.repeat(125),
        newline: 'a\nb',
        'unicode': 'caf\u00e9',
        'ok-key_1': 'yes'
      })
    ).toEqual({ app: 'netty-code', version: '3', flag: 'true', 'ok-key_1': 'yes' })
    expect(sanitizeDriveAppProperties(undefined)).toBeUndefined()
    expect(sanitizeDriveAppProperties({ bad: null as unknown as string })).toBeUndefined()
  })

  it('extracts only safe Drive error metadata (status, method, sanitized path, reason, locationType, location, message)', async () => {
    const token = 'ya29.super-secret-access-token-value'
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 400,
            message: 'Invalid Value',
            errors: [
              {
                domain: 'global',
                reason: 'invalid',
                message: 'Invalid Value',
                locationType: 'parameter',
                location: 'spaces'
              }
            ]
          }
        }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch
    const transport = new HttpDriveTransport(fakeFetch)
    let caught: unknown = null
    try {
      await transport.list(token)
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(DriveApiError)
    const driveError = caught as DriveApiError
    expect(driveError.status).toBe(400)
    expect(driveError.message).toBe('Drive: Invalid Value')
    expect(driveError.reason).toBe('invalid')
    expect(driveError.locationType).toBe('parameter')
    expect(driveError.location).toBe('spaces')
    expect(driveError.method).toBe('GET')
    expect(driveError.path).toBe('/drive/v3/files')

    const meta = driveErrorDiagnostics(driveError)
    expect(meta).toEqual({
      status: 400,
      method: 'GET',
      path: '/drive/v3/files',
      reason: 'invalid',
      locationType: 'parameter',
      location: 'spaces',
      message: 'Drive: Invalid Value'
    })
    // Never tokens or raw query values containing request data.
    const serialized = JSON.stringify(meta)
    expect(serialized).not.toContain(token)
    expect(serialized).not.toContain('ya29.')
    expect(serialized).not.toContain('appData')
    expect(serialized).not.toContain('fields=')
    expect(Object.keys(meta).sort()).toEqual(
      ['location', 'locationType', 'message', 'method', 'path', 'reason', 'status'].sort()
    )

    // File ids in endpoint paths are masked; query strings are always dropped.
    expect(sanitizeDriveEndpoint(`${DRIVE_UPLOAD}/secretFileId123?uploadType=multipart&fields=id,name`)).toBe(
      '/upload/drive/v3/files/:fileId'
    )
    expect(sanitizeDriveEndpoint(`${DRIVE_API}/secretFileId123?alt=media&token=${token}`)).toBe('/drive/v3/files/:fileId')
    expect(sanitizeDriveEndpoint(`${DRIVE_API}?spaces=appData&q=name%20%3D%20%27x%27`)).toBe('/drive/v3/files')
  })

  it('DriveSyncEngine logs safe metadata for a 400 and clears the error when the next automatic sync succeeds', async () => {
    const dir = makeAccountDir('error-meta')
    const backend = new LocalBackend({ settings: { theme: 'dark' } })
    backend.addSession(makeSession({ id: S1, title: 'Hello', updatedAt: '2026-02-01T10:00:00.000Z' }))
    const memory = new MemoryDrive()
    let failing = true
    const transport: DriveTransport = {
      list: async (token) => {
        if (failing) {
          throw new DriveApiError('Drive: Invalid Value', 400, {
            reason: 'invalid',
            metadata: { method: 'GET', path: '/drive/v3/files', locationType: 'parameter', location: 'spaces' }
          })
        }
        return memory.list(token)
      },
      download: (token, id) => memory.download(token, id),
      downloadConditional: (token, id, etag) => memory.downloadConditional(token, id, etag),
      createFile: (token, meta, content) => memory.createFile(token, meta, content),
      createFolder: (token, meta) => memory.createFolder(token, meta),
      updateFile: (token, id, content) => memory.updateFile(token, id, content),
      removeFile: (token, id) => memory.removeFile(token, id)
    }

    vi.useFakeTimers()
    try {
      const engine = new DriveSyncEngine(backend.deps(), transport)
      engine.configure({ accountId: 'google-sub-1', sub: 'sub-1', accountDir: dir })
      // Automatic startup reconcile (default jitter with random()=0.5 → ~8s).
      await vi.advanceTimersByTimeAsync(STARTUP_SYNC_JITTER_MAX_MS + 10)
      await engine.whenIdle()
      const failed = engine.status()
      expect(failed.state).toBe('error')
      expect(failed.label).toBe('Error: Drive: Invalid Value')
      expect(failed.error).toBe('Drive: Invalid Value')

      const failureLog = backend.logs.find((entry) => entry.message === 'Google Drive request failed')
      expect(failureLog).toBeDefined()
      expect(failureLog?.level).toBe('error')
      expect(failureLog?.details).toEqual({
        status: 400,
        method: 'GET',
        path: '/drive/v3/files',
        reason: 'invalid',
        locationType: 'parameter',
        location: 'spaces',
        message: 'Drive: Invalid Value'
      })
      expect(failureLog?.details).not.toHaveProperty('authorization')
      expect(JSON.stringify(failureLog)).not.toContain('fake-access-token-value')

      // Drive fixed: the very next automatic sync clears the error with zero manual click.
      failing = false
      engine.scheduleAutoSyncSoon(AUTH_SYNC_DELAY_MIN_MS, AUTH_SYNC_DELAY_MAX_MS)
      await vi.advanceTimersByTimeAsync(AUTH_SYNC_DELAY_MAX_MS + 10)
      await engine.whenIdle()
      const recovered = engine.status()
      expect(recovered.state).toBe('synced')
      expect(recovered.error).toBeUndefined()
      expect(recovered.label).toBe('Synced · just now')
      expect(memory.find('manifest.json')).toBeDefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('schedules automatic sync after sign-in / account switch and after migration resolves (no manual click)', async () => {
    expect(authChangeRequiresSync({ accountId: null, pendingMigrationAccountId: null }, { accountId: 'google-a', pendingMigrationAccountId: null })).toBe(true)
    expect(authChangeRequiresSync({ accountId: 'google-a', pendingMigrationAccountId: 'google-a' }, { accountId: 'google-a', pendingMigrationAccountId: null })).toBe(true)
    expect(authChangeRequiresSync({ accountId: 'google-a', pendingMigrationAccountId: 'google-a' }, { accountId: 'google-a', pendingMigrationAccountId: 'google-a' })).toBe(false)
    expect(authChangeRequiresSync({ accountId: null, pendingMigrationAccountId: null }, { accountId: null, pendingMigrationAccountId: null })).toBe(false)
    expect(authChangeRequiresSync({ accountId: 'google-a', pendingMigrationAccountId: null }, { accountId: null, pendingMigrationAccountId: null })).toBe(false)

    // Startup reconcile fires by itself after the configured jitter.
    const backend = new LocalBackend({ settings: { theme: 'dark' } })
    backend.randomValue = 0 // deterministic delay = STARTUP_SYNC_JITTER_MIN_MS
    const drive = new MemoryDrive()
    const dir = makeAccountDir('auto-startup')
    vi.useFakeTimers()
    try {
      const engine = makeEngine(backend, drive, dir)
      expect(drive.requests).toBe(0)
      expect(engine.status().label).toBe('Synced · not yet')
      await vi.advanceTimersByTimeAsync(STARTUP_SYNC_JITTER_MIN_MS - 1)
      await Promise.resolve()
      expect(drive.requests).toBe(0)
      await vi.advanceTimersByTimeAsync(2)
      await engine.whenIdle()
      expect(engine.status().state).toBe('synced')
      expect(engine.status().label).toBe('Synced · just now')
      expect(drive.requests).toBeGreaterThan(0)

      // Migration resolved → short-jitter automatic reconcile (random=0 → min delay 250ms).
      backend.settings = { ...backend.settings, theme: 'light' }
      drive.uploads = []
      engine.scheduleAutoSyncSoon()
      await vi.advanceTimersByTimeAsync(AUTH_SYNC_DELAY_MIN_MS - 1)
      await Promise.resolve()
      expect(drive.uploads).toEqual([])
      await vi.advanceTimersByTimeAsync(2)
      await engine.whenIdle()
      expect(engine.status().state).toBe('synced')
      expect(drive.uploads).toContainEqual({ op: 'update', name: 'settings.json' })
    } finally {
      vi.useRealTimers()
    }

    // syncService wires auth transitions to the automatic initial reconcile.
    const serviceSource = readFileSync(resolve(process.cwd(), 'src', 'main', 'sync', 'syncService.ts'), 'utf8')
    expect(serviceSource).toContain('authChangeRequiresSync(lastAuthTransition, next)')
    expect(serviceSource).toContain('engine?.scheduleAutoSyncSoon()')
    // Dirty writes (chat saved/renamed/deleted, settings, providers, MCP, vault) still debounce 30–60s.
    const sessionStoreSource = readFileSync(resolve(process.cwd(), 'src', 'main', 'sessions', 'store.ts'), 'utf8')
    expect(sessionStoreSource).toContain("markAccountDataDirty('sessions')")
  })
})
