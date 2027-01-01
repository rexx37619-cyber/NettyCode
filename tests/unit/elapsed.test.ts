import { describe, expect, it } from 'vitest'
import { formatElapsed, formatTurnDuration } from '../../src/shared/elapsed'

describe('formatElapsed', () => {
  it('formats sub-minute durations to one decimal', () => {
    expect(formatElapsed(0)).toBe('0.0s')
    expect(formatElapsed(300)).toBe('0.3s')
    expect(formatElapsed(4200)).toBe('4.2s')
    expect(formatElapsed(12400)).toBe('12.4s')
    expect(formatElapsed(59900)).toBe('59.9s')
  })

  it('switches to m ss at one minute with zero-padded seconds', () => {
    expect(formatElapsed(60000)).toBe('1m 00s')
    expect(formatElapsed(65000)).toBe('1m 05s')
    expect(formatElapsed(135000)).toBe('2m 15s')
    expect(formatElapsed(3661000)).toBe('61m 01s')
  })

  it('never renders negative or non-finite values', () => {
    expect(formatElapsed(-500)).toBe('0.0s')
    expect(formatElapsed(Number.NaN)).toBe('0.0s')
    expect(formatElapsed(Number.POSITIVE_INFINITY)).toBe('0.0s')
  })
})

describe('formatTurnDuration', () => {
  it('freezes the final duration for each turn outcome', () => {
    expect(formatTurnDuration(14300, 'done')).toBe('Worked for 14.3s')
    expect(formatTurnDuration(5100, 'stopped')).toBe('Stopped · 5.1s')
    expect(formatTurnDuration(1800, 'failed')).toBe('Failed · 1.8s')
  })

  it('defaults to the done label', () => {
    expect(formatTurnDuration(65000)).toBe('Worked for 1m 05s')
  })
})
