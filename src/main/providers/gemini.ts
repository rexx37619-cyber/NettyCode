import type { TokenUsage, ToolCall } from '@shared/types'
import { clampReasoningLevel, reasoningLevelsForModel } from '@shared/reasoning/policy'
import type { AdapterTurnOptions } from './adapterOptions'
import { readSseData } from './adapterOptions'
import { ProviderRequestError, retryAfterFromHeader } from './errors'
import type { TurnResult, WireMessage } from './openaiCompat'

function stripSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(stripSchema)
  if (!node || typeof node !== 'object') return node
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === 'additionalProperties' || key === '$schema' || key === 'default') continue
    out[key] = stripSchema(value)
  }
  return out
}

function toContents(messages: WireMessage[]): {
  system: string
  contents: { role: 'user' | 'model'; parts: Record<string, unknown>[] }[]
} {
  const systemParts: string[] = []
  const contents: { role: 'user' | 'model'; parts: Record<string, unknown>[] }[] = []
  const toolNames = new Map<string, string>()
  const push = (role: 'user' | 'model', parts: Record<string, unknown>[]): void => {
    if (parts.length === 0) return
    const last = contents[contents.length - 1]
    if (last && last.role === role) last.parts.push(...parts)
    else contents.push({ role, parts: [...parts] })
  }
  for (const message of messages) {
    if (message.role === 'system') {
      if (message.content) systemParts.push(message.content)
      continue
    }
    if (message.role === 'user') {
      push('user', [{ text: message.content ?? '' }])
      continue
    }
    if (message.role === 'assistant') {
      const parts: Record<string, unknown>[] = []
      if (message.content) parts.push({ text: message.content })
      for (const call of message.tool_calls ?? []) {
        toolNames.set(call.id, call.function.name)
        let args: unknown = {}
        try {
          args = JSON.parse(call.function.arguments || '{}')
        } catch {
          args = {}
        }
        parts.push({ functionCall: { name: call.function.name, args } })
      }
      push('model', parts)
      continue
    }
    if (message.role === 'tool') {
      const name = message.tool_call_id ? toolNames.get(message.tool_call_id) : undefined
      push('user', [
        {
          functionResponse: {
            ...(name ? { name } : {}),
            response: { result: message.content ?? '' }
          }
        }
      ])
    }
  }
  return { system: systemParts.join('\n\n'), contents }
}

function streamUrl(baseUrl: string, modelId: string): string {
  const base = baseUrl.replace(/\/+$/, '')
  const root = /\/v1beta$/.test(base) ? base : `${base}/v1beta`
  return `${root}/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`
}

function thinkingLevelFor(modelId: string, requested?: string): string {
  const clamped = clampReasoningLevel(modelId, requested)
  if (clamped === 'xhigh' || clamped === 'max') return 'high'
  if (clamped === 'minimal') return 'minimal'
  return clamped
}

/** Google Gemini (Generative Language API) streaming adapter with function calling + thought summaries. */
export async function runGeminiTurn(options: AdapterTurnOptions): Promise<TurnResult> {
  const converted = toContents(options.messages)
  const body: Record<string, unknown> = {
    contents: converted.contents,
    generationConfig: {}
  }
  if (converted.system) body.systemInstruction = { parts: [{ text: converted.system }] }
  if (options.tools?.length) {
    body.tools = [
      {
        functionDeclarations: (
          options.tools as { function: { name: string; description: string; parameters: unknown } }[]
        ).map((tool) => ({
          name: tool.function.name,
          description: tool.function.description,
          parameters: stripSchema(tool.function.parameters)
        }))
      }
    ]
  }
  const levels = reasoningLevelsForModel(options.modelId)
  if (levels.length > 0 && options.reasoningLevel) {
    ;(body.generationConfig as Record<string, unknown>).thinkingConfig = {
      includeThoughts: options.includeSummaries !== false,
      thinkingLevel: thinkingLevelFor(options.modelId, options.reasoningLevel)
    }
  }
  if (options.maxOutputTokens && options.maxOutputTokens > 0) {
    ;(body.generationConfig as Record<string, unknown>).maxOutputTokens = options.maxOutputTokens
  }

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
    'x-goog-api-key': options.apiKey,
    ...(options.headers ?? {})
  }

  const response = await fetch(streamUrl(options.baseUrl, options.modelId), {
    method: 'POST',
    signal: options.signal,
    headers,
    body: JSON.stringify(body)
  })
  if (!response.ok) {
    let message = response.statusText
    try {
      const text = await response.text()
      try {
        const parsed = JSON.parse(text) as { error?: { message?: string } }
        message = parsed.error?.message ?? text.slice(0, 400)
      } catch {
        message = text.slice(0, 400)
      }
    } catch {
      // keep statusText
    }
    throw new ProviderRequestError(`Gemini returned ${response.status}: ${message}`, {
      status: response.status,
      retryAfterMs: retryAfterFromHeader(response.headers.get('retry-after'))
    })
  }
  if (!response.body) throw new Error('Provider returned an empty stream')

  let content = ''
  let reasoning = ''
  let finishReason = 'stop'
  let usage: TokenUsage | undefined
  const toolCalls: ToolCall[] = []

  for await (const data of readSseData(response.body)) {
    if (data === '[DONE]') break
    let chunk: Record<string, any>
    try {
      chunk = JSON.parse(data)
    } catch {
      continue
    }
    if (chunk.error) {
      throw new ProviderRequestError(chunk.error.message ?? 'Gemini stream error', { status: chunk.error.code })
    }
    const candidate = chunk.candidates?.[0]
    if (candidate) {
      for (const part of candidate.content?.parts ?? []) {
        if (part.functionCall && typeof part.functionCall.name === 'string') {
          toolCalls.push({
            id: `call_${toolCalls.length}_${Date.now()}`,
            name: part.functionCall.name,
            arguments: JSON.stringify(part.functionCall.args ?? {})
          })
        } else if (typeof part.text === 'string' && part.text) {
          if (part.thought === true) {
            reasoning += part.text
            options.onReasoning?.(part.text)
          } else {
            content += part.text
            options.onText?.(part.text)
          }
        }
      }
      if (candidate.finishReason) {
        const reason = String(candidate.finishReason)
        finishReason =
          reason === 'MAX_TOKENS' ? 'length' : reason === 'STOP' ? 'stop' : reason.toLowerCase() === 'stop' ? 'stop' : reason.toLowerCase()
      }
    }
    if (chunk.usageMetadata) {
      const meta = chunk.usageMetadata
      usage = {
        promptTokens: meta.promptTokenCount ?? 0,
        completionTokens: meta.candidatesTokenCount ?? 0,
        reasoningTokens: meta.thoughtsTokenCount,
        ...(typeof meta.cachedContentTokenCount === 'number' ? { cachedTokens: meta.cachedContentTokenCount } : {}),
        totalTokens: meta.totalTokenCount ?? (meta.promptTokenCount ?? 0) + (meta.candidatesTokenCount ?? 0)
      }
      options.onUsage?.(usage)
    }
  }

  if (toolCalls.length) finishReason = 'tool_calls'
  return { content, reasoning, reasoningDetails: undefined, toolCalls, finishReason, usage }
}