import { create } from 'zustand'
import type {
  CustomFontInfo,
  MemorySettings,
  ModelInfo,
  ProfileSettings,
  ProviderView,
  PuterStatus,
  Settings,
  SettingsPatch,
  SkillInfo,
  VaultStatus,
  ViewMode
} from '@shared/types'
import { clampReasoningLevel, reasoningLevelsForModel } from '@shared/reasoning/policy'
import { handleChatEvent, useChatStore } from './chatStore'
import { useWorkspaceStore } from './workspaceStore'

export type CanvasPage = 'chat' | 'explore' | 'plugins' | 'library'

export type SettingsTab =
  | 'profile'
  | 'account'
  | 'providers'
  | 'workspace'
  | 'appearance'
  | 'memory'
  | 'permissions'
  | 'connectors'
  | 'tools'
  | 'skills'
  | 'shortcuts'
  | 'diagnostics'
  | 'about'

/** Apply theme (incl. System), font size, reading width and reduced motion to the document. */
export function applyAppearance(settings: Settings): void {
  const systemDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true
  const theme = settings.followSystemTheme ? (systemDark ? 'dark' : 'light') : settings.theme
  document.documentElement.dataset.theme = theme
  document.documentElement.dataset.typography = settings.typographyMode || 'claude'
  document.documentElement.style.setProperty('--ui-font-size', `${settings.fontSize || 14}px`)
  document.documentElement.style.setProperty('--chat-width', `${settings.readingWidth || 780}px`)
  document.documentElement.classList.toggle('reduced-motion', Boolean(settings.reducedMotion))
}

/** Inject (or remove) the @font-face rule for the optional local custom font (data: URL, CSP-safe). */
export function applyCustomFontFace(font: CustomFontInfo | null): void {
  let style = document.getElementById('netty-custom-font') as HTMLStyleElement | null
  if (!font?.dataUrl) {
    style?.remove()
    document.documentElement.style.removeProperty('--font-custom')
    return
  }
  if (!style) {
    style = document.createElement('style')
    style.id = 'netty-custom-font'
    document.head.appendChild(style)
  }
  style.textContent = `@font-face { font-family: 'Netty Custom'; src: url("${font.dataUrl}") format("${font.format}"); font-display: swap; }`
  document.documentElement.style.setProperty('--font-custom', "'Netty Custom'")
}

export const PERMISSION_LABELS: Record<string, string> = {
  ask: 'Ask',
  'auto-edit': 'Auto-Edit',
  plan: 'Plan',
  auto: 'Auto',
  bypass: 'Bypass'
}

export const BYPASS_CONFIRM =
  'Enable Bypass mode for this session?\n\nBypass skips approval prompts for file edits, shell commands and MCP tools, so the agent can run anything in your workspace. It is never saved as your startup default, and it is blocked in --restricted mode.'

let toastTimer: number | null = null

interface AppState {
  ready: boolean
  settings: Settings | null
  vault: VaultStatus | null
  models: ModelInfo[]
  providers: ProviderView[]
  puter: PuterStatus | null
  view: ViewMode
  settingsOpen: boolean
  settingsTab: SettingsTab
  providerFocusId: string | null
  sidebarCollapsed: boolean
  toast: string | null
  searchOpen: boolean
  incognito: boolean
  restricted: boolean
  libraryOpen: boolean
  skillsCatalog: SkillInfo[]
  /** Loaded local custom font (data: URL) when Settings → Appearance has one configured. */
  customFont: CustomFontInfo | null
  pickCustomFont(): Promise<void>
  clearCustomFont(): Promise<void>
  /** Main-canvas page in Chat view: chat (home/thread) or the dedicated Explore / Plugins / Library views. */
  canvasPage: CanvasPage
  /** One-shot prompt seed queued by Explore templates; the next Composer mount consumes it. */
  composerDraft: string | null
  setCanvasPage(page: CanvasPage): void
  setComposerDraft(draft: string | null): void
  setSearchOpen(open: boolean): void
  setLibraryOpen(open: boolean): void
  refreshSkills(): Promise<void>
  toggleIncognito(): void
  showToast(text: string): void
  cyclePermissionMode(): Promise<void>
  cycleReasoningLevel(): Promise<void>
  initialize(): Promise<void>
  /** Re-read every account-scoped store after an account switch or migration. */
  reloadForAccount(): Promise<void>
  setView(view: ViewMode): void
  openSettings(open: boolean, tab?: SettingsTab): void
  openProviders(providerId?: string): void
  setSettingsTab(tab: SettingsTab): void
  toggleSidebar(): void
  updateSettings(patch: SettingsPatch): Promise<void>
  refreshVault(): Promise<void>
  refreshModels(): Promise<void>
  refreshProviders(): Promise<void>
  refreshPuter(): Promise<void>
  puterSignIn(): Promise<void>
  puterSignOut(): Promise<void>
  chooseWorkspace(): Promise<void>
}

let bootPromise: Promise<void> | null = null

export const useAppStore = create<AppState>((set, get) => ({
  ready: false,
  settings: null,
  vault: null,
  models: [],
  providers: [],
  puter: null,
  view: 'chat',
  settingsOpen: false,
  settingsTab: 'providers',
  providerFocusId: null,
  sidebarCollapsed: false,
  toast: null,
  searchOpen: false,
  incognito: false,
  restricted: false,
  libraryOpen: false,
  skillsCatalog: [],
  customFont: null,
  async pickCustomFont() {
    const font = await window.netty.app.pickFont()
    if (!font) return
    applyCustomFontFace(font)
    set({ customFont: font })
    await get().updateSettings({ customFont: font.file, typographyMode: 'custom' })
    get().showToast(`Custom font loaded: ${font.name}`)
  },
  async clearCustomFont() {
    await window.netty.app.clearFont()
    applyCustomFontFace(null)
    set({ customFont: null })
    await get().updateSettings({ customFont: '', typographyMode: 'claude' })
    get().showToast('Custom font removed — back to Claude Pairing.')
  },
  canvasPage: 'chat',
  composerDraft: null,
  setCanvasPage: (canvasPage) => set({ canvasPage }),
  setComposerDraft: (composerDraft) => set({ composerDraft }),
  setSearchOpen: (searchOpen) => set({ searchOpen }),
  setLibraryOpen: (libraryOpen) => set({ libraryOpen }),
  async refreshSkills() {
    set({ skillsCatalog: await window.netty.skills.list().catch(() => get().skillsCatalog) })
  },
  toggleIncognito() {
    const next = !get().incognito
    set({ incognito: next })
    get().showToast(
      next
        ? 'Incognito on — this session is not saved to history.'
        : 'Incognito off — sessions are saved to history again.'
    )
  },

  showToast(text) {
    set({ toast: text })
    if (toastTimer !== null) window.clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => {
      toastTimer = null
      set({ toast: null })
    }, 5200)
  },

  async cyclePermissionMode() {
    const current = get().settings?.permissionMode ?? 'ask'
    const restricted = get().restricted
    const order: ('ask' | 'auto-edit' | 'plan' | 'auto' | 'bypass')[] = restricted
      ? ['ask', 'auto-edit', 'plan', 'auto']
      : ['ask', 'auto-edit', 'plan', 'auto', 'bypass']
    const next = order[(order.indexOf(current) + 1) % order.length]
    if (next === 'bypass' && !window.confirm(BYPASS_CONFIRM)) return
    await get().updateSettings({ permissionMode: next })
    get().showToast(`Permission mode: ${PERMISSION_LABELS[next]}`)
  },

  async cycleReasoningLevel() {
    const settings = get().settings
    if (!settings) return
    const activeModel = get().models.find((model) => model.id === settings.modelId)
    const levels = activeModel
      ? activeModel.supportsReasoning
        ? activeModel.reasoningLevels
        : []
      : reasoningLevelsForModel(settings.modelId)
    if (levels.length === 0) return
    const clamped = clampReasoningLevel(settings.modelId, settings.reasoningLevel)
    const level = levels.includes(clamped) ? clamped : (activeModel?.defaultReasoningLevel ?? levels[0])
    const next = levels[(levels.indexOf(level) + 1) % levels.length]
    await get().updateSettings({ reasoningLevel: next })
    get().showToast(`Reasoning effort: ${next}`)
  },

  initialize() {
    if (!bootPromise) {
      bootPromise = (async () => {
        const [settings, vault] = await Promise.all([
          window.netty.settings.get(),
          window.netty.vault.status()
        ])
        document.documentElement.dataset.theme = settings.theme
        applyAppearance(settings)
        window.netty.onEvent(handleChatEvent)
        const [puter, models, providers, info, customFont] = await Promise.all([
          window.netty.puter.status().catch(() => null),
          window.netty.models.list().catch(() => []),
          window.netty.providers.list().catch(() => []),
          window.netty.app.info().catch(() => null),
          window.netty.app.customFont().catch(() => null)
        ])
        applyCustomFontFace(customFont)
        await useWorkspaceStore.getState().refresh()
        const skillsCatalog = await window.netty.skills.list().catch(() => [])
        set({ settings, vault, puter, models, providers, restricted: Boolean(info?.restricted), skillsCatalog, customFont, ready: true })
      })().catch((error) => {
        bootPromise = null
        throw error
      })
    }
    return bootPromise
  },

  async reloadForAccount() {
    const [settings, vault, puter, models, providers, customFont, skillsCatalog] = await Promise.all([
      window.netty.settings.get().catch(() => get().settings),
      window.netty.vault.status().catch(() => get().vault),
      window.netty.puter.status().catch(() => null),
      window.netty.models.list().catch(() => [] as ModelInfo[]),
      window.netty.providers.list().catch(() => [] as ProviderView[]),
      window.netty.app.customFont().catch(() => null),
      window.netty.skills.list().catch(() => [] as SkillInfo[])
    ])
    if (settings) {
      document.documentElement.dataset.theme = settings.theme
      applyAppearance(settings)
    }
    applyCustomFontFace(customFont)
    await useWorkspaceStore.getState().refresh().catch(() => undefined)
    set({ settings, vault, puter, models, providers, customFont, skillsCatalog })
  },

  setView: (view) => set({ view }),
  openSettings: (settingsOpen, tab) =>
    set((state) => ({ settingsOpen, ...(tab ? { settingsTab: tab } : {}) })),
  openProviders: (providerId) =>
    set({ settingsOpen: true, settingsTab: 'providers', providerFocusId: providerId ?? stateFocus() }),
  setSettingsTab: (settingsTab) => set({ settingsTab }),
  toggleSidebar: () => set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed })),

  async updateSettings(patch: SettingsPatch) {
    const settings = await window.netty.settings.update(patch)
    applyAppearance(settings)
    set({ settings })
  },

  async refreshVault() {
    set({ vault: await window.netty.vault.status() })
  },

  async refreshModels() {
    try {
      set({ models: await window.netty.models.refresh() })
    } catch {
      set({ models: await window.netty.models.list().catch(() => get().models) })
    }
  },

  async refreshProviders() {
    try {
      set({ providers: await window.netty.providers.list() })
    } catch {
      // Keep the previous list if the main process is busy.
    }
  },

  async refreshPuter() {
    const puter = await window.netty.puter.status().catch(() => null)
    set({ puter })
    await get().refreshModels()
  },

  async puterSignIn() {
    const puter = await window.netty.puter.signIn()
    set({ puter })
    await get().refreshModels()
  },

  async puterSignOut() {
    const puter = await window.netty.puter.signOut()
    const settings = get().settings
    // Signing out immediately re-locks the private workspace; fall back to the default local provider.
    if (settings?.providerId === 'puter') {
      await get().updateSettings({
        providerId: 'tokenrouter',
        modelId: 'deepseek/deepseek-v4.1-flash-1214-free'
      })
    }
    set({ puter })
    await get().refreshModels()
  },

  async chooseWorkspace() {
    const info = await window.netty.workspace.choose()
    if (!info) return
    set((state) => ({
      settings: state.settings ? { ...state.settings, workspaceRoot: info.root } : state.settings
    }))
    await useWorkspaceStore.getState().refresh()
    await get().refreshSkills()
    // A fresh draft that never had an explicit choice adopts Agent now that a folder is attached.
    const chat = useChatStore.getState()
    if (!chat.modeExplicit && chat.messages.length === 0) chat.setMode('agent', false)
  }
}))

function stateFocus(): string | null {
  return useAppStore.getState().providerFocusId
}