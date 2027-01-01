import { AlertTriangle, Check, ChevronDown, Copy, RotateCcw, Server } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ChatErrorInfo, ChatMessage } from '@shared/types'
import { formatElapsed, formatTurnDuration } from '@shared/elapsed'
import { describeCacheHit, formatCacheHit } from '@shared/usage'
import { ApprovalGate } from '../features/approvals/ApprovalGate'
import { ToolCallCard } from '../features/chat/ToolCallCard'
import { useAppStore } from '../stores/appStore'
import { useChatStore } from '../stores/chatStore'
import { useSessionStore } from '../stores/sessionStore'
import { BrandEmblem } from './BrandEmblem'
import { scrollIntoViewSafely } from '../lib/scroll'
import { MarkdownContent } from './MarkdownContent'
import { NettyFishLoader } from './NettyFishLoader'

function Reasoning({ text, streaming }: { text: string; streaming?: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(Boolean(streaming))
  useEffect(() => {
    setOpen(Boolean(streaming))
  }, [streaming])
  return (
    <div className="reasoning-block">
      <button onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronDown className={open ? 'rotated' : ''} />
        <span>{streaming ? 'Thinking…' : 'Thinking'}</span>
        <small>{streaming ? 'reasoning in progress' : 'summarized reasoning'}</small>
      </button>
      <div className={`collapsible ${open ? 'open' : ''}`}>
        <div className="collapsible-inner">
          <div className="reasoning-content">{text}</div>
        </div>
      </div>
    </div>
  )
}

const FILE_TOOLS = ['write_file', 'apply_diff', 'edit_file']

/** Per-turn checkpoints: restore code, conversation, or both to before this assistant turn. */
function RewindMenu({ messageId, turnId }: { messageId: string; turnId: string }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const rewind = async (mode: 'code' | 'conversation' | 'both'): Promise<void> => {
    setBusy(true)
    try {
      const result = await window.netty.checkpoints.rewind({ turnId, mode })
      if (mode !== 'code') useChatStore.getState().rewindTo(messageId)
      await useSessionStore.getState().persistActive()
      useAppStore
        .getState()
        .showToast(
          mode === 'conversation'
            ? 'Conversation rewound to before this turn.'
            : `Rewind complete — restored ${result.restored.length} file${result.restored.length === 1 ? '' : 's'}${result.missing ? `, ${result.missing} skipped` : ''}${mode === 'both' ? ' + conversation' : ''}.`
        )
    } catch (error) {
      useAppStore
        .getState()
        .showToast(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
      setOpen(false)
    }
  }
  return (
    <div className="rewind-wrap">
      <button
        className="message-action"
        aria-label="Rewind this turn"
        title="Rewind — restore files and/or conversation to before this turn"
        disabled={busy}
        onClick={() => setOpen(!open)}
      >
        <RotateCcw />
      </button>
      {open && (
        <div className="rewind-menu" role="menu">
          <button role="menuitem" onClick={() => void rewind('code')}>Code only</button>
          <button role="menuitem" onClick={() => void rewind('conversation')}>Conversation only</button>
          <button role="menuitem" onClick={() => void rewind('both')}>Both (code + conversation)</button>
        </div>
      )}
    </div>
  )
}

function CopyButton({ text }: { text: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  return (
    <button
      className="message-action"
      aria-label="Copy message"
      title={copied ? 'Copied' : 'Copy message'}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1200)
        })
      }}
    >
      {copied ? <Check /> : <Copy />}
    </button>
  )
}

/**
 * Inline failure card on the assistant turn: exact extracted reason, the code /
 * status when the provider supplied one, the model that failed, the frozen
 * duration, and the two recovery actions. The transient toast is no longer the
 * only place a failure is visible.
 */
/** Quota/credit failures cannot be fixed by retrying the same provider: offer a provider switch first. */
function isQuotaError(error: ChatErrorInfo): boolean {
  const code = (error.code ?? '').toLowerCase()
  const text = `${code} ${error.message ?? ''}`.toLowerCase()
  return (
    code === 'insufficient_funds' ||
    /insufficient[_ ]funds|insufficient[_ ](credits?|balance)|credit(s)? (left|exhausted|balance)|out of credits|quota|billing|payment required/.test(text)
  )
}

function TurnErrorCard({ error }: { error: ChatErrorInfo }): React.JSX.Element {
  const retryLast = useChatStore((state) => state.retryLast)
  const busy = useChatStore((state) => Boolean(state.activeStreamId) || state.starting)
  const openSettings = useAppStore((state) => state.openSettings)
  const [copied, setCopied] = useState(false)
  const model = error.modelId?.split('/').pop() ?? error.modelId
  const quotaIssue = isQuotaError(error)
  const chips: string[] = []
  if (error.providerId) chips.push(error.providerId)
  if (model) chips.push(model)
  if (error.code) chips.push(error.code)
  if (typeof error.status === 'number') chips.push(`HTTP ${error.status}`)
  const failedLabel = typeof error.elapsedMs === 'number' ? formatTurnDuration(error.elapsedMs, 'failed') : undefined

  // Every part renders exactly once: body line = clean message only (no [code],
  // no provider/model, no hint), then a metadata chip row, then the muted hint.
  return (
    <div className="turn-error-card" role="alert">
      <p className="turn-error-message">{error.message}</p>
      {(chips.length > 0 || failedLabel) && (
        <div className="turn-error-chips">
          <AlertTriangle aria-hidden="true" className="turn-error-icon" />
          {chips.map((chip) => (
            <span key={chip} className={`turn-error-chip${chip === error.code ? ' turn-error-chip-code' : ''}`}>
              {chip}
            </span>
          ))}
          {failedLabel && (
            <span className="turn-error-chip turn-error-elapsed turn-elapsed">{failedLabel}</span>
          )}
        </div>
      )}
      {error.hint && <p className="turn-error-hint">{error.hint}</p>}
      <div className="turn-error-actions">
        {quotaIssue && (
          <button
            className="turn-error-primary turn-error-provider"
            onClick={() => openSettings(true, 'providers')}
            title="Open Settings → Providers to switch provider"
          >
            <Server /> Switch provider
          </button>
        )}
        <button
          className="turn-error-switch"
          onClick={() => window.dispatchEvent(new CustomEvent('netty:open-model-picker'))}
          title="Choose a different model"
        >
          Switch model
        </button>
        <button className={`turn-error-retry${quotaIssue ? ' secondary' : ''}`} disabled={busy} onClick={() => void retryLast()}>
          <RotateCcw /> Retry
        </button>
        <button
          className="message-action"
          aria-label="Copy error details"
          title={copied ? 'Copied' : 'Copy error details'}
          onClick={() => {
            void navigator.clipboard
              ?.writeText([error.message, chips.join(' · '), failedLabel, error.hint].filter(Boolean).join('\n'))
              .then(() => {
                setCopied(true)
                window.setTimeout(() => setCopied(false), 1200)
              })
          }}
        >
          {copied ? <Check /> : <Copy />}
        </button>
      </div>
    </div>
  )
}

/** Frozen per-turn duration label (+ subtle cache-hit ratio) shown in the assistant turn header. */
function TurnDuration({ message }: { message: ChatMessage }): React.JSX.Element | null {
  if (typeof message.elapsedMs !== 'number') return null
  const outcome = message.outcome ?? (message.error ? 'failed' : 'done')
  const cache = formatCacheHit(message.usage)
  return (
    <>
      <span className={`turn-elapsed turn-elapsed-${outcome}`} title="Elapsed time for this turn">
        {formatTurnDuration(message.elapsedMs, outcome)}
      </span>
      {cache && (
        <span className="turn-cache" title={describeCacheHit(message.usage) ?? 'Prompt cache hits reported by the provider'}>
          · {cache}
        </span>
      )}
    </>
  )
}

export function ChatThread(): React.JSX.Element {
  const {
    messages,
    streamingText,
    streamingReasoning,
    streamingTools,
    activeStreamId,
    starting,
    usage,
    route,
    notices,
    turnStartedAt
  } = useChatStore()
  const showReasoning = useAppStore((state) => state.settings?.showReasoning ?? true)
  const density = useAppStore((state) => state.settings?.viewDensity ?? 'normal')
  const showThinking = showReasoning && density !== 'summary'
  const activeTool = [...streamingTools]
    .reverse()
    .find((tool) => tool.status === 'running' || tool.status === 'awaiting-approval' || tool.status === 'approved')
  const phase = activeTool
    ? activeTool.name === 'run_shell_command'
      ? 'shell'
      : ['read_file', 'list_dir', 'glob_search', 'grep_search'].includes(activeTool.name)
        ? 'reading'
        : 'tool'
    : streamingText
      ? 'writing'
      : 'thinking'
  const bottom = useRef<HTMLDivElement>(null)
  const streaming = Boolean(activeStreamId) || starting

  useEffect(() => {
    // Braces matter: scrollIntoView({ behavior: 'smooth' }) returns a Promise in
    // current Chromium/Electron. Returning it implicitly made React call it as the
    // effect cleanup on the next reply → "destroy is not a function".
    scrollIntoViewSafely(bottom.current, { behavior: 'smooth' })
  }, [messages, streamingText, streamingReasoning, streamingTools, starting])

  return (
    <div className="thread">
      {messages.map((message) => (
        <article key={message.id} className={`message ${message.role} ${message.error ? 'message-failed' : ''}`}>
          {message.role === 'assistant' && (
            <div className="message-label">
              <BrandEmblem size={14} />
              <span>Netty</span>
              <TurnDuration message={message} />
            </div>
          )}
          {showThinking && message.reasoning && <Reasoning text={message.reasoning} />}
          {message.toolCalls && message.toolCalls.length > 0 &&
            (density === 'summary' ? (
              <div className="tool-summary-line">
                {message.toolCalls.length} tool call{message.toolCalls.length === 1 ? '' : 's'} ·{' '}
                {message.toolCalls.filter((tool) => tool.status === 'done').length} completed
              </div>
            ) : (
              <div className="tool-list">
                {message.toolCalls.map((tool) => (
                  <ToolCallCard key={tool.id} tool={tool} defaultOpen={density === 'verbose'} />
                ))}
              </div>
            ))}
          {message.content && <MarkdownContent text={message.content} />}
          {message.error && <TurnErrorCard error={message.error} />}
          {message.role === 'assistant' && (
            <div className="message-actions">
              <CopyButton text={message.content} />
              {message.turnId &&
                message.toolCalls?.some((tool) => FILE_TOOLS.includes(tool.name) && tool.status === 'done') && (
                  <RewindMenu messageId={message.id} turnId={message.turnId} />
                )}
            </div>
          )}
        </article>
      ))}
      {(streaming || streamingText || streamingReasoning || streamingTools.length > 0) && (
        <article className="message assistant streaming">
          <div className="message-label">
            <BrandEmblem size={14} />
            <span>Netty</span>
          </div>
          {showThinking && streamingReasoning && <Reasoning text={streamingReasoning} streaming />}
          {streamingTools.length > 0 &&
            (density === 'summary' ? (
              <div className="tool-summary-line">
                {streamingTools.length} tool call{streamingTools.length === 1 ? '' : 's'} in progress
              </div>
            ) : (
              <div className="tool-list">
                {streamingTools.map((tool) => (
                  <ToolCallCard key={tool.id} tool={tool} defaultOpen={density === 'verbose'} />
                ))}
              </div>
            ))}
          {streamingText && (
            <div className="message-content">
              <MarkdownContent text={streamingText} />
              <span className="stream-caret" />
            </div>
          )}
          {streaming && (
            <div className="turn-fish fish-enter">
              <NettyFishLoader
                status={phase}
                size="sm"
                caption={!(streamingText || streamingTools.length > 0)}
                startedAt={turnStartedAt}
                active
              />
            </div>
          )}
        </article>
      )}
      <ApprovalGate />
      {notices.map((notice, index) => (
        <div
          key={index}
          className={`thread-notice${notice.kind === 'failover' ? ' thread-notice-failover' : ''}`}
          role="status"
          title={notice.detail ?? undefined}
        >
          <span>{notice.text}</span>
          {notice.detail && <span className="thread-notice-detail">{notice.detail}</span>}
        </div>
      ))}
      {usage && (
        <div className="usage-line">
          {usage.totalTokens.toLocaleString()} tokens · {usage.promptTokens.toLocaleString()} input ·{' '}
          {usage.completionTokens.toLocaleString()} output
          {formatCacheHit(usage) && (
            <>
              {' '}
              ·{' '}
              <span className="usage-cache" title={describeCacheHit(usage)}>
                {formatCacheHit(usage)}
              </span>
            </>
          )}
          {route && (
            <>
              {' '}
              · answered by {route.providerName}
              {route.viaFallback ? ' (fallback)' : ''}
            </>
          )}
        </div>
      )}
      <div ref={bottom} />
    </div>
  )
}

/** Exported for tests: the elapsed formatter the turn header uses. */
export { formatElapsed }
