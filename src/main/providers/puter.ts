import type { TokenUsage, ToolCall } from '@shared/types'
import type { PuterStatus } from '@shared/models'
import { asProviderError } from '@shared/errors'
import { buildReasoningParams, isThinkingKeepAlive } from '@shared/reasoning/policy'
import {
  privateAllowlistConfigured,
  privateBuildEnabled,
  verifyAllowlist
} from '@private-workspace'
import {
  clearPuterToken,
  getDecryptedPuterToken,
  setPuterToken
} from '../security/vault'
import type { TurnResult, WireMessage } from './openaiCompat'
import {
  assertPuterPayload,
  DEFAULT_PUTER_TOOL_BUDGET_BYTES,
  isReasoningRejection,
  isTokenLimitRejection,
  sanitizeTools
} from './puterPayload'

/**
 * Default output-token cap sent with every Puter request. Without it Puter
 * pre-authorises credits against the model's full maximum output budget, which
 * is large enough on frontier models to trip `insufficient_funds` even with a
 * funded account. Override with NETTY_PUTER_MAX_TOKENS (256–65536); 0/off omits it.
 */
const DEFAULT_PUTER_MAX_TOKENS = 8192
const MIN_PUTER_MAX_TOKENS = 256
const MAX_PUTER_MAX_TOKENS = 65536

function puterMaxTokens(): number | null {
  const raw = process.env.NETTY_PUTER_MAX_TOKENS?.trim().toLowerCase()
  if (raw === '0' || raw === 'off' || raw === 'false' || raw === 'none') return null
  const parsed = raw ? Number(raw) : Number.NaN
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_PUTER_MAX_TOKENS
  return Math.min(MAX_PUTER_MAX_TOKENS, Math.max(MIN_PUTER_MAX_TOKENS, Math.floor(parsed)))
}

function puterToolBudgetBytes(): number {
  const raw = process.env.NETTY_PUTER_TOOLS_MAX_BYTES?.trim()
  const parsed = raw ? Number(raw) : Number.NaN
  if (raw === '0' || raw === 'off') return 0
  if (!Number.isFinite(parsed) || parsed < 4096) return DEFAULT_PUTER_TOOL_BUDGET_BYTES
  return Math.min(1_000_000, Math.floor(parsed))
}

interface PuterUser {
  username?: string
  email?: string
  uuid?: string
}

interface PuterLike {
  ai: {
    chat(
      messages: Record<string, unknown>[],
      options: Record<string, unknown>
    ): Promise<unknown>
    listModels(provider?: string): Promise<Record<string, unknown>[]>
  }
  auth: {
    getUser(): Promise<PuterUser>
    whoami?: () => Promise<PuterUser>
  }
}

interface PuterSdk {
  init(authToken?: string): unknown
  getAuthToken(guiOrigin?: string): Promise<string>
}

/**
 * The Puter Node SDK is loaded lazily at runtime, and only by private builds.
 * Public bundles never touch `@heyputer/puter.js/src/init.cjs` on startup
 * (no top-level require of the SDK in the public main process path).
 */
let sdkPromise: Promise<PuterSdk> | null = null
function loadSdk(): Promise<PuterSdk> {
  if (!sdkPromise) {
    sdkPromise = import('@heyputer/puter.js/src/init.cjs').then((mod) => {
      const m = mod as unknown as { init?: PuterSdk['init']; getAuthToken?: PuterSdk['getAuthToken']; default?: PuterSdk }
      const initFn = m.init ?? m.default?.init
      const authFn = m.getAuthToken ?? m.default?.getAuthToken
      if (typeof initFn !== 'function' || typeof authFn !== 'function') {
        throw new Error('Puter SDK did not expose init/getAuthToken.')
      }
      return { init: initFn, getAuthToken: authFn }
    })
    sdkPromise.catch(() => {
      sdkPromise = null
    })
  }
  return sdkPromise
}

let activeToken: string | null = null
let instance: PuterLike | null = null
let lastError: string | null = null

function instanceFor(token: string, sdk: PuterSdk): PuterLike {
  if (!instance || activeToken !== token) {
    // init.cjs runs the Puter bundle in a Node vm context with the token set.
    instance = sdk.init(token) as unknown as PuterLike
    activeToken = token
  }
  return instance
}

async function resolveToken(): Promise<string | null> {
  // Desktop-safe path: PUTER_AUTH_TOKEN when provided, otherwise the token
  // obtained by getAuthToken() / the encrypted main-process vault.
  const envToken = process.env.PUTER_AUTH_TOKEN?.trim()
  if (envToken) return envToken
  if (activeToken) return activeToken
  const stored = await getDecryptedPuterToken()
  if (stored) {
    activeToken = stored
    return stored
  }
  return null
}

export async function puterStatus(): Promise<PuterStatus> {
  const base: PuterStatus = {
    signedIn: false,
    username: null,
    allowed: false,
    privateBuild: privateBuildEnabled,
    allowlistConfigured: privateAllowlistConfigured
  }
  // Public builds do not include the Private Developer Workspace at all.
  if (!privateBuildEnabled) return base
  try {
    const token = await (async () => {
      const env = process.env.PUTER_AUTH_TOKEN?.trim()
      return env || activeToken || (await getDecryptedPuterToken())
    })()
    if (!token) return base
    const sdk = await loadSdk()
    const puter = instanceFor(token, sdk)
    const user = await puter.auth.getUser()
    const username = typeof user?.username === 'string' ? user.username : null
    const email = typeof user?.email === 'string' ? user.email : null
    const allowed = verifyAllowlist({ username, email })
    lastError = null
    return { ...base, signedIn: true, username, allowed }
  } catch (error) {
    const formatted = asProviderError(error, { providerId: 'puter' })
    const status = (formatted as { status?: number }).status
    if (status === 401 || /unauthorized|auth|token/i.test(formatted.message)) {
      activeToken = null
      instance = null
      await clearPuterToken().catch(() => undefined)
    }
    lastError = formatted.message
    return { ...base, error: formatted.message }
  }
}

export async function puterSignIn(): Promise<PuterStatus> {
  if (!privateBuildEnabled) return puterStatus()
  if (process.env.PUTER_AUTH_TOKEN?.trim()) return puterStatus()
  try {
    const sdk = await loadSdk()
    // getAuthToken opens the Puter sign-in page in the system browser and
    // resolves via a one-shot loopback callback with a random state token.
    const token = await sdk.getAuthToken('https://puter.com')
    activeToken = token
    instance = null
    await setPuterToken(token)
    lastError = null
  } catch (error) {
    lastError = asProviderError(error, { providerId: 'puter' }).message
    return { ...(await puterStatus()), error: lastError }
  }
  return puterStatus()
}

export async function puterSignOut(): Promise<PuterStatus> {
  activeToken = null
  instance = null
  lastError = null
  if (privateBuildEnabled && !process.env.PUTER_AUTH_TOKEN?.trim()) {
    await clearPuterToken().catch(() => undefined)
  }
  return puterStatus()
}

export async function listPuterCatalog(): Promise<unknown[]> {
  if (!privateBuildEnabled) return []
  try {
    const token = await resolveToken()
    if (!token) return []
    const models = await instanceFor(token, await loadSdk()).ai.listModels()
    return Array.isArray(models) ? models : []
  } catch {
    return []
  }
}

export interface PuterTurnOptions {
  modelId: string
  reasoningLevel?: string
  /** False when the user toggled reasoning off for a conservative-default model. */
  reasoningEnabled?: boolean
  includeSummaries?: boolean
  messages: WireMessage[]
  tools?: unknown[]
  signal: AbortSignal
  onText?: (text: string) => void
  onReasoning?: (text: string) => void
  onUsage?: (usage: TokenUsage) => void
  /** Non-fatal advisories (dropped tools, reasoning retry) surfaced as a subtle notice. */
  onNotice?: (text: string) => void
}

function puterMessages(messages: WireMessage[]): Record<string, unknown>[] {
  return messages.map((message) => {
    if (message.role === 'assistant') {
      const out: Record<string, unknown> = { role: 'assistant', content: message.content ?? '' }
      if (message.tool_calls?.length) {
        out.tool_calls = message.tool_calls.map((call) => ({
          id: call.id,
          function: { name: call.function.name, arguments: call.function.arguments }
        }))
      }
      // Opaque reasoning artifacts are resent verbatim on every continuation.
      if (message.reasoning_details !== undefined) {
        out.reasoning_details = message.reasoning_details
      }
      return out
    }
    if (message.role === 'tool') {
      return { role: 'tool', tool_call_id: message.tool_call_id, content: message.content ?? '' }
    }
    return { role: message.role, content: message.content ?? '' }
  })
}

function usageFromChunk(chunk: Record<string, any>): TokenUsage | undefined {
  const details = (chunk.usageDetails ?? {}) as Record<string, number | undefined>
  const raw = (chunk.usage ?? {}) as Record<string, any>
  const input = details.inputTokens ?? raw.input_tokens ?? raw.prompt_tokens
  const output = details.outputTokens ?? raw.output_tokens ?? raw.completion_tokens
  if (input === undefined && output === undefined) return undefined
  const promptDetails = (raw.prompt_tokens_details ?? raw.input_tokens_details ?? {}) as Record<string, number | undefined>
  return {
    promptTokens: input ?? 0,
    completionTokens: output ?? 0,
    reasoningTokens: details.reasoningTokens,
    cachedTokens: details.cacheReadTokens ?? promptDetails.cached_tokens,
    totalTokens: (input ?? 0) + (output ?? 0)
  }
}

interface ConsumedStream {
  content: string
  reasoning: string
  details: unknown[]
  toolCalls: ToolCall[]
  finishReason: string
  usage?: TokenUsage
}

/** Consume one Puter stream (or non-streamed message object) into a turn result. */
async function consumeStream(
  payload: unknown,
  options: PuterTurnOptions,
  sink: (text: string) => void,
  sinkReasoning: (text: string) => void,
  sinkUsage: (usage: TokenUsage) => void
): Promise<ConsumedStream> {
  const state: ConsumedStream = {
    content: '',
    reasoning: '',
    details: [],
    toolCalls: [],
    finishReason: 'stop'
  }

  const applyChunk = (chunk: Record<string, any>): void => {
    if (isThinkingKeepAlive(chunk)) return
    switch (chunk.type) {
      case 'text':
        if (typeof chunk.text === 'string' && chunk.text) {
          state.content += chunk.text
          sink(chunk.text)
        }
        break
      case 'reasoning':
        if (typeof chunk.reasoning === 'string' && chunk.reasoning) {
          state.reasoning += chunk.reasoning
          sinkReasoning(chunk.reasoning)
        }
        break
      case 'reasoning_start':
      case 'reasoning_detail':
        if (chunk.detail !== undefined && chunk.detail !== null) state.details.push(chunk.detail)
        break
      case 'tool_use': {
        if (typeof chunk.name === 'string') {
          state.toolCalls.push({
            id: typeof chunk.id === 'string' && chunk.id ? chunk.id : `call_${state.toolCalls.length}_${Date.now()}`,
            name: chunk.name,
            arguments: JSON.stringify(chunk.input ?? {})
          })
        }
        break
      }
      case 'usage': {
        const mapped = usageFromChunk(chunk)
        if (mapped) {
          state.usage = mapped
          sinkUsage(mapped)
        }
        if (typeof chunk.finish_reason === 'string' && chunk.finish_reason) {
          state.finishReason = chunk.finish_reason
        }
        break
      }
      case 'error':
        throw Object.assign(
          new Error(
            typeof chunk.message === 'string' && chunk.message
              ? chunk.message
              : typeof (chunk.error as { message?: string } | undefined)?.message === 'string'
                ? String((chunk.error as { message?: string }).message)
                : 'Puter reported an error mid-stream.'
          ),
          { code: typeof chunk.code === 'string' ? chunk.code : undefined, error: chunk.error ?? chunk }
        )
      default:
        // Non-streamed message objects arrive as a single OpenAI-style message.
        if (typeof chunk.content === 'string' && chunk.content && !chunk.type) {
          state.content += chunk.content
          sink(chunk.content)
        }
        if (Array.isArray(chunk.tool_calls)) {
          for (const call of chunk.tool_calls as Array<Record<string, any>>) {
            const name = call?.function?.name ?? call?.name
            if (typeof name !== 'string') continue
            state.toolCalls.push({
              id: typeof call.id === 'string' && call.id ? call.id : `call_${state.toolCalls.length}_${Date.now()}`,
              name,
              arguments:
                typeof call.function?.arguments === 'string'
                  ? call.function.arguments
                  : JSON.stringify(call.function?.arguments ?? call.input ?? {})
            })
          }
        }
        break
    }
  }

  const parsed = assertPuterPayload(payload, { modelId: options.modelId })
  if ('stream' in parsed) {
    for await (const chunk of parsed.stream) {
      if (options.signal.aborted) break
      applyChunk(chunk as Record<string, any>)
    }
  } else {
    applyChunk(parsed.single)
  }
  return state
}

/**
 * One streaming turn through Puter's User-Pays AI API. Every request is billed
 * to the signed-in user's own Puter account by Puter itself.
 */
export async function runPuterTurn(options: PuterTurnOptions): Promise<TurnResult> {
  if (!privateBuildEnabled) throw new Error('Puter AI is not available in this build.')
  const token = await resolveToken()
  if (!token) throw new Error('Connect a Puter account in Settings first.')
  const puter = instanceFor(token, await loadSdk())

  const params =
    options.reasoningEnabled === false
      ? {}
      : buildReasoningParams(options.modelId, options.reasoningLevel, 'puter_ai', {
          includeSummaries: options.includeSummaries
        })

  let tools: Record<string, unknown>[] | undefined
  if (options.tools?.length) {
    const sanitized = sanitizeTools(options.tools, 128, puterToolBudgetBytes())
    for (const warning of sanitized.warnings) options.onNotice?.(warning)
    if (sanitized.tools.length) tools = sanitized.tools
  }

  const maxTokens = puterMaxTokens()

  const buildRequest = (withReasoning: boolean, withMaxTokens: boolean): Record<string, unknown> => {
    const request: Record<string, unknown> = {
      model: options.modelId,
      stream: true,
      signal: options.signal,
      ...(withReasoning ? params : {})
    }
    if (withMaxTokens && maxTokens !== null) request.max_tokens = maxTokens
    if (tools?.length) {
      request.tools = tools
      request.toolChoice = 'auto'
    }
    return request
  }

  const messages = puterMessages(options.messages)
  const hasReasoningParams = Object.keys(params).length > 0

  const send = async (withReasoning: boolean, withMaxTokens: boolean): Promise<unknown> => {
    try {
      return await puter.ai.chat(messages, buildRequest(withReasoning, withMaxTokens))
    } catch (error) {
      throw asProviderError(error, { providerId: 'puter', modelId: options.modelId })
    }
  }

  const sink = (text: string): void => options.onText?.(text)
  const sinkReasoning = (text: string): void => options.onReasoning?.(text)
  const sinkUsage = (usage: TokenUsage): void => options.onUsage?.(usage)

  // A vendor may reject the reasoning fields or `max_tokens` outright. Drop the
  // rejected optional field, retry (at most twice), and tell the user instead of
  // failing the whole turn.
  let payload: unknown
  let withReasoning = hasReasoningParams
  let withMaxTokens = maxTokens !== null
  for (let attempt = 0; ; attempt += 1) {
    try {
      payload = await send(withReasoning, withMaxTokens)
      break
    } catch (error) {
      if (attempt >= 2) throw error
      if (withReasoning && isReasoningRejection(error)) {
        withReasoning = false
        options.onNotice?.(
          `${options.modelId} rejected the reasoning parameters — retried without them. Lower the effort level to skip this retry.`
        )
        continue
      }
      if (withMaxTokens && isTokenLimitRejection(error)) {
        withMaxTokens = false
        options.onNotice?.(
          `${options.modelId} rejected max_tokens — retried without the output cap (set NETTY_PUTER_MAX_TOKENS=0 to skip this retry).`
        )
        continue
      }
      throw error
    }
  }

  try {
    const consumed = await consumeStream(payload, options, sink, sinkReasoning, sinkUsage)
    return {
      content: consumed.content,
      reasoning: consumed.reasoning,
      reasoningDetails: consumed.details.length ? consumed.details : undefined,
      toolCalls: consumed.toolCalls,
      finishReason: consumed.finishReason,
      usage: consumed.usage
    }
  } catch (error) {
    if (options.signal.aborted) throw error
    if (typeof (payload as { cancel?: unknown })?.cancel === 'function') {
      await (payload as unknown as { cancel: () => Promise<unknown> }).cancel().catch(() => undefined)
    }
    throw asProviderError(error, { providerId: 'puter', modelId: options.modelId })
  }
}
