import { spawn } from 'node:child_process'
import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { structuredPatch } from 'diff'
import type { ApprovalTool, DiffHunk, PermissionMode } from '@shared/types'
import { applyHunks } from '@shared/diff'
import { addSessionGrant, hasSessionGrant, requestApproval } from '../agent/approvals'
import { classifyAutoShell, logAutoDecision } from '../agent/autoPolicy'
import { isRestricted } from '../security/restricted'
import { canonicalRoot, relativeToWorkspace, resolveInWorkspace } from '../security/pathGuard'
import type { ToolContext, ToolResult } from './types'

export const MAX_READ_BYTES = 512 * 1024
export const MAX_OUTPUT = 60_000

export function ok(summary: string, content: string, data?: unknown): ToolResult {
  return { ok: true, summary, content, ...(data !== undefined ? { data } : {}) }
}

export function fail(code: string, message: string, hint?: string, summary?: string): ToolResult {
  return {
    ok: false,
    summary: summary ?? `${code}: ${message.slice(0, 80)}`,
    content: `Error (${code}): ${message}${hint ? `\nHint: ${hint}` : ''}`,
    error: { code, message, ...(hint ? { hint } : {}) }
  }
}

export function deniedResult(summary: string, content: string): ToolResult {
  return { ok: false, summary, content, status: 'denied', error: { code: 'denied', message: content } }
}

export function requireRoot(ctx: ToolContext): string {
  if (!ctx.root) throw new Error('Open a workspace folder first — no workspace is attached to this session.')
  return ctx.root
}

export function clampText(text: string, max = MAX_OUTPUT): string {
  return text.length > max ? `${text.slice(0, max)}\n…(truncated at ${max} characters)` : text
}

export function effectiveMode(ctx: ToolContext): PermissionMode {
  return isRestricted() ? 'ask' : ctx.permissionMode
}

export function hunksFor(relPath: string, original: string, proposed: string): DiffHunk[] {
  const patch = structuredPatch(relPath, relPath, original, proposed, '', '', { context: 3 })
  return patch.hunks.map((hunk) => ({
    oldStart: hunk.oldStart,
    oldLines: hunk.oldLines,
    newStart: hunk.newStart,
    newLines: hunk.newLines,
    lines: [...hunk.lines]
  }))
}

export async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

export async function atomicWrite(target: string, content: string): Promise<void> {
  await atomicWriteBuffer(target, Buffer.from(content, 'utf8'))
}

export async function atomicWriteBuffer(target: string, buffer: Buffer): Promise<void> {
  await mkdir(dirname(target), { recursive: true })
  const temp = join(dirname(target), `.netty-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`)
  await writeFile(temp, buffer)
  try {
    await rename(temp, target)
  } catch (error) {
    await unlink(temp).catch(() => undefined)
    throw error
  }
}

/** Shared diff-preview + approval + checkpoint + atomic write pipeline for file edits. */
export async function stageWrite(
  ctx: ToolContext,
  toolName: string,
  relPath: string,
  proposed: string
): Promise<ToolResult> {
  const root = await canonicalRoot(requireRoot(ctx))
  const abs = await resolveInWorkspace(root, relPath)
  const cleanRel = relativeToWorkspace(root, abs)
  const hadFile = await fileExists(abs)
  const original = hadFile ? await readFile(abs, 'utf8') : ''
  if (hadFile && original === proposed) {
    return ok(`Write ${cleanRel} (unchanged)`, `No changes: ${cleanRel} already has that content.`, { path: cleanRel, changed: false })
  }
  const hunks = hunksFor(cleanRel, original, proposed)
  if (hunks.length === 0) {
    return ok(`Write ${cleanRel} (unchanged)`, `No changes: ${cleanRel} already has that content.`, { path: cleanRel, changed: false })
  }
  if (ctx.permissionMode === 'plan') {
    return deniedResult(
      `Blocked ${cleanRel} (plan mode)`,
      'Plan mode is read-only: the edit was NOT applied. Present a structured plan for the user to approve, then switch to Ask or Auto-Edit to apply changes.'
    )
  }
  const mode: PermissionMode = isRestricted() ? 'ask' : ctx.permissionMode
  const grantKey = `write:${cleanRel}`
  let selected: number[] | undefined
  const autoWrite = mode === 'auto-edit' || mode === 'auto' || mode === 'bypass'
  if (mode === 'auto' || mode === 'bypass') {
    logAutoDecision({
      tool: toolName,
      target: cleanRel,
      decision: 'allow',
      reason: mode === 'bypass' ? 'bypass mode (session only)' : 'workspace edit under Auto policy'
    })
  }
  if (!autoWrite && !hasSessionGrant(grantKey)) {
    const decision = await requestApproval(
      ctx.streamId,
      {
        toolCallId: ctx.currentCallId ?? 'tool',
        tool: hadFile ? 'apply_diff' : 'write_file',
        title: hadFile ? `Review changes to ${cleanRel}` : `Create ${cleanRel}`,
        filePath: cleanRel,
        kind: hadFile ? 'modify' : 'create',
        hunks,
        original,
        proposed
      },
      ctx.signal,
      ctx.emit
    )
    if (decision.choice === 'deny') {
      return deniedResult(`Denied ${cleanRel}`, 'The user denied this file change. Nothing was written. Ask before trying a different approach.')
    }
    if (decision.choice === 'session') addSessionGrant(grantKey)
    selected = decision.selectedHunks
  }

  const result = applyHunks(original, hunks, selected)
  if (!result.ok) {
    return fail('patch_failed', `Diff could not be applied: ${result.error}`, undefined, `Failed ${cleanRel}`)
  }
  if (result.content === original && hadFile) {
    return deniedResult(`Rejected ${cleanRel}`, 'The user rejected every hunk; the file was left unchanged.')
  }

  // Re-validate immediately before writing (defends against TOCTOU / symlink swaps).
  const fresh = await resolveInWorkspace(root, cleanRel)
  if (ctx.recordCheckpoint) await ctx.recordCheckpoint(cleanRel, hadFile, hadFile ? original : null)
  await atomicWrite(fresh, result.content)
  const accepted = selected ? selected.length : hunks.length
  return ok(
    `Wrote ${cleanRel}`,
    `Applied ${accepted} of ${hunks.length} hunk(s) and wrote ${cleanRel} (${result.content.length} bytes).`,
    { path: cleanRel, bytes: result.content.length, hunks: hunks.length }
  )
}

export interface ApprovalGateOptions {
  approvalTool?: ApprovalTool
  title: string
  note?: string
  grantKey: string
  command?: string
  filePath?: string
  kind?: 'create' | 'modify'
  /** True for actions that must always ask in Auto / Auto-Edit (only Bypass or a session grant skips). */
  alwaysAsk?: boolean
}

export async function gateApproval(
  ctx: ToolContext,
  options: ApprovalGateOptions
): Promise<{ allowed: boolean; result?: ToolResult }> {
  if (isRestricted() && (options.approvalTool === 'run_shell_command' || options.approvalTool === 'mcp_tool')) {
    return { allowed: false, result: deniedResult(`Blocked ${options.title.slice(0, 60)} (restricted)`, 'This action is disabled under --restricted.') }
  }
  const mode = effectiveMode(ctx)
  if (mode === 'plan') {
    return {
      allowed: false,
      result: deniedResult(
        `Blocked ${options.title.slice(0, 60)} (plan mode)`,
        'Plan mode is read-only: this action was NOT performed. Present a structured plan for the user to approve, then switch to Ask or Auto-Edit to apply changes.'
      )
    }
  }
  if (mode === 'bypass') {
    logAutoDecision({ tool: options.approvalTool ?? 'tool', target: options.grantKey.slice(0, 120), decision: 'allow', reason: 'bypass mode (session only)' })
    return { allowed: true }
  }
  const autoAllow = !options.alwaysAsk && (mode === 'auto-edit' || mode === 'auto') && options.approvalTool !== 'run_shell_command'
  if (autoAllow) {
    if (mode === 'auto') logAutoDecision({ tool: options.approvalTool ?? 'tool', target: options.grantKey.slice(0, 120), decision: 'allow', reason: 'workspace mutation under Auto policy' })
    return { allowed: true }
  }
  if (!options.alwaysAsk && hasSessionGrant(options.grantKey)) return { allowed: true }
  if (mode === 'auto') {
    logAutoDecision({
      tool: options.approvalTool ?? 'tool',
      target: options.grantKey.slice(0, 120),
      decision: 'ask',
      reason: options.alwaysAsk ? 'this action always asks, even in Auto' : 'approval required'
    })
  }
  const decision = await requestApproval(
    ctx.streamId,
    {
      toolCallId: ctx.currentCallId ?? 'tool',
      tool: options.approvalTool ?? 'tool',
      title: options.title,
      ...(options.filePath ? { filePath: options.filePath } : {}),
      ...(options.kind ? { kind: options.kind } : {}),
      ...(options.command !== undefined ? { command: options.command, cwd: ctx.root ?? '' } : {}),
      ...(options.note ? { note: options.note } : {})
    },
    ctx.signal,
    ctx.emit
  )
  if (decision.choice === 'deny') {
    return {
      allowed: false,
      result: deniedResult(`Denied ${options.title.slice(0, 60)}`, 'The user denied this action. Nothing was changed. Ask before trying a different approach.')
    }
  }
  if (decision.choice === 'session') addSessionGrant(options.grantKey)
  return { allowed: true }
}

/** Approval + auto-policy gate for shell commands (shared by run_shell_command, background processes and script runners). */
export async function gateShell(
  ctx: ToolContext,
  command: string,
  opts: { grantKey?: string; note?: string; title?: string } = {}
): Promise<{ allowed: boolean; result?: ToolResult }> {
  const root = ctx.root ?? ''
  if (isRestricted()) {
    return { allowed: false, result: deniedResult(`Blocked $ ${command.slice(0, 60)} (restricted)`, 'Shell commands are disabled under --restricted.') }
  }
  const shellMode = ctx.permissionMode
  if (shellMode === 'plan') {
    return { allowed: false, result: deniedResult(`Blocked $ ${command.slice(0, 60)} (plan mode)`, 'Plan mode does not run shell commands. Present the plan for user approval first.') }
  }
  const grantKey = opts.grantKey ?? `shell:${command}`
  let needsApproval = !hasSessionGrant(grantKey)
  if (shellMode === 'bypass') {
    needsApproval = false
    logAutoDecision({ tool: 'run_shell_command', target: command.slice(0, 120), decision: 'allow', reason: 'bypass mode (session only)' })
  } else if (shellMode === 'auto') {
    const verdict = classifyAutoShell(command)
    needsApproval = !verdict.allow
    logAutoDecision({
      tool: 'run_shell_command',
      target: command.slice(0, 120),
      decision: verdict.allow ? 'allow' : 'ask',
      reason: verdict.reason
    })
  }
  if (needsApproval) {
    const decision = await requestApproval(
      ctx.streamId,
      {
        toolCallId: ctx.currentCallId ?? 'tool',
        tool: 'run_shell_command',
        title: opts.title ?? 'Run shell command',
        command,
        cwd: root,
        note: opts.note ?? 'Runs in the open workspace.'
      },
      ctx.signal,
      ctx.emit
    )
    if (decision.choice === 'deny') {
      return { allowed: false, result: deniedResult(`Denied $ ${command.slice(0, 60)}`, 'The user denied this shell command. It was not executed.') }
    }
    if (decision.choice === 'session') addSessionGrant(grantKey)
  }
  return { allowed: true }
}

export interface ShellResult {
  exitCode: number | null
  output: string
  timedOut: boolean
}

function killTree(child: ReturnType<typeof spawn>): void {
  if (child.pid === undefined) return
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
}

/** Run a shell command through PowerShell (Windows) or /bin/sh with timeout, output cap and abort support. */
export function runShell(
  command: string,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
  maxOutput = MAX_OUTPUT
): Promise<ShellResult> {
  return new Promise((resolve) => {
    const isWindows = process.platform === 'win32'
    const child = isWindows
      ? spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command], {
          cwd,
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe']
        })
      : spawn('/bin/sh', ['-c', command], { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
    let output = ''
    let timedOut = false
    const append = (chunk: Buffer): void => {
      if (output.length < maxOutput) output += chunk.toString('utf8').slice(0, maxOutput - output.length)
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, timeoutMs)
    const onAbort = (): void => {
      killTree(child)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve({ exitCode: code, output, timedOut })
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve({ exitCode: null, output: `Failed to launch shell: ${error.message}`, timedOut })
    })
  })
}

/** Run an executable directly (no shell) — used by git, CLI checks and tooling wrappers. */
export function runExec(
  file: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
  options: { env?: Record<string, string>; maxOutput?: number } = {}
): Promise<ShellResult & { spawnError?: string }> {
  return new Promise((resolve) => {
    const maxOutput = options.maxOutput ?? MAX_OUTPUT
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(file, args, {
        cwd,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, ...(options.env ?? {}) }
      })
    } catch (error) {
      resolve({ exitCode: null, output: `Failed to launch ${file}: ${error instanceof Error ? error.message : String(error)}`, timedOut: false, spawnError: 'spawn' })
      return
    }
    let output = ''
    let timedOut = false
    const append = (chunk: Buffer): void => {
      if (output.length < maxOutput) output += chunk.toString('utf8').slice(0, maxOutput - output.length)
    }
    child.stdout?.on('data', append)
    child.stderr?.on('data', append)
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, timeoutMs)
    const onAbort = (): void => killTree(child)
    signal.addEventListener('abort', onAbort, { once: true })
    child.on('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve({ exitCode: code, output, timedOut })
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      resolve({ exitCode: null, output: `Failed to launch ${file}: ${error.message}`, timedOut, spawnError: (error as NodeJS.ErrnoException).code ?? 'spawn' })
    })
  })
}

/** Resolve a workspace-relative path and return both the absolute path and clean relative path. */
export async function workspacePath(ctx: ToolContext, rel: string): Promise<{ root: string; abs: string; rel: string }> {
  const root = await canonicalRoot(requireRoot(ctx))
  const abs = await resolveInWorkspace(root, rel)
  return { root, abs, rel: relativeToWorkspace(root, abs) }
}
