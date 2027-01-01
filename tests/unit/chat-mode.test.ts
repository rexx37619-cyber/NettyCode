import { describe, expect, it } from 'vitest'
import {
  CHAT_SYSTEM_PROMPT,
  AGENT_SYSTEM_PROMPT,
  READ_ONLY_TOOL_NAMES,
  isToolAllowedInMode,
  normalizeChatMode,
  systemPromptForMode
} from '../../src/main/agent/chatMode'
import { chatRequestSchema, sessionSaveSchema } from '../../src/shared/schemas'

describe('Chat / Agent conversation mode (main-process enforcement)', () => {
  it('defaults to Agent when a workspace is attached and Chat otherwise', () => {
    expect(normalizeChatMode(undefined, true)).toBe('agent')
    expect(normalizeChatMode(undefined, false)).toBe('chat')
    expect(normalizeChatMode('chat', true)).toBe('chat')
    expect(normalizeChatMode('agent', false)).toBe('agent')
    expect(normalizeChatMode('bogus', true)).toBe('agent')
  })

  it('Chat mode only allows read-only workspace tools; Agent mode allows everything', () => {
    for (const name of READ_ONLY_TOOL_NAMES) expect(isToolAllowedInMode('chat', name)).toBe(true)
    for (const name of ['write_file', 'apply_diff', 'edit_file', 'run_shell_command', 'spawn_subagent', 'mcp__server__tool']) {
      expect(isToolAllowedInMode('chat', name), name).toBe(false)
      expect(isToolAllowedInMode('agent', name), name).toBe(true)
    }
  })

  it('uses a distinct conversational system prompt in Chat mode', () => {
    expect(systemPromptForMode('chat')).toBe(CHAT_SYSTEM_PROMPT)
    expect(systemPromptForMode('agent')).toBe(AGENT_SYSTEM_PROMPT)
    expect(CHAT_SYSTEM_PROMPT).toContain('Chat mode')
    expect(CHAT_SYSTEM_PROMPT).toContain('disabled')
    expect(AGENT_SYSTEM_PROMPT).toContain('run_shell_command')
    expect(CHAT_SYSTEM_PROMPT).not.toBe(AGENT_SYSTEM_PROMPT)
  })

  it('validates mode on chat requests and saved sessions (schema)', () => {
    const base = { messages: [{ id: 'm1', role: 'user' as const, content: 'hi', createdAt: new Date().toISOString() }] }
    expect(chatRequestSchema.parse({ ...base, mode: 'chat' }).mode).toBe('chat')
    expect(chatRequestSchema.parse({ ...base, mode: 'agent' }).mode).toBe('agent')
    expect(chatRequestSchema.parse(base).mode).toBeUndefined()
    expect(chatRequestSchema.safeParse({ ...base, mode: 'root' }).success).toBe(false)

    const sessionId = '11111111-1111-4111-8111-111111111111'
    expect(sessionSaveSchema.parse({ id: sessionId, messages: [], mode: 'agent' }).mode).toBe('agent')
    expect(sessionSaveSchema.safeParse({ id: sessionId, messages: [], mode: 'yolo' }).success).toBe(false)
  })
})
