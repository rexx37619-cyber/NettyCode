import { FileJson, FileText } from 'lucide-react'
import { useRef, useState } from 'react'
import { useSessionStore } from '../../stores/sessionStore'

export function ExportButtons({ sessionId }: { sessionId: string }): React.JSX.Element {
  const exportSession = useSessionStore((state) => state.exportSession)
  const [note, setNote] = useState<string | null>(null)
  const timer = useRef<number | null>(null)

  const run = async (format: 'md' | 'json'): Promise<void> => {
    setNote('Exporting…')
    const path = await exportSession(sessionId, format)
    const filename = path ? path.split(/[\\/]/).pop() : ''
    setNote(filename ? `Saved ${filename}` : 'Export cancelled')
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setNote(null), 4500)
  }

  return (
    <div className="export-buttons">
      <button
        title="Export this session as Markdown (.md)"
        aria-label="Export session as Markdown"
        onClick={() => void run('md')}
      >
        <FileText /> .md
      </button>
      <button
        title="Export this session as JSON (.json)"
        aria-label="Export session as JSON"
        onClick={() => void run('json')}
      >
        <FileJson /> .json
      </button>
      {note && <span className="export-note">{note}</span>}
    </div>
  )
}