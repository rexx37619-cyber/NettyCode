import type { ChatMessage, ToolCallRecord } from './types'

/**
 * Clean IPC/LLM view of a chat message. This is exactly the shape accepted by
 * `chatMessageSchema` (strict) in `schemas.ts`: UI-only metadata such as
 * `elapsedMs`, `outcome`, `error` and `turnStartedAt` is dropped here so the
 * `chat:start` handler never rejects valid history and provider adapters never
 * see presentation fields.
 */
export interface RequestToolCall {
  id: string
  name: string
  arguments: string
  summary?: string
  status: ToolCallRecord['status']
  result?: string
  images?: { mimeType: string; data: string }[]
}

export interface RequestMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  reasoning?: string
  reasoningDetails?: unknown
  turnId?: string
  toolCalls?: RequestToolCall[]
  createdAt: string
}

/**
 * True for an assistant turn that exists only to carry the inline error card:
 * it failed and produced no text, reasoning or tool calls, so replaying it to a
 * provider would only poison the context.
 */
export function isErrorOnlyTurn(message: ChatMessage): boolean {
  if (message.role !== 'assistant') return false
  if (!message.error && message.outcome !== 'failed') return false
  const hasText = Boolean(message.content && message.content.trim())
  const hasTools = Boolean(message.toolCalls && message.toolCalls.length)
  const hasReasoning = Boolean(message.reasoning && message.reasoning.trim())
  return !hasText && !hasTools && !hasReasoning
}

function cleanToolCall(tool: ToolCallRecord): RequestToolCall {
  const call: RequestToolCall = {
    id: tool.id,
    name: tool.name,
    arguments: tool.arguments ?? '',
    status: tool.status
  }
  if (tool.summary !== undefined) call.summary = tool.summary
  if (tool.result !== undefined) call.result = tool.result
  if (tool.images?.length) {
    call.images = tool.images.slice(0, 8).map((image) => ({ mimeType: image.mimeType, data: image.data }))
  }
  return call
}

/**
 * Serialize thread history into the precise payload `chat:start` expects.
 * - strips `elapsedMs`, `outcome`, `error`, `turnStartedAt` and any other UI-only field
 * - drops empty failed assistant turns (error-card-only turns)
 * - keeps `reasoningDetails` verbatim and tool calls in their schema shape
 */
export function toRequestMessages(messages: readonly ChatMessage[]): RequestMessage[] {
  const out: RequestMessage[] = []
  for (const message of messages) {
    if (isErrorOnlyTurn(message)) continue
    const toolCalls = message.toolCalls?.length ? message.toolCalls.map(cleanToolCall) : undefined
    const content = typeof message.content === 'string' ? message.content : ''
    // Never emit an assistant turn that is completely empty after stripping UI fields.
    if (
      message.role === 'assistant' &&
      !content &&
      !toolCalls?.length &&
      !message.reasoning &&
      message.reasoningDetails === undefined
    ) {
      continue
    }

    const clean: RequestMessage = {
      id: message.id,
      role: message.role,
      content,
      createdAt: message.createdAt
    }
    if (message.reasoning !== undefined) clean.reasoning = message.reasoning
    if (message.reasoningDetails !== undefined) clean.reasoningDetails = message.reasoningDetails
    if (message.turnId !== undefined) clean.turnId = message.turnId
    if (toolCalls?.length) clean.toolCalls = toolCalls
    out.push(clean)
  }
  return out
}
