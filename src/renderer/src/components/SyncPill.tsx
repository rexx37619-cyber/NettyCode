import { useEffect, useState } from 'react'
import type { SyncStateLabel, SyncStatus } from '@shared/types'

const STATE_CLASS: Record<SyncStateLabel, string> = {
  synced: 'ok',
  syncing: 'busy',
  offline: 'warn',
  reauth: 'warn',
  error: 'error',
  disabled: 'muted',
  guest: 'muted',
  rate_limited: 'warn',
  quota_full: 'error',
  update_required: 'warn'
}

function pillLabel(sync: SyncStatus, remainingMs: number | null): string {
  if (sync.state === 'rate_limited') {
    const remaining = remainingMs ?? sync.retryInMs ?? 0
    if (remaining > 0) return `Rate-limited · retrying in ${Math.max(1, Math.ceil(remaining / 1000))}s`
  }
  if (sync.state === 'quota_full') return 'Drive storage full'
  if (sync.state === 'update_required') return 'Update required (sync paused)'
  return sync.label
}

/**
 * Live sync status pill: green synced, pulsing syncing, amber offline/rate-limited/getting-updated,
 * terracotta re-auth, red error or Drive storage full. The rate-limit pill ticks its countdown.
 */
export function SyncPill({ sync, className = '' }: { sync: SyncStatus | null; className?: string }): React.JSX.Element | null {
  const [remainingMs, setRemainingMs] = useState<number | null>(null)

  useEffect(() => {
    if (!sync || sync.state !== 'rate_limited') {
      setRemainingMs(null)
      return
    }
    const initial = sync.retryInMs ?? 0
    const deadline = Date.now() + initial
    setRemainingMs(initial)
    const timer = window.setInterval(() => {
      const next = Math.max(0, deadline - Date.now())
      setRemainingMs(next)
      if (next <= 0) window.clearInterval(timer)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [sync?.state, sync?.retryInMs, sync?.label])

  if (!sync) return null
  const label = pillLabel(sync, remainingMs)
  return (
    <span
      className={`sync-pill ${STATE_CLASS[sync.state]} ${className}`}
      title={sync.error ?? label}
      role="status"
      aria-live="polite"
    >
      <span className="sync-dot" aria-hidden="true" />
      <span className="sync-pill-label">{label}</span>
    </span>
  )
}
