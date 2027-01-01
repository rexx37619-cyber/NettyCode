import type { FallbackEntry } from '@shared/types'
import { DEFAULT_FREE_FALLBACK_ORDER, MAX_FALLBACK_TARGETS } from '@shared/fallback'

export { DEFAULT_FREE_FALLBACK_ORDER, MAX_FALLBACK_TARGETS }

export interface FallbackPlanInput {
  primary: { providerId: string; modelId: string }
  /** User-defined fallback list (already in the user's preferred order). */
  explicit: readonly FallbackEntry[]
  /** The opt-in automatic chain toggle. */
  auto: boolean
  /** True when the provider is keyless/local/custom or has a vault/env credential right now. */
  usable: (providerId: string) => boolean
}

/**
 * Pure planning step for the failover chain:
 *  1. the active/primary provider,
 *  2. explicit user-defined fallbacks in their order,
 *  3. when `auto` is on, configured/keyless free providers in the default order.
 * Every provider appears at most once and the result is bounded so a failing
 * turn can never bounce between candidates (each one is tried at most once).
 */
export function planFallbackEntries(input: FallbackPlanInput): FallbackEntry[] {
  const seenProviders = new Set<string>([input.primary.providerId])
  const out: FallbackEntry[] = []
  const capacity = MAX_FALLBACK_TARGETS - 1

  const push = (entry: FallbackEntry): void => {
    if (out.length >= capacity) return
    const providerId = entry.providerId.trim()
    if (!providerId || seenProviders.has(providerId)) return
    seenProviders.add(providerId)
    out.push({ providerId, modelId: (entry.modelId ?? '').trim() })
  }

  for (const entry of input.explicit.slice(0, capacity)) push(entry)
  if (input.auto) {
    for (const entry of DEFAULT_FREE_FALLBACK_ORDER) {
      if (out.length >= capacity) break
      if (seenProviders.has(entry.providerId)) continue
      if (!input.usable(entry.providerId)) continue
      push(entry)
    }
  }
  return out
}

export function fallbackKey(entry: { providerId: string; modelId: string }): string {
  return `${entry.providerId}:${entry.modelId}`
}

export interface FallbackCandidateView {
  requiresConfiguration: boolean
  config?: { enabled?: boolean }
  keyless?: boolean
  local?: boolean
  configured: boolean
}

/**
 * Whether the automatic chain should consider this provider usable:
 * keyless or local, or configured with a credential right now (vault or env).
 */
export function providerUsableForFallback(view: FallbackCandidateView | undefined): boolean {
  if (!view) return false
  if (view.requiresConfiguration) return false
  if (view.config?.enabled === false) return false
  return Boolean(view.keyless || view.local || view.configured)
}

export interface FailoverDecision {
  /** 'failover' = try `nextIndex`; 'fail' = surface the error to the user. */
  action: 'fail' | 'failover'
  /** Candidate index to try next (only when action === 'failover'). */
  nextIndex?: number
  /** Candidate key that just failed and must never be retried in this stream. */
  markFailedKey?: string
}

export interface DecideFailoverInput {
  error: unknown
  /** True when any assistant text/reasoning/usage already streamed from this candidate. */
  emitted: boolean
  candidates: readonly FallbackEntry[]
  currentIndex: number
  /** Keys already exhausted in this stream (1 hop per candidate — prevents loops). */
  tried: ReadonlySet<string>
  retryable: (error: unknown) => boolean
}

/**
 * Failover gate used by the agent loop:
 *  - only BEFORE any assistant text streamed (`emitted === false`),
 *  - only on retryable quota / billing / rate-limit / availability errors
 *    (429, insufficient_funds, weekly cap / paused-until-Monday, 402, 5xx, network),
 *  - auth errors (401/403) are reported to the user, never retried silently,
 *  - every candidate is tried at most once (`tried` + forward-only search).
 */
export function decideFailover(input: DecideFailoverInput): FailoverDecision {
  const current = input.candidates[input.currentIndex]
  if (!current) return { action: 'fail' }
  const currentKey = fallbackKey(current)
  const markFailedKey = currentKey
  if (input.emitted) return { action: 'fail', markFailedKey }
  if (!input.retryable(input.error)) return { action: 'fail', markFailedKey }
  const tried = new Set(input.tried)
  tried.add(currentKey)
  for (let index = input.currentIndex + 1; index < input.candidates.length; index += 1) {
    if (tried.has(fallbackKey(input.candidates[index]))) continue
    return { action: 'failover', nextIndex: index, markFailedKey }
  }
  return { action: 'fail', markFailedKey }
}