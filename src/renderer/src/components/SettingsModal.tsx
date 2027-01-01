import {
  BrainCircuit,
  Cable,
  Cloud,
  CircleUserRound,
  Gauge,
  Info,
  Keyboard,
  KeyRound,
  ListChecks,
  MemoryStick,
  Palette,
  Plug,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  TerminalSquare,
  Wrench,
  X,
  X as XIcon
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type {
  DoctorReport,
  McpServerConfig,
  McpTestResult,
  PluginInfo,
  ProviderRoute,
  SearchKeyStatus,
  SearchProvider,
  SkillInfo,
  ToolCatalogItem,
  ViewDensity
} from '@shared/types'
import { PrivateWorkspace } from '@private-ui'
import { BrandEmblem } from './BrandEmblem'
import { Dropdown } from './Dropdown'
import { AccountSyncPanel } from '../features/settings/AccountSyncPanel'
import { ProvidersPanel } from '../features/settings/ProvidersPanel'
import { NativeConnectorPanel } from '../features/connectors/NativeConnectorPanel'
import { useAppStore, type SettingsTab } from '../stores/appStore'
import { useSessionStore } from '../stores/sessionStore'
import { useWorkspaceStore } from '../stores/workspaceStore'

interface SectionDef {
  id: SettingsTab
  label: string
  icon: React.JSX.Element
  keywords: string
}

const SECTIONS: SectionDef[] = [
  { id: 'profile', label: 'General & Profile', icon: <CircleUserRound />, keywords: 'name handle avatar instructions profile general' },
  { id: 'account', label: 'Account & Sync', icon: <Cloud />, keywords: 'account sync google sign in sign out switch profile guest drive backup key vault passphrase client id usage tokens puter' },
  { id: 'providers', label: 'Providers', icon: <Server />, keywords: 'providers tokenrouter openrouter catalog models keys api' },
  { id: 'workspace', label: 'Private Workspace', icon: <Sparkles />, keywords: 'private puter workspace developer ide allowlist' },
  { id: 'appearance', label: 'Appearance & Editor', icon: <Palette />, keywords: 'theme dark light system font size width reasoning editor' },
  { id: 'memory', label: 'Memory & Capabilities', icon: <MemoryStick />, keywords: 'memory netty.md rules instructions capabilities' },
  { id: 'permissions', label: 'Permissions & Sandbox', icon: <ShieldCheck />, keywords: 'permission ask auto-edit plan sandbox approval' },
  { id: 'connectors', label: 'Connectors / MCP', icon: <Cable />, keywords: 'mcp connectors servers tools' },
  { id: 'tools', label: 'Tools', icon: <Wrench />, keywords: 'tools explorer registry builtin core on-demand permissions web search key' },
  { id: 'skills', label: 'Skills, Hooks & Plugins', icon: <Sparkles />, keywords: 'skills playbooks hooks plugins customize marketplace skill doctor builtin' },
  { id: 'shortcuts', label: 'Keyboard Shortcuts', icon: <Keyboard />, keywords: 'keyboard shortcuts keys bindings ctrl' },
  { id: 'diagnostics', label: 'Privacy & Diagnostics', icon: <TerminalSquare />, keywords: 'privacy diagnostics doctor history clear logs data export' },
  { id: 'about', label: 'About', icon: <Info />, keywords: 'about version build electron node license security' }
]

const AVATAR_COLORS = ['#d47454', '#c86444', '#d9a441', '#7fbf8e', '#8fa8c8', '#b48ab5', '#76726a']

function Switch({ on, onChange, label }: { on: boolean; onChange: () => void; label: string }): React.JSX.Element {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch ${on ? 'on' : ''}`} onClick={onChange}>
      <span />
    </button>
  )
}

const DENSITY_OPTIONS: { value: ViewDensity; label: string; description: string }[] = [
  { value: 'verbose', label: 'Verbose', description: 'Show tool arguments and results expanded by default' },
  { value: 'normal', label: 'Normal', description: 'Balanced — reasoning drawer and collapsible tool cards' },
  { value: 'summary', label: 'Summary', description: 'Compact — hide reasoning and collapse tool calls into counts' }
]

export function SettingsModal(): React.JSX.Element | null {
  const { settingsOpen, openSettings, settings, puter, updateSettings, settingsTab, setSettingsTab, showToast, providers, restricted, customFont, pickCustomFont, clearCustomFont } =
    useAppStore()
  const summaries = useSessionStore((state) => state.summaries)
  const deleteSession = useSessionStore((state) => state.deleteSession)
  const workspace = useWorkspaceStore((state) => state.info)
  const [navQuery, setNavQuery] = useState('')
  const [version, setVersion] = useState('')
  const [platform, setPlatform] = useState('')
  const [profileName, setProfileName] = useState('')
  const [profileHandle, setProfileHandle] = useState('')
  const [profileColor, setProfileColor] = useState('#d47454')
  const [instructions, setInstructions] = useState('')
  const [profileStatus, setProfileStatus] = useState('')
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const [skillName, setSkillName] = useState('')
  const [skillDescription, setSkillDescription] = useState('')
  const [skillBody, setSkillBody] = useState('')
  const [skillStatus, setSkillStatus] = useState('')
  const [doctor, setDoctor] = useState<DoctorReport | null>(null)
  const [memoryPreview, setMemoryPreview] = useState<string | null>(null)
  const [diagnosticStatus, setDiagnosticStatus] = useState('')
  const [projName, setProjName] = useState('')
  const [projInstructions, setProjInstructions] = useState('')
  const [projKnowledge, setProjKnowledge] = useState('')
  const [projProvider, setProjProvider] = useState('')
  const [projModel, setProjModel] = useState('')
  const [editingProject, setEditingProject] = useState<string | null>(null)
  const [plugins, setPlugins] = useState<PluginInfo[]>([])
  const [mcpName, setMcpName] = useState('')
  const [mcpTransport, setMcpTransport] = useState<'stdio' | 'http'>('stdio')
  const [mcpCommand, setMcpCommand] = useState('')
  const [mcpUrl, setMcpUrl] = useState('')
  const [mcpResults, setMcpResults] = useState<Record<string, McpTestResult>>({})
  const [mcpBusy, setMcpBusy] = useState<string | null>(null)
  const [tools, setTools] = useState<ToolCatalogItem[]>([])
  const [toolQuery, setToolQuery] = useState('')
  const [toolCategory, setToolCategory] = useState('all')
  const [searchStatus, setSearchStatus] = useState<SearchKeyStatus | null>(null)
  const [searchProvider, setSearchProvider] = useState<SearchProvider>('brave')
  const [searchKey, setSearchKey] = useState('')
  const [searchBusy, setSearchBusy] = useState(false)
  const [skillQuery, setSkillQuery] = useState('')
  const [skillCategory, setSkillCategory] = useState('all')

  useEffect(() => {
    if (!settingsOpen || (settingsTab !== 'skills' && settingsTab !== 'connectors')) return
    void window.netty.plugins.list().then(setPlugins).catch(() => setPlugins([]))
  }, [settingsOpen, settingsTab, workspace?.root, settings?.disabledPlugins, settings?.disabledSkills])

  useEffect(() => {
    if (!settingsOpen || settingsTab !== 'tools') return
    let alive = true
    void window.netty.tools.list().then((list) => { if (alive) setTools(list) }).catch(() => { if (alive) setTools([]) })
    void window.netty.search
      .status()
      .then((status) => {
        if (!alive) return
        setSearchStatus(status)
        if (status.provider) setSearchProvider(status.provider)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [settingsOpen, settingsTab])

  useEffect(() => {
    if (!settingsOpen) return
    void window.netty.app.info().then((info) => { setVersion(info.version); setPlatform(info.platform) }).catch(() => undefined)
  }, [settingsOpen])

  useEffect(() => {
    if (!settings) return
    setProfileName(settings.profile?.displayName ?? 'Local Developer')
    setProfileHandle(settings.profile?.handle ?? '')
    setProfileColor(settings.profile?.avatarColor ?? '#d47454')
    setInstructions(settings.profile?.instructions ?? '')
  }, [settings, settingsOpen])

  useEffect(() => {
    if (!settingsOpen || settingsTab !== 'skills') return
    void Promise.all([window.netty.skills.list().then(setSkills).catch(() => setSkills([])), window.netty.plugins.list().then(setPlugins).catch(() => setPlugins([]))])
  }, [settingsOpen, settingsTab, workspace?.root, settings?.disabledSkills, settings?.disabledPlugins])

  const visibleSections = useMemo(() => {
    const q = navQuery.trim().toLowerCase()
    if (!q) return SECTIONS
    return SECTIONS.filter((section) => `${section.label} ${section.keywords}`.toLowerCase().includes(q))
  }, [navQuery])

  if (!settingsOpen || !settings) return null

  const disabledTools = settings.disabledTools ?? []
  const toolCategories = Array.from(new Set(tools.map((tool) => tool.category)))
  const visibleTools = tools.filter((tool) => {
    if (toolCategory !== 'all' && tool.category !== toolCategory) return false
    const q = toolQuery.trim().toLowerCase()
    return !q || `${tool.id} ${tool.description} ${tool.category} ${tool.permission}`.toLowerCase().includes(q)
  })
  const skillCategories = Array.from(new Set(skills.map((skill) => skill.category).filter((value): value is string => Boolean(value))))
  const visibleSkills = skills.filter((skill) => {
    if (skillCategory !== 'all' && skill.category !== skillCategory) return false
    const q = skillQuery.trim().toLowerCase()
    return !q || `${skill.name} ${skill.title ?? ''} ${skill.description} ${skill.category ?? ''}`.toLowerCase().includes(q)
  })
  const toggleTool = async (id: string): Promise<void> => {
    const disabled = settings.disabledTools ?? []
    await updateSettings({ disabledTools: disabled.includes(id) ? disabled.filter((item) => item !== id) : [...disabled, id] })
  }
  const saveSearchKey = async (): Promise<void> => {
    if (searchBusy || searchKey.trim().length < 8) return
    setSearchBusy(true)
    try {
      const status = await window.netty.search.setKey(searchProvider, searchKey.trim())
      setSearchStatus(status)
      setSearchKey('')
      showToast(`Search API key saved for ${status.provider ?? searchProvider} (encrypted with safeStorage).`)
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    } finally {
      setSearchBusy(false)
    }
  }
  const clearSearchKey = async (): Promise<void> => {
    setSearchBusy(true)
    try {
      const status = await window.netty.search.clearKey()
      setSearchStatus(status)
      showToast(status.configured ? `Removed vault key — still configured from ${status.source === 'env' ? 'environment variables' : 'vault'}.` : 'Search API key removed.')
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    } finally {
      setSearchBusy(false)
    }
  }

  const saveProfile = async (): Promise<void> => {
    try {
      await updateSettings({
        profile: {
          displayName: profileName.trim() || 'Local Developer',
          handle: profileHandle.trim(),
          avatarColor: profileColor,
          instructions
        }
      })
      setProfileStatus('Profile saved.')
    } catch (error) {
      setProfileStatus(error instanceof Error ? error.message : String(error))
    }
  }

  const privateBuild = Boolean(puter?.privateBuild)

  return (
    <div className="modal-backdrop" onMouseDown={() => openSettings(false)}>
      <section
        className={`settings-modal ${settingsTab === 'providers' ? 'wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="settings-head">
          <h2>Settings</h2>
          <button className="icon-button" onClick={() => openSettings(false)} aria-label="Close settings">
            <X />
          </button>
        </header>
        <div className="settings-layout">
          <nav className="settings-nav" aria-label="Settings sections">
            <div className="settings-nav-search">
              <Search />
              <input value={navQuery} placeholder="Search settings…" aria-label="Search settings" onChange={(event) => setNavQuery(event.target.value)} />
            </div>
            {visibleSections.map((section) => (
              <button
                key={section.id}
                className={`settings-nav-item ${settingsTab === section.id ? 'active' : ''}`}
                onClick={() => setSettingsTab(section.id)}
              >
                {section.icon}
                <span>{section.label}</span>
                {section.id === 'workspace' && privateBuild && (
                  <span className={`nav-dot ${puter?.signedIn && puter.allowed ? 'on' : ''}`} />
                )}
              </button>
            ))}
            {visibleSections.length === 0 && <div className="settings-nav-empty">No sections match “{navQuery}”.</div>}
          </nav>

          <div className={`settings-panel ${settingsTab === 'providers' ? 'wide' : ''}`}>
            {settingsTab === 'providers' && <ProvidersPanel />}

            {settingsTab === 'profile' && (
              <div className="settings-section">
                <div className="section-title">
                  <h3>General & Profile</h3>
                  <p>How Netty Code identifies you and how it should behave by default. Everything here is stored locally in your user data folder.</p>
                </div>
                <div className="profile-edit">
                  <span className="avatar-badge" style={{ width: 58, height: 58, background: profileColor, fontSize: 22 }}>
                    {(profileName.trim() || 'Local Developer').split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase()).join('') || 'LD'}
                  </span>
                  <div className="avatar-swatches" role="radiogroup" aria-label="Avatar color">
                    {AVATAR_COLORS.map((color) => (
                      <button
                        key={color}
                        role="radio"
                        aria-checked={profileColor === color}
                        aria-label={`Avatar color ${color}`}
                        className={profileColor === color ? 'active' : ''}
                        style={{ background: color }}
                        onClick={() => setProfileColor(color)}
                      />
                    ))}
                  </div>
                </div>
                <div className="field-grid">
                  <label className="field">
                    <span>Display name</span>
                    <input value={profileName} placeholder="Local Developer" onChange={(event) => setProfileName(event.target.value)} />
                  </label>
                  <label className="field">
                    <span>Handle or email</span>
                    <input value={profileHandle} placeholder="you@example.com" onChange={(event) => setProfileHandle(event.target.value)} />
                  </label>
                </div>
                <label className="field">
                  <span>Instructions for Netty <small className="field-default">appended to the system prompt on every turn</small></span>
                  <textarea rows={4} value={instructions} placeholder="e.g. Prefer concise answers, use TypeScript strict mode, run tests after edits." onChange={(event) => setInstructions(event.target.value)} />
                </label>
                <div className="field">
                  <span>View mode <small className="field-default">controls tool / reasoning density in threads</small></span>
                  <Dropdown
                    ariaLabel="View mode"
                    className="field-dropdown"
                    value={settings.viewDensity}
                    options={DENSITY_OPTIONS}
                    onChange={(next) => void updateSettings({ viewDensity: next as ViewDensity })}
                  />
                </div>
                <div className="skill-list">
                  {settings.projects.length === 0 && <p className="provider-doc">No projects yet — create one below to attach custom instructions (injected into every turn) and make it the active Project in the Home dropdown.</p>}
                  {settings.projects.map((project) => (
                    <div key={project.id} className="skill-card">
                      <div className="skill-card-head">
                        <strong>{project.name}</strong>
                        {project.id === settings.activeProjectId && <span className="pbadge ok">Active</span>}
                        <span className="skill-tokens">
                          <button className="link-button" onClick={() => { setEditingProject(project.id); setProjName(project.name); setProjInstructions(project.instructions); setProjKnowledge((project.knowledgeFiles ?? []).join(', ')); setProjProvider(project.providerId ?? ''); setProjModel(project.modelId ?? '') }}>Edit</button>
                          <button className="link-button" onClick={() => void updateSettings({ activeProjectId: project.id === settings.activeProjectId ? '' : project.id })}>{project.id === settings.activeProjectId ? 'Deactivate' : 'Make active'}</button>
                          <button className="danger-link" onClick={() => void updateSettings({ projects: settings.projects.filter((item) => item.id !== project.id), activeProjectId: settings.activeProjectId === project.id ? '' : settings.activeProjectId })}>Delete</button>
                        </span>
                      </div>
                      <p>{project.instructions || 'No project instructions yet.'}</p>
                      <code>{project.folder || 'no folder linked'}{project.knowledgeFiles?.length ? ` · knowledge: ${project.knowledgeFiles.join(', ')}` : ''}{project.providerId ? ` · provider override: ${project.providerId}${project.modelId ? ` / ${project.modelId}` : ''}` : ''}</code>
                    </div>
                  ))}
                </div>
                <form className="skill-form" onSubmit={(event) => { event.preventDefault(); const name = projName.trim(); if (!name) return; const id = editingProject ?? `project-${Date.now().toString(36)}`; const record = { id, name, instructions: projInstructions.trim(), folder: editingProject ? (settings.projects.find((item) => item.id === editingProject)?.folder ?? workspace?.root ?? '') : (workspace?.root ?? ''), knowledgeFiles: projKnowledge.split(',').map((item) => item.trim()).filter(Boolean), ...(projProvider ? { providerId: projProvider, ...(projModel.trim() ? { modelId: projModel.trim() } : {}) } : {}) }; void updateSettings({ projects: editingProject ? settings.projects.map((item) => (item.id === editingProject ? { ...item, ...record } : item)) : [...settings.projects, record], activeProjectId: id }); setEditingProject(null); setProjName(''); setProjInstructions(''); setProjKnowledge(''); setProjProvider(''); setProjModel('') }}>
                  <div className="field-grid">
                    <label className="field"><span>{editingProject ? 'Edit project name' : 'New project name'}</span><input value={projName} placeholder="Website redesign" onChange={(event) => setProjName(event.target.value)} /></label>
                    <label className="field"><span>Project instructions</span><input value={projInstructions} placeholder="Always run tests, prefer small diffs…" onChange={(event) => setProjInstructions(event.target.value)} /></label>
                  </div>
                  <div className="field-grid">
                    <label className="field"><span>Knowledge files <small className="field-default">workspace-relative paths, comma separated</small></span><input value={projKnowledge} placeholder="docs/spec.md, README.md" onChange={(event) => setProjKnowledge(event.target.value)} /></label>
                    <label className="field"><span>Default model id override <small className="field-default">optional</small></span><input value={projModel} placeholder="deepseek/deepseek-v4.1-flash-1214-free" onChange={(event) => setProjModel(event.target.value)} /></label>
                  </div>
                  <div className="field">
                    <span>Default provider override <small className="field-default">falls back to global settings when empty</small></span>
                    <Dropdown ariaLabel="Project default provider" className="field-dropdown" value={projProvider} options={[{ value: '', label: 'Use global provider', description: 'Follow Settings → Providers' }, ...providers.filter((provider) => provider.id !== 'puter' && !provider.requiresConfiguration && (provider.configured || provider.recommended || provider.id === 'tokenrouter')).slice(0, 40).map((provider) => ({ value: provider.id, label: provider.name, description: provider.config.modelId ?? provider.defaultModel ?? provider.id }))]} onChange={(next) => setProjProvider(next)} />
                  </div>
                  <div className="settings-actions">
                    <button type="submit" className="primary-button small" disabled={!projName.trim()}>{editingProject ? 'Save project' : 'Add project'}</button>
                    {editingProject && <button type="button" className="secondary-button small" onClick={() => { setEditingProject(null); setProjName(''); setProjInstructions(''); setProjKnowledge(''); setProjProvider(''); setProjModel('') }}>Cancel edit</button>}
                  </div>
                </form>
                <div className="settings-actions">
                  <span className="settings-status">{profileStatus}</span>
                  <button className="primary-button" onClick={() => void saveProfile()}>Save profile</button>
                </div>
              </div>
            )}

            {settingsTab === 'account' && <AccountSyncPanel />}

            {settingsTab === 'workspace' && (
              <div className="settings-section">
                <div className="section-title">
                  <h3>Private Developer Workspace</h3>
                  <p>A separate workspace tier for Puter&apos;s User-Pays AI models. It is stripped from public builds and, in private builds, stays locked until a Puter account on the runtime allowlist signs in. Puter bills that account directly — it is separate from the Local provider API keys.</p>
                </div>
                <div className="settings-info-card">
                  <Sparkles />
                  <div>
                    <strong>
                      {privateBuild ? (puter?.signedIn && puter.allowed ? 'Private build · unlocked' : 'Private build · locked') : 'Public build · Private Developer Workspace not included'}
                    </strong>
                    <span>
                      {privateBuild
                        ? 'Switch workspace tiers from the profile menu at the bottom of the sidebar or from the model picker in the composer.'
                        : <>Run <code>npm run dev:private</code> or <code>npm run build:private</code> with a local private workspace setup; the private build signs in through the main-process Puter SDK.</>}
                    </span>
                  </div>
                </div>
                <PrivateWorkspace />
              </div>
            )}

            {settingsTab === 'appearance' && (
              <div className="settings-section">
                <div className="section-title">
                  <h3>Appearance & Editor</h3>
                  <p>Theme, typography scale and reading width. Fonts are bundled offline (Source Serif 4 for display, Source Sans 3 for UI, JetBrains Mono for code) under the app CSP — or load your own local font file below.</p>
                </div>
                <div className="field">
                  <span>Theme</span>
                  <div className="seg-row three">
                    <button className={!settings.followSystemTheme && settings.theme === 'dark' ? 'active' : ''} onClick={() => void updateSettings({ followSystemTheme: false, theme: 'dark' })}>Dark</button>
                    <button className={!settings.followSystemTheme && settings.theme === 'light' ? 'active' : ''} onClick={() => void updateSettings({ followSystemTheme: false, theme: 'light' })}>Light</button>
                    <button className={settings.followSystemTheme ? 'active' : ''} onClick={() => void updateSettings({ followSystemTheme: true })}>System</button>
                  </div>
                </div>
                <div className="field-grid">
                  <div className="field">
                    <span>UI font size <small className="field-default">{settings.fontSize}px</small></span>
                    <input type="range" min={12} max={18} step={1} value={settings.fontSize} onChange={(event) => void updateSettings({ fontSize: Number(event.target.value) })} />
                  </div>
                  <div className="field">
                    <span>Reading width <small className="field-default">{settings.readingWidth}px</small></span>
                    <input type="range" min={620} max={1000} step={20} value={settings.readingWidth} onChange={(event) => void updateSettings({ readingWidth: Number(event.target.value) })} />
                  </div>
                </div>
                <div className="font-preview">
                  <p className="fp-serif">Good evening — Source Serif 4</p>
                  <p className="fp-sans">The quick brown fox — Source Sans 3 UI</p>
                  <p className="fp-mono">const netty = &quot;JetBrains Mono&quot;; // 0 O 1 l</p>
                </div>
                <div className="field">
                  <span>Typography mode <small className="field-default">how UI text is paired</small></span>
                  <div className="seg-row three">
                    <button className={settings.typographyMode !== 'all-serif' && settings.typographyMode !== 'custom' ? 'active' : ''} onClick={() => void updateSettings({ typographyMode: 'claude' })}>Claude Pairing</button>
                    <button className={settings.typographyMode === 'all-serif' ? 'active' : ''} onClick={() => void updateSettings({ typographyMode: 'all-serif' })}>All Serif</button>
                    <button
                      className={settings.typographyMode === 'custom' ? 'active' : ''}
                      disabled={!customFont}
                      title={customFont ? `Use ${customFont.name} for all UI text` : 'Load a local font file first'}
                      onClick={() => void updateSettings({ typographyMode: 'custom' })}
                    >
                      Custom Font
                    </button>
                  </div>
                  <small>Claude Pairing (default): Source Serif 4 with optical sizes for the wordmark, greeting and display headings + Source Sans 3 for every control. All Serif: Source Serif 4 across all UI text; JetBrains Mono stays on code, diffs and terminal. Custom Font: your local file for all UI text.</small>
                </div>
                <div className="settings-toggle-row font-loader-row">
                  <div>
                    <strong>Local custom font</strong>
                    <small>
                      {customFont
                        ? `Loaded: ${customFont.name} (${customFont.format}${customFont.bytes ? `, ${(customFont.bytes / 1024).toFixed(0)} KB` : ''}) — stored in userData/fonts and injected as a data: URL.`
                        : 'Optional: load a .woff2, .otf or .ttf file (max 6 MB). It is copied into userData/fonts and never fetched from the network.'}
                    </small>
                  </div>
                  <div className="font-loader-actions">
                    <button className="secondary-button small" onClick={() => void pickCustomFont()}>{customFont ? 'Replace font…' : 'Choose font…'}</button>
                    {customFont && (
                      <button className="secondary-button small" onClick={() => void clearCustomFont()}>Remove</button>
                    )}
                  </div>
                </div>
                <div className="settings-toggle-row">
                  <div><strong>Reduced motion</strong><small>Disable transitions and animations across the interface.</small></div>
                  <Switch on={settings.reducedMotion} label="Reduced motion" onChange={() => void updateSettings({ reducedMotion: !settings.reducedMotion })} />
                </div>
                <div className="settings-toggle-row">
                  <div><strong>Request reasoning summaries</strong><small>Show a collapsible Thinking block; Opus 5.6 / 5.5 receive display: summarized.</small></div>
                  <Switch on={settings.showReasoning} label="Request reasoning summaries" onChange={() => void updateSettings({ showReasoning: !settings.showReasoning })} />
                </div>
              </div>
            )}

            {settingsTab === 'memory' && (
              <div className="settings-section">
                <div className="section-title">
                  <h3>Memory & Capabilities</h3>
                  <p>What Netty Code carries into each request. Project memory is loaded from <code>NETTY.md</code> and <code>.netty/rules/*.md</code> in the open workspace.</p>
                </div>
                <div className="settings-toggle-row">
                  <div><strong>Chat memory</strong><small>Off sends only the newest message to the model (no conversation history in the request).</small></div>
                  <Switch on={settings.memory.chatMemory} label="Chat memory" onChange={() => void updateSettings({ memory: { chatMemory: !settings.memory.chatMemory } })} />
                </div>
                <div className="settings-toggle-row">
                  <div><strong>Project memory loader</strong><small>Load NETTY.md and .netty/rules/*.md into the system prompt on every turn.</small></div>
                  <Switch on={settings.memory.projectMemory} label="Project memory" onChange={() => void updateSettings({ memory: { projectMemory: !settings.memory.projectMemory } })} />
                </div>
                <div className="settings-toggle-row">
                  <div><strong>Auto-memory notes</strong><small>Reserved for automatic note capture; stored as a local preference only in this build.</small></div>
                  <Switch on={settings.memory.autoMemory} label="Auto-memory notes" onChange={() => void updateSettings({ memory: { autoMemory: !settings.memory.autoMemory } })} />
                </div>
                <div className="settings-actions">
                  <button className="secondary-button" onClick={async () => { const { content } = await window.netty.project.memory(); setMemoryPreview(content ?? 'No NETTY.md in this workspace yet.') }}>View memory</button>
                  <button className="secondary-button" onClick={async () => { try { const r = await window.netty.project.init(); showToast(r.created ? `Created ${r.path}` : `NETTY.md already exists at ${r.path}`) } catch (e) { showToast(e instanceof Error ? e.message : String(e)) } }}>Create NETTY.md</button>
                </div>
                {memoryPreview && <pre className="settings-pre">{memoryPreview.slice(0, 2000)}</pre>}
              </div>
            )}

            {settingsTab === 'permissions' && (
              <div className="settings-section">
                <div className="section-title">
                  <h3>Permissions & Sandbox</h3>
                  <p>How the agent asks before touching files or running commands. Cycle the active mode from the composer pill or with Shift+Tab.</p>
                </div>
                <div className="field">
                  <span>Default permission mode</span>
                  <Dropdown
                    ariaLabel="Default permission mode"
                    className="field-dropdown"
                    value={settings.permissionMode}
                    options={[
                      { value: 'ask', label: 'Ask', description: 'Every file edit and shell command waits for your approval.' },
                      { value: 'auto-edit', label: 'Auto-Edit', description: 'File edits apply automatically; shell commands still ask.' },
                      { value: 'plan', label: 'Plan', description: 'Read-only analysis — edits and shell commands are blocked.' },
                      { value: 'auto', label: 'Auto', description: 'Rule-based: safe workspace edits and non-destructive shell run automatically; destructive commands still ask and every decision is logged.' },
                      { value: 'bypass', label: 'Bypass', description: restricted ? 'Blocked under --restricted.' : 'Skip approvals for this session after a confirmation dialog; never saved as the startup default.', disabled: restricted }
                    ]}
                    onChange={(next) => {
                      if (next === 'bypass') {
                        if (restricted) {
                          showToast('Bypass is blocked under --restricted.')
                          return
                        }
                        if (!window.confirm('Enable Bypass mode for this session?\n\nBypass skips approval prompts for file edits, shell commands and MCP tools. It is never saved as your startup default and resets when Netty Code restarts.')) return
                      }
                      void updateSettings({ permissionMode: next as typeof settings.permissionMode })
                    }}
                  />
                </div>
                <ul className="about-list">
                  <li>Workspace tools are confined to the open folder; symlink and traversal escapes are rejected by pathGuard.</li>
                  <li>Auto mode uses a rule-based classifier: safe workspace edits and non-destructive shell commands run automatically, destructive shell commands (rm -rf, git push --force, git reset --hard, Remove-Item -Recurse -Force, …) still ask, and every decision is logged.</li>
                  <li>Bypass is off by default, requires confirmation, lives in main-process memory for this session only and is blocked under <code>--restricted</code>.</li>
                  <li>Under <code>--restricted</code>, shell commands, NETTY.md, project knowledge, plugins, skills and MCP servers are disabled and the mode is forced to Ask.</li>
                  <li>Granular allow/ask/deny rule files and OS kernel sandboxing are not bundled — app-layer path guards are always enforced. Session approvals live only in main-process memory.</li>
                </ul>
              </div>
            )}

            {settingsTab === 'connectors' && (
              <div className="settings-section">
                <div className="section-title">
                  <h3>Connectors / MCP</h3>
                  <p>Model Context Protocol servers run from the main process (stdio and Streamable HTTP/SSE) with a persistent auto-connect pool and 15s connect / 30s tool-call timeouts.</p>
                </div>
                <div className="settings-info-card">
                  <Cable />
                  <div>
                    <strong>Main-process MCP pool — live in Agent mode</strong>
                    <span>Roblox Studio and Blender are built-in native connectors; the full tool list with JSON schemas is in Plugins → connector details. Custom stdio/HTTP servers appear below. Connected tools are namespaced as mcp__&lt;server&gt;__&lt;tool&gt;, searchable via tool_search, and every call is approval-gated before it runs. Connectors are skipped under --restricted.</span>
                  </div>
                </div>
                <div className="native-connectors-settings">
                  <h4>Roblox Studio <small>Built-in native MCP connector</small></h4>
                  {settingsTab === 'connectors' && <NativeConnectorPanel key="roblox-studio" connectorId="roblox-studio" variant="settings" showTools={false} />}
                  <h4>Blender <small>Built-in native MCP connector · blender-mcp + Blender add-on</small></h4>
                  {settingsTab === 'connectors' && <NativeConnectorPanel key="blender" connectorId="blender" variant="settings" showTools={false} />}
                </div>
                <h4 className="settings-subhead">Custom MCP servers</h4>
                <div className="skill-list">
                  {settings.mcpServers.map((server) => {
                    const result = mcpResults[server.id]
                    return (
                      <div key={server.id} className="skill-card">
                        <div className="skill-card-head">
                          <strong>{server.name}</strong>
                          <span className="pbadge">{server.transport}</span>
                          <span className="skill-tokens">
                            <button className="link-button" disabled={mcpBusy === server.id} onClick={async () => { setMcpBusy(server.id); try { const res = await window.netty.mcp.test(server); setMcpResults((prev) => ({ ...prev, [server.id]: res })) } finally { setMcpBusy(null) } }}>{mcpBusy === server.id ? 'Testing…' : 'Test / list tools'}</button>
                            <button className="danger-link" onClick={() => void updateSettings({ mcpServers: settings.mcpServers.filter((item) => item.id !== server.id) })}>Remove</button>
                          </span>
                        </div>
                        <code>{server.transport === 'http' ? server.url : `${server.command ?? ''} ${(server.args ?? []).join(' ')}`}</code>
                        {result && (result.ok ? <p>Connected in {result.latencyMs ?? 0} ms · {(result.tools ?? []).length} tools: {(result.tools ?? []).slice(0, 8).map((tool) => tool.name).join(', ') || '(none)'}</p> : <p className="pw-error">Failed: {result.error}</p>)}
                      </div>
                    )
                  })}
                </div>
                <form className="skill-form" onSubmit={(event) => { event.preventDefault(); const name = mcpName.trim(); if (!name) return; const server: McpServerConfig = { id: `mcp-${Date.now().toString(36)}`, name, transport: mcpTransport, enabled: true, ...(mcpTransport === 'stdio' ? { command: mcpCommand.trim(), args: [] } : { url: mcpUrl.trim() }) }; void updateSettings({ mcpServers: [...settings.mcpServers, server] }); setMcpName(''); setMcpCommand(''); setMcpUrl('') }}>
                  <div className="field-grid">
                    <label className="field"><span>Server name</span><input value={mcpName} placeholder="filesystem" onChange={(event) => setMcpName(event.target.value)} /></label>
                    <div className="field"><span>Transport</span><div className="seg-row"><button type="button" className={mcpTransport === 'stdio' ? 'active' : ''} onClick={() => setMcpTransport('stdio')}>stdio</button><button type="button" className={mcpTransport === 'http' ? 'active' : ''} onClick={() => setMcpTransport('http')}>HTTP</button></div></div>
                  </div>
                  {mcpTransport === 'stdio' ? (
                    <label className="field"><span>Command</span><input value={mcpCommand} placeholder="npx -y @modelcontextprotocol/server-filesystem C:/projects" onChange={(event) => setMcpCommand(event.target.value)} /></label>
                  ) : (
                    <label className="field"><span>HTTP endpoint</span><input value={mcpUrl} placeholder="https://example.com/mcp" onChange={(event) => setMcpUrl(event.target.value)} /></label>
                  )}
                  <div className="settings-actions"><button type="submit" className="primary-button small" disabled={!mcpName.trim() || (mcpTransport === 'stdio' ? !mcpCommand.trim() : !/^https?:\/\//.test(mcpUrl.trim()))}>Add MCP server</button></div>
                </form>
              </div>
            )}

            {settingsTab === 'tools' && (
              <div className="settings-section tools-explorer">
                <div className="section-title">
                  <h3>Tools Explorer</h3>
                  <p>
                    Every tool in the uniform registry, grouped by category. Only the <strong>{tools.filter((tool) => tool.core).length || 12} core</strong> tools are sent to the model by default —
                    everything else is activated on demand through <code>tool_search</code> / <code>tool_enable</code>. Disabled tools are never advertised or executed.
                  </p>
                </div>
                <div className="tools-summary">
                  <span><strong>{tools.length}</strong> tools</span>
                  <span><strong>{tools.filter((tool) => tool.core).length}</strong> core</span>
                  <span><strong>{tools.filter((tool) => !tool.core).length}</strong> on-demand</span>
                  <span><strong>{disabledTools.length}</strong> disabled</span>
                </div>
                <div className="tools-controls">
                  <div className="plugins-search">
                    <Search />
                    <input value={toolQuery} placeholder="Search tools by name, category or capability…" aria-label="Search tools" onChange={(event) => setToolQuery(event.target.value)} />
                  </div>
                  <Dropdown
                    ariaLabel="Tool category filter"
                    className="field-dropdown tools-category-dropdown"
                    value={toolCategory}
                    options={[
                      { value: 'all', label: 'All categories', description: `${tools.length} tools` },
                      ...toolCategories.map((category) => ({
                        value: category,
                        label: category,
                        description: `${tools.filter((tool) => tool.category === category).length} tool(s)`
                      }))
                    ]}
                    onChange={setToolCategory}
                  />
                </div>
                {toolCategories
                  .filter((category) => visibleTools.some((tool) => tool.category === category))
                  .map((category) => (
                    <div key={category} className="tool-group">
                      <h4>
                        {category} <small>{visibleTools.filter((tool) => tool.category === category).length}</small>
                      </h4>
                      <div className="tool-group-list">
                        {visibleTools
                          .filter((tool) => tool.category === category)
                          .map((tool) => {
                            const disabled = disabledTools.includes(tool.id)
                            return (
                              <div key={tool.id} className={`tool-card ${disabled ? 'disabled' : ''}`}>
                                <div className="tool-card-head">
                                  <code>{tool.id}</code>
                                  <span className={`pbadge perm-${tool.permission}`}>{tool.permission}</span>
                                  <span className={`pbadge ${tool.core ? 'core' : ''}`}>{tool.core ? 'Core' : 'On-demand'}</span>
                                  {disabled && <span className="pbadge warn">Disabled</span>}
                                  <span className="skill-tokens">
                                    <button className="link-button" onClick={() => void toggleTool(tool.id)}>
                                      {disabled ? 'Enable' : 'Disable'}
                                    </button>
                                  </span>
                                </div>
                                <p>{tool.description}</p>
                              </div>
                            )
                          })}
                      </div>
                    </div>
                  ))}
                {visibleTools.length === 0 && <p className="provider-doc">No tools match that search.</p>}

                <div className="tools-search-key">
                  <h4>Web search API key <code>web_search</code></h4>
                  <p className="provider-doc">
                    Optional key for the <code>web_search</code> tool, encrypted with <code>safeStorage</code> in the main process. Environment variables{' '}
                    <code>BRAVE_API_KEY</code>, <code>TAVILY_API_KEY</code>, <code>EXA_API_KEY</code> or <code>SERPER_API_KEY</code> work too. No key ships with Netty Code.
                  </p>
                  <div className="tools-key-row">
                    <Dropdown
                      ariaLabel="Web search provider"
                      className="field-dropdown"
                      value={searchProvider}
                      options={[
                        { value: 'brave', label: 'Brave Search', description: 'Api key from api.search.brave.com' },
                        { value: 'tavily', label: 'Tavily', description: 'Key from tavily.com' },
                        { value: 'exa', label: 'Exa', description: 'Key from exa.ai' },
                        { value: 'serper', label: 'Serper', description: 'Key from serper.dev' }
                      ]}
                      onChange={(next) => setSearchProvider(next as SearchProvider)}
                    />
                    <input
                      type="password"
                      value={searchKey}
                      autoComplete="off"
                      aria-label="Web search API key"
                      placeholder={searchStatus?.configured ? `Saved: ${searchStatus.provider} · ${searchStatus.source}` : 'Paste search API key'}
                      onChange={(event) => setSearchKey(event.target.value)}
                    />
                    <button className="primary-button small" disabled={searchBusy || searchKey.trim().length < 8} onClick={() => void saveSearchKey()}>
                      {searchBusy ? 'Saving…' : 'Save key'}
                    </button>
                    {searchStatus?.configured && searchStatus.source === 'vault' && (
                      <button className="secondary-button small" disabled={searchBusy} onClick={() => void clearSearchKey()}>
                        Remove
                      </button>
                    )}
                  </div>
                  <small className="tools-key-status">
                    {searchStatus?.configured
                      ? `web_search is configured with ${searchStatus.provider} (${searchStatus.source === 'env' ? 'environment variable' : 'encrypted vault'}).`
                      : 'web_search currently answers with an honest “Requires search API key” hint.'}
                  </small>
                </div>
              </div>
            )}

            {settingsTab === 'skills' && (
              <div className="settings-section">
                <div className="section-title">
                  <h3>Customize — Skills, Hooks &amp; Plugins</h3>
                  <p>
                    60 built-in playbooks ship read-only with Netty Code (use <code>/skill-id</code> in the composer or the <code>skill_invoke</code> tool). Project skills live in{' '}
                    <code>.netty/skills/&lt;name&gt;/SKILL.md</code> and override built-ins with the same name; <code>.claude/skills</code> is read for compatibility.
                  </p>
                </div>
                <div className="tools-controls">
                  <div className="plugins-search">
                    <Search />
                    <input value={skillQuery} placeholder="Search skills by name, id, category or trigger…" aria-label="Search skills" onChange={(event) => setSkillQuery(event.target.value)} />
                  </div>
                  <Dropdown
                    ariaLabel="Skill category filter"
                    className="field-dropdown tools-category-dropdown"
                    value={skillCategory}
                    options={[
                      { value: 'all', label: 'All categories', description: `${skills.length} skill(s)` },
                      ...skillCategories.map((category) => ({
                        value: category,
                        label: category,
                        description: `${skills.filter((skill) => skill.category === category).length} skill(s)`
                      }))
                    ]}
                    onChange={setSkillCategory}
                  />
                </div>
                <div className="skill-list">
                  {!workspace && (
                    <div className="settings-info-card">
                      <Sparkles />
                      <div>
                        <strong>No workspace folder open</strong>
                        <span>The {skills.filter((skill) => skill.source === 'builtin').length} built-in skills are ready to use. Select a workspace folder to add project skills (.netty/skills).</span>
                      </div>
                    </div>
                  )}
                  {visibleSkills.length === 0 && <p className="provider-doc">No skills match that search or category.</p>}
                  {visibleSkills.map((skill) => (
                    <div key={skill.path} className="skill-card">
                      <div className="skill-card-head">
                        <strong>{skill.title ?? skill.name}</strong>
                        {skill.source === 'builtin' && <span className="pbadge">Built-in</span>}
                        {skill.source === 'compat' && <span className="pbadge">Compat</span>}
                        {skill.source === 'plugin' && <span className="pbadge">Plugin{skill.plugin ? `: ${skill.plugin}` : ''}</span>}
                        {skill.source === 'project' && <span className="pbadge">Project</span>}
                        {skill.category && <span className="pbadge">{skill.category}</span>}
                        {skill.enabled === false && <span className="pbadge warn">Disabled</span>}
                        <span className="skill-tokens">
                          ~{skill.tokensEstimate.toLocaleString()} tokens ·{' '}
                          <button
                            className="link-button"
                            onClick={() => {
                              const disabled = (settings.disabledSkills ?? []).includes(skill.name)
                              void updateSettings({ disabledSkills: disabled ? (settings.disabledSkills ?? []).filter((name) => name !== skill.name) : [...(settings.disabledSkills ?? []), skill.name] })
                            }}
                          >
                            {skill.enabled === false ? 'Enable' : 'Disable'}
                          </button>
                        </span>
                      </div>
                      <p>{skill.description}</p>
                      <code>{skill.source === 'builtin' ? `/${skill.name} · builtin · v${skill.version ?? '1.0.0'}` : skill.path}</code>
                      {skill.recommendedTools && skill.recommendedTools.length > 0 && (
                        <p className="provider-doc">Recommended tools: {skill.recommendedTools.map((tool) => <code key={tool}>{tool}</code>).reduce<React.ReactNode[]>((acc, node, index) => (index === 0 ? [node] : [...acc, ', ', node]), [])}</p>
                      )}
                    </div>
                  ))}
                </div>
                {skills.length > 0 && (
                  <p className="provider-doc">
                    Skill doctor: {skills.length} skill{skills.length === 1 ? '' : 's'} loaded ({skills.filter((skill) => skill.source === 'builtin').length} built-in, {skills.filter((skill) => skill.source !== 'builtin').length} workspace/plugin) · ~
                    {skills.reduce((sum, skill) => sum + skill.tokensEstimate, 0).toLocaleString()} tokens if all are invoked. Run <code>/skill-doctor</code> in the composer for the same audit.
                  </p>
                )}
                <form className="skill-form" onSubmit={async (event) => { event.preventDefault(); try { await window.netty.skills.create({ name: skillName.trim(), description: skillDescription.trim(), body: skillBody }); setSkillName(''); setSkillDescription(''); setSkillBody(''); setSkills(await window.netty.skills.list()); setSkillStatus('Skill saved.') } catch (error) { setSkillStatus(error instanceof Error ? error.message : String(error)) } }}>
                  <div className="field-grid">
                    <label className="field"><span>Skill name</span><input value={skillName} placeholder="release-checklist" onChange={(event) => setSkillName(event.target.value)} /></label>
                    <label className="field"><span>Description (when to use it)</span><input value={skillDescription} placeholder="Steps before tagging a release" onChange={(event) => setSkillDescription(event.target.value)} /></label>
                  </div>
                  <label className="field"><span>Instructions body</span><textarea rows={3} value={skillBody} placeholder="1. Run tests… 2. Update changelog…" onChange={(event) => setSkillBody(event.target.value)} /></label>
                  <div className="settings-actions"><span className="settings-status">{skillStatus}</span><button type="submit" className="primary-button small" disabled={!skillName.trim() || !skillDescription.trim() || !workspace}>Create skill</button></div>
                </form>
                <div className="skill-list">
                  {plugins.length === 0 && <p className="provider-doc">Plugins: drop bundles in <code>.netty/plugins/&lt;name&gt;/plugin.json</code> (name, version, description, skills/, mcpServers). Invalid manifests are listed with their error.</p>}
                  {plugins.map((plugin) => (
                    <div key={plugin.id} className="skill-card">
                      <div className="skill-card-head">
                        <strong>{plugin.name}</strong>
                        <span className="pbadge">v{plugin.version}</span>
                        <span className="skill-tokens">
                          <button className="link-button" onClick={() => { const disabled = settings.disabledPlugins.includes(plugin.id); void updateSettings({ disabledPlugins: disabled ? settings.disabledPlugins.filter((item) => item !== plugin.id) : [...settings.disabledPlugins, plugin.id] }) }}>{plugin.enabled ? 'Disable' : 'Enable'}</button>
                        </span>
                      </div>
                      {plugin.error ? <p className="pw-error">Invalid manifest: {plugin.error}</p> : <p>{plugin.description || 'No description'} · {plugin.skills.length} skills · {plugin.mcpServers} MCP servers</p>}
                      <code>.netty/plugins/{plugin.id}</code>
                    </div>
                  ))}
                </div>
                <p className="provider-doc">Valid plugins in <code>.netty/plugins/*/plugin.json</code> load their <code>skills/</code> and <code>mcpServers</code> at runtime when enabled and hot-reload when toggled; malformed manifests are listed with their error. Hooks lifecycle manager and a plugin marketplace are not bundled.</p>
              </div>
            )}

            {settingsTab === 'shortcuts' && (
              <div className="settings-section">
                <div className="section-title">
                  <h3>Keyboard Shortcuts</h3>
                  <p>Active keyboard shortcuts in this build. Open with Ctrl+/ (Cmd+/ on macOS).</p>
                </div>
                <div className="shortcut-table">
                  {[
                    ['Ctrl+,', 'Open Settings'],
                    ['Ctrl+K', 'Global search (sessions, providers, commands)'],
                    ['Ctrl+N', 'New session tab'],
                    ['Ctrl+/', 'Open this shortcuts page'],
                    ['Ctrl+`', 'Toggle terminal drawer (switches to Code workspace)'],
                    ['Shift+Tab', 'Cycle permission mode (Ask → Auto-Edit → Plan)'],
                    ['/', 'Slash command palette in the composer'],
                    ['@', 'Pin @file or @folder context in the composer'],
                    ['Enter', 'Send message (Shift+Enter for a new line)'],
                    ['Esc', 'Close any popover, menu or modal']
                  ].map(([keys, action]) => (
                    <div key={keys} className="shortcut-row"><kbd>{keys}</kbd><span>{action}</span></div>
                  ))}
                </div>
              </div>
            )}

            {settingsTab === 'diagnostics' && (
              <div className="settings-section">
                <div className="section-title">
                  <h3>Privacy & Diagnostics</h3>
                  <p>Run the diagnostics check, review local storage usage and clear history. API keys never leave the main process and are never written in plaintext.</p>
                </div>
                <div className="settings-actions">
                  <button className="primary-button small" onClick={async () => { try { setDoctor(await window.netty.project.doctor()) } catch (error) { setDiagnosticStatus(error instanceof Error ? error.message : String(error)) } }}>Run diagnostics</button>
                  <button className="secondary-button small" onClick={() => { if (summaries.length === 0) { setDiagnosticStatus('No saved sessions to clear.'); return } void Promise.all(summaries.map((session) => deleteSession(session.id))).then(() => setDiagnosticStatus(`Cleared ${summaries.length} saved sessions.`)) }}>Clear all session history ({summaries.length})</button>
                  <span className="settings-status">{diagnosticStatus}</span>
                </div>
                {doctor && (
                  <pre className="settings-pre">{JSON.stringify(doctor, null, 2)}</pre>
                )}
                <ul className="about-list">
                  <li>ctx: loopback debugging is only enabled when you launch with <code>--remote-debugging-port</code>.</li>
                  <li>Vault: per-provider API keys encrypted with Electron safeStorage in the main process.</li>
                  <li>Data folder: {platform || 'desktop'} userData contains settings.json, providers.json, sessions.json and vault.json.</li>
                </ul>
              </div>
            )}

            {settingsTab === 'about' && (
              <div className="settings-section about">
                <div className="about-brand">
                  <BrandEmblem size={60} />
                  <div>
                    <h3>Netty Code</h3>
                    <p>Version {version || '0.1.0'} · {platform || 'desktop'} · {privateBuild ? 'private build' : 'public build'}</p>
                  </div>
                </div>
                <p className="about-copy">
                  A desktop AI coding assistant with a streaming chat, a workspace-aware agent tool loop,
                  reviewable diffs, an integrated terminal, a 200+ provider engine (TokenRouter by default), and
                  Puter-backed Private Developer Workspace models. Clean-room work: original branding, copy and assets.
                </p>
                <ul className="about-list">
                  <li>Sandboxed renderer: contextIsolation on, nodeIntegration off, narrow typed IPC.</li>
                  <li>Per-provider API keys encrypted with Electron safeStorage, decrypted only in the main process.</li>
                  <li>File writes and shell commands always wait for explicit approval.</li>
                  <li>Fonts: Inter, Newsreader and JetBrains Mono (SIL Open Font License) bundled locally via @fontsource.</li>
                </ul>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  )
}