import type { TokenUsage, ToolCall } from '@shared/types'
import { buildReasoningParams, clampReasoningLevel } from '@shared/reasoning/policy'
import type { AdapterTurnOptions } from './adapterOptions'
import { readSseData } from './adapterOptions'
import { ProviderRequestError, retryAfterFromHeader } from './errors'
import type { TurnResult, WireMessage } from './openaiCompat'

interface AnthropicBlock {
  type?: string
  id?: string
  name?: string
  text: string
  thinking: string
  signature: string
  partialJson: string
}

function toAnthropicMessages(messages: WireMessage[]): {
  system: string
  messages: { role: 'user' | 'assistant'; content: unknown[] }[]
} {
  const systemParts: string[] = []
  const out: { role: 'user' | 'assistant'; content: unknown[] }[] = []
  const push = (role: 'user' | 'assistant', blocks: unknown[]): void => {
    if (blocks.length === 0) return
    const last = out[out.length - 1]
    if (last && last.role === role) last.content.push(...blocks)
    else out.push({ role, content: [...blocks] })
  }

  for (const message of messages) {
    if (message.role === 'system') {
      if (message.content) systemParts.push(message.content)
      continue
    }
    if (message.role === 'user') {
      push('user', [{ type: 'text', text: message.content ?? '' }])
      continue
    }
    if (message.role === 'assistant') {
      const blocks: unknown[] = []
      // Signed thinking blocks must be replayed verbatim ahead of the assistant content.
      if (message.reasoning_details !== undefined) {
        const list = Array.isArray(message.reasoning_details)
          ? message.reasoning_details
          : [message.reasoning_details]
        for (const raw of list as Record<string, unknown>[]) {
          if (raw && raw.type === 'thinking' && typeof raw.signature === 'string') {
            blocks.push({ type: 'thinking', thinking: String(raw.thinking ?? ''), signature: raw.signature })
          } else if (raw && raw.type === 'redacted_thinking' && typeof raw.data === 'string') {
            blocks.push({ type: 'redacted_thinking', data: raw.data })
          }
        }
      }
      if (message.content) blocks.push({ type: 'text', text: message.content })
      for (const call of message.tool_calls ?? []) {
        let input: unknown = {}
        try {
          input = JSON.parse(call.function.arguments || '{}')
        } catch {
          input = {}
        }
        blocks.push({ type: 'tool_use', id: call.id, name: call.function.name, input })
      }
      push('assistant', blocks)
      continue
    }
    if (message.role === 'tool') {
      push('user', [
        { type: 'tool_result', tool_use_id: message.tool_call_id, content: message.content ?? '' }
      ])
    }
  }
  return { system: systemParts.join('\n\n'), messages: out }
}

function mapStopReason(reason: string | undefined): string {
  switch (reason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop'
    case 'tool_use':
      return 'tool_calls'
    case 'max_tokens':
      return 'length'
    case 'refusal':
      return 'content_filter'
    case 'pause_turn':
      return 'pause_turn'
    default:
      return reason ?? 'stop'
  }
}

function errorMessage(body: string, status: number, statusText: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string }; message?: string }
    if (parsed.error?.message) return parsed.error.message
    if (parsed.message) return parsed.message
  } catch {
    // raw body
  }
  return body.slice(0, 400) || statusText
}

/** Anthropic Messages API adapter (streaming, tool use, adaptive thinking + signed reasoning replay). */
export async function runAnthropicTurn(options: AdapterTurnOptions): Promise<TurnResult> {
  const baseMessages = toAnthropicMessages(options.messages)
  const body: Record<string, unknown> = {
    model: options.modelId,
    max_tokens: options.maxOutputTokens && options.maxOutputTokens > 0 ? options.maxOutputTokens : 8192,
    stream: true,
    messages: baseMessages.messages
  }
  if (baseMessages.system) body.system = baseMessages.system
  if (options.tools?.length) {
    body.tools = (options.tools as { function: { name: string; description: string; parameters: unknown } }[]).map(
      (tool) => ({
        name: tool.function.name,
        description: tool.function.description,
        input_schema: tool.function.parameters
      })
    )
  }
  const policy = buildReasoningParams(options.modelId, options.reasoningLevel, 'puter_ai', {
    includeSummaries: options.includeSummaries ?? true
  })
  const effort = policy.reasoning?.effort ?? policy.reasoning_effort ?? clampReasoningLevel(options.modelId, options.reasoningLevel)
  body.thinking = policy.thinking ?? {
    type: 'adaptive',
    ...(options.includeSummaries === false ? {} : { display: 'summarized' })
  }
  body.output_config = { effort }

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    'x-api-key': options.apiKey,
    'anthropic-version': '2023-06-01',
    'x-title': 'Netty Code',
    ...(options.headers ?? {})
  }

  const response = await fetch(`${options.baseUrl.replace(/\/+$/, '')}/messages`, {
    method: 'POST',
    signal: options.signal,
    headers,
    body: JSON.stringify(body)
  })
  if (!response.ok) {
    throw new ProviderRequestError(
      `Anthropic returned ${response.status}: ${errorMessage(await response.text(), response.status, response.statusText)}`,
      {
        status: response.status,
        retryAfterMs: retryAfterFromHeader(response.headers.get('retry-after'))
      }
    )
  }
  if (!response.body) throw new Error('Provider returned an empty stream')

  const blocks = new Map<number, AnthropicBlock>()
  const details: unknown[] = []
  const toolCalls: ToolCall[] = []
  let content = ''
  let reasoning = ''
  let finishReason = 'stop'
  let inputTokens = 0
  let cacheReadTokens: number | undefined
  let usage: TokenUsage | undefined

  for await (const data of readSseData(response.body)) {
    if (data === '[DONE]') break
    let event: Record<string, any>
    try {
      event = JSON.parse(data)
    } catch {
      continue
    }
    switch (event.type) {
      case 'message_start':
        inputTokens = event.message?.usage?.input_tokens ?? inputTokens
        if (typeof event.message?.usage?.cache_read_input_tokens === 'number') {
          cacheReadTokens = event.message.usage.cache_read_input_tokens
        }
        break
      case 'content_block_start': {
        const block = event.content_block ?? {}
        blocks.set(event.index, {
          type: block.type,
          id: block.id,
          name: block.name,
          text: '',
          thinking: '',
          signature: '',
          partialJson: ''
        })
        break
      }
      case 'content_block_delta': {
        const block = blocks.get(event.index)
        if (!block) break
        const delta = event.delta ?? {}
        if (delta.type === 'text_delta' && typeof delta.text === 'string') {
          block.text += delta.text
          content += delta.text
          options.onText?.(delta.text)
        } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
          block.thinking += delta.thinking
          reasoning += delta.thinking
          if (delta.thinking) options.onReasoning?.(delta.thinking)
        } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
          block.signature += delta.signature
        } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
          block.partialJson += delta.partial_json
        }
        break
      }
      case 'content_block_stop': {
        const block = blocks.get(event.index)
        if (!block) break
        if (block.type === 'thinking' && block.signature) {
          details.push({ type: 'thinking', thinking: block.thinking, signature: block.signature })
        } else if (block.type === 'tool_use' && block.name) {
          toolCalls.push({
            id: block.id || `call_${event.index}_${Date.now()}`,
            name: block.name,
            arguments: block.partialJson || '{}'
          })
        }
        blocks.delete(event.index)
        break
      }
      case 'message_delta': {
        if (event.delta?.stop_reason) finishReason = mapStopReason(event.delta.stop_reason)
        if (typeof event.usage?.output_tokens === 'number') {
          const output = event.usage.output_tokens
          usage = {
            promptTokens: inputTokens,
            completionTokens: output,
            ...(cacheReadTokens !== undefined ? { cachedTokens: cacheReadTokens } : {}),
            totalTokens: inputTokens + output
          }
          options.onUsage?.(usage)
        }
        break
      }
      case 'error':
        throw new ProviderRequestError(event.error?.message ?? 'Anthropic stream error', {
          status: event.error?.type === 'overloaded_error' ? 529 : 500,
          retryable: event.error?.type === 'overloaded_error' || event.error?.type === 'rate_limit_error'
        })
      default:
        break
    }
  }

  return {
    content,
    reasoning,
    reasoningDetails: details.length ? details : undefined,
    toolCalls,
    finishReason,
    usage
  }
}