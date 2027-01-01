import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { parse as parseToml } from 'smol-toml'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { z } from 'zod'
import { hunksToPatch } from '@shared/diff'
import { clampText, fail, hunksFor, ok, requireRoot, workspacePath } from './shared'
import { defineTool, type ToolContext, type ToolResult } from './types'

const MAX_INLINE = 1_000_000

async function readTextInput(ctx: ToolContext, args: { path?: string; content?: string }): Promise<{ text: string; label: string }> {
  if (typeof args.content === 'string') return { text: args.content, label: '(inline content)' }
  if (!args.path) throw new Error('Pass either path (workspace file) or content (inline string).')
  const { abs, rel } = await workspacePath(ctx, args.path)
  const info = await stat(abs)
  if (!info.isFile()) throw new Error(`${rel} is not a file.`)
  if (info.size > MAX_INLINE) throw new Error(`${rel} is larger than 1 MB.`)
  return { text: await readFile(abs, 'utf8'), label: rel }
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let inQuotes = false
  for (let index = 0; index < text.length; index += 1) {
    const ch = text[index]
    if (inQuotes) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          cell += '"'
          index += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
    } else if (ch === '\n') {
      row.push(cell)
      rows.push(row)
      row = []
      cell = ''
    } else if (ch !== '\r') {
      cell += ch
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell)
    rows.push(row)
  }
  return rows.filter((entry) => entry.some((value) => value.trim() !== ''))
}

function queryJson(parsed: unknown, query: string): unknown {
  const trimmed = query.trim()
  if (!trimmed || trimmed === '$' || trimmed === '.') return parsed
  const tokens: (string | number)[] = []
  const pattern = /\[(\d+)\]|\.?([A-Za-z0-9_$-]+)/g
  let match: RegExpExecArray | null
  let consumed = 0
  const normalized = trimmed.replace(/^\$\.?/, '')
  if (!normalized) return parsed
  while ((match = pattern.exec(normalized)) !== null) {
    if (match.index !== consumed) throw new Error(`Could not parse JSON query at: ${normalized.slice(consumed)}`)
    consumed = match.index + match[0].length
    if (match[1] !== undefined) tokens.push(Number(match[1]))
    else if (match[2] !== undefined) tokens.push(match[2])
  }
  if (consumed !== normalized.length) throw new Error(`Could not parse JSON query at: ${normalized.slice(consumed)}`)
  let current: unknown = parsed
  for (const token of tokens) {
    if (typeof token === 'number') {
      if (!Array.isArray(current) || token < 0 || token >= current.length) return undefined
      current = current[token]
    } else {
      if (current === null || typeof current !== 'object' || Array.isArray(current)) return undefined
      current = (current as Record<string, unknown>)[token]
    }
  }
  return current
}

const jsonQueryTool = defineTool(z.object({ path: z.string().optional(), content: z.string().optional(), query: z.string().max(300).optional() }), {
  id: 'json_query',
  name: 'json_query',
  category: 'Data & Structured Formats',
  permission: 'read',
  description: 'Parse JSON from a workspace file or inline content and read one value with a simple path query like "scripts.build" or "items[0].name".',
  handler: async (args, ctx): Promise<ToolResult> => {
    const { text, label } = await readTextInput(ctx, args)
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (error) {
      return fail('invalid_json', error instanceof Error ? error.message : 'Invalid JSON')
    }
    const value = queryJson(parsed, args.query ?? '')
    if (value === undefined) return fail('not_found', `No value at query "${args.query}" in ${label}.`)
    const rendered = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
    return ok(`json_query ${label}${args.query ? ` → ${args.query}` : ''}`, clampText(rendered, 30_000), { value })
  }
})

const jsonFormatTool = defineTool(
  z.object({ path: z.string().optional(), content: z.string().optional(), indent: z.number().int().min(0).max(8).optional() }),
  {
    id: 'json_validate_format',
    name: 'json_validate_format',
    category: 'Data & Structured Formats',
    permission: 'read',
    description: 'Validate JSON and return it pretty-printed (read-only — nothing is written to disk). Reports syntax errors clearly.',
    handler: async (args, ctx): Promise<ToolResult> => {
      const { text, label } = await readTextInput(ctx, args)
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch (error) {
        return fail('invalid_json', `${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
      }
      const formatted = JSON.stringify(parsed, null, args.indent ?? 2)
      const keys = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.keys(parsed as Record<string, unknown>).length : null
      return ok(`Valid JSON (${label})`, `Valid JSON · ${formatted.length} bytes formatted${keys !== null ? ` · ${keys} top-level keys` : ''}\n\n${clampText(formatted, 24_000)}`, { bytes: formatted.length, keys })
    }
  }
)

const yamlTool = defineTool(z.object({ path: z.string().optional(), content: z.string().optional(), format: z.enum(['json', 'yaml']).optional() }), {
  id: 'yaml_parse_dump',
  name: 'yaml_parse_dump',
  category: 'Data & Structured Formats',
  permission: 'read',
  description: 'Parse YAML (workspace file or inline) and dump it as formatted JSON or normalized YAML.',
  handler: async (args, ctx): Promise<ToolResult> => {
    const { text, label } = await readTextInput(ctx, args)
    let parsed: unknown
    try {
      parsed = parseYaml(text)
    } catch (error) {
      return fail('invalid_yaml', error instanceof Error ? error.message : 'Invalid YAML')
    }
    const dump = args.format === 'yaml' ? stringifyYaml(parsed) : JSON.stringify(parsed, null, 2)
    return ok(`YAML parsed (${label})`, clampText(dump, 30_000), { format: args.format ?? 'json' })
  }
})

const tomlTool = defineTool(z.object({ path: z.string().optional(), content: z.string().optional() }), {
  id: 'toml_parse',
  name: 'toml_parse',
  category: 'Data & Structured Formats',
  permission: 'read',
  description: 'Parse TOML (pyproject.toml, Cargo.toml, config.toml…) and return JSON.',
  handler: async (args, ctx): Promise<ToolResult> => {
    const { text, label } = await readTextInput(ctx, args)
    try {
      const parsed = parseToml(text)
      return ok(`TOML parsed (${label})`, clampText(JSON.stringify(parsed, null, 2), 30_000), { parsed })
    } catch (error) {
      return fail('invalid_toml', error instanceof Error ? error.message : 'Invalid TOML')
    }
  }
})

const csvFilterTool = defineTool(
  z.object({ path: z.string().optional(), content: z.string().optional(), column: z.string().optional(), contains: z.string().optional(), limit: z.number().int().min(1).max(200).optional() }),
  {
    id: 'csv_inspect_filter',
    name: 'csv_inspect_filter',
    category: 'Data & Structured Formats',
    permission: 'read',
    description: 'Inspect a CSV file: columns, row count, and optional case-insensitive row filtering by substring in one column (or any column).',
    handler: async (args, ctx): Promise<ToolResult> => {
      const { text, label } = await readTextInput(ctx, args)
      if (text.length > 1_500_000) return fail('too_large', 'CSV is larger than 1.5 MB.')
      const rows = parseCsv(text)
      if (rows.length === 0) return fail('empty_csv', `${label} has no rows.`)
      const headers = rows[0].map((header) => header.trim())
      const dataRows = rows.slice(1)
      let columnIndex: number | null = null
      if (args.column) {
        columnIndex = headers.findIndex((header) => header.toLowerCase() === args.column!.toLowerCase())
        if (columnIndex < 0) return fail('no_column', `Column "${args.column}" not found.`, `Available columns: ${headers.join(', ')}`)
      }
      const needle = args.contains?.toLowerCase() ?? ''
      const filtered = needle
        ? dataRows.filter((row) => (columnIndex !== null ? (row[columnIndex] ?? '').toLowerCase().includes(needle) : row.some((cell) => cell.toLowerCase().includes(needle))))
        : dataRows
      const limit = args.limit ?? 20
      const show = filtered.slice(0, limit)
      const lines = [headers.join(' | '), ...show.map((row) => headers.map((_h, index) => (row[index] ?? '').replace(/\|/g, '\\|').slice(0, 80)).join(' | '))]
      const summary = `${label}: ${dataRows.length} row(s), ${headers.length} column(s); showing ${show.length}${needle ? ` matching "${args.contains}"` : ''}`
      return ok(summary, `${summary}\n${lines.join('\n')}${filtered.length > limit ? `\n…(${filtered.length - limit} more rows)` : ''}`, { columns: headers, totalRows: dataRows.length, matched: filtered.length, rows: show })
    }
  }
)

const csvToJsonTool = defineTool(z.object({ path: z.string().optional(), content: z.string().optional(), limit: z.number().int().min(1).max(500).optional(), indent: z.number().int().min(0).max(4).optional() }), {
  id: 'csv_to_json',
  name: 'csv_to_json',
  category: 'Data & Structured Formats',
  permission: 'read',
  description: 'Convert a CSV (file or inline) into a JSON array of objects keyed by the header row.',
  handler: async (args, ctx): Promise<ToolResult> => {
    const { text, label } = await readTextInput(ctx, args)
    const rows = parseCsv(text)
    if (rows.length < 2) return fail('empty_csv', `${label} needs a header row and at least one data row.`)
    const headers = rows[0].map((header, index) => header.trim() || `column_${index + 1}`)
    const limit = args.limit ?? 200
    const items = rows.slice(1, limit + 1).map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ''])))
    const json = JSON.stringify(items, null, args.indent ?? 2)
    return ok(`CSV → JSON (${items.length} rows)`, clampText(json, 40_000), { count: items.length })
  }
})

const xmlInspectTool = defineTool(z.object({ path: z.string().optional(), content: z.string().optional() }), {
  id: 'xml_inspect',
  name: 'xml_inspect',
  category: 'Data & Structured Formats',
  permission: 'read',
  description: 'Inspect XML structure without external entities: root element, tag frequency counts, distinct attributes and a text sample.',
  handler: async (args, ctx): Promise<ToolResult> => {
    const { text, label } = await readTextInput(ctx, args)
    if (text.length > 1_000_000) return fail('too_large', 'XML is larger than 1 MB.')
    const cleaned = text.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<!DOCTYPE[^>]*>/gi, '')
    const rootMatch = /<([A-Za-z_][\w:.-]*)[\s>]/.exec(cleaned)
    if (!rootMatch) return fail('invalid_xml', `${label} does not contain any XML elements.`)
    const tagCounts = new Map<string, number>()
    const attributes = new Set<string>()
    const tagRegex = /<([A-Za-z_][\w:.-]*)((?:\s+[^<>]*?)?)\/?>/g
    let tagMatch: RegExpExecArray | null
    let tagTotal = 0
    while ((tagMatch = tagRegex.exec(cleaned)) !== null && tagTotal < 20_000) {
      tagTotal += 1
      const name = tagMatch[1]
      tagCounts.set(name, (tagCounts.get(name) ?? 0) + 1)
      const attrRegex = /([A-Za-z_:][\w:.-]*)\s*=\s*["']/g
      let attrMatch: RegExpExecArray | null
      while ((attrMatch = attrRegex.exec(tagMatch[2] ?? '')) !== null) attributes.add(attrMatch[1])
    }
    const topTags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)
    const textSample = cleaned.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400)
    const lines = [
      `Root element: <${rootMatch[1]}>`,
      `Elements scanned: ${tagTotal} (${tagCounts.size} distinct tags)`,
      `Tags: ${topTags.map(([name, count]) => `${name}×${count}`).join(', ')}`,
      `Attributes: ${[...attributes].slice(0, 40).join(', ') || '(none)'}`,
      `Text sample: ${textSample || '(none)'}`
    ]
    return ok(`XML inspect (${label})`, lines.join('\n'), { root: rootMatch[1], tags: Object.fromEntries(topTags), attributes: [...attributes] })
  }
})

const regexTestTool = defineTool(
  z.object({ pattern: z.string().min(1).max(200), flags: z.string().max(6).optional(), text: z.string().max(30_000) }),
  {
    id: 'regex_test',
    name: 'regex_test',
    category: 'Data & Structured Formats',
    permission: 'read',
    description: 'Test a JavaScript regular expression against sample text: returns matches, indices and capture groups (max 50 matches).',
    handler: async (args): Promise<ToolResult> => {
      if (/\([^)]*[+*][^)]*\)[+*{]/.test(args.pattern.replace(/\\\(/g, ''))) {
        return fail('unsafe_pattern', 'Nested quantifiers are rejected to avoid catastrophic backtracking.')
      }
      const flags = Array.from(new Set(`${args.flags ?? ''}g`.replace(/[^dgimsuvy]/g, '').split(''))).join('')
      let regex: RegExp
      try {
        regex = new RegExp(args.pattern, flags)
      } catch (error) {
        return fail('invalid_regex', error instanceof Error ? error.message : 'Invalid regular expression')
      }
      const matches: { index: number; match: string; groups: string[] }[] = []
      let match: RegExpExecArray | null
      while ((match = regex.exec(args.text)) !== null && matches.length < 50) {
        matches.push({ index: match.index, match: match[0].slice(0, 200), groups: match.slice(1).map((group) => (group ?? '').slice(0, 120)) })
        if (match[0] === '') regex.lastIndex += 1
      }
      const content = matches.length
        ? `${matches.length} match(es):\n${matches.map((item) => `@${item.index}: ${JSON.stringify(item.match)}${item.groups.length ? ` groups=${JSON.stringify(item.groups)}` : ''}`).join('\n')}`
        : 'No matches.'
      return ok(`regex ${matches.length} match(es)`, content, { matches })
    }
  }
)

const textDiffTool = defineTool(
  z.object({ a: z.string().max(100_000), b: z.string().max(100_000), context: z.number().int().min(0).max(10).optional() }),
  {
    id: 'text_diff_strings',
    name: 'text_diff_strings',
    category: 'Data & Structured Formats',
    permission: 'read',
    description: 'Compare two text strings and return a unified diff.',
    handler: async (args): Promise<ToolResult> => {
      if (args.a === args.b) return ok('No differences', 'The two strings are identical.', { identical: true })
      const hunks = hunksFor('a', args.a, args.b)
      const patch = hunksToPatch('a', hunks)
      return ok(`Diff: ${hunks.length} hunk(s)`, clampText(patch, 30_000), { hunks: hunks.length })
    }
  }
)

const hashTool = defineTool(
  z.object({ operation: z.enum(['sha256', 'md5', 'base64_encode', 'base64_decode', 'url_encode', 'url_decode']), text: z.string().max(200_000) }),
  {
    id: 'hash_encode_decode',
    name: 'hash_encode_decode',
    category: 'Data & Structured Formats',
    permission: 'read',
    description: 'Compute sha256/md5 hashes or base64/url encode and decode a string.',
    handler: async (args): Promise<ToolResult> => {
      let output: string
      if (args.operation === 'sha256') output = createHash('sha256').update(args.text, 'utf8').digest('hex')
      else if (args.operation === 'md5') output = createHash('md5').update(args.text, 'utf8').digest('hex')
      else if (args.operation === 'base64_encode') output = Buffer.from(args.text, 'utf8').toString('base64')
      else if (args.operation === 'base64_decode') {
        const clean = args.text.replace(/\s+/g, '')
        if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 !== 0) return fail('invalid_base64', 'That is not valid base64 text.')
        output = Buffer.from(clean, 'base64').toString('utf8')
      } else if (args.operation === 'url_encode') output = encodeURIComponent(args.text)
      else {
        try {
          output = decodeURIComponent(args.text)
        } catch {
          return fail('invalid_url_encoding', 'That string contains invalid percent-encoding.')
        }
      }
      return ok(`${args.operation}: ${output.slice(0, 24)}`, clampText(output, 30_000), { operation: args.operation, output })
    }
  }
)

export const dataTools = [
  jsonQueryTool,
  jsonFormatTool,
  yamlTool,
  tomlTool,
  csvFilterTool,
  csvToJsonTool,
  xmlInspectTool,
  regexTestTool,
  textDiffTool,
  hashTool
]
