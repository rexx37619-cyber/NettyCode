import { spawn, type ChildProcess } from 'node:child_process'
import { cpus, platform, release, totalmem, arch } from 'node:os'
import { basename } from 'node:path'
import { z } from 'zod'
import { clampText, fail, gateShell, ok, requireRoot, runExec, runShell } from './shared'
import { defineTool, type ToolDefinition, type ToolResult } from './types'

interface BackgroundProcess {
  id: string
  label: string
  command: string
  child: ChildProcess
  output: string
  startedAt: string
  exitCode: number | null
  status: 'running' | 'exited'
  errorMessage?: string
}

const background = new Map<string, BackgroundProcess>()
let bgCounter = 0
const BG_OUTPUT_CAP = 60_000

function killProcess(child: ChildProcess): void {
  if (child.pid === undefined) return
  if (platform() === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
}

/** Stop every background process started by Netty (called on app quit). */
export function stopAllBackgroundProcesses(): void {
  for (const entry of background.values()) {
    if (entry.status === 'running') killProcess(entry.child)
  }
  background.clear()
}

function snapshot(entry: BackgroundProcess): Record<string, unknown> {
  return {
    id: entry.id,
    label: entry.label,
    command: entry.command,
    status: entry.status,
    exitCode: entry.exitCode,
    pid: entry.child.pid ?? null,
    startedAt: entry.startedAt,
    outputChars: entry.output.length
  }
}

const runShellCommandTool = defineTool(
  z.object({ command: z.string().min(1), timeout_seconds: z.number().int().min(1).max(300).optional() }),
  {
    id: 'run_shell_command',
    name: 'run_shell_command',
    category: 'Shell, Process & Environment',
    permission: 'exec',
    core: true,
    description: 'Run a shell command in the workspace (PowerShell on Windows, /bin/sh elsewhere). Approval-gated, destructive commands always ask in Auto, blocked in Plan and under --restricted.',
    handler: async (args, ctx): Promise<ToolResult> => {
      const root = requireRoot(ctx)
      const gate = await gateShell(ctx, args.command, { note: `Runs in the open workspace. Timeout: ${args.timeout_seconds ?? 30}s.` })
      if (!gate.allowed) return gate.result!
      const result = await runShell(args.command, root, (args.timeout_seconds ?? 30) * 1000, ctx.signal)
      if (ctx.signal.aborted) throw new Error('aborted')
      const content = `Exit code: ${result.exitCode ?? 'none'}${result.timedOut ? ' (timed out)' : ''}\n${result.output.slice(0, 24_000) || '(no output)'}`
      return ok(`$ ${args.command.slice(0, 70)} → ${result.exitCode ?? '?'}`, content, { exitCode: result.exitCode, timedOut: result.timedOut })
    }
  }
)

const runBackgroundTool = defineTool(z.object({ command: z.string().min(1).max(2000), label: z.string().max(60).optional() }), {
  id: 'run_background_process',
  name: 'run_background_process',
  category: 'Shell, Process & Environment',
  permission: 'exec',
  description: 'Start a long-running command (dev server, watcher) in the background; returns a process id for process_logs / process_status / process_stop. Approval-gated.',
  handler: async (args, ctx): Promise<ToolResult> => {
    const root = requireRoot(ctx)
    if (background.size >= 12) {
      return fail('too_many_processes', '12 background processes are already tracked.', 'Stop one with process_stop first.')
    }
    const gate = await gateShell(ctx, args.command, { title: 'Run background process', note: `Starts "${args.command.slice(0, 140)}" in the background; use process_logs / process_stop with the returned id.` })
    if (!gate.allowed) return gate.result!
    const isWindows = platform() === 'win32'
    const child = isWindows
      ? spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', args.command], { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn('/bin/sh', ['-c', args.command], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    bgCounter += 1
    const id = `bg-${bgCounter}`
    const entry: BackgroundProcess = {
      id,
      label: args.label?.trim() || args.command.slice(0, 40),
      command: args.command,
      child,
      output: '',
      startedAt: new Date().toISOString(),
      exitCode: null,
      status: 'running'
    }
    const append = (chunk: Buffer): void => {
      if (entry.output.length < BG_OUTPUT_CAP) entry.output += chunk.toString('utf8').slice(0, BG_OUTPUT_CAP - entry.output.length)
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    child.on('close', (code) => {
      entry.exitCode = code
      entry.status = 'exited'
      if (entry.output.length < BG_OUTPUT_CAP) entry.output += `\n[process exited with code ${code ?? 'none'}]\n`
    })
    child.on('error', (error) => {
      entry.status = 'exited'
      entry.errorMessage = error.message
      if (entry.output.length < BG_OUTPUT_CAP) entry.output += `\n[failed to start: ${error.message}]\n`
    })
    background.set(id, entry)
    return ok(`Started background process ${id}`, `Started ${id} (${entry.label}). pid=${child.pid ?? 'n/a'}. Use process_logs, process_status or process_stop with id "${id}".`, snapshot(entry))
  }
})

const processStatusTool = defineTool(z.object({ id: z.string().max(20).optional() }), {
  id: 'process_status',
  name: 'process_status',
  category: 'Shell, Process & Environment',
  permission: 'meta',
  description: 'Report status of background processes started by Netty (all, or one by id).',
  handler: async (args): Promise<ToolResult> => {
    if (args.id) {
      const entry = background.get(args.id)
      if (!entry) return fail('not_found', `No background process with id ${args.id}.`)
      return ok(`${entry.id}: ${entry.status}`, JSON.stringify(snapshot(entry), null, 2), snapshot(entry))
    }
    const rows = [...background.values()].map(snapshot)
    return ok(`Background processes (${rows.length})`, rows.length ? JSON.stringify(rows, null, 2) : 'No background processes have been started.', { processes: rows })
  }
})

const processLogsTool = defineTool(z.object({ id: z.string().min(1).max(20), tail: z.number().int().min(200).max(24_000).optional() }), {
  id: 'process_logs',
  name: 'process_logs',
  category: 'Shell, Process & Environment',
  permission: 'meta',
  description: 'Return the most recent captured output of a background process (tail characters, default 6000).',
  handler: async (args): Promise<ToolResult> => {
    const entry = background.get(args.id)
    if (!entry) return fail('not_found', `No background process with id ${args.id}.`, 'Call process_status to list tracked processes.')
    const tail = args.tail ?? 6000
    const text = entry.output.length > tail ? `…${entry.output.slice(-tail)}` : entry.output
    return ok(`${entry.id} logs (${entry.output.length} chars)`, `${entry.id} · ${entry.label} · ${entry.status}\n${text || '(no output yet)'}`, { id: entry.id, status: entry.status, exitCode: entry.exitCode })
  }
})

const processStopTool = defineTool(z.object({ id: z.string().min(1).max(20) }), {
  id: 'process_stop',
  name: 'process_stop',
  category: 'Shell, Process & Environment',
  permission: 'exec',
  description: 'Stop a background process started by Netty (kills its process tree). Safe: only affects processes Netty itself started.',
  handler: async (args): Promise<ToolResult> => {
    const entry = background.get(args.id)
    if (!entry) return fail('not_found', `No background process with id ${args.id}.`)
    if (entry.status === 'running') killProcess(entry.child)
    return ok(`Stopped ${entry.id}`, `Sent a stop signal to ${entry.id} (${entry.label}).`, snapshot(entry))
  }
})

const CLI_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/

const checkCliTool = defineTool(z.object({ names: z.array(z.string().regex(CLI_NAME)).min(1).max(10) }), {
  id: 'check_cli_tool',
  name: 'check_cli_tool',
  category: 'Shell, Process & Environment',
  permission: 'read',
  description: 'Check whether CLI tools are installed and their versions (e.g. git, node, npm, python, gh, uv, docker, blender, unity).',
  handler: async (args, ctx): Promise<ToolResult> => {
    const cwd = ctx.root ?? process.cwd()
    const finder = platform() === 'win32' ? 'where' : 'which'
    const lines: string[] = []
    const results: { name: string; found: boolean; path?: string; version?: string }[] = []
    for (const name of args.names) {
      const found = await runExec(finder, [name], cwd, 4000, ctx.signal, { maxOutput: 1000 })
      if (found.exitCode !== 0) {
        results.push({ name, found: false })
        lines.push(`✗ ${name} — not found on PATH`)
        continue
      }
      const exe = found.output.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? name
      const probe = await runExec(exe, ['--version'], cwd, 4000, ctx.signal, { maxOutput: 600 })
      const version = (probe.exitCode === 0 ? probe.output.split(/\r?\n/)[0] : '')?.trim().slice(0, 100) || undefined
      results.push({ name, found: true, path: exe, ...(version ? { version } : {}) })
      lines.push(`✓ ${name}${version ? ` — ${version}` : ''} (${exe})`)
    }
    return ok(`Checked ${args.names.length} CLI tool(s)`, lines.join('\n'), { results })
  }
})

const envInfoTool = defineTool(z.object({}), {
  id: 'env_info',
  name: 'env_info',
  category: 'Shell, Process & Environment',
  permission: 'read',
  description: 'Report safe runtime environment info: OS, architecture, CPU count, memory, Node/Electron versions, shell and workspace name. Never exposes environment variables or secrets.',
  handler: async (_args, ctx): Promise<ToolResult> => {
    const data = {
      platform: platform(),
      release: release(),
      arch: arch(),
      cpus: cpus().length,
      memoryGb: Math.round((totalmem() / 1024 ** 3) * 10) / 10,
      node: process.versions.node,
      electron: process.versions.electron ?? null,
      chrome: process.versions.chrome ?? null,
      shell: platform() === 'win32' ? 'powershell.exe' : '/bin/sh',
      workspace: ctx.root ? basename(ctx.root) : null,
      cwdInsideWorkspace: Boolean(ctx.root)
    }
    return ok('Environment info', JSON.stringify(data, null, 2), data)
  }
})

export const shellTools: ToolDefinition[] = [runShellCommandTool, runBackgroundTool, processStatusTool, processLogsTool, processStopTool, checkCliTool, envInfoTool]

// helper kept local to avoid an external dependency
void clampText
void basename
