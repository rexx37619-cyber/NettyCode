import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { isRestricted } from '../security/restricted'
import { resolveInWorkspace } from '../security/pathGuard'
import { loadWorkspaceSkills, readSkillBody } from '../agent/resources'
import { checkpointStore } from '../runtimeStores'
import { findBuiltinSkill } from '../skills/builtin'
import { atomicWrite, fail, gateApproval, ok, requireRoot, workspacePath } from './shared'
import { defineTool, type ToolDefinition, type ToolResult } from './types'

interface TodoItem {
  id: string
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

const todosBySession = new Map<string, TodoItem[]>()

function todoListFor(sessionKey: string): TodoItem[] {
  let list = todosBySession.get(sessionKey)
  if (!list) {
    if (todosBySession.size >= 200) {
      const oldest = todosBySession.keys().next().value
      if (oldest !== undefined) todosBySession.delete(oldest)
    }
    list = []
    todosBySession.set(sessionKey, list)
  }
  return list
}

function renderTodos(todos: TodoItem[]): string {
  if (todos.length === 0) return '(no todos)'
  const mark = (status: TodoItem['status']): string => (status === 'completed' ? '[x]' : status === 'in_progress' ? '[~]' : '[ ]')
  return todos.map((todo) => `${mark(todo.status)} ${todo.id}: ${todo.content}`).join('\n')
}

const todoWriteTool = defineTool(
  z.object({
    todos: z
      .array(
        z.object({
          id: z.string().max(40).optional(),
          content: z.string().min(1).max(400),
          status: z.enum(['pending', 'in_progress', 'completed'])
        })
      )
      .min(1)
      .max(60)
  }),
  {
    id: 'todo_write',
    name: 'todo_write',
    category: 'Session, Memory, Tasks & Meta',
    permission: 'meta',
    core: true,
    description: 'Replace the session task list with the supplied todos (pending / in_progress / completed). Use it to plan multi-step work and keep progress visible.',
    handler: async (args, ctx): Promise<ToolResult> => {
      const list = todoListFor(ctx.sessionKey)
      const next: TodoItem[] = args.todos.map((todo, index) => ({
        id: todo.id?.trim() || `t${index + 1}`,
        content: todo.content.trim(),
        status: todo.status
      }))
      list.splice(0, list.length, ...next)
      const done = next.filter((todo) => todo.status === 'completed').length
      return ok(`Todos updated (${done}/${next.length} done)`, renderTodos(next), { todos: next })
    }
  }
)

const todoListTool = defineTool(z.object({}), {
  id: 'todo_list',
  name: 'todo_list',
  category: 'Session, Memory, Tasks & Meta',
  permission: 'meta',
  description: 'Read the current session task list set by todo_write.',
  handler: async (_args, ctx): Promise<ToolResult> => {
    const todos = todoListFor(ctx.sessionKey)
    return ok(`Todos (${todos.length})`, renderTodos(todos), { todos })
  }
})

async function readProjectMemoryText(root: string): Promise<string | null> {
  const parts: string[] = []
  try {
    const main = await readFile(join(root, 'NETTY.md'), 'utf8')
    if (main.trim()) parts.push(`NETTY.md:\n${main.slice(0, 12_000)}`)
  } catch {
    // no NETTY.md
  }
  try {
    const entries = await readdir(join(root, '.netty', 'rules'), { withFileTypes: true })
    for (const entry of entries.filter((item) => item.isFile() && item.name.endsWith('.md')).slice(0, 8)) {
      const text = await readFile(join(root, '.netty', 'rules', entry.name), 'utf8').catch(() => '')
      if (text.trim()) parts.push(`.netty/rules/${entry.name}:\n${text.slice(0, 3000)}`)
    }
  } catch {
    // no rules folder
  }
  return parts.length ? parts.join('\n\n') : null
}

const projectMemoryReadTool = defineTool(z.object({}), {
  id: 'project_memory_read',
  name: 'project_memory_read',
  category: 'Session, Memory, Tasks & Meta',
  permission: 'read',
  description: 'Read project memory: NETTY.md at the workspace root plus .netty/rules/*.md. Disabled under --restricted.',
  handler: async (_args, ctx): Promise<ToolResult> => {
    if (isRestricted()) return fail('restricted', 'Project memory is disabled under --restricted.')
    const root = requireRoot(ctx)
    const text = await readProjectMemoryText(root)
    return ok(text ? 'Project memory read' : 'No project memory yet', text ?? 'No NETTY.md or .netty/rules/*.md found. Create NETTY.md with /init to record project instructions.', { hasMemory: Boolean(text) })
  }
})

const projectMemoryAppendTool = defineTool(z.object({ text: z.string().min(1).max(4000), create_if_missing: z.boolean().optional() }), {
  id: 'project_memory_append',
  name: 'project_memory_append',
  category: 'Session, Memory, Tasks & Meta',
  permission: 'write',
  description: 'Append a durable note to NETTY.md in the workspace root (approval-gated and checkpointed). Disabled under --restricted.',
  handler: async (args, ctx): Promise<ToolResult> => {
    if (isRestricted()) return fail('restricted', 'Project memory is disabled under --restricted.')
    const { abs, rel } = await workspacePath(ctx, 'NETTY.md')
    const existing = await readFile(abs, 'utf8').catch(() => null)
    if (existing === null && args.create_if_missing === false) {
      return fail('not_found', 'NETTY.md does not exist yet.', 'Pass create_if_missing: true or run /init first.')
    }
    if (existing !== null && existing.length > 200_000) return fail('too_large', 'NETTY.md is larger than 200 KB; trim it before appending.')
    const gate = await gateApproval(ctx, {
      title: `Append to ${rel}`,
      note: `Adds ${args.text.length} characters to NETTY.md:\n${args.text.slice(0, 300)}`,
      grantKey: 'memory:append',
      filePath: rel,
      kind: existing === null ? 'create' : 'modify'
    })
    if (!gate.allowed) return gate.result!
    const base = existing ?? ''
    const separator = base && !base.endsWith('\n') ? '\n' : ''
    const next = `${base}${separator}${args.text.trimEnd()}\n`
    if (ctx.recordCheckpoint) await ctx.recordCheckpoint(rel, existing !== null, existing)
    await atomicWrite(abs, next)
    return ok(`Appended to ${rel}`, `Appended ${args.text.length} characters to NETTY.md (now ${next.length} bytes).`, { path: rel, bytes: next.length })
  }
})

const checkpointListTool = defineTool(z.object({ limit: z.number().int().min(1).max(30).optional() }), {
  id: 'checkpoint_list',
  name: 'checkpoint_list',
  category: 'Session, Memory, Tasks & Meta',
  permission: 'meta',
  description: 'List per-turn file checkpoints recorded before mutating tools (restorable with /rewind or the Rewind button).',
  handler: async (args): Promise<ToolResult> => {
    const groups = await checkpointStore().listGroups()
    if (groups.length === 0) return ok('No checkpoints', 'No checkpoints recorded yet — checkpoints are created automatically before file edits, deletes and moves.', { groups: [] })
    const shown = groups.slice(0, args.limit ?? 10)
    const lines = shown.map((group) => `${group.turnId.slice(0, 8)} · ${group.createdAt} · ${group.files.length} file(s): ${group.files.slice(0, 6).join(', ')}${group.files.length > 6 ? ' …' : ''}`)
    return ok(`Checkpoints (${groups.length} turns)`, lines.join('\n'), { groups: shown })
  }
})

const askUserTool = defineTool(z.object({ question: z.string().min(1).max(1000), context: z.string().max(1000).optional() }), {
  id: 'ask_user_question',
  name: 'ask_user_question',
  category: 'Session, Memory, Tasks & Meta',
  permission: 'meta',
  description: 'Post a clarifying question to the user in the chat thread, then stop and wait for their next message before continuing.',
  handler: async (args, ctx): Promise<ToolResult> => {
    ctx.emit({ type: 'chat:notice', streamId: ctx.streamId, text: `Question for you: ${args.question}` })
    const content = `The question was posted to the user in the thread: "${args.question.slice(0, 300)}". Stop calling tools and wait for the user's reply before continuing.`
    return ok(`Asked the user: ${args.question.slice(0, 50)}`, content, { question: args.question })
  }
})

const skillInvokeTool = defineTool(z.object({ name: z.string().min(1).max(120) }), {
  id: 'skill_invoke',
  name: 'skill_invoke',
  category: 'Session, Memory, Tasks & Meta',
  permission: 'meta',
  core: true,
  description: 'Load a built-in or workspace skill playbook by id/name (e.g. "systematic-debugging", "code-review") and follow its steps for this task.',
  handler: async (args, ctx): Promise<ToolResult> => {
    if (isRestricted()) return fail('restricted', 'Skills are disabled under --restricted.')
    const key = args.name.trim().toLowerCase()
    if (ctx.disabledSkills?.has(key)) return fail('disabled', `Skill "${args.name}" is disabled in Settings → Skills.`, 'Enable it in Settings → Skills or pick another skill.')
    if (ctx.root) {
      try {
        const workspaceSkills = await loadWorkspaceSkills(ctx.root, [], [])
        const match = workspaceSkills.find((skill) => skill.name.toLowerCase() === key || (skill.title ?? '').toLowerCase() === key)
        if (match) {
          if (ctx.disabledSkills?.has(match.name.toLowerCase())) return fail('disabled', `Skill "${match.name}" is disabled in Settings → Skills.`)
          const body = await readSkillBody(ctx.root, match.name, [], [], false)
          return ok(`Skill loaded: ${match.name}`, `# Skill: ${match.title ?? match.name} (${match.name})\nSource: ${match.path}\n\n${body}`, { name: match.name, source: match.source })
        }
      } catch {
        // fall back to built-in skills
      }
    }
    const builtin = findBuiltinSkill(key)
    if (!builtin) {
      return fail('not_found', `No skill named "${args.name}" was found.`, 'Use the /slash palette or Settings → Skills to browse the 60 built-in skills and workspace skills.')
    }
    const content = [
      `# Skill: ${builtin.name} (${builtin.id})`,
      `Category: ${builtin.category} · v${builtin.version}`,
      `Recommended tools: ${builtin.recommendedTools.join(', ') || '(none)'}`,
      '',
      builtin.body
    ].join('\n')
    return ok(`Skill loaded: ${builtin.id}`, content, { name: builtin.id, title: builtin.name, category: builtin.category })
  }
})

export const metaTools: ToolDefinition[] = [
  todoWriteTool,
  todoListTool,
  projectMemoryReadTool,
  projectMemoryAppendTool,
  checkpointListTool,
  askUserTool,
  skillInvokeTool
]

void mkdir
void stat
void resolveInWorkspace
