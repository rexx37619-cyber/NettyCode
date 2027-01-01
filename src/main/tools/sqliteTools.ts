import { readFile, stat } from 'node:fs/promises'
import { z } from 'zod'
import { clampText, fail, ok, requireRoot, workspacePath } from './shared'
import { defineTool, type ToolContext, type ToolResult } from './types'

interface SqliteDb {
  exec(sql: string): void
  prepare(sql: string): { all(...params: unknown[]): Record<string, unknown>[]; iterate?(...params: unknown[]): Iterable<Record<string, unknown>> }
  close(): void
}

async function openSqlite(ctx: ToolContext, dbPath: string): Promise<{ db: SqliteDb; rel: string }> {
  const root = requireRoot(ctx)
  const { abs, rel } = await workspacePath(ctx, dbPath)
  const info = await stat(abs)
  if (!info.isFile()) throw new Error(`${rel} is not a file.`)
  let sqlite: { DatabaseSync: new (location: string, options?: Record<string, unknown>) => SqliteDb }
  try {
    sqlite = (await import('node:sqlite')) as unknown as { DatabaseSync: new (location: string, options?: Record<string, unknown>) => SqliteDb }
  } catch {
    throw new Error('SQLite support is unavailable in this Electron runtime (node:sqlite module missing).')
  }
  let db: SqliteDb
  try {
    db = new sqlite.DatabaseSync(abs, { readOnly: true, allowExtension: false })
  } catch {
    db = new sqlite.DatabaseSync(abs, { readOnly: true })
  }
  db.exec('PRAGMA query_only = ON;')
  void root
  return { db, rel }
}

function withSqlite<T>(db: SqliteDb, fn: () => T): T {
  try {
    return fn()
  } finally {
    try {
      db.close()
    } catch {
      // ignore close errors
    }
  }
}

const sqliteListTablesTool = defineTool(z.object({ path: z.string().min(1) }), {
  id: 'sqlite_list_tables',
  name: 'sqlite_list_tables',
  category: 'SQLite & Local Knowledge',
  permission: 'read',
  description: 'List tables and views in a SQLite database file inside the workspace (opened read-only).',
  handler: async (args, ctx): Promise<ToolResult> => {
    const { db, rel } = await openSqlite(ctx, args.path)
    try {
      const rows = withSqlite(db, () =>
        db
          .prepare("SELECT name, type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name")
          .all()
      )
      const content = rows.length ? rows.map((row) => `${String(row.type).padEnd(5)}  ${String(row.name)}`).join('\n') : '(no tables or views)'
      return ok(`SQLite ${rel}: ${rows.length} table(s)/view(s)`, content, { tables: rows })
    } catch (error) {
      return fail('sqlite_error', error instanceof Error ? error.message : String(error))
    }
  }
})

const sqliteDescribeSchemaTool = defineTool(z.object({ path: z.string().min(1), table: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,80}$/, 'Invalid table name') }), {
  id: 'sqlite_describe_schema',
  name: 'sqlite_describe_schema',
  category: 'SQLite & Local Knowledge',
  permission: 'read',
  description: 'Describe one SQLite table: CREATE statement, columns, types, NOT NULL, defaults and primary keys.',
  handler: async (args, ctx): Promise<ToolResult> => {
    const { db, rel } = await openSqlite(ctx, args.path)
    try {
      const result = withSqlite(db, () => {
        const found = db.prepare("SELECT sql FROM sqlite_master WHERE name = ? AND type IN ('table','view')").all(args.table)
        if (found.length === 0) return null
        const escaped = args.table.replace(/"/g, '""')
        const columns = db.prepare(`PRAGMA table_info("${escaped}")`).all()
        return { sql: String(found[0].sql ?? '').trim(), columns }
      })
      if (!result) return fail('not_found', `Table "${args.table}" was not found in ${rel}.`)
      const columns = result.columns
      const lines = [
        `Table ${args.table} in ${rel}:`,
        result.sql,
        '',
        'Columns:',
        ...columns.map((column) => `- ${String(column.name)} ${String(column.type || '(any)')}${column.pk ? ' PRIMARY KEY' : ''}${column.notnull ? ' NOT NULL' : ''}${column.dflt_value !== null && column.dflt_value !== undefined ? ` DEFAULT ${String(column.dflt_value)}` : ''}`)
      ]
      return ok(`Schema ${args.table} (${columns.length} columns)`, clampText(lines.join('\n'), 24_000), { columns })
    } catch (error) {
      return fail('sqlite_error', error instanceof Error ? error.message : String(error))
    }
  }
})

const FORBIDDEN_SQL = /\b(insert|update|delete|drop|alter|create|attach|detach|pragma|vacuum|replace|reindex|trigger|begin|commit|rollback|load_extension)\b/i

const sqliteQueryTool = defineTool(
  z.object({ path: z.string().min(1), sql: z.string().min(1).max(8000), limit: z.number().int().min(1).max(500).optional() }),
  {
    id: 'sqlite_query_readonly',
    name: 'sqlite_query_readonly',
    category: 'SQLite & Local Knowledge',
    permission: 'read',
    description: 'Run one read-only SELECT/WITH/EXPLAIN query against a workspace SQLite file (single statement enforced, writes rejected, read-only connection).',
    handler: async (args, ctx): Promise<ToolResult> => {
      const sql = args.sql.trim()
      const withoutTrailing = sql.replace(/;\s*$/, '')
      if (withoutTrailing.includes(';')) return fail('multiple_statements', 'Only a single SQL statement is allowed.')
      if (!/^(select|with|explain)\b/i.test(withoutTrailing)) return fail('not_readonly', 'Only SELECT, WITH … SELECT or EXPLAIN queries are allowed.')
      if (FORBIDDEN_SQL.test(withoutTrailing.replace(/'[^']*'/g, "''"))) {
        return fail('write_blocked', 'That query contains a write or administrative keyword; sqlite_query_readonly only runs read-only SELECT queries.')
      }
      const { db, rel } = await openSqlite(ctx, args.path)
      try {
        const limit = args.limit ?? 100
        const result = withSqlite(db, () => {
          const statement = db.prepare(withoutTrailing)
          const rows: Record<string, unknown>[] = []
          let truncated = false
          if (typeof statement.iterate === 'function') {
            for (const row of statement.iterate()) {
              if (rows.length >= limit) {
                truncated = true
                break
              }
              rows.push(row)
            }
          } else {
            const all = statement.all()
            truncated = all.length > limit
            rows.push(...all.slice(0, limit))
          }
          return { rows, truncated }
        })
        const columns = result.rows.length ? Object.keys(result.rows[0]) : []
        const lines = result.rows.map((row) => columns.map((column) => (row[column] === null || row[column] === undefined ? 'NULL' : String(row[column]).slice(0, 120))).join(' | '))
        const content = result.rows.length ? `${columns.join(' | ')}\n${lines.join('\n')}${result.truncated ? `\n…(more rows not shown; limit ${limit})` : ''}` : '(0 rows)'
        return ok(`SQLite ${rel}: ${result.rows.length} row(s)${result.truncated ? '+' : ''}`, clampText(content, 30_000), { columns, rows: result.rows.length, truncated: result.truncated })
      } catch (error) {
        return fail('sqlite_error', error instanceof Error ? error.message : String(error))
      } finally {
        try {
          db.close()
        } catch {
          // ignore
        }
      }
    }
  }
)

const markdownOutlineTool = defineTool(z.object({ path: z.string().optional(), content: z.string().optional() }), {
  id: 'markdown_extract_outline',
  name: 'markdown_extract_outline',
  category: 'SQLite & Local Knowledge',
  permission: 'read',
  description: 'Extract the heading outline (level, line number, text) from Markdown, ignoring headings inside fenced code blocks.',
  handler: async (args, ctx): Promise<ToolResult> => {
    let text: string
    let label: string
    if (typeof args.content === 'string') {
      text = args.content
      label = '(inline content)'
    } else {
      if (!args.path) return fail('missing_input', 'Pass either path or content.')
      const { abs, rel } = await workspacePath(ctx, args.path)
      const info = await stat(abs)
      if (!info.isFile() || info.size > 1_000_000) return fail('unreadable', `${rel} is missing or larger than 1 MB.`)
      text = await readFile(abs, 'utf8')
      label = rel
    }
    const headings: { level: number; line: number; text: string }[] = []
    let fenced = false
    const lines = text.split(/\r?\n/)
    for (let index = 0; index < lines.length && headings.length < 200; index += 1) {
      const line = lines[index]
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced
        continue
      }
      if (fenced) continue
      const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
      if (match) headings.push({ level: match[1].length, line: index + 1, text: match[2].slice(0, 160) })
    }
    if (headings.length === 0) return ok(`Outline ${label}: 0 headings`, `${label} has no Markdown headings.`, { headings: [] })
    const content = headings.map((heading) => `${'  '.repeat(heading.level - 1)}L${heading.line}  ${'#'.repeat(heading.level)} ${heading.text}`).join('\n')
    return ok(`Outline ${label} (${headings.length} headings)`, content, { headings })
  }
})

export const sqliteTools = [sqliteListTablesTool, sqliteDescribeSchemaTool, sqliteQueryTool, markdownOutlineTool]
