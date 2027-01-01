import { afterEach, describe, expect, it, vi } from 'vitest'
import { CATALOG_BY_ID } from '../../src/main/providers/catalog'
import {
  ENV_KEY_FALLBACK,
  envKeyForProvider,
  envKeyNameForProvider,
  keyStatusForProvider,
  resolveProviderKeyWithEnv
} from '../../src/main/providers/providerKeys'
import { clampReasoningLevel, reasoningLevelsForModel } from '../../src/shared/reasoning/policy'
import { DLNEW_MODEL, DLNEW_MODEL_ID, PUBLIC_MODELS } from '../../src/shared/models'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('dl.new provider catalog entry', () => {
  it('is a first-class OpenAI-compatible provider at https://api.dl.new/v1', () => {
    const dlnew = CATALOG_BY_ID.get('dlnew')
    expect(dlnew).toBeDefined()
    expect(dlnew?.name).toBe('dl.new')
    expect(dlnew?.protocol).toBe('openai-compatible')
    expect(dlnew?.baseUrl).toBe('https://api.dl.new/v1')
    expect(dlnew?.defaultModel).toBe('deepseek/deepseek-v4.1-flash-1214')
    expect(dlnew?.models).toContain('deepseek/deepseek-v4.1-flash-1214')
    expect(dlnew?.envVars).toEqual(['DL_API_KEY'])
    expect(dlnew?.requiresConfiguration).toBe(false)
    expect(dlnew?.recommended).toBe(true)
    expect(dlnew?.source).toBe('curated')
  })

  it('carries the pre-seeded DeepSeek V4.1 Flash metadata and free-tier description', () => {
    const dlnew = CATALOG_BY_ID.get('dlnew')
    expect(dlnew?.contextWindow).toBe(1_000_000)
    expect(dlnew?.supportsParallelToolCalls).toBe(true)
    expect(dlnew?.supportsImages).toBe(true)
    expect(dlnew?.note).toBe(
      'Free tier: 10M tokens/week (95.5% caching applied, resets Mon 00:00 UTC) · DeepSeek V4.1 Flash 1214'
    )

    expect(DLNEW_MODEL_ID).toBe('deepseek/deepseek-v4.1-flash-1214')
    expect(DLNEW_MODEL.id).toBe('deepseek/deepseek-v4.1-flash-1214')
    expect(DLNEW_MODEL.displayName).toBe('DeepSeek V4.1 Flash 1214 · dl.new')
    expect(DLNEW_MODEL.providerId).toBe('dlnew')
    expect(DLNEW_MODEL.contextWindow).toBe(1_000_000)
    expect(DLNEW_MODEL.supportsTools).toBe(true)
    expect(DLNEW_MODEL.supportsParallelToolCalls).toBe(true)
    expect(DLNEW_MODEL.supportsImages).toBe(true)
    expect(DLNEW_MODEL.supportsReasoning).toBe(true)
    expect(DLNEW_MODEL.reasoningLevels).toEqual(['low', 'medium', 'high'])
    expect(PUBLIC_MODELS.some((model) => model.providerId === 'dlnew' && model.id === DLNEW_MODEL_ID)).toBe(true)
    // TokenRouter's free default stays in PUBLIC_MODELS and remains the default.
    expect(PUBLIC_MODELS.some((model) => model.providerId === 'tokenrouter')).toBe(true)
  })

  it('clamps reasoning levels to low | medium | high safely for DeepSeek V4.1 Flash', () => {
    expect(reasoningLevelsForModel(DLNEW_MODEL_ID)).toEqual(['low', 'medium', 'high'])
    expect(clampReasoningLevel(DLNEW_MODEL_ID, 'minimal')).toBe('low')
    expect(clampReasoningLevel(DLNEW_MODEL_ID, 'none')).toBe('low')
    expect(clampReasoningLevel(DLNEW_MODEL_ID, 'medium')).toBe('medium')
    expect(clampReasoningLevel(DLNEW_MODEL_ID, 'max')).toBe('high')
    expect(clampReasoningLevel(DLNEW_MODEL_ID, 'xhigh')).toBe('high')
  })

  it('lists the configured free providers with their canonical endpoints', () => {
    const kilo = CATALOG_BY_ID.get('kilo')
    expect(kilo?.baseUrl).toBe('https://ai-gateway.kilo.ai/api/v1')
    expect(kilo?.defaultModel).toBe('kilo-auto/free')
    expect(kilo?.keyless).toBe(true)
    const apinex = CATALOG_BY_ID.get('apinex')
    expect(apinex?.envVars).toContain('APINEX_API_KEY')
    expect(apinex?.protocol).toBe('openai-compatible')
    expect(CATALOG_BY_ID.get('freeinference')?.protocol).toBe('openai-compatible')
    expect(CATALOG_BY_ID.get('nvidia')?.baseUrl).toBe('https://integrate.api.nvidia.com/v1')
    expect(CATALOG_BY_ID.get('openrouter')?.defaultModel).toBe('deepseek/deepseek-v4.1-flash-1214:free')
  })
})

describe('provider key env fallback (main-only, renderer-safe status)', () => {
  it('maps dl.new → DL_API_KEY and APInex → APINEX_API_KEY only', () => {
    expect(envKeyNameForProvider('dlnew')).toBe('DL_API_KEY')
    expect(envKeyNameForProvider('apinex')).toBe('APINEX_API_KEY')
    expect(ENV_KEY_FALLBACK).toEqual({ dlnew: 'DL_API_KEY', apinex: 'APINEX_API_KEY' })
    expect(envKeyNameForProvider('tokenrouter')).toBeUndefined()
    expect(envKeyNameForProvider('openrouter')).toBeUndefined()
  })

  it('returns only { hasKey, source } — never the raw key string', () => {
    const env = { DL_API_KEY: 'dl_live_secret_value_1234567890', APINEX_API_KEY: 'apx_secret_value_0987654321' }
    const fromEnv = keyStatusForProvider('dlnew', false, env)
    expect(fromEnv).toEqual({ hasKey: true, source: 'env' })
    expect(Object.keys(fromEnv).sort()).toEqual(['hasKey', 'source'])
    expect(JSON.stringify(fromEnv)).not.toContain('dl_live_secret')
    expect(JSON.stringify(fromEnv)).not.toContain('1234567890')

    const apinexStatus = keyStatusForProvider('apinex', false, env)
    expect(apinexStatus).toEqual({ hasKey: true, source: 'env' })
    expect(JSON.stringify(apinexStatus)).not.toContain('apx_secret')

    // Vault wins over env.
    expect(keyStatusForProvider('dlnew', true, env)).toEqual({ hasKey: true, source: 'vault' })
    // No env fallback for providers without an entry.
    expect(keyStatusForProvider('tokenrouter', false, env)).toEqual({ hasKey: false, source: 'none' })
    expect(keyStatusForProvider('dlnew', false, {})).toEqual({ hasKey: false, source: 'none' })
    // Blank/whitespace env values count as unset.
    expect(keyStatusForProvider('dlnew', false, { DL_API_KEY: '   ' })).toEqual({ hasKey: false, source: 'none' })
  })

  it('resolves the raw key in main only: vault first, then env fallback', () => {
    const env = { DL_API_KEY: 'dl_env_key', APINEX_API_KEY: 'apx_env_key' }
    expect(resolveProviderKeyWithEnv('dlnew', 'vault-key', env)).toBe('vault-key')
    expect(resolveProviderKeyWithEnv('dlnew', null, env)).toBe('dl_env_key')
    expect(resolveProviderKeyWithEnv('apinex', '', env)).toBe('apx_env_key')
    expect(resolveProviderKeyWithEnv('tokenrouter', null, env)).toBeNull()
    expect(envKeyForProvider('tokenrouter', env)).toBeNull()
  })

  it('reads the process environment by default', () => {
    vi.stubEnv('DL_API_KEY', 'dl_process_env_key')
    vi.stubEnv('APINEX_API_KEY', 'apx_process_env_key')
    expect(keyStatusForProvider('dlnew', false)).toEqual({ hasKey: true, source: 'env' })
    expect(keyStatusForProvider('apinex', false)).toEqual({ hasKey: true, source: 'env' })
    expect(keyStatusForProvider('dlnew', true)).toEqual({ hasKey: true, source: 'vault' })
    expect(resolveProviderKeyWithEnv('dlnew', null)).toBe('dl_process_env_key')
    vi.stubEnv('DL_API_KEY', '')
    expect(keyStatusForProvider('dlnew', false)).toEqual({ hasKey: false, source: 'none' })
  })
})