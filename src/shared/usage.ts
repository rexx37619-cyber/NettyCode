import type { TokenUsage } from './types'

export interface UsageLike {
  promptTokens: number
  cachedTokens?: number
}

/**
 * Cache-hit ratio for the prompt tokens of one provider call
 * (`usage.prompt_tokens_details.cached_tokens / prompt_tokens`), 0..1.
 * Returns undefined when the provider did not report cached tokens.
 */
export function cacheHitRatio(usage: UsageLike | null | undefined): number | undefined {
  if (!usage) return undefined
  const cached = usage.cachedTokens
  const prompt = usage.promptTokens
  if (typeof cached !== 'number' || !Number.isFinite(cached) || cached <= 0) return undefined
  if (typeof prompt !== 'number' || !Number.isFinite(prompt) || prompt <= 0) return undefined
  return Math.min(1, cached / prompt)
}

/** Short label such as `64% cached`; undefined when the provider reported no cache detail. */
export function formatCacheHit(usage: UsageLike | null | undefined): string | undefined {
  const ratio = cacheHitRatio(usage)
  if (ratio === undefined) return undefined
  return `${Math.round(ratio * 100)}% cached`
}

/** Tooltip-friendly detail: `64% cached (8,192 of 12,345 input tokens)`. */
export function describeCacheHit(usage: UsageLike | null | undefined): string | undefined {
  const ratio = cacheHitRatio(usage)
  if (ratio === undefined || !usage) return undefined
  const cached = Math.round(usage.cachedTokens ?? 0)
  return `${Math.round(ratio * 100)}% cached (${cached.toLocaleString()} of ${usage.promptTokens.toLocaleString()} input tokens)`
}

/** True when usage carries the provider's prompt-cache detail. */
export function hasCacheUsage(usage: TokenUsage | null | undefined): boolean {
  return cacheHitRatio(usage) !== undefined
}