import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  KeyVaultActionInput,
  KeyVaultStatus,
  McpServerConfig,
  ProviderConfig,
  ProviderCatalogEntry,
  Settings,
  SyncResetResult,
  SyncSettings,
  SyncStateLabel,
  SyncStatus
} from '@shared/types'
import { accountSubHash } from '../auth/accountPaths'
import { writeJsonAtomicSync } from '../storage/atomicJson'
import {
  APP_SCHEMA_VERSION,
  archiveFileName,
  contentHash,
  encodeArchiveGzip,
  encodeRemoteJson,
  expandPortableMcpServer,
  groupColdSessionsByMonth,
  isManifestUpdateRequired,
  makeConflictCopy,
  makeRemoteSessionFile,
  mergeMcpServers,
  mergeSyncableSettings,
  parseRemoteBytes,
  pickSyncableSettings,
  planColdSessions,
  planSessionsSync,
  portableMcpServers,
  remoteMcpPayloadSchema,
  remoteProvidersPayloadSchema,
  remoteSessionFileSchema,
  remoteSettingsPayloadSchema,
  sanitizeProvidersState,
  sessionArchivePayloadSchema,
  syncManifestSchema,
  type ProvidersStateSnapshot,
  type SessionArchivePayload,
  type SessionSyncPlan,
  type SyncManifest
} from './syncCore'
import { encryptKeyBundle, decryptKeyBundle, encryptedKeyBundleSchema, KeyVaultError, selectVaultKeys, validateSyncPassphrase } from './keyVault'
import {
  ConcurrencyLimiter,
  DRIVE_MAX_CONCURRENT_REQUESTS,
  DRIVE_TOKEN_BUCKET_CAPACITY,
  DRIVE_TOKEN_BUCKET_REFILL_PER_SEC,
  DriveApiError,
  DriveAuthError,
  DriveCircuitBreaker,
  TokenBucket,
  driveErrorDiagnostics,
  isCircuitBreakerFailure,
  isStorageQuotaExceededError,
  withDriveRetry,
  type DriveFileMeta,
  type DriveTransport
} from './driveClient'
import { onAccountDataChanged, type AccountDataKind } from './dirtyBus'

/* ------------------------------------------------------------------ */
/* Per-account sync settings + sync state (local, device-only)         */
/* ------------------------------------------------------------------ */

export const DEFAULT_SYNC_SETTINGS: SyncSettings = {
  enabled: true,
  chats: true,
  settings: true,
  providers: true,
  mcp: true,
  keySync: false
}

/** Startup sync: random 1–15s jitter so many devices never hit Drive at the same moment. */
export const STARTUP_SYNC_JITTER_MIN_MS = 1000
export const STARTUP_SYNC_JITTER_MAX_MS = 15_000
/** Window refocus only syncs when the last sync is older than 15 minutes. */
export const FOCUS_SYNC_MIN_INTERVAL_MS = 15 * 60_000
/** Dirty-queue flush is debounced 30–60s (never mid-stream, token-by-token). */
export const DIRTY_SYNC_DEBOUNCE_MIN_MS = 30_000
export const DIRTY_SYNC_DEBOUNCE_MAX_MS = 60_000
/** Short jitter before the automatic reconcile after sign-in / migration completes. */
export const AUTH_SYNC_DELAY_MIN_MS = 250
export const AUTH_SYNC_DELAY_MAX_MS = 2_000

export interface AuthSyncTransition {
  accountId: string | null
  pendingMigrationAccountId: string | null
}

/**
 * True when an auth status change should trigger an automatic initial reconcile:
 * a Google account became active (sign-in / account switch) or a pending
 * local-default migration just resolved. Never runs without an active account.
 */
export function authChangeRequiresSync(previous: AuthSyncTransition, next: AuthSyncTransition): boolean {
  if (!next.accountId) return false
  if (previous.accountId !== next.accountId) return true
  return previous.pendingMigrationAccountId !== null && next.pendingMigrationAccountId === null
}

const MAX_SYNC_FILE_BYTES = 2 * 1024 * 1024
const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024

export function loadSyncSettings(accountDirPath: string): SyncSettings {
  try {
    const raw = JSON.parse(readFileSync(join(accountDirPath, 'sync-settings.json'), 'utf8')) as Partial<SyncSettings>
    return {
      enabled: raw.enabled !== false,
      chats: raw.chats !== false,
      settings: raw.settings !== false,
      providers: raw.providers !== false,
      mcp: raw.mcp !== false,
      keySync: raw.keySync === true
    }
  } catch {
    return { ...DEFAULT_SYNC_SETTINGS }
  }
}

export function saveSyncSettings(accountDirPath: string, settings: SyncSettings): void {
  // Crash-safe: temp file + fsync + atomic rename.
  writeJsonAtomicSync(join(accountDirPath, 'sync-settings.json'), settings, { mode: 0o600, pretty: true })
}

export interface SyncStateFile {
  version: 1
  deviceId: string
  lastSyncedAt: string | null
  manifestHash?: string
  /** Drive validator for `manifest.json` (conditional GET via `If-None-Match`). */
  manifestEtag?: string
  /** Last parsed manifest so a `304 Not Modified` needs no body download. */
  manifestCache?: SyncManifest
  /** Last successfully synced content hash per collection. */
  collections: { settings?: string; providers?: string; mcp?: string; vault?: string }
  syncedSessions: Record<string, { hash: string; updatedAt: string }>
  /** Cold sessions (30+ days untouched) moved into monthly `archive/<YYYY-MM>.json.gz` bundles. */
  archivedSessions?: Record<string, string>
  /** Last uploaded revision per monthly archive bundle. */
  archives?: Record<string, { hash: string; updatedAt: string }>
}

export function loadSyncState(accountDirPath: string): SyncStateFile {
  try {
    const raw = JSON.parse(readFileSync(join(accountDirPath, 'sync-state.json'), 'utf8')) as Partial<SyncStateFile>
    const state: SyncStateFile = {
      version: 1,
      deviceId: typeof raw.deviceId === 'string' && raw.deviceId ? raw.deviceId : randomUUID(),
      lastSyncedAt: typeof raw.lastSyncedAt === 'string' ? raw.lastSyncedAt : null,
      ...(typeof raw.manifestHash === 'string' ? { manifestHash: raw.manifestHash } : {}),
      collections: raw.collections && typeof raw.collections === 'object' ? { ...raw.collections } : {},
      syncedSessions:
        raw.syncedSessions && typeof raw.syncedSessions === 'object' ? { ...raw.syncedSessions } : {}
    }
    if (typeof raw.manifestEtag === 'string' && raw.manifestEtag) state.manifestEtag = raw.manifestEtag
    if (raw.manifestCache) {
      const parsed = syncManifestSchema.safeParse(raw.manifestCache)
      if (parsed.success) state.manifestCache = parsed.data
    }
    if (raw.archivedSessions && typeof raw.archivedSessions === 'object') {
      state.archivedSessions = { ...raw.archivedSessions }
    }
    if (raw.archives && typeof raw.archives === 'object') state.archives = { ...raw.archives }
    return state
  } catch {
    return {
      version: 1,
      deviceId: randomUUID(),
      lastSyncedAt: null,
      collections: {},
      syncedSessions: {}
    }
  }
}

export function saveSyncState(accountDirPath: string, state: SyncStateFile): void {
  // Crash-safe: temp file + fsync + atomic rename.
  writeJsonAtomicSync(join(accountDirPath, 'sync-state.json'), state, { mode: 0o600, pretty: true })
}

/* ------------------------------------------------------------------ */
/* Engine                                                              */
/* ------------------------------------------------------------------ */

export interface SyncAccount {
  accountId: string
  /** Immutable Google subject id — the token store key. */
  sub: string
  accountDir: string
}

export interface SessionSyncRowLike {
  id: string
  updatedAt: string
  contentHash: string
  dirty: boolean
  syncedHash: string | null
}

export interface SyncEngineDeps {
  isOnline(): boolean
  getAccessToken(sub: string): Promise<string>
  getSettings(): Promise<Settings>
  updateSettings(patch: Partial<Settings>): Promise<Settings>
  exportProviders(): Promise<{ version: 1; overrides: Record<string, ProviderConfig>; custom: ProviderCatalogEntry[] }>
  importProviders(state: ProvidersStateSnapshot): Promise<void>
  sessionRows(): SessionSyncRowLike[]
  loadSession(id: string): Promise<import('@shared/types').SessionRecord | null>
  upsertSession(record: import('@shared/types').SessionRecord, options: { dirty?: boolean; syncedHash?: string | null }): void
  markSessionsSynced(entries: { id: string; hash: string }[]): void
  tombstones(): { id: string; deletedAt: string }[]
  clearTombstones(ids: string[]): void
  exportProviderKeys(): Promise<Record<string, string>>
  importProviderKeys(keys: Record<string, string>): Promise<number>
  homeDir: string
  env: Record<string, string | undefined>
  onStatus(status: SyncStatus): void
  onReauthNeeded(): void
  now?: () => number
  uuid?: () => string
  sleep?: (ms: number) => Promise<void>
  random?: () => number
  /** Clear the durable SQLite sync queue after a fully successful pass. */
  clearSyncQueue?(): void
  /** Durable queued mutations (survive restarts / offline). */
  syncQueueCount?(): number
  /** Local diagnostic log hook (already secret-redacted by the logger). */
  log?(level: 'info' | 'warn' | 'error', message: string, details?: Record<string, unknown>): void
}

type SyncTrigger = 'manual' | 'auto'

const OBJECT_NAMES = new Set(['manifest.json', 'settings.json', 'providers.json', 'mcp.json', 'vault.enc.json'])
const SESSIONS_FOLDER = 'sessions'
const ARCHIVE_FOLDER = 'archive'
const MAX_ARCHIVE_DELETES_PER_PASS = 50

const RETRYABLE_AUTH = /reconnect_required/

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function relativeTime(iso: string | null, nowMs: number): string {
  if (!iso) return 'not yet'
  const then = Date.parse(iso)
  if (!Number.isFinite(then)) return 'just now'
  const seconds = Math.max(0, Math.round((nowMs - then) / 1000))
  if (seconds < 45) return 'just now'
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`
  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h ago`
  return `${Math.round(seconds / 86_400)}d ago`
}

function manifestFingerprint(parts: { collections: unknown; sessions: unknown; archives?: unknown }): string {
  return contentHash({ collections: parts.collections ?? {}, sessions: parts.sessions ?? {}, archives: parts.archives ?? {} })
}

export class DriveSyncEngine {
  private account: SyncAccount | null = null
  private settings: SyncSettings = { ...DEFAULT_SYNC_SETTINGS }
  private state: SyncStateFile = { version: 1, deviceId: randomUUID(), lastSyncedAt: null, collections: {}, syncedSessions: {} }
  private generation = 0
  private chain: Promise<void> = Promise.resolve()
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  private startupTimer: ReturnType<typeof setTimeout> | null = null
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private syncing = false
  private offline = false
  private reauth = false
  private lastError: string | undefined
  private touched = new Set<AccountDataKind>()
  private keyVaultPassphrase: string | null = null
  private keyVaultKeyCount = 0
  private keyVaultError: string | undefined
  /** Per-client quota protection. */
  private bucket!: TokenBucket
  private concurrency!: ConcurrencyLimiter
  private breaker: DriveCircuitBreaker
  private rateLimitedUntil = 0
  private quotaFull = false
  private updateRequired = false
  private lastAttemptAt = 0

  constructor(
    private readonly deps: SyncEngineDeps,
    private readonly transport: DriveTransport
  ) {
    this.bucket = new TokenBucket(DRIVE_TOKEN_BUCKET_CAPACITY, DRIVE_TOKEN_BUCKET_REFILL_PER_SEC, () => this.now())
    this.concurrency = new ConcurrencyLimiter(DRIVE_MAX_CONCURRENT_REQUESTS)
    this.breaker = new DriveCircuitBreaker()
    onAccountDataChanged((kind) => this.handleLocalChange(kind))
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  private iso(): string {
    return new Date(this.now()).toISOString()
  }

  private newId(): string {
    return this.deps.uuid ? this.deps.uuid() : randomUUID()
  }

  private random(): number {
    const value = this.deps.random ? this.deps.random() : Math.random()
    if (!Number.isFinite(value)) return 0.5
    return Math.min(0.999999, Math.max(0, value))
  }

  private randomBetween(minMs: number, maxMs: number): number {
    return Math.round(minMs + this.random() * (maxMs - minMs))
  }

  private log(level: 'info' | 'warn' | 'error', message: string, details?: Record<string, unknown>): void {
    try {
      this.deps.log?.(level, message, details)
    } catch {
      // diagnostics must never break a sync
    }
  }

  private unrefTimer(timer: ReturnType<typeof setTimeout> | null): void {
    ;(timer as unknown as { unref?: () => void } | null)?.unref?.()
  }

  /** One Drive HTTP request through the token bucket + max-2-concurrency limiter. */
  private async throttled<T>(operation: () => Promise<T>): Promise<T> {
    const wait = this.bucket.msUntilToken()
    if (wait > 0) await (this.deps.sleep ?? defaultSleep)(wait)
    this.bucket.tryTake()
    return this.concurrency.run(operation)
  }

  /** Drive call with full-jitter exponential backoff (honours `Retry-After`). */
  private call<T>(operation: () => Promise<T>): Promise<T> {
    return withDriveRetry(() => this.throttled(operation), {
      sleep: this.deps.sleep,
      random: this.deps.random,
      onRetry: (info) => this.log('warn', 'Retrying Google Drive request', { attempt: info.attempt, delayMs: info.delayMs })
    })
  }

  /* ---------------- lifecycle ---------------- */

  private clearTimers(): void {
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    this.debounceTimer = null
    if (this.startupTimer) clearTimeout(this.startupTimer)
    this.startupTimer = null
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
  }

  configure(account: SyncAccount | null): void {
    if (this.account?.accountId === account?.accountId) {
      // Same account (e.g. after Reconnect Google): clear stale failure state and retry.
      if (account && this.settings.enabled && (this.reauth || this.lastError || this.offline || this.quotaFull || this.updateRequired)) {
        this.reauth = false
        this.offline = false
        this.quotaFull = false
        this.updateRequired = false
        this.rateLimitedUntil = 0
        this.breaker.recordSuccess()
        this.lastError = undefined
        this.generation += 1
        void this.syncNow()
      }
      return
    }
    this.generation += 1
    this.clearTimers()
    this.account = account
    this.keyVaultPassphrase = null
    this.keyVaultError = undefined
    this.keyVaultKeyCount = 0
    this.syncing = false
    this.offline = false
    this.reauth = false
    this.lastError = undefined
    this.touched.clear()
    this.rateLimitedUntil = 0
    this.quotaFull = false
    this.updateRequired = false
    this.lastAttemptAt = 0
    this.breaker.recordSuccess()
    if (account) {
      this.settings = loadSyncSettings(account.accountDir)
      this.state = loadSyncState(account.accountDir)
    } else {
      this.settings = { ...DEFAULT_SYNC_SETTINGS }
      this.state = { version: 1, deviceId: randomUUID(), lastSyncedAt: null, collections: {}, syncedSessions: {} }
    }
    this.emit()
    if (account && this.settings.enabled) this.scheduleStartupSync()
  }

  /** (a) Startup sync with random 1–15s jitter — zero idle polling. */
  private scheduleStartupSync(): void {
    if (this.startupTimer) clearTimeout(this.startupTimer)
    const delay = this.randomBetween(STARTUP_SYNC_JITTER_MIN_MS, STARTUP_SYNC_JITTER_MAX_MS)
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null
      this.runAutomaticSync()
    }, delay)
    this.unrefTimer(this.startupTimer)
  }

  /**
   * Automatic reconcile shortly after Google sign-in or migration finishes — zero clicks,
   * short random jitter so it never bursts Drive. Replaces a pending startup timer.
   */
  scheduleAutoSyncSoon(minMs: number = AUTH_SYNC_DELAY_MIN_MS, maxMs: number = AUTH_SYNC_DELAY_MAX_MS): void {
    if (!this.account || !this.settings.enabled) return
    if (this.updateRequired || this.quotaFull) return
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
    const low = Math.max(0, Math.min(minMs, maxMs))
    const high = Math.max(low, Math.max(minMs, maxMs))
    const delay = this.randomBetween(low, high)
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null
      this.runAutomaticSync()
    }, delay)
    this.unrefTimer(this.startupTimer)
    this.emit()
  }

  /** (b) Window refocus: only sync when the last attempt is older than 15 minutes. */
  handleWindowFocus(): void {
    if (!this.account || !this.settings.enabled) return
    if (this.updateRequired || this.quotaFull) return
    const now = this.now()
    if (now < this.rateLimitedUntil) return
    if (now - this.lastAttemptAt <= FOCUS_SYNC_MIN_INTERVAL_MS) return
    void this.enqueueSync('auto')
  }

  /** (c) Dirty-queue flush: random 30–60s debounce, never mid-stream. */
  handleLocalChange(kind: AccountDataKind): void {
    if (!this.account || !this.settings.enabled) return
    this.touched.add(kind)
    if (this.debounceTimer) clearTimeout(this.debounceTimer)
    const delay = this.randomBetween(DIRTY_SYNC_DEBOUNCE_MIN_MS, DIRTY_SYNC_DEBOUNCE_MAX_MS)
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      this.runAutomaticSync()
    }, delay)
    this.unrefTimer(this.debounceTimer)
    this.emit()
  }

  private scheduleRetry(waitMs: number): void {
    if (this.retryTimer) clearTimeout(this.retryTimer)
    const delay = Math.max(1000, Math.min(waitMs, 60 * 60_000))
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.runAutomaticSync()
    }, delay)
    this.unrefTimer(this.retryTimer)
  }

  private runAutomaticSync(): void {
    if (!this.account || !this.settings.enabled) return
    if (this.updateRequired || this.quotaFull) {
      this.emit()
      return
    }
    const now = this.now()
    if (now < this.rateLimitedUntil) {
      this.emit()
      this.scheduleRetry(this.rateLimitedUntil - now)
      return
    }
    void this.enqueueSync('auto')
  }

  /** Resolves when any queued/in-flight sync pass has settled (bounded wait for account switches). */
  async whenIdle(timeoutMs = 4000): Promise<void> {
    // A pending startup jitter is flushed immediately for deterministic settling.
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
      if (this.account && this.settings.enabled) void this.enqueueSync('auto')
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    const idle = this.chain.then(
      () => undefined,
      () => undefined
    )
    let timer: ReturnType<typeof setTimeout> | null = null
    try {
      await Promise.race([
        idle,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs)
          this.unrefTimer(timer)
        })
      ])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  getSyncSettings(): SyncSettings {
    return { ...this.settings }
  }

  setSyncSettings(patch: Partial<SyncSettings>): SyncSettings {
    const next: SyncSettings = { ...this.settings, ...patch }
    if (patch.keySync === false) {
      this.keyVaultPassphrase = null
      this.keyVaultError = undefined
    }
    this.settings = next
    if (this.account) saveSyncSettings(this.account.accountDir, next)
    this.emit()
    if (this.account && next.enabled) {
      // Explicitly re-enabling "Pause cloud sync" resumes with an immediate sync.
      const now = this.now()
      if (now < this.rateLimitedUntil) this.scheduleRetry(this.rateLimitedUntil - now)
      else void this.enqueueSync('manual')
    }
    return { ...next }
  }

  /* ---------------- status ---------------- */

  getKeyVaultStatus(): KeyVaultStatus {
    return {
      enabled: this.settings.keySync,
      unlocked: this.keyVaultPassphrase !== null,
      keyCount: this.keyVaultKeyCount,
      existsInCloud: Boolean(this.state.collections.vault),
      ...(this.keyVaultError ? { error: this.keyVaultError } : {})
    }
  }

  private countQueued(): number {
    if (!this.account) return 0
    let queued = 0
    try {
      const archived = this.state.archivedSessions ?? {}
      const rows = this.deps.sessionRows()
      queued += rows.filter((row) => {
        if (archived[row.id] && !row.dirty && this.state.syncedSessions[row.id]?.hash === row.contentHash) return false
        return row.dirty || !this.state.syncedSessions[row.id] || this.state.syncedSessions[row.id].hash !== row.contentHash
      }).length
      queued += this.deps.tombstones().length
      queued += this.deps.syncQueueCount?.() ?? 0
    } catch {
      // store may not be open yet
    }
    if (this.touched.size > 0) queued += this.touched.size
    return queued
  }

  status(): SyncStatus {
    const keyVault = this.getKeyVaultStatus()
    const base: SyncStatus = {
      state: 'guest',
      label: 'Guest',
      lastSyncedAt: this.state.lastSyncedAt,
      syncedCounts: {
        sessions: Object.keys(this.state.syncedSessions).length,
        settings: Boolean(this.state.collections.settings),
        providers: Boolean(this.state.collections.providers),
        mcp: Boolean(this.state.collections.mcp),
        vault: Boolean(this.state.collections.vault)
      },
      queued: this.countQueued(),
      keyVault
    }
    if (!this.account) return { ...base, state: 'guest', label: 'Guest' }
    if (!this.settings.enabled) return { ...base, state: 'disabled', label: 'Sync off' }
    if (this.updateRequired) return { ...base, state: 'update_required', label: 'Update required (sync paused)' }
    if (this.syncing) return { ...base, state: 'syncing', label: 'Syncing…' }
    if (this.quotaFull) return { ...base, state: 'quota_full', label: 'Drive storage full' }
    const now = this.now()
    const remaining = this.rateLimitedUntil - now
    if (remaining > 0) {
      return {
        ...base,
        state: 'rate_limited',
        label: `Rate-limited · retrying in ${Math.max(1, Math.ceil(remaining / 1000))}s`,
        retryInMs: remaining,
        error: 'Google Drive rate limit or temporary quota error — automatic retries are paused until the cooldown ends.'
      }
    }
    if (this.lastError) return { ...base, state: 'error', label: `Error: ${this.lastError}`, error: this.lastError }
    if (this.reauth) return { ...base, state: 'reauth', label: 'Re-auth needed', error: 'Google sign-in expired — reconnect Google.' }
    if (this.offline) return { ...base, state: 'offline', label: 'Offline — queued' }
    const state: SyncStateLabel = 'synced'
    return { ...base, state, label: `Synced · ${relativeTime(this.state.lastSyncedAt, this.now())}` }
  }

  private emit(): void {
    try {
      this.deps.onStatus(this.status())
    } catch {
      // renderer may be gone
    }
  }

  /* ---------------- sync ---------------- */

  /** Explicit "Sync now" (manual). Satisfies any pending startup jitter or dirty debounce. */
  syncNow(): Promise<SyncStatus> {
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    return this.enqueueSync('manual')
  }

  private enqueueSync(trigger: SyncTrigger): Promise<SyncStatus> {
    const gen = this.generation
    this.chain = this.chain
      .then(() => this.runOnce(gen, trigger))
      .catch((error) => {
        this.lastError = errorMessage(error)
      })
    return this.chain.then(() => this.status())
  }

  private async runOnce(gen: number, trigger: SyncTrigger): Promise<void> {
    const account = this.account
    if (!account || gen !== this.generation) return
    if (!this.settings.enabled) {
      this.emit()
      return
    }
    if (trigger === 'auto' && (this.updateRequired || this.quotaFull)) {
      // Read-only hold / storage full: automatic triggers stay paused until resolved.
      this.emit()
      return
    }
    const now = this.now()
    if (this.breaker.isOpen(now)) {
      this.rateLimitedUntil = Math.max(this.rateLimitedUntil, now + this.breaker.remainingMs(now))
      this.emit()
      if (trigger === 'auto') this.scheduleRetry(this.rateLimitedUntil - now)
      return
    }
    if (this.rateLimitedUntil <= now) this.rateLimitedUntil = 0
    if (!this.deps.isOnline()) {
      this.offline = true
      this.emit()
      return
    }
    this.syncing = true
    this.lastAttemptAt = now
    this.emit()
    try {
      let token: string
      try {
        token = await this.deps.getAccessToken(account.sub)
      } catch (error) {
        if (RETRYABLE_AUTH.test((error as { code?: string })?.code ?? '')) {
          this.reauth = true
          this.deps.onReauthNeeded()
          return
        }
        if ((error as { code?: string })?.code === 'network') {
          this.offline = true
          return
        }
        throw error
      }
      if (gen !== this.generation) return
      this.reauth = false
      this.offline = false
      await this.reconcile(account, token, gen)
      if (gen !== this.generation) return
      if (this.updateRequired) {
        // Remote manifest requires a newer app schema: hold read-only, no remote modification.
        // Persist the manifest validator/cache (local only) so the next check can be conditional.
        this.lastError = undefined
        this.touched.clear()
        saveSyncState(account.accountDir, this.state)
        return
      }
      // A successful (auto or manual) pass clears any previous Drive error (e.g. the old
      // 400 Invalid Value) and cancels a pending retry so the UI recovers by itself.
      this.lastError = undefined
      this.breaker.recordSuccess()
      this.rateLimitedUntil = 0
      this.quotaFull = false
      if (this.retryTimer) {
        clearTimeout(this.retryTimer)
        this.retryTimer = null
      }
      this.state.lastSyncedAt = this.iso()
      saveSyncState(account.accountDir, this.state)
      this.touched.clear()
      try {
        this.deps.clearSyncQueue?.()
      } catch {
        // queue clearing is best-effort
      }
      this.log('info', 'Google Drive sync completed')
    } catch (error) {
      this.handleSyncError(error)
    } finally {
      this.syncing = false
      if (gen === this.generation) this.emit()
    }
  }

  private handleSyncError(error: unknown): void {
    const now = this.now()
    if (error instanceof DriveAuthError) {
      this.reauth = true
      this.deps.onReauthNeeded()
      this.log('warn', 'Google Drive sync needs re-authentication', driveErrorDiagnostics(error))
      return
    }
    if (error instanceof DriveApiError && isStorageQuotaExceededError(error)) {
      this.quotaFull = true
      this.lastError = undefined
      this.log('warn', 'Google Drive storage full — uploads paused', driveErrorDiagnostics(error))
      return
    }
    if (error instanceof TypeError) {
      // Network-level failure: stay offline and queue locally.
      this.offline = true
      this.log('warn', 'Google Drive sync failed offline — changes stay queued', { message: errorMessage(error) })
      return
    }
    if (isCircuitBreakerFailure(error)) {
      const retryAfter = error instanceof DriveApiError ? error.retryAfterMs : undefined
      let retryAt = typeof retryAfter === 'number' && retryAfter > 0 ? now + retryAfter : 0
      const cooldown = this.breaker.recordFailure(now)
      if (cooldown > 0) retryAt = Math.max(retryAt, now + cooldown)
      const meta = error instanceof DriveApiError ? driveErrorDiagnostics(error) : { message: errorMessage(error) }
      if (retryAt > 0) {
        this.rateLimitedUntil = Math.max(this.rateLimitedUntil, retryAt)
        this.lastError = undefined
        this.log('warn', 'Google Drive rate limited — automatic retry scheduled', { ...meta, retryInMs: retryAt - now })
        this.scheduleRetry(retryAt - now)
        return
      }
      this.lastError = errorMessage(error)
      this.log('error', 'Google Drive request failed', meta)
      return
    }
    this.lastError = errorMessage(error)
    if (error instanceof DriveApiError) {
      // Safe metadata only: status, HTTP method + sanitized endpoint path, Google reason/location/message.
      this.log('error', 'Google Drive request failed', driveErrorDiagnostics(error))
    } else {
      this.log('error', 'Google Drive sync failed', { message: errorMessage(error) })
    }
  }

  private async reconcile(account: SyncAccount, token: string, gen: number): Promise<void> {
    const stale = (): boolean => gen !== this.generation
    const iso = this.iso()
    if (stale()) return
    const files = await this.call(() => this.transport.list(token))
    if (stale()) return
    const fileByName = new Map(files.map((file) => [file.name, file]))
    const folder = files.find((file) => file.name === SESSIONS_FOLDER && file.mimeType === 'application/vnd.google-apps.folder')
    const archiveFolder = files.find((file) => file.name === ARCHIVE_FOLDER && file.mimeType === 'application/vnd.google-apps.folder')
    const sessionFiles = new Map<string, DriveFileMeta>()
    for (const file of files) {
      if (folder && file.id === folder.id) continue
      if (archiveFolder && file.id === archiveFolder.id) continue
      if (OBJECT_NAMES.has(file.name)) continue
      if (file.mimeType === 'application/vnd.google-apps.folder') continue
      if (file.name.endsWith('.json')) sessionFiles.set(file.name.slice(0, -'.json'.length), file)
    }

    // ---- manifest (conditional GET: ETag / If-None-Match → 304 skips the body) ----
    let manifest: SyncManifest | null = null
    const manifestFile = fileByName.get('manifest.json')
    if (manifestFile) {
      manifest = await this.fetchManifest(token, manifestFile)
      if (stale()) return
    }
    if (manifest && isManifestUpdateRequired(manifest)) {
      // A newer app schema is required remotely: read-only hold, never modify the remote folder.
      this.updateRequired = true
      this.log('warn', 'Remote manifest requires a newer app version — sync paused (read-only)')
      return
    }
    this.updateRequired = false

    const remoteCollections = manifest ? { ...manifest.collections } : {}
    const remoteSessions = manifest ? { ...manifest.sessions } : {}
    const nextCollections = { ...remoteCollections }
    const nextSessions: Record<string, { hash: string; updatedAt: string }> = { ...remoteSessions }
    let nextArchives: Record<string, { hash: string; updatedAt: string }> = { ...(manifest?.archives ?? {}) }
    let manifestChanged = false

    const uploadObject = async (name: string, value: unknown): Promise<DriveFileMeta | null> => {
      const bytes = encodeRemoteJson(value).bytes
      if (bytes.length > MAX_SYNC_FILE_BYTES) {
        throw new Error(`${name} exceeds the ${MAX_SYNC_FILE_BYTES}-byte per-file sync limit.`)
      }
      const existing = fileByName.get(name)
      const meta = existing
        ? await this.call(() => this.transport.updateFile(token, existing.id, bytes))
        : await this.call(() => this.transport.createFile(token, { name, parents: ['appDataFolder'] }, bytes))
      fileByName.set(name, meta)
      return meta
    }

    // ---- sessions: only dirty/changed sessions are uploaded ----
    if (this.settings.chats) {
      const rows = this.deps.sessionRows()
      const tombstones = this.deps.tombstones()
      const tombstoneIds = tombstones.map((entry) => entry.id)
      const syncedHashes = Object.fromEntries(Object.entries(this.state.syncedSessions).map(([id, entry]) => [id, entry.hash]))
      const archivedMap = (this.state.archivedSessions ??= {})
      // Cold sessions already archived remotely are skipped unless edited locally again.
      const planRows = rows.filter((row) => {
        if (!archivedMap[row.id]) return true
        const unchanged = !row.dirty && this.state.syncedSessions[row.id]?.hash === row.contentHash
        if (unchanged) return false
        delete archivedMap[row.id]
        return true
      })
      const plan: SessionSyncPlan = planSessionsSync({ local: planRows, remote: remoteSessions, tombstones: tombstoneIds, syncedHashes })

      // Sessions already identical on both sides: clear stale dirty flags and record state.
      if (plan.inSync.length) {
        this.deps.markSessionsSynced(plan.inSync.map((id) => ({ id, hash: remoteSessions[id].hash })))
        for (const id of plan.inSync) {
          this.state.syncedSessions[id] = { hash: remoteSessions[id].hash, updatedAt: remoteSessions[id].updatedAt }
        }
      }

      // Local deletions: remove the remote file and clear the tombstone.
      const cleared: string[] = []
      for (const id of tombstoneIds) {
        if (stale()) return
        const meta = sessionFiles.get(id)
        if (meta) {
          await this.call(() => this.transport.removeFile(token, meta.id))
          sessionFiles.delete(id)
        }
        if (nextSessions[id]) {
          delete nextSessions[id]
          manifestChanged = true
        }
        delete this.state.syncedSessions[id]
        delete archivedMap[id]
        cleared.push(id)
      }
      if (cleared.length) this.deps.clearTombstones(cleared)

      // Conflict copies of the REMOTE version (local is newer and being pushed).
      for (const conflict of plan.conflicts) {
        if (!conflict.keepRemoteCopy) continue
        if (stale()) return
        const meta = sessionFiles.get(conflict.id)
        if (!meta) continue
        try {
          const bytes = await this.call(() => this.transport.download(token, meta.id))
          const parsed = parseRemoteBytes(remoteSessionFileSchema, bytes)
          if (!parsed.ok) continue
          if (stale()) return
          const copy = makeConflictCopy(parsed.value.session, this.newId(), iso)
          this.deps.upsertSession(copy, { dirty: true })
        } catch {
          // preserving the remote conflict copy is best-effort
        }
      }

      // Pull newer / remote-only sessions (validated before touching local state).
      for (const id of plan.pull) {
        if (stale()) return
        const meta = sessionFiles.get(id)
        if (!meta) {
          if (nextSessions[id]) {
            delete nextSessions[id]
            manifestChanged = true
          }
          continue
        }
        const bytes = await this.call(() => this.transport.download(token, meta.id))
        const parsed = parseRemoteBytes(remoteSessionFileSchema, bytes)
        if (!parsed.ok) throw new Error(`sessions/${id}.json: ${parsed.error}`)
        const remoteRecord = parsed.value.session
        if (remoteRecord.id !== id) throw new Error(`sessions/${id}.json: session id does not match file name`)
        if (stale()) return
        const remoteHash = contentHash(remoteRecord)
        // 'pull-preserve-remote': the local copy is the loser → keep it as a conflict copy.
        const keepLocal = plan.conflicts.some((conflict) => conflict.id === id && !conflict.keepRemoteCopy)
        if (keepLocal) {
          const localRecord = await this.deps.loadSession(id)
          if (localRecord) this.deps.upsertSession(makeConflictCopy(localRecord, this.newId(), iso), { dirty: true })
        }
        this.deps.upsertSession(remoteRecord, { dirty: false, syncedHash: remoteHash })
        this.state.syncedSessions[id] = { hash: remoteHash, updatedAt: remoteRecord.updatedAt }
        nextSessions[id] = { hash: remoteHash, updatedAt: remoteRecord.updatedAt }
        if (remoteSessions[id]?.hash !== remoteHash) manifestChanged = true
      }

      // Push local changes / new sessions.
      let sessionsFolderId = folder?.id ?? null
      const ensureFolder = async (): Promise<string> => {
        if (sessionsFolderId) return sessionsFolderId
        const created = await this.call(() => this.transport.createFolder(token, { name: SESSIONS_FOLDER, parents: ['appDataFolder'] }))
        sessionsFolderId = created.id
        fileByName.set(SESSIONS_FOLDER, created)
        return sessionsFolderId
      }
      for (const id of plan.push) {
        if (stale()) return
        const row = rows.find((entry) => entry.id === id)
        if (!row) continue
        const record = await this.deps.loadSession(id)
        if (!record) continue
        const payload = makeRemoteSessionFile(record)
        const bytes = encodeRemoteJson(payload).bytes
        if (bytes.length > MAX_SYNC_FILE_BYTES) {
          // Explicit per-file cap: never upload an oversized session file.
          this.log('warn', 'Skipped an oversized session upload', { sizeBytes: bytes.length })
          continue
        }
        const existing = sessionFiles.get(id)
        const meta = existing
          ? await this.call(() => this.transport.updateFile(token, existing.id, bytes))
          : await (async () => {
              const parentId = await ensureFolder()
              return this.call(() => this.transport.createFile(token, { name: `${id}.json`, parents: [parentId] }, bytes))
            })()
        sessionFiles.set(id, meta)
        if (stale()) return
        const hash = row.contentHash
        this.deps.markSessionsSynced([{ id, hash }])
        this.state.syncedSessions[id] = { hash, updatedAt: record.updatedAt }
        nextSessions[id] = { hash, updatedAt: record.updatedAt }
      }

      // ---- cold-session archiving: untouched 30+ days → monthly archive/<YYYY-MM>.json.gz ----
      if (stale()) return
      const inSyncSet = new Set(plan.inSync)
      const candidates = planColdSessions({
        inSync: planRows.filter((row) => inSyncSet.has(row.id)).map((row) => ({ id: row.id, updatedAt: row.updatedAt })),
        nowMs: this.now(),
        archived: archivedMap
      }).slice(0, MAX_ARCHIVE_DELETES_PER_PASS)
      if (candidates.length) {
        let archiveFolderId: string | null = archiveFolder?.id ?? null
        const ensureArchiveFolder = async (): Promise<string> => {
          if (archiveFolderId) return archiveFolderId
          const created = await this.call(() => this.transport.createFolder(token, { name: ARCHIVE_FOLDER, parents: ['appDataFolder'] }))
          archiveFolderId = created.id
          files.push(created)
          fileByName.set(ARCHIVE_FOLDER, created)
          return archiveFolderId
        }
        const groups = groupColdSessionsByMonth(candidates)
        for (const [month, ids] of groups) {
          if (stale()) return
          const archiveName = archiveFileName(month)
          const existingArchive = files.find((file) => file.name === archiveName)
          let existingPayload: SessionArchivePayload = { schemaVersion: 1, month, updatedAt: iso, sessions: [] }
          if (existingArchive) {
            try {
              const existingBytes = await this.call(() => this.transport.download(token, existingArchive.id))
              const parsedExisting = parseRemoteBytes(sessionArchivePayloadSchema, existingBytes, MAX_ARCHIVE_BYTES)
              if (parsedExisting.ok) existingPayload = parsedExisting.value
            } catch {
              // A damaged archive is rebuilt from the sessions being archived now.
            }
          }
          const byId = new Map(existingPayload.sessions.map((session) => [session.id, session]))
          for (const id of ids) {
            const record = await this.deps.loadSession(id)
            if (record) byId.set(id, record)
          }
          const archivePayload: SessionArchivePayload = {
            schemaVersion: 1,
            month,
            updatedAt: iso,
            sessions: [...byId.values()].slice(0, 5000)
          }
          const archiveBytes = encodeArchiveGzip(archivePayload)
          if (archiveBytes.length > MAX_ARCHIVE_BYTES) {
            this.log('warn', 'Skipped archiving a month — archive bundle exceeds the size cap')
            continue
          }
          if (existingArchive) {
            await this.call(() => this.transport.updateFile(token, existingArchive.id, archiveBytes))
          } else {
            const parentId = await ensureArchiveFolder()
            const created = await this.call(() =>
              this.transport.createFile(token, { name: archiveName, parents: [parentId] }, archiveBytes)
            )
            files.push(created)
          }
          nextArchives[month] = { hash: contentHash(archivePayload), updatedAt: iso }
          manifestChanged = true
          for (const id of ids) {
            if (stale()) return
            const meta = sessionFiles.get(id)
            if (meta) {
              await this.call(() => this.transport.removeFile(token, meta.id))
              sessionFiles.delete(id)
            }
            if (nextSessions[id]) {
              delete nextSessions[id]
              manifestChanged = true
            }
            archivedMap[id] = month
          }
        }
        this.state.archivedSessions = archivedMap
      }

      // Manifest index must only reference files that exist remotely.
      for (const id of Object.keys(nextSessions)) {
        if (!sessionFiles.has(id)) {
          delete nextSessions[id]
          manifestChanged = true
        }
      }
    }

    // ---- collections: settings / providers / mcp ----
    const writeCollection = async (name: string, payload: unknown, hash: string): Promise<void> => {
      await uploadObject(name, payload)
      nextCollections[name.slice(0, -'.json'.length) as 'settings' | 'providers' | 'mcp'] = {
        hash,
        updatedAt: iso,
        deviceId: this.state.deviceId
      }
      manifestChanged = true
    }

    const pullCollection = async (name: string): Promise<Buffer> => {
      const meta = fileByName.get(name)
      if (!meta) throw new Error(`${name} is referenced by manifest.json but missing from Google Drive.`)
      return this.call(() => this.transport.download(token, meta.id))
    }

    // settings.json — UI prefs, active model/provider, fallback chain order
    if (stale()) return
    if (this.settings.settings) {
      const local = await this.deps.getSettings()
      const syncable = pickSyncableSettings(local)
      const localHash = contentHash(syncable)
      const lastSynced = this.state.collections.settings
      const remoteRev = remoteCollections.settings
      const localChanged = lastSynced !== undefined && localHash !== lastSynced
      const remoteChanged = remoteRev !== undefined && remoteRev.hash !== lastSynced
      const pushSettings = async (): Promise<void> => {
        if (stale()) return
        await writeCollection('settings.json', { schemaVersion: 1, updatedAt: iso, deviceId: this.state.deviceId, settings: syncable }, localHash)
        if (stale()) return
        this.state.collections.settings = localHash
      }
      if (!remoteRev || !fileByName.has('settings.json')) {
        await pushSettings()
      } else if (localHash === remoteRev.hash) {
        this.state.collections.settings = localHash
      } else if (!lastSynced) {
        // First sync on this device: adopt the account's cloud settings.
        const parsed = parseRemoteBytes(remoteSettingsPayloadSchema, await pullCollection('settings.json'))
        if (!parsed.ok) throw new Error(`settings.json: ${parsed.error}`)
        if (stale()) return
        const merged = mergeSyncableSettings(local, parsed.value.settings)
        await this.deps.updateSettings(merged)
        const appliedHash = contentHash(pickSyncableSettings(merged))
        if (stale()) return
        this.state.collections.settings = appliedHash
        if (appliedHash !== remoteRev.hash) {
          nextCollections.settings = { hash: appliedHash, updatedAt: iso, deviceId: this.state.deviceId }
          manifestChanged = true
        }
      } else if (!localChanged && remoteChanged) {
        const parsed = parseRemoteBytes(remoteSettingsPayloadSchema, await pullCollection('settings.json'))
        if (!parsed.ok) throw new Error(`settings.json: ${parsed.error}`)
        if (stale()) return
        const merged = mergeSyncableSettings(local, parsed.value.settings)
        await this.deps.updateSettings(merged)
        if (stale()) return
        const appliedHash = contentHash(pickSyncableSettings(merged))
        this.state.collections.settings = appliedHash
        if (appliedHash !== remoteRev.hash) {
          nextCollections.settings = { hash: appliedHash, updatedAt: iso, deviceId: this.state.deviceId }
          manifestChanged = true
        }
      } else {
        // Local changed only, or both changed (local wins) → push.
        await pushSettings()
      }
    }

    // providers.json — connection config WITHOUT API keys
    if (stale()) return
    if (this.settings.providers) {
      const localState = sanitizeProvidersState(await this.deps.exportProviders())
      const localHash = contentHash(localState)
      const lastSynced = this.state.collections.providers
      const remoteRev = remoteCollections.providers
      const localChanged = lastSynced !== undefined && localHash !== lastSynced
      const remoteChanged = remoteRev !== undefined && remoteRev.hash !== lastSynced
      const pushProviders = async (): Promise<void> => {
        if (stale()) return
        await writeCollection('providers.json', { schemaVersion: 1, updatedAt: iso, deviceId: this.state.deviceId, providers: localState }, localHash)
        if (stale()) return
        this.state.collections.providers = localHash
      }
      if (!remoteRev || !fileByName.has('providers.json')) {
        await pushProviders()
      } else if (localHash === remoteRev.hash) {
        this.state.collections.providers = localHash
      } else if (!lastSynced || (!localChanged && remoteChanged)) {
        const parsed = parseRemoteBytes(remoteProvidersPayloadSchema, await pullCollection('providers.json'))
        if (!parsed.ok) throw new Error(`providers.json: ${parsed.error}`)
        const clean = sanitizeProvidersState(parsed.value.providers)
        if (stale()) return
        await this.deps.importProviders(clean)
        const appliedHash = contentHash(clean)
        if (stale()) return
        this.state.collections.providers = appliedHash
        if (appliedHash !== remoteRev.hash) {
          nextCollections.providers = { hash: appliedHash, updatedAt: iso, deviceId: this.state.deviceId }
          manifestChanged = true
        }
      } else {
        await pushProviders()
      }
    }

    // mcp.json — portable paths; new servers on this PC stay disabled pending local trust
    if (stale()) return
    if (this.settings.mcp) {
      const local = await this.deps.getSettings()
      const localServers = portableMcpServers(local.mcpServers ?? [], this.deps.homeDir)
      const localHash = contentHash(localServers)
      const lastSynced = this.state.collections.mcp
      const remoteRev = remoteCollections.mcp
      const localChanged = lastSynced !== undefined && localHash !== lastSynced
      const remoteChanged = remoteRev !== undefined && remoteRev.hash !== lastSynced
      const pushMcp = async (): Promise<void> => {
        if (stale()) return
        await writeCollection('mcp.json', { schemaVersion: 1, updatedAt: iso, deviceId: this.state.deviceId, mcpServers: localServers }, localHash)
        if (stale()) return
        this.state.collections.mcp = localHash
      }
      if (!remoteRev || !fileByName.has('mcp.json')) {
        await pushMcp()
      } else if (localHash === remoteRev.hash) {
        this.state.collections.mcp = localHash
      } else if (!lastSynced || (!localChanged && remoteChanged)) {
        const parsed = parseRemoteBytes(remoteMcpPayloadSchema, await pullCollection('mcp.json'))
        if (!parsed.ok) throw new Error(`mcp.json: ${parsed.error}`)
        const expanded = parsed.value.mcpServers.map((server) => expandPortableMcpServer(server as McpServerConfig, this.deps.env))
        const merged = mergeMcpServers(local.mcpServers ?? [], expanded)
        if (stale()) return
        await this.deps.updateSettings({ mcpServers: merged.servers })
        const appliedHash = contentHash(portableMcpServers(merged.servers, this.deps.homeDir))
        if (stale()) return
        this.state.collections.mcp = appliedHash
        if (appliedHash !== remoteRev.hash) {
          nextCollections.mcp = { hash: appliedHash, updatedAt: iso, deviceId: this.state.deviceId }
          manifestChanged = true
        }
      } else {
        await pushMcp()
      }
    }

    // vault.enc.json — only when encrypted key sync is on and unlocked in memory.
    // AAD binds the ciphertext to this Google account (sha256(sub).slice(0,24)), so a
    // vault copied from another account fails authentication and cannot be swapped in.
    if (stale()) return
    if (this.settings.keySync && this.keyVaultPassphrase) {
      const keys = selectVaultKeys(await this.deps.exportProviderKeys())
      const keysHash = contentHash(keys)
      if (keysHash !== this.state.collections.vault || nextCollections.vault?.hash !== keysHash) {
        const bundle = encryptKeyBundle(keys, this.keyVaultPassphrase, this.accountBinding(account))
        if (stale()) return
        await uploadObject('vault.enc.json', bundle)
        if (stale()) return
        this.state.collections.vault = keysHash
        nextCollections.vault = { hash: keysHash, updatedAt: iso, deviceId: this.state.deviceId }
        manifestChanged = true
      }
      this.keyVaultKeyCount = Object.keys(keys).length
    }

    // ---- manifest.json ----
    if (stale()) return
    const manifestHash = manifestFingerprint({ collections: nextCollections, sessions: nextSessions, archives: nextArchives })
    if (!manifestFile || manifestChanged || manifestHash !== this.state.manifestHash) {
      const nextManifest: SyncManifest = {
        schemaVersion: 1,
        minSupportedVersion: APP_SCHEMA_VERSION,
        app: 'netty-code',
        deviceId: this.state.deviceId,
        updatedAt: iso,
        collections: nextCollections,
        sessions: nextSessions,
        ...(Object.keys(nextArchives).length ? { archives: nextArchives } : {})
      }
      const uploaded = await uploadObject('manifest.json', nextManifest)
      if (uploaded?.etag) this.state.manifestEtag = uploaded.etag
      this.state.manifestCache = nextManifest
      this.state.archives = nextArchives
      this.state.manifestHash = manifestHash
    }
  }

  private accountBinding(account: SyncAccount): string {
    return accountSubHash(account.sub)
  }

  /** GET manifest.json with `If-None-Match`; 304 Not Modified reuses the cached parsed manifest. */
  private async fetchManifest(token: string, manifestFile: DriveFileMeta): Promise<SyncManifest> {
    const cached = this.state.manifestCache
    const cachedValid = cached ? syncManifestSchema.safeParse(cached) : null
    if (this.state.manifestEtag && this.transport.downloadConditional && cachedValid?.success) {
      const conditional = await this.call(() =>
        this.transport.downloadConditional!(token, manifestFile.id, this.state.manifestEtag as string)
      )
      if (conditional.notModified) {
        if (conditional.etag) this.state.manifestEtag = conditional.etag
        this.log('info', 'manifest.json unchanged (304 Not Modified)')
        return cachedValid.data
      }
      this.state.manifestEtag = conditional.etag ?? manifestFile.etag
      const parsed = parseRemoteBytes(syncManifestSchema, conditional.bytes ?? Buffer.alloc(0))
      if (!parsed.ok) throw new Error(`manifest.json: ${parsed.error}`)
      this.state.manifestCache = parsed.value
      return parsed.value
    }
    const bytes = await this.call(() => this.transport.download(token, manifestFile.id))
    const parsed = parseRemoteBytes(syncManifestSchema, bytes)
    if (!parsed.ok) throw new Error(`manifest.json: ${parsed.error}`)
    this.state.manifestCache = parsed.value
    if (manifestFile.etag) this.state.manifestEtag = manifestFile.etag
    return parsed.value
  }

  /* ---------------- recovery: reset sync state (re-pull from cloud) ---------------- */

  async resetSyncState(): Promise<SyncResetResult> {
    const account = this.account
    if (!account) throw new Error('Sign in with Google first.')
    const deviceId = this.state.deviceId
    this.state = {
      version: 1,
      deviceId,
      lastSyncedAt: null,
      collections: {},
      syncedSessions: {},
      archivedSessions: {},
      archives: {}
    }
    this.touched.clear()
    this.keyVaultPassphrase = null
    this.keyVaultError = undefined
    this.lastError = undefined
    this.quotaFull = false
    this.updateRequired = false
    this.offline = false
    this.reauth = false
    this.rateLimitedUntil = 0
    this.breaker.recordSuccess()
    this.clearTimers()
    saveSyncState(account.accountDir, this.state)
    this.emit()
    const status = await this.syncNow()
    return { status, message: 'Sync state reset — re-pulled the latest state from Google Drive.' }
  }

  /* ---------------- encrypted key vault actions ---------------- */

  async keyVaultAction(input: KeyVaultActionInput): Promise<SyncStatus> {
    const account = this.account
    this.keyVaultError = undefined
    if (!account) {
      this.keyVaultError = 'Sign in with Google to use encrypted key sync.'
      this.emit()
      return this.status()
    }
    if (input.action === 'lock') {
      this.keyVaultPassphrase = null
      this.emit()
      return this.status()
    }
    if (input.action === 'disable') {
      this.settings = { ...this.settings, keySync: false }
      this.keyVaultPassphrase = null
      saveSyncSettings(account.accountDir, this.settings)
      try {
        const token = await this.deps.getAccessToken(account.sub)
        const files = await this.call(() => this.transport.list(token))
        const vaultFile = files.find((file) => file.name === 'vault.enc.json')
        if (vaultFile) await this.call(() => this.transport.removeFile(token, vaultFile.id))
        const manifestFile = files.find((file) => file.name === 'manifest.json')
        if (manifestFile) {
          const bytes = await this.call(() => this.transport.download(token, manifestFile.id))
          const parsed = parseRemoteBytes(syncManifestSchema, bytes)
          if (parsed.ok && parsed.value.collections.vault) {
            const next: SyncManifest = { ...parsed.value, updatedAt: this.iso(), collections: { ...parsed.value.collections } }
            delete next.collections.vault
            const encoded = encodeRemoteJson(next).bytes
            const updated = await this.call(() => this.transport.updateFile(token, manifestFile.id, encoded))
            if (updated.etag) this.state.manifestEtag = updated.etag
            this.state.manifestCache = next
            this.state.manifestHash = manifestFingerprint(next)
          }
        }
      } catch {
        // removing the cloud vault is best-effort; local flag is already off
      }
      delete this.state.collections.vault
      saveSyncState(account.accountDir, this.state)
      this.emit()
      return this.status()
    }

    const weak = validateSyncPassphrase(input.passphrase)
    if (weak) {
      this.keyVaultError = weak
      this.emit()
      return this.status()
    }
    const passphrase = input.passphrase as string
    try {
      const token = await this.deps.getAccessToken(account.sub)
      if (input.action === 'unlock') {
        const files = await this.call(() => this.transport.list(token))
        const vaultFile = files.find((file) => file.name === 'vault.enc.json')
        if (!vaultFile) {
          this.keyVaultError = 'No encrypted key vault exists in your Google Drive yet. Set one up on the device that has your API keys.'
          this.emit()
          return this.status()
        }
        const bytes = await this.call(() => this.transport.download(token, vaultFile.id))
        const parsed = parseRemoteBytes(encryptedKeyBundleSchema, bytes)
        if (!parsed.ok) {
          this.keyVaultError = parsed.error
          this.emit()
          return this.status()
        }
        const keys = decryptKeyBundle(parsed.value, passphrase, this.accountBinding(account))
        const imported = await this.deps.importProviderKeys(keys)
        this.keyVaultPassphrase = passphrase
        this.keyVaultKeyCount = imported
        this.settings = { ...this.settings, keySync: true }
        saveSyncSettings(account.accountDir, this.settings)
        this.state.collections.vault = contentHash(keys)
        saveSyncState(account.accountDir, this.state)
        this.emit()
        await this.syncNow()
        return this.status()
      }
      // enable | rewrap: encrypt the LOCAL provider keys with the passphrase and upload.
      const keys = selectVaultKeys(await this.deps.exportProviderKeys())
      const bundle = encryptKeyBundle(keys, passphrase, this.accountBinding(account))
      const files = await this.call(() => this.transport.list(token))
      const existing = files.find((file) => file.name === 'vault.enc.json')
      const bytes = encodeRemoteJson(bundle).bytes
      if (existing) await this.call(() => this.transport.updateFile(token, existing.id, bytes))
      else await this.call(() => this.transport.createFile(token, { name: 'vault.enc.json', parents: ['appDataFolder'] }, bytes))
      this.keyVaultPassphrase = passphrase
      this.keyVaultKeyCount = Object.keys(keys).length
      this.settings = { ...this.settings, keySync: true }
      saveSyncSettings(account.accountDir, this.settings)
      this.state.collections.vault = contentHash(keys)
      saveSyncState(account.accountDir, this.state)
      this.emit()
      await this.syncNow()
      return this.status()
    } catch (error) {
      this.keyVaultError = error instanceof KeyVaultError ? error.message : errorMessage(error)
      this.emit()
      return this.status()
    }
  }

  /* ---------------- delete cloud backup ---------------- */

  async deleteCloudBackup(confirm: string): Promise<SyncStatus> {
    if (confirm !== 'DELETE CLOUD BACKUP') throw new Error('Type DELETE CLOUD BACKUP to confirm.')
    const account = this.account
    if (!account) throw new Error('Sign in with Google first.')
    const token = await this.deps.getAccessToken(account.sub)
    const files = await this.call(() => this.transport.list(token))
    const folders = files.filter((file) => file.mimeType === 'application/vnd.google-apps.folder')
    const folderIds = new Set(folders.map((folder) => folder.id))
    for (const file of files) {
      if (folderIds.has(file.id)) continue
      await this.call(() => this.transport.removeFile(token, file.id))
    }
    for (const folder of folders) {
      await this.call(() => this.transport.removeFile(token, folder.id))
    }
    this.state.syncedSessions = {}
    this.state.collections = {}
    this.state.archivedSessions = {}
    this.state.archives = {}
    delete this.state.manifestHash
    delete this.state.manifestEtag
    delete this.state.manifestCache
    this.state.lastSyncedAt = null
    saveSyncState(account.accountDir, this.state)
    this.touched.clear()
    this.lastError = undefined
    this.emit()
    return this.status()
  }
}
