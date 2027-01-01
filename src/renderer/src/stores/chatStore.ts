import { create } from 'zustand'
import type {
  AppEvent,
  ApprovalChoice,
  ApprovalRequest,
  ChatErrorInfo,
  ChatMessage,
  ChatMode,
  TokenUsage,
  ToolCallRecord
} from '@shared/types'
import { formatProviderError } from '@shared/errors'
import { toRequestMessages } from '@shared/requestMessages'
import { useAppStore } from './appStore'
import { useWorkspaceStore } from './workspaceStore'

export interface ChatRouteInfo {
  turnId: string
  providerId: string
  providerName: string
  modelId: string
  viaFallback: boolean
}

/** One subtle inline notice pill; `detail` carries the inspectable real reason (failover). */
export interface ChatNotice {
  text: string
  kind?: 'failover' | 'info'
  detail?: string
}

interface ChatState {
  messages: ChatMessage[]
  activeStreamId: string | null
  starting: boolean
  streamingText: string
  streamingReasoning: string
  streamingTools: ToolCallRecord[]
  approvals: ApprovalRequest[]
  usage: TokenUsage | null
  /** Last provider round's usage (attached to the finished assistant turn for cache-hit display). */
  lastRoundUsage: TokenUsage | null
  route: ChatRouteInfo | null
  currentTurnId: string | null
  queuedSteer: string | null
  notices: ChatNotice[]
  error: string | null
  /** Structured error for the inline card (message, code, provider, model, hint). */
  lastError: ChatErrorInfo | null
  /** Dismiss the transient error toast without touching the inline turn card. */
  clearError(): void
  /** Monotonic start of the active turn — never reset by phase changes. */
  turnStartedAt: number | null
  /** Live elapsed milliseconds while streaming (updated by the timer components). */
  turnElapsedMs: number
  /** Conversation mode for the active session: Chat = conversational, Agent = full tool loop. */
  mode: ChatMode
  /** True once the user picked a mode by hand, so workspace changes stop auto-defaulting it. */
  modeExplicit: boolean
  setMode(mode: ChatMode, explicit?: boolean): void
  send(content: string, explicitMessage?: boolean): Promise<void>
  retryLast(): Promise<void>
  steer(text: string): Promise<void>
  rewindTo(messageId: string): void
  cancel(): Promise<void>
  respondApproval(approvalId: string, choice: ApprovalChoice, selectedHunks?: number[]): Promise<void>
  load(messages: ChatMessage[], usage?: TokenUsage | null, mode?: ChatMode): void
  reset(): void
}

const id = (): string => crypto.randomUUID()
const now = (): string => new Date().toISOString()

let earlyEvents: AppEvent[] = []

/** Guard against a single submit being delivered twice (double Enter / double click). */
let lastSubmit: { text: string; at: number } | null = null
const SUBMIT_WINDOW_MS = 400

function addUsage(current: TokenUsage | null, next: TokenUsage): TokenUsage {
  if (!current) return next
  return {
    promptTokens: current.promptTokens + next.promptTokens,
    completionTokens: current.completionTokens + next.completionTokens,
    reasoningTokens: (current.reasoningTokens ?? 0) + (next.reasoningTokens ?? 0) || undefined,
    cachedTokens: (current.cachedTokens ?? 0) + (next.cachedTokens ?? 0) || undefined,
    totalTokens: current.totalTokens + next.totalTokens
  }
}

/** The user message that produced a failed assistant turn, for Retry. */
function lastUserText(messages: ChatMessage[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') return messages[index].content
  }
  return null
}

export const useChatStore = create<ChatState>((set, get) => ({
  messages: [],
  activeStreamId: null,
  starting: false,
  streamingText: '',
  streamingReasoning: '',
  streamingTools: [],
  approvals: [],
  usage: null,
  lastRoundUsage: null,
  route: null,
  currentTurnId: null,
  queuedSteer: null,
  notices: [],
  error: null,
  lastError: null,
  turnStartedAt: null,
  turnElapsedMs: 0,
  mode: 'chat',
  modeExplicit: false,

  setMode(mode, explicit = true) {
    set({ mode, modeExplicit: explicit })
  },

  clearError() {
    set({ error: null })
  },

  async send(content) {
    const state = get()
    const text = content.trim()
    if (!text || state.activeStreamId || state.starting) return
    // A rapid identical resubmit (Enter twice, click + Enter) must not append twice.
    const stamp = Date.now()
    if (lastSubmit && lastSubmit.text === text && stamp - lastSubmit.at < SUBMIT_WINDOW_MS) return
    lastSubmit = { text, at: stamp }

    // A previous failure is cleared once the user retries, but the error card
    // on the old turn stays in the thread.
    const user: ChatMessage = { id: id(), role: 'user', content: text, createdAt: now() }
    const messages = [...state.messages, user]
    earlyEvents = []
    set({
      messages,
      error: null,
      lastError: null,
      starting: true,
      streamingText: '',
      streamingReasoning: '',
      streamingTools: [],
      approvals: [],
      usage: null,
      lastRoundUsage: null,
      route: null,
      currentTurnId: null,
      queuedSteer: null,
      notices: [],
      turnStartedAt: Date.now(),
      turnElapsedMs: 0
    })
    try {
      const settings = useAppStore.getState().settings
      const pins = useWorkspaceStore.getState().pins
      // UI-only fields (elapsedMs, outcome, error, …) and error-card-only turns
      // never cross the IPC boundary: chat:start validates the strict LLM shape.
      const result = await window.netty.chat.start({
        messages: toRequestMessages(messages),
        providerId: settings?.providerId,
        modelId: settings?.modelId,
        reasoningLevel: settings?.reasoningLevel,
        pins,
        mode: state.mode
      })
      const buffered = earlyEvents
      earlyEvents = []
      set({ activeStreamId: result.streamId, starting: false })
      for (const event of buffered) handleChatEvent(event)
    } catch (error) {
      const settings = useAppStore.getState().settings
      const info = formatProviderError(error, {
        providerId: settings?.providerId,
        modelId: settings?.modelId
      })
      const startedAt = get().turnStartedAt ?? stamp
      const elapsedMs = Math.max(0, Date.now() - startedAt)
      const failed: ChatMessage = {
        id: id(),
        role: 'assistant',
        content: '',
        createdAt: now(),
        elapsedMs,
        outcome: 'failed',
        error: {
          message: info.message,
          detail: info.summary,
          code: info.code,
          status: info.status,
          providerId: info.providerId,
          modelId: info.modelId,
          hint: info.hint,
          elapsedMs
        }
      }
      set({
        messages: [...get().messages, failed],
        starting: false,
        activeStreamId: null,
        turnStartedAt: null,
        turnElapsedMs: elapsedMs,
        error: info.message,
        lastError: failed.error ?? null
      })
    }
  },

  async retryLast() {
    const state = get()
    if (state.activeStreamId || state.starting) return
    const text = lastUserText(state.messages)
    if (!text) return
    // Remove the failed turn (error-card-only or partial) and the user message
    // that produced it, then let send() re-append the user turn through the
    // sanitized toRequestMessages path — no duplicate user bubble, no stale card.
    const next = [...state.messages]
    while (next.length && next[next.length - 1].role === 'assistant' && next[next.length - 1].outcome === 'failed') {
      next.pop()
    }
    if (next.length && next[next.length - 1].role === 'user' && next[next.length - 1].content === text) {
      next.pop()
    }
    set({ messages: next, error: null, lastError: null })
    lastSubmit = null
    await get().send(text)
  },

  async steer(text) {
    const clean = text.trim()
    const streamId = get().activeStreamId
    if (!clean || !streamId) return
    set({ queuedSteer: clean })
    try {
      await window.netty.chat.steer(streamId, clean)
    } catch (error) {
      const settings = useAppStore.getState().settings
      set({
        queuedSteer: null,
        error: formatProviderError(error, { providerId: settings?.providerId, modelId: settings?.modelId }).message
      })
    }
  },

  rewindTo(messageId) {
    const messages = get().messages
    const index = messages.findIndex((message) => message.id === messageId)
    if (index < 0) return
    const start = index > 0 && messages[index - 1].role === 'user' ? index - 1 : index
    set({ messages: messages.slice(0, start), usage: null, error: null, lastError: null })
  },

  async cancel() {
    const streamId = get().activeStreamId
    if (streamId) await window.netty.chat.abort(streamId)
  },

  async respondApproval(approvalId, choice, selectedHunks) {
    set({ approvals: get().approvals.filter((item) => item.approvalId !== approvalId) })
    await window.netty.agent.respond({ approvalId, choice, selectedHunks })
  },

  load(messages, usage = null, mode) {
    earlyEvents = []
    lastSubmit = null
    set({
      messages,
      mode: mode ?? (useWorkspaceStore.getState().info ? 'agent' : 'chat'),
      modeExplicit: false,
      activeStreamId: null,
      starting: false,
      streamingText: '',
      streamingReasoning: '',
      streamingTools: [],
      approvals: [],
      usage,
      lastRoundUsage: null,
      route: null,
      currentTurnId: null,
      queuedSteer: null,
      notices: [],
      error: null,
      lastError: null,
      turnStartedAt: null,
      turnElapsedMs: 0
    })
  },

  reset() {
    earlyEvents = []
    lastSubmit = null
    set({
      messages: [],
      mode: useWorkspaceStore.getState().info ? 'agent' : 'chat',
      modeExplicit: false,
      activeStreamId: null,
      starting: false,
      streamingText: '',
      streamingReasoning: '',
      streamingTools: [],
      approvals: [],
      usage: null,
      lastRoundUsage: null,
      route: null,
      currentTurnId: null,
      queuedSteer: null,
      notices: [],
      error: null,
      lastError: null,
      turnStartedAt: null,
      turnElapsedMs: 0
    })
  }
}))

function elapsedSince(startedAt: number | null): number {
  if (startedAt === null) return 0
  return Math.max(0, Date.now() - startedAt)
}

export function handleChatEvent(event: AppEvent): void {
  if (event.type === 'terminal:data' || event.type === 'terminal:exit') return
  const state = useChatStore.getState()
  if (!state.activeStreamId) {
    if (state.starting) earlyEvents.push(event)
    return
  }
  if (!('streamId' in event) || event.streamId !== state.activeStreamId) return

  switch (event.type) {
    case 'chat:text-delta':
      useChatStore.setState({ streamingText: state.streamingText + event.text })
      break
    case 'chat:reasoning-delta':
      useChatStore.setState({ streamingReasoning: state.streamingReasoning + event.text })
      break
    case 'chat:usage':
      useChatStore.setState({ usage: addUsage(state.usage, event.usage), lastRoundUsage: event.usage })
      break
    case 'chat:route':
      useChatStore.setState({
        route: {
          turnId: event.turnId,
          providerId: event.providerId,
          providerName: event.providerName,
          modelId: event.modelId,
          viaFallback: event.viaFallback
        },
        currentTurnId: event.turnId
      })
      break
    case 'chat:notice':
      useChatStore.setState({
        notices: [
          ...state.notices,
          {
            text: event.text,
            ...(event.kind ? { kind: event.kind } : {}),
            ...(event.detail ? { detail: event.detail } : {})
          }
        ]
      })
      break
    case 'chat:steer-applied':
      useChatStore.setState({
        queuedSteer: null,
        notices: [...state.notices, { text: `Steering applied: ${event.text}` }]
      })
      break
    case 'chat:tool-call':
      useChatStore.setState({ streamingTools: [...state.streamingTools, event.tool] })
      break
    case 'chat:tool-update':
      useChatStore.setState({
        streamingTools: state.streamingTools.map((tool) =>
          tool.id === event.toolCallId ? { ...tool, ...event.patch } : tool
        )
      })
      break
    case 'agent:approval-request':
      useChatStore.setState({
        approvals: [...state.approvals, event.approval],
        streamingTools: state.streamingTools.map((tool) =>
          tool.id === event.approval.toolCallId ? { ...tool, status: 'awaiting-approval' } : tool
        )
      })
      break
    case 'agent:approval-resolved':
      useChatStore.setState({
        approvals: state.approvals.filter((item) => item.approvalId !== event.approvalId),
        streamingTools: state.streamingTools.map((tool) =>
          tool.status === 'awaiting-approval' && event.choice === 'deny'
            ? { ...tool, status: 'denied' }
            : tool
        )
      })
      break
    case 'chat:done':
    case 'chat:cancelled': {
      const content = state.streamingText
      const reasoning = state.streamingReasoning
      const toolCalls = state.streamingTools
      const elapsedMs = elapsedSince(state.turnStartedAt)
      const outcome = event.type === 'chat:cancelled' ? 'stopped' : 'done'
      if (content || reasoning || toolCalls.length) {
        const message: ChatMessage = {
          id: id(),
          role: 'assistant',
          content,
          reasoning,
          reasoningDetails:
            event.type === 'chat:done' ? event.reasoningDetails : undefined,
          toolCalls: toolCalls.length ? toolCalls : undefined,
          turnId: state.currentTurnId ?? undefined,
          createdAt: now(),
          elapsedMs,
          outcome,
          // Per-turn token accounting incl. provider-reported cached prompt tokens.
          ...(state.lastRoundUsage ? { usage: state.lastRoundUsage } : {})
        }
        useChatStore.setState({
          messages: [...state.messages, message],
          lastRoundUsage: null,
          activeStreamId: null,
          starting: false,
          streamingText: '',
          streamingReasoning: '',
          streamingTools: [],
          approvals: [],
          currentTurnId: null,
          queuedSteer: null,
          turnStartedAt: null,
          turnElapsedMs: elapsedMs,
          error:
            event.type === 'chat:cancelled' && !content && !reasoning && !toolCalls.length
              ? 'Response cancelled.'
              : null
        })
      } else {
        useChatStore.setState({
          lastRoundUsage: null,
          activeStreamId: null,
          starting: false,
          approvals: [],
          turnStartedAt: null,
          turnElapsedMs: elapsedMs,
          error: event.type === 'chat:cancelled' ? 'Response cancelled.' : null
        })
      }
      break
    }
    case 'chat:error': {
      const elapsedMs = elapsedSince(state.turnStartedAt)
      const info: ChatErrorInfo = {
        message: event.message,
        detail: event.detail,
        code: event.code,
        status: event.status,
        providerId: event.providerId,
        modelId: event.modelId,
        hint: event.hint,
        elapsedMs
      }
      const content = state.streamingText
      const reasoning = state.streamingReasoning
      const toolCalls = state.streamingTools
      // Keep the failed turn in the thread with its error card, so the reason
      // survives after the transient toast is gone.
      const failed: ChatMessage = {
        id: id(),
        role: 'assistant',
        content,
        reasoning: reasoning || undefined,
        toolCalls: toolCalls.length ? toolCalls : undefined,
        turnId: state.currentTurnId ?? undefined,
        createdAt: now(),
        elapsedMs,
        outcome: 'failed',
        error: info,
        ...(state.lastRoundUsage ? { usage: state.lastRoundUsage } : {})
      }
      useChatStore.setState({
        messages: [...state.messages, failed],
        lastRoundUsage: null,
        error: event.message,
        lastError: info,
        activeStreamId: null,
        starting: false,
        streamingText: '',
        streamingReasoning: '',
        streamingTools: [],
        approvals: [],
        currentTurnId: null,
        queuedSteer: null,
        turnStartedAt: null,
        turnElapsedMs: elapsedMs
      })
      break
    }
    default:
      break
  }
}
