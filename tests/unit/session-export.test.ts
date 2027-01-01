import { describe, expect, it } from 'vitest'
import type { SessionRecord } from '@shared/types'
import { exportFilename, sessionToJson, sessionToMarkdown } from '../../src/main/sessions/export'

const record: SessionRecord = {
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Fix the login bug',
  createdAt: '2026-12-29T10:00:00.000Z',
  updatedAt: '2026-12-29T10:05:00.000Z',
  modelId: 'deepseek/deepseek-v4.1-flash-1214-free',
  reasoningLevel: 'high',
  workspaceRoot: 'C:/Projects/demo',
  totalUsage: {
    promptTokens: 120,
    completionTokens: 80,
    reasoningTokens: 40,
    cachedTokens: 10,
    totalTokens: 200
  },
  messages: [
    { id: 'm1', role: 'user', content: 'Fix the login bug', createdAt: '2026-12-29T10:00:01.000Z' },
    {
      id: 'm2',
      role: 'assistant',
      content: 'Done — the token check now compares expiry correctly.',
      reasoning: 'Look at the file first.',
      reasoningDetails: [{ type: 'reasoning.text', signature: 'sig-opaque', text: 'Look at the file first.' }],
      toolCalls: [
        {
          id: 'call_1',
          name: 'apply_diff',
          arguments: '{"path":"src/auth.ts"}',
          summary: 'Patch src/auth.ts',
          status: 'done',
          result: 'Applied 1 of 1 hunk(s) and wrote src/auth.ts'
        }
      ],
      createdAt: '2026-12-29T10:05:00.000Z'
    }
  ]
}

describe('session export', () => {
  it('renders a self-contained Markdown transcript', () => {
    const markdown = sessionToMarkdown(record)
    expect(markdown).toContain('# Fix the login bug')
    expect(markdown).toContain('`deepseek/deepseek-v4.1-flash-1214-free`')
    expect(markdown).toContain('**Reasoning effort:** high')
    expect(markdown).toContain('200 total · 120 input · 80 output · 40 reasoning · 10 cached')
    expect(markdown).toContain('## User · 2026-12-29T10:00:01.000Z')
    expect(markdown).toContain('## Netty · 2026-12-29T10:05:00.000Z')
    expect(markdown).toContain('<summary>Reasoning</summary>')
    expect(markdown).toContain('### Tool · `apply_diff` — Patch src/auth.ts')
    expect(markdown).toContain('Applied 1 of 1 hunk(s) and wrote src/auth.ts')
  })

  it('uses a fence longer than any backtick run inside tool output', () => {
    const tricky: SessionRecord = {
      ...record,
      messages: [
        {
          ...record.messages[1],
          toolCalls: [
            {
              id: 'call_2',
              name: 'run_shell_command',
              arguments: '{}',
              status: 'done',
              result: 'example:\n```\ninner fence\n```\nend'
            }
          ],
          content: ''
        }
      ]
    }
    const markdown = sessionToMarkdown(tricky)
    expect(markdown).toContain('````\nexample:')
    expect(markdown).toContain('```\nend\n````')
  })

  it('writes a versioned JSON envelope with the full transcript and no secrets', () => {
    const json = sessionToJson(record)
    const parsed = JSON.parse(json) as { format: string; version: number; session: SessionRecord }
    expect(parsed.format).toBe('netty-code-session')
    expect(parsed.version).toBe(1)
    expect(parsed.session.messages).toHaveLength(2)
    expect(parsed.session.messages[1].reasoningDetails).toEqual(record.messages[1].reasoningDetails)
    expect(json).not.toMatch(/apiKey|api_key|authToken|PUTER_AUTH_TOKEN/i)
  })

  it('builds a filesystem-safe default filename', () => {
    expect(exportFilename(record, 'md')).toMatch(/^netty-session-fix-the-login-bug-\d{4}-\d{2}-\d{2}\.md$/)
    expect(exportFilename({ ...record, title: '///' }, 'json')).toMatch(
      /^netty-session-session-\d{4}-\d{2}-\d{2}\.json$/
    )
  })
})