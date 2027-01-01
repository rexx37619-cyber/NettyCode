import type { NativeConnectorId, PermissionMode } from '@shared/types'

/** Namespaced tool name for a built-in connector (e.g. mcp__roblox-studio__upload_image). */
export function builtInToolFullName(connector: NativeConnectorId, toolName: string): string {
  const clean = String(toolName ?? '')
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, '_')
    .slice(0, 120) || 'tool'
  return `mcp__${connector}__${clean}`
}

/** Lowercase key with every run of non-alphanumerics collapsed to one underscore. */
export function normalizeToolKey(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

/**
 * Permanent/destructive Roblox Studio actions that must always ask for approval.
 * Matches any separator style: mcp__roblox-studio__upload_image,
 * roblox-studio_upload_image, roblox_studio_upload_image, roblox-studio_open_cloud_invoke.
 */
export function isRobloxPermanentAction(nameOrFullName: string): boolean {
  const key = normalizeToolKey(nameOrFullName)
  if (!key) return false
  return /(^|_)upload_image($|_)/.test(key) || /(^|_)open_cloud_invoke($|_)/.test(key)
}

/**
 * Blender tools that execute arbitrary Python or modify the scene/file system.
 * Uses MCP annotations when present and falls back to a conservative name check.
 */
export function isBlenderCodeOrModifyTool(toolName: string, annotations?: Record<string, unknown> | null): boolean {
  if (annotations && typeof annotations === 'object') {
    if (annotations.readOnlyHint === true) return false
    if (annotations.destructiveHint === true) return true
  }
  const key = normalizeToolKey(toolName)
  if (/(^|_)(summary|summaries|docs|doc|screenshot|search_)/.test(key) || /(_summary|_summaries|_docs|_screenshot)$/.test(key)) {
    return false
  }
  return true
}

export interface McpApprovalContext {
  connectorId?: NativeConnectorId | null
  serverName?: string
  toolName: string
  fullName: string
  annotations?: Record<string, unknown> | null
}

export interface McpApprovalDecision {
  /** Permission mode the approval gate must use for this call. */
  effectiveMode: PermissionMode
  /** Permanent actions keep asking even in Bypass mode. */
  hardAsk: boolean
  /** Whether "Allow for session" may skip later prompts for this tool. */
  allowSession: boolean
}

/**
 * Enforce Native connector approval rules in the main process:
 * - Roblox Studio upload_image / open_cloud_invoke always ask (even Auto-Edit, Auto and Bypass)
 *   and can never be remembered with a session grant.
 * - Blender code/modify tools ask by default in Ask / Auto-Edit / Auto (session grant allowed).
 * - Every other MCP call keeps the existing behaviour (ask unless Bypass or a session grant).
 */
export function resolveMcpApproval(mode: PermissionMode, context: McpApprovalContext): McpApprovalDecision {
  const serverName = context.serverName ?? ''
  const isRoblox =
    context.connectorId === 'roblox-studio' ||
    /^mcp__roblox[-_]studio__/i.test(context.fullName) ||
    /roblox[\s_-]*studio/i.test(serverName)
  if (isRoblox && (isRobloxPermanentAction(context.toolName) || isRobloxPermanentAction(context.fullName))) {
    return { effectiveMode: 'ask', hardAsk: true, allowSession: false }
  }
  const isBlender =
    context.connectorId === 'blender' ||
    /^mcp__blender__/i.test(context.fullName) ||
    /^blender$/i.test(serverName.trim())
  if (isBlender && isBlenderCodeOrModifyTool(context.toolName, context.annotations)) {
    return {
      effectiveMode: mode === 'bypass' ? 'bypass' : 'ask',
      hardAsk: false,
      allowSession: true
    }
  }
  return { effectiveMode: mode, hardAsk: false, allowSession: true }
}

export const ROBLOX_STUDIO_GUIDANCE = `Roblox Studio MCP is connected. Follow these Roblox Studio operational rules:
- Inspect before editing: read the current Studio/Place state with the available tools; never guess what the MCP server can read or what exists in the place.
- Discover open Studios and select the target by Studio ID and Place ID. Pass studio_id on every Studio-specific tool call.
- Never call set_active_studio.
- Make the smallest coherent change and preserve Luau conventions and the existing script style.
- Verify every change by re-inspecting (read it back) and report only what you actually verified.
- Write Studio object paths as inline code, e.g. \`Workspace.Model.Part\`. Respect <Instance reference="path"> mentions as the exact object the user means.
- Upload actions (upload_image, open_cloud_invoke) are permanent on the game owner's account and always require Ask approval. Call them only when the user asked, and warn that Roblox moderation can still reject anything uploaded.
- Refuse extremist, hateful or sexual models, images, decals or flags.`

export const BLENDER_GUIDANCE = `Blender MCP is connected. Follow these Blender rules:
- Use Blender tools only when the user asks for 3D work (modeling, scenes, materials, rendering or Blender Python automation); keep ordinary coding chats on the workspace.
- If Blender is not open or the add-on bridge is unreachable, ask the user once to open Blender and enable the Blender MCP add-on, then stop retrying until they confirm.
- For Roblox exports: export GLB with embedded textures (or FBX only if GLB is not possible), keep every mesh under 20,000 triangles, write the file into the project's Models/ folder, and link it with a file:// URL so the user can inspect it before uploading. Never upload the file automatically.
- Blender tools can execute Python on this computer; explain what a script will change before calling execute_blender_code.
- Refuse extremist, hateful or sexual 3D models.`

/** Concise system-prompt guidance, injected only for connectors that are connected/active this turn. */
export function systemGuidanceForConnectors(active: { roblox: boolean; blender: boolean }): string[] {
  const blocks: string[] = []
  if (active.roblox) blocks.push(ROBLOX_STUDIO_GUIDANCE)
  if (active.blender) blocks.push(BLENDER_GUIDANCE)
  return blocks
}
