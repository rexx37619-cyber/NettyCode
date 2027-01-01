// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatThread } from '../../src/renderer/src/components/ChatThread'
import { handleChatEvent, useChatStore } from '../../src/renderer/src/stores/chatStore'
import { useAppStore } from '../../src/renderer/src/stores/appStore'
import { formatProviderError } from '../../src/shared/errors'

let starts: string[][] = []
let requests: { messages: Record<string, unknown>[] }[] = []

beforeEach(() => {
  starts = []
  requests = []
  useChatStore.getState().reset()
  useAppStore.setState({ settings: { providerId: 'puter', modelId: 'private/kimi-k3.2-flash' } as never })
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: () => undefined
  })
  Object.defineProperty(window, 'netty', {
    configurable: true,
    writable: true,
    value: {
      chat: {
        start: vi.fn(async (request: { messages: { content: string }[] }) => {
          starts.push(request.messages.map((message) => message.content))
          requests.push(request as unknown as { messages: Record<string, unknown>[] })
          return { streamId: `stream-${starts.length}` }
        }),
        abort: vi.fn(async () => undefined),
        steer: vi.fn(async () => undefined),
        onEvent: () => () => undefined
      },
      agent: { respond: vi.fn(async () => undefined) },
      checkpoints: { rewind: vi.fn(async () => ({ restored: [], removed: 0, missing: 0 })) }
    }
  })
})

afterEach(() => {
  cleanup()
})

describe('duplicate submit guard', () => {
  it('a rapid identical resubmit appends the user message only once', async () => {
    const first = useChatStore.getState().send('Hello Netty')
    const second = useChatStore.getState().send('Hello Netty')
    await act(async () => {
      await Promise.all([first, second])
    })
    expect(starts).toHaveLength(1)
    const userMessages = useChatStore.getState().messages.filter((message) => message.role === 'user')
    expect(userMessages).toHaveLength(1)
  })

  it('a second submit while a stream is active is ignored', async () => {
    await act(async () => {
      await useChatStore.getState().send('First')
    })
    await act(async () => {
      await useChatStore.getState().send('Second')
    })
    expect(starts).toHaveLength(1)
    expect(useChatStore.getState().messages.filter((message) => message.role === 'user')).toHaveLength(1)
  })
})

describe('inline turn error card', () => {
  it('renders the extracted message, model, failed duration, Retry and Switch model', async () => {
    const { container } = render(createElement(ChatThread))
    await act(async () => {
      await useChatStore.getState().send('Fix the build')
    })
    const streamId = useChatStore.getState().activeStreamId
    expect(streamId).toBe('stream-1')

    act(() => {
      handleChatEvent({
        type: 'chat:error',
        streamId: streamId!,
        message: 'Unsupported reasoning_effort for this model',
        detail: 'Unsupported reasoning_effort for this model [invalid_request_error] (puter · openrouter:moonshotai/kimi-k3.2-flash) — lower the effort level',
        code: 'invalid_request_error',
        status: 400,
        providerId: 'puter',
        modelId: 'openrouter:moonshotai/kimi-k3.2-flash',
        hint: 'This model does not accept that reasoning parameter.'
      })
    })

    const card = container.querySelector('.turn-error-card')
    expect(card).not.toBeNull()
    expect(card?.textContent).toContain('Unsupported reasoning_effort for this model')
    expect(card?.textContent).toContain('kimi-k3.2-flash')
    expect(card?.textContent).toMatch(/Failed · \d+\.\ds/)
    expect(card?.textContent).toContain('Retry')
    expect(card?.textContent).toContain('Switch model')
    expect(card?.querySelector('.turn-error-retry')).not.toBeNull()
    expect(card?.querySelector('.turn-error-switch')).not.toBeNull()

    // The failed turn is a real assistant message with its frozen failed duration.
    const failed = useChatStore.getState().messages.find((message) => message.outcome === 'failed')
    expect(failed?.error?.message).toBe('Unsupported reasoning_effort for this model')
    expect(useChatStore.getState().lastError?.code).toBe('invalid_request_error')
    expect(container.querySelector('.turn-elapsed-failed')).not.toBeNull()

    // Retry re-sends the original user turn and clears the old error card.
    await act(async () => {
      await useChatStore.getState().retryLast()
    })
    expect(starts).toHaveLength(2)
    expect(starts[1][starts[1].length - 1]).toBe('Fix the build')
  })

  it('renders the insufficient_funds sentence once with Switch provider primary and Retry secondary', async () => {
    const sentence =
      "Your account doesn't have enough credits left for this request. Upgrade your plan at https://puter.com/#billing to continue."
    const { container } = render(createElement(ChatThread))
    await act(async () => {
      await useChatStore.getState().send('Try the private model')
    })
    const streamId = useChatStore.getState().activeStreamId
    act(() => {
      handleChatEvent({
        type: 'chat:error',
        streamId: streamId!,
        message: sentence,
        detail: `${sentence} [insufficient_funds] (puter · openrouter:moonshotai/kimi-k3.2-flash) — check your Puter balance`,
        code: 'insufficient_funds',
        status: 402,
        providerId: 'puter',
        modelId: 'openrouter:moonshotai/kimi-k3.2-flash',
        hint: 'The provider rejected the request for quota or billing reasons. Check your Puter balance / provider quota and retry.'
      })
    })

    const card = container.querySelector('.turn-error-card')
    expect(card).not.toBeNull()
    expect(card?.textContent?.split(sentence).length).toBe(2) // sentence shown exactly once
    expect(card?.textContent).toContain('insufficient_funds')
    expect(card?.textContent?.split('insufficient_funds').length).toBe(2)
    expect(card?.textContent).toContain('Switch provider')
    expect(card?.textContent).toContain('Switch model')
    expect(card?.textContent).toContain('Retry')
    expect(card?.querySelector('.turn-error-provider')).not.toBeNull()
    expect(card?.querySelector('.turn-error-retry.secondary')).not.toBeNull()

    // Switch model opens the composer's model picker.
    const onPicker = vi.fn()
    window.addEventListener('netty:open-model-picker', onPicker)
    act(() => {
      ;(card?.querySelector('.turn-error-switch') as HTMLButtonElement).click()
    })
    window.removeEventListener('netty:open-model-picker', onPicker)
    expect(onPicker).toHaveBeenCalledTimes(1)

    // Switch provider opens Settings → Providers.
    act(() => {
      ;(card?.querySelector('.turn-error-provider') as HTMLButtonElement).click()
    })
    const app = useAppStore.getState()
    expect(app.settingsOpen).toBe(true)
    expect(app.settingsTab).toBe('providers')
    useAppStore.setState({ settingsOpen: false, settingsTab: 'profile' })

    // Retry re-sends sanitized history (no UI-only fields, no error-card-only turn).
    await act(async () => {
      await useChatStore.getState().retryLast()
    })
    expect(requests).toHaveLength(2)
    for (const message of requests[1].messages) {
      expect(message).not.toHaveProperty('elapsedMs')
      expect(message).not.toHaveProperty('outcome')
      expect(message).not.toHaveProperty('error')
    }
    expect(requests[1].messages.map((message) => message.role)).toEqual(['user'])
    expect(starts[1]).toEqual(['Try the private model'])
  })

  it('renders the error message and hint exactly once: clean body, chip row, muted hint', async () => {
    const message = 'Provider returned 429: rate limit exceeded for deepseek/deepseek-v4.1-flash-1214'
    const hint = 'The provider rejected the request for quota or billing reasons. Check your Puter balance / provider quota and retry.'
    const { container } = render(createElement(ChatThread))
    await act(async () => {
      await useChatStore.getState().send('Ask dl.new')
    })
    const streamId = useChatStore.getState().activeStreamId
    act(() => {
      handleChatEvent({
        type: 'chat:error',
        streamId: streamId!,
        message,
        // Composite summary must NOT be rendered on the card.
        detail: `${message} [429] (dlnew · deepseek/deepseek-v4.1-flash-1214) — ${hint}`,
        code: '429',
        status: 429,
        providerId: 'dlnew',
        modelId: 'deepseek/deepseek-v4.1-flash-1214',
        hint
      })
    })

    const card = container.querySelector('.turn-error-card')
    expect(card).not.toBeNull()
    const body = card?.querySelector('.turn-error-message')
    expect(body?.textContent).toBe(message)
    expect(body?.textContent).not.toContain('[429]')
    expect(body?.textContent).not.toContain('(dlnew')
    expect(body?.textContent).not.toContain('—')
    expect(body?.textContent).not.toContain(hint)

    const chips = card?.querySelector('.turn-error-chips')
    const chipText = chips?.textContent ?? ''
    expect(chipText).toContain('dlnew')
    expect(chipText).toContain('deepseek-v4.1-flash-1214')
    expect(chipText).toContain('429')
    expect(chipText).toMatch(/Failed · \d+\.\ds/)

    const hintLine = card?.querySelector('.turn-error-hint')
    expect(hintLine?.textContent).toBe(hint)

    // Nothing repeats: message once, hint once, code chip once, no composite detail line.
    const cardText = card?.textContent ?? ''
    expect(cardText.split(message).length - 1).toBe(1)
    expect(cardText.split(hint).length - 1).toBe(1)
    expect(card?.querySelector('.turn-error-detail')).toBeNull()
    expect(cardText).not.toContain('—')
  })

  it('renders the real formatProviderError output for an insufficient_funds payload without repeating it', async () => {
    const sentence =
      "Your account doesn't have enough credits left for this request. Upgrade your plan at https://puter.com/#billing to continue."
    const formatted = formatProviderError(
      { status: 402, message: `${sentence} (insufficient_funds)`, error: { message: sentence, code: 'insufficient_funds' } },
      { providerId: 'dlnew', modelId: 'deepseek/deepseek-v4.1-flash-1214' }
    )
    expect(formatted.message).toBe(sentence)
    const { container } = render(createElement(ChatThread))
    await act(async () => {
      await useChatStore.getState().send('Try dl.new')
    })
    const streamId = useChatStore.getState().activeStreamId
    act(() => {
      handleChatEvent({
        type: 'chat:error',
        streamId: streamId!,
        message: formatted.message,
        detail: formatted.summary,
        code: formatted.code,
        status: formatted.status,
        providerId: formatted.providerId,
        modelId: formatted.modelId,
        hint: formatted.hint
      })
    })
    const card = container.querySelector('.turn-error-card')
    const cardText = card?.textContent ?? ''
    expect(cardText.split(sentence).length - 1).toBe(1)
    expect(cardText.split(formatted.hint ?? '').length - 1).toBe(1)
    expect(cardText.split('insufficient_funds').length - 1).toBe(1)
    expect(cardText).not.toContain(formatted.summary)
  })

  it('surfaces cached prompt tokens subtly on the finished turn and in the usage line', async () => {
    const { container } = render(createElement(ChatThread))
    await act(async () => {
      await useChatStore.getState().send('Cache me')
    })
    const streamId = useChatStore.getState().activeStreamId
    act(() => {
      handleChatEvent({
        type: 'chat:usage',
        streamId: streamId!,
        usage: { promptTokens: 1000, completionTokens: 20, cachedTokens: 640, totalTokens: 1020 }
      })
      handleChatEvent({ type: 'chat:text-delta', streamId: streamId!, text: 'Done.' })
      handleChatEvent({ type: 'chat:done', streamId: streamId!, finishReason: 'stop' })
    })

    const finished = useChatStore.getState().messages.find((message) => message.role === 'assistant')
    expect(finished?.usage?.cachedTokens).toBe(640)
    expect(container.querySelector('.turn-cache')?.textContent).toContain('64% cached')
    const usageLine = container.querySelector('.usage-line')
    expect(usageLine?.textContent).toContain('64% cached')
    expect(usageLine?.querySelector('.usage-cache')?.getAttribute('title')).toMatch(/640 of 1[,.\u00a0]000 input tokens/)
  })

  it('renders a failover notice pill with the real reason inspectable', async () => {
    const { container } = render(createElement(ChatThread))
    await act(async () => {
      await useChatStore.getState().send('Failover please')
    })
    const streamId = useChatStore.getState().activeStreamId
    act(() => {
      handleChatEvent({
        type: 'chat:notice',
        streamId: streamId!,
        kind: 'failover',
        text: 'dl.new paused/limited → fell back to Kilo Gateway',
        detail: 'Real reason: Your account has used its weekly token allowance (HTTP 429)'
      })
    })
    const pill = container.querySelector('.thread-notice-failover')
    expect(pill).not.toBeNull()
    expect(pill?.textContent).toContain('dl.new paused/limited → fell back to Kilo Gateway')
    expect(pill?.textContent).toContain('weekly token allowance')
    expect(pill?.getAttribute('title')).toContain('Real reason')
  })

  it('records a stopped duration when a turn is cancelled with no content', async () => {
    await act(async () => {
      await useChatStore.getState().send('Cancel me')
    })
    const streamId = useChatStore.getState().activeStreamId
    act(() => {
      handleChatEvent({ type: 'chat:cancelled', streamId: streamId! })
    })
    expect(useChatStore.getState().error).toBe('Response cancelled.')
    expect(useChatStore.getState().turnStartedAt).toBeNull()
    expect(useChatStore.getState().turnElapsedMs).toBeGreaterThanOrEqual(0)
  })
})
