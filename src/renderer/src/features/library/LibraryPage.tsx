import { Eye, FolderOpen, RefreshCw, Search, Trash2, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { LibraryItem, LibraryReadResult } from '@shared/types'
import { MarkdownContent } from '../../components/MarkdownContent'
import { runSlashCommand } from '../../lib/slashCommands'
import { useAppStore } from '../../stores/appStore'

const KINDS = ['all', 'markdown', 'json', 'html', 'code', 'image', 'other'] as const

/** Your library: full workspace view listing saved exports and generated artifacts from the main-process index. */
export function LibraryPage(): React.JSX.Element {
  const { showToast } = useAppStore()
  const [items, setItems] = useState<LibraryItem[]>([])
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<(typeof KINDS)[number]>('all')
  const [source, setSource] = useState<'all' | 'export' | 'artifact'>('all')
  const [preview, setPreview] = useState<{ item: LibraryItem; data: LibraryReadResult } | null>(null)
  const [loading, setLoading] = useState(false)

  const load = useCallback(async (announce = false): Promise<void> => {
    setLoading(true)
    try {
      const list = await window.netty.library.list()
      setItems(list)
      if (announce) showToast(`Library refreshed — ${list.length} item${list.length === 1 ? '' : 's'}.`)
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    } finally {
      setLoading(false)
    }
  }, [showToast])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (!preview) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setPreview(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [preview])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter((item) => {
      if (kind !== 'all' && item.kind !== kind) return false
      if (source !== 'all' && item.source !== source) return false
      if (!q) return true
      return `${item.title} ${item.path} ${item.kind} ${item.source}`.toLowerCase().includes(q)
    })
  }, [items, query, kind, source])

  const openPreview = async (item: LibraryItem): Promise<void> => {
    const data = await window.netty.library.read(item.id).catch((error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    if (!data.ok) {
      showToast(data.error ?? 'Unable to preview this item.')
      return
    }
    setPreview({ item, data })
  }

  const openInFolder = async (item: LibraryItem): Promise<void> => {
    try {
      await window.netty.library.open(item.id)
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    }
  }

  const remove = async (item: LibraryItem): Promise<void> => {
    try {
      await window.netty.library.delete(item.id)
      if (preview?.item.id === item.id) setPreview(null)
      await load()
      showToast(`Removed “${item.title}” from your library.`)
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    }
  }

  const counts = useMemo(() => ({ exports: items.filter((item) => item.source === 'export').length, artifacts: items.filter((item) => item.source === 'artifact').length }), [items])

  return (
    <section className="library-page" aria-label="Your library">
      <header className="page-head">
        <div>
          <h1 className="page-title">Your library</h1>
          <p className="page-subtitle">
            {items.length} item{items.length === 1 ? '' : 's'} · {counts.artifacts} artifact{counts.artifacts === 1 ? '' : 's'} · {counts.exports} session export{counts.exports === 1 ? '' : 's'} — indexed locally under userData.
          </p>
        </div>
        <button className="light-button" onClick={() => void load(true)} title="Reload the library index">
          <RefreshCw /> Refresh
        </button>
      </header>

      <div className="plugins-toolbar library-toolbar-page">
        <div className="plugins-search">
          <Search />
          <input value={query} placeholder="Search exports, artifacts and files…" aria-label="Search library" onChange={(event) => setQuery(event.target.value)} />
        </div>
        <div className="library-kinds" role="tablist" aria-label="Filter by file kind">
          {KINDS.map((option) => (
            <button key={option} role="tab" aria-selected={kind === option} className={kind === option ? 'active' : ''} onClick={() => setKind(option)}>
              {option === 'all' ? 'All kinds' : option[0].toUpperCase() + option.slice(1)}
            </button>
          ))}
        </div>
        <div className="library-kinds" role="tablist" aria-label="Filter by source">
          {(['all', 'export', 'artifact'] as const).map((option) => (
            <button key={option} role="tab" aria-selected={source === option} className={source === option ? 'active' : ''} onClick={() => setSource(option)}>
              {option === 'all' ? 'All sources' : option === 'export' ? 'Exports' : 'Artifacts'}
            </button>
          ))}
        </div>
      </div>

      {loading && <div className="library-empty">Loading library…</div>}
      {!loading && filtered.length === 0 && (
        <div className="library-empty">
          <strong>{items.length === 0 ? 'Your library is empty' : 'No items match this filter'}</strong>
          <p>
            Session exports (Markdown / JSON) and files created by <code>create_artifact</code> or downloads are indexed here automatically.
            Export a session or run <code>/export</code> to create your first item.
          </p>
          <div className="library-empty-actions">
            <button
              className="primary-button small"
              onClick={async () => {
                const result = await runSlashCommand('export', '')
                if (typeof result === 'string') showToast(result)
                await load()
              }}
            >
              Export current session (Markdown)
            </button>
            <button className="secondary-button small" onClick={() => void load()}>
              Refresh
            </button>
          </div>
        </div>
      )}
      {!loading && filtered.length > 0 && (
        <div className="library-page-list">
          {filtered.map((item) => (
            <div key={item.id} className="library-row">
              <span className={`library-kind ${item.kind}`}>{item.kind}</span>
              <div className="library-row-text">
                <strong>{item.title}</strong>
                <small>
                  {item.source === 'export' ? 'Session export' : 'Artifact'} · {(item.bytes / 1024).toFixed(1)} KB · {new Date(item.createdAt).toLocaleString()}
                </small>
                <code>{item.path}</code>
              </div>
              <div className="library-row-actions">
                <button title="Preview" aria-label={`Preview ${item.title}`} onClick={() => void openPreview(item)}>
                  <Eye />
                </button>
                <button title="Show in folder" aria-label={`Show ${item.title} in folder`} onClick={() => void openInFolder(item)}>
                  <FolderOpen />
                </button>
                <button className="danger" title="Delete" aria-label={`Delete ${item.title}`} onClick={() => void remove(item)}>
                  <Trash2 />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {preview && (
        <div className="library-preview-layer" onMouseDown={() => setPreview(null)}>
          <div className="library-preview" onMouseDown={(event) => event.stopPropagation()} role="dialog" aria-modal="true" aria-label={`Preview ${preview.item.title}`}>
            <header>
              <div>
                <strong>{preview.item.title}</strong>
                <code className="library-preview-path">{preview.item.path}</code>
              </div>
              <div className="library-row-actions">
                <button title="Show in folder" aria-label="Show in folder" onClick={() => void openInFolder(preview.item)}>
                  <FolderOpen />
                </button>
                <button title="Close preview" aria-label="Close preview" onClick={() => setPreview(null)}>
                  <X />
                </button>
              </div>
            </header>
            <div className="library-preview-body">
              {preview.item.kind === 'html' ? (
                <iframe title="Library preview" sandbox="" srcDoc={preview.data.text ?? ''} />
              ) : preview.item.kind === 'image' && preview.data.dataUrl ? (
                <img src={preview.data.dataUrl} alt={preview.item.title} />
              ) : preview.item.kind === 'markdown' ? (
                <div className="library-markdown">
                  <MarkdownContent text={preview.data.text ?? ''} />
                </div>
              ) : (
                <pre className="library-pre">
                  {preview.data.text ?? '(empty)'}
                  {preview.data.truncated ? '\n…[truncated preview at 200 KB]' : ''}
                </pre>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
