/**
 * Prompt-cache stability helpers.
 *
 * Providers bill cached input tokens cheaply (dl.new: 2% of the fresh rate), so
 * the outbound prefix must be byte-stable across turns of a session: the same
 * stable system blocks first, tool schemas in a deterministic order, and any
 * per-turn dynamic notes appended after them.
 */

export interface NamedToolDefinition {
  type?: string
  function?: { name?: string; [key: string]: unknown }
  [key: string]: unknown
}

/** Tool id/name used as the deterministic sort key. */
export function toolDefinitionName(def: unknown): string {
  if (!def || typeof def !== 'object') return ''
  const record = def as NamedToolDefinition
  const name = record.function?.name
  return typeof name === 'string' ? name : ''
}

/** Locale-independent string comparison (stable across machines and OS locales). */
function compareCodePoints(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

/**
 * Sort active tool schemas deterministically by tool id/name before they are
 * serialized into a request. Never mutates the input array.
 */
export function sortToolDefinitions<T>(defs: readonly T[]): T[] {
  return [...defs].sort((a, b) => {
    const byName = compareCodePoints(toolDefinitionName(a), toolDefinitionName(b))
    if (byName !== 0) return byName
    // Tie-breaker: serialized shape, then original index keeps equal names stable.
    return 0
  })
}

/**
 * Order prompt blocks for cache hits: stable session-level blocks first, then
 * per-turn dynamic notes (connected MCP connectors, pinned context, …). Empty
 * entries are dropped so a blank block never shifts the prefix.
 */
export function orderPromptBlocks(stable: readonly (string | null | undefined)[], dynamic: readonly (string | null | undefined)[] = []): string[] {
  const out: string[] = []
  for (const block of [...stable, ...dynamic]) {
    if (typeof block === 'string' && block.trim()) out.push(block)
  }
  return out
}

export interface SystemBlockInputs {
  /** Fixed mode prompt — the very first block, identical for every turn of the session. */
  modePrompt: string
  /** Profile standing instructions (settings-level, stable). */
  profileInstructions?: string
  /** Active project block including project instructions / knowledge files. */
  projectBlock?: string
  /** Open workspace root block. */
  workspaceBlock?: string
  /** Project memory (NETTY.md + .netty/rules) block. */
  memoryBlock?: string
  /** Per-turn connector guidance — dynamic, placed AFTER the stable prefix. */
  connectorGuidance?: readonly string[]
  /** Per-request pinned context — dynamic, placed AFTER the stable prefix. */
  pinsBlock?: string
}

/**
 * Compose the deterministic system prefix for a session:
 *   mode prompt → profile → project → workspace root → project memory → per-turn notes.
 * No timestamps, random ids or per-turn notes may appear before the stable blocks,
 * so repeated turns of a session hit the provider's prompt cache.
 */
export function buildSystemBlocks(input: SystemBlockInputs): string[] {
  const stable = [input.modePrompt, input.profileInstructions, input.projectBlock, input.workspaceBlock, input.memoryBlock]
  const dynamic = [...(input.connectorGuidance ?? []), input.pinsBlock]
  return orderPromptBlocks(stable, dynamic)
}