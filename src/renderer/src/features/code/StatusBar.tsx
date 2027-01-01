import { FolderClosed, GitBranch, Settings, TerminalSquare, Zap } from 'lucide-react'
import { NettyFishLoader } from '../../components/NettyFishLoader'
import { formatElapsed } from '@shared/elapsed'
import { describeCacheHit, formatCacheHit } from '@shared/usage'
import { useElapsed } from '../../lib/useElapsed'
import { useAppStore } from '../../stores/appStore'
import { useChatStore } from '../../stores/chatStore'
import { useTerminalStore } from '../../stores/terminalStore'
import { flattenFiles, useWorkspaceStore } from '../../stores/workspaceStore'

export function StatusBar(): React.JSX.Element {
  const { info, tree } = useWorkspaceStore()
  const { settings, models, providers, openSettings } = useAppStore()
  const usage = useChatStore((state) => state.usage)
  const working = useChatStore((state) => Boolean(state.activeStreamId) || state.starting)
  const turnStartedAt = useChatStore((state) => state.turnStartedAt)
  const elapsed = useElapsed(turnStartedAt, working)
  const terminalOpen = useTerminalStore((state) => state.open)
  const toggleTerminal = useTerminalStore((state) => state.toggle)
  const files = flattenFiles(tree).length
  const activeModel = models.find((model) => model.providerId === settings?.providerId && model.id === settings?.modelId) ??
    models.find((model) => model.id === settings?.modelId)
  const activeProvider = providers.find((provider) => provider.id === settings?.providerId)
  const provider =
    activeProvider?.name ??
    (activeModel?.providerId === 'puter'
      ? 'Puter'
      : activeModel?.providerId === 'custom'
        ? 'OpenAI-compatible'
        : activeModel?.providerId === 'tokenrouter'
          ? 'TokenRouter'
          : activeModel?.providerId ?? 'Custom')
  const tier = activeModel?.visibility === 'private' ? 'Private Dev' : 'Local'
  const cacheHit = formatCacheHit(usage)

  return (
    <footer className="status-bar">
      <div className="status-left">
        <span className="status-item" title={info ? info.root : 'No folder open'}>
          <FolderClosed />
          <span>{info ? info.name : 'No folder open'}</span>
        </span>
        {info?.branch && (
          <span className="status-item status-muted" title="Git branch">
            <GitBranch />
            <span>{info.branch}</span>
          </span>
        )}
        {info && (
          <span className="status-muted">
            {files} file{files === 1 ? '' : 's'}
          </span>
        )}
        {working && (
          <span className="status-working" title="Netty is working on this session">
            <NettyFishLoader status="working" size="xs" caption={false} startedAt={turnStartedAt} active showTimer={false} /> Working…
            <span className="status-elapsed">{formatElapsed(elapsed)}</span>
          </span>
        )}
        <button
          className={`status-terminal ${terminalOpen ? 'active' : ''}`}
          title="Toggle terminal (Ctrl+`)"
          aria-label="Toggle terminal"
          aria-pressed={terminalOpen}
          onClick={toggleTerminal}
        >
          <TerminalSquare />
          <span>Terminal</span>
        </button>
      </div>
      <div className="status-right">
        <span className="status-item status-muted" title={`${provider} · ${settings?.modelId ?? ''}`}>
          <span>{tier}</span>
          <span className="status-sep">·</span>
          <span>{provider}</span>
          <span className="status-sep">·</span>
          <span>{settings?.modelId.split('/').pop() ?? 'No model'}</span>
        </span>
        {settings?.reasoningLevel && (
          <span className="status-chip" title="Reasoning effort for the active model">
            {settings.reasoningLevel === 'xhigh'
              ? 'XHigh'
              : settings.reasoningLevel[0].toUpperCase() + settings.reasoningLevel.slice(1)}
          </span>
        )}
        {usage && (
          <span
            className="status-tokens"
            title={`Tokens used in this session${describeCacheHit(usage) ? ` · prompt cache: ${describeCacheHit(usage)}` : ''}`}
          >
            <Zap /> {usage.totalTokens.toLocaleString()}
            {cacheHit && <span className="status-cache">· {cacheHit}</span>}
          </span>
        )}
        <button title="Settings" aria-label="Open settings" onClick={() => openSettings(true)}>
          <Settings />
        </button>
      </div>
    </footer>
  )
}