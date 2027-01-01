import type { z } from 'zod'
import type { AppEvent, PermissionMode } from '@shared/types'

export type ToolPermission = 'read' | 'write' | 'exec' | 'network' | 'meta'

export type ToolCategory =
  | 'Filesystem & Editing'
  | 'Directories & Search'
  | 'Web & Network'
  | 'Git & Version Control'
  | 'Shell, Process & Environment'
  | 'Code Quality, Build & Test'
  | 'Data & Structured Formats'
  | 'SQLite & Local Knowledge'
  | 'Session, Memory, Tasks & Meta'
  | 'Artifacts & Subagents'

export interface ArtifactRef {
  id: string
  title: string
  kind: string
  path: string
}

export interface ToolError {
  code: string
  message: string
  hint?: string
}

export interface ToolResult {
  ok: boolean
  summary: string
  /** Provider-facing text. When omitted, the registry renders it from summary/data/error. */
  content?: string
  data?: unknown
  diff?: string
  artifacts?: ArtifactRef[]
  untrusted?: boolean
  /** Explicit status override (e.g. 'denied' when an approval was rejected). */
  status?: 'done' | 'denied' | 'error'
  error?: ToolError
}

export interface McpCatalogEntry {
  name: string
  server: string
  description: string
}

export interface ToolContext {
  streamId: string
  /** Conversation-scoped key (first user message id) for session tool activation and todos. */
  sessionKey: string
  root: string | null
  signal: AbortSignal
  emit: (event: AppEvent) => void
  permissionMode: PermissionMode
  /** Tool ids activated on demand for this session (mutated by tool_search / tool_enable). */
  enabledTools: Set<string>
  /** Tool ids switched off in Settings → Tools (never advertised or executed). */
  disabledTools?: Set<string>
  /** MCP tools discovered for this turn (name = mcp__<server>__<tool>). */
  mcpCatalog?: McpCatalogEntry[]
  /** Skill names switched off in Settings → Skills. */
  disabledSkills?: Set<string>
  /** Set by the registry before each handler call so approvals carry the real tool call id. */
  currentCallId?: string
  runSubagent?: (task: string, role?: string) => Promise<string>
  /** Snapshot a file's prior state before the first mutation in this turn. */
  recordCheckpoint?: (relPath: string, existed: boolean, before: string | null) => Promise<void>
}

export interface ToolDefinition {
  id: string
  name: string
  category: ToolCategory
  description: string
  parameters: z.ZodType
  permission: ToolPermission
  core?: boolean
  handler: (args: any, ctx: ToolContext) => Promise<ToolResult>
}

type HandlerFor<S extends z.ZodType> = (args: z.infer<S>, ctx: ToolContext) => Promise<ToolResult>

/** Typed helper so every tool keeps its zod-inferred argument shape inside the uniform ToolDefinition. */
export function defineTool<S extends z.ZodType>(
  parameters: S,
  def: Omit<ToolDefinition, 'parameters' | 'handler'> & { handler: HandlerFor<S> }
): ToolDefinition {
  return { ...def, parameters, handler: def.handler as ToolDefinition['handler'] }
}
