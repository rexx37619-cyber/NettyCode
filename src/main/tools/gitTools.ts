import { z } from 'zod'
import { clampText, fail, gateShell, ok, requireRoot, runExec, workspacePath } from './shared'
import { defineTool, type ToolContext, type ToolDefinition, type ToolResult } from './types'

const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', GIT_OPTIONAL_LOCKS: '0' }

async function git(ctx: ToolContext, args: string[], timeoutMs = 20_000): Promise<{ exitCode: number | null; output: string; timedOut: boolean }> {
  const root = requireRoot(ctx)
  return runExec('git', args, root, timeoutMs, ctx.signal, { env: GIT_ENV, maxOutput: 60_000 })
}

function gitFailure(action: string, result: { exitCode: number | null; output: string; timedOut: boolean; spawnError?: string }): ToolResult {
  if (result.spawnError === 'ENOENT') {
    return fail('git_missing', 'Git is not installed or not on PATH.', 'Install Git and reopen the app, then retry.')
  }
  const hint = /not a git repository/i.test(result.output) ? 'The workspace folder is not a git repository (run git init first).' : undefined
  return fail('git_failed', `${action} failed${result.timedOut ? ' (timed out)' : ` (exit ${result.exitCode ?? 'none'})`}: ${result.output.slice(0, 400)}`, hint, `git ${action} failed`)
}

const gitStatusTool = defineTool(z.object({}), {
  id: 'git_status',
  name: 'git_status',
  category: 'Git & Version Control',
  permission: 'read',
  description: 'Show working-tree status and the current branch (git status --short --branch).',
  handler: async (_args, ctx) => {
    const result = await git(ctx, ['status', '--short', '--branch'])
    if (result.exitCode !== 0) return gitFailure('status', result)
    return ok('git status', clampText(result.output.trim() || '(clean working tree)'))
  }
})

const gitDiffTool = defineTool(z.object({ path: z.string().optional(), staged: z.boolean().optional() }), {
  id: 'git_diff',
  name: 'git_diff',
  category: 'Git & Version Control',
  permission: 'read',
  description: 'Show unstaged (or staged with staged: true) changes, optionally limited to a workspace-relative path.',
  handler: async (args, ctx) => {
    const argv = ['diff', '--no-color', '--stat', '--patch']
    if (args.staged) argv.push('--staged')
    if (args.path) {
      const target = await workspacePath(ctx, args.path)
      argv.push('--', target.rel)
    }
    const result = await git(ctx, argv, 25_000)
    if (result.exitCode !== 0) return gitFailure('diff', result)
    return ok(`git diff${args.staged ? ' --staged' : ''}`, clampText(result.output.trim() || '(no changes)'))
  }
})

const gitDiffStagedTool = defineTool(z.object({}), {
  id: 'git_diff_staged',
  name: 'git_diff_staged',
  category: 'Git & Version Control',
  permission: 'read',
  description: 'Show changes that are staged for the next commit (git diff --staged).',
  handler: async (_args, ctx) => {
    const result = await git(ctx, ['diff', '--staged', '--no-color', '--patch'], 25_000)
    if (result.exitCode !== 0) return gitFailure('diff --staged', result)
    return ok('git diff --staged', clampText(result.output.trim() || '(nothing staged)'))
  }
})

const gitLogTool = defineTool(z.object({ limit: z.number().int().min(1).max(50).optional(), path: z.string().optional() }), {
  id: 'git_log',
  name: 'git_log',
  category: 'Git & Version Control',
  permission: 'read',
  description: 'List recent commits (hash, decoration, subject) — default 10, optional path filter.',
  handler: async (args, ctx) => {
    const argv = ['log', `-n${args.limit ?? 10}`, '--oneline', '--decorate', '--no-color']
    if (args.path) {
      const target = await workspacePath(ctx, args.path)
      argv.push('--', target.rel)
    }
    const result = await git(ctx, argv)
    if (result.exitCode !== 0) return gitFailure('log', result)
    return ok(`git log (-${args.limit ?? 10})`, clampText(result.output.trim() || '(no commits yet)'))
  }
})

const COMMIT_REF = /^(?:HEAD(?:[~^]\d*)?|[0-9a-fA-F]{4,40})$/

const gitShowTool = defineTool(z.object({ commit: z.string().regex(COMMIT_REF, 'Use HEAD, HEAD~n or a hex commit hash').max(50) }), {
  id: 'git_show_commit',
  name: 'git_show_commit',
  category: 'Git & Version Control',
  permission: 'read',
  description: 'Show one commit: metadata, stat and patch (commit = HEAD, HEAD~1 or a hex hash).',
  handler: async (args, ctx) => {
    const result = await git(ctx, ['show', '--stat', '--patch', '--no-color', '--no-ext-diff', args.commit], 25_000)
    if (result.exitCode !== 0) return gitFailure('show', result)
    return ok(`git show ${args.commit.slice(0, 12)}`, clampText(result.output.trim(), 40_000))
  }
})

const gitBlameTool = defineTool(
  z.object({ path: z.string().min(1), start_line: z.number().int().min(1).optional(), end_line: z.number().int().min(1).optional() }),
  {
    id: 'git_blame',
    name: 'git_blame',
    category: 'Git & Version Control',
    permission: 'read',
    description: 'Show line-by-line commit/author attribution for a workspace file (optionally a line range, max 200 lines).',
    handler: async (args, ctx) => {
      const target = await workspacePath(ctx, args.path)
      const argv = ['blame', '--date=short', '--no-color']
      if (args.start_line) {
        const end = Math.min(args.end_line ?? args.start_line + 40, args.start_line + 199)
        argv.push('-L', `${args.start_line},${end}`)
      }
      argv.push('--', target.rel)
      const result = await git(ctx, argv, 25_000)
      if (result.exitCode !== 0) return gitFailure('blame', result)
      return ok(`git blame ${target.rel}`, clampText(result.output.trim(), 30_000))
    }
  }
)

const gitBranchListTool = defineTool(z.object({}), {
  id: 'git_branch_list',
  name: 'git_branch_list',
  category: 'Git & Version Control',
  permission: 'read',
  description: 'List local and remote branches with last commit and tracking info (git branch -a -vv).',
  handler: async (_args, ctx) => {
    const result = await git(ctx, ['branch', '-a', '-vv', '--no-color'])
    if (result.exitCode !== 0) return gitFailure('branch', result)
    return ok('git branches', clampText(result.output.trim() || '(no branches)'))
  }
})

const BRANCH_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/

const gitBranchCreateTool = defineTool(z.object({ name: z.string().regex(BRANCH_NAME, 'Invalid git branch name').max(80) }), {
  id: 'git_branch_create',
  name: 'git_branch_create',
  category: 'Git & Version Control',
  permission: 'exec',
  description: 'Create and switch to a new git branch (git checkout -b <name>). Approval-gated; never runs under --restricted.',
  handler: async (args, ctx) => {
    if (args.name.includes('..') || args.name.endsWith('/') || args.name.endsWith('.lock')) {
      return fail('invalid_branch', 'That branch name is not allowed.', 'Use letters, digits, dot, dash, underscore or slash; avoid "..".')
    }
    const command = `git checkout -b ${args.name}`
    const gate = await gateShell(ctx, command, { grantKey: `git-branch:${args.name}`, title: `Create git branch ${args.name}` })
    if (!gate.allowed) return gate.result!
    const result = await git(ctx, ['checkout', '-b', args.name])
    if (result.exitCode !== 0) return gitFailure('checkout -b', result)
    return ok(`Created branch ${args.name}`, clampText(result.output.trim() || `Switched to a new branch '${args.name}'.`))
  }
})

const gitStageCommitTool = defineTool(
  z.object({ message: z.string().min(1).max(500), paths: z.array(z.string().min(1)).max(50).optional() }),
  {
    id: 'git_stage_commit',
    name: 'git_stage_commit',
    category: 'Git & Version Control',
    permission: 'exec',
    description: 'Stage all changes (or the listed paths) and create a commit with the given message. Approval-gated; never runs under --restricted.',
    handler: async (args, ctx) => {
      const paths: string[] = []
      for (const item of args.paths ?? []) {
        const target = await workspacePath(ctx, item)
        paths.push(target.rel)
      }
      const stage = paths.length ? ['add', '--', ...paths] : ['add', '-A']
      const preview = `git ${stage.join(' ')} && git commit -m ${JSON.stringify(args.message)}`
      const gate = await gateShell(ctx, preview, { grantKey: `git-commit:${args.message.slice(0, 60)}`, title: 'Stage and commit changes', note: `Message: ${args.message.slice(0, 200)}` })
      if (!gate.allowed) return gate.result!
      const add = await git(ctx, stage)
      if (add.exitCode !== 0) return gitFailure('add', add)
      const commit = await git(ctx, ['commit', '-m', args.message], 30_000)
      if (commit.exitCode !== 0) return gitFailure('commit', commit)
      return ok(`Committed: ${args.message.slice(0, 60)}`, clampText(`${add.output.trim()}\n${commit.output.trim()}`.trim()))
    }
  }
)

const gitStashListTool = defineTool(z.object({}), {
  id: 'git_stash_list',
  name: 'git_stash_list',
  category: 'Git & Version Control',
  permission: 'read',
  description: 'List stash entries (git stash list).',
  handler: async (_args, ctx) => {
    const result = await git(ctx, ['stash', 'list', '--no-color'])
    if (result.exitCode !== 0) return gitFailure('stash list', result)
    return ok('git stash list', clampText(result.output.trim() || '(no stashes)'))
  }
})

export const gitTools: ToolDefinition[] = [
  gitStatusTool,
  gitDiffTool,
  gitDiffStagedTool,
  gitLogTool,
  gitShowTool,
  gitBlameTool,
  gitBranchListTool,
  gitBranchCreateTool,
  gitStageCommitTool,
  gitStashListTool
]
