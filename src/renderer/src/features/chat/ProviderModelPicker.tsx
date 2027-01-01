import { Check, ChevronDown, Lock, Pin, Search, Settings2, Sparkles } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { defaultReasoningLevel } from '@shared/reasoning/policy'
import { useAppStore } from '../../stores/appStore'

interface PickerRow {
  key: string
  providerId: string
  providerName: string
  modelId: string
  label: string
  sub: string
  search: string
  configured: boolean
  pinned: boolean
  recommended: boolean
  requiresConfiguration: boolean
  isPrivate: boolean
  maker?: string
  releaseDate?: string
  score?: string
  verified?: boolean
  idOverride?: boolean
  puterModelId?: string
}

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'configured', label: 'Configured' },
  { id: 'pinned', label: 'Pinned' },
  { id: 'recommended', label: 'Recommended' }
] as const

type FilterId = (typeof FILTERS)[number]['id']

function shortModel(modelId: string): string {
  const parts = modelId.split('/')
  const last = parts[parts.length - 1] || modelId
  return last.replace(/:free$/, ' · free')
}

export function ProviderModelPicker(): React.JSX.Element {
  const {
    settings,
    providers,
    models,
    puter,
    updateSettings,
    openProviders
  } = useAppStore()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<FilterId>('all')
  const [limit, setLimit] = useState(80)
  const [placement, setPlacement] = useState<'up' | 'down'>('up')
  const [popMax, setPopMax] = useState(420)
  const wrapRef = useRef<HTMLDivElement>(null)

  const openPopover = (): void => {
    const rect = wrapRef.current?.getBoundingClientRect()
    if (rect) {
      const above = rect.top
      const below = window.innerHeight - rect.bottom
      if (above >= 360 || above >= below) {
        setPlacement('up')
        setPopMax(Math.max(220, Math.min(460, Math.floor(above - 16))))
      } else {
        setPlacement('down')
        setPopMax(Math.max(220, Math.min(460, Math.floor(below - 16))))
      }
    }
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    const onMouseDown = (event: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  useEffect(() => {
    const openFromEvent = (): void => openPopover()
    window.addEventListener('netty:open-model-picker', openFromEvent)
    return () => window.removeEventListener('netty:open-model-picker', openFromEvent)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    setLimit(80)
  }, [query, filter, open])

  const unlockedPrivate = Boolean(puter?.privateBuild && puter.signedIn && puter.allowed)
  const privateModels = models.filter((model) => model.visibility === 'private' && unlockedPrivate)
  const publicModels = models.filter((model) => model.visibility === 'public')

  const rows = useMemo<PickerRow[]>(() => {
    const list: PickerRow[] = []
    if (unlockedPrivate) {
      for (const model of privateModels) {
        const slugLabel = model.puterModelId ?? 'ID unverified'
        list.push({
          key: `puter:${model.id}`,
          providerId: 'puter',
          providerName: 'Puter Private Workspace',
          modelId: model.id,
          label: model.displayName,
          sub: `Puter · ${slugLabel}`,
          search: [
            'puter private workspace',
            model.displayName,
            model.id,
            model.maker ?? '',
            model.releaseDate ?? '',
            model.score ?? '',
            model.puterModelId ?? '',
            model.verified ? 'verified id' : 'id unverified'
          ]
            .join(' ')
            .toLowerCase(),
          configured: true,
          pinned: true,
          recommended: true,
          requiresConfiguration: false,
          isPrivate: true,
          ...(model.maker ? { maker: model.maker } : {}),
          ...(model.releaseDate ? { releaseDate: model.releaseDate } : {}),
          ...(model.score ? { score: model.score } : {}),
          ...(model.verified !== undefined ? { verified: model.verified } : {}),
          ...(model.idOverride ? { idOverride: true } : {}),
          ...(model.puterModelId ? { puterModelId: model.puterModelId } : {})
        })
      }
    }
    for (const provider of providers) {
      if (provider.config.enabled === false) continue
      const primaryModel =
        (provider.config.modelId ?? provider.defaultModel ?? '').trim() ||
        (provider.config.modelsCache?.[0] ?? '')
      const primaryLabel =
        publicModels.find((model) => model.id === primaryModel)?.displayName ??
        (provider.source === 'curated' ? provider.name : shortModel(primaryModel || provider.name))
      const base = {
        providerId: provider.id,
        providerName: provider.name,
        configured: provider.configured,
        pinned: Boolean(provider.config.pinned),
        recommended: provider.recommended,
        requiresConfiguration: provider.requiresConfiguration,
        isPrivate: false
      }
      if (primaryModel) {
        list.push({
          ...base,
          key: `${provider.id}:${primaryModel}`,
          modelId: primaryModel,
          label: provider.id === 'tokenrouter' || provider.id === 'dlnew' ? primaryLabel : provider.name,
          sub:
            provider.id === 'tokenrouter'
              ? `TokenRouter · ${shortModel(primaryModel)}`
              : `${provider.protocol === 'openai-compatible' ? 'OpenAI-compatible' : provider.protocol} · ${primaryModel}`,
          search: `${provider.name} ${provider.id} ${primaryModel} ${primaryLabel} ${provider.category}`.toLowerCase()
        })
        if (provider.defaultModel && provider.defaultModel !== primaryModel) {
          list.push({
            ...base,
            key: `${provider.id}:${provider.defaultModel}`,
            modelId: provider.defaultModel,
            label: provider.name,
            sub: `${provider.id} · ${provider.defaultModel} (default)`,
            search: `${provider.name} ${provider.id} ${provider.defaultModel}`.toLowerCase()
          })
        }
      } else {
        list.push({
          ...base,
          key: `${provider.id}:`,
          modelId: '',
          label: provider.name,
          sub: provider.requiresConfiguration
            ? (provider.note ?? 'Requires configuration — set Base URL / model in Settings → Providers')
            : 'Set a model id in Settings → Providers',
          search: `${provider.name} ${provider.id} ${provider.category}`.toLowerCase()
        })
      }
    }
    return list
  }, [providers, publicModels, privateModels, unlockedPrivate])

  const activeKey =
    settings?.providerId === 'puter'
      ? `puter:${settings.modelId}`
      : `${settings?.providerId ?? 'tokenrouter'}:${settings?.modelId ?? ''}`

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const terms = q.split(/\s+/).filter(Boolean)
    const matchQuery = (row: PickerRow): boolean => terms.every((term) => row.search.includes(term))
    const pool = rows.filter((row) => {
      if (!matchQuery(row)) return false
      if (filter === 'configured') return row.configured
      if (filter === 'pinned') return row.pinned
      if (filter === 'recommended') return row.recommended
      return true
    })
    if (q) {
      // When searching, rank exact name hits and configured providers first.
      const scored = pool.map((row) => {
        let score = 0
        if (row.label.toLowerCase().startsWith(q)) score += 4
        if (row.providerName.toLowerCase().startsWith(q)) score += 3
        if (row.configured) score += 1
        if (row.pinned) score += 1
        if (row.recommended) score += 1
        if (row.key === activeKey) score += 5
        return { row, score }
      })
      scored.sort((a, b) => b.score - a.score)
      return scored.map((item) => item.row)
    }
    const score = (row: PickerRow): number => {
      let value = 0
      if (row.key === activeKey) value += 100
      if (row.isPrivate) value += 60
      if (row.pinned) value += 40
      if (row.configured) value += 20
      if (row.recommended) value += 10
      if (row.requiresConfiguration) value -= 5
      return value
    }
    return [...pool].sort((a, b) => {
      const diff = score(b) - score(a)
      if (diff !== 0) return diff
      // Private models keep the curated roster order (release-date descending).
      if (a.isPrivate && b.isPrivate) return 0
      return a.label.localeCompare(b.label)
    })
  }, [rows, query, filter, activeKey])

  if (!settings) return <></>

  const activeProvider = providers.find((provider) => provider.id === settings.providerId)
  const activePrivateModel = privateModels.find((model) => model.id === settings.modelId)
  let buttonLabel: string
  if (settings.providerId === 'puter') {
    buttonLabel = activePrivateModel?.displayName ?? shortModel(settings.modelId)
  } else if (settings.providerId === 'tokenrouter') {
    buttonLabel =
      publicModels.find((model) => model.id === settings.modelId)?.displayName ?? shortModel(settings.modelId)
  } else {
    buttonLabel =
      publicModels.find((model) => model.id === settings.modelId && model.providerId === settings.providerId)?.displayName ??
      activeProvider?.name ??
      settings.providerId
  }
  const isPrivate = settings.providerId === 'puter'

  const selectRow = (row: PickerRow): void => {
    setOpen(false)
    if (row.requiresConfiguration || !row.modelId) {
      openProviders(row.providerId)
      return
    }
    void updateSettings({
      providerId: row.providerId,
      modelId: row.modelId,
      reasoningLevel: defaultReasoningLevel(row.modelId)
    })
  }

  return (
    <div className="model-picker-wrap" ref={wrapRef}>
      <button
        className="composer-pill model-picker-btn"
        title={`Provider: ${activeProvider?.name ?? 'Puter Private Workspace'} · Model: ${settings.modelId}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openPopover())}
      >
        {isPrivate ? <Sparkles className="model-icon private" /> : <Sparkles className="model-icon" />}
        <span className="model-picker-label">{buttonLabel}</span>
        <ChevronDown className={`model-picker-caret ${open ? 'rotated' : ''}`} />
      </button>
      {open && (
        <div
          className={`model-popover ${placement}`}
          style={{ maxHeight: popMax, ...(placement === 'down' ? { top: 'calc(100% + 10px)', bottom: 'auto' } : {}) }}
          role="dialog"
          aria-label="Choose a provider and model"
        >
          <div className="model-search">
            <Search />
            <input
              autoFocus
              value={query}
              placeholder="Search 300+ providers or models…"
              aria-label="Search providers"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && filtered[0]) {
                  event.preventDefault()
                  selectRow(filtered[0])
                }
              }}
            />
          </div>
          <div className="model-filter-tabs" role="tablist">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                role="tab"
                aria-selected={filter === item.id}
                className={filter === item.id ? 'active' : ''}
                onClick={() => setFilter(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div
            className="model-list"
            role="listbox"
            onScroll={(event) => {
              const el = event.currentTarget
              if (el.scrollTop + el.clientHeight > el.scrollHeight - 120 && limit < filtered.length) {
                setLimit((value) => Math.min(filtered.length, value + 80))
              }
            }}
          >
            {filtered.slice(0, limit).map((row, index, arr) => {
              const previous = index > 0 ? arr[index - 1] : null
              const startPrivate = row.isPrivate && !previous?.isPrivate
              const startProviders = !row.isPrivate && (index === 0 || Boolean(previous?.isPrivate))
              return (
                <Fragment key={row.key}>
                  {startPrivate && (
                    <div className="model-group-label private">
                      Private Developer Workspace <span>{arr.filter((item) => item.isPrivate).length}</span>
                    </div>
                  )}
                  {startProviders && <div className="model-group-label">Providers &amp; local models</div>}
                  <button
                    role="option"
                    aria-selected={row.key === activeKey}
                    className={`model-row ${row.key === activeKey ? 'active' : ''}`}
                    onClick={() => selectRow(row)}
                  >
                    <span className="model-row-main">
                      <span className="model-row-name">
                        {row.label}
                        {row.pinned && <Pin className="model-row-pin" />}
                      </span>
                      <span className="model-row-sub">{row.sub}</span>
                      {row.isPrivate && (
                        <span className="model-row-meta">
                          {row.maker && <span className="model-tag maker">{row.maker}</span>}
                          {row.releaseDate && <span className="model-tag date">{row.releaseDate}</span>}
                          {row.score && <span className="model-tag score">Score {row.score}</span>}
                          {row.verified ? (
                            <span className="model-tag ok">Verified ID</span>
                          ) : (
                            <span className="model-tag warn">{row.idOverride ? 'Manual slug' : 'ID unverified'}</span>
                          )}
                        </span>
                      )}
                    </span>
                    {row.requiresConfiguration && row.modelId === '' ? (
                      <span className="model-row-warn">Requires config</span>
                    ) : row.isPrivate && !row.key.startsWith(activeKey) ? (
                      <Lock className="model-row-lock" />
                    ) : row.key === activeKey ? (
                      <Check className="model-row-check" />
                    ) : null}
                  </button>
                </Fragment>
              )
            })}
            {filtered.length === 0 && <div className="model-empty">No providers match “{query}”.</div>}
            {filtered.length > limit && (
              <button className="model-more" onClick={() => setLimit((value) => value + 80)}>
                Show {Math.min(80, filtered.length - limit)} more of {filtered.length}
              </button>
            )}
          </div>
          <div className="model-popover-foot">
            <span>
              {providers.length} provider{providers.length === 1 ? '' : 's'}
              {unlockedPrivate ? ` · ${privateModels.length} private models` : ''}
            </span>
            <button
              onClick={() => {
                setOpen(false)
                openProviders()
              }}
            >
              <Settings2 /> Manage providers
            </button>
          </div>
        </div>
      )}
    </div>
  )
}