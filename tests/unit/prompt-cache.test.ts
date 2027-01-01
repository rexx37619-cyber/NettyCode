import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildSystemBlocks,
  orderPromptBlocks,
  sortToolDefinitions,
  toolDefinitionName
} from '../../src/main/agent/promptCache'
import {
  cacheHitRatio,
  describeCacheHit,
  formatCacheHit,
  hasCacheUsage
} from '../../src/shared/usage'

function tool(name: string, extra: Record<string, unknown> = {}): { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } } {
  return { type: 'function', function: { name, description: `${name} tool`, parameters: { type: 'object', properties: {}, ...extra } } }
}

describe('deterministic tool schema ordering', () => {
  it('sorts active tools by tool id/name independent of registration order', () => {
    const names = ['write_file', 'read_file', 'mcp__zed__beta', 'apply_diff', 'glob_search', 'mcp__abc__alpha']
    const forward = names.map((name) => tool(name))
    const reversed = [...forward].reverse()
    const sortedForward = sortToolDefinitions(forward).map(toolDefinitionName)
    const sortedReversed = sortToolDefinitions(reversed).map(toolDefinitionName)
    expect(sortedForward).toEqual([...names].sort())
    expect(sortedReversed).toEqual(sortedForward)
    // Never mutates the caller's list.
    expect(forward.map(toolDefinitionName)).toEqual(names)
  })

  it('keeps the serialized JSON of the tool list byte-identical across permutations', () => {
    const a = [tool('z_tool'), tool('a_tool'), tool('m_tool')]
    const b = [tool('m_tool'), tool('z_tool'), tool('a_tool')]
    expect(JSON.stringify(sortToolDefinitions(a))).toBe(JSON.stringify(sortToolDefinitions(b)))
    expect(sortToolDefinitions(a).map(toolDefinitionName)).toEqual(['a_tool', 'm_tool', 'z_tool'])
  })

  it('keeps equal names stable and tolerates malformed entries', () => {
    const first = { type: 'function', function: { name: 'same', description: 'one', parameters: {} } }
    const second = { type: 'function', function: { name: 'same', description: 'two', parameters: {} } }
    expect(sortToolDefinitions([first, second])[0]).toBe(first)
    expect(sortToolDefinitions([null, {}, { function: {} }, tool('ok')]).map(toolDefinitionName)).toEqual(['', '', '', 'ok'])
  })
})

describe('stable system prefix for prompt-cache hits (dl.new: cached input at 2%)', () => {
  it('places stable session blocks first and per-turn dynamic notes after them', () => {
    const blocks = buildSystemBlocks({
      modePrompt: 'MODE PROMPT',
      profileInstructions: 'PROFILE',
      projectBlock: 'PROJECT',
      workspaceBlock: 'WORKSPACE ROOT',
      memoryBlock: 'MEMORY',
      connectorGuidance: ['CONNECTOR GUIDANCE'],
      pinsBlock: 'PINS'
    })
    expect(blocks).toEqual(['MODE PROMPT', 'PROFILE', 'PROJECT', 'WORKSPACE ROOT', 'MEMORY', 'CONNECTOR GUIDANCE', 'PINS'])
    expect(blocks.indexOf('CONNECTOR GUIDANCE')).toBeGreaterThan(blocks.indexOf('MODE PROMPT'))
    expect(blocks.indexOf('PINS')).toBeGreaterThan(blocks.indexOf('MEMORY'))
  })

  it('is identical across turns of a session when stable inputs are unchanged', () => {
    const input = {
      modePrompt: 'MODE PROMPT',
      profileInstructions: 'PROFILE',
      projectBlock: 'PROJECT',
      workspaceBlock: 'WORKSPACE ROOT',
      memoryBlock: 'MEMORY'
    }
    const turn1 = buildSystemBlocks({ ...input, connectorGuidance: [], pinsBlock: undefined })
    const turn2 = buildSystemBlocks({ ...input, connectorGuidance: [], pinsBlock: undefined })
    expect(turn1).toEqual(turn2)
    expect(JSON.stringify(turn1)).toBe(JSON.stringify(turn2))

    // Adding a per-turn note must not change anything before the stable prefix ends.
    const withNote = buildSystemBlocks({ ...input, connectorGuidance: ['ROBLOX GUIDANCE'] })
    expect(withNote.slice(0, turn1.length)).toEqual(turn1)
    expect(withNote[turn1.length]).toBe('ROBLOX GUIDANCE')
  })

  it('drops empty/whitespace blocks so a blank block never shifts the prefix', () => {
    expect(orderPromptBlocks(['A', '', '  ', null, 'B'], [undefined, 'C'])).toEqual(['A', 'B', 'C'])
  })

  it('loop.ts wires the pure helpers into the outbound request path and injects no ticking values', () => {
    const source = readFileSync(join(process.cwd(), 'src', 'main', 'agent', 'loop.ts'), 'utf8')
    expect(source).toContain('sortToolDefinitions(defs)')
    expect(source).toContain('buildSystemBlocks(stable)')
    expect(source).toContain('decideFailover(')
    // buildWire must never stamp timestamps / random ids ahead of the stable prefix.
    const wireStart = source.indexOf('export async function buildWire(')
    const wireEnd = source.indexOf('type McpEntry', wireStart)
    expect(wireStart).toBeGreaterThan(-1)
    expect(wireEnd).toBeGreaterThan(wireStart)
    const buildWireSource = source.slice(wireStart, wireEnd)
    expect(buildWireSource).not.toMatch(/Date\.now|new Date|toISOString|randomUUID|Math\.random/)
    expect(buildWireSource).toContain('connectorGuidance')
    expect(buildWireSource).toContain('pinsBlock')
  })
})

describe('cached_tokens usage helpers (prompt_tokens_details.cached_tokens)', () => {
  it('computes the cache hit ratio and formats it subtly', () => {
    const usage = { promptTokens: 10_000, completionTokens: 250, cachedTokens: 6_400, totalTokens: 10_250 }
    expect(cacheHitRatio(usage)).toBeCloseTo(0.64, 5)
    expect(formatCacheHit(usage)).toBe('64% cached')
    expect(describeCacheHit(usage)).toBe('64% cached (6,400 of 10,000 input tokens)')
    expect(hasCacheUsage(usage)).toBe(true)
  })

  it('returns undefined when the provider did not report cached tokens', () => {
    expect(cacheHitRatio(undefined)).toBeUndefined()
    expect(formatCacheHit({ promptTokens: 1000 })).toBeUndefined()
    expect(formatCacheHit({ promptTokens: 1000, cachedTokens: 0 })).toBeUndefined()
    expect(formatCacheHit({ promptTokens: 0, cachedTokens: 50 })).toBeUndefined()
    expect(hasCacheUsage(null)).toBe(false)
  })

  it('clamps at 100% if a provider reports cached tokens >= prompt tokens', () => {
    expect(cacheHitRatio({ promptTokens: 1000, cachedTokens: 1200 })).toBe(1)
    expect(formatCacheHit({ promptTokens: 1000, cachedTokens: 1000 })).toBe('100% cached')
  })
})