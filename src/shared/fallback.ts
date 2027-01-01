import type { FallbackEntry } from './types'

/**
 * Default order for the automatic quota/429 failover chain. Every entry is
 * only attempted when its provider is actually usable (keyless, local, or
 * configured with a vault/env key); explicit `settings.fallbacks` always come
 * first in the user-defined order.
 */
export const DEFAULT_FREE_FALLBACK_ORDER: readonly FallbackEntry[] = [
  { providerId: 'kilo', modelId: 'kilo-auto/free' },
  { providerId: 'apinex', modelId: 'deepseek/deepseek-v4.1-flash-1214' },
  { providerId: 'freeinference', modelId: 'deepseek/deepseek-v4.1-flash-1214' },
  { providerId: 'nvidia', modelId: '' },
  { providerId: 'openrouter', modelId: 'deepseek/deepseek-v4.1-flash-1214:free' }
]

/** Hard cap on candidates in one chain: primary + explicit + auto defaults, each tried once. */
export const MAX_FALLBACK_TARGETS = 6