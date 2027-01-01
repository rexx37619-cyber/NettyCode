// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatThread } from '../../src/renderer/src/components/ChatThread'
import { handleChatEvent, useChatStore } from '../../src/renderer/src/stores/chatStore'

/**
 * Regression test for the ChatThread "destroy is not a function" crash.
 *
 * Electron 45 ships a Chromium where Element.scrollIntoView({ behavior: 'smooth' })
 * returns a Promise. ChatThread's auto-scroll effect used to return that call
 * implicitly from an arrow shorthand, so React stored the Promise as the effect's
 * cleanup and tried to call it on the next reply (messages change) → crash.
 */

let startCalls = 0
let scrollCalls = 0
let consoleErrors: string[] = []
const originalConsoleError = console.error

beforeEach(() => {
  startCalls = 0
  scrollCalls = 0
  consoleErrors = []
  console.error = (...args: unknown[]) => {
    consoleErrors.push(args.map((arg) => String(arg)).join(' '))
  }

  // Simulate the Chromium behaviour: smooth scrolling resolves asynchronously.
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: () => {
      scrollCalls += 1
      return Promise.resolve()
    }
  })

  Object.defineProperty(window, 'netty', {
    configurable: true,
    writable: true,
    value: {
      chat: {
        start: vi.fn(async () => {
          startCalls += 1
          return { streamId: `stream-${startCalls}` }
        }),
        abort: vi.fn(async () => undefined),
        steer: vi.fn(async () => undefined),
        onEvent: () => () => undefined
      },
      agent: { respond: vi.fn(async () => undefined) },
      checkpoints: { rewind: vi.fn(async () => ({ restored: [], removed: 0, missing: 0 })) }
    }
  })

  useChatStore.getState().reset()
})

afterEach(() => {
  cleanup()
  console.error = originalConsoleError
})

describe('ChatThread reply + unmount regression', () => {
  it('mounts, renders two consecutive replies with streaming updates, and unmounts without cleanup errors', async () => {
    const { container, unmount } = render(createElement(ChatThread))
    expect(container.querySelector('.thread')).not.toBeNull()

    for (const round of [1, 2]) {
      // User reply #round: store appends the user message and opens the stream.
      await act(async () => {
        await useChatStore.getState().send(`Question ${round}`)
      })
      const streamId = useChatStore.getState().activeStreamId
      expect(streamId).toBe(`stream-${round}`)

      // Route + streaming deltas: each state change re-runs ChatThread's auto-scroll effect.
      act(() => {
        handleChatEvent({
          type: 'chat:route',
          streamId: streamId!,
          turnId: `turn-${round}`,
          providerId: 'tokenrouter',
          providerName: 'TokenRouter',
          modelId: 'deepseek/deepseek-v4.1-flash-1214-free',
          viaFallback: false
        })
        handleChatEvent({ type: 'chat:text-delta', streamId: streamId!, text: `Answer ${round} ` })
        handleChatEvent({ type: 'chat:text-delta', streamId: streamId!, text: 'streaming…' })
      })
      expect(useChatStore.getState().streamingText).toBe(`Answer ${round} streaming…`)
      expect(container.textContent).toContain(`Answer ${round} streaming…`)

      // Assistant reply finishes: the streaming message moves into messages (another effect re-run).
      act(() => {
        handleChatEvent({ type: 'chat:done', streamId: streamId!, finishReason: 'stop' })
      })
      expect(useChatStore.getState().messages.filter((message) => message.role === 'assistant')).toHaveLength(round)
      expect(useChatStore.getState().activeStreamId).toBeNull()
    }

    expect(container.textContent).toContain('Question 1')
    expect(container.textContent).toContain('Question 2')
    expect(container.textContent).toContain('Answer 1 streaming…')
    expect(container.textContent).toContain('Answer 2 streaming…')
    // The auto-scroll effect really ran against elements whose scrollIntoView returns a Promise.
    expect(scrollCalls).toBeGreaterThan(0)

    // Unmount runs every effect cleanup — this is where the Promise cleanup used to throw.
    expect(() => {
      act(() => {
        unmount()
      })
    }).not.toThrow()

    const cleanupErrors = consoleErrors.filter(
      (line) => line.includes('destroy is not a function') || line.includes('not a function')
    )
    expect(cleanupErrors).toEqual([])
  })

  it('keeps scrollIntoViewSafely from ever returning the scroll promise', async () => {
    const { scrollIntoViewSafely } = await import('../../src/renderer/src/lib/scroll')
    const target = document.createElement('div')
    expect(() => scrollIntoViewSafely(target, { behavior: 'smooth' })).not.toThrow()
    // The helper returns undefined (never a Promise that React could mistake for a cleanup).
    expect(scrollIntoViewSafely(target, { behavior: 'smooth' })).toBeUndefined()
    expect(scrollIntoViewSafely(null, { behavior: 'smooth' })).toBeUndefined()
  })
})
