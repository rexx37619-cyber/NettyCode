import type { McpServerConfig, McpToolInfo, NativeConnectorId } from '@shared/types'
import type { McpCatalogEntry, ProviderToolDefinition } from '../tools'
import { builtInToolFullName } from './policy'

/** Structural shape of a discovered native connector (kept local so this module stays pure). */
export interface NativeToolSource {
  id: NativeConnectorId
  name: string
  server: McpServerConfig
  tools: McpToolInfo[]
  packEnabled: boolean
}

export interface NativeAgentToolEntry {
  server: McpServerConfig
  tool: string
  connectorId?: NativeConnectorId
  annotations?: Record<string, unknown>
}

export interface NativeAgentTools {
  /** fullName → callable entry (mcp__roblox-studio__<tool> / mcp__blender__<tool>). */
  map: Map<string, NativeAgentToolEntry>
  /** Function definitions advertised to the model when the connector pack is active. */
  defs: ProviderToolDefinition[]
  /** Entries that stay searchable through tool_search / tool_enable. */
  catalog: McpCatalogEntry[]
  /** Tool names sent directly in Agent mode while the connector pack toggle is on. */
  packTools: Set<string>
  names: string[]
}

const MAX_TOOLS_PER_CONNECTOR = 120

/**
 * Register every discovered native MCP tool under its namespaced name.
 * - Agent mode: tools are returned (packTools when the connector pack is enabled) and registered in the catalog.
 * - Chat mode: nothing is registered (Chat is strictly non-mutating).
 * - --restricted: nothing is registered and no connector is ever contacted.
 */
export function buildNativeAgentTools(
  sources: readonly NativeToolSource[],
  options: { agentMode: boolean; restricted: boolean }
): NativeAgentTools {
  const empty: NativeAgentTools = {
    map: new Map(),
    defs: [],
    catalog: [],
    packTools: new Set(),
    names: []
  }
  if (!options.agentMode || options.restricted) return empty
  const result: NativeAgentTools = {
    map: new Map(),
    defs: [],
    catalog: [],
    packTools: new Set(),
    names: []
  }
  for (const source of sources) {
    for (const tool of source.tools.slice(0, MAX_TOOLS_PER_CONNECTOR)) {
      const fullName = builtInToolFullName(source.id, tool.name)
      if (result.map.has(fullName)) continue
      result.map.set(fullName, {
        server: source.server,
        tool: tool.name,
        connectorId: source.id,
        ...(tool.annotations ? { annotations: tool.annotations } : {})
      })
      const description = (tool.description || `MCP tool ${tool.name} on ${source.name}`).slice(0, 900)
      result.catalog.push({ name: fullName, server: source.name, description })
      result.defs.push({
        type: 'function',
        function: {
          name: fullName,
          description,
          parameters: (tool.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>
        }
      })
      result.names.push(fullName)
      if (source.packEnabled) result.packTools.add(fullName)
    }
  }
  return result
}
