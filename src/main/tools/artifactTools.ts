import { z } from 'zod'
import { relativeToWorkspace } from '../security/pathGuard'
import { libraryStore } from '../runtimeStores'
import { atomicWrite, fail, gateApproval, ok, requireRoot, workspacePath } from './shared'
import { defineTool, type ToolDefinition, type ToolResult } from './types'

const ARTIFACT_EXT: Record<string, string> = { html: 'html', svg: 'svg', markdown: 'md', csv: 'csv', json: 'json' }

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'artifact'
}

const createArtifactTool = defineTool(
  z.object({
    title: z.string().min(1).max(120),
    kind: z.enum(['html', 'svg', 'markdown', 'csv', 'json']),
    content: z.string().min(1).max(500_000)
  }),
  {
    id: 'create_artifact',
    name: 'create_artifact',
    category: 'Artifacts & Subagents',
    permission: 'write',
    description: 'Save a generated artifact (HTML, SVG, Markdown, CSV or JSON) into .netty/artifacts and index it in Your library for preview, open and delete.',
    handler: async (args, ctx): Promise<ToolResult> => {
      const root = requireRoot(ctx)
      const ext = ARTIFACT_EXT[args.kind]
      const rel = `.netty/artifacts/${slugify(args.title)}-${Date.now().toString(36)}.${ext}`
      const { abs } = await workspacePath(ctx, rel)
      const gate = await gateApproval(ctx, {
        title: `Create artifact “${args.title}”`,
        note: `Writes ${args.content.length.toLocaleString()} characters of ${args.kind} to ${rel} and adds it to Your library.\n\n${args.content.slice(0, 240)}${args.content.length > 240 ? '…' : ''}`,
        grantKey: `artifact:${rel}`,
        filePath: rel,
        kind: 'create'
      })
      if (!gate.allowed) return gate.result!
      if (ctx.recordCheckpoint) await ctx.recordCheckpoint(rel, false, null)
      await atomicWrite(abs, args.content)
      const item = await libraryStore()
        .add({ title: args.title, path: abs, source: 'artifact' })
        .catch(() => null)
      const artifact = { id: item?.id ?? rel, title: args.title, kind: args.kind, path: relativeToWorkspace(root, abs) }
      void fail
      return {
        ...ok(`Artifact saved: ${artifact.path}`, `Created ${args.kind} artifact “${args.title}” at ${artifact.path} (${args.content.length} chars). It is listed in Your library for preview.`, { artifact }),
        artifacts: [artifact]
      }
    }
  }
)

const listArtifactsTool = defineTool(z.object({ limit: z.number().int().min(1).max(100).optional() }), {
  id: 'list_artifacts',
  name: 'list_artifacts',
  category: 'Artifacts & Subagents',
  permission: 'read',
  description: 'List artifacts and exports indexed in Your library (title, kind, source, path, size, created time).',
  handler: async (args): Promise<ToolResult> => {
    const items = (await libraryStore().list()).slice(0, args.limit ?? 50)
    const content = items.length
      ? items.map((item) => `- [${item.kind}] ${item.title} · ${item.source} · ${(item.bytes / 1024).toFixed(1)} KB · ${item.path}`).join('\n')
      : 'Your library is empty. Use create_artifact or export a session to add items.'
    return ok(`Library items (${items.length})`, content, { items: items.map((item) => ({ id: item.id, title: item.title, kind: item.kind, source: item.source, path: item.path })) })
  }
})

const spawnSubagentTool = defineTool(z.object({ task: z.string().min(1).max(20_000), role: z.string().max(60).optional() }), {
  id: 'spawn_subagent',
  name: 'spawn_subagent',
  category: 'Artifacts & Subagents',
  permission: 'meta',
  description: 'Delegate a focused, self-contained subtask to a fresh-context subagent and return its concise result. Include all context it needs in the task.',
  handler: async (args, ctx): Promise<ToolResult> => {
    if (!ctx.runSubagent) return fail('unavailable', 'Subagents are not available for this turn.')
    const output = await ctx.runSubagent(args.task, args.role)
    return ok(`Subagent${args.role ? ` (${args.role})` : ''} finished`, `Subagent result:\n${(output || '(no output)').slice(0, 24_000)}`)
  }
})

export const artifactTools: ToolDefinition[] = [createArtifactTool, listArtifactsTool, spawnSubagentTool]
