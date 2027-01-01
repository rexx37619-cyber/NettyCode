import { describe, expect, it } from 'vitest'
import { isErrorOnlyTurn, toRequestMessages } from '../../src/shared/requestMessages'
import { chatRequestSchema } from '../../src/shared/schemas'
import type { ChatMessage } from '../../src/shared/types'

const NOW = '2026-12-31T10:00:00.000Z'
const CREDITS =
  "Your account doesn't have enough credits left for this request. Upgrade your plan at https://puter.com/#billing to continue."

function user(id: string, content: string): ChatMessage {
  return { id, role: 'user', content, createdAt: NOW }
}

function doneAssistant(id: string, content: string): ChatMessage {
  return { id, role: 'assistant', content, createdAt: NOW, elapsedMs: 1234, outcome: 'done' }
}

function failedCard(id: string): ChatMessage {
  return {
    id,
    role: 'assistant',
    content: '',
    createdAt: NOW,
    elapsedMs: 420,
    outcome: 'failed',
    error: {
      message: CREDITS,
      detail: `${CREDITS} [insufficient_funds] (puter · private/kimi-k3.2-flash) — check balance`,
      code: 'insufficient_funds',
      status: 402,
      providerId: 'puter',
      modelId: 'private/kimi-k3.2-flash',
      hint: 'The provider rejected the request for quota or billing reasons.',
      elapsedMs: 420
    }
  }
}

describe('toRequestMessages', () => {
  it('strips UI-only fields and passes the real chat:start Zod schema after a failed turn', () => {
    const history: ChatMessage[] = [
      user('u1', 'First question'),
      doneAssistant('a1', 'First answer'),
      failedCard('a2'),
      user('u2', 'Follow-up question')
    ]

    const cleaned = toRequestMessages(history)
    expect(cleaned).toHaveLength(3)
    expect(cleaned.map((message) => message.id)).toEqual(['u1', 'a1', 'u2'])
    for (const message of cleaned) {
      expect(message).not.toHaveProperty('elapsedMs')
      expect(message).not.toHaveProperty('outcome')
      expect(message).not.toHaveProperty('error')
      expect(message).not.toHaveProperty('turnStartedAt')
    }

    // The actual strict IPC schema must accept the sanitized history.
    const parsed = chatRequestSchema.parse({
      messages: cleaned,
      providerId: 'puter',
      modelId: 'private/kimi-k3.2-flash',
      mode: 'chat'
    })
    expect(parsed.messages).toHaveLength(3)
    expect(parsed.messages[2]).toMatchObject({ role: 'user', content: 'Follow-up question' })
  })

  it('still rejects malformed payloads that smuggle UI fields straight into chat:start', () => {
    // The schema stays strict for untrusted callers; only the renderer sanitizes.
    expect(() => chatRequestSchema.parse({ messages: [doneAssistant('a1', 'raw UI fields')] })).toThrow()
    expect(() => chatRequestSchema.parse({ messages: [failedCard('a1')] })).toThrow()
    const withError = { messages: [{ ...user('u1', 'hi'), error: { message: 'x' } }] }
    expect(() => chatRequestSchema.parse(withError)).toThrow()
  })

  it('drops error-card-only assistant turns anywhere in history, including several in a row', () => {
    const history: ChatMessage[] = [user('u1', 'A'), failedCard('a1'), user('u2', 'B'), failedCard('a2'), user('u3', 'C')]
    const cleaned = toRequestMessages(history)
    expect(cleaned.map((message) => message.id)).toEqual(['u1', 'u2', 'u3'])
    expect(cleaned.every((message) => message.role === 'user')).toBe(true)
    expect(() => chatRequestSchema.parse({ messages: cleaned })).not.toThrow()
  })

  it('keeps a failed turn that produced partial text, but strips its UI metadata', () => {
    const partial: ChatMessage = {
      id: 'a-partial',
      role: 'assistant',
      content: 'I started the change and then the request failed.',
      createdAt: NOW,
      elapsedMs: 900,
      outcome: 'failed',
      error: { message: 'socket hang up', code: 'network_error', elapsedMs: 900 }
    }
    const cleaned = toRequestMessages([user('u1', 'Do it'), partial])
    expect(cleaned).toHaveLength(2)
    expect(cleaned[1]).toEqual({
      id: 'a-partial',
      role: 'assistant',
      content: 'I started the change and then the request failed.',
      createdAt: NOW
    })
    expect(isErrorOnlyTurn(partial)).toBe(false)
    expect(() => chatRequestSchema.parse({ messages: cleaned })).not.toThrow()
  })

  it('preserves tool calls, reasoning details and turnId in schema-valid shape', () => {
    const assistant: ChatMessage = {
      id: 'a-tools',
      role: 'assistant',
      content: '',
      createdAt: NOW,
      turnId: 'turn-1',
      reasoning: 'thinking…',
      reasoningDetails: [{ type: 'summary', text: 'ok' }],
      elapsedMs: 3000,
      outcome: 'done',
      toolCalls: [
        {
          id: 'call-1',
          name: 'read_file',
          arguments: '{"path":"README.md"}',
          summary: 'Read README.md',
          status: 'done',
          result: '# Netty'
        }
      ]
    }
    const cleaned = toRequestMessages([user('u1', 'Read it'), assistant])
    expect(cleaned[1].turnId).toBe('turn-1')
    expect(cleaned[1].reasoning).toBe('thinking…')
    expect(cleaned[1].reasoningDetails).toEqual([{ type: 'summary', text: 'ok' }])
    expect(cleaned[1].toolCalls?.[0]).toEqual({
      id: 'call-1',
      name: 'read_file',
      arguments: '{"path":"README.md"}',
      summary: 'Read README.md',
      status: 'done',
      result: '# Netty'
    })
    expect(() => chatRequestSchema.parse({ messages: cleaned })).not.toThrow()
  })

  it('treats an empty failed turn with no error payload as an error-only turn', () => {
    const failedNoError: ChatMessage = {
      id: 'a-empty',
      role: 'assistant',
      content: '',
      createdAt: NOW,
      outcome: 'failed'
    }
    expect(isErrorOnlyTurn(failedNoError)).toBe(true)
    expect(toRequestMessages([user('u1', 'hi'), failedNoError]).map((message) => message.id)).toEqual(['u1'])
  })
})
