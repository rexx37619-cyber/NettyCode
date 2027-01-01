import { copyFile, cp, readFile, rename, stat, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { relativeToWorkspace } from '../security/pathGuard'
import { gateApproval, MAX_READ_BYTES, ok, fail, requireRoot, stageWrite, workspacePath, atomicWrite } from './shared'
import { defineTool, type ToolDefinition, type ToolResult } from './types'

async function readTextFile(abs: string, rel: string): Promise<string> {
  const info = await stat(abs)
  if (!info.isFile()) throw new Error(`${rel} is not a file.`)
  if (info.size > MAX_READ_BYTES) throw new Error(`${rel} is larger than 512 KB and was not read.`)
  const buffer = await readFile(abs)
  if (buffer.includes(0)) throw new Error(`${rel} looks like a binary file.`)
  return buffer.toString('utf8')
}

function numberedSlice(rel: string, text: string, startLine = 1, endLine?: number): { content: string; total: number; start: number; end: number } {
  const lines = text.split(/\r?\n/)
  const start = Math.max(startLine - 1, 0)
  const end = Math.min(endLine ?? start + 400, lines.length)
  const slice = lines.slice(start, end)
  const numbered = slice.map((line, index) => `${start + index + 1}: ${line}`).join('\n')
  const more = end < lines.length ? `\n…(${lines.length - end} more lines; request a range to continue)` : ''
  return {
    content: `${rel} (lines ${start + 1}–${end} of ${lines.length})\n${numbered}${more}`,
    total: lines.length,
    start: start + 1,
    end
  }
}

const readFileTool = defineTool(
  z.object({
    path: z.string().min(1),
    start_line: z.number().int().min(1).optional(),
    end_line: z.number().int().min(1).optional()
  }),
  {
    id: 'read_file',
    name: 'read_file',
    category: 'Filesystem & Editing',
    permission: 'read',
    core: true,
    description: 'Read a UTF-8 text file inside the open workspace (numbered lines, default first 400 lines). Optionally pass start_line/end_line.',
    handler: async (args, ctx): Promise<ToolResult> => {
      const { abs, rel } = await workspacePath(ctx, args.path)
      const text = await readTextFile(abs, rel)
      const slice = numberedSlice(rel, text, args.start_line ?? 1, args.end_line)
      return ok(`Read ${rel}`, slice.content, { path: rel, totalLines: slice.total, start: slice.start, end: slice.end })
    }
  }
)

const readFileRangeTool = defineTool(
  z.object({ path: z.string().min(1), start_line: z.number().int().min(1), end_line: z.number().int().min(1) }),
  {
    id: 'read_file_range',
    name: 'read_file_range',
    category: 'Filesystem & Editing',
    permission: 'read',
    description: 'Read an explicit inclusive line range (max 600 lines) from a UTF-8 file in the workspace.',
    handler: async (args, ctx): Promise<ToolResult> => {
      const { abs, rel } = await workspacePath(ctx, args.path)
      const end = Math.min(args.end_line, args.start_line + 599)
      const slice = numberedSlice(rel, await readTextFile(abs, rel), args.start_line, end)
      return ok(`Read ${rel}:${slice.start}-${slice.end}`, slice.content, { path: rel, totalLines: slice.total, start: slice.start, end: slice.end })
    }
  }
)

const readMultipleFilesTool = defineTool(
  z.object({ paths: z.array(z.string().min(1)).min(1).max(20), max_lines_each: z.number().int().min(1).max(400).optional() }),
  {
    id: 'read_multiple_files',
    name: 'read_multiple_files',
    category: 'Filesystem & Editing',
    permission: 'read',
    description: 'Read several workspace files in one call (up to 20), each capped at max_lines_each lines, separated by ===== path ===== headers.',
    handler: async (args, ctx): Promise<ToolResult> => {
      const parts: string[] = []
      let total = 0
      let failed = 0
      for (const relIn of args.paths) {
        if (total > 240_000) break
        try {
          const { abs, rel } = await workspacePath(ctx, relIn)
          const slice = numberedSlice(rel, await readTextFile(abs, rel), 1, args.max_lines_each ?? 120)
          parts.push(`===== ${rel} =====\n${slice.content}`)
          total += slice.content.length
        } catch (error) {
          failed += 1
          parts.push(`===== ${relIn} (unreadable) =====\n${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return ok(`Read ${args.paths.length - failed} file(s)`, parts.join('\n\n'))
    }
  }
)

const writeFileTool = defineTool(z.object({ path: z.string().min(1), content: z.string() }), {
  id: 'write_file',
  name: 'write_file',
  category: 'Filesystem & Editing',
  permission: 'write',
  core: true,
  description: 'Create or overwrite a workspace file. The user sees a diff and approves (Ask mode) before anything is written.',
  handler: async (args, ctx): Promise<ToolResult> => stageWrite(ctx, 'write_file', args.path, args.content)
})

const editFileTool = defineTool(
  z.object({ path: z.string().min(1), old_string: z.string().min(1), new_string: z.string(), replace_all: z.boolean().optional() }),
  {
    id: 'edit_file',
    name: 'edit_file',
    category: 'Filesystem & Editing',
    permission: 'write',
    core: true,
    description: 'Replace an exact text string in a workspace file (old_string must be unique unless replace_all is true). Shown as a diff and checkpointed.',
    handler: async (args, ctx): Promise<ToolResult> => {
      const { abs, rel } = await workspacePath(ctx, args.path)
      const original = await readTextFile(abs, rel)
      const occurrences = original.split(args.old_string).length - 1
      if (occurrences === 0) throw new Error(`old_string was not found in ${rel}. Read the file again and copy the exact text.`)
      if (occurrences > 1 && !args.replace_all) {
        throw new Error(`old_string appears ${occurrences} times in ${rel}. Add more surrounding context or pass replace_all: true.`)
      }
      const proposed = args.replace_all
        ? original.split(args.old_string).join(args.new_string)
        : original.replace(args.old_string, () => args.new_string)
      return stageWrite(ctx, 'edit_file', rel, proposed)
    }
  }
)

const multiEditFileTool = defineTool(
  z.object({
    path: z.string().min(1),
    edits: z.array(z.object({ old_string: z.string().min(1), new_string: z.string(), replace_all: z.boolean().optional() })).min(1).max(30)
  }),
  {
    id: 'multi_edit_file',
    name: 'multi_edit_file',
    category: 'Filesystem & Editing',
    permission: 'write',
    description: 'Apply several exact-string replacements to one file in order, then show the combined diff for a single approval.',
    handler: async (args, ctx): Promise<ToolResult> => {
      const { abs, rel } = await workspacePath(ctx, args.path)
      let text = await readTextFile(abs, rel)
      for (let index = 0; index < args.edits.length; index += 1) {
        const edit = args.edits[index]
        const occurrences = text.split(edit.old_string).length - 1
        if (occurrences === 0) throw new Error(`Edit #${index + 1}: old_string was not found in ${rel}.`)
        if (occurrences > 1 && !edit.replace_all) throw new Error(`Edit #${index + 1}: old_string appears ${occurrences} times; add context or set replace_all.`)
        text = edit.replace_all ? text.split(edit.old_string).join(edit.new_string) : text.replace(edit.old_string, () => edit.new_string)
      }
      return stageWrite(ctx, 'multi_edit_file', rel, text)
    }
  }
)

const applyDiffTool = defineTool(z.object({ path: z.string().min(1), patch: z.string().min(1) }), {
  id: 'apply_diff',
  name: 'apply_diff',
  category: 'Filesystem & Editing',
  permission: 'write',
  core: true,
  description: 'Apply a unified diff (with @@ hunks) to an existing workspace file. Rejected hunks leave the file unchanged.',
  handler: async (args, ctx): Promise<ToolResult> => {
    const { parseUnifiedDiff, applyFullPatch } = await import('@shared/diff')
    const { abs, rel } = await workspacePath(ctx, args.path)
    const original = await readTextFile(abs, rel)
    const parsed = parseUnifiedDiff(args.patch)
    if (parsed.length === 0) throw new Error('No unified-diff hunks (@@ ... @@) were found in the patch.')
    const check = applyFullPatch(original, parsed)
    if (!check.ok) throw new Error(`Patch does not apply cleanly: ${check.error}`)
    return stageWrite(ctx, 'apply_diff', rel, check.content)
  }
})

const appendFileTool = defineTool(z.object({ path: z.string().min(1), content: z.string().min(1) }), {
  id: 'append_file',
  name: 'append_file',
  category: 'Filesystem & Editing',
  permission: 'write',
  description: 'Append text to the end of a workspace file (creates it if missing). Shown as a diff before writing.',
  handler: async (args, ctx): Promise<ToolResult> => {
    const { abs, rel } = await workspacePath(ctx, args.path)
    const existing = await readFile(abs, 'utf8').catch(() => '')
    const separator = existing && !existing.endsWith('\n') ? '\n' : ''
    return stageWrite(ctx, 'append_file', rel, `${existing}${separator}${args.content}`)
  }
})

const deleteFileTool = defineTool(z.object({ path: z.string().min(1) }), {
  id: 'delete_file',
  name: 'delete_file',
  category: 'Filesystem & Editing',
  permission: 'write',
  description: 'Delete a single file inside the workspace (approval-gated and checkpointed so /rewind can restore it).',
  handler: async (args, ctx): Promise<ToolResult> => {
    const { abs, rel } = await workspacePath(ctx, args.path)
    const info = await stat(abs)
    if (!info.isFile()) throw new Error(`${rel} is not a file.`)
    const gate = await gateApproval(ctx, {
      title: `Delete ${rel}`,
      note: `Deletes ${rel} (${info.size} bytes). A checkpoint snapshot is kept so /rewind can restore it.`,
      grantKey: `delete:${rel}`,
      filePath: rel
    })
    if (!gate.allowed) return gate.result!
    const original = await readFile(abs)
    if (ctx.recordCheckpoint) await ctx.recordCheckpoint(rel, true, original.toString('utf8'))
    await unlink(abs)
    return ok(`Deleted ${rel}`, `Deleted ${rel} (${info.size} bytes). Restore it with /rewind code if needed.`, { path: rel, bytes: info.size })
  }
})

const moveRenameTool = defineTool(z.object({ from: z.string().min(1), to: z.string().min(1) }), {
  id: 'move_rename_path',
  name: 'move_rename_path',
  category: 'Filesystem & Editing',
  permission: 'write',
  description: 'Move or rename a file or folder inside the workspace (approval-gated, checkpointed for files).',
  handler: async (args, ctx): Promise<ToolResult> => {
    const root = requireRoot(ctx)
    const source = await workspacePath(ctx, args.from)
    const target = await workspacePath(ctx, args.to)
    const info = await stat(source.abs)
    const gate = await gateApproval(ctx, {
      title: `Move ${source.rel} → ${target.rel}`,
      note: `Moves ${info.isDirectory() ? 'folder' : 'file'} ${source.rel} to ${target.rel}.`,
      grantKey: `move:${source.rel}:${target.rel}`,
      filePath: target.rel
    })
    if (!gate.allowed) return gate.result!
    const { mkdir } = await import('node:fs/promises')
    await mkdir(dirname(target.abs), { recursive: true })
    if (info.isFile()) {
      const beforeSource = await readFile(source.abs, 'utf8').catch(() => null)
      if (ctx.recordCheckpoint) {
        await ctx.recordCheckpoint(source.rel, true, beforeSource)
        const existed = await readFile(target.abs, 'utf8').catch(() => null)
        await ctx.recordCheckpoint(target.rel, existed !== null, existed)
      }
    }
    try {
      await rename(source.abs, target.abs)
    } catch {
      await cp(source.abs, target.abs, { recursive: info.isDirectory() })
      await unlink(source.abs).catch(async () => {
        const { rm } = await import('node:fs/promises')
        await rm(source.abs, { recursive: true, force: true })
      })
    }
    void root
    return ok(`Moved ${source.rel} → ${target.rel}`, `Moved ${source.rel} to ${target.rel}.`, { from: source.rel, to: target.rel })
  }
})

const copyPathTool = defineTool(z.object({ from: z.string().min(1), to: z.string().min(1) }), {
  id: 'copy_path',
  name: 'copy_path',
  category: 'Filesystem & Editing',
  permission: 'write',
  description: 'Copy a file or folder to another workspace-relative path (approval-gated).',
  handler: async (args, ctx): Promise<ToolResult> => {
    const source = await workspacePath(ctx, args.from)
    const target = await workspacePath(ctx, args.to)
    if (source.abs === target.abs) throw new Error('Source and destination are the same path.')
    const info = await stat(source.abs)
    const gate = await gateApproval(ctx, {
      title: `Copy ${source.rel} → ${target.rel}`,
      note: `Copies ${info.isDirectory() ? 'folder' : 'file'} ${source.rel} to ${target.rel}.`,
      grantKey: `copy:${source.rel}:${target.rel}`,
      filePath: target.rel,
      kind: 'create'
    })
    if (!gate.allowed) return gate.result!
    const { mkdir } = await import('node:fs/promises')
    await mkdir(dirname(target.abs), { recursive: true })
    if (info.isFile()) {
      if (ctx.recordCheckpoint) {
        const existedText = await readFile(target.abs, 'utf8').catch(() => null)
        await ctx.recordCheckpoint(target.rel, existedText !== null, existedText)
      }
      await copyFile(source.abs, target.abs)
    } else {
      await cp(source.abs, target.abs, { recursive: true, force: true })
    }
    return ok(`Copied ${source.rel} → ${target.rel}`, `Copied ${source.rel} to ${target.rel}.`, { from: source.rel, to: target.rel })
  }
})

const fileStatTool = defineTool(z.object({ path: z.string().min(1) }), {
  id: 'file_stat',
  name: 'file_stat',
  category: 'Filesystem & Editing',
  permission: 'read',
  description: 'Return metadata for a workspace path: type, byte size, modified time and line count (for text files up to 512 KB).',
  handler: async (args, ctx): Promise<ToolResult> => {
    const { abs, rel } = await workspacePath(ctx, args.path)
    const info = await stat(abs)
    let lines: number | null = null
    if (info.isFile() && info.size <= MAX_READ_BYTES) {
      const buffer = await readFile(abs)
      if (!buffer.includes(0)) lines = buffer.toString('utf8').split(/\r?\n/).length
    }
    const data = {
      path: rel,
      type: info.isDirectory() ? 'directory' : info.isFile() ? 'file' : 'other',
      bytes: info.size,
      modified: info.mtime.toISOString(),
      created: info.birthtime.toISOString(),
      lines
    }
    return ok(`Stat ${rel}`, JSON.stringify(data, null, 2), data)
  }
})

export const fsTools: ToolDefinition[] = [
  readFileTool,
  readFileRangeTool,
  readMultipleFilesTool,
  writeFileTool,
  editFileTool,
  multiEditFileTool,
  applyDiffTool,
  appendFileTool,
  deleteFileTool,
  moveRenameTool,
  copyPathTool,
  fileStatTool
]

// Keep a reference so unused import warnings never matter if helpers change.
void relativeToWorkspace
void atomicWrite
void fail
