import { describe, expect, it } from 'vitest'
import { asProviderError, describeProviderError, formatProviderError, redactSecrets } from '../../src/shared/errors'

const UNKNOWN = 'Unknown provider error'

describe('formatProviderError', () => {
  it('extracts the reason from a plain object rejection', () => {
    const out = formatProviderError({ message: 'Invalid model slug', code: 'model_not_found' })
    expect(out.message).toBe('Invalid model slug')
    expect(out.code).toBe('model_not_found')
    expect(out.message).not.toBe(UNKNOWN)
  })

  it('unwraps a nested { error: { message, code } } payload', () => {
    const out = formatProviderError(
      { error: { message: 'Unsupported reasoning_effort for this model', code: 'invalid_request_error', status: 400 } },
      { providerId: 'puter', modelId: 'openrouter:moonshotai/kimi-k3.2-flash' }
    )
    expect(out.message).toBe('Unsupported reasoning_effort for this model')
    expect(out.code).toBe('invalid_request_error')
    expect(out.status).toBe(400)
    expect(out.providerId).toBe('puter')
    expect(out.modelId).toBe('openrouter:moonshotai/kimi-k3.2-flash')
    expect(out.hint).toMatch(/reasoning/i)
  })

  it('reads body.error.message and data.error.message envelopes', () => {
    expect(formatProviderError({ body: { error: { message: 'quota exceeded' } } }).message).toBe('quota exceeded')
    expect(formatProviderError({ data: { error: { message: 'model not found' } } }).message).toBe('model not found')
  })

  it('preserves HTTP status and chooses a status-specific hint', () => {
    const rateLimited = formatProviderError({ status: 429, statusText: 'Too Many Requests' })
    expect(rateLimited.status).toBe(429)
    expect(rateLimited.message).toContain('429')
    expect(rateLimited.hint).toMatch(/quota|balance/i)

    const unauthorized = formatProviderError({ status: 401, message: 'Unauthorized' })
    expect(unauthorized.status).toBe(401)
    expect(unauthorized.hint).toMatch(/sign-in|expired/i)

    const serverError = formatProviderError({ status: 503, statusText: 'Service Unavailable' })
    expect(serverError.status).toBe(503)
    expect(serverError.hint).toMatch(/server error/i)
  })

  it('keeps Error.message and Error.cause.message', () => {
    const inner = new Error('socket hang up')
    const outer = new Error('fetch failed', { cause: inner })
    const out = formatProviderError(outer)
    expect(out.message).toContain('fetch failed')
    expect(out.message).toContain('socket hang up')
  })

  it('never returns the bare "Unknown provider error" fallback', () => {
    for (const value of [{}, { success: false }, undefined, null, 'flat string failure', 42, { ok: false }]) {
      const out = formatProviderError(value)
      expect(out.message.length).toBeGreaterThan(0)
      expect(out.message).not.toBe(UNKNOWN)
      expect(out.summary).not.toContain(UNKNOWN)
    }
  })

  it('redacts bearer tokens, keys and secret fields from messages and JSON fallbacks', () => {
    const out = formatProviderError({
      message: 'rejected Authorization: Bearer tok_ABCDEFGH12345678 and sk-abcdefghijklmnop123456',
      authorization: 'Bearer super_secret_value_1234567890',
      apiKey: 'key_ABCDEFGH12345678',
      token: 'another_secret_token_value'
    })
    expect(out.message).not.toContain('tok_ABCDEFGH12345678')
    expect(out.message).not.toContain('sk-abcdefghijklmnop123456')
    expect(out.summary).not.toContain('super_secret_value_1234567890')
    expect(out.summary).not.toContain('another_secret_token_value')
  })

  it('falls back to a truncated, redacted JSON string for opaque objects', () => {
    const out = formatProviderError({ weird: 'shape', nested: { reason: 'x'.repeat(900) } })
    expect(out.message.length).toBeLessThanOrEqual(600)
    expect(out.message).toContain('weird')
  })

  it('redacts secret-looking key/value pairs and long key-like tokens', () => {
    expect(redactSecrets('token: abc123secret')).toContain('[redacted]')
    expect(redactSecrets('api_key=plainvalue')).not.toContain('plainvalue')
    expect(redactSecrets('A'.repeat(40))).toBe('[redacted]')
  })

  it("shows the exact Puter insufficient_funds sentence once, with the code only as its own field", () => {
    const sentence =
      "Your account doesn't have enough credits left for this request. Upgrade your plan at https://puter.com/#billing to continue."
    const shapes = [
      // SDK error + same sentence in `error` envelope and in `cause`
      Object.assign(new Error(`${sentence} (insufficient_funds)`), {
        code: 'insufficient_funds',
        error: { message: sentence, code: 'insufficient_funds' },
        cause: new Error(sentence)
      }),
      // Plain nested rejection envelope
      { success: false, error: { message: sentence, code: 'insufficient_funds' } },
      // Cause-only duplicate with differing case/whitespace
      { message: `  ${sentence}  `, code: 'insufficient_funds', cause: { message: sentence.toUpperCase() } }
    ]
    for (const shape of shapes) {
      const out = formatProviderError(shape, {
        providerId: 'puter',
        modelId: 'openrouter:moonshotai/kimi-k3.2-flash'
      })
      expect(out.message).toBe(sentence)
      expect(out.code).toBe('insufficient_funds')
      expect(out.message).not.toContain('(insufficient_funds)')
      expect(out.message).not.toContain(' → ')
      expect(out.message.split(sentence).length - 1).toBe(1)
      expect(out.summary.split(sentence).length - 1).toBe(1)
      expect(out.summary.split('insufficient_funds').length - 1).toBe(1)
      expect(out.summary).toContain('[insufficient_funds]')
      expect(out.hint).toMatch(/quota|billing|balance/i)
    }
  })

  it('dedupes case-insensitively and drops a cause already contained in the outer message', () => {
    const sameCase = formatProviderError({ message: 'Rate limit reached', cause: new Error('  rate LIMIT reached ') })
    expect(sameCase.message).toBe('Rate limit reached')

    const contained = formatProviderError({
      message: 'Provider error: quota exceeded for this model',
      cause: new Error('quota exceeded')
    })
    expect(contained.message).toBe('Provider error: quota exceeded for this model')
    expect(contained.message).not.toContain(' → ')
  })

  it('keeps genuinely different cause text joined once (outer first)', () => {
    const out = formatProviderError(new Error('fetch failed', { cause: new Error('socket hang up') }))
    expect(out.message).toBe('fetch failed → socket hang up')
  })
})

describe('asProviderError', () => {
  it('turns a plain rejection object into an Error with code and status attached', () => {
    const error = asProviderError(
      { error: { message: 'Invalid tool schema', code: 'invalid_schema', status: 422 } },
      { providerId: 'puter', modelId: 'openai/gpt-x' }
    )
    expect(error).toBeInstanceOf(Error)
    expect(error.message).toBe('Invalid tool schema')
    expect((error as Error & { code?: string }).code).toBe('invalid_schema')
    expect((error as Error & { status?: number }).status).toBe(422)
  })

  it('passes an existing Error through untouched', () => {
    const original = new Error('Already an Error')
    expect(asProviderError(original)).toBe(original)
  })

  it('rewrites the old masked message', () => {
    const masked = new Error('Unknown provider error')
    const rewritten = asProviderError(masked)
    expect(rewritten.message).not.toBe('Unknown provider error')
  })

  it('describeProviderError includes provider, model and hint', () => {
    const line = describeProviderError(
      { error: { message: 'Insufficient balance', code: 'insufficient_funds', status: 402 } },
      { providerId: 'puter', modelId: 'private/kimi-k3.2-flash' }
    )
    expect(line).toContain('Insufficient balance')
    expect(line).toContain('private/kimi-k3.2-flash')
    expect(line).toContain('puter')
  })
})
