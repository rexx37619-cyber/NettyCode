import { app, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join } from 'node:path'
import type { TerminalCreateResult } from '@shared/types'

interface PtyDisposable {
  dispose(): void
}

interface PtyProcess {
  pid: number
  onData(listener: (data: string) => void): PtyDisposable
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): PtyDisposable
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
}

interface NodePtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      name?: string
      cols: number
      rows: number
      cwd: string
      env: Record<string, string>
      useConpty?: boolean
      windowsHide?: boolean
    }
  ): PtyProcess
}

interface TerminalSession {
  id: string
  owner: WebContents
  process: PtyProcess
  shell: string
}

let cached: { module: NodePtyModule | null; error: string | null } | null = null
const sessions = new Map<string, TerminalSession>()

/**
 * node-pty is an optional native dependency loaded lazily so a missing or
 * ABI-mismatched binary can never crash the app: the renderer shows a clean
 * fallback banner with the exact error instead.
 * Loading goes through createRequire(app path) rather than a bundled `require`
 * so the native module is never inlined into out/main.
 */
export function loadNodePty(): { module: NodePtyModule | null; error: string | null } {
  if (cached) return cached
  try {
    const req = createRequire(join(app.getAppPath(), 'package.json'))
    const mod = req('node-pty') as NodePtyModule
    if (!mod || typeof mod.spawn !== 'function') throw new Error('node-pty did not export spawn()')
    cached = { module: mod, error: null }
  } catch (error) {
    cached = {
      module: null,
      error: error instanceof Error ? error.message : String(error)
    }
  }
  return cached
}

/** Default shell: Windows PowerShell (pwsh 7 when installed), login shell elsewhere. */
export function resolveShell(): { file: string; args: string[]; label: string } {
  if (process.platform === 'win32') {
    const pwsh = join(process.env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')
    if (existsSync(pwsh)) return { file: pwsh, args: ['-NoLogo'], label: 'PowerShell 7' }
    return { file: 'powershell.exe', args: ['-NoLogo'], label: 'Windows PowerShell' }
  }
  const shell = process.env.SHELL || '/bin/bash'
  return { file: shell, args: ['-l'], label: basename(shell) }
}

const ENV_KEYS = [
  'PATH',
  'Path',
  'SystemRoot',
  'SYSTEMROOT',
  'windir',
  'ComSpec',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
  'USERNAME',
  'USER',
  'PROGRAMFILES',
  'ProgramFiles',
  'PROGRAMFILES(X86)',
  'ProgramFiles(x86)',
  'PROGRAMDATA',
  'ProgramData',
  'PSModulePath',
  'SHELL',
  'LANG',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS'
]

/**
 * Whitelisted environment for the PTY. Provider API keys, Puter tokens and any
 * other secrets present in the Electron main process env are NOT forwarded.
 */
function sanitizedEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of ENV_KEYS) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  env.TERM = 'xterm-256color'
  env.COLORTERM = 'truecolor'
  return env
}

export function createTerminal(
  owner: WebContents,
  cwdInput: string | null,
  cols: number,
  rows: number
): TerminalCreateResult {
  const { module, error } = loadNodePty()
  const cwd = cwdInput && existsSync(cwdInput) ? cwdInput : app.getPath('home')
  const { file, args, label } = resolveShell()
  if (!module) {
    return { available: false, shell: label, cwd, error: error ?? 'node-pty is unavailable.' }
  }
  try {
    const process_ = module.spawn(file, args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: sanitizedEnv(),
      useConpty: process.platform === 'win32',
      windowsHide: true
    })
    const id = randomUUID()
    sessions.set(id, { id, owner, process: process_, shell: label })
    process_.onData((data) => {
      if (!owner.isDestroyed()) owner.send('netty:event', { type: 'terminal:data', id, data })
    })
    process_.onExit(({ exitCode }) => {
      sessions.delete(id)
      if (!owner.isDestroyed()) owner.send('netty:event', { type: 'terminal:exit', id, exitCode })
    })
    return { available: true, id, shell: label, cwd }
  } catch (spawnError) {
    return {
      available: false,
      shell: label,
      cwd,
      error: spawnError instanceof Error ? spawnError.message : String(spawnError)
    }
  }
}

function owns(session: TerminalSession | undefined, ownerId: number): session is TerminalSession {
  return Boolean(session && session.owner.id === ownerId)
}

export function writeTerminal(ownerId: number, id: string, data: string): void {
  const session = sessions.get(id)
  if (!owns(session, ownerId)) return
  try {
    session.process.write(data)
  } catch {
    // Process may have just exited.
  }
}

export function resizeTerminal(ownerId: number, id: string, cols: number, rows: number): void {
  const session = sessions.get(id)
  if (!owns(session, ownerId)) return
  try {
    session.process.resize(cols, rows)
  } catch {
    // Ignore resize races during teardown.
  }
}

export function disposeTerminal(id: string, ownerId?: number): void {
  const session = sessions.get(id)
  if (!session) return
  if (ownerId !== undefined && session.owner.id !== ownerId) return
  sessions.delete(id)
  try {
    session.process.kill()
  } catch {
    // Already gone.
  }
}

export function disposeAllTerminals(): void {
  for (const id of [...sessions.keys()]) disposeTerminal(id)
}

export function terminalCount(): number {
  return sessions.size
}