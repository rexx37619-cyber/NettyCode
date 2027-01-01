import type { Settings, TokenUsage } from '@shared/types'
import { currentPrivateModels, privateBuildEnabled } from '@private-workspace'
import { runAnthropicTurn } from './anthropic'
import { ProviderRequestError } from './errors'
import { planFallbackEntries, providerUsableForFallback } from './fallback'
import { runGeminiTurn } from './gemini'
import { runOpenAiTurn, type TurnResult, type WireMessage } from './openaiCompat'
import { puterStatus, runPuterTurn } from './puter'
import { effectiveModelId, listProviderViews, resolveProviderRuntime } from './providerRegistry'
import { isPrivateUnlocked } from './registry'

export type TargetProtocol =
  | 'openai-compatible'
  | 'anthropic-messages'
  | 'google-gemini'
  | 'azure-openai'
  | 'puter-ai'

export interface ResolvedTarget {
  providerId: string
  providerName: string
  protocol: TargetProtocol
  baseUrl: string
  modelId: string
  route: 'chat_completions' | 'responses'
  apiKey: string | null
  headers: Record<string, string>
  maxOutputTokens?: number
  viaFallback: boolean
  /** False when the user switched reasoning off for a conservative private model. */
  supportsReasoning?: boolean
}

async function resolvePrivateTarget(settings: Settings, modelIdHint: string | undefined): Promise<ResolvedTarget> {
  const status = await puterStatus()
  if (!privateBuildEnabled || !isPrivateUnlocked(status)) {
    throw new Error(
      status.error
        ? `Private Developer Workspace locked: ${status.error}`
        : 'Private Developer Workspace is locked. Connect an allowlisted Puter account in Settings → Private Workspace.'
    )
  }
  const catalog = currentPrivateModels()
  const requested = (modelIdHint || (settings.providerId === 'puter' ? settings.modelId : '') || '').trim()
  let catalogModel = requested ? catalog.find((model) => model.id === requested) : undefined
  if (!requested) catalogModel = catalog.find((model) => model.puterModelId) ?? catalog[0]
  if (!catalogModel && !requested) {
    throw new Error('No Private Developer Workspace model is available. Refresh the Puter catalog in Settings.')
  }
  let apiModelId: string
  let supportsReasoning: boolean | undefined
  if (catalogModel) {
    if (!catalogModel.puterModelId) {
      throw new Error(
        `The Puter model ID for “${catalogModel.displayName}” is unverified. Open Settings → Private Workspace, click “Sync Puter Model IDs”, or set its slug manually before using it.`
      )
    }
    apiModelId = catalogModel.puterModelId
    supportsReasoning = catalogModel.supportsReasoning
  } else {
    // Legacy / explicitly configured Puter slug (e.g. an alias or an ad-hoc model id).
    const byPuterId = catalog.find((model) => model.puterModelId === requested)
    if (byPuterId?.puterModelId) {
      apiModelId = byPuterId.puterModelId
      supportsReasoning = byPuterId.supportsReasoning
    } else {
      apiModelId = requested
    }
  }
  return {
    providerId: 'puter',
    providerName: 'Puter Private Workspace',
    protocol: 'puter-ai',
    baseUrl: 'puter://ai',
    modelId: apiModelId,
    route: 'chat_completions',
    apiKey: null,
    headers: {},
    viaFallback: false,
    ...(supportsReasoning !== undefined ? { supportsReasoning } : {})
  }
}

async function resolveOne(
  settings: Settings,
  providerId: string,
  modelIdHint: string | undefined,
  viaFallback: boolean
): Promise<ResolvedTarget> {
  if (providerId === 'puter') return { ...(await resolvePrivateTarget(settings, modelIdHint)), viaFallback }
  const runtime = await resolveProviderRuntime(providerId)
  const view = runtime.view

  if (view.protocol === 'aws-bedrock' || view.protocol === 'google-vertex') {
    throw new Error(
      `${view.name} requires cloud credentials and a dedicated adapter (Local Adapter interface) — it is not available for direct chat in this build. Use a custom OpenAI-compatible endpoint or a router instead.`
    )
  }
  if (view.protocol === 'custom') {
    throw new Error(
      `${view.name} uses a non-OpenAI schema (Requires configuration). ${view.note ?? 'Set a compatible Base URL or add a custom provider that exposes an OpenAI-compatible API.'}`
    )
  }

  const modelFromSettings = settings.providerId === providerId ? settings.modelId : ''
  const modelId =
    (viaFallback ? modelIdHint : modelIdHint || modelFromSettings)?.trim() || effectiveModelId(view) || view.models[0] || ''
  if (!modelId) {
    throw new Error(`${view.name} has no model id yet. Add one in Settings → Providers.`)
  }

  // TokenRouter keeps legacy Settings fields (baseUrl / route) as an override for convenience.
  let baseUrl = runtime.baseUrl
  let route: 'chat_completions' | 'responses' = runtime.route
  if (providerId === 'tokenrouter') {
    if (!view.config.baseUrl && settings.baseUrl && settings.baseUrl.replace(/\/+$/, '') !== view.baseUrl) {
      baseUrl = settings.baseUrl.replace(/\/+$/, '')
    }
    if (!view.config.route) route = settings.route
  }
  if (!baseUrl) throw new Error(`${view.name} needs a Base URL. Configure it in Settings → Providers.`)
  if (!runtime.apiKey && !view.local && !view.keyless && view.source !== 'custom') {
    throw new Error(`${view.name} needs an API key. Add it in Settings → Providers.`)
  }

  return {
    providerId: view.id,
    providerName: view.name,
    protocol: view.protocol as TargetProtocol,
    baseUrl,
    modelId,
    route: view.protocol === 'azure-openai' ? 'chat_completions' : route,
    apiKey: runtime.apiKey,
    headers: runtime.headers,
    maxOutputTokens: runtime.maxOutputTokens,
    viaFallback
  }
}

/**
 * Resolve the active provider selection plus the failover chain.
 *
 * Order:
 *   1. the active/primary provider,
 *   2. user-defined `settings.fallbacks` in their order,
 *   3. when `settings.fallbackChain` is on, configured/keyless free providers from
 *      the default order (Kilo Gateway keyless → APInex → FreeInference → NVIDIA NIM
 *      → OpenRouter :free).
 *
 * Later entries are only tried when an earlier one fails with a retryable
 * quota/rate-limit/availability error before any assistant text streamed, and
 * every candidate is tried at most once per stream.
 */
export async function resolveTargets(
  settings: Settings,
  request: { providerId?: string; modelId?: string }
): Promise<ResolvedTarget[]> {
  const providerId = (request.providerId || settings.providerId || 'tokenrouter').trim()
  const primary = await resolveOne(settings, providerId, request.modelId, false)
  const targets: ResolvedTarget[] = [primary]

  // Snapshot which providers are usable right now (keyless/local or vault/env credential).
  const views = settings.fallbackChain
    ? await listProviderViews().catch(() => [])
    : []
  const viewById = new Map(views.map((view) => [view.id, view]))
  const planned = planFallbackEntries({
    primary: { providerId: primary.providerId, modelId: primary.modelId },
    explicit: settings.fallbacks ?? [],
    auto: settings.fallbackChain === true,
    usable: (id) => providerUsableForFallback(viewById.get(id))
  })

  for (const fallback of planned) {
    try {
      const target = await resolveOne(settings, fallback.providerId, fallback.modelId || undefined, true)
      if (!targets.some((item) => item.providerId === target.providerId && item.modelId === target.modelId)) {
        targets.push(target)
      }
    } catch {
      // Unusable fallback entries are skipped rather than blocking the primary provider.
    }
  }
  return targets
}

export interface ProviderTurnRequest {
  settings: Settings
  target: ResolvedTarget
  messages: WireMessage[]
  reasoningLevel?: string
  includeSummaries?: boolean
  tools?: unknown[]
  signal: AbortSignal
  onText?: (text: string) => void
  onReasoning?: (text: string) => void
  onUsage?: (usage: TokenUsage) => void
  /** Non-fatal advisories: dropped tool schemas, reasoning-parameter retry. */
  onNotice?: (text: string) => void
}

/** Single dispatch point for every protocol adapter. */
export async function runProviderTurn(request: ProviderTurnRequest): Promise<TurnResult> {
  const target = request.target
  const common = {
    baseUrl: target.baseUrl,
    apiKey: target.apiKey ?? '',
    modelId: target.modelId,
    reasoningLevel: request.reasoningLevel,
    includeSummaries: request.includeSummaries,
    messages: request.messages,
    tools: request.tools,
    signal: request.signal,
    onText: request.onText,
    onReasoning: request.onReasoning,
    onUsage: request.onUsage,
    onNotice: request.onNotice
  }
  switch (target.protocol) {
    case 'puter-ai':
      return runPuterTurn({
        modelId: target.modelId,
        reasoningLevel: request.reasoningLevel,
        reasoningEnabled: target.supportsReasoning !== false,
        includeSummaries: request.includeSummaries,
        messages: request.messages,
        tools: request.tools,
        signal: request.signal,
        onText: request.onText,
        onReasoning: request.onReasoning,
        onUsage: request.onUsage,
        onNotice: request.onNotice
      })
    case 'anthropic-messages':
      return runAnthropicTurn({
        ...common,
        headers: target.headers,
        maxOutputTokens: target.maxOutputTokens
      })
    case 'google-gemini':
      return runGeminiTurn({
        ...common,
        headers: target.headers,
        maxOutputTokens: target.maxOutputTokens
      })
    case 'azure-openai':
      return runOpenAiTurn({
        ...common,
        route: 'chat_completions',
        protocol: 'azure-openai',
        headers: target.headers
      })
    case 'openai-compatible':
      return runOpenAiTurn({
        ...common,
        route: target.route,
        protocol: 'openai-compatible',
        headers: target.headers
      })
    default:
      throw new ProviderRequestError(`Unsupported provider protocol: ${String(target.protocol)}`, { retryable: false })
  }
}