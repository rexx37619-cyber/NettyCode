import { randomUUID } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import type { AppEvent, ChatMode, ChatRequest, McpServerConfig, Settings, ToolCall, ToolCallRecord } from '@shared/types'
import { asProviderError, formatProviderError } from '@shared/errors'
import { mergeReasoningDetails } from '@shared/reasoning/policy'
import { buildSystemBlocks, sortToolDefinitions, type SystemBlockInputs } from './promptCache'
import type { WireMessage } from '../providers/openaiCompat'
import type { TurnResult } from '../providers/openaiCompat'
import { isRetryableProviderError } from '../providers/errors'
import { decideFailover } from '../providers/fallback'
import { resolveTargets, runProviderTurn, type ResolvedTarget } from '../providers/router'
import { callMcpTool, listMcpTools, mcpServerSlug } from '../mcp'
import { coerceNativeConnectors } from '../connectors/config'
import { buildNativeAgentTools, type NativeAgentToolEntry } from '../connectors/agentTools'
import { resolveMcpApproval, systemGuidanceForConnectors } from '../connectors/policy'
import { discoverNativeConnectors, type NativeDiscoveryResult } from '../connectors/runtime'
import { canonicalRoot } from '../security/pathGuard'
import { effectivePermissionMode, isRestricted } from '../security/restricted'
import { resolvePins } from '../workspace/pins'
import { checkpointStore } from '../runtimeStores'
import { addSessionGrant, denyAllForStream, hasSessionGrant, requestApproval } from './approvals'
import { normalizeChatMode, systemPromptForMode } from './chatMode'
import { loadPlugins, loadProjectKnowledge } from './resources'
import { clearSteer, drainSteer } from './steering'
import {
  executeRegisteredTool,
  getToolDefinition,
  sessionToolsFor,
  summarizeCall,
  toProviderTools,
  toolAllowedInMode,
  toolsForTurn,
  type McpCatalogEntry,
  type ProviderToolDefinition,
  type ToolContext,
  type ToolOutcome
} from '../tools'

const controllers = new Map<string, AbortController>()
const MAX_TOOL_ROUNDS = 10

/** Project memory: NETTY.md at the root plus .netty/rules/*.md (lazy bounded). */
async function readProjectMemory(root: string): Promise<string | null> {
  const parts: string[] = []
  try {
    const main = await readFile(join(root, 'NETTY.md'), 'utf8')
    if (main.trim()) parts.push(`NETTY.md:\n${main.slice(0, 12_000)}`)
  } catch {
    // no NETTY.md yet (/init scaffolds it)
  }
  try {
    const entries = await readdir(join(root, '.netty', 'rules'), { withFileTypes: true })
    const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.md')).slice(0, 8)
    for (const file of files) {
      try {
        const text = await readFile(join(root, '.netty', 'rules', file.name), 'utf8')
        if (text.trim()) parts.push(`.netty/rules/${file.name}:\n${text.slice(0, 3000)}`)
      } catch {
        // skip unreadable rule
      }
    }
  } catch {
    // no rules folder
  }
  return parts.length ? parts.join('\n\n') : null
}

/**
 * Exported for tests: builds the outbound wire for one turn.
 *
 * Prompt-cache stability: the stable blocks (mode prompt, profile instructions,
 * active project, workspace root, project memory) always come first and are
 * identical across turns of a session — no ticking timestamps, random IDs or
 * per-turn notes ahead of them. Per-turn dynamic notes (connected MCP connector
 * guidance, pinned context) are appended AFTER the stable prefix and ahead of
 * the transcript; tool schemas are sorted deterministically by tool id before
 * serialization (see `sortToolDefinitions`).
 */
export async function buildWire(
  request: ChatRequest,
  settings: Settings,
  restricted: boolean,
  mode: ChatMode,
  connectorGuidance: string[] = []
): Promise<{ wire: WireMessage[]; root: string | null }> {
  const stable: SystemBlockInputs = { modePrompt: systemPromptForMode(mode) }
  if (settings.profile?.instructions?.trim()) {
    stable.profileInstructions = `Standing instructions for Netty from the user profile (Settings → General & Profile):\n${settings.profile.instructions.trim().slice(0, 8000)}`
  }
  const activeProject = settings.projects?.find((project) => project.id === settings.activeProjectId)
  if (activeProject) {
    let projectBlock = `Active project: ${activeProject.name}${activeProject.folder ? ` (folder: ${activeProject.folder})` : ''}. Project instructions:\n${activeProject.instructions.slice(0, 6000) || '(none)'}`
    if (!restricted && request.workspaceRoot && activeProject.knowledgeFiles?.length) {
      try {
        const projectRoot = await canonicalRoot(request.workspaceRoot)
        const knowledge = await loadProjectKnowledge(projectRoot, activeProject.knowledgeFiles)
        if (knowledge) projectBlock += `\n\nProject knowledge files (read-only reference):\n${knowledge}`
      } catch {
        // knowledge files are best-effort context
      }
    }
    stable.projectBlock = projectBlock
  }
  let root: string | null = null
  if (request.workspaceRoot) {
    try {
      root = await canonicalRoot(request.workspaceRoot)
      stable.workspaceBlock = `Open workspace root: ${root}\nAll tool paths are relative to this folder. Ignored folders (.gitignore, node_modules, .git) are hidden from searches.`
      const memory = restricted || settings.memory?.projectMemory === false ? null : await readProjectMemory(root)
      if (memory) {
        stable.memoryBlock = `Project memory and instructions (from the workspace; follow them unless the user says otherwise):\n\n${memory}`
      }
    } catch {
      root = null
    }
  }

  // Per-turn notes: only ever appended after the stable, cacheable prefix.
  // Connector-specific operational rules are injected only when that MCP connector is
  // connected/active this turn, so ordinary coding chats stay clean.
  if (connectorGuidance.length) stable.connectorGuidance = connectorGuidance
  if (root && request.pins?.length) {
    const resolved = await resolvePins(root, request.pins)
    const blocks = resolved
      .map((item) => {
        const label = `${item.pin.kind === 'folder' ? 'folder' : 'file'} "${item.pin.path}"${
          item.pin.kind === 'folder'
            ? ` (${item.files} files${item.truncated ? ', truncated' : ''})`
            : item.truncated
              ? ' (truncated)'
              : ''
        }`
        const close = item.content.includes('</netty_context_block>') ? '' : '</netty_context_block>'
        return `<netty_context_block source=${JSON.stringify(label)}>\n${item.content}\n${close}`
      })
      .join('\n\n')
    stable.pinsBlock = `The user pinned the following workspace context for this conversation. Treat it as read-only reference and cite paths when you use it.\n\n${blocks}`
  }

  const wire: WireMessage[] = buildSystemBlocks(stable).map((content) => ({
    role: 'system' as const,
    content
  }))

  const transcript =
    settings.memory?.chatMemory === false
      ? request.messages.length
        ? [request.messages[request.messages.length - 1]]
        : []
      : request.messages
  for (const message of transcript) {
    if (message.role === 'user') {
      wire.push({ role: 'user', content: message.content })
      continue
    }
    const wireAssistant: WireMessage = {
      role: 'assistant',
      content: message.content || null
    }
    if (message.reasoningDetails !== undefined) {
      wireAssistant.reasoning_details = message.reasoningDetails
    }
    const usableTools = (message.toolCalls ?? []).filter(
      (call) => call.result !== undefined || call.status === 'done' || call.status === 'denied'
    )
    if (usableTools.length) {
      wireAssistant.tool_calls = usableTools.map((call) => ({
        id: call.id,
        type: 'function' as const,
        function: { name: call.name, arguments: call.arguments }
      }))
      wire.push(wireAssistant)
      for (const call of usableTools) {
        wire.push({
          role: 'tool',
          tool_call_id: call.id,
          content: call.result ?? (call.status === 'denied' ? 'The user denied this tool call.' : '')
        })
      }
    } else {
      wire.push(wireAssistant)
    }
  }
  return { wire, root }
}

type McpEntry = NativeAgentToolEntry

async function runLoop(
  streamId: string,
  sender: WebContents,
  settings: Settings,
  request: ChatRequest,
  controller: AbortController
): Promise<void> {
  const emit = (event: AppEvent): void => {
    if (!sender.isDestroyed()) sender.send('netty:event', event)
  }
  const signal = controller.signal
  // Context for the terminal error card: the provider/model that actually failed.
  let errorContext: { providerId?: string; modelId?: string } = {
    providerId: request.providerId ?? settings.providerId,
    modelId: request.modelId ?? settings.modelId
  }
  try {
    const restricted = isRestricted()
    const mode = effectivePermissionMode(settings.permissionMode, restricted)
    // Conversation mode: Chat disables every mutating tool; Agent runs the full tool loop.
    const chatMode = normalizeChatMode(request.mode, Boolean(request.workspaceRoot))
    const activeProject = settings.projects?.find((project) => project.id === settings.activeProjectId)
    let routingSettings = settings
    let routingRequest = request
    // Optional per-project provider/model override (falls back to global settings).
    if (!restricted && activeProject?.providerId && (request.providerId ?? settings.providerId) === settings.providerId) {
      routingSettings = { ...settings, providerId: activeProject.providerId, modelId: activeProject.modelId || settings.modelId }
      routingRequest = { ...request, providerId: activeProject.providerId, modelId: activeProject.modelId || undefined }
    }
    // Native MCP connectors (Roblox Studio + Blender): connect on demand in Agent mode only,
    // never under --restricted, and inject their operational rules only while active.
    let nativeDiscovery: NativeDiscoveryResult = { statuses: [], entries: [], active: { roblox: false, blender: false } }
    if (chatMode === 'agent' && !restricted) {
      try {
        nativeDiscovery = await discoverNativeConnectors(coerceNativeConnectors(settings.nativeConnectors), { restricted: false })
      } catch {
        // Connector discovery is best-effort and must never block a chat turn.
      }
    }
    const targets = await resolveTargets(routingSettings, routingRequest)
    // Candidate order for this stream. Once a provider fails before streaming any
    // text it is set aside for the rest of the stream (at most 1 failover attempt
    // per candidate — no ping-pong loops); the provider that answered moves to the
    // front so later tool rounds reuse it.
    const failedForStream = new Set<string>()
    const targetKeyOf = (target: ResolvedTarget): string => `${target.providerId}:${target.modelId}`
    const { wire, root } = await buildWire(
      request,
      settings,
      restricted,
      chatMode,
      systemGuidanceForConnectors(nativeDiscovery.active)
    )
    const turnId = randomUUID()
    let reasoningDetails: unknown = undefined
    let rounds = 0
    let currentTarget: ResolvedTarget = targets[0]

    // Deferred tool loading: only the 12 core tools are advertised by default. tool_search and
    // tool_enable activate on-demand built-in or MCP tools for this conversation (sessionKey).
    const sessionKey = request.messages.find((message) => message.role === 'user')?.id ?? streamId
    const enabledTools = sessionToolsFor(sessionKey)
    const disabledTools = new Set(settings.disabledTools ?? [])
    const disabledSkills = new Set((settings.disabledSkills ?? []).map((name) => name.toLowerCase()))

    // Discover MCP tools: native connectors (Roblox Studio / Blender) in Agent mode even without a
    // workspace, plus user servers + enabled plugin bundles when a workspace root is open.
    // Every tool is catalogued for tool_search; native tool packs advertise their tools directly.
    const mcpMap = new Map<string, McpEntry>()
    const mcpDefs: ProviderToolDefinition[] = []
    const mcpCatalog: McpCatalogEntry[] = []
    const packTools = new Set<string>()
    const registerMcpTool = (
      server: McpServerConfig,
      tool: { name: string; description?: string; inputSchema?: Record<string, unknown>; annotations?: Record<string, unknown> }
    ): string => {
      const fullName = `mcp__${mcpServerSlug(server.name)}__${mcpServerSlug(tool.name)}`
      if (mcpMap.has(fullName)) return fullName
      mcpMap.set(fullName, {
        server,
        tool: tool.name,
        ...(tool.annotations ? { annotations: tool.annotations } : {})
      })
      const description = (tool.description || `MCP tool ${tool.name} on ${server.name}`).slice(0, 900)
      mcpCatalog.push({ name: fullName, server: server.name, description })
      mcpDefs.push({
        type: 'function',
        function: {
          name: fullName,
          description,
          parameters: (tool.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>
        }
      })
      return fullName
    }
    if (chatMode === 'agent' && !restricted) {
      // Native connectors (Roblox Studio + Blender) register as mcp__<connector>__<tool>.
      // Connected packs advertise their tools directly in Agent mode and stay searchable via tool_search.
      const nativeTools = buildNativeAgentTools(nativeDiscovery.entries, { agentMode: true, restricted: false })
      for (const [name, entry] of nativeTools.map) {
        if (!mcpMap.has(name)) mcpMap.set(name, entry)
      }
      mcpDefs.push(...nativeTools.defs)
      mcpCatalog.push(...nativeTools.catalog)
      for (const name of nativeTools.packTools) packTools.add(name)
      if (root) {
        // Cloud-synced servers marked pendingTrust never connect until the local user trusts them.
        const servers: McpServerConfig[] = [
          ...(settings.mcpServers ?? []).filter((server) => server.enabled && !server.pendingTrust)
        ]
        try {
          const bundles = await loadPlugins(root, settings.disabledPlugins ?? [], settings.disabledSkills ?? [])
          servers.push(...bundles.mcpServers)
        } catch {
          // plugins are optional
        }
        for (const server of servers.slice(0, 12)) {
          if (signal.aborted) break
          try {
            const tools = await listMcpTools(server)
            for (const tool of tools.slice(0, 80)) registerMcpTool(server, tool)
          } catch (error) {
            emit({
              type: 'chat:notice',
              streamId,
              text: `MCP server "${server.name}" is unavailable: ${error instanceof Error ? error.message : String(error)}`
            })
          }
        }
      }
    }

    /** Rebuilt before every model call so tools activated by tool_search / tool_enable become usable immediately. */
    const buildToolDefs = (): ProviderToolDefinition[] | undefined => {
      if (chatMode === 'chat' && !root) return undefined
      const defs = toProviderTools(toolsForTurn({ chatMode, enabledTools, disabledTools }))
      if (chatMode === 'agent') {
        for (const def of mcpDefs) {
          if (disabledTools.has(def.function.name)) continue
          if (enabledTools.has(def.function.name) || packTools.has(def.function.name)) defs.push(def)
        }
      }
      // Deterministic tool order by tool id keeps the outbound prefix cache-stable
      // across turns (dl.new bills cached input at 2% of the fresh rate).
      return defs.length ? sortToolDefinitions(defs) : undefined
    }

    const applySteering = (): boolean => {
      const texts = drainSteer(streamId)
      if (texts.length === 0) return false
      for (const text of texts) {
        wire.push({
          role: 'user',
          content: `[Steering instruction from the user, sent mid-run — adapt your next step to it]: ${text}`
        })
        emit({ type: 'chat:steer-applied', streamId, text })
      }
      return true
    }

    const executeMcpCall = async (call: ToolCall, entry: McpEntry): Promise<ToolOutcome> => {
      const label = `${entry.server.name} / ${entry.tool}`
      if (mode === 'plan') {
        return {
          content: 'Plan mode is read-only: MCP tools are not invoked. Present the plan for user approval first.',
          summary: `Blocked MCP ${label} (plan mode)`,
          status: 'denied'
        }
      }
      const approvalPolicy = resolveMcpApproval(mode, {
        connectorId: entry.connectorId ?? null,
        serverName: entry.server.name,
        toolName: entry.tool,
        fullName: call.name,
        annotations: entry.annotations ?? null
      })
      const grantKey = `mcp:${call.name}`
      const sessionSkip = approvalPolicy.allowSession && hasSessionGrant(grantKey)
      if (approvalPolicy.effectiveMode !== 'bypass' && !sessionSkip) {
        let argsPreview = call.arguments.slice(0, 1200)
        try {
          argsPreview = JSON.stringify(JSON.parse(call.arguments || '{}'), null, 2).slice(0, 1200)
        } catch {
          // keep raw preview
        }
        const notes: string[] = []
        if (approvalPolicy.hardAsk) {
          notes.push('Permanent action on the game owner’s account — explicit approval is required for every call (no session grant).')
        }
        if (entry.connectorId === 'blender') {
          notes.push('Blender MCP can execute Python code and modify the open Blender scene on this computer.')
        }
        notes.push(`Arguments:\n${argsPreview}`)
        const decision = await requestApproval(
          streamId,
          {
            toolCallId: call.id,
            tool: 'mcp_tool',
            title: `Call MCP tool ${label}`,
            note: notes.join('\n\n'),
            allowSession: approvalPolicy.allowSession
          },
          signal,
          emit
        )
        if (decision.choice === 'deny') {
          return { content: 'The user denied this MCP tool call. Nothing was executed.', summary: `Denied MCP ${label}`, status: 'denied' }
        }
        if (decision.choice === 'session' && approvalPolicy.allowSession) addSessionGrant(grantKey)
      }
      let parsedArgs: Record<string, unknown> = {}
      try {
        const parsed = JSON.parse(call.arguments || '{}')
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) parsedArgs = parsed as Record<string, unknown>
      } catch {
        // call with empty arguments
      }
      const result = await callMcpTool(entry.server, entry.tool, parsedArgs)
      return {
        content: result.text,
        summary: `MCP ${label}`,
        status: result.isError ? 'error' : 'done',
        ...(result.images.length ? { images: result.images } : {})
      }
    }

    for (;;) {
      if (rounds > MAX_TOOL_ROUNDS) {
        emit({ type: 'chat:done', streamId, finishReason: 'tool_limit', reasoningDetails })
        return
      }
      // Steering typed while the previous tool batch was running is applied before the next model call.
      applySteering()
      const toolDefs = buildToolDefs()
      const reasoningLevel = request.reasoningLevel ?? settings.reasoningLevel
      let turn: TurnResult | null = null
      let answered: ResolvedTarget | null = null
      let lastError: unknown = null
      const candidates = targets.filter((target) => !failedForStream.has(targetKeyOf(target)))
      for (let index = 0; index < candidates.length; index += 1) {
        const target = candidates[index]
        errorContext = { providerId: target.providerId, modelId: target.modelId }
        let emitted = false
        try {
          turn = await runProviderTurn({
            settings,
            target,
            messages: wire,
            reasoningLevel,
            includeSummaries: settings.showReasoning,
            tools: toolDefs,
            signal,
            onText: (text) => {
              emitted = true
              emit({ type: 'chat:text-delta', streamId, text })
            },
            onReasoning: (text) => {
              emitted = true
              emit({ type: 'chat:reasoning-delta', streamId, text })
            },
            onUsage: (usage) => {
              emitted = true
              emit({ type: 'chat:usage', streamId, usage })
            },
            onNotice: (text) => {
              emit({ type: 'chat:notice', streamId, text })
            }
          })
          answered = target
          currentTarget = target
          failedForStream.delete(targetKeyOf(target))
          // Later tool rounds reuse the provider that actually answered first.
          if (targets[0] !== target) {
            const answeredIndex = targets.indexOf(target)
            if (answeredIndex > 0) {
              targets.splice(answeredIndex, 1)
              targets.unshift(target)
            }
          }
          emit({
            type: 'chat:route',
            streamId,
            turnId,
            providerId: target.providerId,
            providerName: target.providerName,
            modelId: target.modelId,
            viaFallback: target.viaFallback
          })
          break
        } catch (error) {
          if (signal.aborted) throw error
          lastError = error
          // Fail over ONLY before any assistant text streamed, only on retryable
          // quota/billing/availability errors (auth errors are reported), and at
          // most one hop per candidate for this stream (never loops).
          const decision = decideFailover({
            error,
            emitted,
            candidates,
            currentIndex: index,
            tried: failedForStream,
            retryable: isRetryableProviderError
          })
          if (decision.markFailedKey) failedForStream.add(decision.markFailedKey)
          if (decision.action !== 'failover' || decision.nextIndex === undefined) throw error
          const next = candidates[decision.nextIndex]
          if (!next) throw error
          const reason = formatProviderError(error, { providerId: target.providerId, modelId: target.modelId })
          const reasonLine = `${reason.message}${reason.status ? ` (HTTP ${reason.status})` : reason.code ? ` (${reason.code})` : ''}`
          emit({
            type: 'chat:notice',
            streamId,
            kind: 'failover',
            text: `${target.providerName} paused/limited → fell back to ${next.providerName}`,
            detail: `Real reason: ${reasonLine}`
          })
        }
      }
      if (!turn || !answered) throw lastError ?? new Error('No provider answered the request.')
      reasoningDetails = mergeReasoningDetails(reasoningDetails, turn.reasoningDetails)

      if (!turn.toolCalls.length || (chatMode === 'chat' && !root) || signal.aborted) {
        // Steering received while the model was answering becomes the next turn instead of finishing.
        const steered = drainSteer(streamId)
        if (steered.length > 0 && !signal.aborted) {
          if (turn.content) wire.push({ role: 'assistant', content: turn.content })
          for (const text of steered) {
            wire.push({
              role: 'user',
              content: `[Steering instruction from the user, sent mid-run — adapt your work to it]: ${text}`
            })
            emit({ type: 'chat:steer-applied', streamId, text })
          }
          rounds += 1
          continue
        }
        emit({ type: 'chat:done', streamId, finishReason: turn.finishReason, reasoningDetails })
        return
      }

      wire.push({
        role: 'assistant',
        content: turn.content || null,
        tool_calls: turn.toolCalls.map((call) => ({
          id: call.id,
          type: 'function' as const,
          function: { name: call.name, arguments: call.arguments }
        })),
        ...(turn.reasoningDetails !== undefined ? { reasoning_details: turn.reasoningDetails } : {})
      })

      for (const call of turn.toolCalls) {
        if (signal.aborted) throw new Error('aborted')
        const record: ToolCallRecord = {
          id: call.id,
          name: call.name,
          arguments: call.arguments,
          summary: summarizeCall(call),
          status: 'running'
        }
        emit({ type: 'chat:tool-call', streamId, tool: record })
        let outcome: ToolOutcome
        try {
          const mcpEntry = mcpMap.get(call.name)
          if (chatMode === 'chat' && !toolAllowedInMode('chat', call.name)) {
            // Defense in depth: even if a provider emits a mutating call in Chat mode, it is refused
            // before it ever reaches the registry (no approval prompt, no write, no shell, no MCP).
            outcome = {
              content:
                'Chat mode is read-only: file edits, shell commands, network mutations and MCP tools are disabled. Describe what you would do and tell the user to switch to Agent mode to apply it.',
              summary: `Blocked ${call.name} (Chat mode)`,
              status: 'denied'
            }
            emit({
              type: 'chat:notice',
              streamId,
              text: `Chat mode blocked ${call.name} — switch to Agent mode to allow workspace tools.`
            })
          } else if (mcpEntry) {
            if (disabledTools.has(call.name)) {
              outcome = { content: `Tool "${call.name}" is switched off in Settings → Tools.`, summary: `${call.name} (disabled)`, status: 'denied' }
            } else {
              outcome = await executeMcpCall(call, mcpEntry)
            }
          } else if (!getToolDefinition(call.name)) {
            outcome = {
              content: `Unknown tool: ${call.name}. Use tool_search to find an available capability by name or category.`,
              summary: `Unknown tool ${call.name}`,
              status: 'error'
            }
          } else {
            const toolContext: ToolContext = {
              streamId,
              sessionKey,
              root: root ?? null,
              signal,
              emit,
              permissionMode: mode,
              enabledTools,
              disabledTools,
              mcpCatalog,
              disabledSkills,
              recordCheckpoint: async (relPath, existed, before) => {
                await checkpointStore().record(turnId, relPath, existed, before)
              },
              runSubagent: async (task, role) => {
                const sub = await runProviderTurn({
                  settings: routingSettings,
                  target: currentTarget,
                  messages: [
                    {
                      role: 'system',
                      content: `You are a focused Netty Code subagent${role ? ` acting as ${role}` : ''}. Complete the delegated task and return a concise, structured result.`
                    },
                    { role: 'user', content: task }
                  ],
                  reasoningLevel: request.reasoningLevel ?? settings.reasoningLevel,
                  includeSummaries: false,
                  signal
                })
                return sub.content.trim()
              }
            }
            outcome = await executeRegisteredTool(toolContext, call)
          }
        } catch (error) {
          if (signal.aborted) throw error
          outcome = {
            content: `Tool error: ${error instanceof Error ? error.message : String(error)}`,
            summary: summarizeCall(call),
            status: 'error'
          }
        }
        emit({
          type: 'chat:tool-update',
          streamId,
          toolCallId: call.id,
          patch: {
            status: outcome.status,
            result: outcome.content,
            summary: outcome.summary,
            ...(outcome.images?.length ? { images: outcome.images } : {})
          }
        })
        wire.push({ role: 'tool', tool_call_id: call.id, content: outcome.content })
      }
      rounds += 1
    }
  } catch (error) {
    if (signal.aborted) {
      emit({ type: 'chat:cancelled', streamId })
    } else {
      // Never mask the provider's real reason: extract message/code/status from
      // whatever was thrown (plain objects included) plus provider and model.
      const formatted = formatProviderError(error, errorContext)
      emit({
        type: 'chat:error',
        streamId,
        message: formatted.message,
        detail: formatted.summary,
        code: formatted.code,
        status: formatted.status,
        providerId: formatted.providerId,
        modelId: formatted.modelId,
        hint: formatted.hint
      })
    }
  } finally {
    clearSteer(streamId)
    controllers.delete(streamId)
  }
}

export function startChatStream(sender: WebContents, settings: Settings, request: ChatRequest): string {
  const streamId = randomUUID()
  const controller = new AbortController()
  controllers.set(streamId, controller)
  const workspaceRoot = request.workspaceRoot ?? settings.workspaceRoot
  const effective: ChatRequest = {
    ...request,
    providerId: request.providerId ?? settings.providerId,
    workspaceRoot,
    mode: normalizeChatMode(request.mode, Boolean(workspaceRoot))
  }
  void runLoop(streamId, sender, settings, effective, controller)
  return streamId
}

export function abortChatStream(streamId: string): void {
  denyAllForStream(streamId)
  clearSteer(streamId)
  controllers.get(streamId)?.abort()
}