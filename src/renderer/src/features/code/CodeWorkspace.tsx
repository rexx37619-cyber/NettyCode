import { PanelLeftClose, Plus, X } from 'lucide-react'
import { useState } from 'react'
import { BrandEmblem } from '../../components/BrandEmblem'
import { ChatThread } from '../../components/ChatThread'
import { Composer } from '../../components/Composer'
import { ExportButtons } from '../sessions/ExportButtons'
import { TerminalDrawer } from '../terminal/TerminalDrawer'
import { useAppStore } from '../../stores/appStore'
import { useChatStore } from '../../stores/chatStore'
import { useSessionStore } from '../../stores/sessionStore'
import { ActivityRail } from './ActivityRail'
import { ExplorerTree } from './ExplorerTree'
import { StatusBar } from './StatusBar'

export function CodeWorkspace(): React.JSX.Element {
  const [explorerOpen, setExplorerOpen] = useState(true)
  const { settings } = useAppStore()
  const { messages, activeStreamId, starting, streamingText, streamingReasoning, streamingTools } =
    useChatStore()
  const { tabs, activeTabId, summaries, newTab, switchTab, closeTab } = useSessionStore()
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null
  const canExport = Boolean(activeTab && summaries.some((item) => item.id === activeTab.sessionId))
  const hasConversation =
    messages.length > 0 ||
    Boolean(activeStreamId) ||
    starting ||
    Boolean(streamingText) ||
    Boolean(streamingReasoning) ||
    streamingTools.length > 0

  return (
    <div className="code-workspace">
      <ActivityRail explorerOpen={explorerOpen} />
      {explorerOpen && <ExplorerTree />}
      <section className="code-main">
        <div className="tab-strip">
          <button
            className="tab-toggle"
            title={explorerOpen ? 'Hide explorer' : 'Show explorer'}
            aria-label={explorerOpen ? 'Hide explorer' : 'Show explorer'}
            onClick={() => setExplorerOpen(!explorerOpen)}
          >
            <PanelLeftClose className={explorerOpen ? '' : 'flipped'} />
          </button>
          <div className="editor-tabs" role="tablist" aria-label="Session tabs">
            {tabs.map((tab) => (
              <div
                key={tab.id}
                role="tab"
                aria-selected={tab.id === activeTabId}
                tabIndex={0}
                className={`editor-tab ${tab.id === activeTabId ? 'active' : ''}`}
                title={`${tab.title} — click to switch, double-click to rename`}
                onClick={() => void switchTab(tab.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    void switchTab(tab.id)
                  }
                }}
              >
                <BrandEmblem size={15} />
                <span className="tab-title">{tab.title}</span>
                <button
                  className="tab-close"
                  aria-label={`Close tab ${tab.title}`}
                  onClick={(event) => {
                    event.stopPropagation()
                    void closeTab(tab.id)
                  }}
                >
                  <X />
                </button>
              </div>
            ))}
          </div>
          <button className="tab-new" title="New session tab" aria-label="New session tab" onClick={() => void newTab()}>
            <Plus />
          </button>
          <span className="tab-strip-spacer" />
          {activeTab && <span className="tab-model">{settings?.modelId.split('/').pop()}</span>}
          {activeTab && canExport && <ExportButtons sessionId={activeTab.sessionId} />}
        </div>
        <div className="code-pane">
          {hasConversation ? (
            <div className="code-session">
              <ChatThread />
              <div className="session-composer">
                <Composer compact />
              </div>
            </div>
          ) : (
            <div className="code-empty">
              <div className="code-empty-brand">
                <BrandEmblem size={58} />
                <strong>Netty Chat</strong>
              </div>
              <p>
                Pin workspace files with <kbd>@</kbd>, then describe what Netty should build, fix, or
                explain. File edits and shell commands always wait for your approval.
              </p>
              <div className="code-empty-composer">
                <Composer compact />
              </div>
            </div>
          )}
        </div>
        <TerminalDrawer />
        <StatusBar />
      </section>
    </div>
  )
}