import { describe, expect, it } from 'vitest'
import { CATALOG_BY_ID, PROVIDER_CATALOG, PROVIDER_CATALOG_STATS } from '../../src/main/providers/catalog'
import { ProviderRequestError, isRetryableProviderError, retryAfterFromHeader } from '../../src/main/providers/errors'

describe('200+ provider catalog', () => {
  it('ships well over 200 providers with unique ids', () => {
    expect(PROVIDER_CATALOG.length).toBeGreaterThanOrEqual(200)
    const ids = PROVIDER_CATALOG.map((provider) => provider.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(PROVIDER_CATALOG_STATS.total).toBe(PROVIDER_CATALOG.length)
  })

  it('keeps TokenRouter as the default provider with the expected defaults', () => {
    const tokenrouter = CATALOG_BY_ID.get('tokenrouter')
    expect(tokenrouter).toBeDefined()
    expect(tokenrouter?.baseUrl).toBe('https://api.tokenrouter.com/v1')
    expect(tokenrouter?.defaultModel).toBe('deepseek/deepseek-v4.1-flash-1214-free')
    expect(tokenrouter?.protocol).toBe('openai-compatible')
    expect(tokenrouter?.recommended).toBe(true)
    expect(tokenrouter?.requiresConfiguration).toBe(false)
  })

  it('covers every protocol adapter family', () => {
    const protocols = new Set(PROVIDER_CATALOG.map((provider) => provider.protocol))
    expect(protocols.has('openai-compatible')).toBe(true)
    expect(protocols.has('anthropic-messages')).toBe(true)
    expect(protocols.has('google-gemini')).toBe(true)
    expect(protocols.has('azure-openai')).toBe(true)
    expect(protocols.has('aws-bedrock')).toBe(true)
    expect(protocols.has('google-vertex')).toBe(true)
    expect(protocols.has('custom')).toBe(true)
  })

  it('never invents a URL: every usable provider has an absolute http(s) base URL', () => {
    for (const provider of PROVIDER_CATALOG) {
      if (provider.requiresConfiguration && !provider.baseUrl) continue
      expect(provider.baseUrl, provider.id).toMatch(/^https?:\/\//)
    }
    const local = PROVIDER_CATALOG.filter((provider) => provider.local)
    expect(local.length).toBeGreaterThanOrEqual(5)
    for (const provider of local) expect(provider.baseUrl).toMatch(/^http:\/\/(localhost|127\.0\.0\.1)/)
  })

  it('marks unusable entries as Requires configuration instead of guessing', () => {
    for (const id of ['azure-openai', 'amazon-bedrock', 'google-vertex', 'freepi', '100mseek']) {
      const provider = CATALOG_BY_ID.get(id)
      expect(provider, id).toBeDefined()
      expect(provider?.requiresConfiguration, id).toBe(true)
    }
    const needsConfig = PROVIDER_CATALOG.filter((provider) => provider.requiresConfiguration)
    expect(needsConfig.length).toBeGreaterThan(0)
    expect(needsConfig.length).toBeLessThan(PROVIDER_CATALOG.length / 2)
  })

  it('includes the expected category spread and curated relay/local entries', () => {
    const categories = new Set(PROVIDER_CATALOG.map((provider) => provider.category))
    for (const category of ['routers', 'cloud', 'fast-inference', 'free-relays', 'local', 'labs']) {
      expect(categories.has(category), category).toBe(true)
    }
    expect(CATALOG_BY_ID.get('ollama')?.local).toBe(true)
    expect(CATALOG_BY_ID.get('lmstudio')?.baseUrl).toBe('http://localhost:1234/v1')
    expect(CATALOG_BY_ID.get('openrouter')?.category).toBe('routers')
  })
})

describe('provider error classification for fallback chains', () => {
  it('treats 429, 408 and 5xx as retryable and 4xx auth errors as fatal', () => {
    expect(isRetryableProviderError(new ProviderRequestError('rate limited', { status: 429 }))).toBe(true)
    expect(isRetryableProviderError(new ProviderRequestError('overloaded', { status: 529 }))).toBe(true)
    expect(isRetryableProviderError(new ProviderRequestError('timeout', { status: 408 }))).toBe(true)
    expect(isRetryableProviderError(new ProviderRequestError('bad key', { status: 401 }))).toBe(false)
    expect(isRetryableProviderError(new ProviderRequestError('bad request', { status: 400 }))).toBe(false)
    expect(isRetryableProviderError(new ProviderRequestError('nope', { retryable: false }))).toBe(false)
    expect(isRetryableProviderError(new ProviderRequestError('forced', { retryable: true }))).toBe(true)
  })

  it('treats network failures as retryable but cancellations as not', () => {
    const network = Object.assign(new TypeError('fetch failed'), { code: 'ECONNRESET' })
    expect(isRetryableProviderError(network)).toBe(true)
    const aborted = Object.assign(new Error('aborted'), { name: 'AbortError' })
    expect(isRetryableProviderError(aborted)).toBe(false)
  })

  it('parses retry-after headers in seconds and HTTP-date form', () => {
    expect(retryAfterFromHeader('12')).toBe(12_000)
    expect(retryAfterFromHeader(null)).toBeUndefined()
    expect(retryAfterFromHeader('soon')).toBeUndefined()
    const future = new Date(Date.now() + 30_000).toUTCString()
    const ms = retryAfterFromHeader(future)
    expect(ms).toBeGreaterThan(0)
    expect(ms).toBeLessThanOrEqual(31_000)
  })
})