import { readFile } from 'node:fs/promises'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { writeJsonAtomic } from '../storage/atomicJson'
import { accountFile, GUEST_ACCOUNT_ID } from '../auth/accountPaths'
import { activeAccountId, activeUserData } from '../auth/accounts'
import { markAccountDataDirty } from '../sync/dirtyBus'
import type {
  CustomProviderInput,
  ProviderCatalogEntry,
  ProviderConfig,
  ProviderConfigPatch,
  ProviderKeyStatus,
  ProviderModelsResult,
  ProviderProtocol,
  ProviderTestResult,
  ProviderView
} from '@shared/types'
import { CATALOG_BY_ID, PROVIDER_CATALOG } from './catalog'
import { keyStatusForProvider, resolveProviderKeyWithEnv } from './providerKeys'
import {
  clearProviderKey,
  getDecryptedProviderKey,
  listProvidersWithKeys,
  setProviderKey
} from '../security/vault'

interface ProviderState {
  version: 1
  overrides: Record<string, ProviderConfig>
  custom: ProviderCatalogEntry[]
}

const EMPTY_STATE: ProviderState = { version: 1, overrides: {}, custom: [] }
let cache: ProviderState | null = null

/** Per-account provider definitions live under `<userData>/accounts/<accountId>/providers.json`. */
const statePath = (): string => accountFile(activeUserData(), activeAccountId(), 'providers.json')

/** Legacy top-level `userData/providers.json` — adopted by the guest account as a copy. */
export function legacyProvidersPath(userData: string = activeUserData()): string {
  return join(userData, 'providers.json')
}

export function adoptLegacyGuestProviders(userData: string = activeUserData()): boolean {
  try {
    const legacy = legacyProvidersPath(userData)
    const guestTarget = accountFile(userData, GUEST_ACCOUNT_ID, 'providers.json')
    if (!existsSync(guestTarget) && existsSync(legacy)) {
      mkdirSync(dirname(guestTarget), { recursive: true })
      copyFileSync(legacy, guestTarget)
      return true
    }
  } catch {
    // best-effort adoption
  }
  return false
}

/** Drop the in-memory provider cache (called when switching accounts). */
export function resetProviderState(): void {
  cache = null
}

async function loadState(): Promise<ProviderState> {
  if (cache) return cache
  try {
    if (activeAccountId() === GUEST_ACCOUNT_ID) adoptLegacyGuestProviders()
    const raw = JSON.parse(await readFile(statePath(), 'utf8')) as Partial<ProviderState>
    cache = {
      version: 1,
      overrides: raw.overrides && typeof raw.overrides === 'object' ? raw.overrides : {},
      custom: Array.isArray(raw.custom) ? raw.custom : []
    }
  } catch {
    cache = { ...EMPTY_STATE, overrides: {}, custom: [] }
  }
  return cache
}

async function saveState(state: ProviderState): Promise<void> {
  cache = state
  await writeJsonAtomic(statePath(), state, { mode: 0o600, pretty: true })
  markAccountDataDirty('providers')
}

/** Per-account provider definitions (never API keys) — used by encrypted-free cloud sync. */
export async function exportProviderState(): Promise<{
  version: 1
  overrides: Record<string, ProviderConfig>
  custom: ProviderCatalogEntry[]
}> {
  const state = await loadState()
  return { version: 1, overrides: { ...state.overrides }, custom: state.custom.map((entry) => ({ ...entry })) }
}

/** Replace provider definitions from a validated + sanitized cloud snapshot. */
export async function importProviderState(remote: {
  version: 1
  overrides: Record<string, ProviderConfig>
  custom: ProviderCatalogEntry[]
}): Promise<void> {
  const state = await loadState()
  state.overrides = { ...remote.overrides }
  state.custom = [...remote.custom]
  await saveState(state)
}

function defaultConfig(entry: ProviderCatalogEntry, hasCredential = false): ProviderConfig {
  return {
    enabled: true,
    // TokenRouter stays pinned; dl.new joins the pinned group once a key is present
    // (vault or DL_API_KEY) so it is one click away as the primary model.
    pinned: entry.id === 'tokenrouter' || (entry.id === 'dlnew' && hasCredential),
    ...(entry.defaultModel ? { modelId: entry.defaultModel } : {}),
    ...(entry.local ? { modelsCache: entry.models } : {})
  }
}

function configKey(id: string): string {
  // 200+ providers share the device-wide override map; key it by provider id via a wrapper.
  // (See helpers below — overrides are stored per provider id under `overrides`.)
  return id
}
void configKey

function mergeConfig(entry: ProviderCatalogEntry, override?: ProviderConfig, hasCredential = false): ProviderConfig {
  const base = defaultConfig(entry, hasCredential)
  if (!override) return base
  return {
    ...base,
    ...override,
    ...(override.extraHeaders ? { extraHeaders: { ...override.extraHeaders } } : {}),
    ...(override.modelsCache ? { modelsCache: override.modelsCache } : base.modelsCache ? { modelsCache: base.modelsCache } : {})
  }
}

export function entryFor(id: string, state: ProviderState): ProviderCatalogEntry | undefined {
  return CATALOG_BY_ID.get(id) ?? state.custom.find((entry) => entry.id === id)
}

function viewOf(entry: ProviderCatalogEntry, override: ProviderConfig | undefined, keyIds: Set<string>): ProviderView {
  // Renderer-safe credential presence: vault first, then the read-only env fallback
  // (DL_API_KEY for dl.new, APINEX_API_KEY for APInex). The secret never leaves main.
  const keyStatus = keyStatusForProvider(entry.id, keyIds.has(entry.id))
  const hasApiKey = keyStatus.hasKey
  const config = mergeConfig(entry, override, hasApiKey)
  const configured = hasApiKey || Boolean(entry.local) || Boolean(entry.keyless) || entry.source === 'custom'
  return { ...entry, config, hasApiKey, configured, isCustom: entry.source === 'custom', keyStatus }
}

export async function listProviderViews(): Promise<ProviderView[]> {
  const state = await loadState()
  const keyIds = new Set(await listProvidersWithKeys().catch(() => []))
  // Custom providers first, then the curated + registry catalog.
  const entries = [...state.custom, ...PROVIDER_CATALOG]
  return entries.map((entry) => viewOf(entry, state.overrides[entry.id], keyIds))
}

export async function getProviderView(id: string): Promise<ProviderView | null> {
  const state = await loadState()
  const entry = entryFor(id, state)
  if (!entry) return null
  const keyIds = new Set(await listProvidersWithKeys().catch(() => []))
  return viewOf(entry, state.overrides[id], keyIds)
}

/** Explicit renderer-safe key presence check for one provider. */
export async function providerKeyStatus(id: string): Promise<ProviderKeyStatus> {
  const state = await loadState()
  if (!entryFor(id, state)) return { hasKey: false, source: 'none' }
  const keyIds = new Set(await listProvidersWithKeys().catch(() => []))
  return keyStatusForProvider(id, keyIds.has(id))
}

function cleanHeaders(headers: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!headers) return undefined
  const entries = Object.entries(headers)
    .map(([key, value]) => [key.trim(), String(value).trim()] as const)
    .filter(([key]) => /^[A-Za-z0-9-]+$/.test(key) && key.length > 0)
  return entries.length ? Object.fromEntries(entries) : undefined
}

export async function updateProviderConfig(id: string, patch: ProviderConfigPatch): Promise<ProviderView> {
  const state = await loadState()
  const entry = entryFor(id, state)
  if (!entry) throw new Error(`Unknown provider: ${id}`)
  const current = mergeConfig(entry, state.overrides[id])
  const next: ProviderConfig = { ...current, ...patch }
  if (patch.extraHeaders !== undefined) next.extraHeaders = cleanHeaders(patch.extraHeaders)
  if (patch.modelsCache !== undefined) next.modelsCache = patch.modelsCache.slice(0, 400)
  state.overrides = { ...state.overrides, [id]: next }
  await saveState(state)
  return getProviderView(id) as Promise<ProviderView>
}

export async function addCustomProvider(input: CustomProviderInput): Promise<ProviderView> {
  const state = await loadState()
  const slug =
    input.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28) || 'provider'
  const id = `custom-${slug}-${randomBytes(3).toString('hex')}`
  const entry: ProviderCatalogEntry = {
    id,
    name: input.name,
    protocol: input.protocol as ProviderProtocol,
    baseUrl: input.baseUrl.replace(/\/+$/, ''),
    defaultModel: input.modelId ?? '',
    models: input.modelId ? [input.modelId] : [],
    envVars: [],
    category: 'custom',
    recommended: false,
    requiresConfiguration: false,
    source: 'custom'
  }
  state.custom = [...state.custom, entry]
  state.overrides = {
    ...state.overrides,
    [id]: {
      enabled: true,
      pinned: false,
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(input.headers ? { extraHeaders: cleanHeaders(input.headers) } : {}),
      ...(input.contextWindow ? { contextWindow: input.contextWindow } : {}),
      ...(input.maxOutputTokens ? { maxOutputTokens: input.maxOutputTokens } : {})
    }
  }
  await saveState(state)
  if (input.apiKey) await setProviderKey(id, input.apiKey)
  return getProviderView(id) as Promise<ProviderView>
}

export async function removeCustomProvider(id: string): Promise<void> {
  const state = await loadState()
  if (!state.custom.some((entry) => entry.id === id)) throw new Error('Only custom providers can be removed.')
  state.custom = state.custom.filter((entry) => entry.id !== id)
  delete state.overrides[id]
  await saveState(state)
  await clearProviderKey(id).catch(() => undefined)
}

export async function storeProviderKey(id: string, apiKey: string): Promise<void> {
  const state = await loadState()
  if (!entryFor(id, state)) throw new Error(`Unknown provider: ${id}`)
  await setProviderKey(id, apiKey)
}

export async function removeProviderKey(id: string): Promise<void> {
  await clearProviderKey(id)
}

/* ------------------ runtime resolution ------------------ */

function trimSlash(url: string): string {
  return url.replace(/\/+$/, '')
}

/** Resolve the effective base URL for a provider view (override wins, except TokenRouter legacy settings fallback). */
export function effectiveBaseUrl(view: ProviderView): string {
  return trimSlash(view.config.baseUrl?.trim() || view.baseUrl || '')
}

export function effectiveModelId(view: ProviderView): string {
  return (view.config.modelId ?? view.defaultModel ?? '').trim()
}

export function effectiveRoute(view: ProviderView): 'chat_completions' | 'responses' {
  return view.config.route ?? 'chat_completions'
}

export interface ProviderRuntime {
  view: ProviderView
  protocol: ProviderProtocol
  baseUrl: string
  modelId: string
  route: 'chat_completions' | 'responses'
  apiKey: string | null
  headers: Record<string, string>
  maxOutputTokens?: number
  contextWindow?: number
}

export async function resolveProviderRuntime(id: string): Promise<ProviderRuntime> {
  const view = await getProviderView(id)
  if (!view) throw new Error(`Unknown provider: ${id}`)
  const baseUrl = effectiveBaseUrl(view)
  if (!baseUrl) {
    throw new Error(
      `${view.name} needs a Base URL before it can be used. ${view.note ?? 'Open Settings → Providers to configure it.'}`
    )
  }
  // Main-process only: safeStorage vault first, then the read-only env fallback
  // (DL_API_KEY for dl.new, APINEX_API_KEY for APInex).
  const vaultKey = await getDecryptedProviderKey(id).catch(() => null)
  const apiKey = resolveProviderKeyWithEnv(id, vaultKey)
  return {
    view,
    protocol: view.protocol,
    baseUrl,
    modelId: effectiveModelId(view),
    route: effectiveRoute(view),
    apiKey,
    headers: cleanHeaders(view.config.extraHeaders) ?? {},
    maxOutputTokens: view.config.maxOutputTokens,
    contextWindow: view.config.contextWindow
  }
}

/* ------------------ live models + connection test ------------------ */

function authHeadersFor(view: ProviderView, apiKey: string | null): Record<string, string> {
  const headers: Record<string, string> = { accept: 'application/json', ...(cleanHeaders(view.config.extraHeaders) ?? {}) }
  if (!apiKey) return headers
  if (view.protocol === 'anthropic-messages') {
    headers['x-api-key'] = apiKey
    headers['anthropic-version'] = '2023-06-01'
  } else if (view.protocol === 'google-gemini') {
    headers['x-goog-api-key'] = apiKey
  } else if (view.protocol === 'azure-openai') {
    headers['api-key'] = apiKey
  } else {
    headers.authorization = `Bearer ${apiKey}`
  }
  return headers
}

async function fetchModelIds(view: ProviderView, apiKey: string | null, signal?: AbortSignal): Promise<string[]> {
  const base = effectiveBaseUrl(view)
  if (!base) throw new Error('Base URL is not configured.')
  if (view.protocol === 'custom' || view.protocol === 'aws-bedrock' || view.protocol === 'google-vertex') {
    throw new Error(view.note ?? 'This provider needs a custom/cloud adapter rather than a /models endpoint.')
  }
  let url: string
  if (view.protocol === 'anthropic-messages') url = `${base}/models?limit=200`
  else if (view.protocol === 'google-gemini') url = `${/\/v1beta$/.test(base) ? base : `${base}/v1beta`}/models?pageSize=200`
  else if (view.protocol === 'azure-openai') url = `${base.replace(/\/(openai)?\/?$/, '')}/openai/models?api-version=2024-10-21`
  else url = `${base}/models`
  const response = await fetch(url, { headers: authHeadersFor(view, apiKey), signal })
  if (!response.ok) {
    let detail = response.statusText
    try {
      const body = await response.text()
      try {
        const parsed = JSON.parse(body) as { error?: { message?: string } | string; message?: string }
        detail = typeof parsed.error === 'string' ? parsed.error : parsed.error?.message ?? parsed.message ?? body.slice(0, 300)
      } catch {
        detail = body.slice(0, 300) || detail
      }
    } catch {
      // ignore
    }
    throw new Error(`${response.status}: ${detail}`)
  }
  const payload = (await response.json()) as Record<string, any>
  let ids: string[] = []
  if (view.protocol === 'google-gemini') {
    ids = (Array.isArray(payload.models) ? payload.models : [])
      .filter((m: any) => !Array.isArray(m.supportedGenerationMethods) || m.supportedGenerationMethods.includes('generateContent'))
      .map((m: any) => String(m.name ?? '').replace(/^models\//, ''))
      .filter(Boolean)
  } else if (view.protocol === 'anthropic-messages') {
    ids = (Array.isArray(payload.data) ? payload.data : []).map((m: any) => String(m.id ?? '')).filter(Boolean)
  } else {
    const list = Array.isArray(payload.data) ? payload.data : Array.isArray(payload.models) ? payload.models : []
    ids = list.map((m: any) => String(typeof m === 'string' ? m : m.id ?? m.name ?? '').replace(/^models\//, '')).filter(Boolean)
  }
  return [...new Set(ids)].slice(0, 400)
}

/** Query the provider's `/models` endpoint, cache the result in the provider config and return it. */
export async function refreshProviderModels(id: string): Promise<ProviderModelsResult> {
  const view = await getProviderView(id)
  if (!view) return { ok: false, error: 'Unknown provider.' }
  try {
    const vaultKey = await getDecryptedProviderKey(id).catch(() => null)
    const apiKey = resolveProviderKeyWithEnv(id, vaultKey)
    const models = await fetchModelIds(view, apiKey)
    await updateProviderConfig(id, { modelsCache: models }).catch(() => undefined)
    return { ok: true, models }
  } catch (error) {
    // Providers that do not expose /models (e.g. dl.new) keep their pre-seeded model list.
    const seeded = [...new Set([view.defaultModel, ...view.models, ...(view.config.modelsCache ?? [])].filter(Boolean))]
    const message = error instanceof Error ? error.message : String(error)
    if (/^(404|405|501):/.test(message)) {
      return { ok: false, models: seeded, error: 'This provider does not expose /models — keeping the pre-seeded model list.' }
    }
    return { ok: false, models: seeded.length ? seeded : undefined, error: message }
  }
}

/** Lightweight connection check used by Settings → Providers "Test connection". */
export async function testProviderConnection(id: string): Promise<ProviderTestResult> {
  const view = await getProviderView(id)
  if (!view) return { ok: false, message: 'Unknown provider.' }
  if (!effectiveBaseUrl(view)) {
    return { ok: false, message: `Requires configuration: ${view.note ?? 'set a Base URL first.'}` }
  }
  if (view.protocol === 'custom' || view.protocol === 'aws-bedrock' || view.protocol === 'google-vertex') {
    return { ok: false, message: view.note ?? 'Requires a dedicated adapter (not a generic /models endpoint).' }
  }
  const started = Date.now()
  try {
    const vaultKey = await getDecryptedProviderKey(id).catch(() => null)
    const apiKey = resolveProviderKeyWithEnv(id, vaultKey)
    const models = await fetchModelIds(view, apiKey)
    return {
      ok: true,
      status: 200,
      latencyMs: Date.now() - started,
      message: `Connected — ${models.length} model${models.length === 1 ? '' : 's'} available.`
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const statusMatch = /^(\d{3}):/.exec(message)
    return { ok: false, status: statusMatch ? Number(statusMatch[1]) : undefined, message }
  }
}