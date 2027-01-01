/** Elapsed-time formatting shared by the live timer, turn headers and the status bar. */

/** `4.2s` under a minute, then `1m 02s`. Tabular-friendly, never negative. */
export function formatElapsed(ms: number): string {
  const safe = Number.isFinite(ms) ? Math.max(0, ms) : 0
  const total = safe / 1000
  if (total < 60) return `${total.toFixed(1)}s`
  const minutes = Math.floor(total / 60)
  const seconds = Math.floor(total % 60)
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`
}

export type TurnOutcome = 'done' | 'stopped' | 'failed'

/** Frozen per-turn label: `Worked for 14.3s`, `Stopped · 5.1s`, `Failed · 1.8s`. */
export function formatTurnDuration(ms: number, outcome: TurnOutcome = 'done'): string {
  const value = formatElapsed(ms)
  if (outcome === 'stopped') return `Stopped · ${value}`
  if (outcome === 'failed') return `Failed · ${value}`
  return `Worked for ${value}`
}
