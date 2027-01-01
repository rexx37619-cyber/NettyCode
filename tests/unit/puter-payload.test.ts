import { describe, expect, it } from 'vitest'
import {
  assertPuterPayload,
  errorText,
  findPuterFailure,
  isReasoningRejection,
  isTokenLimitRejection,
  sanitizeJsonSchema,
  sanitizeTools
} from '../../src/main/providers/puterPayload'

describe('assertPuterPayload / { success: false } unwrapping', () => {
  it('throws a typed Error with the nested message, code and status', () => {
    let caught: unknown
    try {
      assertPuterPayload(
        { success: false, error: { message: 'Model openrouter:moonshotai/kimi-k3.2-flash not found', code: 'model_not_found', status: 404 } },
        { modelId: 'openrouter:moonshotai/kimi-k3.2-flash' }
      )
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Error)
    const error = caught as Error & { code?: string; status?: number; error?: unknown }
    expect(error.message).toContain('kimi-k3.2-flash not found')
    expect(error.code).toBe('model_not_found')
    expect(error.status).toBe(404)
    expect(error.error).toBeDefined()
  })

  it('handles a flat string error inside the envelope', () => {
    expect(() => assertPuterPayload({ success: false, error: 'rate limited' }, { modelId: 'm' })).toThrow('rate limited')
  })

  it('falls back to a model-specific message when the envelope has no text', () => {
    expect(() => assertPuterPayload({ success: false, error: {} }, { modelId: 'model-x' })).toThrow(/model-x/)
  })

  it('accepts an async iterable stream', () => {
    async function* chunks(): AsyncGenerator<Record<string, unknown>> {
      yield { type: 'text', text: 'hi' }
    }
    const result = assertPuterPayload(chunks(), { modelId: 'm' })
    expect('stream' in result).toBe(true)
  })

  it('accepts a single non-streamed message object', () => {
    const result = assertPuterPayload({ role: 'assistant', content: 'hello' }, { modelId: 'm' })
    expect('single' in result).toBe(true)
  })

  it('rejects null / non-object payloads with a real message', () => {
    expect(() => assertPuterPayload(null, { modelId: 'model-y' })).toThrow(/empty response/i)
  })

  it('findPuterFailure only flags error envelopes, not normal chunks', () => {
    expect(findPuterFailure({ success: false, error: { message: 'x' } })).not.toBeNull()
    expect(findPuterFailure({ type: 'text', text: 'ok' })).toBeNull()
    expect(findPuterFailure({ type: 'error', message: 'mid-stream' })).toBeNull()
  })
})

describe('sanitizeJsonSchema / sanitizeTools', () => {
  it('strips $schema, additionalProperties, definitions and invalid required keys', () => {
    const schema = sanitizeJsonSchema({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      type: 'object',
      additionalProperties: false,
      properties: {
        path: { type: 'string', additionalProperties: false, $comment: 'drop me' },
        count: { type: 'number' }
      },
      required: ['path', 'missing'],
      $defs: { ignored: { type: 'string' } }
    })
    expect(schema.type).toBe('object')
    expect(schema.$schema).toBeUndefined()
    expect(schema.additionalProperties).toBeUndefined()
    expect(schema.$defs).toBeUndefined()
    expect(schema.required).toEqual(['path'])
    expect((schema.properties as Record<string, Record<string, unknown>>).path.type).toBe('string')
    expect((schema.properties as Record<string, Record<string, unknown>>).path.additionalProperties).toBeUndefined()
  })

  it('inlines local $ref pointers and drops the $ref keyword', () => {
    const schema = sanitizeJsonSchema({
      type: 'object',
      properties: { point: { $ref: '#/$defs/Point' } },
      required: ['point'],
      $defs: { Point: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'] } }
    })
    const point = (schema.properties as Record<string, Record<string, unknown>>).point
    expect(point.$ref).toBeUndefined()
    expect(point.type).toBe('object')
    expect((point.properties as Record<string, unknown>).x).toBeDefined()
    expect(point.required).toEqual(['x', 'y'])
  })

  it('forces type: object with a valid properties map on the root', () => {
    const schema = sanitizeJsonSchema({ type: 'object' })
    expect(schema.type).toBe('object')
    expect(schema.properties).toEqual({})
    expect(sanitizeJsonSchema(undefined)).toEqual({ type: 'object', properties: {} })
  })

  it('normalizes a whole tool list, wrapping bare tools and dropping malformed or duplicate ones', () => {
    const result = sanitizeTools([
      { type: 'function', function: { name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
      { name: 'bare_tool', parameters: { $schema: 'x', type: 'object', properties: { q: { type: 'string' } } } },
      { type: 'function', function: { name: 'read_file', parameters: {} } },
      { type: 'function', function: { description: 'no name', parameters: {} } }
    ])
    expect(result.tools.map((tool) => (tool.function as { name: string }).name)).toEqual(['read_file', 'bare_tool'])
    expect(result.dropped).toContain('read_file (duplicate)')
    expect(result.warnings.some((warning) => warning.includes('Skipped 2'))).toBe(true)
    const bare = (result.tools[1].function as { parameters: Record<string, unknown> }).parameters
    expect(bare.$schema).toBeUndefined()
    expect(bare.type).toBe('object')
  })

  it('caps the tool count and warns when over the limit', () => {
    const tools = Array.from({ length: 6 }, (_, index) => ({
      type: 'function',
      function: { name: `tool_${index}`, parameters: { type: 'object', properties: {} } }
    }))
    const result = sanitizeTools(tools, 4)
    expect(result.tools).toHaveLength(4)
    expect(result.warnings.some((warning) => warning.includes('omitted'))).toBe(true)
  })

  it('caps the serialized tool payload size, keeping the first tool and reporting the over-budget ones', () => {
    const make = (name: string, description: string): Record<string, unknown> => ({
      type: 'function',
      function: { name, description, parameters: { type: 'object', properties: { q: { type: 'string' } } } }
    })
    const tools = [make('first', 'small'), make('second', 'x'.repeat(400)), make('third', 'y'.repeat(400))]
    const result = sanitizeTools(tools, 128, 400)
    expect(result.tools.map((tool) => (tool.function as { name: string }).name)).toEqual(['first'])
    expect(result.overBudget).toEqual(['second', 'third'])
    expect(result.warnings.some((warning) => warning.includes('size/credit estimate'))).toBe(true)
  })
})

describe('isReasoningRejection / errorText', () => {
  it('detects explicit unsupported reasoning parameter errors', () => {
    expect(isReasoningRejection({ status: 400, message: 'reasoning_effort is not supported for this model' })).toBe(true)
    expect(isReasoningRejection({ error: { message: 'Unrecognized request argument: thinking' } })).toBe(true)
    expect(isReasoningRejection({ body: { error: { message: 'Invalid parameter: reasoning.effort' } } })).toBe(true)
  })

  it('does not misclassify unrelated failures', () => {
    expect(isReasoningRejection({ status: 429, message: 'rate limit reached' })).toBe(false)
    expect(isReasoningRejection({ message: 'Invalid model slug' })).toBe(false)
    expect(isReasoningRejection(null)).toBe(false)
  })

  it('errorText flattens nested error shapes', () => {
    expect(errorText({ error: { message: 'deep reason', code: 'E_DEEP' } })).toContain('deep reason')
    expect(errorText({ cause: new Error('inner') })).toContain('inner')
  })

  it('isTokenLimitRejection only flags rejections about the output-token cap field', () => {
    expect(isTokenLimitRejection({ status: 400, message: 'Unsupported parameter: max_tokens' })).toBe(true)
    expect(isTokenLimitRejection({ error: { message: 'Unrecognized request argument: max_completion_tokens' } })).toBe(true)
    expect(isTokenLimitRejection({ status: 422, message: 'Invalid max_tokens value' })).toBe(true)
    expect(isTokenLimitRejection({ status: 429, message: 'rate limit reached' })).toBe(false)
    expect(isTokenLimitRejection({ message: 'max_tokens must be less than the context length' })).toBe(false)
    expect(isTokenLimitRejection(null)).toBe(false)
  })
})
