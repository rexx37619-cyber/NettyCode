import type { SessionRecord } from '@shared/types'

function fence(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length))
  const ticks = '`'.repeat(Math.max(3, longest + 1))
  return `${ticks}\n${text}\n${ticks}`
}

function usageLine(record: SessionRecord): string | null {
  const usage = record.totalUsage
  if (!usage) return null
  const parts = [`${usage.totalTokens.toLocaleString()} total`, `${usage.promptTokens.toLocaleString()} input`, `${usage.completionTokens.toLocaleString()} output`]
  if (usage.reasoningTokens) parts.push(`${usage.reasoningTokens.toLocaleString()} reasoning`)
  if (usage.cachedTokens) parts.push(`${usage.cachedTokens.toLocaleString()} cached`)
  return parts.join(' · ')
}

export function sessionToMarkdown(record: SessionRecord): string {
  const lines: string[] = []
  lines.push(`# ${record.title}`)
  lines.push('')
  lines.push(`- **Session ID:** \`${record.id}\``)
  lines.push(`- **Created:** ${record.createdAt}`)
  lines.push(`- **Updated:** ${record.updatedAt}`)
  if (record.modelId) lines.push(`- **Model:** \`${record.modelId}\``)
  if (record.reasoningLevel) lines.push(`- **Reasoning effort:** ${record.reasoningLevel}`)
  if (record.workspaceRoot) lines.push(`- **Workspace:** \`${record.workspaceRoot}\``)
  const usage = usageLine(record)
  if (usage) lines.push(`- **Usage:** ${usage}`)
  lines.push('')
  lines.push('---')
  lines.push('')

  for (const message of record.messages) {
    lines.push(`## ${message.role === 'user' ? 'User' : 'Netty'} · ${message.createdAt}`)
    lines.push('')
    if (message.reasoning) {
      lines.push('<details>')
      lines.push('<summary>Reasoning</summary>')
      lines.push('')
      lines.push(message.reasoning)
      lines.push('')
      lines.push('</details>')
      lines.push('')
    }
    if (message.toolCalls?.length) {
      for (const tool of message.toolCalls) {
        lines.push(`### Tool · \`${tool.name}\` — ${tool.summary ?? tool.status}`)
        lines.push('')
        lines.push(`- Status: ${tool.status}`)
        lines.push('')
        if (tool.arguments && tool.arguments !== '{}') {
          lines.push('Arguments:')
          lines.push(fence(tool.arguments))
          lines.push('')
        }
        if (tool.result) {
          lines.push('Result:')
          lines.push(fence(tool.result.slice(0, 20_000)))
          lines.push('')
        }
      }
    }
    if (message.content) {
      lines.push(message.content)
      lines.push('')
    }
  }
  return `${lines.join('\n').trimEnd()}\n`
}

export function sessionToJson(record: SessionRecord): string {
  return `${JSON.stringify(
    {
      format: 'netty-code-session',
      version: 1,
      exportedAt: new Date().toISOString(),
      session: record
    },
    null,
    2
  )}\n`
}

export function exportFilename(record: SessionRecord, format: 'md' | 'json'): string {
  const slug =
    record.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'session'
  const date = new Date().toISOString().slice(0, 10)
  return `netty-session-${slug}-${date}.${format}`
}