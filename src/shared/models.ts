import type { ReasoningLevel } from './types'
import { defaultReasoningLevel, reasoningLevelsForModel } from './reasoning/policy'

export type RouteKind = 'chat_completions' | 'responses' | 'puter_ai'

export interface ModelInfo {
  id: string
  displayName: string
  providerId: string
  route: RouteKind
  contextWindow?: number
  maxOutputTokens?: number
  supportsTools: boolean
  supportsReasoning: boolean
  reasoningLevels: ReasoningLevel[]
  defaultReasoningLevel?: ReasoningLevel
  visibility: 'public' | 'private'
  source?: 'builtin' | 'catalog' | 'custom'
  /** Private Workspace display metadata — maker badge, release date label and score tag (kept verbatim, including `*`). */
  maker?: string
  releaseDate?: string
  score?: string
  /** Puter model id resolved from Puter's live catalog, or a manual override. */
  puterModelId?: string
  /** True when the effective Puter model id was confirmed against Puter's live model list. */
  verified?: boolean
  /** True when the user supplied puterModelId manually (not confirmed by a live sync). */
  idOverride?: boolean
  /** True for conservative families where reasoning can be switched off locally. */
  reasoningToggle?: boolean
  /** Provider-side capability metadata (e.g. dl.new DeepSeek V4.1 Flash 1214). */
  supportsParallelToolCalls?: boolean
  supportsImages?: boolean
}

export interface PuterStatus {
  signedIn: boolean
  username?: string | null
  allowed: boolean
  privateBuild: boolean
  allowlistConfigured: boolean
  error?: string | null
}

export const DEFAULT_MODEL_ID = 'deepseek/deepseek-v4.1-flash-1214-free'

export const DEFAULT_PUBLIC_MODEL: ModelInfo = {
  id: DEFAULT_MODEL_ID,
  displayName: 'DeepSeek V4.1 Flash (free)',
  providerId: 'tokenrouter',
  route: 'chat_completions',
  supportsTools: true,
  supportsReasoning: true,
  reasoningLevels: reasoningLevelsForModel(DEFAULT_MODEL_ID),
  defaultReasoningLevel: defaultReasoningLevel(DEFAULT_MODEL_ID),
  visibility: 'public',
  source: 'builtin'
}

/** dl.new pre-seeded default model (1M context, parallel tool calls, image input). */
export const DLNEW_MODEL_ID = 'deepseek/deepseek-v4.1-flash-1214'

export const DLNEW_MODEL: ModelInfo = {
  id: DLNEW_MODEL_ID,
  displayName: 'DeepSeek V4.1 Flash 1214 · dl.new',
  providerId: 'dlnew',
  route: 'chat_completions',
  contextWindow: 1_000_000,
  supportsTools: true,
  supportsParallelToolCalls: true,
  supportsImages: true,
  supportsReasoning: true,
  reasoningLevels: reasoningLevelsForModel(DLNEW_MODEL_ID),
  defaultReasoningLevel: defaultReasoningLevel(DLNEW_MODEL_ID),
  visibility: 'public',
  source: 'builtin'
}

// Public builds ship the free default model only; any other OpenAI-compatible
// model id (OpenRouter, paid TokenRouter routes, …) is typed into Settings and
// resolved as a custom model, so no unverified paid slug is hardcoded here.
export const PUBLIC_MODELS: ModelInfo[] = [DEFAULT_PUBLIC_MODEL, DLNEW_MODEL]