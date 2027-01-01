/**
 * Outbound payload hardening for the Puter AI route.
 *
 * Puter proxies a dozen upstream vendors, so a payload that one vendor accepts
 * another rejects outright ("unsupported parameter", "invalid tool schema").
 * Everything here is pure so it can be unit-tested without a network call.
 */

const MAX_TOOL_SCHEMA_DEPTH = 6
const UNSUPPORTED_SCHEMA_KEYS = new Set([
  '$schema',
  '$id',
  '$comment',
  'additionalProperties',
  'definitions',
  '$defs',
  'patternProperties',
  'unevaluatedProperties',
  'dependentRequired',
  'dependentSchemas',
  'examples',
  'const'
])

export interface SanitizedTools {
  tools: Record<string, unknown>[]
  /** Non-fatal problems worth surfacing as a subtle notice. */
  warnings: string[]
  /** Tools dropped because their schema could not be made valid. */
  dropped: string[]
  /** Tools omitted because the serialized tool list would exceed the payload budget. */
  overBudget: string[]
}

/**
 * Conservative cap on the serialized size of the tool list. Puter pre-authorises
 * credits against the whole request (messages + tools), so an unbounded MCP tool
 * pack can inflate the estimate and trip `insufficient_funds`.
 */
export const DEFAULT_PUTER_TOOL_BUDGET_BYTES = 96_000

function isDict(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Recursively clean a JSON Schema so OpenAI/Anthropic/Gemini-style function
 * definitions all accept it: no `$schema`/`additionalProperties`/`definitions`,
 * `$ref`s inlined where resolvable and otherwise dropped, `type: 'object'`
 * forced on the root, `properties` always a valid map, and `required` pruned to
 * keys that actually exist.
 */
export function sanitizeJsonSchema(schema: unknown, depth = 0, root?: unknown): Record<string, unknown> {
  if (depth > MAX_TOOL_SCHEMA_DEPTH || !isDict(schema)) {
    return { type: 'object', properties: {} }
  }

  // Resolve a local `$ref` against the document root once, then continue on the target.
  if (typeof schema.$ref === 'string' && schema.$ref.startsWith('#')) {
    const target = resolveRef(root ?? schema, schema.$ref)
    if (target && target !== schema) {
      const { $ref: _ref, ...rest } = schema
      return sanitizeJsonSchema({ ...(target as Record<string, unknown>), ...rest }, depth + 1, root ?? schema)
    }
    return { type: 'object', properties: {} }
  }

  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(schema)) {
    if (UNSUPPORTED_SCHEMA_KEYS.has(key)) continue
    if (key === 'properties' && isDict(value)) {
      const properties: Record<string, unknown> = {}
      for (const [name, child] of Object.entries(value)) {
        properties[name] = sanitizeJsonSchema(child, depth + 1, root ?? schema)
      }
      out.properties = properties
      continue
    }
    if (key === 'items') {
      out.items = Array.isArray(value)
        ? sanitizeJsonSchema(value[0], depth + 1, root ?? schema)
        : sanitizeJsonSchema(value, depth + 1, root ?? schema)
      continue
    }
    if (key === 'anyOf' || key === 'oneOf' || key === 'allOf') {
      if (!Array.isArray(value)) continue
      const variants = value
        .map((item) => sanitizeJsonSchema(item, depth + 1, root ?? schema))
        .filter((item) => Object.keys(item).length > 0)
      if (!variants.length) continue
      out[key] = variants
      continue
    }
    if (key === 'required') {
      if (!Array.isArray(value)) continue
      out.required = value.filter((item): item is string => typeof item === 'string')
      continue
    }
    out[key] = value
  }

  const required = out.required
  if (Array.isArray(required) && isDict(out.properties)) {
    const properties = out.properties
    const kept = required.filter(
      (name): name is string => typeof name === 'string' && name in properties
    )
    if (kept.length) out.required = kept
    else delete out.required
  }

  const becomesObject = out.type === undefined || out.type === 'object'
  if (becomesObject && !out.properties && !out.anyOf && !out.oneOf && !out.allOf) {
    // A bare `{ type: 'object' }` is rejected by several vendors; give it properties.
    out.type = 'object'
    out.properties = {}
  }
  if (out.type === 'object' && !isDict(out.properties)) out.properties = {}
  return out
}

function resolveRef(root: unknown, ref: string): unknown {
  const path = ref.replace(/^#\/?/, '').split('/').filter(Boolean)
  let current: unknown = root
  for (const raw of path) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~')
    if (!isDict(current)) return undefined
    current = (current as Record<string, unknown>)[key]
    if (current === undefined) return undefined
  }
  return current
}

/** Force a tool definition into the `{ type: 'function', function: {...} }` shape Puter expects. */
function normalizeTool(tool: unknown): { tool?: Record<string, unknown>; name?: string; error?: string } {
  if (!isDict(tool)) return { error: 'not an object' }
  const fn = isDict(tool.function) ? tool.function : isDict(tool) && typeof tool.name === 'string' ? tool : null
  if (!fn) return { error: 'missing function definition' }
  const name = typeof fn.name === 'string' ? fn.name.trim() : ''
  if (!name) return { error: 'missing function name' }
  const description = typeof fn.description === 'string' ? fn.description : undefined
  const rawSchema = fn.parameters ?? fn.input_schema ?? fn.schema
  const parameters = sanitizeJsonSchema(rawSchema ?? { type: 'object', properties: {} })
  return {
    name,
    tool: {
      type: 'function',
      function: {
        name,
        ...(description ? { description } : {}),
        parameters
      }
    }
  }
}

export function sanitizeTools(
  tools: unknown[],
  limit = 128,
  maxBytes = DEFAULT_PUTER_TOOL_BUDGET_BYTES
): SanitizedTools {
  const warnings: string[] = []
  const dropped: string[] = []
  const overBudget: string[] = []
  const out: Record<string, unknown>[] = []
  const seen = new Set<string>()
  let bytes = 0

  for (const raw of tools) {
    const { tool, name, error } = normalizeTool(raw)
    if (!tool || !name) {
      dropped.push(name || error || 'unnamed tool')
      continue
    }
    if (seen.has(name)) {
      dropped.push(`${name} (duplicate)`)
      continue
    }
    seen.add(name)
    const size = JSON.stringify(tool).length
    if (maxBytes > 0 && out.length > 0 && bytes + size > maxBytes) {
      overBudget.push(name)
      continue
    }
    bytes += size
    out.push(tool)
  }

  if (out.length > limit) {
    warnings.push(`${out.length - limit} tool definitions were omitted to stay under Puter's tool limit.`)
    out.length = limit
  }
  if (overBudget.length) {
    warnings.push(
      `${overBudget.length} large tool definition${overBudget.length === 1 ? '' : 's'} omitted to keep the request under Puter's size/credit estimate: ${overBudget.slice(0, 3).join(', ')}${overBudget.length > 3 ? '…' : ''}`
    )
  }
  if (dropped.length) {
    warnings.push(
      `Skipped ${dropped.length} incompatible tool definition${dropped.length === 1 ? '' : 's'}: ${dropped.slice(0, 3).join(', ')}${dropped.length > 3 ? '…' : ''}`
    )
  }
  return { tools: out, warnings, dropped, overBudget }
}

/** True when a provider rejects the output-token limit field itself (retry without it). */
export function isTokenLimitRejection(error: unknown): boolean {
  const text = errorText(error).toLowerCase()
  if (!text) return false
  const mentionsField = /max_tokens|max_completion_tokens|max_output_tokens/.test(text)
  const mentionsRejection = /(unsupported|not supported|unknown|unexpected|unrecognized|not allowed|does not support|extra fields?|additional fields?|invalid|400|422)/.test(
    text
  )
  return mentionsField && mentionsRejection
}

/** True when a provider rejection is specifically about a reasoning/thinking parameter. */
export function isReasoningRejection(error: unknown): boolean {
  const text = errorText(error).toLowerCase()
  if (!text) return false
  const mentionsParameter = /reasoning|thinking|effort|budget_tokens/.test(text)
  const mentionsRejection = /(unsupported|not supported|invalid|unknown|unexpected|unrecognized|not allowed|does not support|extra fields?|additional fields?|validation|400|422)/.test(
    text
  )
  return mentionsParameter && mentionsRejection
}

export function errorText(error: unknown, depth = 0): string {
  if (!error || depth > 4) return ''
  if (typeof error === 'string') return error
  if (typeof error !== 'object') return ''
  const dict = error as Record<string, unknown>
  const parts: string[] = []
  for (const key of ['message', 'error_description', 'detail', 'error', 'code', 'type', 'body', 'data', 'cause']) {
    const value = dict[key]
    if (typeof value === 'string') parts.push(value)
    else if (value && typeof value === 'object') parts.push(errorText(value, depth + 1))
  }
  return parts.filter(Boolean).join(' ')
}

/**
 * Detect the "resolved successfully but carries an error" shape Puter uses when
 * a non-streamed request fails: `{ success: false, error: { message, code } }`
 * or `{ error: ... }` with no stream.
 */
export function findPuterFailure(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object') return null
  const dict = payload as Record<string, unknown>
  if (dict.success === false) return dict
  if (dict.ok === false) return dict
  const error = dict.error
  if (error !== undefined && error !== null && error !== false) {
    // A streamed chunk of `type: 'error'` is handled by the stream loop instead.
    if (dict.type === 'text' || dict.type === 'reasoning' || dict.type === 'usage' || dict.type === 'tool_use') return null
    return dict
  }
  return null
}

/**
 * Normalize the value `puter.ai.chat()` resolves to: an async iterable for
 * `stream: true`, a plain message object for non-streamed calls, or an error
 * envelope. Returns a typed Error when the payload is actually a failure so the
 * caller never silently parses an error object as a message.
 */
export function assertPuterPayload(
  payload: unknown,
  context: { modelId: string }
): { stream: AsyncIterable<Record<string, unknown>> } | { single: Record<string, unknown> } {
  const failure = findPuterFailure(payload)
  if (failure) {
    const detail = failure.error
    const message =
      typeof detail === 'string'
        ? detail
        : (() => {
            const dict = detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : failure
            const text =
              (typeof dict.message === 'string' && dict.message) ||
              (typeof dict.error === 'string' && dict.error) ||
              (typeof failure.message === 'string' && failure.message) ||
              ''
            return text || `Puter rejected the request for model ${context.modelId}.`
          })()
    const error = new Error(message) as Error & { code?: string; status?: number; error?: unknown }
    const codeSource = detail && typeof detail === 'object' ? (detail as Record<string, unknown>) : failure
    if (typeof codeSource.code === 'string') error.code = codeSource.code
    const status =
      typeof codeSource.status === 'number'
        ? codeSource.status
        : typeof codeSource.status_code === 'number'
          ? codeSource.status_code
          : undefined
    if (status !== undefined) error.status = status
    error.error = detail ?? failure
    throw error
  }

  if (!payload || typeof payload !== 'object') {
    throw new Error(`Puter returned an empty response for model ${context.modelId}.`)
  }

  const maybeIterable = payload as { [Symbol.asyncIterator]?: unknown }
  if (typeof maybeIterable[Symbol.asyncIterator] === 'function') {
    return { stream: payload as AsyncIterable<Record<string, unknown>> }
  }
  return { single: payload as Record<string, unknown> }
}
