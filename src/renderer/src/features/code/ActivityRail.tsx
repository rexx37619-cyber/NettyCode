import { Files, MessageSquare, Settings } from 'lucide-react'
import { BrandEmblem } from '../../components/BrandEmblem'
import { useAppStore } from '../../stores/appStore'

export function ActivityRail({ explorerOpen }: { explorerOpen: boolean }): React.JSX.Element {
  const { setView, openSettings } = useAppStore()
  return (
    <nav className="activity-rail" aria-label="Workspace navigation">
      <div className="rail-brand" title="Netty Code">
        <BrandEmblem size={26} />
      </div>
      <div className="rail-group">
        <button title="Home & Chat" aria-label="Home & Chat" onClick={() => setView('chat')}>
          <MessageSquare />
        </button>
        <button
          className={explorerOpen ? 'active' : ''}
          title="Explorer"
          aria-label="Explorer"
          onClick={() => setView('code')}
        >
          <Files />
        </button>
      </div>
      <div className="rail-spacer" />
      <div className="rail-group">
        <button title="Settings" aria-label="Settings" onClick={() => openSettings(true)}>
          <Settings />
        </button>
      </div>
    </nav>
  )
}