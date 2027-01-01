import { create } from 'zustand'
import type { ChatMode, SessionSummary, SessionTab, TabsUiState } from '@shared/types'
import { useAppStore } from './appStore'
import { useChatStore } from './chatStore'
import { useWorkspaceStore } from './workspaceStore'

interface SessionState {
  ready: boolean
  tabs: SessionTab[]
  activeTabId: string | null
  summaries: SessionSummary[]
  init(): Promise<void>
  /** Cancel any stream and wait for pending session/UI writes (call before switching accounts). */
  flushAndStop(): Promise<void>
  /** Rebuild tabs + summaries from the active account's session store. */
  reloadForAccount(): Promise<void>
  refreshSummaries(): Promise<void>
  newTab(): Promise<void>
  switchTab(tabId: string): Promise<void>
  closeTab(tabId: string): Promise<void>
  openSession(sessionId: string): Promise<void>
  persistActive(): Promise<void>
  deleteSession(sessionId: string): Promise<void>
  renameSession(sessionId: string, title: string): Promise<void>
  exportSession(sessionId: string, format: 'md' | 'json'): Promise<string>
  setChatMode(mode: ChatMode): Promise<void>
}

/** Default conversation mode: Agent when a workspace folder is attached, otherwise Chat. */
function defaultMode(): ChatMode {
  return useWorkspaceStore.getState().info ? 'agent' : 'chat'
}

const uuid = (): string => crypto.randomUUID()
const sleep = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms))

let initialized = false
let subscribed = false
let saveChain: Promise<unknown> = Promise.resolve()
let uiTimer: number | null = null

function draftTab(): SessionTab {
  return { id: uuid(), sessionId: uuid(), title: 'New session' }
}

function activeTab(): SessionTab | null {
  const state = useSessionStore.getState()
  return state.tabs.find((tab) => tab.id === state.activeTabId) ?? null
}

function persistUi(): void {
  const { tabs, activeTabId } = useSessionStore.getState()
  if (uiTimer !== null) window.clearTimeout(uiTimer)
  uiTimer = window.setTimeout(() => {
    uiTimer = null
    const payload: TabsUiState = {
      tabs: tabs.map((tab) => ({ ...tab })),
      activeTabId
    }
    void window.netty.sessions.setUi(payload).catch(() => undefined)
  }, 120)
}

async function stopStreaming(): Promise<void> {
  const chat = useChatStore.getState()
  if (chat.activeStreamId) {
    await chat.cancel()
    for (let index = 0; index < 30 && useChatStore.getState().activeStreamId; index += 1) await sleep(40)
  }
}

export const useSessionStore = create<SessionState>((set, get) => ({
  ready: false,
  tabs: [],
  activeTabId: null,
  summaries: [],

  async init() {
    if (initialized) return
    initialized = true
    try {
      const app = useAppStore.getState()
      if (!app.ready) await app.initialize()
      const [summaries, ui] = await Promise.all([
        window.netty.sessions.list().catch(() => [] as SessionSummary[]),
        window.netty.sessions.getUi().catch(() => ({ tabs: [], activeTabId: null }) as TabsUiState)
      ])
      const bySession = new Map(summaries.map((summary) => [summary.id, summary]))
      let tabs: SessionTab[] = ui.tabs
        .filter((tab) => tab && tab.id && tab.sessionId)
        .map((tab) => ({
          ...tab,
          title: bySession.get(tab.sessionId)?.title ?? tab.title ?? 'New session'
        }))
      if (tabs.length === 0) tabs = [draftTab()]
      const activeTabId = tabs.some((tab) => tab.id === ui.activeTabId) ? ui.activeTabId : tabs[0].id
      set({ tabs, activeTabId, summaries, ready: true })
      const current = tabs.find((tab) => tab.id === activeTabId)!
      const record = bySession.has(current.sessionId)
        ? await window.netty.sessions.load(current.sessionId).catch(() => null)
        : null
      useChatStore.getState().load(record?.messages ?? [], record?.totalUsage ?? null, record?.mode ?? defaultMode())

      if (!subscribed) {
        subscribed = true
        useChatStore.subscribe((state, previous) => {
          const streamSettled = Boolean(previous.activeStreamId) && !state.activeStreamId
          if (streamSettled) {
            void get().persistActive()
            return
          }
          const appended = state.messages.length > previous.messages.length
          const last = state.messages[state.messages.length - 1]
          if (appended && last?.role === 'user') void get().persistActive()
        })
      }
    } catch {
      set({ ready: true, tabs: get().tabs.length ? get().tabs : [draftTab()] })
    }
  },

  async flushAndStop() {
    await stopStreaming()
    await get().persistActive()
    await saveChain.catch(() => undefined)
    if (uiTimer !== null) {
      window.clearTimeout(uiTimer)
      uiTimer = null
    }
  },

  async reloadForAccount() {
    if (uiTimer !== null) {
      window.clearTimeout(uiTimer)
      uiTimer = null
    }
    try {
      const [summaries, ui] = await Promise.all([
        window.netty.sessions.list().catch(() => [] as SessionSummary[]),
        window.netty.sessions.getUi().catch(() => ({ tabs: [], activeTabId: null }) as TabsUiState)
      ])
      const bySession = new Map(summaries.map((summary) => [summary.id, summary]))
      let tabs: SessionTab[] = ui.tabs
        .filter((tab) => tab && tab.id && tab.sessionId)
        .map((tab) => ({
          ...tab,
          title: bySession.get(tab.sessionId)?.title ?? tab.title ?? 'New session'
        }))
      if (tabs.length === 0) tabs = [draftTab()]
      const activeTabId = tabs.some((tab) => tab.id === ui.activeTabId) ? ui.activeTabId : tabs[0].id
      set({ tabs, activeTabId, summaries, ready: true })
      const current = tabs.find((tab) => tab.id === activeTabId)!
      const record = bySession.has(current.sessionId)
        ? await window.netty.sessions.load(current.sessionId).catch(() => null)
        : null
      useChatStore.getState().load(record?.messages ?? [], record?.totalUsage ?? null, record?.mode ?? defaultMode())
    } catch {
      const fresh = draftTab()
      set({ tabs: [fresh], activeTabId: fresh.id, summaries: [], ready: true })
      useChatStore.getState().load([], null, defaultMode())
    }
  },

  async refreshSummaries() {
    const summaries = await window.netty.sessions.list().catch(() => get().summaries)
    set({ summaries })
  },

  async persistActive() {
    const tab = activeTab()
    if (!tab) return
    const run = async (): Promise<void> => {
      const chat = useChatStore.getState()
      const messages = chat.messages
      // Incognito sessions are ephemeral: nothing is written to history.
      if (useAppStore.getState().incognito) return
      // Never create a stored session for an untouched draft tab.
      if (messages.length === 0) return
      const app = useAppStore.getState()
      const workspace = useWorkspaceStore.getState().info
      try {
        const summary = await window.netty.sessions.save({
          id: tab.sessionId,
          title: tab.title,
          messages,
          modelId: app.settings?.modelId,
          reasoningLevel: app.settings?.reasoningLevel,
          workspaceRoot: workspace?.root,
          mode: chat.mode,
          totalUsage: chat.usage ?? undefined
        })
        set((state) => ({
          tabs: state.tabs.map((item) =>
            item.id === tab.id && summary.title !== item.title ? { ...item, title: summary.title } : item
          ),
          summaries: [
            summary,
            ...state.summaries.filter((item) => item.id !== summary.id)
          ].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
        }))
        persistUi()
      } catch {
        // Persistence is best-effort; the chat keeps working even if disk is unavailable.
      }
    }
    saveChain = saveChain.then(run, run)
    await saveChain
  },

  async newTab() {
    await stopStreaming()
    await get().persistActive()
    const tab = draftTab()
    set((state) => ({
      tabs: [...state.tabs, tab],
      activeTabId: tab.id
    }))
    useChatStore.getState().load([], null, defaultMode())
    useAppStore.getState().setCanvasPage('chat')
    persistUi()
  },

  async switchTab(tabId) {
    const state = get()
    if (tabId === state.activeTabId) return
    const target = state.tabs.find((tab) => tab.id === tabId)
    if (!target) return
    await stopStreaming()
    await get().persistActive()
    set({ activeTabId: tabId })
    persistUi()
    const record = await window.netty.sessions.load(target.sessionId).catch(() => null)
    useChatStore.getState().load(record?.messages ?? [], record?.totalUsage ?? null, record?.mode ?? defaultMode())
    useAppStore.getState().setCanvasPage('chat')
  },

  async closeTab(tabId) {
    const state = get()
    const closing = state.tabs.find((tab) => tab.id === tabId)
    if (!closing) return
    if (tabId === state.activeTabId) {
      await stopStreaming()
      await get().persistActive()
    }
    let tabs = state.tabs.filter((tab) => tab.id !== tabId)
    let nextActive = state.activeTabId
    if (tabId === state.activeTabId) {
      if (tabs.length === 0) {
        const fresh = draftTab()
        tabs = [fresh]
      }
      const index = state.tabs.findIndex((tab) => tab.id === tabId)
      const neighbour = state.tabs[index + 1] ?? state.tabs[index - 1]
      nextActive = neighbour && tabs.includes(neighbour) ? neighbour.id : tabs[0].id
    }
    set({ tabs, activeTabId: nextActive })
    persistUi()
    if (tabId === state.activeTabId) {
      const next = tabs.find((tab) => tab.id === nextActive)
      const record = next ? await window.netty.sessions.load(next.sessionId).catch(() => null) : null
      useChatStore.getState().load(record?.messages ?? [], record?.totalUsage ?? null, record?.mode ?? defaultMode())
    }
    await get().refreshSummaries()
  },

  async openSession(sessionId) {
    const state = get()
    const existing = state.tabs.find((tab) => tab.sessionId === sessionId)
    if (existing) {
      await get().switchTab(existing.id)
      return
    }
    await stopStreaming()
    await get().persistActive()
    const summary = state.summaries.find((item) => item.id === sessionId)
    const record = await window.netty.sessions.load(sessionId).catch(() => null)
    if (!record && !summary) return
    const current = activeTab()
    const currentIsDraft =
      current &&
      useChatStore.getState().messages.length === 0 &&
      !state.summaries.some((item) => item.id === current.sessionId)
    const title = record?.title ?? summary?.title ?? 'Session'
    let tabs: SessionTab[]
    let tabId: string
    if (currentIsDraft && current) {
      tabId = current.id
      tabs = state.tabs.map((tab) =>
        tab.id === current.id ? { ...tab, sessionId, title } : tab
      )
    } else {
      tabId = uuid()
      tabs = [...state.tabs, { id: tabId, sessionId, title }]
    }
    set({ tabs, activeTabId: tabId })
    persistUi()
    useChatStore.getState().load(record?.messages ?? [], record?.totalUsage ?? null, record?.mode ?? defaultMode())
    useAppStore.getState().setCanvasPage('chat')
  },

  async deleteSession(sessionId) {
    const ui = await window.netty.sessions.delete(sessionId).catch(() => null)
    const state = get()
    const affected = state.tabs.filter((tab) => tab.sessionId === sessionId)
    let tabs = state.tabs.filter((tab) => tab.sessionId !== sessionId)
    let activeTabId = state.activeTabId
    if (activeTabId && affected.some((tab) => tab.id === activeTabId)) {
      if (tabs.length === 0) tabs = [draftTab()]
      activeTabId = ui?.tabs.find((tab) => tabs.some((item) => item.id === tab.id))?.id ?? tabs[0].id
    }
    set({ tabs, activeTabId })
    if (activeTabId !== state.activeTabId) {
      const next = tabs.find((tab) => tab.id === activeTabId)
      const record = next ? await window.netty.sessions.load(next.sessionId).catch(() => null) : null
      useChatStore.getState().load(record?.messages ?? [], record?.totalUsage ?? null, record?.mode ?? defaultMode())
    }
    persistUi()
    await get().refreshSummaries()
  },

  async renameSession(sessionId, title) {
    const summary = await window.netty.sessions.rename(sessionId, title).catch(() => null)
    if (!summary) return
    set((state) => ({
      tabs: state.tabs.map((tab) =>
        tab.sessionId === sessionId ? { ...tab, title: summary.title } : tab
      ),
      summaries: state.summaries.map((item) => (item.id === sessionId ? summary : item))
    }))
    persistUi()
  },

  async exportSession(sessionId, format) {
    const tab = get().tabs.find((item) => item.sessionId === sessionId)
    if (tab && tab.id === get().activeTabId) await get().persistActive()
    if (!tab && get().activeTabId) await get().persistActive()
    try {
      const result = await window.netty.sessions.export(sessionId, format)
      return result.saved ? (result.path ?? '') : ''
    } catch {
      return ''
    }
  },

  async setChatMode(mode) {
    useChatStore.getState().setMode(mode)
    if (useChatStore.getState().messages.length > 0) await get().persistActive()
  }
}))