/**
 * Minimal Google Drive v3 REST client scoped to the hidden `appDataFolder`.
 * Only `drive.appdata` scope is ever requested — never full `drive`.
 */

export interface DriveFileMeta {
  id: string
  name: string
  mimeType?: string
  modifiedTime?: string
  size?: number
  /** Validator for conditional downloads (`If-None-Match` / `304 Not Modified`). */
  etag?: string
  version?: string
  md5Checksum?: string
}

export interface DriveConditionalDownload {
  notModified: boolean
  bytes?: Buffer
  etag?: string
}

export interface DriveTransport {
  list(token: string): Promise<DriveFileMeta[]>
  download(token: string, fileId: string): Promise<Buffer>
  /** Optional ETag/If-None-Match conditional GET: resolves `{ notModified: true }` on HTTP 304. */
  downloadConditional?(token: string, fileId: string, etag: string): Promise<DriveConditionalDownload>
  createFile(
    token: string,
    meta: { name: string; parents: string[]; mimeType?: string; appProperties?: Record<string, string> },
    content: Buffer
  ): Promise<DriveFileMeta>
  createFolder(token: string, meta: { name: string; parents: string[] }): Promise<DriveFileMeta>
  updateFile(token: string, fileId: string, content: Buffer): Promise<DriveFileMeta>
  removeFile(token: string, fileId: string): Promise<void>
}

/**
 * Safe error metadata from a Google Drive 4xx/5xx response. Only HTTP status, method +
 * sanitized endpoint path, and Google's reason/locationType/location/message are kept —
 * never tokens, request URLs with query values, or request/response bodies.
 */
export interface DriveErrorMetadata {
  method?: string
  path?: string
  locationType?: string
  location?: string
}

export class DriveApiError extends Error {
  status: number
  retryAfterMs?: number
  reason?: string
  method?: string
  path?: string
  locationType?: string
  location?: string
  constructor(
    message: string,
    status: number,
    options: { retryAfterMs?: number; reason?: string; metadata?: DriveErrorMetadata } = {}
  ) {
    super(message)
    this.name = 'DriveApiError'
    this.status = status
    this.retryAfterMs = options.retryAfterMs
    this.reason = options.reason
    if (options.metadata?.method) this.method = options.metadata.method
    if (options.metadata?.path) this.path = options.metadata.path
    if (options.metadata?.locationType) this.locationType = options.metadata.locationType
    if (options.metadata?.location) this.location = options.metadata.location
  }
}

/** 401 from Drive: the access token was rejected even after a refresh attempt. */
export class DriveAuthError extends DriveApiError {
  constructor(message = 'Google sign-in needs to be refreshed.', metadata: DriveErrorMetadata = {}) {
    super(message, 401, { metadata })
    this.name = 'DriveAuthError'
  }
}

/** Safe, non-secret projection suitable for the local diagnostic log. */
export function driveErrorDiagnostics(error: DriveApiError): Record<string, string | number | undefined> {
  return {
    status: error.status,
    ...(error.method ? { method: error.method } : {}),
    ...(error.path ? { path: error.path } : {}),
    ...(error.reason ? { reason: error.reason } : {}),
    ...(error.locationType ? { locationType: error.locationType } : {}),
    ...(error.location ? { location: error.location } : {}),
    message: error.message
  }
}

export function isRetryableDriveError(error: unknown): boolean {
  if (error instanceof DriveAuthError) return false
  if (error instanceof DriveApiError) {
    if (error.status === 429 || error.status >= 500) return true
    if (error.status === 403 && /rateLimitExceeded|userRateLimitExceeded|dailyLimitExceeded|backendError/i.test(`${error.reason ?? ''} ${error.message}`)) {
      return true
    }
    return false
  }
  // Network-level failures (fetch rejected) are retryable.
  if (error instanceof TypeError) return true
  return false
}

/** Drive says the account has no storage left (`storageQuotaExceeded`) — pause uploads. */
export function isStorageQuotaExceededError(error: unknown): boolean {
  if (!(error instanceof DriveApiError)) return false
  const text = `${error.reason ?? ''} ${error.message}`
  return /storageQuotaExceeded|storage quota/i.test(text)
}

/** True for quota / server-side failures that should trip the circuit breaker. */
export function isCircuitBreakerFailure(error: unknown): boolean {
  if (error instanceof DriveAuthError) return false
  if (error instanceof TypeError) return false
  if (error instanceof DriveApiError) {
    if (isStorageQuotaExceededError(error)) return false
    if (error.status === 429 || error.status >= 500) return true
    if (error.status === 403 && /rateLimitExceeded|userRateLimitExceeded|dailyLimitExceeded|backendError|quotaExceeded/i.test(`${error.reason ?? ''} ${error.message}`)) {
      return true
    }
    return false
  }
  return false
}

export interface BackoffOptions {
  retries?: number
  baseDelayMs?: number
  /** Upper bound for the exponential ceiling (Retry-After is honoured verbatim). */
  capDelayMs?: number
  /** Injectable RNG for full-jitter backoff (`0..1`, default `Math.random`). */
  random?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Called before each retry (for notices/logging without secrets). */
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export const DRIVE_BACKOFF_BASE_MS = 500
export const DRIVE_BACKOFF_CAP_MS = 30_000
export const DRIVE_MAX_RETRIES = 3

/**
 * Exponential backoff with FULL JITTER for Drive 429 / 5xx / rate-limit responses.
 * A `Retry-After` (`retryAfterMs`) from Google is always honoured verbatim;
 * otherwise the delay is uniformly random in `[0, min(cap, base * 2^attempt)]`.
 */
export async function withDriveRetry<T>(operation: () => Promise<T>, options: BackoffOptions = {}): Promise<T> {
  const retries = options.retries ?? DRIVE_MAX_RETRIES
  const baseDelayMs = options.baseDelayMs ?? DRIVE_BACKOFF_BASE_MS
  const capDelayMs = options.capDelayMs ?? DRIVE_BACKOFF_CAP_MS
  const random = options.random ?? Math.random
  const sleep = options.sleep ?? defaultSleep
  let lastError: unknown
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await operation()
    } catch (error) {
      lastError = error
      if (attempt >= retries || !isRetryableDriveError(error)) throw error
      const retryAfter = error instanceof DriveApiError ? error.retryAfterMs : undefined
      const ceiling = Math.min(capDelayMs, baseDelayMs * 2 ** attempt)
      const delayMs = Math.max(0, Math.floor(retryAfter ?? random() * ceiling))
      options.onRetry?.({ attempt: attempt + 1, delayMs, error })
      await sleep(delayMs)
    }
  }
  throw lastError
}

/* ---------------- Per-client quota protection: token bucket, concurrency, circuit breaker ---------------- */

export const DRIVE_TOKEN_BUCKET_CAPACITY = 20
export const DRIVE_TOKEN_BUCKET_REFILL_PER_SEC = 4
export const DRIVE_MAX_CONCURRENT_REQUESTS = 2
export const DRIVE_CIRCUIT_THRESHOLD = 3
export const DRIVE_CIRCUIT_LADDER_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000] as const

/** Per-client token bucket: smooths bursts and returns how long to wait when empty. */
export class TokenBucket {
  private tokens: number
  private lastRefill: number

  constructor(
    private readonly capacity: number = DRIVE_TOKEN_BUCKET_CAPACITY,
    private readonly refillPerSecond: number = DRIVE_TOKEN_BUCKET_REFILL_PER_SEC,
    private readonly now: () => number = () => Date.now()
  ) {
    this.tokens = capacity
    this.lastRefill = now()
  }

  private refill(): void {
    const current = this.now()
    const elapsed = Math.max(0, current - this.lastRefill)
    if (elapsed > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + (elapsed / 1000) * this.refillPerSecond)
      this.lastRefill = current
    }
  }

  tryTake(): boolean {
    this.refill()
    if (this.tokens >= 1) {
      this.tokens -= 1
      return true
    }
    return false
  }

  msUntilToken(): number {
    this.refill()
    if (this.tokens >= 1) return 0
    return Math.ceil(((1 - this.tokens) / this.refillPerSecond) * 1000)
  }

  get available(): number {
    this.refill()
    return this.tokens
  }
}

/** Bounds how many Drive requests one client has in flight at once (max 2 by default). */
export class ConcurrencyLimiter {
  private active = 0
  private readonly waiters: (() => void)[] = []

  constructor(private readonly max: number = DRIVE_MAX_CONCURRENT_REQUESTS) {}

  get activeCount(): number {
    return this.active
  }

  get maxConcurrent(): number {
    return this.max
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.waiters.push(resolve))
    }
    this.active += 1
    try {
      return await task()
    } finally {
      this.active -= 1
      const next = this.waiters.shift()
      next?.()
    }
  }
}

/**
 * Circuit breaker for consecutive Drive quota / server failures.
 * Cooldown ladder: 1m → 5m → 15m → 60m.
 */
export class DriveCircuitBreaker {
  private consecutiveFailures = 0
  private openCount = 0
  private openUntil = 0

  constructor(
    private readonly threshold: number = DRIVE_CIRCUIT_THRESHOLD,
    private readonly ladder: readonly number[] = DRIVE_CIRCUIT_LADDER_MS
  ) {}

  isOpen(nowMs: number): boolean {
    return nowMs < this.openUntil
  }

  remainingMs(nowMs: number): number {
    return Math.max(0, this.openUntil - nowMs)
  }

  /** Record one quota/server failure. Returns the cooldown (ms) when this opens the breaker, else 0. */
  recordFailure(nowMs: number): number {
    this.consecutiveFailures += 1
    if (this.consecutiveFailures < this.threshold) return 0
    const step = Math.min(this.openCount, this.ladder.length - 1)
    const cooldown = this.ladder[step]
    this.openCount += 1
    this.openUntil = nowMs + cooldown
    return cooldown
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0
    this.openCount = 0
    this.openUntil = 0
  }

  get failureCount(): number {
    return this.consecutiveFailures
  }
}

export const DRIVE_API = 'https://www.googleapis.com/drive/v3/files'
export const DRIVE_UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files'
/** Drive v3 space name for the hidden per-app folder (`appData` is NOT a valid v3 value → 400 Invalid Value). */
export const DRIVE_APPDATA_SPACE = 'appDataFolder'
/** File resource fields for files.list — v3 names only (no v2 `items`/`etag`/`title`). */
export const DRIVE_FILES_LIST_FIELDS =
  'nextPageToken,files(id,name,mimeType,modifiedTime,size,md5Checksum,appProperties)'
export const DRIVE_FILE_UPLOAD_FIELDS = 'id,name,mimeType,modifiedTime,size,md5Checksum'
export const DRIVE_TRASHED_FILTER = 'trashed = false'
export const DRIVE_MAX_PAGE_SIZE = 1000

/** Escape a value embedded in a Drive `q` single-quoted string (`'` → `\'`, `\` → `\\`). */
export function escapeDriveQueryValue(value: string): string {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")
}

/** Trim and validate a Drive file id before interpolating it into any URL path. */
export function normalizeDriveFileId(fileId: string): string {
  const trimmed = String(fileId ?? '').trim()
  if (!/^[A-Za-z0-9._-]{1,200}$/.test(trimmed) || trimmed === '.' || trimmed === '..') {
    throw new DriveApiError('Invalid Google Drive file id.', 400)
  }
  return trimmed
}

/** Keep only short printable-ASCII custom appProperties values (never undefined/null). */
export function sanitizeDriveAppProperties(
  input: Record<string, unknown> | undefined | null
): Record<string, string> | undefined {
  if (!input || typeof input !== 'object') return undefined
  const out: Record<string, string> = {}
  for (const [rawKey, rawValue] of Object.entries(input)) {
    if (rawValue === undefined || rawValue === null) continue
    if (typeof rawValue !== 'string' && typeof rawValue !== 'number' && typeof rawValue !== 'boolean') continue
    const key = rawKey.trim()
    const value = String(rawValue)
    if (!/^[A-Za-z0-9_-]{1,124}$/.test(key)) continue
    if (value.length === 0 || value.length > 124 || !/^[\x20-\x7E]+$/.test(value)) continue
    out[key] = value
  }
  return Object.keys(out).length ? out : undefined
}

/** Valid HTTP ETag / If-None-Match value: quoted string (optionally weak) or opaque token. */
export function normalizeDriveEtag(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (/^(?:W\/)?"[\x21\x23-\x7E]*"$/.test(trimmed)) return trimmed
  if (/^[\x21\x23-\x7E]+$/.test(trimmed)) return trimmed
  return undefined
}

/** Reduce a Drive request URL to a safe endpoint path: query dropped, file ids masked. */
export function sanitizeDriveEndpoint(url: string): string {
  let path = String(url ?? '')
  try {
    if (/^https?:\/\//i.test(path)) path = new URL(path).pathname
  } catch {
    // keep as-is
  }
  path = path.split('?')[0].split('#')[0]
  // Mask ids under /files/<id> (both metadata and upload endpoints).
  path = path.replace(/\/files\/[^/]+/g, '/files/:fileId')
  return path.startsWith('/') ? path : `/${path}`
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000
  const date = Date.parse(value)
  if (Number.isFinite(date)) return Math.max(0, date - Date.now())
  return undefined
}

async function errorFromResponse(response: Response, method: string, url: string): Promise<DriveApiError> {
  let message = `Drive request failed (HTTP ${response.status})`
  let reason: string | undefined
  let locationType: string | undefined
  let location: string | undefined
  try {
    const text = await response.text()
    const parsed = JSON.parse(text) as {
      error?: {
        message?: string
        errors?: { reason?: string; locationType?: string; location?: string; message?: string }[]
        details?: { reason?: string; location?: string }[]
      }
    }
    const first = parsed?.error?.errors?.[0]
    const googleMessage = parsed?.error?.message || first?.message
    if (googleMessage) message = `Drive: ${googleMessage}`
    reason = first?.reason ?? parsed?.error?.details?.find((entry) => typeof entry.reason === 'string')?.reason
    locationType = first?.locationType
    location = first?.location ?? parsed?.error?.details?.find((entry) => typeof entry.location === 'string')?.location
  } catch {
    // keep generic message
  }
  // Log/diagnostic metadata only: method + sanitized path (no query, no file data, no token).
  const metadata: DriveErrorMetadata = {
    method: method.toUpperCase(),
    path: sanitizeDriveEndpoint(url),
    ...(locationType ? { locationType } : {}),
    ...(location ? { location } : {})
  }
  if (response.status === 401) return new DriveAuthError(message, metadata)
  return new DriveApiError(message, response.status, {
    retryAfterMs: parseRetryAfter(response.headers.get('retry-after')),
    ...(reason ? { reason } : {}),
    metadata
  })
}

function isGzip(bytes: Buffer): boolean {
  return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b
}

function buildMultipartBody(input: {
  boundary: string
  metadata: Record<string, unknown>
  mediaType: 'application/json' | 'application/gzip'
  content: Buffer
}): Buffer {
  const { boundary, metadata, mediaType, content } = input
  const metadataJson = JSON.stringify(metadata)
  return Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataJson}\r\n` +
        `--${boundary}\r\nContent-Type: ${mediaType}\r\n\r\n`,
      'utf8'
    ),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
  ])
}

function makeBoundary(): string {
  return `netty-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

/** Real Drive transport. Every call takes the short-lived access token from main only. */
export class HttpDriveTransport implements DriveTransport {
  constructor(private readonly fetchImpl: typeof fetch = fetch) {}

  private headers(token: string, extra: Record<string, string> = {}): Record<string, string> {
    return { authorization: `Bearer ${token}`, ...extra }
  }

  private withValidator(file: DriveFileMeta): DriveFileMeta {
    const etag = normalizeDriveEtag(file.etag)
    if (etag === file.etag) return file
    if (etag) return { ...file, etag }
    if (file.etag !== undefined) {
      const next = { ...file }
      delete next.etag
      return next
    }
    return file
  }

  async list(token: string): Promise<DriveFileMeta[]> {
    const files: DriveFileMeta[] = []
    let pageToken: string | undefined
    for (let page = 0; page < 20; page += 1) {
      const params = new URLSearchParams({
        spaces: DRIVE_APPDATA_SPACE,
        pageSize: String(DRIVE_MAX_PAGE_SIZE),
        fields: DRIVE_FILES_LIST_FIELDS,
        q: DRIVE_TRASHED_FILTER
      })
      if (pageToken) params.set('pageToken', pageToken)
      const url = `${DRIVE_API}?${params.toString()}`
      const response = await this.fetchImpl(url, {
        method: 'GET',
        headers: this.headers(token, { accept: 'application/json' })
      })
      if (!response.ok) throw await errorFromResponse(response, 'GET', url)
      const payload = (await response.json()) as { files?: DriveFileMeta[]; nextPageToken?: string }
      for (const file of payload.files ?? []) {
        if (file && typeof file.id === 'string' && typeof file.name === 'string') files.push(this.withValidator(file))
      }
      if (!payload.nextPageToken || typeof payload.nextPageToken !== 'string') break
      pageToken = payload.nextPageToken
    }
    return files
  }

  async download(token: string, fileId: string): Promise<Buffer> {
    const id = normalizeDriveFileId(fileId)
    const url = `${DRIVE_API}/${encodeURIComponent(id)}?alt=media`
    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers: this.headers(token)
    })
    if (!response.ok) throw await errorFromResponse(response, 'GET', url)
    return Buffer.from(await response.arrayBuffer())
  }

  /** Conditional GET with `If-None-Match`; a 304 means the file is unchanged (no body transferred). */
  async downloadConditional(token: string, fileId: string, etag: string): Promise<DriveConditionalDownload> {
    const id = normalizeDriveFileId(fileId)
    const validator = normalizeDriveEtag(etag)
    if (!validator) {
      // Never send a malformed If-None-Match value (e.g. a bare checksum) to Drive.
      const bytes = await this.download(token, id)
      return { notModified: false, bytes }
    }
    const url = `${DRIVE_API}/${encodeURIComponent(id)}?alt=media`
    const response = await this.fetchImpl(url, {
      method: 'GET',
      headers: this.headers(token, { 'if-none-match': validator })
    })
    if (response.status === 304) {
      const returned = normalizeDriveEtag(response.headers.get('etag'))
      return { notModified: true, etag: returned ?? validator }
    }
    if (!response.ok) throw await errorFromResponse(response, 'GET', url)
    const returned = normalizeDriveEtag(response.headers.get('etag'))
    return {
      notModified: false,
      bytes: Buffer.from(await response.arrayBuffer()),
      ...(returned ? { etag: returned } : {})
    }
  }

  /**
   * Create a file inside appDataFolder via `uploadType=multipart` (RFC 2046 CRLF framing).
   * Metadata only has writable fields: name, parents and sanitized appProperties.
   */
  async createFile(
    token: string,
    meta: { name: string; parents: string[]; mimeType?: string; appProperties?: Record<string, string> },
    content: Buffer
  ): Promise<DriveFileMeta> {
    const boundary = makeBoundary()
    const appProperties = sanitizeDriveAppProperties(meta.appProperties)
    const metadata: Record<string, unknown> = {
      name: meta.name,
      parents: meta.parents
    }
    if (appProperties) metadata.appProperties = appProperties
    const mediaType = isGzip(content) ? 'application/gzip' : 'application/json'
    const body = buildMultipartBody({ boundary, metadata, mediaType, content })
    const url = `${DRIVE_UPLOAD}?uploadType=multipart&fields=${DRIVE_FILE_UPLOAD_FIELDS}`
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: this.headers(token, {
        'content-type': `multipart/related; boundary=${boundary}`,
        accept: 'application/json'
      }),
      body
    })
    if (!response.ok) throw await errorFromResponse(response, 'POST', url)
    return this.withValidator((await response.json()) as DriveFileMeta)
  }

  async createFolder(token: string, meta: { name: string; parents: string[] }): Promise<DriveFileMeta> {
    const url = `${DRIVE_API}?fields=id,name,mimeType,modifiedTime`
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: this.headers(token, { 'content-type': 'application/json; charset=UTF-8', accept: 'application/json' }),
      body: JSON.stringify({ name: meta.name, parents: meta.parents, mimeType: 'application/vnd.google-apps.folder' })
    })
    if (!response.ok) throw await errorFromResponse(response, 'POST', url)
    return (await response.json()) as DriveFileMeta
  }

  /**
   * Update file content with PATCH multipart/related. The JSON metadata part never carries
   * `parents` (Drive rejects moving files in appDataFolder) or read-only fields.
   */
  async updateFile(token: string, fileId: string, content: Buffer): Promise<DriveFileMeta> {
    const id = normalizeDriveFileId(fileId)
    const boundary = makeBoundary()
    const mediaType = isGzip(content) ? 'application/gzip' : 'application/json'
    const body = buildMultipartBody({ boundary, metadata: {}, mediaType, content })
    const url = `${DRIVE_UPLOAD}/${encodeURIComponent(id)}?uploadType=multipart&fields=${DRIVE_FILE_UPLOAD_FIELDS}`
    const response = await this.fetchImpl(url, {
      method: 'PATCH',
      headers: this.headers(token, {
        'content-type': `multipart/related; boundary=${boundary}`,
        accept: 'application/json'
      }),
      body
    })
    if (!response.ok) throw await errorFromResponse(response, 'PATCH', url)
    return this.withValidator((await response.json()) as DriveFileMeta)
  }

  async removeFile(token: string, fileId: string): Promise<void> {
    const id = normalizeDriveFileId(fileId)
    const url = `${DRIVE_API}/${encodeURIComponent(id)}`
    const response = await this.fetchImpl(url, {
      method: 'DELETE',
      headers: this.headers(token)
    })
    if (response.status === 204 || response.status === 200 || response.status === 404) return
    throw await errorFromResponse(response, 'DELETE', url)
  }
}