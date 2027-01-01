import type { TokenUsage } from '@shared/types'
import type { WireMessage } from './openaiCompat'

/** Shared options every protocol adapter accepts (OpenAI-compatible, Anthropic, Gemini, …). */
export interface AdapterTurnOptions {
  baseUrl: string
  apiKey: string
  modelId: string
  reasoningLevel?: string
  includeSummaries?: boolean
  maxOutputTokens?: number
  messages: WireMessage[]
  tools?: unknown[]
  headers?: Record<string, string>
  signal: AbortSignal
  onText?: (text: string) => void
  onReasoning?: (text: string) => void
  onUsage?: (usage: TokenUsage) => void
}

/** Split an SSE byte stream into `data:` payload strings (works for chat, messages and Gemini streams). */
export async function* readSseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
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