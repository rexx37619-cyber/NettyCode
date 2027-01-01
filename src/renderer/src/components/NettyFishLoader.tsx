import fishUrl from '../assets/netty-fish-transparent.png'
import { formatElapsed } from '@shared/elapsed'
import { useElapsed } from '../lib/useElapsed'

const PHASE_LABELS: Record<string, string> = {
  thinking: 'Thinking',
  reading: 'Reading workspace',
  tool: 'Calling tool',
  shell: 'Running shell',
  writing: 'Writing response',
  working: 'Working'
}

export interface NettyFishLoaderProps {
  /** Phase label shown beside the fish: Thinking…, Reading workspace…, Running shell…, etc. */
  status?: keyof typeof PHASE_LABELS | string
  size?: 'xs' | 'sm' | 'md'
  /** Hide the caption (e.g. sidebar indicator). */
  caption?: boolean
  /** Monotonic start of this turn — drives the live elapsed timer. */
  startedAt?: number | null
  /** True while the turn is streaming; false freezes the timer at `elapsedMs`. */
  active?: boolean
  /** Frozen duration once the turn ends. */
  elapsedMs?: number | null
  /** Hide the elapsed timer (tiny indicators). */
  showTimer?: boolean
  /** Adds the floating animation class; off for the settled end state. */
  animate?: boolean
}

/**
 * Floating pixel fish with a live elapsed timer.
 *
 * The fish keeps a single monotonic `startedAt` for the whole turn (it never
 * resets when the phase caption changes), so `Thinking… 4.2s` becomes
 * `Calling tool… 9.8s` without the counter jumping back to zero.
 */
export function NettyFishLoader({
  status = 'thinking',
  size = 'sm',
  caption = true,
  startedAt = null,
  active = false,
  elapsedMs = null,
  showTimer = true,
  animate = true
}: NettyFishLoaderProps): React.JSX.Element {
  const label = PHASE_LABELS[status] ?? status
  const elapsed = useElapsed(startedAt, active, elapsedMs)
  const showElapsed = showTimer && (active || typeof elapsedMs === 'number')
  return (
    <span
      className={`fish-loader fish-${size} ${animate && active ? 'fish-working' : 'fish-settled'}`}
      role="status"
      aria-live="polite"
      aria-label={`${label}…${showElapsed ? ` ${formatElapsed(elapsed)}` : ''}`}
    >
      <span className="fish-stage" aria-hidden="true">
        <img className="fish-img" src={fishUrl} alt="" draggable={false} />
        {animate && active && <span className="fish-bubble" />}
      </span>
      {caption && (
        <span className="fish-caption">
          {label}
          <span className="fish-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span>
        </span>
      )}
      {showElapsed && (
        <span className="fish-timer" aria-hidden="true">
          {formatElapsed(elapsed)}
        </span>
      )}
    </span>
  )
}
