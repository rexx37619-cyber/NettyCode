import type { ToolCall, TokenUsage } from '@shared/types'
import { buildReasoningParams } from '@shared/reasoning/policy'
import { ProviderRequestError, retryAfterFromHeader } from './errors'
import { isReasoningRejection } from './puterPayload'

export interface WireToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

export interface WireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content?: string | null
  tool_calls?: WireToolCall[]
  tool_call_id?: string
  reasoning_details?: unknown
}

export interface TurnOptions {
  baseUrl: string
  route: 'chat_completions' | 'responses'
  protocol?: 'openai-compatible' | 'azure-openai'
  apiKey: string
  headers?: Record<string, string>
  modelId: string
  reasoningLevel?: string
  includeSummaries?: boolean
  messages: WireMessage[]
  tools?: unknown[]
  signal: AbortSignal
  onText?: (text: string) => void
  onReasoning?: (text: string) => void
  onUsage?: (usage: TokenUsage) => void
  /** Non-fatal advisories (e.g. reasoning_effort rejected and retried without it). */
  onNotice?: (text: string) => void
}

export interface TurnResult {
  content: string
  reasoning: string
  reasoningDetails?: unknown
  toolCalls: ToolCall[]
  finishReason: string
  usage?: TokenUsage
}

function endpoint(options: TurnOptions, route: TurnOptions['route']): string {
  const base = options.baseUrl.replace(/\/+$/, '')
  if (options.protocol === 'azure-openai') {
    // Azure OpenAI expects the resource endpoint; the deployment name is the model id.
    const root = base.replace(/\/(openai)?\/?$/, '')
    return `${root}/openai/deployments/${encodeURIComponent(options.modelId)}/chat/completions?api-version=2024-10-21`
  }
  return `${base}/${route === 'responses' ? 'responses' : 'chat/completions'}`
}

function authHeaders(options: TurnOptions, sse: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(sse ? { accept: 'text/event-stream' } : {}),
    'x-title': 'Netty Code'
  }
  if (options.apiKey) {
    if (options.protocol === 'azure-openai') headers['api-key'] = options.apiKey
    else headers.authorization = `Bearer ${options.apiKey}`
  }
  // User-configured extra headers win over defaults (custom auth schemes, org ids, etc.).
  return { ...headers, ...(options.headers ?? {}) }
}

function usageOf(raw: Record<string, any>): TokenUsage {
  const prompt = raw.prompt_tokens ?? raw.input_tokens ?? 0
  const completion = raw.completion_tokens ?? raw.output_tokens ?? 0
  const completionDetails = raw.completion_tokens_details ?? raw.output_tokens_details ?? {}
  const promptDetails = raw.prompt_tokens_details ?? raw.input_tokens_details ?? {}
  return {
    promptTokens: prompt,
    completionTokens: completion,
    reasoningTokens: completionDetails.reasoning_tokens,
    cachedTokens: promptDetails.cached_tokens,
    totalTokens: raw.total_tokens ?? prompt + completion
  }
}

async function* sseBlocks(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const read = await reader.read()
      if (read.done) break
      buffer += decoder.decode(read.value, { stream: true }).replace(/\r\n/g, '\n')
      let boundary: number
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const data = block
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim())
          .join('\n')
        if (data) yield data
      }
    }
    const tail = buffer
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .join('\n')
    if (tail) yield tail
  } finally {
    reader.releaseLock()
  }
}

function responseError(body: string, status: number, statusText: string, retryAfterMs?: number): ProviderRequestError {
  let message = body
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } | string; message?: string }
    if (typeof parsed.error === 'string') message = parsed.error
    else if (parsed.error?.message) message = parsed.error.message
    else if (parsed.message) message = parsed.message
  } catch {
    // Use raw body.
  }
  return new ProviderRequestError(`Provider returned ${status}: ${message.slice(0, 600) || statusText}`, {
    status,
    retryAfterMs
  })
}

function chatCompletionsPayload(options: TurnOptions): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    model: options.modelId,
    messages: options.messages,
    stream: true,
    stream_options: { include_usage: true }
  }
  if (options.tools?.length) {
    payload.tools = options.tools
    payload.tool_choice = 'auto'
  }
  const reasoning = buildReasoningParams(options.modelId, options.reasoningLevel, 'chat_completions', {
    includeSummaries: options.includeSummaries ?? true
  })
  if (reasoning.reasoning_effort) payload.reasoning_effort = reasoning.reasoning_effort
  return payload
}

async function runChatCompletions(options: TurnOptions): Promise<TurnResult> {
  const payload = chatCompletionsPayload(options)
  const post = (body: Record<string, unknown>): Promise<Response> =>
    fetch(endpoint(options, 'chat_completions'), {
      method: 'POST',
      signal: options.signal,
      headers: authHeaders(options, true),
      body: JSON.stringify(body)
    })
  let response = await post(payload)
  if (!response.ok) {
    const body = await response.text()
    // A vendor may reject `reasoning_effort` (e.g. dl.new / DeepSeek with a
    // clamped level): retry once without it instead of failing the turn.
    if (
      typeof payload.reasoning_effort === 'string' &&
      payload.reasoning_effort &&
      isReasoningRejection({ status: response.status, message: body })
    ) {
      options.onNotice?.(`${options.modelId} rejected reasoning_effort (${payload.reasoning_effort}) — retried without it.`)
      const retryPayload = { ...payload }
      delete retryPayload.reasoning_effort
      response = await post(retryPayload)
      if (!response.ok) {
        throw responseError(
          await response.text(),
          response.status,
          response.statusText,
          retryAfterFromHeader(response.headers.get('retry-after'))
        )
      }
    } else {
      throw responseError(
        body,
        response.status,
        response.statusText,
        retryAfterFromHeader(response.headers.get('retry-after'))
      )
    }
  }
  if (!response.body) throw new Error('Provider returned an empty stream')

  let content = ''
  let reasoning = ''
  let finishReason = 'stop'
  let usage: TokenUsage | undefined
  const details: unknown[] = []
  const toolAcc = new Map<number, { id: string; name: string; arguments: string }>()

  for await (const data of sseBlocks(response.body)) {
    if (data === '[DONE]') break
    let chunk: any
    try {
      chunk = JSON.parse(data)
    } catch {
      continue
    }
    if (chunk.error) {
      throw new Error(chunk.error.message ?? 'Provider stream error')
    }
    if (chunk.usage) {
      usage = usageOf(chunk.usage)
      options.onUsage?.(usage)
    }
    const choice = chunk.choices?.[0]
    if (!choice) continue
    const delta = choice.delta ?? {}
    if (typeof delta.content === 'string' && delta.content) {
      content += delta.content
      options.onText?.(delta.content)
    }
    const reasoningDelta = delta.reasoning_content ?? delta.reasoning
    if (typeof reasoningDelta === 'string' && reasoningDelta) {
      reasoning += reasoningDelta
      options.onReasoning?.(reasoningDelta)
    }
    if (delta.reasoning_details !== undefined && delta.reasoning_details !== null) {
      if (Array.isArray(delta.reasoning_details)) details.push(...delta.reasoning_details)
      else details.push(delta.reasoning_details)
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const part of delta.tool_calls) {
        const index = typeof part.index === 'number' ? part.index : 0
        const current = toolAcc.get(index) ?? { id: '', name: '', arguments: '' }
        if (typeof part.id === 'string' && part.id) current.id = part.id
        if (typeof part.function?.name === 'string') current.name = part.function.name
        if (typeof part.function?.arguments === 'string') current.arguments += part.function.arguments
        toolAcc.set(index, current)
      }
    }
    if (choice.finish_reason) finishReason = choice.finish_reason
  }

  const toolCalls: ToolCall[] = [...toolAcc.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, value]) => value.name)
    .map(([index, value]) => ({
      id: value.id || `call_${index}_${Date.now()}`,
      name: value.name,
      arguments: value.arguments || '{}'
    }))

  return {
    content,
    reasoning,
    reasoningDetails: details.length ? details : undefined,
    toolCalls,
    finishReason,
    usage
  }
}

function responsesInput(messages: WireMessage[]): unknown[] {
  const items: unknown[] = []
  for (const message of messages) {
    if (message.role === 'tool') {
      items.push({
        type: 'function_call_output',
        call_id: message.tool_call_id,
        output: message.content ?? ''
      })
    } else if (message.role === 'assistant' && message.tool_calls?.length) {
      if (message.content) items.push({ role: 'assistant', content: message.content })
      for (const call of message.tool_calls) {
        items.push({
          type: 'function_call',
          call_id: call.id,
          name: call.function.name,
          arguments: call.function.arguments
        })
      }
    } else {
      items.push({ role: message.role, content: message.content ?? '' })
    }
  }
  return items
}

async function runResponses(options: TurnOptions): Promise<TurnResult> {
  const toolDefs = (options.tools as any[] | undefined)?.map((tool) => ({
    type: 'function',
    name: tool.function.name,
    description: tool.function.description,
    parameters: tool.function.parameters
  }))
  const payload: Record<string, unknown> = {
    model: options.modelId,
    input: responsesInput(options.messages),
    stream: true
  }
  if (toolDefs?.length) payload.tools = toolDefs
  const reasoningParams = buildReasoningParams(options.modelId, options.reasoningLevel, 'responses', {
    includeSummaries: options.includeSummaries ?? true
  })
  if (reasoningParams.reasoning) payload.reasoning = reasoningParams.reasoning
  if (reasoningParams.reasoning_effort) payload.reasoning_effort = reasoningParams.reasoning_effort
  const response = await fetch(endpoint(options, 'responses'), {
    method: 'POST',
    signal: options.signal,
    headers: authHeaders(options, true),
    body: JSON.stringify(payload)
  })
  if (!response.ok) {
    throw responseError(
      await response.text(),
      response.status,
      response.statusText,
      retryAfterFromHeader(response.headers.get('retry-after'))
    )
  }
  if (!response.body) throw new Error('Provider returned an empty stream')

  let content = ''
  let reasoning = ''
  let finishReason = 'stop'
  let usage: TokenUsage | undefined
  let reasoningDetails: unknown
  const toolCalls: ToolCall[] = []

  for await (const data of sseBlocks(response.body)) {
    if (data === '[DONE]') break
    let event: any
    try {
      event = JSON.parse(data)
    } catch {
      continue
    }
    switch (event.type) {
      case 'response.output_text.delta':
        if (typeof event.delta === 'string' && event.delta) {
          content += event.delta
          options.onText?.(event.delta)
        }
        break
      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_text.delta':
        if (typeof event.delta === 'string' && event.delta) {
          reasoning += event.delta
          options.onReasoning?.(event.delta)
        }
        break
      case 'response.output_item.done':
        if (event.item?.type === 'function_call') {
          toolCalls.push({
            id: event.item.call_id ?? event.item.id ?? `call_${toolCalls.length}`,
            name: event.item.name,
            arguments: event.item.arguments ?? '{}'
          })
        }
        break
      case 'response.reasoning_summary_part.done':
      case 'response.reasoning_summary_text.done':
      case 'response.reasoning_text.done':
        if (typeof event.text === 'string' && event.text) {
          // Providers may resend the full text at .done; avoid double counting.
        }
        break
      case 'response.completed':
        if (event.response?.usage) {
          usage = usageOf(event.response.usage)
          options.onUsage?.(usage)
        }
        if (event.response?.reasoning_details !== undefined) {
          reasoningDetails = event.response.reasoning_details
        }
        finishReason = event.response?.status === 'incomplete' ? 'incomplete' : 'stop'
        break
      case 'response.failed':
        throw new Error(event.response?.error?.message ?? 'Provider response failed')
      default:
        break
    }
  }

  return { content, reasoning, reasoningDetails, toolCalls, finishReason, usage }
}

export async function runOpenAiTurn(options: TurnOptions): Promise<TurnResult> {
  if (options.route === 'responses') return runResponses(options)
  return runChatCompletions(options)
}