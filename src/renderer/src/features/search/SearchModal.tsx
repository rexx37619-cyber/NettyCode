import { CornerDownLeft, Search, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { filterSlashCommands, runSlashCommand } from '../../lib/slashCommands'
import { useAppStore } from '../../stores/appStore'
import { useSessionStore } from '../../stores/sessionStore'

type Filter = 'all' | 'sessions' | 'providers' | 'commands'

interface Row {
  id: string
  kind: 'session' | 'provider' | 'command'
  title: string
  subtitle: string
  run(): void | Promise<void>
}

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'sessions', label: 'Sessions' },
  { id: 'providers', label: 'Providers' },
  { id: 'commands', label: 'Commands' }
]

/** Global search dialog (Ctrl+K): sessions, providers (341 catalog) and slash commands. */
export function SearchModal(): React.JSX.Element | null {
  const { searchOpen, setSearchOpen, providers, updateSettings, openProviders, showToast } = useAppStore()
  const { summaries, openSession } = useSessionStore()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!searchOpen) return
    setQuery('')
    setFilter('all')
    setActive(0)
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [searchOpen])

  const rows = useMemo<Row[]>(() => {
    const q = query.trim().toLowerCase()
    const terms = q.split(/\s+/).filter(Boolean)
    const matches = (text: string): boolean => terms.every((term) => text.toLowerCase().includes(term))
    const result: Row[] = []
    if (filter === 'all' || filter === 'sessions') {
      for (const session of summaries.filter((item) => matches(`${item.title} ${item.preview}`)).slice(0, 8)) {
        result.push({
          id: `session:${session.id}`,
          kind: 'session',
          title: session.title,
          subtitle: `Session · ${session.messageCount} messages`,
          run: () => {
            setSearchOpen(false)
            void openSession(session.id)
          }
        })
      }
    }
    if (filter === 'all' || filter === 'providers') {
      const pool = providers.filter((provider) => {
        const model = provider.config.modelId ?? provider.defaultModel ?? ''
        return matches(`${provider.name} ${provider.id} ${provider.category} ${model}`)
      })
      const ranked = [...pool].sort((a, b) => {
        const score = (provider: typeof a): number => (provider.id === 'tokenrouter' ? 4 : provider.configured ? 3 : provider.recommended ? 2 : 1)
        return score(b) - score(a)
      })
      for (const provider of ranked.slice(0, q ? 10 : 5)) {
        const model = provider.config.modelId ?? provider.defaultModel ?? ''
        result.push({
          id: `provider:${provider.id}`,
          kind: 'provider',
          title: provider.name,
          subtitle: provider.requiresConfiguration ? 'Requires configuration' : `Provider · ${model || 'no default model'}`,
          run: () => {
            setSearchOpen(false)
            if (provider.requiresConfiguration || !model) openProviders(provider.id)
            else {
              void updateSettings({ providerId: provider.id, modelId: model }).then(() =>
                showToast(`Active provider: ${provider.name} · ${model}`)
              )
            }
          }
        })
      }
    }
    if (filter === 'all' || filter === 'commands') {
      for (const command of filterSlashCommands(q).slice(0, 8)) {
        result.push({
          id: `command:${command.name}`,
          kind: 'command',
          title: `/${command.name}`,
          subtitle: command.description,
          run: async () => {
            setSearchOpen(false)
            const outcome = await runSlashCommand(command.name, '')
            if (typeof outcome === 'string') showToast(outcome)
          }
        })
      }
    }
    return result
  }, [query, filter, summaries, providers, openSession, updateSettings, openProviders, showToast, setSearchOpen])

  useEffect(() => {
    setActive(0)
  }, [query, filter])
  if (!searchOpen) return null

  const execute = (row: Row | undefined): void => {
    if (row) void row.run()
  }

  const selected = Math.min(active, Math.max(0, rows.length - 1))

  return (
    <div className="modal-backdrop search-backdrop" onMouseDown={() => setSearchOpen(false)}>
      <section
        className="search-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Search Netty Code"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            setSearchOpen(false)
          } else if (event.key === 'ArrowDown') {
            event.preventDefault()
            setActive((index) => (rows.length ? (index + 1) % rows.length : 0))
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            setActive((index) => (rows.length ? (index - 1 + rows.length) % rows.length : 0))
          } else if (event.key === 'Enter') {
            event.preventDefault()
            execute(rows[selected])
          }
        }}
      >
        <div className="search-input-row">
          <Search />
          <input
            ref={inputRef}
            value={query}
            placeholder="Search sessions, providers (341), and commands…"
            aria-label="Search"
            onChange={(event) => setQuery(event.target.value)}
          />
          <button aria-label="Close search" onClick={() => setSearchOpen(false)}>
            <X />
          </button>
        </div>
        <div className="search-filters" role="tablist">
          {FILTERS.map((item) => (
            <button key={item.id} role="tab" aria-selected={filter === item.id} className={filter === item.id ? 'active' : ''} onClick={() => setFilter(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
        <div className="search-results" role="listbox">
          {rows.map((row, index) => (
            <button
              key={row.id}
              role="option"
              aria-selected={index === selected}
              className={`search-row ${index === selected ? 'active' : ''}`}
              onMouseEnter={() => setActive(index)}
              onClick={() => execute(row)}
            >
              <span className={`search-kind ${row.kind}`}>{row.kind}</span>
              <span className="search-row-text">
                <strong>{row.title}</strong>
                <small>{row.subtitle}</small>
              </span>
              <CornerDownLeft className="search-enter" />
            </button>
          ))}
          {rows.length === 0 && <div className="search-empty">No matches for “{query}”.</div>}
        </div>
        <div className="search-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> navigate · <kbd>Enter</kbd> open · <kbd>Esc</kbd> close</span>
          <span>Projects, Artifacts, Scheduled and Agent View are not in this build (see parity matrix).</span>
        </div>
      </section>
    </div>
  )
}