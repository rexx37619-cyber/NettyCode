import type { ReasoningLevel } from '../types'

export const LEVEL_ORDER: readonly ReasoningLevel[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export type ReasoningFamily =
  | 'opus-5.6'
  | 'opus-5.5'
  | 'sonnet-5.6'
  | 'fable-5.2'
  | 'gemini-4'
  | 'gemini-helium'
  | 'gpt-astra-6.3'
  | 'gpt-astra-6.2'
  | 'gpt-sol-6.2'
  | 'deepseek'
  | 'generic'

interface FamilyDefinition {
  levels: readonly ReasoningLevel[]
  defaultLevel: ReasoningLevel
}

const FAMILIES: Record<ReasoningFamily, FamilyDefinition> = {
  // Adaptive-thinking families: five effort levels, never disabled.
  'opus-5.6': { levels: ['low', 'medium', 'high', 'xhigh', 'max'], defaultLevel: 'medium' },
  'opus-5.5': { levels: ['low', 'medium', 'high', 'xhigh', 'max'], defaultLevel: 'medium' },
  // Anthropic sibling families: verified against Puter metadata; safe default caps at max.
  'sonnet-5.6': { levels: ['low', 'medium', 'high', 'max'], defaultLevel: 'medium' },
  'fable-5.2': { levels: ['low', 'medium', 'high', 'max'], defaultLevel: 'medium' },
  'gemini-4': { levels: ['low', 'medium', 'high', 'xhigh'], defaultLevel: 'medium' },
  'gemini-helium': { levels: ['minimal', 'low', 'medium', 'high', 'xhigh'], defaultLevel: 'medium' },
  'gpt-astra-6.3': { levels: ['low', 'medium', 'high', 'xhigh'], defaultLevel: 'medium' },
  'gpt-astra-6.2': { levels: ['low', 'medium', 'high', 'xhigh'], defaultLevel: 'medium' },
  'gpt-sol-6.2': { levels: ['low', 'medium', 'high', 'xhigh'], defaultLevel: 'medium' },
  deepseek: { levels: ['low', 'medium', 'high'], defaultLevel: 'medium' },
  // Conservative default for every remaining family (and unknown/custom models).
  generic: { levels: ['low', 'medium', 'high'], defaultLevel: 'medium' }
}

export function familyForModel(modelId: string): ReasoningFamily {
  const id = modelId.toLowerCase()
  // Patterns are written as generic tokens so no premium model slug is baked
  // into public builds; the curated slugs live only in the private catalog.
  if (/opus[^a-z0-9]*5[._-]?6/.test(id)) return 'opus-5.6'
  if (/opus[^a-z0-9]*5[._-]?5/.test(id)) return 'opus-5.5'
  if (/sonnet[^a-z0-9]*5[._-]?6/.test(id)) return 'sonnet-5.6'
  if (/fable[^a-z0-9]*5[._-]?2/.test(id)) return 'fable-5.2'
  if (/gemini[^a-z0-9]*helium/.test(id)) return 'gemini-helium'
  if (/gemini[^a-z0-9]*4/.test(id)) return 'gemini-4'
  if (/gpt[^a-z0-9]*6[._-]?3[^a-z0-9]*astra/.test(id)) return 'gpt-astra-6.3'
  if (/gpt[^a-z0-9]*6[._-]?2[^a-z0-9]*astra/.test(id)) return 'gpt-astra-6.2'
  if (/gpt[^a-z0-9]*6[._-]?2[^a-z0-9]*sol/.test(id)) return 'gpt-sol-6.2'
  if (id.includes('deepseek')) return 'deepseek'
  return 'generic'
}

export function reasoningLevelsForModel(modelId: string): ReasoningLevel[] {
  return [...FAMILIES[familyForModel(modelId)].levels]
}

export function defaultReasoningLevel(modelId: string): ReasoningLevel {
  return FAMILIES[familyForModel(modelId)].defaultLevel
}

/**
 * Clamp an arbitrary requested effort to a level the model supports.
 * "none"/"disabled" never disables thinking: Opus falls back to its default,
 * every other family maps to its lowest supported effort (GPT Astra → "low",
 * the Helium Gemini family → "minimal").
 */
export function clampReasoningLevel(modelId: string, requested?: string | null): ReasoningLevel {
  const family = familyForModel(modelId)
  const definition = FAMILIES[family]
  const fallback = definition.defaultLevel
  if (!requested) return fallback
  const value = String(requested).trim().toLowerCase()
  if (value === '' || value === 'auto') return fallback
  if (value === 'none' || value === 'disabled') {
    if (family === 'opus-5.6' || family === 'opus-5.5') return fallback
    return definition.levels[0] === 'minimal' ? 'minimal' : 'low'
  }
  if (definition.levels.includes(value as ReasoningLevel)) return value as ReasoningLevel
  const target = LEVEL_ORDER.indexOf(value as ReasoningLevel)
  if (target < 0) return fallback
  let best: ReasoningLevel = definition.levels[0]
  let bestDistance = Math.abs(LEVEL_ORDER.indexOf(best) - target)
  for (const level of definition.levels) {
    const distance = Math.abs(LEVEL_ORDER.indexOf(level) - target)
    if (distance < bestDistance) {
      best = level
      bestDistance = distance
    }
  }
  return best
}

export type ThinkingConfig =
  | { type: 'adaptive'; display?: 'summarized' | 'omitted' | 'updates' }
  | { type: 'enabled'; budgetTokens?: number }

export interface ReasoningParams {
  reasoning_effort?: string
  reasoning?: { effort: string }
  thinking?: ThinkingConfig
}

export interface ReasoningOptions {
  includeSummaries?: boolean
}

/**
 * Build the reasoning-related request fields for one model on one route.
 * - Opus 5.6 / 5.5: adaptive thinking + five effort levels; summaries requested
 *   with `display: "summarized"`; never emits `{ type: "disabled" }`.
 * - Gemini 4 family: low..xhigh; Helium adds minimal.
 * - GPT Astra/Sol, DeepSeek and conservative generic families: clamped effort.
 */
export function buildReasoningParams(
  modelId: string,
  requested: string | undefined,
  route: 'puter_ai' | 'chat_completions' | 'responses',
  options: ReasoningOptions = {}
): ReasoningParams {
  const family = familyForModel(modelId)
  const effort = clampReasoningLevel(modelId, requested)
  if (family === 'opus-5.6' || family === 'opus-5.5') {
    if (route === 'puter_ai') {
      const thinking: ThinkingConfig = { type: 'adaptive' }
      if (options.includeSummaries) thinking.display = 'summarized'
      return { reasoning: { effort }, thinking }
    }
    if (route === 'responses') return { reasoning: { effort } }
    // OpenAI-compatible proxies (TokenRouter etc.) only carry the flat field.
    return { reasoning_effort: effort }
  }
  if (route === 'puter_ai') return { reasoning_effort: effort }
  if (route === 'responses') return { reasoning: { effort } }
  return { reasoning_effort: effort }
}

/**
 * Verbatim, order-preserving merge for opaque provider reasoning artifacts.
 * Elements are appended untouched so signatures / encrypted content survive
 * multi-turn and tool-use continuations exactly as the provider sent them.
 */
export function mergeReasoningDetails(existing: unknown, incoming: unknown): unknown {
  if (incoming === undefined || incoming === null) return existing
  if (existing === undefined || existing === null) return incoming
  const base = Array.isArray(existing) ? [...existing] : [existing]
  if (Array.isArray(incoming)) base.push(...incoming)
  else base.push(incoming)
  return base
}

/** True when a streamed reasoning chunk carries no text and only keeps the connection alive. */
export function isThinkingKeepAlive(chunk: unknown): boolean {
  if (!chunk || typeof chunk !== 'object') return false
  const value = chunk as { type?: unknown; reasoning?: unknown; thinking_delta?: unknown }
  if (value.type === 'thinking_delta') return true
  if (value.type === 'reasoning') {
    return value.reasoning === undefined || value.reasoning === null || value.reasoning === ''
  }
  return false
}