import { Check, ChevronDown, Folder, Ghost } from 'lucide-react'
import { useEffect } from 'react'
import type { ReasoningLevel } from '@shared/types'
import { clampReasoningLevel, defaultReasoningLevel, reasoningLevelsForModel } from '@shared/reasoning/policy'
import { BrandEmblem } from './components/BrandEmblem'
import { ChatThread } from './components/ChatThread'
import { Composer } from './components/Composer'
import { Dropdown } from './components/Dropdown'
import { MigrationPrompt } from './components/MigrationPrompt'
import { OnboardingScreen } from './components/OnboardingScreen'
import { SettingsModal } from './components/SettingsModal'
import { Sidebar } from './components/Sidebar'
import { TitleBar } from './components/TitleBar'
import { ChatAgentToggle } from './features/chat/ChatAgentToggle'
import { CodeWorkspace } from './features/code/CodeWorkspace'
import { ExplorePage } from './features/explore/ExplorePage'
import { LibraryModal } from './features/library/LibraryModal'
import { LibraryPage } from './features/library/LibraryPage'
import { PluginsPage } from './features/plugins/PluginsPage'
import { SearchModal } from './features/search/SearchModal'
import { ExportButtons } from './features/sessions/ExportButtons'
import { BYPASS_CONFIRM, useAppStore } from './stores/appStore'
import { shouldShowOnboarding } from './lib/authGate'
import { useAuthStore } from './stores/authStore'
import { useChatStore } from './stores/chatStore'
import { useSessionStore } from './stores/sessionStore'
import { useTerminalStore } from './stores/terminalStore'
import { useWorkspaceStore } from './stores/workspaceStore'

const MODE_LABELS: Record<string, string> = { ask: 'Ask', 'auto-edit': 'Auto-Edit', plan: 'Plan' }
const MODE_DESCRIPTIONS: Record<string, string> = {
  ask: 'Every file edit and shell command waits for approval',
  'auto-edit': 'File edits apply automatically; shell commands still ask',
  plan: 'Read-only analysis — edits and shell commands are blocked'
}
const EFFORT_DESCRIPTIONS: Record<string, string> = {
  minimal: 'Fastest replies with almost no internal reasoning',
  low: 'Light reasoning for quick questions and small edits',
  medium: 'Balanced default effort for everyday work',
  high: 'Deeper reasoning for multi-step changes and tricky bugs',
  xhigh: 'Extra-deep reasoning for hard architecture and debugging work',
  max: 'Maximum reasoning effort the model supports'
}

function levelLabel(level: string): string {
  return level === 'xhigh' ? 'XHigh' : level.charAt(0).toUpperCase() + level.slice(1)
}

/** Control row below the Home prompt box: Chat | Agent and Project ▾ on the left; model, effort and (Agent only) permission mode on the right. */
function HomeControls(): React.JSX.Element | null {
  const { settings, providers, models, puter, updateSettings, restricted, showToast } = useAppStore()
  const chatMode = useChatStore((state) => state.mode)
  const workspace = useWorkspaceStore((state) => state.info)
  if (!settings) return null
  const projects = settings.projects ?? []
  const activeProject = projects.find((project) => project.id === settings.activeProjectId)
  const projectOptions = [
    {
      value: '',
      label: workspace?.name ?? 'Project',
      description: activeProject
        ? `No project — switching here clears “${activeProject.name}” instructions`
        : 'Only the working folder is active'
    },
    ...projects.map((project) => ({
      value: project.id,
      label: project.name,
      description: project.folder ? `Project · ${project.folder}` : 'Project with custom instructions'
    }))
  ]

  const unlockedPrivate = Boolean(puter?.privateBuild && puter.signedIn && puter.allowed)
  const modelRows: { value: string; label: string; description: string; providerId: string; modelId: string }[] = []
  if (unlockedPrivate) {
    for (const model of models.filter((item) => item.visibility === 'private')) {
      modelRows.push({
        value: `puter::${model.id}`,
        label: model.displayName,
        description: `Puter Private Workspace · ${model.id}`,
        providerId: 'puter',
        modelId: model.id
      })
    }
  }
  for (const provider of providers) {
    if (provider.config.enabled === false) continue
    const model = (provider.config.modelId ?? provider.defaultModel ?? '').trim()
    if (!model) continue
    if (!provider.id.startsWith('custom-') && provider.id !== 'tokenrouter' && !provider.configured && !provider.recommended) continue
    modelRows.push({
      value: `${provider.id}::${model}`,
      label: provider.id === 'tokenrouter' ? 'DeepSeek V4.1 Flash' : provider.name,
      description: `${provider.name} · ${model}`,
      providerId: provider.id,
      modelId: model
    })
  }
  const activeKey = `${settings.providerId}::${settings.modelId}`
  const modelLabel =
    settings.providerId === 'puter'
      ? (models.find((item) => item.id === settings.modelId)?.displayName ?? settings.modelId.split('/').pop() ?? 'Puter')
      : settings.providerId === 'tokenrouter'
        ? 'DeepSeek V4.1 Flash'
        : (providers.find((item) => item.id === settings.providerId)?.name ?? settings.providerId)
  const levels = reasoningLevelsForModel(settings.modelId)
  const levelValue = clampReasoningLevel(settings.modelId, settings.reasoningLevel)

  return (
    <div className="home-controls">
      <div className="home-controls-left">
        <ChatAgentToggle />
        <Dropdown
          ariaLabel="Project selector"
          className="project-dropdown"
          align="left"
          value={projects.some((project) => project.id === settings.activeProjectId) ? settings.activeProjectId : ''}
          options={projectOptions}
          onChange={(next) => void updateSettings({ activeProjectId: next })}
          renderTrigger={(active, open) => (
            <>
              <Folder />
              <span className="project-label">{active?.value ? active.label : 'Project'}</span>
              <ChevronDown className={`dropdown-caret ${open ? 'rotated' : ''}`} />
            </>
          )}
        />
      </div>
      <div className="home-controls-right">
        <Dropdown
          ariaLabel="Model selector"
          className="model-dropdown"
          searchable
          menuWidth={360}
          value={activeKey}
          options={modelRows}
          onChange={(next) => {
            const row = modelRows.find((item) => item.value === next)
            if (!row) return
            void updateSettings({
              providerId: row.providerId,
              modelId: row.modelId,
              reasoningLevel: defaultReasoningLevel(row.modelId)
            })
          }}
          renderTrigger={(_active, open) => (
            <>
              <span className="pill-label">{modelLabel}</span>
              <ChevronDown className={`dropdown-caret ${open ? 'rotated' : ''}`} />
            </>
          )}
        />
        <Dropdown
          ariaLabel="Reasoning effort"
          className="effort-dropdown"
          menuWidth={280}
          value={levelValue}
          options={levels.map((level) => ({
            value: level,
            label: `${levelLabel(level)} effort`,
            description: EFFORT_DESCRIPTIONS[level] ?? `Reasoning effort: ${level}`
          }))}
          onChange={(next) => void updateSettings({ reasoningLevel: next as ReasoningLevel })}
          renderTrigger={(_active, open) => (
            <>
              <span className="pill-label">{levelLabel(levelValue)}</span>
              <ChevronDown className={`dropdown-caret ${open ? 'rotated' : ''}`} />
            </>
          )}
        />
        {chatMode === 'agent' && (
          <Dropdown
            ariaLabel="Permission mode"
            className="perm-dropdown"
            value={settings.permissionMode}
            options={[
              { value: 'ask', label: 'Ask', description: MODE_DESCRIPTIONS.ask },
              { value: 'auto-edit', label: 'Auto-Edit', description: MODE_DESCRIPTIONS['auto-edit'] },
              { value: 'plan', label: 'Plan', description: MODE_DESCRIPTIONS.plan },
              { value: 'auto', label: 'Auto', description: 'Auto-approve safe workspace edits; destructive shell commands still ask' },
              { value: 'bypass', label: 'Bypass', description: restricted ? 'Blocked under --restricted' : 'Skip approvals for this session (confirm once; never saved as default)', disabled: restricted }
            ]}
            onChange={(next) => {
              if (next === 'bypass') {
                if (restricted) {
                  showToast('Bypass is blocked under --restricted.')
                  return
                }
                if (!window.confirm(BYPASS_CONFIRM)) return
              }
              void updateSettings({ permissionMode: next as 'ask' | 'auto-edit' | 'plan' | 'auto' | 'bypass' })
            }}
            renderTrigger={(_active, open) => (
              <>
                <span className="pill-label">{MODE_LABELS[settings.permissionMode] ?? 'Ask'}</span>
                <ChevronDown className={`dropdown-caret ${open ? 'rotated' : ''}`} />
              </>
            )}
          />
        )}
      </div>
    </div>
  )
}

function AppToast(): React.JSX.Element | null {
  const toast = useAppStore((state) => state.toast)
  const settingsOpen = useAppStore((state) => state.settingsOpen)
  const searchOpen = useAppStore((state) => state.searchOpen)
  const libraryOpen = useAppStore((state) => state.libraryOpen)
  // Never float a transient toast (including permission-mode notices) over an open modal.
  if (!toast || settingsOpen || searchOpen || libraryOpen) return null
  return (
    <div className="app-toast" role="status" aria-live="polite">
      {toast}
    </div>
  )
}

function greetingForNow(): string {
  const hour = new Date().getHours()
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

function ChatHome(): React.JSX.Element {
  const { chooseWorkspace, openSettings, settings, models, providers, incognito, toggleIncognito, restricted, canvasPage, setCanvasPage } = useAppStore()
  void restricted
  void setCanvasPage
  const { send, messages, streamingText, streamingReasoning, activeStreamId, starting, error, lastError, clearError } = useChatStore()
  const { tabs, activeTabId, summaries } = useSessionStore()
  const workspace = useWorkspaceStore((state) => state.info)
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null
  const activeModel = models.find((model) => model.id === settings?.modelId)
  const activeProvider = providers.find((provider) => provider.id === settings?.providerId)
  const privateEnv = activeModel?.visibility === 'private' || settings?.providerId === 'puter'
  const statusLabel = `${privateEnv ? 'Private' : 'Local'} · ${privateEnv ? 'Puter' : activeProvider?.name ?? 'TokenRouter'}`
  void chooseWorkspace
  const displayName = settings?.profile?.displayName?.trim() || 'Local Developer'
  const firstName = displayName.split(/\s+/)[0]
  const inSession =
    messages.length > 0 ||
    Boolean(activeStreamId) ||
    starting ||
    Boolean(streamingText) ||
    Boolean(streamingReasoning)
  const canExport = Boolean(activeTab && summaries.some((item) => item.id === activeTab.sessionId))
  return (
    <div className="app-shell">
      <TitleBar />
      <div className="app-body">
        <Sidebar />
        <main className={`canvas ${canvasPage !== 'chat' ? 'canvas-page' : ''}`}>
          {canvasPage === 'chat' && (
            <>
              <button
                className="home-top-pill"
                title="Active workspace · click to open Providers / Private Workspace settings"
                onClick={() => openSettings(true, privateEnv ? 'workspace' : 'providers')}
              >
                <BrandEmblem size={14} />
                {useAppStore.getState().restricted ? 'Restricted · ' : ''}
                {statusLabel}
              </button>
              {!inSession && (
                <button
                  className={`home-ghost-btn ${incognito ? 'active' : ''}`}
                  title={incognito ? 'Incognito mode is on — click to turn off' : 'Incognito mode — ephemeral session, not saved to Recents or memory'}
                  aria-label="Toggle incognito mode"
                  aria-pressed={incognito}
                  onClick={toggleIncognito}
                >
                  <Ghost />
                </button>
              )}
            </>
          )}

          {canvasPage === 'explore' ? (
            <ExplorePage />
          ) : canvasPage === 'plugins' ? (
            <PluginsPage />
          ) : canvasPage === 'library' ? (
            <LibraryPage />
          ) : inSession ? (
            <section className="session-view">
              <header className="session-header">
                <div className="session-heading">
                  <span className="session-heading-title">{activeTab?.title ?? 'New session'}</span>
                </div>
                <div className="session-header-right">
                  {workspace && <span className="session-workspace">{workspace.name}</span>}
                  <div className="session-header-actions" role="group" aria-label="Session tools">
                    <button
                      className={`header-ghost-btn ${incognito ? 'active' : ''}`}
                      title={incognito ? 'Incognito mode is on — click to turn off' : 'Incognito mode — ephemeral session, not saved to Recents or memory'}
                      aria-label="Toggle incognito mode"
                      aria-pressed={incognito}
                      onClick={toggleIncognito}
                    >
                      <Ghost />
                    </button>
                    {activeTab && canExport && <ExportButtons sessionId={activeTab.sessionId} />}
                  </div>
                </div>
              </header>
              <ChatThread />
              <div className="session-composer">
                <Composer compact />
                <p className="session-disclaimer">
                  Netty Code can make mistakes. Review diffs and commands before approving.
                </p>
              </div>
            </section>
          ) : (
            <section className="home-hero">
              <div className="home-greeting">
                <BrandEmblem size={34} />
                <h1>{greetingForNow()}, {firstName}</h1>
              </div>
              <Composer />
              <HomeControls />
            </section>
          )}
          {incognito && canvasPage === 'chat' && (
            <div className="incognito-banner" role="status">
              <Ghost /> Incognito on — this session is not saved to Recents, search or memory.
            </div>
          )}
          {error && (
            <div className="error-toast" role="alert">
              {error}
              <button className="error-toast-close" onClick={() => clearError()}>
                Dismiss
              </button>
            </div>
          )}
        </main>
      </div>
      <SettingsModal />
      <SearchModal />
      <LibraryModal />
      <MigrationPrompt />
      <AppToast />
    </div>
  )
}

export function App(): React.JSX.Element {
  const { ready, initialize, view } = useAppStore()
  const sessionsReady = useSessionStore((state) => state.ready)
  const authInitialized = useAuthStore((state) => state.initialized)
  const auth = useAuthStore((state) => state.auth)
  useEffect(() => {
    void (async () => {
      await useAuthStore.getState().init()
      await initialize()
      await useSessionStore.getState().init()
    })()
  }, [initialize])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const currentAuth = useAuthStore.getState().auth
      if (currentAuth && shouldShowOnboarding(currentAuth)) return
      const app = useAppStore.getState()
      const mod = event.ctrlKey || event.metaKey
      if (mod && !event.altKey && event.key === '`') {
        event.preventDefault()
        app.setView('code')
        useTerminalStore.getState().toggle()
        return
      }
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        app.setSearchOpen(!app.searchOpen)
        return
      }
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'n') {
        event.preventDefault()
        void useSessionStore.getState().newTab()
        return
      }
      if (mod && !event.altKey && event.code === 'Comma') {
        // Ctrl+, and Ctrl+Shift+, both open Settings → Profile.
        event.preventDefault()
        app.openSettings(true, 'profile')
        return
      }
      if (mod && !event.altKey && (event.key === '/' || event.code === 'Slash')) {
        event.preventDefault()
        app.openSettings(true, 'shortcuts')
        return
      }
      if (event.key === 'Tab' && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
        const tag = (event.target as HTMLElement | null)?.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA') return
        event.preventDefault()
        void app.cyclePermissionMode()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
  if (!ready || !sessionsReady || !authInitialized) {
    return (
      <div className="loading">
        <BrandEmblem size={56} />
        <span>Untangling the workspace…</span>
      </div>
    )
  }
  if (auth && shouldShowOnboarding(auth)) {
    return <OnboardingScreen />
  }
  if (view === 'code') {
    return (
      <div className="app-shell">
        <TitleBar />
        <CodeWorkspace />
        <SettingsModal />
        <SearchModal />
        <LibraryModal />
        <MigrationPrompt />
        <AppToast />
      </div>
    )
  }
  return <ChatHome />
}