import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { connect as netConnect } from 'node:net'
import { dirname } from 'node:path'
import type {
  BlenderConnectorPrefs,
  ConnectorStatusQuery,
  McpConnectorStatus,
  McpServerConfig,
  McpToolInfo,
  NativeConnectorId,
  NativeConnectorsSettings,
  OpenBlenderResult,
  RobloxConnectorPrefs,
  RobloxConnectorTransport
} from '@shared/types'
import { disconnectMcpServer, listMcpTools } from '../mcp'
import { isRestricted } from '../security/restricted'
import {
  BLENDER_MISSING_MESSAGE,
  BLENDER_UVX_ARGS,
  BLENDER_UVX_COMMAND,
  blenderEnvValue,
  blenderPort,
  coerceNativeConnectors,
  isLocalExecutablePath,
  isUvxMode,
  robloxBridgeDir,
  robloxBridgePath,
  robloxStdioCommandLine,
  robloxStdioServer
} from './config'

const STATUS_CACHE_MS = 3_000

interface StatusOptions {
  /** Explicit reconnect/refresh: drop any pooled child/session and connect again. */
  refresh?: boolean
  /** Override restricted mode in tests. */
  restricted?: boolean
  /** Override environment used to locate mcp.bat / Blender defaults (tests). */
  env?: NodeJS.ProcessEnv
}

interface CacheEntry {
  status: McpConnectorStatus
  at: number
}

const cache = new Map<NativeConnectorId, CacheEntry>()
/** Last stdio/HTTP server config dialed per connector, so a refresh can drop a superseded child/session. */
const lastServers = new Map<NativeConnectorId, McpServerConfig>()

/** Extract host:port for the connection badge text. */
export function hostPortOf(url: string): string {
  try {
    const parsed = new URL(url)
    const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80')
    return `${parsed.hostname}:${port}`
  } catch {
    return '127.0.0.1:63652'
  }
}

export function httpRobloxServer(prefs: RobloxConnectorPrefs): McpServerConfig {
  return {
    id: 'native-roblox-studio',
    name: 'Roblox Studio',
    transport: 'http',
    url: prefs.url,
    enabled: prefs.enabled
  }
}

export interface RobloxTarget {
  server: McpServerConfig
  transport: RobloxConnectorTransport
  bridgePath: string
  bridgeFound: boolean
  /** User kept the default stdio bridge but mcp.bat is missing, so we fall back to Streamable HTTP. */
  fellBack: boolean
}

/**
 * Resolve the Roblox Studio transport:
 * - 'stdio' (default): the official %LOCALAPPDATA%\Roblox\mcp.bat bridge when it exists.
 * - 'http': the editable Streamable HTTP URL.
 * When stdio is selected but mcp.bat is missing, fall back to the HTTP URL and flag it.
 */
export function resolveRobloxTarget(
  prefs: RobloxConnectorPrefs,
  env: NodeJS.ProcessEnv = process.env
): RobloxTarget {
  const bridgePath = robloxBridgePath(env)
  const bridgeFound = existsSync(bridgePath)
  if (prefs.transport === 'http') {
    return { server: httpRobloxServer(prefs), transport: 'http', bridgePath, bridgeFound, fellBack: false }
  }
  if (bridgeFound) {
    return { server: robloxStdioServer(prefs, env), transport: 'stdio', bridgePath, bridgeFound, fellBack: false }
  }
  return { server: httpRobloxServer(prefs), transport: 'http', bridgePath, bridgeFound, fellBack: true }
}

export function robloxServer(prefs: RobloxConnectorPrefs, env: NodeJS.ProcessEnv = process.env): McpServerConfig {
  return resolveRobloxTarget(prefs, env).server
}

export function blenderLaunch(prefs: BlenderConnectorPrefs): { command: string; args: string[] } {
  if (isUvxMode(prefs)) {
    return {
      command: BLENDER_UVX_COMMAND,
      args: prefs.args.length ? prefs.args : [...BLENDER_UVX_ARGS]
    }
  }
  return { command: prefs.command.trim(), args: [...prefs.args] }
}

export function blenderServer(prefs: BlenderConnectorPrefs): McpServerConfig {
  const launch = blenderLaunch(prefs)
  return {
    id: 'native-blender',
    name: 'Blender',
    transport: 'stdio',
    command: launch.command,
    args: launch.args,
    env: { ...prefs.env },
    enabled: prefs.enabled
  }
}

/** Probe a loopback TCP port (Blender add-on bridge); resolves false on refusal/timeout. */
export function probeTcpPort(port: number, host = '127.0.0.1', timeoutMs = 800): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const done = (value: boolean): void => {
      if (settled) return
      settled = true
      try {
        socket.destroy()
      } catch {
        // already closed
      }
      resolve(value)
    }
    const socket = netConnect({ host, port })
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

function baseStatus(id: NativeConnectorId, name: string, enabled: boolean, packEnabled: boolean): McpConnectorStatus {
  return {
    id,
    name,
    enabled,
    packEnabled,
    state: 'disabled',
    label: 'Disabled',
    tools: [],
    toolCount: 0,
    lastCheckedAt: new Date().toISOString()
  }
}

function sameServer(a: McpServerConfig, b: McpServerConfig): boolean {
  return (
    a.transport === b.transport &&
    a.command === b.command &&
    (a.args ?? []).join('\u0000') === (b.args ?? []).join('\u0000') &&
    a.url === b.url &&
    a.cwd === b.cwd &&
    a.windowsVerbatimArguments === b.windowsVerbatimArguments
  )
}

/** Drop the previously pooled server for this connector (plus the current one on explicit refresh). */
function disconnectConnector(id: NativeConnectorId, current: McpServerConfig, refresh: boolean): void {
  const previous = lastServers.get(id)
  if (previous && !sameServer(previous, current)) disconnectMcpServer(previous)
  if (refresh) disconnectMcpServer(current)
  lastServers.set(id, current)
}

async function buildRobloxStatus(
  prefs: RobloxConnectorPrefs,
  refresh: boolean,
  env: NodeJS.ProcessEnv = process.env
): Promise<McpConnectorStatus> {
  const hostPort = hostPortOf(prefs.url)
  const status = baseStatus('roblox-studio', 'Roblox Studio', prefs.enabled, prefs.pack)
  const target = resolveRobloxTarget(prefs, env)
  status.transport = target.transport
  status.studioBridgeFound = target.bridgeFound
  status.hostPort = hostPort
  status.endpoint = target.transport === 'stdio' ? target.bridgePath : prefs.url
  const server = target.server
  if (!prefs.enabled) {
    // Disabling drops any pooled child/session left over from auto-connect.
    disconnectConnector('roblox-studio', server, true)
    status.state = 'disabled'
    status.label = 'Disabled'
    status.detail = 'Enable Roblox Studio to load its MCP tools in Agent mode.'
    return status
  }
  disconnectConnector('roblox-studio', server, refresh)
  try {
    const tools = await listMcpTools(server)
    status.state = 'connected'
    status.label = `Connected · ${tools.length} tool${tools.length === 1 ? '' : 's'} loaded`
    status.tools = tools
    status.toolCount = tools.length
    if (target.transport === 'stdio') {
      status.detail = target.fellBack
        ? `mcp.bat not found at ${target.bridgePath}; connected over Streamable HTTP ${hostPort}.`
        : 'Official Roblox Studio stdio bridge (mcp.bat). Studio MCP enabled? Roblox Studio must be open with Studio as MCP server enabled for tool calls.'
    } else {
      status.detail = `Streamable HTTP ${hostPort} — initialize → notifications/initialized → tools/list.`
    }
  } catch (error) {
    status.state = 'unreachable'
    status.label =
      target.transport === 'stdio'
        ? 'Studio MCP bridge failed — is Studio MCP enabled?'
        : `Studio not reachable on ${hostPort}`
    status.error = error instanceof Error ? error.message : String(error)
    status.detail = target.fellBack
      ? `mcp.bat not found at ${target.bridgePath}. Enable Studio as MCP server in Roblox Studio, or switch to Streamable HTTP with a custom URL, then click Reconnect / Refresh Tools.`
      : target.transport === 'stdio'
        ? 'Check that Roblox Studio is updated (mcp.bat / StudioMCP.exe) and click Reconnect / Refresh Tools.'
        : 'Open Roblox Studio and enable its Studio MCP server (or switch to the official stdio bridge), then click Reconnect / Refresh Tools.'
  }
  status.lastCheckedAt = new Date().toISOString()
  return status
}

async function buildBlenderStatus(prefs: BlenderConnectorPrefs, refresh: boolean): Promise<McpConnectorStatus> {
  const port = blenderPort(prefs)
  const launch = blenderLaunch(prefs)
  const status = baseStatus('blender', 'Blender', prefs.enabled, prefs.pack)
  status.endpoint = [launch.command, ...launch.args].join(' ').trim()
  status.port = port
  const server = blenderServer(prefs)
  if (!prefs.enabled) {
    disconnectConnector('blender', server, true)
    status.state = 'disabled'
    status.label = 'Disabled'
    status.detail = 'Enable Blender to load its MCP tools in Agent mode.'
    return status
  }
  const localPath = !isUvxMode(prefs) && isLocalExecutablePath(prefs.command)
  if (localPath && !existsSync(prefs.command)) {
    disconnectConnector('blender', server, true)
    status.state = 'missing-executable'
    status.executableFound = false
    status.label = BLENDER_MISSING_MESSAGE
    status.detail = 'Pick the blender-mcp executable, or switch to uvx mcp-for-blender.'
    status.lastCheckedAt = new Date().toISOString()
    return status
  }
  status.executableFound = true
  disconnectConnector('blender', server, refresh)
  try {
    const tools = await listMcpTools(server)
    const listening = await probeTcpPort(port)
    status.tools = tools
    status.toolCount = tools.length
    if (listening) {
      status.state = 'connected'
      status.label = `Connected · ${tools.length} tool${tools.length === 1 ? '' : 's'} loaded`
      status.detail = `Blender add-on bridge is listening on 127.0.0.1:${port}.`
    } else {
      status.state = 'waiting'
      status.label = `MCP ready · Blender not listening on port ${port}`
      status.detail = `Open Blender with the MCP add-on on port ${port}, then click Reconnect / Refresh Tools.`
    }
  } catch (error) {
    status.state = 'error'
    status.label = 'Blender MCP failed to start'
    status.error = error instanceof Error ? error.message : String(error)
    status.detail = 'Check the executable path and environment, then click Reconnect / Refresh Tools.'
  }
  status.lastCheckedAt = new Date().toISOString()
  return status
}

function restrictedStatuses(prefs: NativeConnectorsSettings, env: NodeJS.ProcessEnv = process.env): McpConnectorStatus[] {
  const robloxTransport: RobloxConnectorTransport = prefs.roblox.transport === 'http' ? 'http' : 'stdio'
  return [
    {
      ...baseStatus('roblox-studio', 'Roblox Studio', prefs.roblox.enabled, prefs.roblox.pack),
      state: 'restricted',
      label: 'Restricted mode',
      detail: 'MCP connectors are disabled under --restricted.',
      endpoint: robloxTransport === 'stdio' ? robloxBridgePath(env) : prefs.roblox.url,
      transport: robloxTransport,
      hostPort: hostPortOf(prefs.roblox.url)
    },
    {
      ...baseStatus('blender', 'Blender', prefs.blender.enabled, prefs.blender.pack),
      state: 'restricted',
      label: 'Restricted mode',
      detail: 'MCP connectors are disabled under --restricted.',
      endpoint: [prefs.blender.command, ...prefs.blender.args].join(' ').trim(),
      port: blenderPort(prefs.blender)
    }
  ]
}

async function computeStatus(
  id: NativeConnectorId,
  prefs: NativeConnectorsSettings,
  refresh: boolean,
  restricted: boolean,
  env: NodeJS.ProcessEnv = process.env
): Promise<McpConnectorStatus> {
  if (restricted) {
    return restrictedStatuses(prefs, env).find((status) => status.id === id)!
  }
  const status =
    id === 'roblox-studio'
      ? await buildRobloxStatus(prefs.roblox, refresh, env)
      : await buildBlenderStatus(prefs.blender, refresh)
  cache.set(id, { status, at: Date.now() })
  return status
}

export async function getNativeConnectorStatus(
  id: NativeConnectorId,
  prefs: NativeConnectorsSettings,
  options: StatusOptions = {}
): Promise<McpConnectorStatus> {
  const effective = coerceNativeConnectors(prefs, options.env)
  const restricted = options.restricted ?? isRestricted()
  if (restricted) return computeStatus(id, effective, false, true, options.env)
  const cached = cache.get(id)
  if (!options.refresh && cached && Date.now() - cached.at < STATUS_CACHE_MS) {
    return {
      ...cached.status,
      enabled: id === 'roblox-studio' ? effective.roblox.enabled : effective.blender.enabled,
      packEnabled: id === 'roblox-studio' ? effective.roblox.pack : effective.blender.pack
    }
  }
  return computeStatus(id, effective, Boolean(options.refresh), false, options.env)
}

export async function getNativeConnectorStatuses(
  prefs: NativeConnectorsSettings,
  query: ConnectorStatusQuery = {},
  options: StatusOptions = {}
): Promise<McpConnectorStatus[]> {
  const effective = coerceNativeConnectors(prefs, options.env)
  const restricted = options.restricted ?? isRestricted()
  const ids: NativeConnectorId[] = query.id ? [query.id] : ['roblox-studio', 'blender']
  if (restricted) return restrictedStatuses(effective, options.env).filter((status) => ids.includes(status.id))
  const refresh = Boolean(query.refresh || options.refresh)
  return Promise.all(
    ids.map(async (id) => {
      const result = await getNativeConnectorStatus(id, effective, {
        refresh,
        restricted: false,
        ...(options.env ? { env: options.env } : {})
      })
      return result
    })
  )
}

/**
 * Reconnect / Refresh Tools: always forces a fresh connection attempt and
 * returns the full status (tools list included).
 */
export async function reconnectNativeConnector(
  id: NativeConnectorId,
  prefs: NativeConnectorsSettings,
  options: StatusOptions = {}
): Promise<McpConnectorStatus> {
  return getNativeConnectorStatus(id, prefs, { refresh: true, restricted: options.restricted, ...(options.env ? { env: options.env } : {}) })
}

/**
 * Auto-connect enabled native connectors once at app startup (skipped under --restricted).
 * Keeps the pooled MCP children + discovered tools alive in main memory until quit/disconnect.
 */
export async function startNativeConnectorAutoConnect(
  prefs: NativeConnectorsSettings,
  options: StatusOptions = {}
): Promise<McpConnectorStatus[]> {
  const restricted = options.restricted ?? isRestricted()
  if (restricted) return []
  try {
    return await getNativeConnectorStatuses(coerceNativeConnectors(prefs, options.env), {}, { restricted: false, env: options.env })
  } catch {
    return []
  }
}

export interface NativeDiscoveryEntry {
  id: NativeConnectorId
  name: string
  server: McpServerConfig
  tools: McpToolInfo[]
  packEnabled: boolean
  active: boolean
}

export interface NativeDiscoveryResult {
  statuses: McpConnectorStatus[]
  entries: NativeDiscoveryEntry[]
  active: { roblox: boolean; blender: boolean }
}

/**
 * Connect on demand for an Agent turn: enabled native connectors only. Never
 * runs in a polling loop — one attempt per turn or explicit UI refresh.
 */
export async function discoverNativeConnectors(
  prefs: NativeConnectorsSettings,
  options: StatusOptions = {}
): Promise<NativeDiscoveryResult> {
  const effective = coerceNativeConnectors(prefs, options.env)
  const restricted = options.restricted ?? isRestricted()
  if (restricted) {
    return { statuses: restrictedStatuses(effective, options.env), entries: [], active: { roblox: false, blender: false } }
  }
  const statuses = await getNativeConnectorStatuses(effective, {}, { restricted: false, env: options.env })
  const entries: NativeDiscoveryEntry[] = []
  for (const status of statuses) {
    if (!status.enabled || status.tools.length === 0) continue
    if (status.state !== 'connected' && status.state !== 'waiting') continue
    const server =
      status.id === 'roblox-studio' ? robloxServer(effective.roblox, options.env) : blenderServer(effective.blender)
    entries.push({
      id: status.id,
      name: status.name,
      server,
      tools: status.tools,
      packEnabled: status.packEnabled,
      active: true
    })
  }
  return {
    statuses,
    entries,
    active: {
      roblox: entries.some((entry) => entry.id === 'roblox-studio'),
      blender: entries.some((entry) => entry.id === 'blender')
    }
  }
}

/** Spawn Blender detached with BLENDER_USER_RESOURCES, only when the user clicks "Open Blender". */
export function openBlender(prefs: BlenderConnectorPrefs, options: { restricted?: boolean } = {}): OpenBlenderResult {
  if (options.restricted ?? isRestricted()) {
    return { ok: false, error: 'Blender cannot be launched under --restricted.' }
  }
  const effective = coerceNativeConnectors({ roblox: { enabled: false, transport: 'http', url: '', pack: false }, blender: prefs }).blender
  const blenderPath = blenderEnvValue(effective, 'BLENDER_PATH')
  if (!blenderPath) return { ok: false, error: 'Set BLENDER_PATH in the Blender connector settings first.' }
  if (!existsSync(blenderPath)) return { ok: false, error: `Blender executable not found at ${blenderPath}` }
  try {
    const child = spawn(blenderPath, [], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      cwd: dirname(blenderPath),
      env: {
        ...process.env,
        BLENDER_USER_RESOURCES: blenderEnvValue(effective, 'BLENDER_USER_RESOURCES'),
        BLENDER_MCP_PORT: String(blenderPort(effective))
      }
    })
    child.on('error', () => undefined)
    child.unref()
    return { ok: true, ...(typeof child.pid === 'number' ? { pid: child.pid } : {}) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

/** Test hook: clear cached statuses (does not kill pooled processes). */
export function clearNativeConnectorCache(): void {
  cache.clear()
  lastServers.clear()
}

/** Path of the official Roblox stdio bridge directory for diagnostics. */
export function robloxBridgeDirFor(env: NodeJS.ProcessEnv = process.env): string {
  return robloxBridgeDir(env)
}

export { robloxStdioCommandLine }
