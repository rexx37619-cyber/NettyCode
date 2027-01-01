// @vitest-environment jsdom
import { createElement, useEffect, useState } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NettyFishLoader } from '../../src/renderer/src/components/NettyFishLoader'
import { useElapsed } from '../../src/renderer/src/lib/useElapsed'

const originalConsoleError = console.error
let consoleErrors: string[] = []

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-31T12:00:00.000Z'))
  consoleErrors = []
  console.error = (...args: unknown[]) => {
    consoleErrors.push(args.map((arg) => String(arg)).join(' '))
  }
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  console.error = originalConsoleError
})

describe('NettyFishLoader working state', () => {
  it('floats (fish-working class), shows the bubble and counts the live timer', () => {
    const startedAt = Date.now()
    const { container, rerender } = render(
      createElement(NettyFishLoader, { status: 'thinking', active: true, startedAt })
    )
    expect(container.querySelector('.fish-working')).not.toBeNull()
    expect(container.querySelector('.fish-bubble')).not.toBeNull()
    expect(container.querySelector('.fish-img')).not.toBeNull()
    expect(container.textContent).toContain('Thinking')
    expect(container.querySelector('.fish-timer')?.textContent).toBe('0.0s')

    act(() => {
      vi.advanceTimersByTime(4200)
    })
    expect(container.querySelector('.fish-timer')?.textContent).toBe('4.2s')

    // Phase caption changes do not reset the timer: the startedAt is monotonic.
    rerender(createElement(NettyFishLoader, { status: 'tool', active: true, startedAt }))
    expect(container.textContent).toContain('Calling tool')
    expect(container.querySelector('.fish-timer')?.textContent).toBe('4.2s')

    act(() => {
      vi.advanceTimersByTime(1000)
    })
    expect(container.querySelector('.fish-timer')?.textContent).toBe('5.2s')
  })

  it('keeps ticking past one minute using the m ss format', () => {
    const startedAt = Date.now()
    const { container } = render(
      createElement(NettyFishLoader, { status: 'writing', active: true, startedAt })
    )
    act(() => {
      vi.advanceTimersByTime(65000)
    })
    expect(container.querySelector('.fish-timer')?.textContent).toBe('1m 05s')
  })
})

describe('NettyFishLoader settled state', () => {
  it('stops floating, drops the bubble and freezes the final duration', () => {
    const startedAt = Date.now()
    const { container, rerender } = render(
      createElement(NettyFishLoader, { status: 'writing', active: true, startedAt })
    )
    act(() => {
      vi.advanceTimersByTime(14300)
    })
    rerender(createElement(NettyFishLoader, { status: 'writing', active: false, startedAt, elapsedMs: 14300 }))

    expect(container.querySelector('.fish-settled')).not.toBeNull()
    expect(container.querySelector('.fish-working')).toBeNull()
    expect(container.querySelector('.fish-bubble')).toBeNull()
    expect(container.querySelector('.fish-timer')?.textContent).toBe('14.3s')

    // Frozen: further time passing does not move the timer.
    act(() => {
      vi.advanceTimersByTime(5000)
    })
    expect(container.querySelector('.fish-timer')?.textContent).toBe('14.3s')
  })

  it('hides the timer on mini indicators when showTimer is false', () => {
    const { container } = render(
      createElement(NettyFishLoader, { status: 'working', size: 'xs', caption: false, active: true, startedAt: Date.now(), showTimer: false })
    )
    expect(container.querySelector('.fish-timer')).toBeNull()
    expect(container.querySelector('.fish-working')).not.toBeNull()
  })
})

describe('timer cleanup safety', () => {
  it('unmounts a ticking loader without cleanup errors and clears the interval', () => {
    const clearSpy = vi.spyOn(window, 'clearInterval')
    const { unmount } = render(
      createElement(NettyFishLoader, { status: 'thinking', active: true, startedAt: Date.now() })
    )
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(() => {
      act(() => {
        unmount()
      })
    }).not.toThrow()
    expect(clearSpy).toHaveBeenCalled()
    expect(consoleErrors.filter((line) => line.includes('not a function'))).toEqual([])
    clearSpy.mockRestore()
  })

  it('useElapsed returns a real cleanup function (never a Promise) and stops on unmount', () => {
    const startedAt = Date.now()
    function Probe(): React.JSX.Element {
      const value = useElapsed(startedAt, true)
      return createElement('span', { 'data-testid': 'probe' }, String(value))
    }
    const { getByTestId, unmount } = render(createElement(Probe))
    act(() => {
      vi.advanceTimersByTime(2500)
    })
    expect(getByTestId('probe').textContent).toBe('2500')
    expect(() => {
      act(() => {
        unmount()
      })
    }).not.toThrow()
    expect(consoleErrors.filter((line) => line.includes('destroy is not a function'))).toEqual([])
  })

  it('does not start an interval when idle', () => {
    const setSpy = vi.spyOn(window, 'setInterval')
    const { unmount } = render(createElement(NettyFishLoader, { status: 'thinking', active: false }))
    expect(setSpy).not.toHaveBeenCalled()
    act(() => {
      unmount()
    })
    setSpy.mockRestore()
  })
})

/** Keeps the `useState` import used when React is compiled with the automatic runtime. */
void useState
void useEffect
