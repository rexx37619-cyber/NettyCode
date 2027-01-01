import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { globSearch, grepSearch } from '../workspace/search'
import { loadWorkspaceMatcher } from '../workspace/ignore'
import { listWorkspaceFiles } from '../workspace/tree'
import { canonicalRoot, relativeToWorkspace } from '../security/pathGuard'
import { requireRoot, workspacePath, ok } from './shared'
import { defineTool, type ToolDefinition, type ToolResult } from './types'

const listDirTool = defineTool(z.object({ path: z.string().optional() }), {
  id: 'list_dir',
  name: 'list_dir',
  category: 'Directories & Search',
  permission: 'read',
  core: true,
  description: 'List entries in a workspace directory (ignored folders hidden, up to 250 entries).',
  handler: async (args, ctx): Promise<ToolResult> => {
    const { abs, rel } = await workspacePath(ctx, args.path ?? '.')
    const info = await stat(abs)
    if (!info.isDirectory()) throw new Error(`${rel} is not a directory.`)
    const root = await canonicalRoot(requireRoot(ctx))
    const matcher = await loadWorkspaceMatcher(root)
    const entries = await readdir(abs, { withFileTypes: true })
    const rows: string[] = []
    let hidden = 0
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() && !entry.isFile()) continue
      const childRel = relativeToWorkspace(root, join(abs, entry.name))
      if (matcher.ignores(childRel, entry.isDirectory())) {
        hidden += 1
        continue
      }
      if (rows.length >= 250) {
        hidden += 1
        continue
      }
      rows.push(entry.isDirectory() ? `${entry.name}/` : entry.name)
    }
    return ok(`List ${rel}`, `${rel}/\n${rows.join('\n')}${hidden ? `\n…(${hidden} ignored or truncated entries)` : ''}`)
  }
})

const dirTreeTool = defineTool(
  z.object({ path: z.string().optional(), depth: z.number().int().min(1).max(6).optional(), max_entries: z.number().int().min(10).max(800).optional() }),
  {
    id: 'dir_tree',
    name: 'dir_tree',
    category: 'Directories & Search',
    permission: 'read',
    description: 'Render an indented directory tree for a workspace folder (depth 1–6, default 2; ignored folders hidden).',
    handler: async (args, ctx): Promise<ToolResult> => {
      const root = await canonicalRoot(requireRoot(ctx))
      const start = await workspacePath(ctx, args.path ?? '.')
      const matcher = await loadWorkspaceMatcher(root)
      const maxDepth = args.depth ?? 2
      const maxEntries = args.max_entries ?? 200
      const lines: string[] = [start.rel === '.' ? `${root.split(/[\\/]/).pop() ?? 'workspace'}/` : `${start.rel}/`]
      let count = 0
      let truncated = false
      const walk = async (absDir: string, prefix: string, level: number): Promise<void> => {
        if (level > maxDepth || truncated) return
        let entries
        try {
          entries = await readdir(absDir, { withFileTypes: true })
        } catch {
          return
        }
        const visible = entries
          .filter((entry) => entry.isDirectory() || entry.isFile())
          .sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1))
        for (const entry of visible) {
          if (count >= maxEntries) {
            truncated = true
            return
          }
          const childRel = relativeToWorkspace(root, join(absDir, entry.name))
          if (matcher.ignores(childRel, entry.isDirectory())) continue
          count += 1
          lines.push(`${prefix}${entry.isDirectory() ? `${entry.name}/` : entry.name}`)
          if (entry.isDirectory()) await walk(join(absDir, entry.name), `${prefix}  `, level + 1)
        }
      }
      await walk(start.abs, '  ', 1)
      if (truncated) lines.push(`…(truncated at ${maxEntries} entries)`)
      return ok(`Tree ${start.rel} (${count} entries)`, lines.join('\n'), { entries: count, truncated })
    }
  }
)

const globSearchTool = defineTool(z.object({ pattern: z.string().min(1), path: z.string().optional() }), {
  id: 'glob_search',
  name: 'glob_search',
  category: 'Directories & Search',
  permission: 'read',
  core: true,
  description: 'Find workspace files by glob pattern (supports *, **, ?, {a,b}), optionally scoped to a subfolder.',
  handler: async (args, ctx): Promise<ToolResult> => {
    const root = requireRoot(ctx)
    const result = await globSearch(root, args.pattern, args.path ?? '.')
    return ok(
      `Glob ${args.pattern} (${result.files.length})`,
      result.files.length ? `${result.files.join('\n')}${result.truncated ? '\n…(truncated at 200 matches)' : ''}` : 'No files matched.',
      { count: result.files.length, files: result.files }
    )
  }
})

const grepSearchTool = defineTool(z.object({ query: z.string().min(1), glob: z.string().optional() }), {
  id: 'grep_search',
  name: 'grep_search',
  category: 'Directories & Search',
  permission: 'read',
  core: true,
  description: 'Search workspace text files for a regular expression (case-insensitive), optionally filtered by a glob.',
  handler: async (args, ctx): Promise<ToolResult> => {
    const root = requireRoot(ctx)
    const result = await grepSearch(root, args.query, { glob: args.glob })
    const body = result.matches.map((match) => `${match.path}:${match.line}: ${match.text}`).join('\n')
    return ok(
      `Grep “${args.query}” (${result.matches.length})`,
      result.matches.length ? `${body}${result.truncated ? '\n…(truncated at 80 matches)' : ''}` : 'No matches.',
      { count: result.matches.length, matches: result.matches }
    )
  }
})

const grepCountTool = defineTool(z.object({ query: z.string().min(1), glob: z.string().optional() }), {
  id: 'grep_count',
  name: 'grep_count',
  category: 'Directories & Search',
  permission: 'read',
  description: 'Count matches of a regular expression per file (up to 600 matches scanned) without dumping every line.',
  handler: async (args, ctx): Promise<ToolResult> => {
    const root = requireRoot(ctx)
    const result = await grepSearch(root, args.query, { glob: args.glob, maxResults: 600 })
    const counts = new Map<string, number>()
    for (const match of result.matches) counts.set(match.path, (counts.get(match.path) ?? 0) + 1)
    const rows = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([file, count]) => `${count}\t${file}`)
    return ok(
      `Count “${args.query}” (${result.matches.length} in ${counts.size} files)`,
      rows.length ? `${rows.join('\n')}${result.truncated ? '\n…(stopped at 600 matches)' : ''}` : 'No matches.',
      { total: result.matches.length, files: Object.fromEntries(counts) }
    )
  }
})

const findLargeFilesTool = defineTool(
  z.object({ limit: z.number().int().min(1).max(50).optional(), min_bytes: z.number().int().min(0).optional() }),
  {
    id: 'find_large_files',
    name: 'find_large_files',
    category: 'Directories & Search',
    permission: 'read',
    description: 'List the largest files in the workspace (defaults: top 15 files of at least 1 KB).',
    handler: async (args, ctx): Promise<ToolResult> => {
      const root = requireRoot(ctx)
      const files = await listWorkspaceFiles(root)
      const minBytes = args.min_bytes ?? 1024
      const rows: { path: string; bytes: number }[] = []
      for (const file of files) {
        try {
          const info = await stat(join(root, file))
          if (info.isFile() && info.size >= minBytes) rows.push({ path: file, bytes: info.size })
        } catch {
          // skip unreadable
        }
      }
      rows.sort((a, b) => b.bytes - a.bytes)
      const top = rows.slice(0, args.limit ?? 15)
      const fmt = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${(bytes / 1024).toFixed(1)} KB`)
      const content = top.length ? top.map((row) => `${fmt(row.bytes).padStart(9)}  ${row.path}`).join('\n') : 'No files matched.'
      return ok(`Large files (${top.length})`, content, { files: top })
    }
  }
)

const findDuplicateFilesTool = defineTool(z.object({ min_bytes: z.number().int().min(0).optional() }), {
  id: 'find_duplicate_files',
  name: 'find_duplicate_files',
  category: 'Directories & Search',
  permission: 'read',
  description: 'Detect duplicate files in the workspace by SHA-256 content hash (files up to 4 MB).',
  handler: async (args, ctx): Promise<ToolResult> => {
    const root = requireRoot(ctx)
    const files = await listWorkspaceFiles(root)
    const minBytes = args.min_bytes ?? 1
    const bySize = new Map<number, string[]>()
    for (const file of files) {
      try {
        const info = await stat(join(root, file))
        if (!info.isFile() || info.size < minBytes || info.size > 4 * 1024 * 1024) continue
        const list = bySize.get(info.size) ?? []
        list.push(file)
        bySize.set(info.size, list)
      } catch {
        // skip
      }
    }
    const byHash = new Map<string, { bytes: number; files: string[] }>()
    for (const [size, list] of bySize) {
      if (list.length < 2) continue
      for (const file of list) {
        try {
          const buffer = await readFile(join(root, file))
          const hash = createHash('sha256').update(buffer).digest('hex')
          const entry = byHash.get(hash) ?? { bytes: size, files: [] }
          entry.files.push(file)
          byHash.set(hash, entry)
        } catch {
          // skip
        }
      }
    }
    const groups = [...byHash.values()].filter((entry) => entry.files.length > 1)
    const reclaimable = groups.reduce((sum, group) => sum + group.bytes * (group.files.length - 1), 0)
    const content = groups.length
      ? `${groups.length} duplicate group(s), ${(reclaimable / 1024).toFixed(1)} KB reclaimable:\n${groups
          .slice(0, 40)
          .map((group) => `• ${(group.bytes / 1024).toFixed(1)} KB each:\n  ${group.files.join('\n  ')}`)
          .join('\n')}`
      : 'No duplicate files found.'
    return ok(`Duplicates (${groups.length} groups)`, content, { groups: groups.slice(0, 40), reclaimableBytes: reclaimable })
  }
})

interface SymbolHit {
  path: string
  line: number
  kind: string
  name: string
}

const SYMBOL_RULES: Record<string, { kind: string; regex: RegExp }[]> = {
  ts: [
    { kind: 'function', regex: /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/ },
    { kind: 'class', regex: /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/ },
    { kind: 'interface', regex: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/ },
    { kind: 'type', regex: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*[=<]/ },
    { kind: 'const', regex: /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/ },
    { kind: 'const', regex: /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function/ }
  ],
  py: [
    { kind: 'class', regex: /^\s*class\s+([A-Za-z_]\w*)/ },
    { kind: 'function', regex: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/ }
  ],
  luau: [
    { kind: 'function', regex: /^\s*(?:local\s+)?function\s+([A-Za-z_][\w.:]*)/ },
    { kind: 'const', regex: /^\s*local\s+([A-Za-z_]\w*)\s*=\s*function\b/ }
  ],
  cs: [
    { kind: 'type', regex: /^\s*(?:(?:public|private|protected|internal|static|abstract|sealed|partial)\s+)*(?:class|interface|struct|enum|record)\s+([A-Za-z_]\w*)/ },
    {
      kind: 'method',
      regex: /^\s*(?:public|private|protected|internal)\s+(?:static\s+|virtual\s+|override\s+|async\s+|sealed\s+|partial\s+)*[\w<>[\],.?]+\s+([A-Za-z_]\w*)\s*\(/
    }
  ]
}

function langKeyForPath(file: string): keyof typeof SYMBOL_RULES | null {
  const lower = file.toLowerCase()
  if (/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(lower)) return 'ts'
  if (lower.endsWith('.py')) return 'py'
  if (/\.(lua|luau)$/.test(lower)) return 'luau'
  if (lower.endsWith('.cs')) return 'cs'
  return null
}

const searchSymbolsTool = defineTool(
  z.object({
    name: z.string().max(120).optional(),
    kind: z.enum(['all', 'function', 'class', 'interface', 'type', 'const', 'method']).optional(),
    glob: z.string().max(120).optional()
  }),
  {
    id: 'search_symbols',
    name: 'search_symbols',
    category: 'Directories & Search',
    permission: 'read',
    description: 'Find function, class, interface, type, const and method definitions in TS/JS, Python, Luau and C# files by name substring.',
    handler: async (args, ctx): Promise<ToolResult> => {
      const root = requireRoot(ctx)
      const files = await listWorkspaceFiles(root)
      const needle = (args.name ?? '').trim().toLowerCase()
      const kindFilter = args.kind && args.kind !== 'all' ? args.kind : null
      const globLower = args.glob?.toLowerCase().replace(/\*/g, '')
      const hits: SymbolHit[] = []
      for (const file of files) {
        if (hits.length >= 120) break
        if (globLower && !file.toLowerCase().endsWith(globLower)) continue
        const lang = langKeyForPath(file)
        if (!lang) continue
        let text: string
        try {
          const info = await stat(join(root, file))
          if (info.size > 400 * 1024) continue
          text = await readFile(join(root, file), 'utf8')
        } catch {
          continue
        }
        const lines = text.split(/\r?\n/)
        for (let index = 0; index < lines.length && lines[index].length < 400; index += 1) {
          const line = lines[index]
          if (!line.trim()) continue
          for (const rule of SYMBOL_RULES[lang]) {
            if (kindFilter && rule.kind !== kindFilter) continue
            const match = rule.regex.exec(line)
            if (!match) continue
            const symbol = match[1]
            if (needle && !symbol.toLowerCase().includes(needle)) continue
            hits.push({ path: file, line: index + 1, kind: rule.kind, name: symbol })
            if (hits.length >= 120) break
          }
          if (hits.length >= 120) break
        }
      }
      const content = hits.length
        ? hits.map((hit) => `${hit.path}:${hit.line}: [${hit.kind}] ${hit.name}`).join('\n') + (hits.length >= 120 ? '\n…(truncated at 120 symbols)' : '')
        : 'No matching symbols found.'
      return ok(`Symbols (${hits.length})`, content, { symbols: hits })
    }
  }
)

export const searchTools: ToolDefinition[] = [
  listDirTool,
  dirTreeTool,
  globSearchTool,
  grepSearchTool,
  grepCountTool,
  findLargeFilesTool,
  findDuplicateFilesTool,
  searchSymbolsTool
]
