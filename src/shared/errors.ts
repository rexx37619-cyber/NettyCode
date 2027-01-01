/**
 * Shared provider-error formatting.
 *
 * Provider SDKs (Puter included) reject with plain objects far more often than
 * with real `Error` instances: `{ success: false, error: { message, code } }`,
 * `{ body: { error: { message } } }`, HTTP-status wrappers and `err.cause`
 * chains. Every one of those used to collapse to the string
 * "Unknown provider error", which hides the actual cause. This module extracts
 * the real reason, the provider/model context and an actionable hint, and never
 * returns that bare fallback.
 */

export interface FormattedProviderError {
  /** Best available human-readable reason. Never empty, never "Unknown provider error". */
  message: string
  /** Machine code when the provider supplied one (`invalid_request_error`, `401`, ...). */
  code?: string
  /** HTTP status when known. */
  status?: number
  /** Provider that rejected the call (`puter`, `tokenrouter`, ...). */
  providerId?: string
  /** Model slug or catalog key that was sent. */
  modelId?: string
  /** Actionable next step for the user. */
  hint?: string
  /** One-line rendering: `reason (model id) — hint`. */
  summary: string
}

type Dict = Record<string, unknown>

const MAX_MESSAGE = 600
const MAX_RAW = 420
/** The old masking fallback: never allowed to survive as the resolved reason. */
const MASKED_UNKNOWN = 'Unknown provider error'

const SECRET_KEY = /(authorization|api[-_]?key|apikey|access[-_]?token|refresh[-_]?token|auth[-_]?token|token|secret|password|bearer|cookie|session|credential|private[-_]?key)/i
const BEARER = /\b(bearer\s+)[A-Za-z0-9._\-+/=]{8,}/gi
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g
const OPENAI_KEY = /\bsk-[A-Za-z0-9_-]{12,}/g
const GENERIC_LONG_KEY = /\b[A-Za-z0-9_-]{32,}\b/g

/** Remove bearer tokens, JWTs, API keys and secret-looking key=value pairs. */
export function redactSecrets(value: string): string {
  return value
    .replace(BEARER, '$1[redacted]')
    .replace(JWT, '[redacted]')
    .replace(OPENAI_KEY, '[redacted]')
    .replace(/((?:token|key|secret|password|authorization)\s*[:=]\s*")[^"]*(")/gi, '$1[redacted]$2')
    .replace(/((?:token|key|secret|password|authorization)\s*[:=]\s*)[^\s,;&"'}]+/gi, '$1[redacted]')
    .replace(GENERIC_LONG_KEY, '[redacted]')
}

function truncate(value: string, max: number): string {
  const clean = value.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function asDict(value: unknown): Dict | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Dict
}

function str(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed ? trimmed : undefined
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

function num(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^\d{3}$/.test(value.trim())) return Number(value.trim())
  return undefined
}

/** Order-preserving candidate collection: nested `error`, `body`, `data`, `cause` first. */
function candidates(err: unknown, depth = 0, seen = new Set<unknown>()): Dict[] {
  if (depth > 4 || !err || seen.has(err)) return []
  seen.add(err)
  const out: Dict[] = []
  const dict = asDict(err)
  if (dict) {
    out.push(dict)
    for (const key of ['error', 'body', 'data', 'cause', 'response', 'details', 'context']) {
      const child = dict[key]
      if (child) out.push(...candidates(child, depth + 1, seen))
    }
  }
  return out
}

function firstMatch<T>(list: Dict[], read: (dict: Dict) => T | undefined): T | undefined {
  for (const dict of list) {
    const value = read(dict)
    if (value !== undefined) return value
  }
  return undefined
}

function rawFallback(err: unknown): string | undefined {
  try {
    const json = JSON.stringify(err, (_key, value) => {
      if (typeof value === 'string') return redactSecrets(value)
      return value
    })
    if (!json || json === '{}' || json === 'null') return undefined
    const safe = redactSecrets(json)
    // A bare `{}`/`[]` round-trip carries no information; keep the type name instead.
    if (safe.replace(/[\[\]{}",:\s]/g, '') === '') return undefined
    return truncate(safe, MAX_RAW)
  } catch {
    return undefined
  }
}

function causeChainMessage(err: unknown): string | undefined {
  const dict = asDict(err)
  if (!dict) return undefined
  if (dict.name === 'AbortError') return 'Request aborted.'
  const parts: string[] = []
  const outer = str(dict.message)
  if (outer) parts.push(outer)
  let current: unknown = dict.cause
  for (let depth = 0; depth < 3 && current; depth += 1) {
    const next = asDict(current)
    if (!next) break
    const inner = str(next.message)
    if (inner) parts.push(inner)
    current = next.cause
  }
  return parts.length ? parts.join(' → ') : undefined
}

function normalizePart(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase()
}

/** Drop a trailing ` (code)` suffix so the code is shown once, as its own field. */
function stripCodeSuffix(value: string, code?: string): string {
  if (!code) return value
  const suffix = ` (${code})`
  if (value.toLowerCase().endsWith(suffix.toLowerCase())) {
    return value.slice(0, -suffix.length).trim()
  }
  return value
}

/**
 * Collect ordered, de-duplicated message parts: outer message first, then each
 * cause / nested error envelope. A part is skipped when it equals, contains, or
 * is contained by a part already collected (case-insensitive, whitespace-collapsed),
 * so the same provider sentence never repeats.
 */
function collectMessageParts(err: unknown, code?: string): string[] {
  const parts: string[] = []
  const pushPart = (raw: string | undefined): void => {
    if (!raw) return
    const value = stripCodeSuffix(redactSecrets(raw).trim(), code)
    if (!value || value === MASKED_UNKNOWN) return
    const normalized = normalizePart(value)
    if (!normalized) return
    for (const existing of parts) {
      const e = normalizePart(existing)
      if (e === normalized || e.includes(normalized) || normalized.includes(e)) return
    }
    parts.push(value)
  }

  const dict = asDict(err)
  if (dict) {
    if (dict.name === 'AbortError') {
      parts.push('Request aborted.')
      return parts
    }
    pushPart(str(dict.message))
    let current: unknown = dict.cause
    for (let depth = 0; depth < 3 && current; depth += 1) {
      const next = asDict(current)
      if (!next) break
      pushPart(str(next.message))
      current = next.cause
    }
  }
  for (const entry of candidates(err)) {
    for (const key of ['message', 'error_description', 'detail', 'reason', 'error'] as const) {
      const value = str(entry[key])
      if (value) pushPart(value)
    }
  }
  return parts
}

function hintFor(input: { status?: number; code?: string; message: string; providerId?: string }): string {
  const text = `${input.message} ${input.code ?? ''}`.toLowerCase()
  if (input.status === 401 || input.status === 403 || /unauthori[sz]ed|forbidden|invalid[_ ]?token|token expired|session expired|not signed in|auth/.test(text)) {
    return 'Your sign-in looks expired. Reconnect the provider (or Puter account) in Settings, then retry.'
  }
  if (input.status === 402 || input.status === 429 || /insufficient|quota|balance|credit|rate limit|too many requests|payment|billing/.test(text)) {
    return 'The provider rejected the request for quota or billing reasons. Check your Puter balance / provider quota and retry.'
  }
  if (/reasoning|thinking|effort/.test(text) && /(unsupported|not supported|invalid|unknown|unrecognized|unexpected)/.test(text)) {
    return 'This model does not accept that reasoning parameter. Netty retried without it — lower the effort level to avoid the retry.'
  }
  if (/model[^\n]*(not found|not exist|unknown|unsupported|invalid|no access)|invalid model|unknown model|no such model/.test(text)) {
    return 'That model slug was rejected. Open Settings → Private Workspace and update the Puter model ID for this entry (Sync Puter Model IDs re-resolves it).'
  }
  if (/tool|function[^\n]*schema|parameters/.test(text) && /(invalid|schema|required|type)/.test(text)) {
    return 'A tool schema was rejected. Disable the incompatible MCP connector or tool in Settings and retry.'
  }
  if (/network|fetch failed|socket hang up|econnreset|econnrefused|etimedout|enotfound|eai_again|epipe/.test(text)) {
    return 'The connection to the provider failed. Check your network (or VPN/proxy) and retry.'
  }
  if (/context[^\n]*(length|window|too long)|too many tokens|maximum context/.test(text)) {
    return 'The conversation is longer than the model allows. Start a new session or trim the thread.'
  }
  if (input.status && input.status >= 500) {
    return 'The provider returned a server error. Retry, or switch model if it keeps happening.'
  }
  return input.providerId === 'puter'
    ? 'Retry the turn, or switch model. If it repeats, re-run Sync Puter Model IDs in Settings → Private Workspace.'
    : 'Retry the turn, or switch to another provider/model in Settings.'
}

/**
 * Extract a real, actionable error message from anything a provider throws.
 * Never returns the bare "Unknown provider error" fallback.
 */
export function formatProviderError(
  err: unknown,
  context: { providerId?: string; modelId?: string } = {}
): FormattedProviderError {
  const list = candidates(err)
  const dict = asDict(err)

  const message = firstMatch(list, (entry) => {
    for (const key of ['message', 'error_description', 'detail', 'reason', 'error'] as const) {
      const value = str(entry[key])
      if (value && value !== MASKED_UNKNOWN) return redactSecrets(value)
    }
    return undefined
  })
  const code = firstMatch(list, (entry) => str(entry.code) ?? str(entry.type) ?? str(entry.errorCode))
  const status =
    num(dict?.status) ??
    num(dict?.statusCode) ??
    num(dict?.status_code) ??
    num(firstMatch(list, (entry) => num(entry.status))) ??
    num(firstMatch(list, (entry) => num(entry.statusCode)))
  const statusText = firstMatch(list, (entry) => str(entry.statusText) ?? str(entry.statusMessage))

  // Outer message first, then each cause/envelope that adds genuinely new text.
  // A trailing ` (code)` suffix is stripped so the code is shown once (its own chip).
  const parts = collectMessageParts(err, code)
  // `message` is the first non-masked string found across the envelope; fall back
  // to it when the collector only had the masked/absent outer error.
  if (!parts.length && message) parts.push(message)
  const combined = parts.length ? parts.join(' → ') : undefined
  const raw = rawFallback(err)
  const errName = dict && typeof dict.name === 'string' && dict.name !== 'Error' ? dict.name : undefined
  const httpPhrase =
    status !== undefined ? `${status}${statusText ? ` ${statusText}` : ''}` : undefined

  const reasoning =
    combined ??
    raw ??
    httpPhrase ??
    errName ??
    undefined

  const finalMessage = truncate(
    reasoning ?? 'The provider rejected the request without a message.',
    MAX_MESSAGE
  )

  const context2: string[] = []
  if (context.providerId) context2.push(context.providerId)
  if (context.modelId) context2.push(context.modelId)
  const where = context2.length ? ` (${context2.join(' · ')})` : ''

  const hint = hintFor({
    status,
    code,
    message: finalMessage,
    providerId: context.providerId
  })

  const codeLine = code ? ` [${code}]` : ''
  const statusLine = status !== undefined && !finalMessage.includes(String(status)) ? ` (HTTP ${status})` : ''

  return {
    message: finalMessage,
    code,
    status,
    providerId: context.providerId,
    modelId: context.modelId,
    hint,
    summary: `${finalMessage}${codeLine}${statusLine}${where} — ${hint}`
  }
}

/** Convenience: the reason plus any attached code/status, for toasts and log lines. */
export function describeProviderError(err: unknown, context: { providerId?: string; modelId?: string } = {}): string {
  return formatProviderError(err, context).summary
}

/**
 * Turn anything thrown by a provider into a real `Error` carrying the extracted
 * message, code and status as own properties so downstream code can classify it.
 */
export function asProviderError(err: unknown, context: { providerId?: string; modelId?: string } = {}): Error {
  if (err instanceof Error && err.message && err.message !== 'Unknown provider error') {
    return err
  }
  const formatted = formatProviderError(err, context)
  const error = new Error(formatted.message)
  if (formatted.code) (error as Error & { code?: string }).code = formatted.code
  if (formatted.status !== undefined) (error as Error & { status?: number }).status = formatted.status
  if (err !== undefined && err !== null) (error as Error & { cause?: unknown }).cause = err
  return error
}
