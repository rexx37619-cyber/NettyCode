import { createHash } from 'node:crypto'
import { gunzipSync, gzipSync } from 'node:zlib'
import { z } from 'zod'
import type {
  FallbackEntry,
  McpServerConfig,
  ProfileSettings,
  ProviderCatalogEntry,
  ProviderConfig,
  SessionRecord,
  Settings,
  TokenUsage
} from '@shared/types'
import { sessionRecordSchema, sessionMessageSchema } from '@shared/schemas'

/**
 * Pure cloud-sync core: manifest shape, gzip/JSON codecs, strict Zod
 * validation of everything downloaded from Drive, session merge/conflict
 * planning and secret-free provider / portable MCP snapshots.
 */

export const SYNC_SCHEMA_VERSION = 1
/** This build's schema version — compared against remote `manifest.minSupportedVersion`. */
export const APP_SCHEMA_VERSION = SYNC_SCHEMA_VERSION
/** Hard cap for any single downloaded/uploaded JSON file from Drive. */
export const MAX_REMOTE_JSON_BYTES = 2 * 1024 * 1024
/** Per-file byte limit for session files and every other synced object. */
export const MAX_SYNC_FILE_BYTES = MAX_REMOTE_JSON_BYTES
/** Files larger than this are gzip-compressed before upload. */
export const GZIP_THRESHOLD_BYTES = 16_000
/** Maximum number of entries a remote manifest may index (protects against runaway/abusive manifests). */
export const MAX_MANIFEST_ENTRIES = 5000
/** Sessions untouched for 30+ days are archived into monthly `archive/<YYYY-MM>.json.gz` bundles. */
export const COLD_SESSION_DAYS = 30
export const COLD_SESSION_MS = COLD_SESSION_DAYS * 24 * 60 * 60 * 1000
/** Remote session-file deletions per sync pass (bounds HTTP calls when archiving many cold sessions). */
export const MAX_ARCHIVE_DELETES_PER_PASS = 50

export type SyncCollectionKey = 'settings' | 'providers' | 'mcp'

export const syncCollectionRevisionSchema = z
  .object({
    hash: z.string().min(8).max(80),
    updatedAt: z.string().max(64),
    deviceId: z.string().max(100).optional()
  })
  .strict()

export const syncManifestSessionSchema = z
  .object({
    hash: z.string().min(8).max(80),
    updatedAt: z.string().max(64)
  })
  .strict()

export const syncManifestSchema = z
  .object({
    schemaVersion: z.number().int().min(1).max(10),
    /** Remote minimum app schema needed: newer than ours → read-only "Update required (sync paused)". */
    minSupportedVersion: z.number().int().min(1).max(100).optional(),
    app: z.literal('netty-code'),
    deviceId: z.string().min(1).max(100),
    updatedAt: z.string().max(64),
    collections: z
      .object({
        settings: syncCollectionRevisionSchema.optional(),
        providers: syncCollectionRevisionSchema.optional(),
        mcp: syncCollectionRevisionSchema.optional(),
        vault: syncCollectionRevisionSchema.optional()
      })
      .strict(),
    sessions: z.record(z.string().min(1).max(100), syncManifestSessionSchema),
    /** Monthly cold-session archives (`archive/<YYYY-MM>.json.gz`). */
    archives: z.record(z.string().min(1).max(10), syncManifestSessionSchema).optional()
  })
  .strict()
  .refine(
    (manifest) => Object.keys(manifest.sessions).length <= MAX_MANIFEST_ENTRIES,
    { message: `manifest.json indexes more than ${MAX_MANIFEST_ENTRIES} sessions` }
  )

export type SyncManifest = z.infer<typeof syncManifestSchema>
export type SyncCollectionRevision = z.infer<typeof syncCollectionRevisionSchema>

/* ---------------- hashing + codec ---------------- */

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`
}

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex')
}

export function contentHash(value: unknown): string {
  return sha256Hex(canonicalJson(value))
}

export function encodeRemoteJson(value: unknown): { bytes: Buffer; compressed: boolean } {
  const raw = Buffer.from(JSON.stringify(value), 'utf8')
  if (raw.length < GZIP_THRESHOLD_BYTES) return { bytes: raw, compressed: false }
  return { bytes: gzipSync(raw, { level: 6 }), compressed: true }
}

export type DecodeResult = { ok: true; value: unknown; compressed: boolean } | { ok: false; error: string }

/** Decode a downloaded Drive file: size cap, optional gzip (magic bytes), then JSON.parse. */
export function decodeRemoteJsonBytes(bytes: Buffer | Uint8Array, maxBytes: number = MAX_REMOTE_JSON_BYTES): DecodeResult {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  if (buffer.length > maxBytes) {
    return { ok: false, error: `Remote file is too large (${buffer.length} bytes > ${maxBytes} byte limit).` }
  }
  const compressed = buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b
  let payload: Buffer = buffer
  if (compressed) {
    try {
      payload = gunzipSync(buffer, { maxOutputLength: maxBytes })
    } catch (error) {
      return { ok: false, error: `Remote file could not be decompressed: ${error instanceof Error ? error.message : String(error)}` }
    }
    if (payload.length > maxBytes) return { ok: false, error: 'Decompressed remote file exceeds the size limit.' }
  }
  try {
    return { ok: true, value: JSON.parse(payload.toString('utf8')), compressed }
  } catch (error) {
    return { ok: false, error: `Remote file is not valid JSON: ${error instanceof Error ? error.message : String(error)}` }
  }
}

export type ZodBytesResult<T> = { ok: true; value: T; compressed: boolean } | { ok: false; error: string }

export function parseRemoteBytes<T>(schema: z.ZodType<T>, bytes: Buffer | Uint8Array, maxBytes: number = MAX_REMOTE_JSON_BYTES): ZodBytesResult<T> {
  const decoded = decodeRemoteJsonBytes(bytes, maxBytes)
  if (!decoded.ok) return decoded
  const parsed = schema.safeParse(decoded.value)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path?.length ? ` at ${issue.path.join('.')}` : ''
    return { ok: false, error: `Remote JSON failed validation${path}: ${issue?.message ?? 'invalid shape'}` }
  }
  return { ok: true, value: parsed.data, compressed: decoded.compressed }
}

/* ---------------- sessions ---------------- */

export const remoteSessionFileSchema = z
  .object({
    schemaVersion: z.literal(1),
    session: sessionRecordSchema
  })
  .strict()

export type RemoteSessionFile = z.infer<typeof remoteSessionFileSchema>

export function makeRemoteSessionFile(record: SessionRecord): RemoteSessionFile {
  return { schemaVersion: 1, session: record }
}

export interface SessionLocalRow {
  id: string
  updatedAt: string
  contentHash: string
  dirty: boolean
  syncedHash: string | null
  /** Present when the record is needed to make conflict copies. */
  record?: SessionRecord
}

export interface SessionRemoteEntry {
  hash: string
  updatedAt: string
}

export type SessionMergeAction = 'in-sync' | 'push' | 'pull' | 'push-preserve-local' | 'pull-preserve-remote'

export interface SessionMergeDecision {
  action: SessionMergeAction
  /** Keep the local copy as a "<title> (conflict copy)" session before replacing it. */
  preserveLocal: boolean
  /** Keep the remote copy as a "<title> (conflict copy)" session. */
  preserveRemote: boolean
}

/**
 * Decide what to do with one session given local state, remote state and the
 * hash recorded at the last successful sync.
 */
export function decideSessionMerge(input: {
  local?: Pick<SessionLocalRow, 'contentHash' | 'updatedAt' | 'syncedHash' | 'dirty'>
  remote?: SessionRemoteEntry
  syncedHash?: string | null
}): SessionMergeDecision {
  const { local, remote } = input
  const synced = input.syncedHash ?? local?.syncedHash ?? null
  if (local && remote) {
    if (local.contentHash === remote.hash) return { action: 'in-sync', preserveLocal: false, preserveRemote: false }
    const localChanged = !synced || local.contentHash !== synced
    const remoteChanged = !synced || remote.hash !== synced
    if (!localChanged && remoteChanged) return { action: 'pull', preserveLocal: false, preserveRemote: false }
    if (localChanged && !remoteChanged) return { action: 'push', preserveLocal: false, preserveRemote: false }
    // Both sides changed since the last sync (or first sync with no common base): newer wins.
    if (local.updatedAt >= remote.updatedAt) {
      return { action: 'push-preserve-local', preserveLocal: false, preserveRemote: true }
    }
    return { action: 'pull-preserve-remote', preserveLocal: true, preserveRemote: false }
  }
  if (remote && !local) return { action: 'pull', preserveLocal: false, preserveRemote: false }
  if (local && !remote) return { action: 'push', preserveLocal: false, preserveRemote: false }
  return { action: 'in-sync', preserveLocal: false, preserveRemote: false }
}

export function conflictCopyTitle(title: string): string {
  const base = String(title ?? 'Session').trim() || 'Session'
  const suffix = ' (conflict copy)'
  const room = 200 - suffix.length
  return `${base.slice(0, room).trimEnd()}${suffix}`
}

/** Build the losing version as a new local session so zero messages are ever lost. */
export function makeConflictCopy(record: SessionRecord, newId: string, now: string = new Date().toISOString()): SessionRecord {
  return {
    ...record,
    id: newId,
    title: conflictCopyTitle(record.title),
    createdAt: now,
    updatedAt: now
  }
}

export interface SessionSyncPlan {
  /** Local sessions that should be uploaded as the active copy. */
  push: string[]
  /** Remote sessions that should replace local (or be imported). */
  pull: string[]
  /** Sessions already identical on both sides. */
  inSync: string[]
  /** Remote session files that should be deleted (deleted locally, never pushed). */
  deleteRemote: string[]
  /** Conflicts where the losing copy must be preserved locally. */
  conflicts: { id: string; action: SessionMergeAction; keepRemoteCopy: boolean }[]
}

/**
 * Manifest diffing for sessions: compares local rows + tombstones against the
 * remote manifest index and produces the per-session push/pull/conflict plan.
 * Only changed sessions are ever uploaded.
 */
export function planSessionsSync(input: {
  local: SessionLocalRow[]
  remote: Record<string, SessionRemoteEntry>
  tombstones?: string[]
  syncedHashes?: Record<string, string>
}): SessionSyncPlan {
  const plan: SessionSyncPlan = { push: [], pull: [], inSync: [], deleteRemote: [], conflicts: [] }
  const remote = input.remote ?? {}
  const tombstones = new Set(input.tombstones ?? [])
  const localById = new Map(input.local.map((row) => [row.id, row]))

  for (const id of tombstones) {
    if (remote[id]) plan.deleteRemote.push(id)
  }
  for (const row of input.local) {
    if (tombstones.has(row.id)) continue
    const entry = remote[row.id]
    if (!entry) {
      plan.push.push(row.id)
      continue
    }
    const decision = decideSessionMerge({
      local: row,
      remote: entry,
      syncedHash: input.syncedHashes?.[row.id] ?? row.syncedHash
    })
    if (decision.action === 'in-sync') {
      plan.inSync.push(row.id)
    } else if (decision.action === 'push') {
      plan.push.push(row.id)
    } else if (decision.action === 'pull') {
      plan.pull.push(row.id)
    } else if (decision.action === 'push-preserve-local') {
      plan.push.push(row.id)
      plan.conflicts.push({ id: row.id, action: decision.action, keepRemoteCopy: decision.preserveRemote })
    } else {
      plan.pull.push(row.id)
      plan.conflicts.push({ id: row.id, action: decision.action, keepRemoteCopy: decision.preserveRemote })
    }
  }
  for (const id of Object.keys(remote)) {
    if (localById.has(id) || tombstones.has(id)) continue
    plan.pull.push(id)
  }
  return plan
}

/* ---------------- settings snapshot ---------------- */

const profileSyncSchema = z
  .object({
    displayName: z.string().max(200).optional(),
    handle: z.string().max(100).optional(),
    avatarColor: z.string().max(40).optional(),
    instructions: z.string().max(20_000).optional()
  })
  .strict()

const fallbackEntrySchema = z.object({ providerId: z.string().min(1).max(100), modelId: z.string().max(200) }).strict()

const syncableSettingsSchema = z
  .object({
    providerId: z.string().max(100).optional(),
    baseUrl: z.string().max(500).optional(),
    modelId: z.string().max(200).optional(),
    route: z.enum(['chat_completions', 'responses']).optional(),
    theme: z.enum(['dark', 'light']).optional(),
    reasoningLevel: z.enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional(),
    showReasoning: z.boolean().optional(),
    fallbacks: z.array(fallbackEntrySchema).max(6).optional(),
    fallbackChain: z.boolean().optional(),
    viewDensity: z.enum(['verbose', 'normal', 'summary']).optional(),
    followSystemTheme: z.boolean().optional(),
    fontSize: z.number().min(8).max(40).optional(),
    readingWidth: z.number().min(400).max(2000).optional(),
    reducedMotion: z.boolean().optional(),
    typographyMode: z.enum(['claude', 'all-serif', 'custom']).optional(),
    language: z.enum(['en', 'es', 'fr', 'de', 'pt', 'ja', 'zh']).optional(),
    recentsOpen: z.boolean().optional(),
    profile: profileSyncSchema.optional()
  })
  .strict()

export type SyncableSettings = z.infer<typeof syncableSettingsSchema>

export const remoteSettingsPayloadSchema = z
  .object({
    schemaVersion: z.literal(1),
    updatedAt: z.string().max(64),
    deviceId: z.string().max(100).optional(),
    settings: syncableSettingsSchema
  })
  .strict()

export function pickSyncableSettings(settings: Settings): SyncableSettings {
  const picked: SyncableSettings = {
    providerId: settings.providerId,
    baseUrl: settings.baseUrl,
    modelId: settings.modelId,
    route: settings.route,
    theme: settings.theme,
    reasoningLevel: settings.reasoningLevel,
    showReasoning: settings.showReasoning,
    fallbacks: settings.fallbacks ?? [],
    fallbackChain: settings.fallbackChain,
    viewDensity: settings.viewDensity,
    followSystemTheme: settings.followSystemTheme,
    fontSize: settings.fontSize,
    readingWidth: settings.readingWidth,
    reducedMotion: settings.reducedMotion,
    typographyMode: settings.typographyMode,
    language: settings.language,
    recentsOpen: settings.recentsOpen,
    profile: {
      displayName: settings.profile?.displayName ?? '',
      handle: settings.profile?.handle ?? '',
      avatarColor: settings.profile?.avatarColor ?? '#d47454',
      instructions: settings.profile?.instructions ?? ''
    }
  }
  return syncableSettingsSchema.parse(picked)
}

/** Merge synced UI preferences onto local settings — device-specific fields stay local. */
export function mergeSyncableSettings(local: Settings, remote: SyncableSettings): Settings {
  const nextProfile: ProfileSettings = {
    ...local.profile,
    ...(remote.profile?.displayName !== undefined ? { displayName: remote.profile.displayName } : {}),
    ...(remote.profile?.handle !== undefined ? { handle: remote.profile.handle } : {}),
    ...(remote.profile?.avatarColor !== undefined ? { avatarColor: remote.profile.avatarColor } : {}),
    ...(remote.profile?.instructions !== undefined ? { instructions: remote.profile.instructions } : {})
  }
  const fallbacks: FallbackEntry[] | undefined = remote.fallbacks
  return {
    ...local,
    ...(remote.providerId !== undefined ? { providerId: remote.providerId } : {}),
    ...(remote.baseUrl !== undefined ? { baseUrl: remote.baseUrl } : {}),
    ...(remote.modelId !== undefined ? { modelId: remote.modelId } : {}),
    ...(remote.route !== undefined ? { route: remote.route } : {}),
    ...(remote.theme !== undefined ? { theme: remote.theme } : {}),
    ...(remote.reasoningLevel !== undefined ? { reasoningLevel: remote.reasoningLevel } : {}),
    ...(remote.showReasoning !== undefined ? { showReasoning: remote.showReasoning } : {}),
    ...(fallbacks !== undefined ? { fallbacks } : {}),
    ...(remote.fallbackChain !== undefined ? { fallbackChain: remote.fallbackChain } : {}),
    ...(remote.viewDensity !== undefined ? { viewDensity: remote.viewDensity } : {}),
    ...(remote.followSystemTheme !== undefined ? { followSystemTheme: remote.followSystemTheme } : {}),
    ...(remote.fontSize !== undefined ? { fontSize: remote.fontSize } : {}),
    ...(remote.readingWidth !== undefined ? { readingWidth: remote.readingWidth } : {}),
    ...(remote.reducedMotion !== undefined ? { reducedMotion: remote.reducedMotion } : {}),
    ...(remote.typographyMode !== undefined ? { typographyMode: remote.typographyMode } : {}),
    ...(remote.language !== undefined ? { language: remote.language } : {}),
    ...(remote.recentsOpen !== undefined ? { recentsOpen: remote.recentsOpen } : {}),
    profile: nextProfile
  }
}

/* ---------------- providers snapshot (never any API keys) ---------------- */

const SENSITIVE_HEADER = /(authorization|api[-_]?key|apikey|token|secret|password|cookie|bearer|credential)/i

const providerConfigSchema = z
  .object({
    enabled: z.boolean(),
    pinned: z.boolean(),
    baseUrl: z.string().max(500).optional(),
    modelId: z.string().max(200).optional(),
    route: z.enum(['chat_completions', 'responses']).optional(),
    extraHeaders: z.record(z.string().min(1).max(200), z.string().max(4000)).optional(),
    contextWindow: z.number().int().min(0).max(100_000_000).optional(),
    maxOutputTokens: z.number().int().min(0).max(10_000_000).optional(),
    modelsCache: z.array(z.string().max(300)).max(400).optional()
  })
  .strict()

const customProviderEntrySchema = z
  .object({
    id: z.string().min(1).max(100),
    name: z.string().min(1).max(80),
    protocol: z.enum(['openai-compatible', 'anthropic-messages', 'google-gemini', 'azure-openai', 'aws-bedrock', 'google-vertex', 'custom']),
    baseUrl: z.string().max(500),
    defaultModel: z.string().max(200),
    models: z.array(z.string().max(200)).max(200),
    docUrl: z.string().max(500).optional(),
    envVars: z.array(z.string().max(100)).max(10),
    category: z.enum(['routers', 'cloud', 'fast-inference', 'free-relays', 'local', 'labs', 'custom']),
    recommended: z.boolean(),
    requiresConfiguration: z.boolean(),
    local: z.boolean().optional(),
    keyless: z.boolean().optional(),
    contextWindow: z.number().int().min(0).max(100_000_000).optional(),
    supportsImages: z.boolean().optional(),
    supportsParallelToolCalls: z.boolean().optional(),
    note: z.string().max(1000).optional(),
    source: z.enum(['curated', 'models.dev', 'custom'])
  })
  .strict()

export const providersStateSchema = z
  .object({
    version: z.literal(1),
    overrides: z.record(z.string().min(1).max(100), providerConfigSchema),
    custom: z.array(customProviderEntrySchema).max(200)
  })
  .strict()

export type ProvidersStateSnapshot = z.infer<typeof providersStateSchema>

export const remoteProvidersPayloadSchema = z
  .object({
    schemaVersion: z.literal(1),
    updatedAt: z.string().max(64),
    deviceId: z.string().max(100).optional(),
    providers: providersStateSchema
  })
  .strict()

function stripSecretKeysFromHeaders(headers: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!headers) return undefined
  const kept = Object.entries(headers).filter(([key]) => !SENSITIVE_HEADER.test(key))
  return kept.length ? Object.fromEntries(kept) : undefined
}

/**
 * Sanitize the per-account provider definitions for cloud sync: connection
 * config, base URLs, models, custom providers and fallback ordering only.
 * Plaintext API keys never live in providers.json — and anything that looks
 * like a credential header or secret field is stripped defensively.
 */
export function sanitizeProvidersState(state: unknown): ProvidersStateSnapshot {
  const parsed = providersStateSchema.parse(state)
  const overrides: Record<string, ProviderConfig> = {}
  for (const [id, config] of Object.entries(parsed.overrides)) {
    const headers = stripSecretKeysFromHeaders(config.extraHeaders)
    overrides[id] = {
      enabled: config.enabled,
      pinned: config.pinned,
      ...(config.baseUrl !== undefined ? { baseUrl: config.baseUrl } : {}),
      ...(config.modelId !== undefined ? { modelId: config.modelId } : {}),
      ...(config.route !== undefined ? { route: config.route } : {}),
      ...(headers ? { extraHeaders: headers } : {}),
      ...(config.contextWindow !== undefined ? { contextWindow: config.contextWindow } : {}),
      ...(config.maxOutputTokens !== undefined ? { maxOutputTokens: config.maxOutputTokens } : {}),
      ...(config.modelsCache !== undefined ? { modelsCache: config.modelsCache } : {})
    }
  }
  const custom: ProviderCatalogEntry[] = parsed.custom.map((entry) => ({
    ...(entry as ProviderCatalogEntry),
    id: entry.id.startsWith('custom-') ? entry.id : `custom-${entry.id.replace(/[^a-z0-9-]/gi, '-').slice(0, 40)}`,
    source: 'custom' as const
  }))
  return { version: 1, overrides, custom }
}

/** Defensive check: the serialized snapshot must not contain any key-like secret value. */
export function snapshotContainsSecrets(value: unknown): boolean {
  const text = JSON.stringify(value)
  return /"?(apiKey|api_key|access_token|refresh_token|client_secret|password|authorization)"?\s*:/i.test(text)
}

/* ---------------- MCP snapshot (portable paths, pending trust) ---------------- */

export const mcpServerSyncSchema = z
  .object({
    id: z.string().min(1).max(100),
    name: z.string().min(1).max(80),
    transport: z.enum(['stdio', 'http']),
    command: z.string().max(1000).optional(),
    args: z.array(z.string().max(500)).max(60).optional(),
    env: z.record(z.string().min(1).max(200), z.string().max(1000)).optional(),
    url: z.string().max(800).optional(),
    cwd: z.string().max(1000).optional(),
    windowsVerbatimArguments: z.boolean().optional(),
    enabled: z.boolean(),
    pendingTrust: z.boolean().optional()
  })
  .strict()

export const remoteMcpPayloadSchema = z
  .object({
    schemaVersion: z.literal(1),
    updatedAt: z.string().max(64),
    deviceId: z.string().max(100).optional(),
    mcpServers: z.array(mcpServerSyncSchema).max(30)
  })
  .strict()

const SECRET_ENV_NAME = /(token|secret|password|passwd|api[-_]?key|apikey|authorization|credential|cookie|bearer)/i

function portableSegment(value: string, homeDir: string): string {
  if (!homeDir) return value
  const normalizedHome = homeDir.replace(/\\/g, '/').replace(/\/+$/, '')
  const normalized = value.replace(/\\/g, '/')
  if (!normalized.toLowerCase().startsWith(normalizedHome.toLowerCase())) return value
  return `\${USER_HOME}${normalized.slice(normalizedHome.length)}`
}

/**
 * Make MCP configs portable: replace the local home directory with
 * `${USER_HOME}`, drop secret-looking env values and never hardcode a personal
 * Windows username. `/…` and `${USER_HOME}` placeholders are expanded again
 * on the receiving device.
 */
export function portableMcpServers(servers: readonly McpServerConfig[], homeDir: string = ''): McpServerConfig[] {
  return servers.slice(0, 30).map((server) => {
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(server.env ?? {})) {
      if (SECRET_ENV_NAME.test(key)) continue
      env[key] = typeof value === 'string' ? value : String(value)
    }
    return {
      id: server.id,
      name: server.name,
      transport: server.transport,
      ...(server.command ? { command: portableSegment(server.command, homeDir) } : {}),
      ...(server.args?.length ? { args: server.args.map((arg) => portableSegment(arg, homeDir)) } : {}),
      ...(Object.keys(env).length ? { env } : {}),
      ...(server.url ? { url: server.url } : {}),
      ...(server.cwd ? { cwd: portableSegment(server.cwd, homeDir) } : {}),
      ...(server.windowsVerbatimArguments !== undefined ? { windowsVerbatimArguments: server.windowsVerbatimArguments } : {}),
      enabled: server.enabled
      // pendingTrust is a per-device trust flag and is deliberately NOT synced.
    }
  })
}

export function expandPortableMcpServer(server: McpServerConfig, env: Record<string, string | undefined>): McpServerConfig {
  const home = (env.USERPROFILE || env.HOME || '').replace(/\\/g, '/').replace(/\/+$/, '')
  const expand = (value: string): string => {
    if (!home) return value
    return value.replace(/\$\{USER_HOME\}/g, home).replace(/\$\{LOCALAPPDATA\}/g, (env.LOCALAPPDATA ?? `${home}/AppData/Local`).replace(/\\/g, '/'))
  }
  return {
    ...server,
    ...(server.command ? { command: expand(server.command) } : {}),
    ...(server.args?.length ? { args: server.args.map(expand) } : {}),
    ...(server.env ? { env: Object.fromEntries(Object.entries(server.env).map(([k, v]) => [k, expand(v)])) } : {}),
    ...(server.cwd ? { cwd: expand(server.cwd) } : {})
  }
}

function mcpIdentity(server: Pick<McpServerConfig, 'transport' | 'command' | 'args' | 'url'>): string {
  return canonicalJson({ transport: server.transport, command: server.command ?? null, args: server.args ?? [], url: server.url ?? null })
}

export interface McpMergeResult {
  servers: McpServerConfig[]
  /** Servers that came from the cloud and are disabled until the user approves them locally. */
  pendingTrustIds: string[]
}

/**
 * Merge cloud MCP configs into the local list. Every newly synced server (or a
 * server whose command/args/URL changed) is forced `enabled: false` with
 * `pendingTrust: true` until the local user explicitly trusts it on this PC.
 * Existing local-trusted servers keep their enabled state.
 */
export function mergeMcpServers(local: readonly McpServerConfig[], remote: readonly McpServerConfig[]): McpMergeResult {
  const pendingTrustIds: string[] = []
  const byId = new Map(local.map((server) => [server.id, { ...server }]))
  for (const incoming of remote) {
    const existing = byId.get(incoming.id)
    if (existing && mcpIdentity(existing) === mcpIdentity(incoming)) {
      // Same definition already trusted locally: keep local enabled state and clear any stale flag.
      const next = { ...incoming, enabled: existing.enabled, ...(existing.pendingTrust ? { pendingTrust: true } : {}) }
      if (existing.pendingTrust) pendingTrustIds.push(incoming.id)
      else delete next.pendingTrust
      byId.set(incoming.id, next)
      continue
    }
    // New to this device (or changed remotely): never auto-run — disabled pending local trust.
    byId.set(incoming.id, { ...incoming, enabled: false, pendingTrust: true })
    pendingTrustIds.push(incoming.id)
  }
  return { servers: [...byId.values()].slice(0, 30), pendingTrustIds }
}

/* ---------------- version gates + cold-session archiving ---------------- */

/** Remote manifest requires a newer app schema than this build → read-only hold, never modify remotely. */
export function isManifestUpdateRequired(
  manifest: { minSupportedVersion?: number } | null | undefined,
  appSchemaVersion: number = APP_SCHEMA_VERSION
): boolean {
  const required = manifest?.minSupportedVersion
  return typeof required === 'number' && Number.isFinite(required) && required > appSchemaVersion
}

/** `YYYY-MM` bucket for a session's `updatedAt`. */
export function archiveMonthFor(updatedAtIso: string): string {
  const time = Date.parse(updatedAtIso)
  if (!Number.isFinite(time)) return '1970-01'
  return new Date(time).toISOString().slice(0, 7)
}

export function archiveFileName(month: string): string {
  return `${month}.json.gz`
}

export function isColdSession(updatedAtIso: string, nowMs: number, coldAfterMs: number = COLD_SESSION_MS): boolean {
  const time = Date.parse(updatedAtIso)
  if (!Number.isFinite(time)) return false
  return nowMs - time >= coldAfterMs
}

export interface ColdArchiveCandidate {
  id: string
  month: string
}

/**
 * Cold-session archiving plan: sessions that are already in sync (not dirty)
 * and untouched for 30+ days move into monthly archive bundles. Already
 * archived ids are skipped. Pure so the bound is testable without Drive.
 */
export function planColdSessions(input: {
  inSync: readonly { id: string; updatedAt: string }[]
  nowMs: number
  archived?: Record<string, string>
  coldAfterMs?: number
}): ColdArchiveCandidate[] {
  const archived = input.archived ?? {}
  const out: ColdArchiveCandidate[] = []
  for (const row of input.inSync) {
    if (archived[row.id]) continue
    if (!isColdSession(row.updatedAt, input.nowMs, input.coldAfterMs ?? COLD_SESSION_MS)) continue
    out.push({ id: row.id, month: archiveMonthFor(row.updatedAt) })
  }
  return out.sort((a, b) => (a.month === b.month ? (a.id < b.id ? -1 : 1) : a.month < b.month ? -1 : 1))
}

/** Group cold candidates by their monthly archive bucket. */
export function groupColdSessionsByMonth(candidates: readonly ColdArchiveCandidate[]): Map<string, string[]> {
  const groups = new Map<string, string[]>()
  for (const candidate of candidates) {
    const list = groups.get(candidate.month) ?? []
    list.push(candidate.id)
    groups.set(candidate.month, list)
  }
  return groups
}

export const sessionArchivePayloadSchema = z
  .object({
    schemaVersion: z.literal(1),
    month: z.string().regex(/^\d{4}-\d{2}$/),
    updatedAt: z.string().max(64),
    sessions: z.array(sessionRecordSchema).max(MAX_MANIFEST_ENTRIES)
  })
  .strict()

export type SessionArchivePayload = z.infer<typeof sessionArchivePayloadSchema>

/** Archives are always gzip-compressed (`archive/<YYYY-MM>.json.gz`). */
export function encodeArchiveGzip(payload: SessionArchivePayload): Buffer {
  return gzipSync(Buffer.from(JSON.stringify(payload), 'utf8'), { level: 6 })
}

/* re-export for callers that only need the shared schemas */
export { sessionMessageSchema, sessionRecordSchema }
export type { TokenUsage }
