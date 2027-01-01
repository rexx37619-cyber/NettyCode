import { useEffect, useState } from 'react'

/**
 * Monotonic elapsed time for one active turn.
 *
 * `startedAt` is set once when the stream begins and never reset by phase
 * changes (Thinking… → Calling tool… → Writing response…). The interval only
 * runs while `active`, and the cleanup returns a plain function so React never
 * mistakes a returned Promise for a destructor ("destroy is not a function").
 */
export function useElapsed(startedAt: number | null, active: boolean, frozenMs?: number | null): number {
  const [tick, setTick] = useState(() => Date.now())

  useEffect(() => {
    if (!active || startedAt === null) return
    const id = window.setInterval(() => {
      setTick(Date.now())
    }, 100)
    return () => {
      window.clearInterval(id)
    }
  }, [active, startedAt])

  if (typeof frozenMs === 'number') return Math.max(0, frozenMs)
  if (startedAt === null) return 0
  return Math.max(0, (active ? tick : Date.now()) - startedAt)
}
