import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import type { McpServerConfig, McpTestResult, McpToolInfo, ToolImage } from '@shared/types'

/** Handshake / initialize / tools/list timeout. */
export const MCP_CONNECT_TIMEOUT_MS = 15_000
/** tools/call timeout (Blender renders and Studio captures can take a while). */
export const MCP_CALL_TIMEOUT_MS = 30_000
const MAX_STDERR_CHARS = 1_500
const MAX_TOOLS = 500
const PROTOCOL_VERSION = '2025-06-18'
const ALLOWED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const MAX_IMAGE_B64 = 2_500_000

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface StdioConn {
  child: ChildProcessWithoutNullStreams
  buffer: string
  pending: Map<number, PendingCall>
  nextId: number
  ready: Promise<void>
  /** Rolling tail of stderr so failures carry the server's real error instead of a generic badge. */
  stderr: string
}

interface HttpSession {
  sessionId?: string
  protocolVersion: string
  initialized: boolean
  initializing: Promise<void> | null
}

/** Persistent stdio MCP client pool, shut down on quit, disconnect or server exit. */
const pool = new Map<string, StdioConn>()
/** Streamable HTTP sessions (Mcp-Session-Id), re-initialized on demand. */
const httpSessions = new Map<string, HttpSession>()

export function mcpServerSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 32) || 'server'
  )
}

function envKey(env?: Record<string, string>): string {
  if (!env) return ''
  return Object.keys(env)
    .sort()
    .map((key) => `${key}=${env[key]}`)
    .join('\u0000')
}

function connKey(server: McpServerConfig): string {
  return `${server.command ?? ''}|${(server.args ?? []).join('|')}|${envKey(server.env)}|${server.cwd ?? ''}|${server.windowsVerbatimArguments === true ? 'verbatim' : 'quoted'}`
}

function stderrSuffix(conn: StdioConn): string {
  const text = conn.stderr.trim()
  return text ? ` — stderr: ${text.slice(-800)}` : ''
}

/** Kill the child and any grandchildren (Windows venv launchers spawn a Python child). */
function killChildTree(child: ChildProcessWithoutNullStreams): void {
  const pid = child.pid
  if (!pid || child.exitCode !== null) return
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      return
    } catch {
      // fall through to child.kill
    }
  }
  try {
    child.kill()
  } catch {
    // already gone
  }
}

function failAll(conn: StdioConn, error: Error): void {
  for (const pending of conn.pending.values()) {
    clearTimeout(pending.timer)
    pending.reject(error)
  }
  conn.pending.clear()
}

function rawRequest(conn: StdioConn, method: string, params: unknown, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    if (conn.child.exitCode !== null || conn.child.killed) {
      reject(new Error('MCP server is not running.'))
      return
    }
    const id = conn.nextId++
    const timer = setTimeout(() => {
      conn.pending.delete(id)
      reject(new Error(`MCP request "${method}" timed out after ${Math.round(timeoutMs / 1000)}s${stderrSuffix(conn)}`))
    }, timeoutMs)
    conn.pending.set(id, { resolve, reject, timer })
    try {
      conn.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params: params ?? {} })}\n`)
    } catch (error) {
      conn.pending.delete(id)
      clearTimeout(timer)
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

function getStdio(server: McpServerConfig): StdioConn {
  if (!server.command) throw new Error('stdio MCP server needs a command.')
  const key = connKey(server)
  const existing = pool.get(key)
  if (existing && existing.child.exitCode === null && !existing.child.killed) return existing
  const command = server.command
  const verbatim = server.windowsVerbatimArguments === true
  const child = spawn(command, server.args ?? [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    ...(server.cwd ? { cwd: server.cwd } : {}),
    ...(verbatim ? { windowsVerbatimArguments: true } : {}),
    // Direct .exe paths spawn without a shell; npx/uvx wrappers still need one on Windows.
    shell: !verbatim && process.platform === 'win32' && !/\.exe$/i.test(command),
    env: { ...process.env, ...(server.env ?? {}) }
  }) as ChildProcessWithoutNullStreams
  const conn: StdioConn = { child, buffer: '', pending: new Map(), nextId: 1, ready: Promise.resolve(), stderr: '' }
  pool.set(key, conn)
  const stdoutDecoder = new StringDecoder('utf8')
  const stderrDecoder = new StringDecoder('utf8')
  child.stdin?.on('error', () => {
    // EPIPE after the server exits is reported through the pending request/exit handlers.
  })
  child.stderr?.on('data', (data: Buffer) => {
    conn.stderr = (conn.stderr + stderrDecoder.write(data)).slice(-MAX_STDERR_CHARS)
  })
  child.stdout?.on('data', (chunk: Buffer) => {
    // StringDecoder keeps multi-byte UTF-8 intact across fragmented chunks; lines only parse on \n.
    conn.buffer += stdoutDecoder.write(chunk)
    let index: number
    while ((index = conn.buffer.indexOf('\n')) >= 0) {
      const line = conn.buffer.slice(0, index).replace(/\r$/, '').trim()
      conn.buffer = conn.buffer.slice(index + 1)
      if (!line || line[0] !== '{') continue
      let message: { id?: number; result?: unknown; error?: { message?: string } }
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      if (typeof message.id === 'number' && conn.pending.has(message.id)) {
        const pending = conn.pending.get(message.id)!
        conn.pending.delete(message.id)
        clearTimeout(pending.timer)
        if (message.error) pending.reject(new Error(message.error.message ?? 'MCP error'))
        else pending.resolve(message.result)
      }
    }
  })
  child.on('error', (error) => {
    const detail = conn.stderr.trim()
    failAll(
      conn,
      new Error(`MCP server failed to start: ${error.message}${detail ? ` — stderr: ${detail.slice(-800)}` : ''}`)
    )
    if (pool.get(key) === conn) pool.delete(key)
  })
  // 'close' fires after stdout/stderr have been drained, so the stderr tail is complete in the error text.
  child.on('close', (code) => {
    const detail = conn.stderr.trim()
    failAll(conn, new Error(`MCP server exited (code ${code ?? '?'}).${detail ? ` ${detail}` : ''}`.trim()))
    if (pool.get(key) === conn) pool.delete(key)
  })
  conn.ready = rawRequest(
    conn,
    'initialize',
    {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'Netty Code', version: '0.1.0' }
    },
    MCP_CONNECT_TIMEOUT_MS
  )
    .then((result) => {
      try {
        conn.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
      } catch {
        // pipe closed
      }
      return result
    })
    .then(() => undefined)
    .catch((error: unknown) => {
      const err = error instanceof Error ? error : new Error(String(error))
      failAll(conn, err)
      killChildTree(conn.child)
      if (pool.get(key) === conn) pool.delete(key)
      throw err
    })
  return conn
}

async function stdioRequest(
  server: McpServerConfig,
  method: string,
  params: unknown,
  timeoutMs: number
): Promise<unknown> {
  const conn = getStdio(server)
  await conn.ready
  return rawRequest(conn, method, params, timeoutMs)
}

/* ------------------------------- Streamable HTTP ------------------------------- */

function describeFetchError(error: unknown, method: string, timeoutMs: number, url: string): Error {
  const candidate = error as { name?: string; message?: string; cause?: { code?: string; message?: string } }
  if (candidate?.name === 'TimeoutError' || candidate?.name === 'AbortError') {
    return new Error(`MCP request "${method}" timed out after ${Math.round(timeoutMs / 1000)}s`)
  }
  const code = candidate?.cause?.code ?? (error as { code?: string })?.code
  if (code === 'ECONNREFUSED') return new Error(`Connection refused at ${url}`)
  if (code) return new Error(`${code}: ${candidate?.cause?.message ?? candidate?.message ?? String(code)}`)
  if (error instanceof TypeError && /fetch failed/i.test(error.message)) {
    return new Error(`Could not reach ${url} (${candidate?.cause?.message ?? error.message})`)
  }
  return error instanceof Error ? error : new Error(String(error))
}

interface RpcMessage {
  id?: number | string
  result?: unknown
  error?: { message?: string; code?: number }
  method?: string
}

function parseSseBlock(block: string): RpcMessage | null {
  const dataLines: string[] = []
  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.trimStart()
    if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
  }
  if (dataLines.length === 0) return null
  const payload = dataLines.join('\n').trim()
  if (!payload || payload === '[DONE]') return null
  try {
    return JSON.parse(payload) as RpcMessage
  } catch {
    return null
  }
}

/** Read one JSON-RPC response, handling both application/json and request-scoped SSE streams. */
async function readRpcResponse(response: Response, expectedId: number | null): Promise<RpcMessage | null> {
  const contentType = (response.headers.get('content-type') ?? '').toLowerCase()
  if (!contentType.includes('text/event-stream')) {
    const text = await response.text()
    if (!text.trim()) return null
    if (text.trim().startsWith('{')) {
      try {
        return JSON.parse(text) as RpcMessage
      } catch {
        return null
      }
    }
    for (const block of text.split(/\r?\n\r?\n/)) {
      const parsed = parseSseBlock(block)
      if (parsed && (expectedId === null || parsed.id === expectedId) && (parsed.result !== undefined || parsed.error || parsed.method)) {
        return parsed
      }
    }
    return null
  }
  if (!response.body) return null
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n')
      let boundary: number
      while ((boundary = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const parsed = parseSseBlock(block)
        if (!parsed) continue
        if (parsed.id === expectedId || (expectedId === null && parsed.method)) {
          return parsed
        }
      }
    }
    const tail = parseSseBlock(buffer)
    if (tail && (expectedId === null || tail.id === expectedId)) return tail
    return null
  } finally {
    try {
      await reader.cancel()
    } catch {
      // response already closed
    }
  }
}

async function httpPost(
  server: McpServerConfig,
  payload: Record<string, unknown>,
  session: HttpSession | null,
  timeoutMs: number,
  methodForError: string,
  expectedId: number | null
): Promise<{ response: Response; message: RpcMessage | null }> {
  const url = server.url ?? ''
  if (!/^https?:\/\//.test(url)) throw new Error('HTTP MCP server needs an http(s) URL.')
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream'
  }
  if (session?.sessionId) headers['mcp-session-id'] = session.sessionId
  if (session) headers['mcp-protocol-version'] = session.protocolVersion
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs)
    })
  } catch (error) {
    throw describeFetchError(error, methodForError, timeoutMs, url)
  }
  if (expectedId === null) {
    // Notification: drain the body so the connection can be reused.
    await response.text().catch(() => '')
    return { response, message: null }
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 200)
    const error = new Error(`HTTP ${response.status} ${response.statusText}${detail ? ` — ${detail}` : ''}`) as Error & {
      status?: number
    }
    error.status = response.status
    throw error
  }
  let message: RpcMessage | null
  try {
    message = await readRpcResponse(response, expectedId)
  } catch (error) {
    throw describeFetchError(error, methodForError, timeoutMs, url)
  }
  if (!message) throw new Error(`Server replied without JSON-RPC data for "${methodForError}".`)
  if (message.error) throw new Error(message.error.message ?? 'MCP error')
  return { response, message }
}

function httpSessionFor(url: string): HttpSession {
  let session = httpSessions.get(url)
  if (!session) {
    session = { protocolVersion: PROTOCOL_VERSION, initialized: false, initializing: null }
    httpSessions.set(url, session)
  }
  return session
}

async function ensureHttpSession(server: McpServerConfig): Promise<HttpSession> {
  const url = server.url ?? ''
  if (!/^https?:\/\//.test(url)) throw new Error('HTTP MCP server needs an http(s) URL.')
  const session = httpSessionFor(url)
  if (session.initialized) return session
  if (session.initializing) {
    await session.initializing
    return session
  }
  session.initializing = (async () => {
    let nextId = 1
    const initId = nextId++
    const { response, message } = await httpPost(
      server,
      {
        jsonrpc: '2.0',
        id: initId,
        method: 'initialize',
        params: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'Netty Code', version: '0.1.0' }
        }
      },
      session,
      MCP_CONNECT_TIMEOUT_MS,
      'initialize',
      initId
    )
    const headerSession = response.headers.get('mcp-session-id')
    if (headerSession) session.sessionId = headerSession
    const result = message?.result as { protocolVersion?: unknown } | undefined
    if (typeof result?.protocolVersion === 'string' && result.protocolVersion) {
      session.protocolVersion = result.protocolVersion
    }
    const { response: notificationResponse } = await httpPost(
      server,
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      session,
      MCP_CONNECT_TIMEOUT_MS,
      'notifications/initialized',
      null
    )
    if (!notificationResponse.ok && notificationResponse.status !== 202 && notificationResponse.status !== 204) {
      throw new Error(`MCP initialize failed: notifications/initialized returned HTTP ${notificationResponse.status}`)
    }
    session.initialized = true
  })()
  try {
    await session.initializing
  } catch (error) {
    session.initialized = false
    session.initializing = null
    httpSessions.delete(url)
    throw error
  } finally {
    session.initializing = null
  }
  return session
}

let nextHttpRequestId = 100

async function httpRpc(server: McpServerConfig, method: string, params: unknown, timeoutMs: number): Promise<unknown> {
  const session = await ensureHttpSession(server)
  const id = nextHttpRequestId++
  try {
    const { message } = await httpPost(
      server,
      { jsonrpc: '2.0', id, method, params: params ?? {} },
      session,
      timeoutMs,
      method,
      id
    )
    return message?.result
  } catch (error) {
    const status = (error as { status?: number })?.status
    if (status === 404 && server.url) {
      // Session expired on the server side: re-initialize once and retry.
      httpSessions.delete(server.url)
      const fresh = await ensureHttpSession(server)
      const retryId = nextHttpRequestId++
      const { message } = await httpPost(
        server,
        { jsonrpc: '2.0', id: retryId, method, params: params ?? {} },
        fresh,
        timeoutMs,
        method,
        retryId
      )
      return message?.result
    }
    throw error
  }
}

/* --------------------------------- Tool listing --------------------------------- */

function normalizeTools(list: unknown): McpToolInfo[] {
  if (!Array.isArray(list)) return []
  return list
    .slice(0, MAX_TOOLS)
    .map((raw) => {
      const tool = raw as { name?: string; description?: string; inputSchema?: unknown; annotations?: unknown }
      return {
        name: String(tool?.name ?? '').slice(0, 120),
        description: String(tool?.description ?? '').slice(0, 400),
        ...(tool?.inputSchema && typeof tool.inputSchema === 'object'
          ? { inputSchema: tool.inputSchema as Record<string, unknown> }
          : {}),
        ...(tool?.annotations && typeof tool.annotations === 'object'
          ? { annotations: tool.annotations as Record<string, unknown> }
          : {})
      }
    })
    .filter((tool) => tool.name)
}

async function listToolsRaw(
  server: McpServerConfig,
  cursor?: string
): Promise<{ tools?: unknown; nextCursor?: unknown } | undefined> {
  const params = cursor ? { cursor } : {}
  return (server.transport === 'http'
    ? await httpRpc(server, 'tools/list', params, MCP_CONNECT_TIMEOUT_MS)
    : await stdioRequest(server, 'tools/list', params, MCP_CONNECT_TIMEOUT_MS)) as
    | { tools?: unknown; nextCursor?: unknown }
    | undefined
}

export async function listMcpTools(server: McpServerConfig): Promise<McpToolInfo[]> {
  const tools: McpToolInfo[] = []
  let cursor: string | undefined
  for (let page = 0; page < 12 && tools.length < MAX_TOOLS; page += 1) {
    const result = await listToolsRaw(server, cursor)
    tools.push(...normalizeTools(result?.tools))
    const next = result?.nextCursor
    if (typeof next !== 'string' || !next) break
    cursor = next
  }
  return tools.slice(0, MAX_TOOLS)
}

export interface McpCallResult {
  text: string
  images: ToolImage[]
  isError: boolean
}

/** Call a tool on an MCP server; text parts are joined and safe image blocks become data URIs for the UI. */
export async function callMcpTool(server: McpServerConfig, toolName: string, args: Record<string, unknown>): Promise<McpCallResult> {
  const result = (server.transport === 'http'
    ? await httpRpc(server, 'tools/call', { name: toolName, arguments: args }, MCP_CALL_TIMEOUT_MS)
    : await stdioRequest(server, 'tools/call', { name: toolName, arguments: args }, MCP_CALL_TIMEOUT_MS)) as
    | { content?: unknown; isError?: boolean }
    | undefined
  const texts: string[] = []
  const images: ToolImage[] = []
  const content = Array.isArray(result?.content) ? result!.content : []
  for (const raw of content as Record<string, unknown>[]) {
    if (!raw || typeof raw !== 'object') continue
    if (raw.type === 'text' && typeof raw.text === 'string') texts.push(raw.text)
    else if (raw.type === 'image' && typeof raw.data === 'string' && typeof raw.mimeType === 'string') {
      if (ALLOWED_IMAGE_MIME.has(raw.mimeType) && raw.data.length <= MAX_IMAGE_B64 && /^[A-Za-z0-9+/=]+$/.test(raw.data)) {
        images.push({ mimeType: raw.mimeType, data: raw.data })
      }
    } else if (raw.type === 'resource' && typeof (raw.resource as { text?: string })?.text === 'string') {
      texts.push(String((raw.resource as { text: string }).text))
    }
  }
  return {
    text:
      texts.join('\n').trim() ||
      (images.length ? `(${images.length} image${images.length === 1 ? '' : 's'} returned)` : '(no text content)'),
    images,
    isError: Boolean(result?.isError)
  }
}

/** Connect-test an MCP server (stdio JSON-RPC or HTTP) and list its tools. Never hangs past ~15s. */
export async function testMcpServer(server: McpServerConfig): Promise<McpTestResult> {
  const started = Date.now()
  try {
    const tools = await listMcpTools(server)
    return { ok: true, tools, latencyMs: Date.now() - started }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), latencyMs: Date.now() - started }
  }
}

/** Disconnect + kill the pooled stdio process (or drop the HTTP session) before a manual reconnect. */
export function disconnectMcpServer(server: McpServerConfig): void {
  if (server.transport === 'http') {
    if (server.url) httpSessions.delete(server.url)
    return
  }
  const key = connKey(server)
  const conn = pool.get(key)
  if (!conn) return
  pool.delete(key)
  failAll(conn, new Error('MCP server disconnected.'))
  killChildTree(conn.child)
}

/** Shut down every pooled stdio MCP server and HTTP session (called on disconnect/reconnect and app quit). */
export function disposeMcpPool(): void {
  for (const conn of pool.values()) {
    failAll(conn, new Error('MCP pool disposed.'))
    killChildTree(conn.child)
  }
  pool.clear()
  httpSessions.clear()
}

export function mcpPoolSize(): number {
  return pool.size
}
