import { z } from 'zod'
import type { ChatMode, ToolCall, ToolCatalogItem, ToolImage } from '@shared/types'
import { artifactTools } from './artifactTools'
import { dataTools } from './dataTools'
import { fsTools } from './fsTools'
import { gitTools } from './gitTools'
import { metaTools } from './metaTools'
import { qualityTools } from './qualityTools'
import { searchTools } from './searchTools'
import { shellTools } from './shellTools'
import { sqliteTools } from './sqliteTools'
import { webTools } from './webTools'
import { defineTool, type ToolContext, type ToolDefinition, type ToolResult } from './types'
import { hunksFor, ok } from './shared'

export interface ToolOutcome {
  content: string
  summary: string
  status: 'done' | 'denied' | 'error'
  images?: ToolImage[]
}

function termList(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[\s,;/]+/)
    .map((term) => term.trim())
    .filter(Boolean)
}

function scoreTool(def: ToolDefinition, terms: string[]): number {
  if (terms.length === 0) return 1
  const haystack = `${def.id} ${def.name} ${def.category} ${def.description}`.toLowerCase()
  const idText = `${def.id} ${def.name}`.toLowerCase()
  let score = 0
  for (const term of terms) {
    if (idText.includes(term)) score += 4
    else if (haystack.includes(term)) score += 2
    else return -1
  }
  return score
}

function searchBuiltinTools(query: string, category?: string): ToolDefinition[] {
  const terms = termList(query)
  const categoryFilter = category?.trim().toLowerCase()
  return ALL_TOOLS.filter((def) => {
    if (categoryFilter && def.category.toLowerCase() !== categoryFilter) return false
    return scoreTool(def, terms) > 0
  })
    .map((def) => ({ def, score: scoreTool(def, terms) + (def.core ? 0.1 : 0) }))
    .sort((a, b) => b.score - a.score || a.def.id.localeCompare(b.def.id))
    .map((entry) => entry.def)
}

/** Per-conversation set of on-demand tools activated by tool_search / tool_enable. */
const sessionToolSets = new Map<string, Set<string>>()

export function sessionToolsFor(sessionKey: string): Set<string> {
  let set = sessionToolSets.get(sessionKey)
  if (!set) {
    if (sessionToolSets.size >= 200) {
      const oldest = sessionToolSets.keys().next().value
      if (oldest !== undefined) sessionToolSets.delete(oldest)
    }
    set = new Set<string>()
    sessionToolSets.set(sessionKey, set)
  }
  return set
}

export function clearSessionTools(sessionKey: string): void {
  sessionToolSets.delete(sessionKey)
}

const toolSearchTool = defineTool(
  z.object({ query: z.string().min(1).max(200), category: z.string().max(60).optional() }),
  {
    id: 'tool_search',
    name: 'tool_search',
    category: 'Session, Memory, Tasks & Meta',
    permission: 'meta',
    core: true,
    description:
      'Search the on-demand tool catalog (75+ built-in tools plus connected MCP tools) by capability or category. Matching tools are activated for this session and become callable on your next step.',
    handler: async (args, ctx): Promise<ToolResult> => {
      const query = args.query.trim()
      const terms = termList(query)
      const builtin = searchBuiltinTools(query, args.category).filter((def) => !ctx.disabledTools?.has(def.id))
      const mcpMatches = (ctx.mcpCatalog ?? [])
        .filter((entry) => !ctx.disabledTools?.has(entry.name))
        .filter((entry) => terms.length === 0 || terms.every((term) => `${entry.name} ${entry.server} ${entry.description}`.toLowerCase().includes(term)))
        .slice(0, 6)
      const pickedBuiltin = builtin.slice(0, 8)
      const picked = [...pickedBuiltin.map((def) => def.id), ...mcpMatches.map((entry) => entry.name)]
      for (const id of picked) ctx.enabledTools.add(id)
      const lines = [
        ...pickedBuiltin.map((def) => `- ${def.id} [${def.category} · ${def.permission} · ${def.core ? 'core' : 'on-demand'}]: ${def.description}`),
        ...mcpMatches.map((entry) => `- ${entry.name} [MCP · ${entry.server} · on-demand]: ${entry.description}`)
      ]
      if (lines.length === 0) {
        return ok(
          `No tools matched “${query}”`,
          `No tools matched "${query}"${args.category ? ` in category "${args.category}"` : ''}. Try broader words like "git", "sqlite", "csv", "web", "test" or a category name.`,
          { activated: [] }
        )
      }
      const content = `${lines.join('\n')}\n\nActivated for this session: ${picked.join(', ')}. Call the tool you need directly on your next step.`
      return ok(`tool_search “${query}” → ${picked.length} tool(s)`, content, { activated: picked })
    }
  }
)

const toolEnableTool = defineTool(z.object({ ids: z.array(z.string().min(1).max(120)).min(1).max(20) }), {
  id: 'tool_enable',
  name: 'tool_enable',
  category: 'Session, Memory, Tasks & Meta',
  permission: 'meta',
  description: 'Explicitly activate on-demand built-in or MCP tools for this session by id (e.g. ["git_status", "csv_to_json"]). Returns which ids were activated.',
  handler: async (args, ctx): Promise<ToolResult> => {
    const knownBuiltin = new Map(ALL_TOOLS.map((def) => [def.id, def]))
    const mcpNames = new Set((ctx.mcpCatalog ?? []).map((entry) => entry.name))
    const activated: string[] = []
    const skipped: string[] = []
    for (const raw of args.ids) {
      const id = raw.trim()
      if (!id) continue
      if (ctx.disabledTools?.has(id)) {
        skipped.push(`${id} (disabled in Settings → Tools)`)
        continue
      }
      if (knownBuiltin.has(id) || mcpNames.has(id)) {
        ctx.enabledTools.add(id)
        activated.push(id)
      } else {
        skipped.push(`${id} (unknown)`)
      }
    }
    const content = [
      activated.length ? `Activated for this session: ${activated.join(', ')}.` : 'No tools were activated.',
      skipped.length ? `Skipped: ${skipped.join(', ')}.` : ''
    ]
      .filter(Boolean)
      .join('\n')
    return ok(`tool_enable → ${activated.length} activated`, content, { activated, skipped })
  }
})

/** All built-in tools in the uniform registry (76 enumerated tools + the tool_enable helper). */
export const ALL_TOOLS: ToolDefinition[] = [
  ...fsTools,
  ...searchTools,
  ...webTools,
  ...gitTools,
  ...shellTools,
  ...qualityTools,
  ...dataTools,
  ...sqliteTools,
  ...metaTools,
  toolSearchTool,
  toolEnableTool,
  ...artifactTools
]

const byId = new Map<string, ToolDefinition>(ALL_TOOLS.map((def) => [def.id, def]))

export function getToolDefinition(id: string): ToolDefinition | undefined {
  return byId.get(id)
}

export function coreToolIds(): string[] {
  return ALL_TOOLS.filter((def) => def.core).map((def) => def.id)
}

export function listToolCatalog(): ToolCatalogItem[] {
  return ALL_TOOLS.map((def) => ({
    id: def.id,
    name: def.name,
    category: def.category,
    description: def.description,
    permission: def.permission,
    core: Boolean(def.core)
  }))
}

/** Chat mode only ever allows read-permission tools; Agent mode allows everything not disabled. */
export function toolAllowedInMode(mode: ChatMode, toolId: string): boolean {
  if (mode === 'agent') return true
  if (toolId.startsWith('mcp__')) return false
  const def = byId.get(toolId)
  return Boolean(def && def.permission === 'read')
}

export interface ToolsForTurnOptions {
  chatMode: ChatMode
  enabledTools: Set<string>
  disabledTools?: Set<string>
}

/** Tools advertised to the model: the 12 core tools plus any on-demand tools activated this session. */
export function toolsForTurn(options: ToolsForTurnOptions): ToolDefinition[] {
  const disabled = options.disabledTools ?? new Set<string>()
  return ALL_TOOLS.filter((def) => {
    if (disabled.has(def.id)) return false
    if (!toolAllowedInMode(options.chatMode, def.id)) return false
    return Boolean(def.core) || options.enabledTools.has(def.id)
  })
}

function jsonSchemaFor(def: ToolDefinition): Record<string, unknown> {
  try {
    const schema = z.toJSONSchema(def.parameters as z.ZodType) as Record<string, unknown>
    delete schema.$schema
    if (typeof schema.type !== 'string') schema.type = 'object'
    return schema
  } catch {
    return { type: 'object', properties: {} }
  }
}

export interface ProviderToolDefinition {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export function toProviderTools(defs: ToolDefinition[]): ProviderToolDefinition[] {
  return defs.map((def) => ({
    type: 'function',
    function: { name: def.name, description: def.description, parameters: jsonSchemaFor(def) }
  }))
}

function renderResult(result: ToolResult): string {
  if (result.content !== undefined) return result.content
  if (result.ok) return result.data !== undefined ? `${result.summary}\n${JSON.stringify(result.data, null, 2)}` : result.summary
  return `Error (${result.error?.code ?? 'error'}): ${result.error?.message ?? result.summary}${result.error?.hint ? `\nHint: ${result.error.hint}` : ''}`
}

/** Validate arguments with the tool's zod schema, run the handler and convert the uniform result to a loop outcome. */
export async function executeRegisteredTool(ctx: ToolContext, call: ToolCall): Promise<ToolOutcome> {
  const def = byId.get(call.name)
  if (!def) return { content: `Unknown tool: ${call.name}`, summary: call.name, status: 'error' }
  if (ctx.disabledTools?.has(def.id)) {
    return {
      content: `Error (disabled): Tool "${def.id}" is switched off in Settings → Tools. Enable it there or choose another tool.`,
      summary: `${def.name} (disabled)`,
      status: 'denied'
    }
  }
  let raw: unknown
  try {
    raw = JSON.parse(call.arguments || '{}')
  } catch {
    return { content: `Error (bad_arguments): ${call.name} received malformed JSON arguments.`, summary: `${def.name} (bad JSON)`, status: 'error' }
  }
  const parsed = def.parameters.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return {
      content: `Error (invalid_arguments): Invalid arguments for ${call.name}: ${issue?.path.join('.') || '(root)'} ${issue?.message ?? 'invalid'}`,
      summary: `${def.name} (invalid args)`,
      status: 'error'
    }
  }
  ctx.currentCallId = call.id
  try {
    const result = await def.handler(parsed.data, ctx)
    const status = result.status ?? (result.ok ? 'done' : 'error')
    return { content: renderResult(result), summary: result.summary || def.name, status }
  } catch (error) {
    if (ctx.signal.aborted) return { content: 'The action was aborted.', summary: `${def.name} aborted`, status: 'error' }
    return { content: `Error (${def.id}): ${error instanceof Error ? error.message : String(error)}`, summary: `${def.name} failed`, status: 'error' }
  } finally {
    ctx.currentCallId = undefined
  }
}

/** Human-friendly summary for the live tool card (delegates to known argument names generically). */
export function summarizeCall(call: ToolCall): string {
  try {
    const args = JSON.parse(call.arguments || '{}') as Record<string, unknown>
    const name = call.name
    switch (name) {
      case 'read_file':
      case 'read_file_range':
      case 'write_file':
      case 'edit_file':
      case 'multi_edit_file':
      case 'append_file':
      case 'delete_file':
      case 'file_stat':
        return `${name.replace(/_/g, ' ')} ${String(args.path ?? '')}`.trim()
      case 'apply_diff':
        return `Patch ${String(args.path ?? '')}`
      case 'list_dir':
        return `List ${String(args.path ?? '.')}`
      case 'glob_search':
        return `Glob ${String(args.pattern ?? '')}`
      case 'grep_search':
      case 'grep_count':
        return `Grep “${String(args.query ?? '')}”`
      case 'run_shell_command':
      case 'run_background_process':
        return `$ ${String(args.command ?? '').slice(0, 100)}`
      case 'web_fetch':
      case 'web_fetch_json':
      case 'http_head':
      case 'extract_links':
        return `${name.replace(/_/g, ' ')} ${String(args.url ?? '').slice(0, 80)}`
      case 'web_search':
        return `Search “${String(args.query ?? '').slice(0, 80)}”`
      case 'git_diff':
      case 'git_show_commit':
      case 'git_blame':
      case 'git_log':
        return `git ${name.replace(/^git_/, '')} ${String(args.path ?? args.commit ?? '').slice(0, 50)}`.trim()
      case 'skill_invoke':
        return `Skill ${String(args.name ?? '')}`
      case 'tool_search':
        return `Find tools: ${String(args.query ?? '').slice(0, 60)}`
      case 'spawn_subagent':
        return `Subagent${args.role ? ` (${String(args.role).slice(0, 24)})` : ''}: ${String(args.task ?? '').slice(0, 70)}`
      case 'create_artifact':
        return `Artifact ${String(args.kind ?? '')}: ${String(args.title ?? '').slice(0, 60)}`
      default: {
        const firstValue = Object.values(args)[0]
        const preview = typeof firstValue === 'string' ? firstValue.slice(0, 60) : ''
        return `${name.replace(/_/g, ' ')}${preview ? `: ${preview}` : ''}`
      }
    }
  } catch {
    return call.name
  }
}

/** Escape hatch for tests: unified diff text between two strings. */
export function patchFor(relPath: string, original: string, proposed: string): string {
  const { hunksToPatch } = require('@shared/diff') as typeof import('@shared/diff')
  return hunksToPatch(relPath, hunksFor(relPath, original, proposed))
}

export async function workspaceFilesFor(root: string): Promise<string[]> {
  const { listWorkspaceFiles } = await import('../workspace/tree')
  return listWorkspaceFiles(root)
}

export { ALL_TOOLS as TOOL_REGISTRY }
