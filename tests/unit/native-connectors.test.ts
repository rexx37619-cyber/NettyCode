import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import { createServer as createNetServer, type AddressInfo, type Server as NetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type {
  McpServerConfig,
  NativeConnectorsSettings,
  PermissionMode
} from '@shared/types'
import {
  BLENDER_GUIDANCE,
  ROBLOX_STUDIO_GUIDANCE,
  builtInToolFullName,
  isBlenderCodeOrModifyTool,
  isRobloxPermanentAction,
  normalizeToolKey,
  resolveMcpApproval,
  systemGuidanceForConnectors
} from '../../src/main/connectors/policy'
import {
  BLENDER_MISSING_MESSAGE,
  DEFAULT_BLENDER_MCP_PORT,
  DEFAULT_ROBLOX_MCP_URL,
  DEFAULT_ROBLOX_TRANSPORT,
  blenderEnvValue,
  blenderPort,
  coerceNativeConnectors,
  defaultBlenderConnector,
  defaultNativeConnectors,
  defaultBlenderToolsRoot,
  expandPathVars,
  isUvxMode,
  localAppDataDir,
  robloxBridgeDir,
  robloxBridgePath,
  robloxStdioCommandLine,
  robloxStdioServer
} from '../../src/main/connectors/config'
import {
  blenderLaunch,
  blenderServer,
  clearNativeConnectorCache,
  discoverNativeConnectors,
  getNativeConnectorStatus,
  getNativeConnectorStatuses,
  hostPortOf,
  httpRobloxServer,
  openBlender,
  probeTcpPort,
  resolveRobloxTarget,
  robloxServer,
  startNativeConnectorAutoConnect
} from '../../src/main/connectors/runtime'
import { buildNativeAgentTools } from '../../src/main/connectors/agentTools'
import {
  MCP_CALL_TIMEOUT_MS,
  MCP_CONNECT_TIMEOUT_MS,
  callMcpTool,
  disconnectMcpServer,
  disposeMcpPool,
  listMcpTools,
  mcpPoolSize,
  testMcpServer
} from '../../src/main/mcp'

const MODES: PermissionMode[] = ['ask', 'auto-edit', 'auto', 'bypass']

/* ---------------------------------- policy ---------------------------------- */

describe('built-in connector policy', () => {
  it('namespaces connector tools as mcp__<connector>__<tool>', () => {
    expect(builtInToolFullName('roblox-studio', 'upload_image')).toBe('mcp__roblox-studio__upload_image')
    expect(builtInToolFullName('roblox-studio', 'open_cloud_invoke')).toBe('mcp__roblox-studio__open_cloud_invoke')
    expect(builtInToolFullName('blender', 'execute_blender_code')).toBe('mcp__blender__execute_blender_code')
    expect(builtInToolFullName('roblox-studio', 'foo.bar baz/qux')).toBe('mcp__roblox-studio__foo_bar_baz_qux')
    expect(builtInToolFullName('blender', '   ')).toBe('mcp__blender__tool')
  })

  it('matches permanent Roblox actions in every separator style', () => {
    for (const name of [
      'upload_image',
      'open_cloud_invoke',
      'mcp__roblox-studio__upload_image',
      'mcp__roblox-studio__open_cloud_invoke',
      'roblox-studio_upload_image',
      'roblox_studio_upload_image',
      'roblox-studio_open_cloud_invoke',
      'roblox.studio.upload.image',
      'Roblox Studio / upload_image'
    ]) {
      expect(isRobloxPermanentAction(name), name).toBe(true)
    }
    expect(isRobloxPermanentAction('get_studio_state')).toBe(false)
    expect(isRobloxPermanentAction('list_studios')).toBe(false)
    expect(isRobloxPermanentAction('image_upload')).toBe(false)
    // Prefix matches stay conservative (over-ask rather than under-ask).
    expect(isRobloxPermanentAction('upload_image_preview')).toBe(true)
    expect(normalizeToolKey('mcp__roblox-studio__upload_image')).toBe('mcp_roblox_studio_upload_image')
  })

  it('hard-forces Ask on Roblox upload/open-cloud tools in every permission mode, with no session grant', () => {
    for (const mode of MODES) {
      for (const toolName of ['upload_image', 'open_cloud_invoke']) {
        const fullName = builtInToolFullName('roblox-studio', toolName)
        for (const variant of [
          { connectorId: 'roblox-studio' as const, toolName, fullName },
          { serverName: 'Roblox Studio', toolName: `roblox-studio_${toolName}`, fullName: `roblox-studio_${toolName}` },
          { serverName: 'roblox_studio', toolName: `roblox_studio_${toolName}`, fullName },
          { serverName: 'custom', toolName, fullName }
        ]) {
          const decision = resolveMcpApproval(mode, variant)
          expect(decision, `${mode} ${JSON.stringify(variant)}`).toEqual({
            effectiveMode: 'ask',
            hardAsk: true,
            allowSession: false
          })
        }
      }
    }
  })

  it('leaves ordinary Roblox Studio read tools on the normal permission behaviour', () => {
    for (const mode of MODES) {
      const decision = resolveMcpApproval(mode, {
        connectorId: 'roblox-studio',
        toolName: 'get_studio_state',
        fullName: 'mcp__roblox-studio__get_studio_state'
      })
      expect(decision).toEqual({ effectiveMode: mode, hardAsk: false, allowSession: true })
    }
  })

  it('asks by default for Blender code/modify tools unless already bypassing, with session grants allowed', () => {
    const executeContext = {
      connectorId: 'blender' as const,
      serverName: 'Blender',
      toolName: 'execute_blender_code',
      fullName: 'mcp__blender__execute_blender_code',
      annotations: { destructiveHint: true }
    }
    expect(resolveMcpApproval('ask', executeContext)).toEqual({ effectiveMode: 'ask', hardAsk: false, allowSession: true })
    expect(resolveMcpApproval('auto-edit', executeContext)).toEqual({ effectiveMode: 'ask', hardAsk: false, allowSession: true })
    expect(resolveMcpApproval('auto', executeContext)).toEqual({ effectiveMode: 'ask', hardAsk: false, allowSession: true })
    expect(resolveMcpApproval('bypass', executeContext)).toEqual({ effectiveMode: 'bypass', hardAsk: false, allowSession: true })

    // Server-name detection without connectorId (e.g. restored user MCP entry).
    expect(
      resolveMcpApproval('auto', {
        serverName: 'Blender',
        toolName: 'render_thumbnail_to_path',
        fullName: 'mcp__blender__render_thumbnail_to_path',
        annotations: { readOnlyHint: false }
      })
    ).toEqual({ effectiveMode: 'ask', hardAsk: false, allowSession: true })

    // Annotated read-only tools and safe name patterns keep the caller's mode.
    for (const context of [
      { toolName: 'execute_blender_code', annotations: { readOnlyHint: true } },
      { toolName: 'get_blendfile_summary_datablocks', annotations: { readOnlyHint: true } },
      { toolName: 'get_blendfile_summary_datablocks', annotations: null },
      { toolName: 'search_api_docs', annotations: null },
      { toolName: 'get_blendfile_summary_scene', annotations: undefined }
    ]) {
      const decision = resolveMcpApproval('auto-edit', {
        connectorId: 'blender',
        serverName: 'Blender',
        fullName: builtInToolFullName('blender', context.toolName),
        ...context
      })
      expect(decision, context.toolName).toEqual({ effectiveMode: 'auto-edit', hardAsk: false, allowSession: true })
    }

    // Heuristic stays conservative for unknown code/modify tools without annotations.
    expect(isBlenderCodeOrModifyTool('execute_blender_code')).toBe(true)
    expect(isBlenderCodeOrModifyTool('render_thumbnail_to_path')).toBe(true)
    expect(isBlenderCodeOrModifyTool('get_blendfile_summary_datablocks')).toBe(false)
    expect(isBlenderCodeOrModifyTool('execute_blender_code', { destructiveHint: true })).toBe(true)
  })

  it('does not touch unrelated MCP servers', () => {
    for (const mode of MODES) {
      expect(
        resolveMcpApproval(mode, {
          serverName: 'github',
          toolName: 'upload_image',
          fullName: 'mcp__github__upload_image'
        })
      ).toEqual({ effectiveMode: mode, hardAsk: false, allowSession: true })
    }
  })

  it('returns guidance blocks only for connectors that are active this turn', () => {
    expect(systemGuidanceForConnectors({ roblox: false, blender: false })).toEqual([])
    expect(systemGuidanceForConnectors({ roblox: true, blender: false })).toEqual([ROBLOX_STUDIO_GUIDANCE])
    expect(systemGuidanceForConnectors({ roblox: false, blender: true })).toEqual([BLENDER_GUIDANCE])
    expect(systemGuidanceForConnectors({ roblox: true, blender: true })).toEqual([
      ROBLOX_STUDIO_GUIDANCE,
      BLENDER_GUIDANCE
    ])
    expect(ROBLOX_STUDIO_GUIDANCE).toContain('set_active_studio')
    expect(ROBLOX_STUDIO_GUIDANCE).toContain('upload_image')
    expect(BLENDER_GUIDANCE).toContain('20,000 triangles')
    expect(BLENDER_GUIDANCE).toContain('file://')
  })
})

/* ---------------------------------- config ---------------------------------- */

describe('native connector defaults and coercion', () => {
  const localAppData = 'C:\\Users\\Someone\\AppData\\Local'
  const root = 'C:\\Users\\Someone\\AppData\\Local\\netty-code\\blender-tools'

  it('exposes the editable Roblox endpoint and the exact Blender paths derived from LOCALAPPDATA', () => {
    expect(DEFAULT_ROBLOX_MCP_URL).toBe('http://127.0.0.1:63652/mcp')
    expect(DEFAULT_ROBLOX_TRANSPORT).toBe('stdio')
    expect(hostPortOf(DEFAULT_ROBLOX_MCP_URL)).toBe('127.0.0.1:63652')
    expect(hostPortOf('not a url')).toBe('127.0.0.1:63652')
    expect(BLENDER_MISSING_MESSAGE).toBe('Local executable not found — pick path or switch to uvx mcp-for-blender')
    expect(DEFAULT_BLENDER_MCP_PORT).toBe(9877)
    expect(defaultBlenderToolsRoot({ LOCALAPPDATA: localAppData })).toBe(root)
    expect(localAppDataDir({ LOCALAPPDATA: localAppData })).toBe(localAppData)
    expect(robloxBridgeDir({ LOCALAPPDATA: localAppData })).toBe(join(localAppData, 'Roblox'))
    expect(robloxBridgePath({ LOCALAPPDATA: localAppData })).toBe(join(localAppData, 'Roblox', 'mcp.bat'))

    const blender = defaultBlenderConnector({ LOCALAPPDATA: localAppData })
    expect(blender.command).toBe(join(root, 'mcp-server-1.0.3', '.venv', 'Scripts', 'blender-mcp.exe'))
    expect(blender.args).toEqual([])
    expect(blender.env).toEqual({
      BLENDER_MCP_PORT: '9877',
      BLENDER_PATH: join(root, 'blender-5.2.3', 'blender-5.2.3-windows-x64', 'blender.exe'),
      BLENDER_USER_RESOURCES: join(root, 'user')
    })
    expect(blender.pack).toBe(true)
    expect(blender.enabled).toBe(true)

    const defaults = defaultNativeConnectors({ LOCALAPPDATA: localAppData })
    expect(defaults.roblox).toEqual({
      enabled: true,
      transport: 'stdio',
      url: 'http://127.0.0.1:63652/mcp',
      pack: true
    })
  })

  it('expands %LOCALAPPDATA% style tokens and builds the verbatim cmd.exe stdio bridge for paths with spaces', () => {
    const env = {
      LOCALAPPDATA: 'C:\\Users\\Ada\\AppData\\Local',
      ComSpec: 'C:\\Windows\\System32\\cmd.exe'
    }
    expect(expandPathVars('%LOCALAPPDATA%\\Roblox\\mcp.bat', env)).toBe(
      'C:\\Users\\Ada\\AppData\\Local\\Roblox\\mcp.bat'
    )
    expect(expandPathVars('${LOCALAPPDATA}/Roblox/mcp.bat', env)).toBe(
      'C:\\Users\\Ada\\AppData\\Local/Roblox/mcp.bat'
    )
    expect(expandPathVars('no tokens here', env)).toBe('no tokens here')

    // Persisted commands/env with placeholders are expanded before they ever reach spawn().
    const coerced = coerceNativeConnectors(
      {
        roblox: { transport: 'stdio' },
        blender: {
          command: '%LOCALAPPDATA%\\studio-tools\\blender-tools\\mcp-server-1.0.3\\.venv\\Scripts\\blender-mcp.exe',
          args: [],
          env: { BLENDER_PATH: '%LOCALAPPDATA%\\studio-tools\\blender-tools\\blender.exe' }
        }
      },
      env
    )
    expect(coerced.blender.command).toBe(
      'C:\\Users\\Ada\\AppData\\Local\\studio-tools\\blender-tools\\mcp-server-1.0.3\\.venv\\Scripts\\blender-mcp.exe'
    )
    expect(coerced.blender.env.BLENDER_PATH).toBe('C:\\Users\\Ada\\AppData\\Local\\studio-tools\\blender-tools\\blender.exe')
    expect(coerced.blender.command).not.toContain('%LOCALAPPDATA%')
    expect(coerced.blender.env.BLENDER_PATH).not.toContain('%LOCALAPPDATA%')

    const prefs = { enabled: true, transport: 'stdio' as const, url: DEFAULT_ROBLOX_MCP_URL, pack: true }
    const stdio = robloxStdioServer(prefs, env)
    expect(stdio).toEqual({
      id: 'native-roblox-studio',
      name: 'Roblox Studio',
      transport: 'stdio',
      command: 'C:\\Windows\\System32\\cmd.exe',
      args: ['/d', '/s', '/c', '"cd /d "C:\\Users\\Ada\\AppData\\Local\\Roblox" && .\\mcp.bat"'],
      windowsVerbatimArguments: true,
      enabled: true
    })
    expect(robloxStdioCommandLine('C:\\Users\\Ada\\AppData\\Local\\Roblox')).toBe(
      'cd /d "C:\\Users\\Ada\\AppData\\Local\\Roblox" && .\\mcp.bat'
    )
    expect(JSON.stringify(stdio.args)).not.toContain('%LOCALAPPDATA%')
  })

  it('merges persisted preferences over defaults and validates the URL', () => {
    const env = { LOCALAPPDATA: localAppData }
    const merged = coerceNativeConnectors(
      {
        roblox: { enabled: false, url: 'http://localhost:7777/mcp', pack: false },
        blender: {
          enabled: true,
          command: 'uvx',
          args: ['mcp-for-blender'],
          env: { BLENDER_MCP_PORT: '9999', CUSTOM: '1' },
          pack: false
        }
      },
      env
    )
    // Legacy settings with no transport key: custom URL keeps Streamable HTTP, default URL migrates to stdio.
    expect(merged.roblox).toEqual({
      enabled: false,
      transport: 'http',
      url: 'http://localhost:7777/mcp',
      pack: false
    })
    expect(
      coerceNativeConnectors({ roblox: { enabled: true, url: DEFAULT_ROBLOX_MCP_URL, pack: true } }, env).roblox.transport
    ).toBe('stdio')
    expect(
      coerceNativeConnectors({ roblox: { enabled: true, transport: 'stdio', url: 'http://localhost:1/mcp', pack: true } }, env)
        .roblox
    ).toMatchObject({ transport: 'stdio', url: 'http://localhost:1/mcp' })
    expect(merged.blender.command).toBe('uvx')
    expect(merged.blender.args).toEqual(['mcp-for-blender'])
    expect(merged.blender.env).toMatchObject({ BLENDER_MCP_PORT: '9999', CUSTOM: '1' })
    expect(merged.blender.env.BLENDER_PATH).toContain('blender.exe')
    expect(merged.blender.pack).toBe(false)
    expect(isUvxMode(merged.blender)).toBe(true)
    expect(blenderLaunch(merged.blender)).toEqual({ command: 'uvx', args: ['mcp-for-blender'] })
    expect(blenderPort(merged.blender)).toBe(9999)
    expect(blenderEnvValue(merged.blender, 'CUSTOM')).toBe('1')

    const fallback = coerceNativeConnectors({ roblox: { url: 'javascript:alert(1)' } as never }, env)
    expect(fallback.roblox.url).toBe(DEFAULT_ROBLOX_MCP_URL)
    expect(fallback.blender.command).toBe(join(root, 'mcp-server-1.0.3', '.venv', 'Scripts', 'blender-mcp.exe'))

    // uvx mode without explicit args gets the default fallback package.
    expect(blenderLaunch({ ...merged.blender, args: [] })).toEqual({ command: 'uvx', args: ['mcp-for-blender'] })
    // Port falls back to 9877 when unset or invalid.
    expect(blenderPort({ env: {} })).toBe(9877)
    expect(blenderPort({ env: { BLENDER_MCP_PORT: 'abc' } })).toBe(9877)
  })

  it('builds the MCP server configs for both connectors', () => {
    const prefs = defaultNativeConnectors({ LOCALAPPDATA: localAppData })
    // No mcp.bat under LOCALAPPDATA → stdio default falls back to Streamable HTTP.
    expect(robloxServer(prefs.roblox, { LOCALAPPDATA: localAppData })).toMatchObject({
      transport: 'http',
      url: 'http://127.0.0.1:63652/mcp',
      enabled: true
    })
    // With mcp.bat present the default transport is the stdio bridge (cmd.exe, verbatim args).
    const bridgeLocalAppData = join(tempDir, 'bridge local app data')
    mkdirSync(join(bridgeLocalAppData, 'Roblox'), { recursive: true })
    writeFileSync(join(bridgeLocalAppData, 'Roblox', 'mcp.bat'), '@echo off\r\n', 'utf8')
    expect(robloxServer(prefs.roblox, { LOCALAPPDATA: bridgeLocalAppData, ComSpec: process.env.ComSpec })).toEqual({
      id: 'native-roblox-studio',
      name: 'Roblox Studio',
      transport: 'stdio',
      command: process.env.ComSpec?.trim() || 'cmd.exe',
      args: ['/d', '/s', '/c', `"cd /d "${join(bridgeLocalAppData, 'Roblox')}" && .\\mcp.bat"`],
      windowsVerbatimArguments: true,
      enabled: true
    })
    expect(httpRobloxServer(prefs.roblox)).toEqual({
      id: 'native-roblox-studio',
      name: 'Roblox Studio',
      transport: 'http',
      url: 'http://127.0.0.1:63652/mcp',
      enabled: true
    })
    const httpPrefs = { ...prefs.roblox, transport: 'http' as const }
    expect(resolveRobloxTarget(httpPrefs, { LOCALAPPDATA: localAppData })).toMatchObject({
      transport: 'http',
      fellBack: false,
      bridgeFound: false
    })
    expect(resolveRobloxTarget(httpPrefs, { LOCALAPPDATA: bridgeLocalAppData })).toMatchObject({
      transport: 'http',
      fellBack: false,
      bridgeFound: true
    })
    // stdio selected but mcp.bat missing → flagged fallback to Streamable HTTP.
    const missingBridge = resolveRobloxTarget(prefs.roblox, { LOCALAPPDATA: join(tempDir, 'no-roblox') })
    expect(missingBridge).toMatchObject({ transport: 'http', bridgeFound: false, fellBack: true })
    expect(missingBridge.server.url).toBe(DEFAULT_ROBLOX_MCP_URL)
    const server = blenderServer(prefs.blender)
    expect(server).toMatchObject({
      id: 'native-blender',
      name: 'Blender',
      transport: 'stdio',
      command: prefs.blender.command,
      args: [],
      enabled: true
    })
    expect(server.env).toEqual(prefs.blender.env)
  })
})

/* ------------------------- fake MCP servers for tests ------------------------ */

const tempDir = mkdtempSync(join(tmpdir(), 'netty-connector-test-'))
const fakeStdioPath = join(tempDir, 'fake-mcp.cjs')
writeFileSync(
  fakeStdioPath,
  `const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n')
rl.on('line', (line) => {
  if (!line.trim()) return
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.method === 'initialize') {
    send(msg.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-blender', version: '1.30.0' } })
  } else if (msg.method === 'tools/list') {
    send(msg.id, { tools: [
      { name: 'execute_blender_code', description: 'Execute arbitrary Python inside Blender', inputSchema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] }, annotations: { destructiveHint: true } },
      { name: 'get_blendfile_summary_datablocks', description: 'Summarize datablocks', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
      { name: 'render_thumbnail_to_path', description: 'Render a thumbnail', inputSchema: { type: 'object' }, annotations: { destructiveHint: false } }
    ] })
  } else if (msg.method === 'tools/call') {
    send(msg.id, { content: [{ type: 'text', text: 'blender-ok:' + msg.params.name }] })
  }
})
`, 
  'utf8'
)

/**
 * Fragmented stdio server: writes a non-JSON banner plus each JSON response split
 * into three chunks (mid-line, mid-string) to prove newline framing + UTF-8 buffering.
 */
const fakeFragStdioPath = join(tempDir, 'fake-frag-mcp.cjs')
writeFileSync(
  fakeFragStdioPath,
  `const readline = require('node:readline')
process.stdout.write('Blender MCP banner — not json\\n')
const rl = readline.createInterface({ input: process.stdin })
const sendFragmented = (obj) => {
  const text = JSON.stringify(obj) + '\\n'
  const a = Math.floor(text.length / 3)
  const b = Math.floor((text.length * 2) / 3)
  process.stdout.write(text.slice(0, a))
  setTimeout(() => process.stdout.write(text.slice(a, b)), 4)
  setTimeout(() => process.stdout.write(text.slice(b)), 8)
}
rl.on('line', (line) => {
  if (!line.trim()) return
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.method === 'initialize') {
    sendFragmented({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-frag', version: '1.0.0' } } })
  } else if (msg.method === 'tools/list') {
    sendFragmented({ jsonrpc: '2.0', id: msg.id, result: { tools: [
      { name: 'get_studio_state', description: 'Read Studio state — unicode ✓', inputSchema: { type: 'object', properties: { studio_id: { type: 'string' } } } },
      { name: 'list_roblox_studios', description: 'List open Studios', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }
    ] } })
  } else if (msg.method === 'tools/call') {
    sendFragmented({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'frag-ok:' + msg.params.name }] } })
  }
})
`,
  'utf8'
)

/** Crashes after writing stderr, to prove stderr text is surfaced in the client error. */
const fakeFailStdioPath = join(tempDir, 'fake-fail-mcp.cjs')
writeFileSync(
  fakeFailStdioPath,
  `process.stderr.write('boom-stderr-marker: blender add-on bridge refused\\n')
setTimeout(() => process.exit(3), 40)
process.stdin.resume()
`,
  'utf8'
)

let fakeHttp: HttpServer | null = null
let fakeHttpPort = 0
let httpInitCount = 0
let expireOnce = true
const seenHttpHeaders: Array<Record<string, string | string[] | undefined>> = []
const seenHttpRequests: Array<{ headers: Record<string, string | string[] | undefined>; method: string }> = []
const httpCalls: Array<{ name: string; args: Record<string, unknown> }> = []

function ensureFakeHttp(): Promise<number> {
  if (fakeHttp && fakeHttpPort) return Promise.resolve(fakeHttpPort)
  fakeHttp = createHttpServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(chunk as Buffer))
    req.on('end', () => {
      let body: Record<string, unknown> = {}
      try {
        body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
      } catch {
        res.writeHead(400)
        res.end('bad json')
        return
      }
      seenHttpHeaders.push(req.headers)
      seenHttpRequests.push({ headers: req.headers, method: String(body.method ?? '') })
      if (req.method !== 'POST' || req.url !== '/mcp') {
        res.writeHead(404)
        res.end()
        return
      }
      const method = String(body.method ?? '')
      const id = body.id as number | undefined
      if (method === 'initialize') {
        httpInitCount += 1
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': `sess-${httpInitCount}`
        })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'fake-studio', version: '1.0.0' }
            }
          })
        )
        return
      }
      if (id === undefined) {
        res.writeHead(202)
        res.end()
        return
      }
      if (!req.headers['mcp-session-id']) {
        res.writeHead(400)
        res.end('missing session')
        return
      }
      const params = (body.params ?? {}) as { name?: string; arguments?: Record<string, unknown> }
      // Simulate one expired session: the client must re-initialize and retry once.
      if (method === 'tools/call' && params.name === 'expire_me' && expireOnce) {
        expireOnce = false
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('session expired')
        return
      }
      if (method === 'tools/list') {
        // Answer with a request-scoped SSE stream instead of plain JSON.
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        const payload = {
          jsonrpc: '2.0',
          id,
          result: {
            tools: [
              {
                name: 'get_studio_state',
                description: 'Read the open Studio state',
                inputSchema: { type: 'object', properties: { studio_id: { type: 'string' } } },
                annotations: { readOnlyHint: true }
              },
              {
                name: 'upload_image',
                description: 'Upload an image to Roblox (permanent)',
                inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
                annotations: { destructiveHint: true }
              }
            ]
          }
        }
        res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`)
        return
      }
      if (method === 'tools/call') {
        httpCalls.push({ name: String(params.name ?? ''), args: params.arguments ?? {} })
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id,
            result: {
              content: [
                { type: 'text', text: `called ${params.name}` },
                { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' },
                { type: 'image', mimeType: 'text/html', data: 'AAAA' },
                { type: 'resource', resource: { text: 'resource-note' } }
              ]
            }
          })
        )
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: {} }))
    })
  })
  return new Promise((resolvePromise, reject) => {
    fakeHttp!.once('error', reject)
    fakeHttp!.listen(0, '127.0.0.1', () => {
      fakeHttpPort = (fakeHttp!.address() as AddressInfo).port
      resolvePromise(fakeHttpPort)
    })
  })
}

function listenNet(server: NetServer): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolvePromise((server.address() as AddressInfo).port))
  })
}

function closeNet(server: NetServer): Promise<void> {
  return new Promise((resolvePromise) => server.close(() => resolvePromise()))
}

/** Reserve a port, then close it so connections are refused deterministically. */
async function closedPort(): Promise<number> {
  const server = createNetServer()
  const port = await listenNet(server)
  await closeNet(server)
  return port
}

afterAll(async () => {
  disposeMcpPool()
  clearNativeConnectorCache()
  if (fakeHttp) {
    await new Promise<void>((resolvePromise) => fakeHttp!.close(() => resolvePromise()))
  }
  rmSync(tempDir, { recursive: true, force: true })
})

/* ------------------------------ MCP client pool ------------------------------ */

describe('MCP pool, Streamable HTTP/SSE client and timeouts', () => {
  it('initializes, lists tools from SSE, calls tools with safe image blocks, and cleans up stdio children', async () => {
    const server: McpServerConfig = {
      id: 'test-stdio',
      name: 'Fake Blender',
      transport: 'stdio',
      command: process.execPath,
      args: [fakeStdioPath],
      enabled: true
    }
    const tools = await listMcpTools(server)
    expect(tools.map((tool) => tool.name)).toEqual([
      'execute_blender_code',
      'get_blendfile_summary_datablocks',
      'render_thumbnail_to_path'
    ])
    expect(tools[0].annotations).toEqual({ destructiveHint: true })
    expect(tools[0].inputSchema).toMatchObject({ required: ['code'] })
    expect(mcpPoolSize()).toBeGreaterThanOrEqual(1)

    const result = await callMcpTool(server, 'execute_blender_code', { code: 'print(1)' })
    expect(result.text).toBe('blender-ok:execute_blender_code')
    expect(result.images).toEqual([])
    expect(result.isError).toBe(false)

    const before = mcpPoolSize()
    disconnectMcpServer(server)
    expect(mcpPoolSize()).toBe(before - 1)

    // A disconnected server can be reconnected and pooled again.
    expect((await listMcpTools(server)).length).toBe(3)
    disconnectMcpServer(server)
    expect(mcpPoolSize()).toBe(0)
  })

  it('speaks Streamable HTTP with sessions, SSE responses, 404 re-init retry and safe image blocks', async () => {
    const port = await ensureFakeHttp()
    const server: McpServerConfig = {
      id: 'test-http',
      name: 'Roblox Studio',
      transport: 'http',
      url: `http://127.0.0.1:${port}/mcp`,
      enabled: true
    }
    const tools = await listMcpTools(server)
    expect(tools.map((tool) => tool.name)).toEqual(['get_studio_state', 'upload_image'])
    expect(tools[0].annotations).toEqual({ readOnlyHint: true })

    // initialize → notifications/initialized → tools/list all carried the session + protocol headers.
    const listHeaders = [...seenHttpHeaders].reverse().find((headers) => {
      const accept = String(headers.accept ?? '')
      return accept.includes('text/event-stream') && String(headers['mcp-session-id'] ?? '') === 'sess-1'
    })
    expect(listHeaders).toBeDefined()
    expect(String(listHeaders?.['accept'] ?? '')).toContain('application/json')
    expect(String(listHeaders?.['content-type'] ?? '')).toContain('application/json')
    expect(String(listHeaders?.['mcp-protocol-version'] ?? '')).toBe('2025-06-18')
    // Every JSON-RPC request (initialize, notifications/initialized, tools/list) carried the session id.
    const initReq = seenHttpRequests.find((entry) => entry.method === 'initialize')
    const initializedNote = seenHttpRequests.find((entry) => entry.method === 'notifications/initialized')
    expect(String(initReq?.headers['content-type'] ?? '')).toContain('application/json')
    expect(String(initializedNote?.headers['mcp-session-id'] ?? '')).toBe('sess-1')
    expect(String(initializedNote?.headers['accept'] ?? '')).toContain('text/event-stream')

    const result = await callMcpTool(server, 'get_studio_state', { studio_id: 'abc' })
    expect(result.text).toContain('called get_studio_state')
    expect(result.text).toContain('resource-note')
    expect(result.images).toEqual([{ mimeType: 'image/png', data: 'iVBORw0KGgo=' }])
    expect(result.isError).toBe(false)
    expect(httpCalls.at(-1)).toEqual({ name: 'get_studio_state', args: { studio_id: 'abc' } })

    // 404 from the server drops the session, re-initializes once and retries the call.
    const beforeInits = httpInitCount
    const retried = await callMcpTool(server, 'expire_me', {})
    expect(retried.text).toContain('called expire_me')
    expect(httpCalls.at(-1)).toEqual({ name: 'expire_me', args: {} })
    expect(httpInitCount).toBe(beforeInits + 1)
    expect(seenHttpHeaders.some((headers) => String(headers['mcp-session-id'] ?? '') === `sess-${httpInitCount}`)).toBe(true)

    disconnectMcpServer(server)
  })

  it('reports unreachable endpoints fast without throwing from testMcpServer', async () => {
    const port = await closedPort()
    const started = Date.now()
    const result = await testMcpServer({
      id: 'dead-http',
      name: 'Dead',
      transport: 'http',
      url: `http://127.0.0.1:${port}/mcp`,
      enabled: true
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/refused|reach/i)
    expect(Date.now() - started).toBeLessThan(5000)

    const brokenStdio = await testMcpServer({
      id: 'dead-stdio',
      name: 'Dead stdio',
      transport: 'stdio',
      command: join(tempDir, 'does-not-exist.exe'),
      enabled: true
    })
    expect(brokenStdio.ok).toBe(false)
    expect(brokenStdio.error).toBeTruthy()
  }, 15_000)
})

/* --------------------------- connector status runtime ------------------------ */

describe('native connector status, lifecycle and restricted mode', () => {
  const baseEnv = { LOCALAPPDATA: 'C:\\Users\\Someone\\AppData\\Local' }

  it('probes loopback TCP ports accurately', async () => {
    const server = createNetServer()
    const open = await listenNet(server)
    expect(await probeTcpPort(open)).toBe(true)
    await closeNet(server)
    expect(await probeTcpPort(await closedPort())).toBe(false)
    expect(await probeTcpPort(open)).toBe(false)
  })

  it('discovers Roblox Studio tools over HTTP and builds the exact status labels', async () => {
    const httpPort = await ensureFakeHttp()
    const deadPort = await closedPort()
    const prefs: NativeConnectorsSettings = {
      roblox: { enabled: true, transport: 'http', url: `http://127.0.0.1:${httpPort}/mcp`, pack: true },
      blender: { ...defaultBlenderConnector(baseEnv), enabled: false }
    }
    const connected = await getNativeConnectorStatus('roblox-studio', prefs, { refresh: true, restricted: false })
    expect(connected.state).toBe('connected')
    expect(connected.label).toBe('Connected · 2 tools loaded')
    expect(connected.toolCount).toBe(2)
    expect(connected.tools.map((tool) => tool.name)).toEqual(['get_studio_state', 'upload_image'])
    expect(connected.hostPort).toBe(`127.0.0.1:${httpPort}`)
    expect(connected.transport).toBe('http')
    expect(connected.executableFound).toBeUndefined()

    const deadPrefs: NativeConnectorsSettings = {
      ...prefs,
      roblox: { enabled: true, transport: 'http', url: `http://127.0.0.1:${deadPort}/mcp`, pack: true }
    }
    const unreachable = await getNativeConnectorStatus('roblox-studio', deadPrefs, { refresh: true, restricted: false })
    expect(unreachable.state).toBe('unreachable')
    expect(unreachable.label).toBe(`Studio not reachable on 127.0.0.1:${deadPort}`)
    expect(unreachable.hostPort).toBe(`127.0.0.1:${deadPort}`)
    expect(unreachable.error).toBeTruthy()
    expect(unreachable.tools).toEqual([])
    expect(unreachable.detail).toContain('Reconnect / Refresh Tools')

    // Disabled connector never touches the network.
    const disabled = await getNativeConnectorStatus(
      'roblox-studio',
      { ...prefs, roblox: { ...prefs.roblox, enabled: false } },
      { refresh: true, restricted: false }
    )
    expect(disabled.state).toBe('disabled')
    expect(disabled.tools).toEqual([])
  })

  it('reports missing Blender executable with the exact fallback message and never spawns', async () => {
    const missing: NativeConnectorsSettings = {
      roblox: { enabled: false, url: DEFAULT_ROBLOX_MCP_URL, pack: false },
      blender: {
        enabled: true,
        command: join(tempDir, 'missing', 'blender-mcp.exe'),
        args: [],
        env: { BLENDER_MCP_PORT: '9877' },
        pack: true
      }
    }
    const status = await getNativeConnectorStatus('blender', missing, { refresh: true, restricted: false })
    expect(status.state).toBe('missing-executable')
    expect(status.label).toBe('Local executable not found — pick path or switch to uvx mcp-for-blender')
    expect(status.executableFound).toBe(false)
    expect(status.tools).toEqual([])
    expect(status.detail).toContain('uvx mcp-for-blender')
    expect(mcpPoolSize()).toBe(0)
  })

  it('distinguishes MCP ready (port closed) from Connected (port open) for Blender', async () => {
    const closed = await closedPort()
    const prefsFor = (port: number): NativeConnectorsSettings => ({
      roblox: { enabled: false, url: DEFAULT_ROBLOX_MCP_URL, pack: false },
      blender: {
        ...defaultBlenderConnector(baseEnv),
        command: process.execPath,
        args: [fakeStdioPath],
        env: { ...defaultBlenderConnector(baseEnv).env, BLENDER_MCP_PORT: String(port) }
      }
    })

    const waiting = await getNativeConnectorStatus('blender', prefsFor(closed), { refresh: true, restricted: false })
    expect(waiting.state).toBe('waiting')
    expect(waiting.label).toBe(`MCP ready · Blender not listening on port ${closed}`)
    expect(waiting.toolCount).toBe(3)
    expect(waiting.executableFound).toBe(true)
    expect(waiting.port).toBe(closed)
    expect(waiting.tools[0].annotations).toEqual({ destructiveHint: true })
    expect(waiting.detail).toContain('Reconnect / Refresh Tools')

    const bridge = createNetServer()
    const open = await listenNet(bridge)
    try {
      const connected = await getNativeConnectorStatus('blender', prefsFor(open), { refresh: true, restricted: false })
      expect(connected.state).toBe('connected')
      expect(connected.label).toBe('Connected · 3 tools loaded')
      expect(connected.toolCount).toBe(3)
      expect(connected.port).toBe(open)
      expect(connected.detail).toContain(`127.0.0.1:${open}`)
    } finally {
      await closeNet(bridge)
    }

    // Discovery activates Blender only when tools loaded and the connector is enabled.
    const discovery = await discoverNativeConnectors(prefsFor(closed))
    expect(discovery.active).toEqual({ roblox: false, blender: true })
    const blenderEntry = discovery.entries.find((entry) => entry.id === 'blender')
    expect(blenderEntry?.tools).toHaveLength(3)
    expect(blenderEntry?.server.transport).toBe('stdio')
    expect(blenderEntry?.packEnabled).toBe(true)

    disposeMcpPool()
    expect(mcpPoolSize()).toBe(0)
    clearNativeConnectorCache()
  }, 20_000)

  it('reports an honest error when a Blender command cannot start', async () => {
    const broken: NativeConnectorsSettings = {
      roblox: { enabled: false, url: DEFAULT_ROBLOX_MCP_URL, pack: false },
      blender: {
        enabled: true,
        command: join(tempDir, 'no-such-blender-mcp.exe'),
        args: [],
        env: { BLENDER_MCP_PORT: '9877' },
        pack: true
      }
    }
    // isLocalExecutablePath sees .exe and existsSync fails → missing-executable rather than spawning.
    const status = await getNativeConnectorStatus('blender', broken, { refresh: true, restricted: false })
    expect(status.state).toBe('missing-executable')
    expect(status.label).toBe(BLENDER_MISSING_MESSAGE)

    // uvx mode is not treated as a local executable path, so it attempts to spawn and reports the failure.
    const uvx = await getNativeConnectorStatus(
      'blender',
      {
        ...broken,
        blender: { ...broken.blender, command: 'uvx', args: ['mcp-for-blender'] }
      },
      { refresh: true, restricted: false }
    )
    expect(['error', 'connected', 'waiting']).toContain(uvx.state)
    if (uvx.state === 'error') {
      expect(uvx.label).toBe('Blender MCP failed to start')
      expect(uvx.error).toBeTruthy()
    }
    disposeMcpPool()
  }, 20_000)

  it('skips auto-connect under --restricted and refuses Open Blender', async () => {
    const prefs = defaultNativeConnectors(baseEnv)
    const statuses = await getNativeConnectorStatuses(prefs, {}, { restricted: true, env: baseEnv })
    expect(statuses.map((status) => status.id)).toEqual(['roblox-studio', 'blender'])
    for (const status of statuses) {
      expect(status.state).toBe('restricted')
      expect(status.label).toBe('Restricted mode')
      expect(status.tools).toEqual([])
      expect(status.toolCount).toBe(0)
    }
    expect(statuses[0].endpoint).toBe('C:\\Users\\Someone\\AppData\\Local\\Roblox\\mcp.bat')
    expect(statuses[0].transport).toBe('stdio')
    expect(statuses[1].port).toBe(9877)

    const discovery = await discoverNativeConnectors(prefs, { restricted: true })
    expect(discovery.entries).toEqual([])
    expect(discovery.active).toEqual({ roblox: false, blender: false })

    const refreshed = await getNativeConnectorStatus('blender', prefs, { refresh: true, restricted: true })
    expect(refreshed.state).toBe('restricted')
    expect(mcpPoolSize()).toBe(0)

    expect(openBlender(prefs.blender, { restricted: true })).toEqual({
      ok: false,
      error: 'Blender cannot be launched under --restricted.'
    })
    // No BLENDER_PATH → guarded before spawning anything.
    expect(openBlender({ ...prefs.blender, env: { BLENDER_PATH: '' } }, { restricted: false })).toEqual({
      ok: false,
      error: 'Set BLENDER_PATH in the Blender connector settings first.'
    })
    // Missing BLENDER_PATH target → guarded before spawning anything.
    const missingPath = join(tempDir, 'no-blender.exe')
    expect(openBlender({ ...prefs.blender, env: { BLENDER_PATH: missingPath } }, { restricted: false })).toEqual({
      ok: false,
      error: `Blender executable not found at ${missingPath}`
    })
  })
})

describe('stdio framing, stderr surfacing, startup auto-connect and agent registration', () => {
  it('buffers fragmented stdout chunks until newline and ignores non-JSON banner lines', async () => {
    const server: McpServerConfig = {
      id: 'test-frag',
      name: 'Fragmented',
      transport: 'stdio',
      command: process.execPath,
      args: [fakeFragStdioPath],
      enabled: true
    }
    try {
      const tools = await listMcpTools(server)
      expect(tools.map((tool) => tool.name)).toEqual(['get_studio_state', 'list_roblox_studios'])
      expect(tools[0].description).toContain('unicode ✓')
      expect(tools[1].annotations).toEqual({ readOnlyHint: true })
      const result = await callMcpTool(server, 'get_studio_state', { studio_id: 's' })
      expect(result.text).toBe('frag-ok:get_studio_state')
      expect(result.isError).toBe(false)
    } finally {
      disconnectMcpServer(server)
    }
  })

  it('surfaces captured stderr text when a stdio MCP server exits before answering', async () => {
    const server: McpServerConfig = {
      id: 'test-fail',
      name: 'Failing',
      transport: 'stdio',
      command: process.execPath,
      args: [fakeFailStdioPath],
      enabled: true
    }
    await expect(listMcpTools(server)).rejects.toThrow(/boom-stderr-marker/)
    expect(mcpPoolSize()).toBe(0)
  })

  it('keeps the exact 15s connect / 30s tool-call timeout constants', () => {
    expect(MCP_CONNECT_TIMEOUT_MS).toBe(15_000)
    expect(MCP_CALL_TIMEOUT_MS).toBe(30_000)
  })

  it('auto-connects the Roblox stdio bridge through a real mcp.bat under a LOCALAPPDATA path with spaces', async () => {
    if (process.platform !== 'win32') return
    const bridgeRoot = join(tempDir, 'local app data')
    mkdirSync(join(bridgeRoot, 'Roblox'), { recursive: true })
    writeFileSync(
      join(bridgeRoot, 'Roblox', 'mcp.bat'),
      `@echo off\r\n"${process.execPath}" "${fakeStdioPath}" %*\r\n`,
      'utf8'
    )
    const env = { LOCALAPPDATA: bridgeRoot, ComSpec: process.env.ComSpec }
    const prefs: NativeConnectorsSettings = {
      roblox: { enabled: true, transport: 'stdio', url: DEFAULT_ROBLOX_MCP_URL, pack: true },
      blender: { ...defaultBlenderConnector(env), enabled: false }
    }
    try {
      const statuses = await startNativeConnectorAutoConnect(prefs, { restricted: false, env })
      const roblox = statuses.find((status) => status.id === 'roblox-studio')!
      expect(roblox.state).toBe('connected')
      expect(roblox.label).toBe('Connected · 3 tools loaded')
      expect(roblox.transport).toBe('stdio')
      expect(roblox.studioBridgeFound).toBe(true)
      expect(roblox.endpoint).toBe(join(bridgeRoot, 'Roblox', 'mcp.bat'))
      expect(roblox.toolCount).toBe(3)
      expect(mcpPoolSize()).toBeGreaterThanOrEqual(1)

      // The pooled child/server is kept alive after tools/list (no early kill), and the
      // discovered tools register as mcp__roblox-studio__<tool> in Agent mode.
      clearNativeConnectorCache()
      const discovery = await discoverNativeConnectors(prefs, { restricted: false, env })
      expect(discovery.active).toEqual({ roblox: true, blender: false })
      const agentTools = buildNativeAgentTools(discovery.entries, { agentMode: true, restricted: false })
      expect(agentTools.names).toContain('mcp__roblox-studio__execute_blender_code')
      expect(agentTools.packTools.has('mcp__roblox-studio__execute_blender_code')).toBe(true)
      expect(agentTools.packTools.size).toBe(3)
      const def = agentTools.defs.find((entry) => entry.function.name === 'mcp__roblox-studio__execute_blender_code')
      expect(def?.function.parameters).toMatchObject({ required: ['code'] })
      expect(agentTools.map.get('mcp__roblox-studio__execute_blender_code')?.server.transport).toBe('stdio')
      // Chat mode and --restricted register nothing.
      expect(buildNativeAgentTools(discovery.entries, { agentMode: false, restricted: false }).names).toEqual([])
      expect(buildNativeAgentTools(discovery.entries, { agentMode: true, restricted: true }).names).toEqual([])

      // Under --restricted auto-connect is skipped entirely and spawns nothing new.
      const before = mcpPoolSize()
      expect(await startNativeConnectorAutoConnect(prefs, { restricted: true, env })).toEqual([])
      expect(mcpPoolSize()).toBe(before)
    } finally {
      disposeMcpPool()
      clearNativeConnectorCache()
    }
    expect(mcpPoolSize()).toBe(0)
  }, 20_000)
})
