/** Error raised by a provider adapter; carries enough detail for fallback routing and the UI. */
export class ProviderRequestError extends Error {
  status?: number
  retryable: boolean
  providerId?: string
  retryAfterMs?: number

  constructor(message: string, options: { status?: number; retryable?: boolean; providerId?: string; retryAfterMs?: number } = {}) {
    super(message)
    this.name = 'ProviderRequestError'
    this.status = options.status
    this.providerId = options.providerId
    const byStatus = options.status === 429 || (typeof options.status === 'number' && options.status >= 500) || options.status === 408
    this.retryable = options.retryable ?? byStatus
    this.retryAfterMs = options.retryAfterMs
  }
}

const AUTH_CODES = /^(401|403)$|unauthori[sz]ed|forbidden|invalid[_ -]?(api[_ -]?)?key|invalid[_ -]?token|authentication|not[_ -]?signed[_ -]?in|token[_ -]?expired|session[_ -]?expired/i
const QUOTA_CODES = /insufficient[_ -]?(funds|quota|credits?|balance)|quota|rate[_ -]?limit|rate[_ -]?limited|too[_ -]?many[_ -]?requests|billing|credit|weekly[_ -]?(limit|cap|quota)|paused|overloaded|capacity/i
const QUOTA_TEXT =
  /insufficient[_ -]?(funds|credits?|quota|balance)|out of credits|credits? (left|exhausted|balance)|quota (exceeded|reached|exhausted)|rate[_ -]?limit|too many requests|weekly (limit|cap|quota)|paused until|paused|resets (on )?mon|upgrade your plan|billing|payment required|overloaded|try again later|temporarily unavailable/i
const CONTEXT_TEXT = /context[^\n]*(length|window|too long)|too many tokens|maximum context/i
const NETWORK_CODES = /(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR|EPIPE)/

interface ErrorShape {
  name?: string
  status?: number
  statusCode?: number
  code?: string
  type?: string
  message?: string
  error?: unknown
  cause?: { code?: string; message?: string; error?: unknown; status?: number }
}

function errorText(err: ErrorShape, depth = 0): string {
  if (depth > 3) return ''
  let out = typeof err.message === 'string' ? err.message : ''
  const nested = err.error
  if (typeof nested === 'string') out += ` ${nested}`
  else if (nested && typeof nested === 'object') {
    out += ` ${errorText(nested as ErrorShape, depth + 1)}`
  }
  if (err.cause && typeof err.cause === 'object') {
    out += ` ${errorText(err.cause as ErrorShape, depth + 1)}`
  }
  return out
}

/** True for auth failures: these are reported, never silently failed over. */
export function isAuthProviderError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const err = error as ErrorShape
  const code = `${err.code ?? ''} ${err.type ?? ''} ${err.cause?.code ?? ''}`.trim()
  const text = errorText(err)
  if (err.status === 402) return false
  if (err.status === 401) return true
  // 403 is an auth failure unless the payload is clearly a quota pause/cap message.
  if (err.status === 403) {
    if (code && QUOTA_CODES.test(code)) return false
    if (!CONTEXT_TEXT.test(text) && QUOTA_TEXT.test(text)) return false
    return true
  }
  if (code && AUTH_CODES.test(code)) return true
  if (AUTH_CODES.test(text) && !QUOTA_TEXT.test(text)) return true
  return false
}

/** True for quota / billing / weekly-cap failures that should fail over to another provider. */
export function isQuotaProviderError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const err = error as ErrorShape
  if (isAuthProviderError(err)) return false
  if (err.status === 402) return true
  const code = `${err.code ?? ''} ${err.type ?? ''} ${err.cause?.code ?? ''}`.trim()
  if (code && QUOTA_CODES.test(code)) return true
  const text = errorText(err)
  if (CONTEXT_TEXT.test(text)) return false
  return QUOTA_TEXT.test(text)
}

/**
 * Retryable-for-failover classification used by the loop before any assistant
 * text has streamed: 429, 408, 402/insufficient_funds, quota/weekly cap, 5xx
 * and network failures. Auth failures (401/403) and aborts are never retried.
 */
export function isRetryableProviderError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const err = error as ErrorShape
  if (err.name === 'AbortError') return false
  if (isAuthProviderError(err)) return false
  if (error instanceof ProviderRequestError && error.retryable) return true
  if (err.status === 429 || err.status === 402 || err.status === 408 || (typeof err.status === 'number' && err.status >= 500)) return true
  const contextText = errorText(err)
  if (CONTEXT_TEXT.test(contextText)) return false
  if (isQuotaProviderError(err)) return true
  const code = err.code ?? err.cause?.code
  if (code && NETWORK_CODES.test(code)) return true
  if (/fetch failed|network|socket hang up|ECONNRESET|ETIMEDOUT|ENOTFOUND|ECONNREFUSED/i.test(contextText)) return true
  return false
}

export function retryAfterFromHeader(value: string | null): number | undefined {
  if (!value) return undefined
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000
  const date = Date.parse(value)
  if (Number.isFinite(date)) return Math.max(0, date - Date.now())
  return undefined
}