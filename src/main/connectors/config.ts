import { join } from 'node:path'
import type {
  BlenderConnectorPrefs,
  McpServerConfig,
  NativeConnectorsSettings,
  RobloxConnectorPrefs,
  RobloxConnectorTransport
} from '@shared/types'

export const DEFAULT_ROBLOX_MCP_URL = 'http://127.0.0.1:63652/mcp'
export const DEFAULT_ROBLOX_TRANSPORT: RobloxConnectorTransport = 'stdio'
export const DEFAULT_BLENDER_MCP_PORT = 9877
export const BLENDER_MISSING_MESSAGE =
  'Local executable not found — pick path or switch to uvx mcp-for-blender'
export const BLENDER_UVX_COMMAND = 'uvx'
export const BLENDER_UVX_ARGS: readonly string[] = ['mcp-for-blender']

/** LOCALAPPDATA resolved without relying on shell expansion. */
export function localAppDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.LOCALAPPDATA?.trim() || join(env.USERPROFILE?.trim() || '', 'AppData', 'Local')
}

/**
 * Expand %LOCALAPPDATA% / %USERPROFILE% style tokens (and ${VAR}) using real env values
 * so unexpanded placeholders are never handed to spawn().
 */
export function expandPathVars(value: string, env: NodeJS.ProcessEnv = process.env): string {
  let result = String(value ?? '')
  const names = ['LOCALAPPDATA', 'APPDATA', 'USERPROFILE', 'ProgramFiles', 'SystemRoot'] as const
  for (const name of names) {
    const replacement = env[name]
    if (!replacement) continue
    const pattern = new RegExp(`%${name}%|\\$\\{${name}\\}`, 'gi')
    result = result.replace(pattern, replacement)
  }
  return result
}

/**
 * Blender MCP defaults resolve from LOCALAPPDATA so the same code finds the
 * installed tools on any Windows account (no path is written or modified).
 */
export function defaultBlenderToolsRoot(env: NodeJS.ProcessEnv = process.env): string {
  return join(localAppDataDir(env), 'netty-code', 'blender-tools')
}

export function defaultBlenderConnector(env: NodeJS.ProcessEnv = process.env): BlenderConnectorPrefs {
  const root = defaultBlenderToolsRoot(env)
  return {
    enabled: true,
    command: join(root, 'mcp-server-1.0.3', '.venv', 'Scripts', 'blender-mcp.exe'),
    args: [],
    env: {
      BLENDER_MCP_PORT: String(DEFAULT_BLENDER_MCP_PORT),
      BLENDER_PATH: join(root, 'blender-5.2.3', 'blender-5.2.3-windows-x64', 'blender.exe'),
      BLENDER_USER_RESOURCES: join(root, 'user')
    },
    pack: true
  }
}

export function defaultRobloxConnector(): RobloxConnectorPrefs {
  return { enabled: true, transport: DEFAULT_ROBLOX_TRANSPORT, url: DEFAULT_ROBLOX_MCP_URL, pack: true }
}

/** Directory holding Roblox's official mcp.bat stdio bridge. */
export function robloxBridgeDir(env: NodeJS.ProcessEnv = process.env): string {
  return join(localAppDataDir(env), 'Roblox')
}

/** Absolute path of %LOCALAPPDATA%\Roblox\mcp.bat with env vars expanded. */
export function robloxBridgePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(robloxBridgeDir(env), 'mcp.bat')
}

/** Command run inside `cmd.exe /d /s /c` to launch the official Roblox Studio stdio bridge. */
export function robloxStdioCommandLine(robloxDir: string): string {
  return `cd /d "${robloxDir}" && .\\mcp.bat`
}

/**
 * Build the stdio MCP server config for Roblox's official bridge.
 * args are passed with windowsVerbatimArguments so nested quotes survive (`cd /d "<dir>" && .\mcp.bat`).
 */
export function robloxStdioServer(prefs: RobloxConnectorPrefs, env: NodeJS.ProcessEnv = process.env): McpServerConfig {
  const dir = robloxBridgeDir(env)
  return {
    id: 'native-roblox-studio',
    name: 'Roblox Studio',
    transport: 'stdio',
    command: env.ComSpec?.trim() || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${robloxStdioCommandLine(dir)}"`],
    windowsVerbatimArguments: true,
    enabled: prefs.enabled
  }
}

export function defaultNativeConnectors(env: NodeJS.ProcessEnv = process.env): NativeConnectorsSettings {
  return { roblox: defaultRobloxConnector(), blender: defaultBlenderConnector(env) }
}

/** Deep-merge persisted connector preferences over the defaults. */
export function coerceNativeConnectors(
  raw: Partial<NativeConnectorsSettings> | undefined | null,
  env: NodeJS.ProcessEnv = process.env
): NativeConnectorsSettings {
  const defaults = defaultNativeConnectors(env)
  const input = raw && typeof raw === 'object' ? raw : undefined
  const robloxInput = input?.roblox && typeof input.roblox === 'object' ? input.roblox : undefined
  const blenderInput = input?.blender && typeof input.blender === 'object' ? input.blender : undefined
  const url =
    typeof robloxInput?.url === 'string' && /^https?:\/\//i.test(robloxInput.url.trim())
      ? robloxInput.url.trim()
      : defaults.roblox.url
  // Migrate old settings: no transport key + the default URL → official stdio bridge;
  // no transport key + a custom URL → keep the user's explicit Streamable HTTP endpoint.
  const transport: RobloxConnectorTransport =
    robloxInput?.transport === 'http' || robloxInput?.transport === 'stdio'
      ? robloxInput.transport
      : url !== DEFAULT_ROBLOX_MCP_URL
        ? 'http'
        : 'stdio'
  const rawCommand =
    typeof blenderInput?.command === 'string' && blenderInput.command.trim()
      ? blenderInput.command.trim()
      : defaults.blender.command
  const command = expandPathVars(rawCommand, env)
  const args = Array.isArray(blenderInput?.args)
    ? blenderInput.args.filter((item): item is string => typeof item === 'string').slice(0, 20)
    : defaults.blender.args
  const envInput =
    blenderInput?.env && typeof blenderInput.env === 'object'
      ? Object.fromEntries(
          Object.entries(blenderInput.env)
            .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[0].trim().length > 0)
            .map(([key, value]) => [key, expandPathVars(value, env)])
        )
      : {}
  return {
    roblox: {
      enabled: typeof robloxInput?.enabled === 'boolean' ? robloxInput.enabled : defaults.roblox.enabled,
      transport,
      url,
      pack: typeof robloxInput?.pack === 'boolean' ? robloxInput.pack : defaults.roblox.pack
    },
    blender: {
      enabled: typeof blenderInput?.enabled === 'boolean' ? blenderInput.enabled : defaults.blender.enabled,
      command,
      args,
      env: { ...defaults.blender.env, ...envInput },
      pack: typeof blenderInput?.pack === 'boolean' ? blenderInput.pack : defaults.blender.pack
    }
  }
}

/** TCP port of the Blender add-on bridge (BLENDER_MCP_PORT, default 9877). */
export function blenderPort(prefs: Pick<BlenderConnectorPrefs, 'env'>): number {
  const raw = prefs.env?.BLENDER_MCP_PORT ?? ''
  const parsed = Number.parseInt(String(raw).trim(), 10)
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : DEFAULT_BLENDER_MCP_PORT
}

export function blenderEnvValue(prefs: Pick<BlenderConnectorPrefs, 'env'>, key: string): string {
  const value = prefs.env?.[key]
  return typeof value === 'string' ? value.trim() : ''
}

/** True when the configured Blender MCP command is a local executable path (not a PATH tool like uvx). */
export function isLocalExecutablePath(command: string): boolean {
  const value = command.trim()
  return /\.exe$/i.test(value) || /[\\/]/.test(value)
}

export function isUvxMode(prefs: Pick<BlenderConnectorPrefs, 'command'>): boolean {
  return prefs.command.trim().toLowerCase() === BLENDER_UVX_COMMAND
}
