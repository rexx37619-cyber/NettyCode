import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Cloud,
  Code2,
  Compass,
  FileJson,
  FileText,
  Folder,
  Ghost,
  Info,
  Keyboard,
  Languages,
  Lock,
  LogOut,
  MessageSquare,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Stethoscope,
  Trash2,
  UserRoundPlus,
  Users,
  X
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { AccountProfile, LanguageCode } from '@shared/types'
import { AccountAvatar } from './AccountAvatar'
import { BrandEmblem } from './BrandEmblem'
import { NettyFishLoader } from './NettyFishLoader'
import { SyncPill } from './SyncPill'
import { useAppStore, type SettingsTab } from '../stores/appStore'
import { useAuthStore } from '../stores/authStore'
import { useChatStore } from '../stores/chatStore'
import { useSessionStore } from '../stores/sessionStore'
import { useWorkspaceStore } from '../stores/workspaceStore'

const LANGUAGES: { code: LanguageCode; label: string; native: string }[] = [
  { code: 'en', label: 'English', native: 'English' },
  { code: 'es', label: 'Spanish', native: 'Español' },
  { code: 'fr', label: 'French', native: 'Français' },
  { code: 'de', label: 'German', native: 'Deutsch' },
  { code: 'pt', label: 'Portuguese', native: 'Português' },
  { code: 'ja', label: 'Japanese', native: '日本語' },
  { code: 'zh', label: 'Chinese (Simplified)', native: '简体中文' }
]

type PopoverSubmenu = 'language' | 'help' | 'accounts' | null

function relativeTime(iso: string): string {
  const date = new Date(iso)
  const minutes = Math.round((Date.now() - date.getTime()) / 60_000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d ago`
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

function accountLabelOf(profile: AccountProfile): string {
  if (profile.kind !== 'google') return 'Guest (this device only)'
  return profile.name?.trim() || profile.email?.trim() || 'Google account'
}

function accountSubLabelOf(profile: AccountProfile): string {
  if (profile.kind !== 'google') return 'Local profile · works offline'
  if (profile.name && profile.email) return profile.email
  return 'Signed in with Google'
}

export function Sidebar(): React.JSX.Element {
  const {
    view,
    setView,
    canvasPage,
    setCanvasPage,
    openSettings,
    setSearchOpen,
    setLibraryOpen,
    toggleIncognito,
    incognito,
    sidebarCollapsed,
    toggleSidebar,
    puter,
    models,
    settings,
    updateSettings,
    showToast,
    refreshPuter,
    puterSignOut
  } = useAppStore()
  const running = useChatStore((state) => Boolean(state.activeStreamId) || state.starting)
  const workspace = useWorkspaceStore((state) => state.info)
  const { summaries, tabs, activeTabId, newTab, openSession, deleteSession, renameSession, exportSession } =
    useSessionStore()
  const auth = useAuthStore((state) => state.auth)
  const sync = useAuthStore((state) => state.sync)
  const authBusy = useAuthStore((state) => state.busy)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [accountOpen, setAccountOpen] = useState(false)
  const [submenu, setSubmenu] = useState<PopoverSubmenu>(null)
  const [busy, setBusy] = useState(false)
  const accountRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!accountOpen) return
    const onDown = (event: MouseEvent): void => {
      if (accountRef.current && !accountRef.current.contains(event.target as Node)) {
        setAccountOpen(false)
        setSubmenu(null)
      }
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setAccountOpen(false)
        setSubmenu(null)
      }
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [accountOpen])

  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null
  const activeSessionId = activeTab?.sessionId ?? null
  const activeModel = models.find((model) => model.id === settings?.modelId)
  const activeIsPrivate = activeModel?.visibility === 'private' || settings?.providerId === 'puter'
  const privateBuild = Boolean(puter?.privateBuild)

  const displayName = settings?.profile?.displayName?.trim() || 'Local Developer'
  const avatarColor = settings?.profile?.avatarColor || '#d47454'
  // Dynamic identity line: persisted Account handle first, otherwise the signed-in Puter username.
  const persistedHandle = settings?.profile?.handle?.trim() || ''
  const puterHandle = puter?.signedIn && puter.username ? `@${puter.username}` : ''
  const identityLine = persistedHandle || puterHandle || 'Local profile · not signed in'
  const language = settings?.language ?? 'en'

  const activeAccount = auth?.active ?? null
  const isGoogleAccount = activeAccount?.kind === 'google'
  const accountDisplayName = isGoogleAccount ? accountLabelOf(activeAccount) : displayName
  const accountSubtitle = isGoogleAccount ? accountSubLabelOf(activeAccount) : identityLine
  const googleSigningIn = Boolean(auth?.signingIn)
  const otherAccounts: AccountProfile[] = auth
    ? [...auth.accounts, auth.guest].filter((profile) => profile.id !== auth.activeAccountId)
    : []
  const profileBarSubtitle = isGoogleAccount
    ? sync?.label ?? 'Signed in with Google'
    : puter?.signedIn
      ? `@${puter.username ?? 'puter'} · Puter`
      : activeIsPrivate
        ? 'Private Dev'
        : 'Guest · local only'

  const startRename = (id: string, title: string): void => {
    setEditingId(id)
    setEditingTitle(title)
  }
  const commitRename = (): void => {
    if (!editingId) return
    const next = editingTitle.trim()
    if (next) void renameSession(editingId, next)
    setEditingId(null)
  }

  const closePopover = (): void => {
    setAccountOpen(false)
    setSubmenu(null)
  }

  const openTab = (tab: SettingsTab): void => {
    closePopover()
    openSettings(true, tab)
  }

  const goExplore = (): void => {
    setView('chat')
    setCanvasPage('explore')
  }

  const goPlugins = (): void => {
    setView('chat')
    setCanvasPage('plugins')
    closePopover()
  }

  const goLibrary = (): void => {
    setView('chat')
    setCanvasPage('library')
  }

  const runDoctor = async (): Promise<void> => {
    closePopover()
    try {
      const report = await window.netty.project.doctor()
      showToast(
        [
          `Provider: ${report.providerId} · Model: ${report.modelId}`,
          `Providers loaded: ${report.providerCount} · API keys stored: ${report.storedKeys}`,
          `Workspace: ${report.workspaceRoot || 'none'}`,
          `Terminal (node-pty): ${report.terminalAvailable ? 'available' : 'fallback banner'}`,
          `Private Workspace: ${report.privateBuild ? (report.puterUnlocked ? 'unlocked' : 'locked') : 'public build'}`
        ].join('\n')
      )
    } catch (error) {
      showToast(`Doctor failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const chooseLanguage = async (code: LanguageCode): Promise<void> => {
    await updateSettings({ language: code })
    setSubmenu(null)
    showToast(`Language saved: ${LANGUAGES.find((item) => item.code === code)?.label ?? code}`)
  }

  const handleGoogleSignIn = async (): Promise<void> => {
    const current = useAuthStore.getState().auth
    if (current?.restricted) {
      showToast('Google sign-in is disabled in --restricted mode.')
      return
    }
    if (!current?.google.configured) {
      closePopover()
      openSettings(true, 'account')
      showToast('Add a Google OAuth Client ID in Settings → Account & Sync to enable Google sign-in.')
      return
    }
    closePopover()
    const result = await useAuthStore.getState().signIn()
    if (result.ok) {
      showToast(
        useAuthStore.getState().auth?.pendingMigration
          ? 'Signed in with Google.'
          : 'Signed in with Google — your Google workspace is ready.'
      )
    } else if (result.error && !result.status.signingIn) {
      showToast(`Google sign-in failed: ${result.error}`)
    }
  }

  const handleReconnect = async (): Promise<void> => {
    closePopover()
    const result = await useAuthStore.getState().reconnect()
    if (result.ok) {
      showToast('Google reconnected — sync resumed.')
    } else if (result.error && !result.status.signingIn) {
      showToast(`Reconnect failed: ${result.error}`)
    }
  }

  const handleSyncNow = async (): Promise<void> => {
    closePopover()
    await useAuthStore.getState().syncNow()
    const next = useAuthStore.getState().sync
    if (next) showToast(next.state === 'error' ? `Sync failed: ${next.error ?? next.label}` : next.label)
  }

  const handleSwitchAccount = async (accountId: string): Promise<void> => {
    closePopover()
    await useAuthStore.getState().switchAccount(accountId)
    const state = useAuthStore.getState()
    if (state.auth?.activeAccountId === accountId) {
      showToast(accountId === 'local-default' ? 'Switched to the Guest profile (this device only).' : 'Switched Google account.')
    } else if (state.error) {
      showToast(`Could not switch account: ${state.error}`)
    }
  }

  const handleSignOutGoogle = async (): Promise<void> => {
    closePopover()
    await useAuthStore.getState().signOut({})
    const state = useAuthStore.getState()
    if (state.auth?.activeAccountId === 'local-default') {
      showToast('Signed out of Google — back on the Guest profile. Switch back any time without signing in again.')
    } else if (state.error) {
      showToast(`Sign out failed: ${state.error}`)
    }
  }

  const logOut = async (): Promise<void> => {
    if (busy) return
    if (puter?.signedIn) {
      if (!window.confirm('Log out of your Puter account?\n\nPrivate Workspace models lock again and Netty Code switches back to the default local provider.')) return
      setBusy(true)
      try {
        await puterSignOut()
        await refreshPuter()
        showToast('Signed out of Puter — back on the local default provider.')
      } finally {
        setBusy(false)
        closePopover()
      }
      return
    }
    if (!window.confirm('Log out of this local profile?\n\nNetty Code returns to a fresh session. Saved sessions in Recents stay on this device.')) return
    closePopover()
    await newTab()
    setCanvasPage('chat')
    showToast('Logged out locally — started a fresh session.')
  }

  if (sidebarCollapsed) {
    return (
      <aside className="sidebar collapsed" aria-label="Collapsed sidebar">
        <button className="rail-icon-btn brand" title="Expand sidebar" aria-label="Expand sidebar" onClick={toggleSidebar}>
          <BrandEmblem size={22} />
        </button>
        <button className="rail-icon-btn expand" title="Expand sidebar" aria-label="Expand sidebar" onClick={toggleSidebar}>
          <PanelLeftOpen />
        </button>
        <div className="rail-divider" />
        <button
          className={`rail-icon-btn ${view === 'chat' && canvasPage === 'chat' ? 'active' : ''}`}
          title="Chat"
          aria-label="Chat mode"
          onClick={() => {
            setView('chat')
            setCanvasPage('chat')
          }}
        >
          <MessageSquare />
        </button>
        <button className={`rail-icon-btn ${view === 'code' ? 'active' : ''}`} title="Code workspace" aria-label="Code workspace" onClick={() => setView('code')}>
          <Code2 />
        </button>
        <button className="rail-icon-btn" title="New session (Ctrl+N)" aria-label="New session" onClick={() => void newTab()}>
          <Plus />
        </button>
        <button className="rail-icon-btn" title="Search (Ctrl+K)" aria-label="Search" onClick={() => setSearchOpen(true)}>
          <Search />
        </button>
        <button className={`rail-icon-btn ${view === 'chat' && canvasPage === 'explore' ? 'active' : ''}`} title="Explore" aria-label="Explore" onClick={goExplore}>
          <Compass />
        </button>
        <button className={`rail-icon-btn ${view === 'chat' && canvasPage === 'plugins' ? 'active' : ''}`} title="Plugins &amp; connectors" aria-label="Plugins and connectors" onClick={goPlugins}>
          <Plug />
        </button>
        <button
          className={`rail-icon-btn ${incognito ? 'accent' : ''}`}
          title={incognito ? 'Incognito on' : 'Incognito mode'}
          aria-label="Toggle incognito mode"
          aria-pressed={incognito}
          onClick={toggleIncognito}
        >
          <Ghost />
        </button>
        <div className="rail-spacer" />
        <button
          className="rail-icon-btn rail-account-btn"
          title={`${accountDisplayName}${isGoogleAccount && sync ? ` · ${sync.label}` : ''} — account`}
          aria-label="Expand to open account menu"
          onClick={toggleSidebar}
        >
          <AccountAvatar
            profile={isGoogleAccount ? activeAccount : null}
            name={accountDisplayName}
            color={avatarColor}
            size={26}
          />
          {isGoogleAccount && <span className={`rail-account-dot ${sync?.state ?? 'muted'}`} aria-hidden="true" />}
        </button>
        <button className="rail-icon-btn" title="Settings (Ctrl+Shift+,)" aria-label="Open settings" onClick={() => openSettings(true, 'profile')}>
          <Settings />
        </button>
      </aside>
    )
  }

  return (
    <aside className="sidebar" aria-label="Sidebar">
      <div className="sidebar-head">
        <div className="sidebar-wordmark">
          <BrandEmblem size={24} />
          <strong>Netty Code</strong>
        </div>
        <button className="icon-button subtle" title="Collapse sidebar" aria-label="Collapse sidebar" onClick={toggleSidebar}>
          <PanelLeftClose />
        </button>
      </div>

      <div className="mode-switch" role="tablist" aria-label="Workspace mode">
        <button
          role="tab"
          aria-selected={view === 'chat'}
          className={view === 'chat' ? 'active' : ''}
          onClick={() => {
            setView('chat')
            setCanvasPage('chat')
          }}
        >
          Chat
        </button>
        <button role="tab" aria-selected={view === 'code'} className={view === 'code' ? 'active' : ''} onClick={() => setView('code')}>
          Code
        </button>
      </div>

      <nav className="sidebar-nav" aria-label="Primary">
        <button className="sidebar-action new-session new-pill" onClick={() => void newTab()} title="New session (Ctrl+N)">
          <Plus /> New
        </button>
        <button className="sidebar-action" onClick={() => setSearchOpen(true)} title="Search everything (Ctrl+K)">
          <Search /> Search
        </button>
        <button className="sidebar-action" onClick={() => openSettings(true, 'profile')} title="Projects — custom instructions, folder link and default provider">
          <Folder /> Projects
        </button>
        <button
          className={`sidebar-action ${view === 'chat' && canvasPage === 'library' ? 'active' : ''}`}
          onClick={goLibrary}
          title="Your library — saved exports, generated files and artifacts"
        >
          <BookOpen /> Your library
        </button>
        <button
          className={`sidebar-action explore-row ${view === 'chat' && canvasPage === 'explore' ? 'active' : ''}`}
          onClick={goExplore}
          title="Explore Netty Code templates, workflows and models (Beta)"
        >
          <Compass /> Explore <span className="beta-pill">Beta</span>
        </button>
        <button
          className={`sidebar-action ${view === 'chat' && canvasPage === 'plugins' ? 'active' : ''}`}
          onClick={goPlugins}
          title="Plugins, Skills &amp; MCP Connectors"
        >
          <Plug /> Plugins
        </button>
      </nav>

      <button
        className={`section-heading recents-toggle ${settings?.recentsOpen === false ? 'collapsed' : ''}`}
        aria-expanded={settings?.recentsOpen !== false}
        onClick={() => void updateSettings({ recentsOpen: !(settings?.recentsOpen ?? true) })}
      >
        <span>Recents <ChevronDown className="recents-caret" /></span>
        <span className="section-count">{summaries.length}</span>
      </button>

      <div className={`collapsible recents-collapse ${settings?.recentsOpen === false ? '' : 'open'}`}>
        <div className="collapsible-inner">
          <div className="session-list">
            {summaries.length === 0 ? (
              <span className="empty-label">No sessions found</span>
            ) : (
              summaries.map((session) => (
                <div key={session.id} className={`session-item ${session.id === activeSessionId ? 'active' : ''}`}>
                  {editingId === session.id ? (
                    <form
                      className="session-rename"
                      onSubmit={(event) => {
                        event.preventDefault()
                        commitRename()
                      }}
                    >
                      <input
                        autoFocus
                        value={editingTitle}
                        aria-label="Session title"
                        onChange={(event) => setEditingTitle(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Escape') setEditingId(null)
                        }}
                        onBlur={commitRename}
                      />
                      <button type="submit" aria-label="Save name" title="Save name"><Check /></button>
                      <button type="button" aria-label="Cancel rename" title="Cancel" onMouseDown={(event) => event.preventDefault()} onClick={() => setEditingId(null)}><X /></button>
                    </form>
                  ) : (
                    <>
                      {session.id === activeSessionId && running && (
                        <span className="session-fish" title="Netty is working on this session">
                          <NettyFishLoader size="xs" status="working" caption={false} active showTimer={false} />
                        </span>
                      )}
                      <button className="session-open" title={session.preview || session.title} onClick={() => void openSession(session.id)}>
                        <span className="session-title">{session.title}</span>
                        <span className="session-meta">
                          {relativeTime(session.updatedAt)} · {session.messageCount} message{session.messageCount === 1 ? '' : 's'}
                        </span>
                      </button>
                      <div className="session-actions">
                        <button title="Rename session" aria-label={`Rename session ${session.title}`} onClick={() => startRename(session.id, session.title)}><Pencil /></button>
                        <button title="Export as Markdown" aria-label={`Export ${session.title} as Markdown`} onClick={() => void exportSession(session.id, 'md')}><FileText /></button>
                        <button title="Export as JSON" aria-label={`Export ${session.title} as JSON`} onClick={() => void exportSession(session.id, 'json')}><FileJson /></button>
                        <button className="danger" title="Delete session" aria-label={`Delete session ${session.title}`} onClick={() => void deleteSession(session.id)}><Trash2 /></button>
                      </div>
                    </>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="sidebar-footer account-wrap" ref={accountRef}>
        {accountOpen && (
          <div className="account-popover sleek" role="menu" aria-label="Profile menu">
            <div className="account-popover-head" title={accountSubtitle}>
              <AccountAvatar
                profile={isGoogleAccount ? activeAccount : null}
                name={accountDisplayName}
                color={avatarColor}
                size={34}
              />
              <div className="account-popover-head-text">
                <strong>{accountDisplayName}</strong>
                <small>{isGoogleAccount ? activeAccount?.email || 'Signed in with Google' : accountSubtitle}</small>
                {isGoogleAccount && <SyncPill sync={sync} />}
              </div>
            </div>

            {isGoogleAccount && activeAccount?.needsReconnect && (
              <button
                role="menuitem"
                className="account-row reconnect-row"
                disabled={authBusy}
                onClick={() => void handleReconnect()}
              >
                <AlertTriangle /> <span>{googleSigningIn ? 'Waiting for browser…' : 'Reconnect Google'}</span>
              </button>
            )}
            {isGoogleAccount && (
              <button
                role="menuitem"
                className="account-row"
                disabled={authBusy || sync?.state === 'syncing' || sync?.state === 'disabled'}
                title="Auto-sync is on · pushes ~30s after changes. Sync now is only a manual override."
                onClick={() => void handleSyncNow()}
              >
                <RefreshCw /> <span>Sync now</span>
                {sync?.queued ? <small className="account-row-badge">{sync.queued} queued</small> : null}
              </button>
            )}
            {!isGoogleAccount && !googleSigningIn && (
              <button
                role="menuitem"
                className="account-row signin-row"
                disabled={authBusy || Boolean(auth?.restricted)}
                title={auth?.restricted ? 'Google sign-in is disabled in --restricted mode' : 'Sign in with Google to sync across devices'}
                onClick={() => void handleGoogleSignIn()}
              >
                <UserRoundPlus /> <span>Sign in with Google</span>
              </button>
            )}
            {googleSigningIn && (
              <button
                role="menuitem"
                className="account-row"
                onClick={() => void useAuthStore.getState().cancelSignIn()}
              >
                <X /> <span>Cancel Google sign-in (waiting for browser…)</span>
              </button>
            )}

            <button role="menuitem" className="account-row" onClick={() => openTab('profile')}>
              <Settings /> <span>Settings</span> <kbd>Ctrl+Shift+,</kbd>
            </button>

            {otherAccounts.length > 0 && (
              <>
                <button
                  role="menuitem"
                  className={`account-row ${submenu === 'accounts' ? 'open' : ''}`}
                  aria-haspopup="menu"
                  aria-expanded={submenu === 'accounts'}
                  onClick={() => setSubmenu(submenu === 'accounts' ? null : 'accounts')}
                >
                  <Users /> <span>Switch account</span>
                  <ChevronRight className={`account-chevron ${submenu === 'accounts' ? 'rotated' : ''}`} />
                </button>
                {submenu === 'accounts' && (
                  <div className="account-submenu" role="menu" aria-label="Switch account">
                    {otherAccounts.map((profile) => (
                      <button
                        key={profile.id}
                        role="menuitem"
                        className="account-subrow switch-row"
                        disabled={authBusy}
                        onClick={() => void handleSwitchAccount(profile.id)}
                      >
                        <AccountAvatar profile={profile} size={22} />
                        <span>
                          <strong>{accountLabelOf(profile)}</strong>
                          <small>{accountSubLabelOf(profile)}</small>
                        </span>
                        {profile.needsReconnect && <small className="mini-chip warn">Reconnect</small>}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}

            <button
              role="menuitem"
              className={`account-row ${submenu === 'language' ? 'open' : ''}`}
              aria-haspopup="menu"
              aria-expanded={submenu === 'language'}
              onClick={() => setSubmenu(submenu === 'language' ? null : 'language')}
            >
              <Languages /> <span>Language</span>
              <ChevronRight className={`account-chevron ${submenu === 'language' ? 'rotated' : ''}`} />
            </button>
            {submenu === 'language' && (
              <div className="account-submenu" role="menu" aria-label="Language">
                {LANGUAGES.map((item) => (
                  <button
                    key={item.code}
                    role="menuitemradio"
                    aria-checked={language === item.code}
                    className={`account-subrow ${language === item.code ? 'active' : ''}`}
                    onClick={() => void chooseLanguage(item.code)}
                  >
                    <span>{item.native}</span>
                    <small>{item.label}</small>
                    {language === item.code && <Check />}
                  </button>
                ))}
              </div>
            )}

            <button
              role="menuitem"
              className={`account-row ${submenu === 'help' ? 'open' : ''}`}
              aria-haspopup="menu"
              aria-expanded={submenu === 'help'}
              onClick={() => setSubmenu(submenu === 'help' ? null : 'help')}
            >
              <CircleHelp /> <span>Help</span>
              <ChevronRight className={`account-chevron ${submenu === 'help' ? 'rotated' : ''}`} />
            </button>
            {submenu === 'help' && (
              <div className="account-submenu" role="menu" aria-label="Help">
                <button role="menuitem" className="account-subrow" onClick={() => openTab('shortcuts')}>
                  <span>Keyboard shortcuts</span>
                  <kbd>Ctrl /</kbd>
                </button>
                <button role="menuitem" className="account-subrow" onClick={() => void runDoctor()}>
                  <span>Run /doctor</span>
                  <Stethoscope />
                </button>
                <button role="menuitem" className="account-subrow" onClick={() => openTab('about')}>
                  <span>Release notes / About</span>
                  <Info />
                </button>
              </div>
            )}

            <div className="account-divider" role="separator" />

            <button role="menuitem" className="account-row" onClick={() => openTab('account')}>
              <Cloud /> <span>Settings → Account &amp; Sync</span>
            </button>

            <button role="menuitem" className="account-row" onClick={() => openTab(privateBuild ? 'workspace' : 'providers')}>
              {privateBuild ? <Lock /> : <Sparkles />}
              <span>{privateBuild ? 'Private Workspace' : 'Upgrade / Providers'}</span>
              {privateBuild && <span className={`tier-badge ${activeIsPrivate ? 'private' : ''}`}>{activeIsPrivate ? 'Puter' : 'Local'}</span>}
            </button>
            <button role="menuitem" className="account-row" onClick={goPlugins}>
              <Plug /> <span>Extensions &amp; MCP</span>
            </button>

            <div className="account-divider" role="separator" />

            {isGoogleAccount ? (
              <button
                role="menuitem"
                className="account-row"
                disabled={authBusy}
                onClick={() => void handleSignOutGoogle()}
              >
                <LogOut /> <span>Sign out</span>
              </button>
            ) : (
              <button role="menuitem" className="account-row" disabled={busy} onClick={() => void logOut()}>
                <LogOut /> <span>{puter?.signedIn ? `Log out (@${puter.username ?? 'puter'})` : 'Log out'}</span>
              </button>
            )}
          </div>
        )}
        <button
          className={`profile-bar ${accountOpen ? 'open' : ''}`}
          aria-haspopup="menu"
          aria-expanded={accountOpen}
          title="Profile, account, sync, settings and help"
          onClick={() => {
            setAccountOpen((value) => !value)
            setSubmenu(null)
          }}
        >
          <AccountAvatar
            profile={isGoogleAccount ? activeAccount : null}
            name={accountDisplayName}
            color={avatarColor}
            size={32}
          />
          <span className="profile-bar-text">
            <strong>{accountDisplayName}</strong>
            <small className="profile-bar-sub">
              {isGoogleAccount && sync ? (
                <>
                  <span className={`sync-dot ${sync.state}`} aria-hidden="true" />
                  <span className="profile-bar-sync-label">{profileBarSubtitle}</span>
                </>
              ) : (
                profileBarSubtitle
              )}
            </small>
          </span>
          <ChevronDown className={`profile-bar-caret ${accountOpen ? 'rotated' : ''}`} />
        </button>
        <button
          className="footer-utility"
          title="Open the Code workspace with terminal"
          aria-label="Open Code workspace"
          onClick={() => setView('code')}
        >
          <Monitor />
        </button>
      </div>
    </aside>
  )
}
