import { describe, expect, it } from 'vitest'
import {
  decideFailover,
  DEFAULT_FREE_FALLBACK_ORDER,
  MAX_FALLBACK_TARGETS,
  planFallbackEntries,
  providerUsableForFallback
} from '../../src/main/providers/fallback'
import {
  isAuthProviderError,
  isQuotaProviderError,
  isRetryableProviderError,
  ProviderRequestError
} from '../../src/main/providers/errors'
import type { FallbackEntry } from '../../src/shared/types'

const PRIMARY = { providerId: 'dlnew', modelId: 'deepseek/deepseek-v4.1-flash-1214' }
const CREDITS =
  "Your account doesn't have enough credits left for this request. Upgrade your plan at https://puter.com/#billing to continue."

function insufficientFundsError(): Error {
  return Object.assign(new Error(`${CREDITS} (insufficient_funds)`), {
    code: 'insufficient_funds',
    status: 402
  })
}

function rateLimitedError(): ProviderRequestError {
  return new ProviderRequestError('Provider returned 429: rate limit exceeded', { status: 429 })
}

describe('automatic fallback chain planning', () => {
  it('starts with the active provider, then user-defined entries, then configured/keyless free defaults', () => {
    const usableIds = new Set(['kilo', 'apinex', 'openrouter'])
    const explicit: FallbackEntry[] = [{ providerId: 'nvidia', modelId: 'meta/llama-3.3-70b-instruct' }]
    const plan = planFallbackEntries({
      primary: PRIMARY,
      explicit,
      auto: true,
      usable: (id) => usableIds.has(id)
    })
    expect(plan.map((entry) => entry.providerId)).toEqual(['nvidia', 'kilo', 'apinex', 'openrouter'])
    expect(plan[0]).toEqual({ providerId: 'nvidia', modelId: 'meta/llama-3.3-70b-instruct' })
    expect(plan[1]).toEqual({ providerId: 'kilo', modelId: 'kilo-auto/free' })
    expect(plan[3]).toEqual({ providerId: 'openrouter', modelId: 'deepseek/deepseek-v4.1-flash-1214:free' })
    // The primary provider never appears again in its own chain.
    expect(plan.some((entry) => entry.providerId === PRIMARY.providerId)).toBe(false)
  })

  it('uses the default free-provider order and skips providers that are not configured', () => {
    // Only the keyless Kilo Gateway is usable.
    const plan = planFallbackEntries({ primary: PRIMARY, explicit: [], auto: true, usable: (id) => id === 'kilo' })
    expect(plan).toEqual([{ providerId: 'kilo', modelId: 'kilo-auto/free' }])

    // All defaults usable → exact default order.
    const all = planFallbackEntries({ primary: PRIMARY, explicit: [], auto: true, usable: () => true })
    expect(all).toEqual(DEFAULT_FREE_FALLBACK_ORDER)
    expect(all.map((entry) => entry.providerId)).toEqual(['kilo', 'apinex', 'freeinference', 'nvidia', 'openrouter'])
  })

  it('adds no automatic candidates when the opt-in toggle is off', () => {
    const plan = planFallbackEntries({
      primary: PRIMARY,
      explicit: [{ providerId: 'openrouter', modelId: 'deepseek/deepseek-v4.1-flash-1214:free' }],
      auto: false,
      usable: () => true
    })
    expect(plan).toEqual([{ providerId: 'openrouter', modelId: 'deepseek/deepseek-v4.1-flash-1214:free' }])
  })

  it('dedupes providers and caps the chain so a failing turn cannot bounce around', () => {
    const explicit: FallbackEntry[] = [
      { providerId: 'kilo', modelId: 'kilo-auto/free' },
      { providerId: 'kilo', modelId: 'kilo-auto/efficient' },
      { providerId: 'dlnew', modelId: 'deepseek/deepseek-v4.1-flash-1214' },
      { providerId: 'openrouter', modelId: 'a' },
      { providerId: 'nvidia', modelId: 'b' },
      { providerId: 'cerebras', modelId: 'c' },
      { providerId: 'groq', modelId: 'd' }
    ]
    const plan = planFallbackEntries({ primary: PRIMARY, explicit, auto: true, usable: () => true })
    expect(plan.length).toBeLessThanOrEqual(MAX_FALLBACK_TARGETS - 1)
    const ids = plan.map((entry) => entry.providerId)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).not.toContain('dlnew')
    expect(ids[0]).toBe('kilo')
  })

  it('only treats keyless, local or credentialed providers as usable', () => {
    expect(providerUsableForFallback(undefined)).toBe(false)
    expect(providerUsableForFallback({ requiresConfiguration: true, configured: true })).toBe(false)
    expect(providerUsableForFallback({ requiresConfiguration: false, configured: false })).toBe(false)
    expect(providerUsableForFallback({ requiresConfiguration: false, configured: true, config: { enabled: false } })).toBe(false)
    expect(providerUsableForFallback({ requiresConfiguration: false, configured: true })).toBe(true)
    expect(providerUsableForFallback({ requiresConfiguration: false, configured: false, keyless: true })).toBe(true)
    expect(providerUsableForFallback({ requiresConfiguration: false, configured: false, local: true })).toBe(true)
  })
})

describe('failover gating (only before streaming, only retryable quota/availability errors)', () => {
  const candidates: FallbackEntry[] = [
    { providerId: 'dlnew', modelId: 'deepseek/deepseek-v4.1-flash-1214' },
    { providerId: 'kilo', modelId: 'kilo-auto/free' },
    { providerId: 'openrouter', modelId: 'deepseek/deepseek-v4.1-flash-1214:free' }
  ]
  const base = {
    candidates,
    currentIndex: 0,
    tried: new Set<string>(),
    retryable: isRetryableProviderError,
    emitted: false
  }

  it('triggers on 429 before any text streamed', () => {
    const decision = decideFailover({ ...base, error: rateLimitedError() })
    expect(decision.action).toBe('failover')
    expect(decision.nextIndex).toBe(1)
    expect(decision.markFailedKey).toBe('dlnew:deepseek/deepseek-v4.1-flash-1214')
  })

  it('triggers on insufficient_funds / weekly cap / paused-until-Monday before streaming', () => {
    expect(decideFailover({ ...base, error: insufficientFundsError() }).action).toBe('failover')
    const weeklyCap = new Error(
      'Weekly token limit reached for this account — paused until Monday 00:00 UTC. Resets Mon 00:00 UTC.'
    )
    expect(decideFailover({ ...base, error: weeklyCap }).action).toBe('failover')
    const paused = { status: 403, message: 'Account paused until Monday 00:00 UTC (weekly cap)' }
    expect(decideFailover({ ...base, error: paused }).action).toBe('failover')
    const unavailable = new ProviderRequestError('Provider returned 503: upstream unavailable', { status: 503 })
    expect(decideFailover({ ...base, error: unavailable }).action).toBe('failover')
    for (const status of [502, 503, 504]) {
      expect(decideFailover({ ...base, error: { status, message: `HTTP ${status}` } }).action).toBe('failover')
    }
  })

  it('never triggers mid-stream once any assistant text has emitted', () => {
    expect(decideFailover({ ...base, emitted: true, error: rateLimitedError() }).action).toBe('fail')
    expect(decideFailover({ ...base, emitted: true, error: insufficientFundsError() }).action).toBe('fail')
  })

  it('never retries auth (401/403) errors silently', () => {
    expect(decideFailover({ ...base, error: new ProviderRequestError('bad key', { status: 401 }) }).action).toBe('fail')
    expect(decideFailover({ ...base, error: { status: 403, message: 'forbidden' } }).action).toBe('fail')
    expect(decideFailover({ ...base, error: { status: 401, message: 'Invalid API key' } }).action).toBe('fail')
    expect(decideFailover({ ...base, error: new Error('invalid_token: Missing or invalid API key. Create one at dl.new/keys.') }).action).toBe('fail')
  })

  it('does not fail over when there is no next candidate', () => {
    const decision = decideFailover({ ...base, currentIndex: 2, error: rateLimitedError() })
    expect(decision.action).toBe('fail')
    expect(decision.markFailedKey).toBe('openrouter:deepseek/deepseek-v4.1-flash-1214:free')
  })

  it('never loops: a candidate already tried in this stream is skipped and forward-only order prevents revisits', () => {
    const tried = new Set(['dlnew:deepseek/deepseek-v4.1-flash-1214', 'kilo:kilo-auto/free'])
    const decision = decideFailover({ ...base, tried, error: rateLimitedError() })
    expect(decision.action).toBe('failover')
    expect(decision.nextIndex).toBe(2)

    const allTried = new Set([
      'dlnew:deepseek/deepseek-v4.1-flash-1214',
      'kilo:kilo-auto/free',
      'openrouter:deepseek/deepseek-v4.1-flash-1214:free'
    ])
    expect(decideFailover({ ...base, tried: allTried, error: rateLimitedError() }).action).toBe('fail')

    // Starting from the last candidate can never wrap around to the first.
    const lastIndex = decideFailover({ ...base, currentIndex: 2, tried: new Set(), error: rateLimitedError() })
    expect(lastIndex.action).toBe('fail')
    expect(lastIndex.nextIndex).toBeUndefined()
  })
})

describe('provider error classification', () => {
  it('classifies quota / billing failures as retryable but never auth failures', () => {
    expect(isRetryableProviderError(rateLimitedError())).toBe(true)
    expect(isRetryableProviderError(insufficientFundsError())).toBe(true)
    expect(isRetryableProviderError({ status: 402, message: 'Payment required' })).toBe(true)
    expect(isRetryableProviderError({ message: CREDITS })).toBe(true)
    expect(isRetryableProviderError(new Error('429 Too Many Requests'))).toBe(true)
    expect(isRetryableProviderError(new ProviderRequestError('bad key', { status: 401 }))).toBe(false)
    expect(isRetryableProviderError({ status: 403, message: 'forbidden' })).toBe(false)
    expect(isRetryableProviderError({ status: 400, message: 'Invalid model slug' })).toBe(false)
    expect(isRetryableProviderError(new ProviderRequestError('forced', { retryable: true }))).toBe(true)
  })

  it('does not fail over on context-window overflow (another provider would reject it too)', () => {
    const overflow = { status: 400, message: 'maximum context length exceeded: too many tokens' }
    expect(isRetryableProviderError(overflow)).toBe(false)
    expect(decideFailover({
      error: overflow,
      emitted: false,
      candidates: [{ providerId: 'dlnew', modelId: 'm' }, { providerId: 'kilo', modelId: 'kilo-auto/free' }],
      currentIndex: 0,
      tried: new Set(),
      retryable: isRetryableProviderError
    }).action).toBe('fail')
  })

  it('exposes auth/quota helpers used by the error card hints', () => {
    expect(isAuthProviderError(insufficientFundsError())).toBe(false)
    expect(isQuotaProviderError(insufficientFundsError())).toBe(true)
    expect(isQuotaProviderError(rateLimitedError())).toBe(true)
    expect(isAuthProviderError({ status: 401, message: 'unauthorized' })).toBe(true)
    expect(isQuotaProviderError({ status: 401, message: 'unauthorized' })).toBe(false)
  })
})