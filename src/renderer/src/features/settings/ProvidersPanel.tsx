import { Check, Loader2, Pin, Plus, RefreshCw, Search, Trash2, X, Zap } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ProviderConfigPatch, ProviderRoute, ProviderTestResult, ProviderView } from '@shared/types'
import { DEFAULT_FREE_FALLBACK_ORDER } from '@shared/fallback'
import { Dropdown } from '../../components/Dropdown'
import { useAppStore } from '../../stores/appStore'

const CATEGORY_TABS: { id: string; label: string; test: (provider: ProviderView) => boolean }[] = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'configured', label: 'Configured', test: (provider) => provider.configured },
  { id: 'pinned', label: 'Pinned', test: (provider) => Boolean(provider.config.pinned) },
  { id: 'recommended', label: 'Recommended', test: (provider) => provider.recommended },
  { id: 'routers', label: 'Routers', test: (provider) => provider.category === 'routers' },
  { id: 'cloud', label: 'Cloud', test: (provider) => provider.category === 'cloud' || provider.category === 'labs' },
  { id: 'fast', label: 'Fast Inference', test: (provider) => provider.category === 'fast-inference' },
  { id: 'relays', label: 'Free / Relays', test: (provider) => provider.category === 'free-relays' },
  { id: 'local', label: 'Local', test: (provider) => provider.category === 'local' },
  { id: 'custom', label: 'Custom', test: (provider) => provider.isCustom }
]

const PROTOCOL_TEXT: Record<string, string> = {
  'openai-compatible': 'OpenAI-compatible',
  'anthropic-messages': 'Anthropic Messages',
  'google-gemini': 'Google Gemini',
  'azure-openai': 'Azure OpenAI',
  'aws-bedrock': 'AWS Bedrock (Local Adapter)',
  'google-vertex': 'Google Vertex (Local Adapter)',
  custom: 'Custom schema (Requires configuration)'
}

function parseHeaders(text: string): { ok: true; headers: Record<string, string> } | { ok: false; error: string } {
  const headers: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const colon = line.indexOf(':')
    if (colon <= 0) return { ok: false, error: `Header line is missing "Name: value" format: ${line.slice(0, 40)}` }
    headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim()
  }
  return { ok: true, headers }
}

function headersToText(headers?: Record<string, string>): string {
  return Object.entries(headers ?? {})
    .map(([key, value]) => `${key}: ${value}`)
    .join('\n')
}

export function ProvidersPanel(): React.JSX.Element {
  const {
    providers,
    settings,
    providerFocusId,
    refreshProviders,
    updateSettings,
    setSettingsTab
  } = useAppStore()
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('all')
  const [selectedId, setSelectedId] = useState<string>(providerFocusId ?? settings?.providerId ?? 'tokenrouter')
  const [limit, setLimit] = useState(60)

  useEffect(() => {
    if (providerFocusId) setSelectedId(providerFocusId)
  }, [providerFocusId])

  const filtered = useMemo(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const cat = CATEGORY_TABS.find((tab) => tab.id === category) ?? CATEGORY_TABS[0]
    return providers
      .filter((provider) => cat.test(provider))
      .filter((provider) => {
        if (terms.length === 0) return true
        const haystack = `${provider.name} ${provider.id} ${provider.category} ${provider.protocol} ${provider.defaultModel} ${provider.models.slice(0, 4).join(' ')}`.toLowerCase()
        return terms.every((term) => haystack.includes(term))
      })
      .sort((a, b) => {
        const rank = (provider: ProviderView): number =>
          provider.id === 'tokenrouter' ? 0 : provider.isCustom ? 1 : provider.config.pinned ? 2 : provider.configured ? 3 : provider.recommended ? 4 : 5
        return rank(a) - rank(b) || a.name.localeCompare(b.name)
      })
  }, [providers, query, category])

  useEffect(() => {
    setLimit(60)
  }, [query, category])

  const selected = providers.find((provider) => provider.id === selectedId) ?? providers[0] ?? null

  return (
    <div className="providers-panel">
      <aside className="providers-list-pane">
        <div className="providers-search">
          <Search />
          <input
            value={query}
            placeholder={`Search ${providers.length} providers…`}
            aria-label="Search providers"
            onChange={(event) => setQuery(event.target.value)}
          />
          {query && (
            <button aria-label="Clear provider search" onClick={() => setQuery('')}>
              <X />
            </button>
          )}
        </div>
        <div className="providers-cats" role="tablist" aria-label="Provider categories">
          {CATEGORY_TABS.map((tab) => (
            <button
              key={tab.id}
              role="tab"
              aria-selected={category === tab.id}
              className={category === tab.id ? 'active' : ''}
              onClick={() => setCategory(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div
          className="providers-scroll"
          role="listbox"
          aria-label="Providers"
          onScroll={(event) => {
            const el = event.currentTarget
            if (el.scrollTop + el.clientHeight > el.scrollHeight - 140 && limit < filtered.length) {
              setLimit((value) => Math.min(filtered.length, value + 80))
            }
          }}
        >
          {filtered.slice(0, limit).map((provider) => (
            <button
              key={provider.id}
              role="option"
              aria-selected={provider.id === selected?.id}
              className={`provider-row ${provider.id === selected?.id ? 'active' : ''}`}
              onClick={() => setSelectedId(provider.id)}
            >
              <span className="provider-row-top">
                <span className="provider-row-name">{provider.name}</span>
                {provider.config.pinned && <Pin className="provider-pin" />}
                {provider.hasApiKey && <span className="provider-dot ok" title="API key stored" />}
              </span>
              <span className="provider-row-meta">
                {provider.requiresConfiguration
                  ? 'Requires configuration'
                  : provider.isCustom
                    ? 'Custom endpoint'
                    : provider.config.modelId ?? provider.defaultModel ?? 'No default model'}
              </span>
            </button>
          ))}
          {filtered.length === 0 && <div className="providers-empty">No providers match “{query}”.</div>}
          {filtered.length > limit && (
            <button className="providers-more" onClick={() => setLimit((value) => value + 80)}>
              Show {Math.min(80, filtered.length - limit)} more of {filtered.length}
            </button>
          )}
        </div>
        <div className="providers-count">
          {filtered.length.toLocaleString()} shown · {providers.length.toLocaleString()} total
        </div>
      </aside>

      <section className="providers-editor-pane">
        {selected ? (
          <ProviderEditor key={selected.id} provider={selected} onRefresh={refreshProviders} />
        ) : (
          <div className="providers-empty">Loading providers…</div>
        )}
        <CustomProviderForm onRefresh={refreshProviders} />
        <FallbackChainEditor
          providers={providers}
          fallbacks={settings?.fallbacks ?? []}
          autoFallback={settings?.fallbackChain ?? true}
          onAutoChange={(fallbackChain) => void updateSettings({ fallbackChain })}
          onChange={(fallbacks) => void updateSettings({ fallbacks })}
        />
        <p className="providers-footnote">
          Keys are stored independently per provider, encrypted by Electron safeStorage, and decrypted
          only inside the main process. dl.new and APInex also accept a read-only environment fallback
          (DL_API_KEY / APINEX_API_KEY) — the renderer only ever sees “Loaded from …”, never the key.
          The default provider is TokenRouter (https://api.tokenrouter.com/v1 · deepseek/deepseek-v4.1-flash-1214-free);
          dl.new (https://api.dl.new/v1 · deepseek/deepseek-v4.1-flash-1214, free tier 10M tokens/week) is selectable
          whenever a key is present.{' '}
          <button className="link-button" onClick={() => setSettingsTab('workspace')}>
            Private Developer Workspace settings →
          </button>
        </p>
      </section>
    </div>
  )
}

function ProviderEditor({
  provider,
  onRefresh
}: {
  provider: ProviderView
  onRefresh: () => Promise<void>
}): React.JSX.Element {
  const { updateSettings, settings, providers } = useAppStore()
  const [baseUrl, setBaseUrl] = useState(provider.config.baseUrl ?? provider.baseUrl ?? '')
  const [modelId, setModelId] = useState(provider.config.modelId ?? provider.defaultModel ?? '')
  const [route, setRoute] = useState<ProviderRoute>(provider.config.route ?? 'chat_completions')
  const [headersText, setHeadersText] = useState(headersToText(provider.config.extraHeaders))
  const [contextWindow, setContextWindow] = useState(provider.config.contextWindow ? String(provider.config.contextWindow) : '')
  const [maxOutputTokens, setMaxOutputTokens] = useState(provider.config.maxOutputTokens ? String(provider.config.maxOutputTokens) : '')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [testResult, setTestResult] = useState<ProviderTestResult | null>(null)
  const [modelOptions, setModelOptions] = useState<string[]>(
    [...new Set([...(provider.config.modelsCache ?? []), ...provider.models, provider.defaultModel].filter(Boolean))]
  )
  const isActive = settings?.providerId === provider.id

  const saveConfig = async (patch?: ProviderConfigPatch): Promise<void> => {
    setBusy('save')
    setMessage(null)
    try {
      const parsedHeaders = parseHeaders(headersText)
      if (!parsedHeaders.ok) {
        setMessage(parsedHeaders.error)
        return
      }
      const payload: ProviderConfigPatch = {
        baseUrl: baseUrl.trim(),
        modelId: modelId.trim() || undefined,
        route,
        extraHeaders: parsedHeaders.headers,
        contextWindow: contextWindow.trim() ? Number(contextWindow) : undefined,
        maxOutputTokens: maxOutputTokens.trim() ? Number(maxOutputTokens) : undefined,
        ...(patch ?? {})
      }
      await window.netty.providers.update(provider.id, payload)
      await onRefresh()
      setMessage(patch?.pinned !== undefined || patch?.enabled !== undefined ? 'Provider updated.' : 'Provider settings saved.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }

  const useForChat = async (): Promise<void> => {
    const chosenModel = modelId.trim() || provider.defaultModel
    if (!chosenModel) {
      setMessage('Add a Model ID first.')
      return
    }
    await updateSettings({ providerId: provider.id, modelId: chosenModel })
    setMessage(`Active provider set to ${provider.name} (${chosenModel}).`)
  }

  const saveKey = async (): Promise<void> => {
    if (!apiKey.trim()) return
    setBusy('key')
    setMessage(null)
    try {
      await window.netty.providers.setKey(provider.id, apiKey.trim())
      setApiKey('')
      await onRefresh()
      setMessage('API key stored securely in the OS keychain.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(null)
    }
  }

  const clearKey = async (): Promise<void> => {
    setBusy('key')
    try {
      await window.netty.providers.clearKey(provider.id)
      await onRefresh()
      setMessage('API key removed.')
    } finally {
      setBusy(null)
    }
  }

  const testConnection = async (): Promise<void> => {
    setBusy('test')
    setTestResult(null)
    try {
      const result = await window.netty.providers.test(provider.id)
      setTestResult(result)
    } finally {
      setBusy(null)
    }
  }

  const fetchModels = async (): Promise<void> => {
    setBusy('models')
    setMessage(null)
    try {
      const result = await window.netty.providers.fetchModels(provider.id)
      if (result.models?.length) setModelOptions(result.models)
      if (result.ok && result.models) {
        setMessage(`Fetched ${result.models.length} live models from ${provider.name}.`)
      } else {
        setMessage(result.error ?? 'Could not fetch live models.')
      }
      await onRefresh()
    } finally {
      setBusy(null)
    }
  }

  const removeCustom = async (): Promise<void> => {
    setBusy('remove')
    try {
      await window.netty.providers.removeCustom(provider.id)
      await onRefresh()
    } finally {
      setBusy(null)
    }
  }

  const configuredOthers = providers.filter(
    (item) => item.id !== provider.id && !item.requiresConfiguration && (item.configured || item.recommended)
  )

  return (
    <div className="provider-editor">
      <header className="provider-editor-head">
        <div>
          <h4>{provider.name}</h4>
          <span className="provider-id">{provider.id}</span>
        </div>
        <div className="provider-badges">
          <span className="pbadge">{PROTOCOL_TEXT[provider.protocol] ?? provider.protocol}</span>
          {provider.recommended && <span className="pbadge accent">Recommended</span>}
          {provider.requiresConfiguration && <span className="pbadge warn">Requires configuration</span>}
          {isActive && <span className="pbadge ok"><Check /> Active</span>}
        </div>
      </header>

      <div className="provider-toggles">
        <button
          className={`toggle-pill ${provider.config.enabled === false ? '' : 'on'}`}
          onClick={() => void saveConfig({ enabled: provider.config.enabled === false })}
          disabled={busy !== null}
        >
          {provider.config.enabled === false ? 'Disabled' : 'Enabled'}
        </button>
        <button
          className={`toggle-pill ${provider.config.pinned ? 'on' : ''}`}
          onClick={() => void saveConfig({ pinned: !provider.config.pinned })}
          disabled={busy !== null}
        >
          <Pin /> {provider.config.pinned ? 'Pinned' : 'Pin provider'}
        </button>
        <button className="primary-button small" onClick={() => void useForChat()} disabled={!provider.configured && !provider.local}>
          Use for chat
        </button>
        {provider.isCustom && (
          <button className="danger-link" onClick={() => void removeCustom()} disabled={busy !== null}>
            <Trash2 /> Remove custom provider
          </button>
        )}
      </div>

      {provider.note && <p className="provider-note">{provider.note}</p>}
      {provider.docUrl && (
        <p className="provider-doc">
          Docs: <span className="mono">{provider.docUrl}</span>
          {provider.envVars.length > 0 && <> · env: <span className="mono">{provider.envVars.join(', ')}</span></>}
        </p>
      )}

      <div className="provider-form">
        <label className="field">
          <span>Base URL {provider.baseUrl && <small className="field-default">Catalog default: {provider.baseUrl}</small>}</span>
          <input value={baseUrl} spellCheck={false} placeholder="https://api.example.com/v1" onChange={(event) => setBaseUrl(event.target.value)} />
        </label>
        <div className="field-grid">
          <label className="field">
            <span>Model ID</span>
            <input
              value={modelId}
              spellCheck={false}
              list={`models-${provider.id}`}
              placeholder="Model or deployment name"
              onChange={(event) => setModelId(event.target.value)}
            />
            <datalist id={`models-${provider.id}`}>
              {modelOptions.slice(0, 200).map((model) => (
                <option key={model} value={model} />
              ))}
            </datalist>
          </label>
          {(provider.protocol === 'openai-compatible' || provider.protocol === 'azure-openai') && (
            <div className="field">
              <span>Route</span>
              <Dropdown
                ariaLabel="API route"
                className="field-dropdown"
                value={route}
                options={[
                  { value: 'chat_completions', label: 'Chat Completions', description: 'POST /chat/completions (default)' },
                  { value: 'responses', label: 'Responses', description: 'POST /responses where supported' }
                ]}
                onChange={(next) => setRoute(next as ProviderRoute)}
              />
            </div>
          )}
        </div>
        <label className="field">
          <span>
            API key
            {provider.keyStatus?.source === 'env' ? (
              <span className="field-badge ok" title="Read-only environment fallback — no key is exposed to the UI">
                <Check /> Loaded from {provider.envVars[0] ?? 'environment'}
              </span>
            ) : provider.hasApiKey ? (
              <span className="field-badge ok"><Check /> Stored in OS keychain</span>
            ) : provider.keyless ? (
              <span className="field-badge ok">Keyless — no key needed</span>
            ) : provider.local || provider.isCustom ? (
              <span className="field-badge">Optional</span>
            ) : (
              <span className="field-badge">Not stored</span>
            )}
          </span>
          <div className="secret-row">
            <input
              type="password"
              autoComplete="off"
              value={apiKey}
              placeholder={provider.hasApiKey ? '•••••••••••••••• (stored — type to replace)' : provider.local ? 'Local runtimes usually need no key' : 'Enter API key'}
              onChange={(event) => setApiKey(event.target.value)}
            />
            <button className="secondary-button small" onClick={() => void saveKey()} disabled={!apiKey.trim() || busy !== null}>
              {busy === 'key' ? <Loader2 className="spin" /> : 'Save key'}
            </button>
            {provider.hasApiKey && (
              <button className="danger-link small" onClick={() => void clearKey()} disabled={busy !== null}>
                Clear
              </button>
            )}
          </div>
        </label>
        <label className="field">
          <span>Extra headers <small className="field-default">one Header-Name: value per line (auth schemes, org ids, …)</small></span>
          <textarea
            rows={2}
            spellCheck={false}
            value={headersText}
            placeholder="X-Custom-Header: value"
            onChange={(event) => setHeadersText(event.target.value)}
          />
        </label>
        <div className="field-grid">
          <label className="field">
            <span>Context window override</span>
            <input value={contextWindow} inputMode="numeric" placeholder="tokens (optional)" onChange={(event) => setContextWindow(event.target.value)} />
          </label>
          <label className="field">
            <span>Max output tokens override</span>
            <input value={maxOutputTokens} inputMode="numeric" placeholder="tokens (optional)" onChange={(event) => setMaxOutputTokens(event.target.value)} />
          </label>
        </div>
      </div>

      <div className="provider-actions">
        <button className="primary-button small" onClick={() => void saveConfig()} disabled={busy !== null}>
          {busy === 'save' ? <Loader2 className="spin" /> : 'Save provider'}
        </button>
        <button className="secondary-button small" onClick={() => void testConnection()} disabled={busy !== null}>
          {busy === 'test' ? <Loader2 className="spin" /> : <Zap />} Test connection
        </button>
        <button className="secondary-button small" onClick={() => void fetchModels()} disabled={busy !== null}>
          {busy === 'models' ? <Loader2 className="spin" /> : <RefreshCw />} Fetch live models
        </button>
        {message && <span className="provider-message">{message}</span>}
      </div>
      {testResult && (
        <div className={`provider-test ${testResult.ok ? 'ok' : 'fail'}`} role="status">
          {testResult.ok ? <Check /> : <X />}
          <span>
            {testResult.message}
            {testResult.latencyMs !== undefined ? ` (${testResult.latencyMs} ms)` : ''}
          </span>
        </div>
      )}
      {configuredOthers.length > 0 && settings && (
        <p className="provider-hint">
          Fallback chain entries can reference {configuredOthers.length} other configured/recommended providers (see below).
        </p>
      )}
    </div>
  )
}

function CustomProviderForm({ onRefresh }: { onRefresh: () => Promise<void> }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [protocol, setProtocol] = useState<'openai-compatible' | 'anthropic-messages' | 'google-gemini'>('openai-compatible')
  const [baseUrl, setBaseUrl] = useState('')
  const [modelId, setModelId] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [headersText, setHeadersText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) nameRef.current?.focus()
  }, [open])

  const submit = async (): Promise<void> => {
    setError(null)
    const parsed = parseHeaders(headersText)
    if (!parsed.ok) {
      setError(parsed.error)
      return
    }
    try {
      await window.netty.providers.addCustom({
        name: name.trim(),
        protocol,
        baseUrl: baseUrl.trim(),
        modelId: modelId.trim() || undefined,
        apiKey: apiKey.trim() || undefined,
        headers: Object.keys(parsed.headers).length ? parsed.headers : undefined
      })
      setName('')
      setBaseUrl('')
      setModelId('')
      setApiKey('')
      setHeadersText('')
      setOpen(false)
      await onRefresh()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : String(submitError))
    }
  }

  return (
    <div className="custom-provider">
      <button className="custom-provider-toggle" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <Plus /> {open ? 'Close custom provider form' : 'Add a custom provider (unlimited)'}
      </button>
      {open && (
        <form
          className="custom-provider-form"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <div className="field-grid">
            <label className="field">
              <span>Display name</span>
              <input ref={nameRef} value={name} onChange={(event) => setName(event.target.value)} placeholder="My relay" />
            </label>
            <div className="field">
              <span>Protocol</span>
              <Dropdown
                ariaLabel="Custom provider protocol"
                className="field-dropdown"
                value={protocol}
                options={[
                  { value: 'openai-compatible', label: 'OpenAI-compatible', description: 'Chat Completions / Responses' },
                  { value: 'anthropic-messages', label: 'Anthropic Messages', description: '/messages with tool use + thinking' },
                  { value: 'google-gemini', label: 'Google Gemini', description: 'generateContent streaming' }
                ]}
                onChange={(next) => setProtocol(next as typeof protocol)}
              />
            </div>
          </div>
          <div className="field-grid">
            <label className="field">
              <span>Base URL</span>
              <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://relay.example.com/v1" />
            </label>
            <label className="field">
              <span>Default model ID</span>
              <input value={modelId} onChange={(event) => setModelId(event.target.value)} placeholder="provider/model-id" />
            </label>
          </div>
          <div className="field-grid">
            <label className="field">
              <span>API key (optional — stored via safeStorage)</span>
              <input type="password" autoComplete="off" value={apiKey} onChange={(event) => setApiKey(event.target.value)} />
            </label>
            <label className="field">
              <span>Extra headers (optional)</span>
              <input value={headersText} onChange={(event) => setHeadersText(event.target.value)} placeholder="X-Api-Version: 1" />
            </label>
          </div>
          {error && <div className="provider-test fail"><X /><span>{error}</span></div>}
          <div className="provider-actions">
            <button type="submit" className="primary-button small" disabled={!name.trim() || !baseUrl.trim()}>
              Add provider
            </button>
            <button type="button" className="secondary-button small" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

function FallbackChainEditor({
  providers,
  fallbacks,
  autoFallback,
  onAutoChange,
  onChange
}: {
  providers: ProviderView[]
  fallbacks: { providerId: string; modelId: string }[]
  autoFallback: boolean
  onAutoChange: (enabled: boolean) => void
  onChange: (fallbacks: { providerId: string; modelId: string }[]) => void
}): React.JSX.Element {
  const options = providers.filter(
    (provider) => !provider.requiresConfiguration && provider.id !== 'puter' && (provider.configured || provider.recommended || provider.category === 'routers')
  )
  const [providerId, setProviderId] = useState(options[0]?.id ?? 'openrouter')
  const [modelId, setModelId] = useState('')
  const chosen = providers.find((provider) => provider.id === providerId)
  const resolvedModel = modelId.trim() || chosen?.config.modelId || chosen?.defaultModel || ''
  // Preview of the automatic candidates that are usable right now (keyless or configured).
  const autoReady = DEFAULT_FREE_FALLBACK_ORDER.filter((entry) => {
    const view = providers.find((provider) => provider.id === entry.providerId)
    return Boolean(view && !view.requiresConfiguration && view.config.enabled !== false && (view.keyless || view.local || view.configured))
  })

  return (
    <div className="fallback-editor">
      <h4>Fallback chain (quota / 429 failover)</h4>
      <div className="provider-toggles">
        <button
          className={`toggle-pill ${autoFallback ? 'on' : ''}`}
          aria-pressed={autoFallback}
          onClick={() => onAutoChange(!autoFallback)}
          title="Automatically fall back to configured/keyless free providers when the active provider is quota-limited or rate-limited"
        >
          {autoFallback ? 'Automatic fallback: On' : 'Automatic fallback: Off'}
        </button>
      </div>
      <p className="provider-doc">
        Opt-in automatic failover. When the active provider answers with a quota / 429 / weekly-cap or
        502–504 / availability error before any assistant text streams, Netty Code tries the next
        candidate once and shows a subtle pill on the turn (e.g. “dl.new paused/limited → fell back to
        Kilo Gateway”) with the real reason kept inspectable. Auth (401/403) errors are always reported,
        never retried silently. Default order after the active provider: Kilo Gateway (keyless ·
        kilo-auto/free), APInex, FreeInference, NVIDIA NIM, OpenRouter :free — only providers that are
        keyless or actually configured with a key are used. Entries below are tried first, in your order.
      </p>
      {autoFallback && (
        <p className="provider-hint">
          Automatic candidates right now:{' '}
          <span className="mono">
            {autoReady.length
              ? autoReady.map((entry) => `${entry.providerId}${entry.modelId ? ` (${entry.modelId})` : ''}`).join(' → ')
              : 'none configured yet'}
          </span>
        </p>
      )}
      {fallbacks.length > 0 && (
        <ol className="fallback-list">
          {fallbacks.map((entry, index) => (
            <li key={`${entry.providerId}:${entry.modelId}:${index}`}>
              <span className="fallback-index">{index + 1}</span>
              <span className="mono">{entry.providerId}</span>
              <span className="fallback-model">{entry.modelId}</span>
              <button aria-label={`Remove fallback ${entry.providerId}`} onClick={() => onChange(fallbacks.filter((_, i) => i !== index))}>
                <X />
              </button>
            </li>
          ))}
        </ol>
      )}
      <div className="fallback-add">
        <Dropdown
          ariaLabel="Fallback provider"
          className="fallback-dropdown"
          searchable
          value={providerId}
          options={options.map((provider) => ({
            value: provider.id,
            label: provider.name,
            description: provider.config.modelId ?? provider.defaultModel ?? provider.id
          }))}
          onChange={(next) => {
            setProviderId(next)
            setModelId('')
          }}
        />
        <input
          value={modelId}
          aria-label="Fallback model id"
          placeholder={chosen?.config.modelId ?? chosen?.defaultModel ?? 'model id'}
          onChange={(event) => setModelId(event.target.value)}
        />
        <button
          className="secondary-button small"
          disabled={fallbacks.length >= 4 || !resolvedModel}
          onClick={() => {
            onChange([...fallbacks, { providerId, modelId: resolvedModel }])
            setModelId('')
          }}
        >
          <Plus /> Add fallback
        </button>
      </div>
    </div>
  )
}