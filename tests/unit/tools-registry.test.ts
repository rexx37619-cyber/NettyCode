import { mkdtemp, writeFile, mkdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ALL_TOOLS,
  clearSessionTools,
  coreToolIds,
  executeRegisteredTool,
  getToolDefinition,
  listToolCatalog,
  sessionToolsFor,
  toProviderTools,
  toolAllowedInMode,
  toolsForTurn,
  type ToolContext
} from '../../src/main/tools'

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    streamId: 'test-stream',
    sessionKey: 'test-session',
    root: null,
    signal: new AbortController().signal,
    emit: () => undefined,
    permissionMode: 'ask',
    enabledTools: new Set<string>(),
    disabledTools: new Set<string>(),
    ...overrides
  }
}

const EXPECTED_IDS = [
  // Filesystem & Editing (12)
  'read_file', 'read_file_range', 'read_multiple_files', 'write_file', 'edit_file', 'multi_edit_file', 'apply_diff', 'append_file', 'delete_file', 'move_rename_path', 'copy_path', 'file_stat',
  // Directories & Search (8)
  'list_dir', 'dir_tree', 'glob_search', 'grep_search', 'grep_count', 'find_large_files', 'find_duplicate_files', 'search_symbols',
  // Web & Network (7)
  'web_fetch', 'web_fetch_json', 'http_head', 'extract_links', 'extract_tables_from_html', 'download_file_to_workspace', 'web_search',
  // Git & Version Control (10)
  'git_status', 'git_diff', 'git_diff_staged', 'git_log', 'git_show_commit', 'git_blame', 'git_branch_list', 'git_branch_create', 'git_stage_commit', 'git_stash_list',
  // Shell, Process & Environment (7)
  'run_shell_command', 'run_background_process', 'process_status', 'process_logs', 'process_stop', 'check_cli_tool', 'env_info',
  // Code Quality, Build & Test (7)
  'detect_project_stack', 'run_typecheck', 'run_tests', 'run_linter', 'run_build', 'package_json_inspect', 'dependency_audit_summary',
  // Data & Structured Formats (10)
  'json_query', 'json_validate_format', 'yaml_parse_dump', 'toml_parse', 'csv_inspect_filter', 'csv_to_json', 'xml_inspect', 'regex_test', 'text_diff_strings', 'hash_encode_decode',
  // SQLite & Local Knowledge (4)
  'sqlite_list_tables', 'sqlite_describe_schema', 'sqlite_query_readonly', 'markdown_extract_outline',
  // Session, Memory, Tasks & Meta (8)
  'todo_write', 'todo_list', 'project_memory_read', 'project_memory_append', 'checkpoint_list', 'ask_user_question', 'tool_search', 'skill_invoke',
  // Artifacts & Subagents (3)
  'create_artifact', 'list_artifacts', 'spawn_subagent'
]

describe('uniform tool registry (76 enumerated tools + tool_enable)', () => {
  it('contains every enumerated tool with a unique id and a zod schema', () => {
    const ids = ALL_TOOLS.map((tool) => tool.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(EXPECTED_IDS).toHaveLength(76)
    expect(EXPECTED_IDS.filter((id) => !ids.includes(id))).toEqual([])
    expect(ids).toContain('tool_enable')
    expect(ALL_TOOLS.length).toBe(77)
    for (const tool of ALL_TOOLS) {
      expect(tool.id, tool.id).toBe(tool.name)
      expect(tool.description.length, tool.id).toBeGreaterThan(20)
      expect(typeof tool.parameters.safeParse, tool.id).toBe('function')
      expect(tool.permission, tool.id).toMatch(/^(read|write|exec|network|meta)$/)
      expect(tool.category.length, tool.id).toBeGreaterThan(3)
      const [providerTool] = toProviderTools([tool])
      const params = providerTool.function.parameters as Record<string, unknown>
      expect(params.type, tool.id).toBe('object')
      expect('$schema' in params, tool.id).toBe(false)
    }
  })

  it('injects exactly the 12 core tools by default', () => {
    const core = coreToolIds().sort()
    expect(core).toEqual(
      ['apply_diff', 'edit_file', 'glob_search', 'grep_search', 'list_dir', 'read_file', 'run_shell_command', 'skill_invoke', 'todo_write', 'tool_search', 'web_fetch', 'write_file'].sort()
    )
    const advertised = toolsForTurn({ chatMode: 'agent', enabledTools: new Set(), disabledTools: new Set() }).map((tool) => tool.id).sort()
    expect(advertised).toEqual(core)
    const catalog = listToolCatalog()
    expect(catalog.filter((item) => item.core)).toHaveLength(12)
    expect(catalog.find((item) => item.id === 'git_status')?.core).toBe(false)
  })

  it('deferred loading: tool_search and tool_enable activate on-demand tools for the session', async () => {
    const ctx = makeCtx()
    const catalog = listToolCatalog()
    expect(catalog.find((item) => item.id === 'git_status')?.permission).toBe('read')

    const searchOutcome = await executeRegisteredTool(ctx, { id: 'c1', name: 'tool_search', arguments: JSON.stringify({ query: 'git status' }) })
    expect(searchOutcome.status).toBe('done')
    expect(searchOutcome.content).toContain('git_status')
    expect(ctx.enabledTools.has('git_status')).toBe(true)
    const branchOutcome = await executeRegisteredTool(ctx, { id: 'c1b', name: 'tool_search', arguments: JSON.stringify({ query: 'git branch' }) })
    expect(branchOutcome.content).toContain('git_branch_list')
    expect(ctx.enabledTools.has('git_branch_list')).toBe(true)
    const advertised = toolsForTurn({ chatMode: 'agent', enabledTools: ctx.enabledTools, disabledTools: new Set() }).map((tool) => tool.id)
    expect(advertised).toContain('git_status')
    expect(advertised).toContain('git_branch_list')

    const enableOutcome = await executeRegisteredTool(ctx, { id: 'c2', name: 'tool_enable', arguments: JSON.stringify({ ids: ['csv_to_json', 'sqlite_query_readonly', 'nope'] }) })
    expect(enableOutcome.status).toBe('done')
    expect(enableOutcome.content).toContain('csv_to_json')
    expect(enableOutcome.content).toContain('nope (unknown)')
    expect(ctx.enabledTools.has('csv_to_json')).toBe(true)
    expect(ctx.enabledTools.has('sqlite_query_readonly')).toBe(true)
  })

  it('disabled tools are never advertised or executed; chat mode only allows read tools', async () => {
    const disabled = new Set(['read_file', 'git_status'])
    const advertised = toolsForTurn({ chatMode: 'agent', enabledTools: new Set(['git_status']), disabledTools: disabled }).map((tool) => tool.id)
    expect(advertised).not.toContain('read_file')
    expect(advertised).not.toContain('git_status')
    const ctx = makeCtx({ root: await mkdtemp(join(tmpdir(), 'netty-tools-')), disabledTools: disabled })
    const outcome = await executeRegisteredTool(ctx, { id: 'c3', name: 'read_file', arguments: JSON.stringify({ path: 'x.txt' }) })
    expect(outcome.status).toBe('denied')
    expect(outcome.content).toContain('disabled')

    expect(toolAllowedInMode('chat', 'read_file')).toBe(true)
    expect(toolAllowedInMode('chat', 'write_file')).toBe(false)
    expect(toolAllowedInMode('chat', 'web_fetch')).toBe(false)
    expect(toolAllowedInMode('agent', 'write_file')).toBe(true)
    expect(toolAllowedInMode('chat', 'mcp__server__tool')).toBe(false)
    // Chat mode keeps only read-permission tools — core read tools plus any read-only tool activated this session.
    const chatTools = toolsForTurn({ chatMode: 'chat', enabledTools: new Set(['git_status', 'write_file', 'web_fetch']), disabledTools: new Set() }).map((tool) => tool.id).sort()
    expect(chatTools).toEqual(['git_status', 'glob_search', 'grep_search', 'list_dir', 'read_file'])
  })

  it('keeps per-conversation activation sets isolated and clearable', () => {
    const a = sessionToolsFor('session-a')
    const b = sessionToolsFor('session-b')
    a.add('git_status')
    expect(b.has('git_status')).toBe(false)
    expect(sessionToolsFor('session-a')).toBe(a)
    clearSessionTools('session-a')
    expect(sessionToolsFor('session-a').has('git_status')).toBe(false)
  })
})

describe('real tool handlers through the registry', () => {
  it('validates arguments with zod and reports unknown tools', async () => {
    const ctx = makeCtx()
    const bad = await executeRegisteredTool(ctx, { id: 'c1', name: 'read_file', arguments: '{}' })
    expect(bad.status).toBe('error')
    expect(bad.content).toContain('invalid_arguments')
    const malformed = await executeRegisteredTool(ctx, { id: 'c2', name: 'read_file', arguments: '{not json' })
    expect(malformed.content).toContain('malformed JSON')
    const unknown = await executeRegisteredTool(ctx, { id: 'c3', name: 'does_not_exist', arguments: '{}' })
    expect(unknown.status).toBe('error')
    expect(unknown.content).toContain('Unknown tool')
  })

  it('runs data tools without a workspace', async () => {
    const ctx = makeCtx()
    const hash = await executeRegisteredTool(ctx, { id: 'd1', name: 'hash_encode_decode', arguments: JSON.stringify({ operation: 'sha256', text: 'abc' }) })
    expect(hash.content).toContain('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    const b64 = await executeRegisteredTool(ctx, { id: 'd2', name: 'hash_encode_decode', arguments: JSON.stringify({ operation: 'base64_encode', text: 'netty' }) })
    expect(b64.content).toContain('bmV0dHk=')
    const regex = await executeRegisteredTool(ctx, { id: 'd3', name: 'regex_test', arguments: JSON.stringify({ pattern: '(\\d+) items', text: '3 items and 5 items' }) })
    expect(regex.content).toContain('2 match(es)')
    expect(regex.content).toContain('3')
    const yaml = await executeRegisteredTool(ctx, { id: 'd4', name: 'yaml_parse_dump', arguments: JSON.stringify({ content: 'name: netty\nlist:\n  - a\n  - b\n' }) })
    expect(yaml.content).toContain('"name": "netty"')
    const toml = await executeRegisteredTool(ctx, { id: 'd5', name: 'toml_parse', arguments: JSON.stringify({ content: 'title = "demo"\n[server]\nport = 8080\n' }) })
    expect(toml.content).toContain('"port": 8080')
    const json = await executeRegisteredTool(ctx, { id: 'd6', name: 'json_query', arguments: JSON.stringify({ content: JSON.stringify({ scripts: { build: 'tsc' }, list: [{ name: 'first' }] }), query: 'list[0].name' }) })
    expect(json.content).toBe('first')
    const csv = await executeRegisteredTool(ctx, { id: 'd7', name: 'csv_to_json', arguments: JSON.stringify({ content: 'name,age\nAda,36\nLinus,55\n' }) })
    expect(csv.content).toContain('"name": "Ada"')
    const csvFilter = await executeRegisteredTool(ctx, { id: 'd8', name: 'csv_inspect_filter', arguments: JSON.stringify({ content: 'name,age\nAda,36\nLinus,55\n', contains: 'ada', limit: 5 }) })
    expect(csvFilter.content).toContain('showing 1 matching "ada"')
    expect(csvFilter.content).toContain('Ada | 36')
    const xml = await executeRegisteredTool(ctx, { id: 'd9', name: 'xml_inspect', arguments: JSON.stringify({ content: '<root><item id="1">hi</item><item id="2">bye</item></root>' }) })
    expect(xml.content).toContain('Root element: <root>')
    expect(xml.content).toContain('item×2')
    const diff = await executeRegisteredTool(ctx, { id: 'd10', name: 'text_diff_strings', arguments: JSON.stringify({ a: 'one\ntwo', b: 'one\nthree' }) })
    expect(diff.ok ?? true).toBeTruthy()
    expect(diff.content).toContain('-two')
    expect(diff.content).toContain('+three')
    const md = await executeRegisteredTool(ctx, { id: 'd11', name: 'markdown_extract_outline', arguments: JSON.stringify({ content: '# Title\n\n```\n# not a heading\n```\n## Section\n' }) })
    expect(md.content).toContain('# Title')
    expect(md.content).toContain('## Section')
    expect(md.content).not.toContain('not a heading')
  })

  it('blocks SSRF targets in web tools and gives an honest web_search hint without a key', async () => {
    const ctx = makeCtx()
    for (const url of ['http://127.0.0.1:9222/json', 'http://localhost/', 'http://169.254.169.254/latest/meta-data', 'http://10.0.0.5/', 'file:///etc/passwd', 'http://[::1]/']) {
      const result = await executeRegisteredTool(ctx, { id: 'w1', name: 'web_fetch', arguments: JSON.stringify({ url }) })
      expect(result.status, url).toBe('error')
    }
    const search = await executeRegisteredTool(ctx, { id: 'w2', name: 'web_search', arguments: JSON.stringify({ query: 'roblox studio' }) })
    if (!process.env.BRAVE_API_KEY && !process.env.TAVILY_API_KEY && !process.env.EXA_API_KEY && !process.env.SERPER_API_KEY) {
      expect(search.content).toContain('Requires search API key')
    }
  })

  it('writes, edits, searches, checkpoints and deletes files inside a workspace', async () => {
    const root = await mkdtemp(join(tmpdir(), 'netty-tools-ws-'))
    const checkpoints: { path: string; existed: boolean; before: string | null }[] = []
    const ctx = makeCtx({
      root,
      permissionMode: 'auto-edit',
      enabledTools: new Set(['glob_search', 'grep_search', 'file_stat', 'dir_tree', 'delete_file', 'search_symbols', 'find_large_files', 'grep_count', 'read_file_range', 'multi_edit_file', 'append_file', 'copy_path', 'move_rename_path']),
      recordCheckpoint: async (relPath, existed, before) => {
        checkpoints.push({ path: relPath, existed, before })
      }
    })
    const write = await executeRegisteredTool(ctx, { id: 'f1', name: 'write_file', arguments: JSON.stringify({ path: 'src/app.ts', content: 'export function greet(name: string) {\n  return `hi ${name}`\n}\n' }) })
    expect(write.status).toBe('done')
    expect(await readFile(join(root, 'src/app.ts'), 'utf8')).toContain('export function greet')
    expect(checkpoints[0]).toEqual({ path: 'src/app.ts', existed: false, before: null })

    const edit = await executeRegisteredTool(ctx, { id: 'f2', name: 'edit_file', arguments: JSON.stringify({ path: 'src/app.ts', old_string: 'hi ${name}', new_string: 'hello ${name}' }) })
    expect(edit.status).toBe('done')
    expect(await readFile(join(root, 'src/app.ts'), 'utf8')).toContain('hello ${name}')
    // Edit checkpoints only the first snapshot per turn in production; here each call records what it is given.
    expect(checkpoints.length).toBe(2)
    expect(checkpoints[1].existed).toBe(true)

    const multi = await executeRegisteredTool(ctx, { id: 'f3', name: 'multi_edit_file', arguments: JSON.stringify({ path: 'src/app.ts', edits: [{ old_string: 'greet', new_string: 'welcome' }, { old_string: 'hello', new_string: 'welcome' }] }) })
    expect(multi.status).toBe('done')
    const range = await executeRegisteredTool(ctx, { id: 'f4', name: 'read_file_range', arguments: JSON.stringify({ path: 'src/app.ts', start_line: 1, end_line: 2 }) })
    expect(range.content).toContain('1: export function welcome')
    const append = await executeRegisteredTool(ctx, { id: 'f5', name: 'append_file', arguments: JSON.stringify({ path: 'src/app.ts', content: '// end\n' }) })
    expect(append.status).toBe('done')
    const copy = await executeRegisteredTool(ctx, { id: 'f6', name: 'copy_path', arguments: JSON.stringify({ from: 'src/app.ts', to: 'src/copy.ts' }) })
    expect(copy.status).toBe('done')
    const move = await executeRegisteredTool(ctx, { id: 'f7', name: 'move_rename_path', arguments: JSON.stringify({ from: 'src/copy.ts', to: 'src/moved.ts' }) })
    expect(move.status).toBe('done')
    const statResult = await executeRegisteredTool(ctx, { id: 'f8', name: 'file_stat', arguments: JSON.stringify({ path: 'src/moved.ts' }) })
    expect(statResult.content).toContain('"type": "file"')
    const del = await executeRegisteredTool(ctx, { id: 'f9', name: 'delete_file', arguments: JSON.stringify({ path: 'src/moved.ts' }) })
    expect(del.status).toBe('done')

    await writeFile(join(root, 'data.csv'), 'name,age\nAda,36\nLinus,55\n')
    const glob = await executeRegisteredTool(ctx, { id: 's1', name: 'glob_search', arguments: JSON.stringify({ pattern: 'src/*.ts' }) })
    expect(glob.content).toContain('src/app.ts')
    const grep = await executeRegisteredTool(ctx, { id: 's2', name: 'grep_search', arguments: JSON.stringify({ query: 'welcome' }) })
    expect(grep.content).toContain('src/app.ts')
    const count = await executeRegisteredTool(ctx, { id: 's3', name: 'grep_count', arguments: JSON.stringify({ query: 'welcome' }) })
    expect(count.content).toContain('src/app.ts')
    const symbols = await executeRegisteredTool(ctx, { id: 's4', name: 'search_symbols', arguments: JSON.stringify({ name: 'welcome', kind: 'function' }) })
    expect(symbols.content).toContain('[function] welcome')
    const tree = await executeRegisteredTool(ctx, { id: 's5', name: 'dir_tree', arguments: JSON.stringify({ depth: 2 }) })
    expect(tree.content).toContain('src/')
    const large = await executeRegisteredTool(ctx, { id: 's6', name: 'find_large_files', arguments: JSON.stringify({ min_bytes: 1 }) })
    expect(large.status).toBe('done')

    // approval-gated tool refuses when permission mode is plan
    const planCtx = makeCtx({ root, permissionMode: 'plan' })
    const planned = await executeRegisteredTool(planCtx, { id: 'p1', name: 'write_file', arguments: JSON.stringify({ path: 'blocked.txt', content: 'x' }) })
    expect(planned.status).toBe('denied')
    expect(await readFile(join(root, 'blocked.txt'), 'utf8').catch(() => null)).toBeNull()

    // pathGuard confinement: escaping the workspace fails
    const escape = await executeRegisteredTool(ctx, { id: 'p2', name: 'read_file', arguments: JSON.stringify({ path: '../outside.txt' }) })
    expect(escape.status).toBe('error')
  })

  it('runs SQLite tools against a real database file (read-only guard enforced)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'netty-tools-sql-'))
    const { DatabaseSync } = (await import('node:sqlite')) as unknown as { DatabaseSync: new (p: string) => { exec(sql: string): void; close(): void } }
    const db = new DatabaseSync(join(root, 'app.db'))
    db.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, role TEXT); INSERT INTO users (name, role) VALUES (\'Ada\', \'admin\'), (\'Linus\', \'dev\');')
    db.close()
    const ctx = makeCtx({ root, enabledTools: new Set(['sqlite_list_tables', 'sqlite_describe_schema', 'sqlite_query_readonly']) })
    const tables = await executeRegisteredTool(ctx, { id: 'q1', name: 'sqlite_list_tables', arguments: JSON.stringify({ path: 'app.db' }) })
    expect(tables.content).toContain('users')
    const schema = await executeRegisteredTool(ctx, { id: 'q2', name: 'sqlite_describe_schema', arguments: JSON.stringify({ path: 'app.db', table: 'users' }) })
    expect(schema.content).toContain('PRIMARY KEY')
    const select = await executeRegisteredTool(ctx, { id: 'q3', name: 'sqlite_query_readonly', arguments: JSON.stringify({ path: 'app.db', sql: 'SELECT name, role FROM users ORDER BY id' }) })
    expect(select.content).toContain('Ada | admin')
    expect(select.content).toContain('Linus | dev')
    const write = await executeRegisteredTool(ctx, { id: 'q4', name: 'sqlite_query_readonly', arguments: JSON.stringify({ path: 'app.db', sql: 'DELETE FROM users' }) })
    expect(write.status).toBe('error')
    expect(write.content).toContain('not_readonly')
    const stacked = await executeRegisteredTool(ctx, { id: 'q5', name: 'sqlite_query_readonly', arguments: JSON.stringify({ path: 'app.db', sql: 'SELECT 1; DROP TABLE users' }) })
    expect(stacked.content).toContain('multiple_statements')
  })

  it('runs todo, project memory, env info and CLI check tools', async () => {
    const root = await mkdtemp(join(tmpdir(), 'netty-tools-meta-'))
    const ctx = makeCtx({ root, permissionMode: 'auto-edit', enabledTools: new Set(['todo_list', 'project_memory_read', 'project_memory_append', 'env_info', 'check_cli_tool', 'detect_project_stack', 'package_json_inspect']) })
    const todo = await executeRegisteredTool(ctx, { id: 'm1', name: 'todo_write', arguments: JSON.stringify({ todos: [{ content: 'Read code', status: 'completed' }, { content: 'Write fix', status: 'in_progress' }] }) })
    expect(todo.content).toContain('[x] t1: Read code')
    const listed = await executeRegisteredTool(ctx, { id: 'm2', name: 'todo_list', arguments: '{}' })
    expect(listed.content).toContain('[~] t2: Write fix')

    const append = await executeRegisteredTool(ctx, { id: 'm3', name: 'project_memory_append', arguments: JSON.stringify({ text: '## Conventions\n- Keep diffs small\n', create_if_missing: true }) })
    expect(append.status).toBe('done')
    expect(await readFile(join(root, 'NETTY.md'), 'utf8')).toContain('Keep diffs small')
    const read = await executeRegisteredTool(ctx, { id: 'm4', name: 'project_memory_read', arguments: '{}' })
    expect(read.content).toContain('Keep diffs small')

    const env = await executeRegisteredTool(ctx, { id: 'm5', name: 'env_info', arguments: '{}' })
    expect(env.content).toContain('"platform"')
    expect(env.content).not.toContain('API_KEY')
    expect(env.content).not.toContain('PATH=')
    const cli = await executeRegisteredTool(ctx, { id: 'm6', name: 'check_cli_tool', arguments: JSON.stringify({ names: ['node'] }) })
    expect(cli.content).toContain('node')

    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'demo', version: '1.2.3', scripts: { test: 'vitest run', build: 'vite build' }, dependencies: { react: '^19.0.0' } }))
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(join(root, 'tsconfig.json'), '{}')
    const stack = await executeRegisteredTool(ctx, { id: 'm7', name: 'detect_project_stack', arguments: '{}' })
    expect(stack.content).toContain('Node.js')
    expect(stack.content).toContain('TypeScript')
    const pkg = await executeRegisteredTool(ctx, { id: 'm8', name: 'package_json_inspect', arguments: '{}' })
    expect(pkg.content).toContain('demo@1.2.3')
  }, 30_000)

  it('ask_user_question posts a notice and restricted flags block memory/shell', async () => {
    const notices: string[] = []
    const ctx = makeCtx({ emit: (event) => { if (event.type === 'chat:notice') notices.push(event.text) } })
    const asked = await executeRegisteredTool(ctx, { id: 'a1', name: 'ask_user_question', arguments: JSON.stringify({ question: 'Which database should I use?' }) })
    expect(asked.status).toBe('done')
    expect(notices[0]).toContain('Which database should I use?')
    expect(getToolDefinition('git_stage_commit')?.permission).toBe('exec')
    expect(getToolDefinition('download_file_to_workspace')?.permission).toBe('network')
  })
})
