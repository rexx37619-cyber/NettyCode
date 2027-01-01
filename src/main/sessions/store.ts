import { app } from 'electron'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  ChatMessage,
  ChatMode,
  ReasoningLevel,
  SessionRecord,
  SessionSummary,
  TabsUiState,
  TokenUsage
} from '@shared/types'
import { accountFile } from '../auth/accountPaths'
import { activeAccountId, activeUserData } from '../auth/accounts'
import { markAccountDataDirty } from '../sync/dirtyBus'

const EMPTY_UI: TabsUiState = { tabs: [], activeTabId: null }

const dbHandles = new Map<string, DatabaseSync>()

/** Bumped whenever the local SQLite layout changes. v1 = pre-hardening, v2 adds `sync_queue`. */
export const LOCAL_SCHEMA_VERSION = 2
const BUSY_TIMEOUT_MS = 5000

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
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
CREATE TABLE IF NOT EXISTS ui_state (id INTEGER PRIMARY KEY CHECK (id = 1), ui TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS session_tombstones (id TEXT PRIMARY KEY, deleted_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sync_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  entity_id TEXT,
  operation TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`

/** Stable SHA-256 of a session record (keys sorted) for sync diffing. */
export function sessionContentHash(record: SessionRecord): string {
  return createHash('sha256').update(canonicalJson(record)).digest('hex')
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
}

function dbPath(): string {
  return accountFile(activeUserData(), activeAccountId(), 'sessions.sqlite')
}

function legacySessionsFile(): string {
  return join(app.getPath('userData'), 'sessions.json')
}

function timestampSlug(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

/** `PRAGMA quick_check` on an open handle: true only when SQLite reports `ok`. */
export function quickCheckOk(db: DatabaseSync): boolean {
  try {
    const rows = db.prepare('PRAGMA quick_check').all() as Record<string, unknown>[]
    if (!rows.length) return false
    return rows.every((row) => String(Object.values(row)[0] ?? '').toLowerCase() === 'ok')
  } catch {
    return false
  }
}

function configurePragmas(db: DatabaseSync): void {
  try {
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = NORMAL')
  } catch {
    // Pragmas are best-effort; the DB still works without WAL.
  }
}

function metaValue(db: DatabaseSync, key: string): string | null {
  try {
    const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value?: string } | undefined
    return typeof row?.value === 'string' ? row.value : null
  } catch {
    return null
  }
}

function setMetaValue(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, value)
}

function hasTable(db: DatabaseSync, name: string): boolean {
  try {
    return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))
  } catch {
    return false
  }
}

/** Stored `localSchemaVersion`, or inferred 1 for a pre-hardening database / 0 for a new file. */
function storedSchemaVersion(db: DatabaseSync): number {
  const stored = metaValue(db, 'local_schema_version')
  if (stored && Number.isFinite(Number(stored))) return Number(stored)
  return hasTable(db, 'sessions') ? 1 : 0
}

function initSchema(db: DatabaseSync, path: string): void {
  const before = storedSchemaVersion(db)
  if (before > 0 && before < LOCAL_SCHEMA_VERSION) {
    // Timestamped pre-migration backup before touching the schema.
    try {
      copyFileSync(path, `${path}.pre-migration-${timestampSlug()}`)
    } catch {
      // Backup is best-effort; CREATE TABLE IF NOT EXISTS is additive and safe.
    }
  }
  db.exec(SCHEMA)
  if (before !== LOCAL_SCHEMA_VERSION) setMetaValue(db, 'local_schema_version', String(LOCAL_SCHEMA_VERSION))
}

/** Rename a corrupt DB (plus WAL/SHM sidecars) to `*.corrupt-<timestamp>` so startup never boot-loops. */
export function quarantineDbFile(path: string): string | null {
  const target = `${path}.corrupt-${timestampSlug()}`
  try {
    if (existsSync(path)) renameSync(path, target)
    for (const suffix of ['-wal', '-shm']) {
      try {
        if (existsSync(`${path}${suffix}`)) renameSync(`${path}${suffix}`, `${target}${suffix}`)
      } catch {
        // sidecar cleanup is best-effort
      }
    }
    return target
  } catch {
    return null
  }
}

/** Copy the latest clean snapshot (`<db>.bak`) over `path` if it passes quick_check. */
export function restoreCleanBackup(path: string): boolean {
  const backup = `${path}.bak`
  if (!existsSync(backup)) return false
  try {
    const probe = new DatabaseSync(backup)
    const ok = quickCheckOk(probe)
    try {
      probe.close()
    } catch {
      // already closed
    }
    if (!ok) return false
    copyFileSync(backup, path)
    for (const suffix of ['-wal', '-shm']) {
      try {
        if (existsSync(`${path}${suffix}`)) renameSync(`${path}${suffix}`, `${path}${suffix}.stale-${timestampSlug()}`)
      } catch {
        // best-effort
      }
    }
    return true
  } catch {
    return false
  }
}

/** Refresh the rolling clean backup snapshot (checkpoint WAL first so the copy is consistent). */
export function refreshCleanBackup(db: DatabaseSync, path: string): void {
  try {
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    } catch {
      // non-WAL databases still copy cleanly
    }
    copyFileSync(path, `${path}.bak`)
  } catch {
    // best-effort
  }
}

interface OpenDbResult {
  db: DatabaseSync
  recovered: boolean
  quarantined: boolean
  restoredFromBackup: boolean
}

function openDbAtDetailed(path: string): OpenDbResult {
  const existing = dbHandles.get(path)
  if (existing) return { db: existing, recovered: false, quarantined: false, restoredFromBackup: false }
  mkdirSync(dirname(path), { recursive: true })
  let db: DatabaseSync | null = null
  let quarantined = false
  let restoredFromBackup = false
  if (existsSync(path)) {
    try {
      const probe = new DatabaseSync(path)
      if (quickCheckOk(probe)) db = probe
      else {
        try {
          probe.close()
        } catch {
          // already closed
        }
      }
    } catch {
      db = null
    }
    if (!db) {
      quarantineDbFile(path)
      quarantined = true
      restoredFromBackup = restoreCleanBackup(path)
    }
  }
  if (!db) {
    try {
      db = new DatabaseSync(path)
    } catch {
      quarantineDbFile(path)
      db = new DatabaseSync(path)
      quarantined = true
    }
  }
  configurePragmas(db)
  initSchema(db, path)
  if (quarantined || !existsSync(`${path}.bak`)) refreshCleanBackup(db, path)
  dbHandles.set(path, db)
  return { db, recovered: quarantined, quarantined, restoredFromBackup }
}

function openDbAt(path: string): DatabaseSync {
  return openDbAtDetailed(path).db
}

function openDb(): DatabaseSync {
  const path = dbPath()
  const db = openDbAt(path)
  // One-time legacy migration: old `userData/sessions.json` becomes the guest
  // account's SQLite history. The legacy file is left untouched as a backup.
  if (activeAccountId() === 'local-default') {
    try {
      const migrated = db.prepare("SELECT value FROM meta WHERE key = 'legacy_migrated'").get() as { value?: string } | undefined
      const count = (db.prepare('SELECT COUNT(*) AS count FROM sessions').get() as { count?: number } | undefined)?.count ?? 0
      const legacyPath = legacySessionsFile()
      if (!migrated && count === 0 && existsSync(legacyPath)) {
        const raw = JSON.parse(readFileSync(legacyPath, 'utf8')) as { sessions?: SessionRecord[]; ui?: TabsUiState }
        if (Array.isArray(raw.sessions)) {
          for (const record of raw.sessions) {
            if (record && typeof record.id === 'string') upsertRecord(db, sanitizeRecord(record), { dirty: 1 })
          }
        }
        if (raw.ui && Array.isArray(raw.ui.tabs) && !db.prepare('SELECT 1 FROM ui_state WHERE id = 1').get()) {
          db.prepare('INSERT OR REPLACE INTO ui_state (id, ui) VALUES (1, ?)').run(JSON.stringify(raw.ui))
        }
        db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('legacy_migrated', ?)").run(new Date().toISOString())
      }
    } catch {
      // Legacy migration is best-effort; never block the session store.
    }
  }
  return db
}

function parseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

interface SessionRow {
  id: string
  title: string
  created_at: string
  updated_at: string
  model_id: string | null
  reasoning_level: string | null
  workspace_root: string | null
  mode: string | null
  total_usage: string | null
  messages: string
}

function rowToRecord(row: SessionRow): SessionRecord {
  const messages = parseJson<ChatMessage[]>(row.messages, [])
  const totalUsage = parseJson<TokenUsage | undefined>(row.total_usage, undefined)
  return {
    id: row.id,
    title: row.title,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.model_id ? { modelId: row.model_id } : {}),
    ...(row.reasoning_level ? { reasoningLevel: row.reasoning_level as ReasoningLevel } : {}),
    ...(row.workspace_root ? { workspaceRoot: row.workspace_root } : {}),
    ...(row.mode === 'chat' || row.mode === 'agent' ? { mode: row.mode as ChatMode } : {}),
    messages: Array.isArray(messages) ? messages : [],
    ...(totalUsage ? { totalUsage } : {})
  }
}

function upsertRecord(db: DatabaseSync, record: SessionRecord, options: { dirty: number; syncedHash?: string | null }): void {
  db.prepare(
    `INSERT INTO sessions (id, title, created_at, updated_at, model_id, reasoning_level, workspace_root, mode, total_usage, messages, dirty, synced_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       title = excluded.title,
       created_at = excluded.created_at,
       updated_at = excluded.updated_at,
       model_id = excluded.model_id,
       reasoning_level = excluded.reasoning_level,
       workspace_root = excluded.workspace_root,
       mode = excluded.mode,
       total_usage = excluded.total_usage,
       messages = excluded.messages,
       dirty = excluded.dirty,
       synced_hash = excluded.synced_hash`
  ).run(
    record.id,
    record.title,
    record.createdAt,
    record.updatedAt,
    record.modelId ?? null,
    record.reasoningLevel ?? null,
    record.workspaceRoot ?? null,
    record.mode ?? null,
    record.totalUsage ? JSON.stringify(record.totalUsage) : null,
    JSON.stringify(record.messages ?? []),
    options.dirty,
    options.syncedHash ?? null
  )
  db.prepare('DELETE FROM session_tombstones WHERE id = ?').run(record.id)
}

function deriveTitle(messages: ChatMessage[]): string {
  const first = messages.find((message) => message.role === 'user')
  if (!first) return 'New session'
  const clean = first.content.replace(/\s+/g, ' ').trim()
  return clean.length > 62 ? `${clean.slice(0, 59).trimEnd()}…` : clean || 'New session'
}

function summarize(record: SessionRecord): SessionSummary {
  const last = [...record.messages].reverse().find((message) => message.content.trim())
  return {
    id: record.id,
    title: record.title,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    messageCount: record.messages.length,
    preview: last ? last.content.replace(/\s+/g, ' ').trim().slice(0, 120) : '',
    modelId: record.modelId,
    ...(record.mode ? { mode: record.mode } : {}),
    totalUsage: record.totalUsage
  }
}

/** Only persist the known transcript fields — never secrets, auth tokens, or raw IPC payloads. */
export function sanitizeRecord(record: SessionRecord): SessionRecord {
  const messages: ChatMessage[] = (Array.isArray(record.messages) ? record.messages : []).slice(-1000).map((message) => ({
    id: message.id,
    role: message.role,
    content: typeof message.content === 'string' ? message.content : '',
    ...(message.reasoning ? { reasoning: message.reasoning } : {}),
    ...(message.reasoningDetails !== undefined ? { reasoningDetails: message.reasoningDetails } : {}),
    ...(message.turnId ? { turnId: message.turnId } : {}),
    ...(typeof message.elapsedMs === 'number' && Number.isFinite(message.elapsedMs) && message.elapsedMs >= 0
      ? { elapsedMs: Math.round(message.elapsedMs) }
      : {}),
    ...(message.outcome === 'done' || message.outcome === 'stopped' || message.outcome === 'failed'
      ? { outcome: message.outcome }
      : {}),
    ...(message.error
      ? {
          error: {
            message: message.error.message,
            ...(message.error.detail ? { detail: message.error.detail } : {}),
            ...(message.error.code ? { code: message.error.code } : {}),
            ...(typeof message.error.status === 'number' ? { status: message.error.status } : {}),
            ...(message.error.providerId ? { providerId: message.error.providerId } : {}),
            ...(message.error.modelId ? { modelId: message.error.modelId } : {}),
            ...(message.error.hint ? { hint: message.error.hint } : {}),
            ...(typeof message.error.elapsedMs === 'number' ? { elapsedMs: Math.round(message.error.elapsedMs) } : {})
          }
        }
      : {}),
    ...(message.usage
      ? {
          usage: {
            promptTokens: message.usage.promptTokens,
            completionTokens: message.usage.completionTokens,
            ...(typeof message.usage.reasoningTokens === 'number' ? { reasoningTokens: message.usage.reasoningTokens } : {}),
            ...(typeof message.usage.cachedTokens === 'number' ? { cachedTokens: message.usage.cachedTokens } : {}),
            totalTokens: message.usage.totalTokens
          }
        }
      : {}),
    ...(message.toolCalls?.length
      ? {
          toolCalls: message.toolCalls.map((tool) => ({
            id: tool.id,
            name: tool.name,
            arguments: tool.arguments,
            summary: tool.summary,
            status: tool.status,
            result: tool.result,
            ...(tool.images?.length ? { images: tool.images.slice(0, 8) } : {})
          }))
        }
      : {}),
    createdAt: message.createdAt
  }))
  return {
    id: record.id,
    title: String(record.title ?? 'New session').slice(0, 200),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    modelId: record.modelId,
    reasoningLevel: record.reasoningLevel,
    workspaceRoot: record.workspaceRoot,
    ...(record.mode === 'chat' || record.mode === 'agent' ? { mode: record.mode } : {}),
    messages,
    totalUsage: record.totalUsage
  }
}

export interface SaveSessionInput {
  id: string
  title?: string
  messages: ChatMessage[]
  modelId?: string
  reasoningLevel?: ReasoningLevel
  workspaceRoot?: string
  mode?: ChatMode
  totalUsage?: TokenUsage
}

export async function listSessions(): Promise<SessionSummary[]> {
  const db = openDb()
  const rows = db
    .prepare('SELECT id, title, created_at, updated_at, model_id, reasoning_level, workspace_root, mode, total_usage, messages FROM sessions')
    .all() as unknown as SessionRow[]
  return rows
    .map((row) => summarize(rowToRecord(row)))
    .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
}

export async function loadSession(id: string): Promise<SessionRecord | null> {
  const db = openDb()
  const row = db
    .prepare('SELECT id, title, created_at, updated_at, model_id, reasoning_level, workspace_root, mode, total_usage, messages FROM sessions WHERE id = ?')
    .get(id) as unknown as SessionRow | undefined
  return row ? rowToRecord(row) : null
}

export async function saveSession(input: SaveSessionInput): Promise<SessionSummary> {
  const db = openDb()
  const existingRow = db
    .prepare('SELECT id, title, created_at, updated_at, model_id, reasoning_level, workspace_root, mode, total_usage, messages FROM sessions WHERE id = ?')
    .get(input.id) as unknown as SessionRow | undefined
  const existing = existingRow ? rowToRecord(existingRow) : null
  const now = new Date().toISOString()
  const explicitTitle = input.title?.trim()
  const title =
    explicitTitle && explicitTitle !== 'New session'
      ? explicitTitle
      : existing && existing.title && existing.title !== 'New session' && existing.messages.length > 0
        ? existing.title
        : deriveTitle(input.messages)
  const record: SessionRecord = sanitizeRecord({
    id: input.id,
    title,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    modelId: input.modelId ?? existing?.modelId,
    reasoningLevel: input.reasoningLevel ?? existing?.reasoningLevel,
    workspaceRoot: input.workspaceRoot ?? existing?.workspaceRoot,
    mode: input.mode ?? existing?.mode,
    messages: input.messages,
    totalUsage: input.totalUsage ?? existing?.totalUsage
  })
  upsertRecord(db, record, { dirty: 1 })
  // Keep the persisted history bounded (oldest rows beyond 500 are dropped).
  db.exec(
    "DELETE FROM sessions WHERE id IN (SELECT id FROM sessions ORDER BY updated_at DESC LIMIT -1 OFFSET 500)"
  )
  enqueueSyncMutation('sessions', 'upsert', record.id)
  markAccountDataDirty('sessions')
  return summarize(record)
}

export async function renameSession(id: string, title: string): Promise<SessionSummary | null> {
  const db = openDb()
  const row = db
    .prepare('SELECT id, title, created_at, updated_at, model_id, reasoning_level, workspace_root, mode, total_usage, messages FROM sessions WHERE id = ?')
    .get(id) as unknown as SessionRow | undefined
  if (!row) return null
  const record = rowToRecord(row)
  record.title = title.trim().slice(0, 200) || 'New session'
  record.updatedAt = new Date().toISOString()
  upsertRecord(db, record, { dirty: 1 })
  enqueueSyncMutation('sessions', 'upsert', id)
  markAccountDataDirty('sessions')
  try {
    const uiRow = db.prepare('SELECT ui FROM ui_state WHERE id = 1').get() as { ui?: string } | undefined
    const ui = parseJson<TabsUiState>(uiRow?.ui, { ...EMPTY_UI })
    ui.tabs = (ui.tabs ?? []).map((tab) => (tab.sessionId === id ? { ...tab, title: record.title } : tab))
    db.prepare('INSERT OR REPLACE INTO ui_state (id, ui) VALUES (1, ?)').run(JSON.stringify(ui))
  } catch {
    // tabs UI stays as-is
  }
  return summarize(record)
}

export async function deleteSession(id: string): Promise<TabsUiState> {
  const db = openDb()
  db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
  db.prepare('INSERT OR REPLACE INTO session_tombstones (id, deleted_at) VALUES (?, ?)').run(id, new Date().toISOString())
  enqueueSyncMutation('sessions', 'delete', id)
  markAccountDataDirty('sessions')
  const uiRow = db.prepare('SELECT ui FROM ui_state WHERE id = 1').get() as { ui?: string } | undefined
  const ui = parseJson<TabsUiState>(uiRow?.ui, { ...EMPTY_UI })
  const nextTabs = (ui.tabs ?? []).filter((tab) => tab.sessionId !== id)
  const removedActive = !nextTabs.some((tab) => tab.id === ui.activeTabId)
  const nextUi: TabsUiState = {
    tabs: nextTabs,
    activeTabId: removedActive ? nextTabs[0]?.id ?? null : ui.activeTabId
  }
  db.prepare('INSERT OR REPLACE INTO ui_state (id, ui) VALUES (1, ?)').run(JSON.stringify(nextUi))
  return nextUi
}

export async function getTabsUi(): Promise<TabsUiState> {
  const db = openDb()
  const uiRow = db.prepare('SELECT ui FROM ui_state WHERE id = 1').get() as { ui?: string } | undefined
  return parseJson<TabsUiState>(uiRow?.ui, { ...EMPTY_UI })
}

export async function setTabsUi(ui: TabsUiState): Promise<void> {
  const db = openDb()
  db.prepare('INSERT OR REPLACE INTO ui_state (id, ui) VALUES (1, ?)').run(JSON.stringify(ui))
}

/* ---------------- sync / backup helpers ---------------- */

export interface SessionSyncRow {
  id: string
  updatedAt: string
  contentHash: string
  dirty: boolean
  syncedHash: string | null
}

export function sessionSyncRows(): SessionSyncRow[] {
  const db = openDb()
  const rows = db
    .prepare('SELECT id, title, created_at, updated_at, model_id, reasoning_level, workspace_root, mode, total_usage, messages, dirty, synced_hash FROM sessions')
    .all() as unknown as (SessionRow & { dirty: number; synced_hash: string | null })[]
  return rows.map((row) => {
    const record = rowToRecord(row)
    return {
      id: row.id,
      updatedAt: row.updated_at,
      contentHash: sessionContentHash(record),
      dirty: row.dirty === 1,
      syncedHash: row.synced_hash ?? null
    }
  })
}

export function markSessionsSynced(entries: { id: string; hash: string }[]): void {
  const db = openDb()
  const statement = db.prepare('UPDATE sessions SET dirty = 0, synced_hash = ? WHERE id = ?')
  for (const entry of entries) statement.run(entry.hash, entry.id)
}

export function listSessionTombstones(): { id: string; deletedAt: string }[] {
  const db = openDb()
  const rows = db.prepare('SELECT id, deleted_at FROM session_tombstones').all() as unknown as { id: string; deleted_at: string }[]
  return rows.map((row) => ({ id: row.id, deletedAt: row.deleted_at }))
}

export function clearSessionTombstones(ids: string[]): void {
  const db = openDb()
  const statement = db.prepare('DELETE FROM session_tombstones WHERE id = ?')
  for (const id of ids) statement.run(id)
}

export function listAllSessionRecords(): SessionRecord[] {
  const db = openDb()
  const rows = db
    .prepare('SELECT id, title, created_at, updated_at, model_id, reasoning_level, workspace_root, mode, total_usage, messages FROM sessions ORDER BY updated_at DESC')
    .all() as unknown as SessionRow[]
  return rows.map(rowToRecord)
}

export function countSessions(): number {
  const db = openDb()
  return (db.prepare('SELECT COUNT(*) AS count FROM sessions').get() as { count?: number } | undefined)?.count ?? 0
}

/** Import a record that was already validated/synced (dirty=0 unless asked). */
export function upsertSessionRecord(record: SessionRecord, options: { dirty?: boolean; syncedHash?: string | null } = {}): void {
  const db = openDb()
  const clean = sanitizeRecord(record)
  upsertRecord(db, clean, { dirty: options.dirty ? 1 : 0, syncedHash: options.syncedHash ?? null })
}

/** Close every open SQLite handle (account switch / shutdown). */
export function resetSessionStore(): void {
  for (const db of dbHandles.values()) {
    try {
      db.close()
    } catch {
      // already closed
    }
  }
  dbHandles.clear()
}

/* ---------------- Durable sync queue (survives restarts / offline) ---------------- */

export interface SyncQueueEntry {
  id: number
  kind: string
  entityId: string | null
  operation: string
  createdAt: string
}

/**
 * Record a local mutation in the durable `sync_queue` table so offline / failed
 * sync work is never lost when the app restarts. Never throws into a local write.
 */
export function enqueueSyncMutation(kind: string, operation: string, entityId?: string | null): void {
  try {
    const db = openDb()
    db.prepare('INSERT INTO sync_queue (kind, entity_id, operation, created_at) VALUES (?, ?, ?, ?)').run(
      String(kind).slice(0, 40),
      entityId ? String(entityId).slice(0, 200) : null,
      String(operation).slice(0, 40),
      new Date().toISOString()
    )
  } catch {
    // The dirty flag on the row still triggers the next sync even if the queue write fails.
  }
}

export function listSyncQueue(): SyncQueueEntry[] {
  const db = openDb()
  const rows = db
    .prepare('SELECT id, kind, entity_id, operation, created_at FROM sync_queue ORDER BY id ASC')
    .all() as unknown as { id: number; kind: string; entity_id: string | null; operation: string; created_at: string }[]
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    entityId: row.entity_id,
    operation: row.operation,
    createdAt: row.created_at
  }))
}

export function syncQueueCount(): number {
  try {
    const db = openDb()
    return (db.prepare('SELECT COUNT(*) AS count FROM sync_queue').get() as { count?: number } | undefined)?.count ?? 0
  } catch {
    return 0
  }
}

export function clearSyncQueue(): void {
  try {
    openDb().exec('DELETE FROM sync_queue')
  } catch {
    // best-effort
  }
}

/* ---------------- Local database repair (corrupt → quarantine → restore backup) ---------------- */

export interface DbRepairResult {
  ok: boolean
  repaired: boolean
  quarantined: boolean
  restoredFromBackup: boolean
  localSchemaVersion: number
  message: string
}

/**
 * Repair the ACTIVE account's sessions database:
 * close its handle, run `PRAGMA quick_check`; a corrupt file is quarantined as
 * `*.corrupt-<timestamp>` and the latest clean backup snapshot (`<db>.bak`) is
 * restored (or a fresh database is created when none is available).
 */
export function repairCurrentAccountDb(): DbRepairResult {
  const path = dbPath()
  const handle = dbHandles.get(path)
  if (handle) {
    try {
      handle.close()
    } catch {
      // already closed
    }
    dbHandles.delete(path)
  }
  if (existsSync(path)) {
    try {
      const probe = new DatabaseSync(path)
      const healthy = quickCheckOk(probe)
      if (healthy) {
        try {
          probe.exec('VACUUM')
        } catch {
          // vacuum is optional
        }
      }
      try {
        probe.close()
      } catch {
        // already closed
      }
    } catch {
      // openDbAtDetailed will quarantine it below
    }
  }
  const result = openDbAtDetailed(path)
  refreshCleanBackup(result.db, path)
  const message = result.quarantined
    ? result.restoredFromBackup
      ? 'Local database was corrupt — quarantined and restored from the last clean backup.'
      : 'Local database was corrupt — quarantined and a fresh database was created.'
    : 'Local database check passed — local data is healthy.'
  return {
    ok: true,
    repaired: result.quarantined,
    quarantined: result.quarantined,
    restoredFromBackup: result.restoredFromBackup,
    localSchemaVersion: storedSchemaVersion(result.db),
    message
  }
}

/** Read all session records from an arbitrary sessions.sqlite file (migration/backup). */
export function readSessionRecordsFromDbFile(path: string): SessionRecord[] {
  if (!existsSync(path)) return []
  const db = openDbAt(path)
  const rows = db
    .prepare('SELECT id, title, created_at, updated_at, model_id, reasoning_level, workspace_root, mode, total_usage, messages FROM sessions')
    .all() as unknown as SessionRow[]
  return rows.map(rowToRecord)
}

/** Write records into an arbitrary sessions.sqlite file (guest → Google merge). */
export function writeSessionRecordsToDbFile(path: string, records: SessionRecord[], options: { dirty?: boolean } = {}): void {
  const db = openDbAt(path)
  for (const record of records) upsertRecord(db, sanitizeRecord(record), { dirty: options.dirty === false ? 0 : 1 })
}

/** Count sessions in an arbitrary sessions.sqlite file without creating it. */
export function countSessionsInDbFile(path: string): number {
  if (!existsSync(path)) return 0
  try {
    const db = openDbAt(path)
    return (db.prepare('SELECT COUNT(*) AS count FROM sessions').get() as { count?: number } | undefined)?.count ?? 0
  } catch {
    return 0
  }
}

/**
 * Adopt legacy `userData/sessions.json` into the guest account's SQLite DB
 * (used by first-sign-in detection and migration). The legacy file is never
 * modified or deleted — it stays as a backup.
 */
export function adoptLegacySessionsJson(userData: string, legacyPath: string = join(userData, 'sessions.json')): number {
  if (!existsSync(legacyPath)) return 0
  const guestDbPath = accountFile(userData, 'local-default', 'sessions.sqlite')
  try {
    const raw = JSON.parse(readFileSync(legacyPath, 'utf8')) as { sessions?: SessionRecord[]; ui?: TabsUiState }
    const db = openDbAt(guestDbPath)
    const existing = (db.prepare('SELECT COUNT(*) AS count FROM sessions').get() as { count?: number } | undefined)?.count ?? 0
    if (existing === 0 && Array.isArray(raw.sessions)) {
      for (const record of raw.sessions) {
        if (record && typeof record.id === 'string') upsertRecord(db, sanitizeRecord(record), { dirty: 1 })
      }
      if (raw.ui && Array.isArray(raw.ui.tabs) && !db.prepare('SELECT 1 FROM ui_state WHERE id = 1').get()) {
        db.prepare('INSERT OR REPLACE INTO ui_state (id, ui) VALUES (1, ?)').run(JSON.stringify(raw.ui))
      }
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('legacy_migrated', ?)").run(new Date().toISOString())
    }
    return (db.prepare('SELECT COUNT(*) AS count FROM sessions').get() as { count?: number } | undefined)?.count ?? 0
  } catch {
    return 0
  }
}