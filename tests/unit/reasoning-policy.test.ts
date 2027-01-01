import { describe, expect, it } from 'vitest'
import {
  buildReasoningParams,
  clampReasoningLevel,
  familyForModel,
  isThinkingKeepAlive,
  mergeReasoningDetails,
  reasoningLevelsForModel
} from '@shared/reasoning/policy'

describe('reasoning family detection', () => {
  it('recognises every curated premium family', () => {
    expect(familyForModel('test/opus-5.6')).toBe('opus-5.6')
    expect(familyForModel('anthropic/claude-opus-5.5')).toBe('opus-5.5')
    expect(familyForModel('openai/gpt-6.3-astra')).toBe('gpt-astra-6.3')
    expect(familyForModel('openai/gpt-6.2-astra')).toBe('gpt-astra-6.2')
    expect(familyForModel('google/gemini-4-carbon')).toBe('gemini-4')
    expect(familyForModel('google/gemini-4-neon')).toBe('gemini-4')
    expect(familyForModel('google/gemini-4-hydrogen')).toBe('gemini-4')
    expect(familyForModel('google/gemini-helium')).toBe('gemini-helium')
    expect(familyForModel('deepseek/deepseek-v4.1-flash-1214-free')).toBe('deepseek')
    expect(familyForModel('some/unknown-model')).toBe('generic')
  })

  it('exposes only the levels each model supports', () => {
    expect(reasoningLevelsForModel('test/opus-5.6')).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max'
    ])
    expect(reasoningLevelsForModel('anthropic/claude-opus-5-5')).toHaveLength(5)
    expect(reasoningLevelsForModel('google/gemini-4-carbon')).toEqual([
      'low',
      'medium',
      'high',
      'xhigh'
    ])
    expect(reasoningLevelsForModel('google/gemini-helium')).toContain('minimal')
    expect(reasoningLevelsForModel('openai/gpt-6.3-astra')).not.toContain('minimal')
  })
})

describe('reasoning clamping', () => {
  it('clamps none/minimal to low for GPT Astra', () => {
    expect(clampReasoningLevel('openai/gpt-6.3-astra', 'none')).toBe('low')
    expect(clampReasoningLevel('openai/gpt-6.2-astra', 'minimal')).toBe('low')
    expect(clampReasoningLevel('openai/gpt-6.3-astra', 'max')).toBe('xhigh')
  })

  it('never disables Opus 5.5 and falls back to medium', () => {
    expect(clampReasoningLevel('anthropic/claude-opus-5.5', 'disabled')).toBe('medium')
    expect(clampReasoningLevel('anthropic/claude-opus-5-5', 'none')).toBe('medium')
    expect(clampReasoningLevel('anthropic/claude-opus-5-5', undefined)).toBe('medium')
    expect(clampReasoningLevel('anthropic/claude-opus-5-5', 'max')).toBe('max')
  })

  it('maps Gemini Helium none to minimal and DeepSeek max to high', () => {
    expect(clampReasoningLevel('google/gemini-helium', 'none')).toBe('minimal')
    expect(clampReasoningLevel('deepseek/deepseek-v4.1-flash-1214-free', 'max')).toBe('high')
    expect(clampReasoningLevel('deepseek/deepseek-v4.1-flash-1214-free', 'low')).toBe('low')
  })
})

describe('reasoning request payloads', () => {
  it('uses adaptive thinking + summarized display for Opus on the Puter route', () => {
    const params = buildReasoningParams('test/opus-5.6', 'high', 'puter_ai', {
      includeSummaries: true
    })
    expect(params).toEqual({
      reasoning: { effort: 'high' },
      thinking: { type: 'adaptive', display: 'summarized' }
    })
  })

  it('omits the summarized display when summaries are not requested', () => {
    const params = buildReasoningParams('anthropic/claude-opus-5-5', 'medium', 'puter_ai', {
      includeSummaries: false
    })
    expect(params.thinking).toEqual({ type: 'adaptive' })
  })

  it('never emits a disabled thinking block for Opus 5.5', () => {
    for (const request of ['disabled', 'none', 'off', undefined]) {
      const params = buildReasoningParams('anthropic/claude-opus-5-5', request, 'puter_ai', {
        includeSummaries: true
      })
      expect(JSON.stringify(params)).not.toContain('disabled')
      expect(params.thinking?.type).toBe('adaptive')
    }
  })

  it('sends clamped flat effort for Gemini, GPT Astra and DeepSeek', () => {
    expect(buildReasoningParams('google/gemini-4-neon', 'max', 'puter_ai').reasoning_effort).toBe('xhigh')
    expect(buildReasoningParams('openai/gpt-6.3-astra', 'none', 'puter_ai').reasoning_effort).toBe('low')
    expect(
      buildReasoningParams('deepseek/deepseek-v4.1-flash-1214-free', 'xhigh', 'chat_completions')
        .reasoning_effort
    ).toBe('high')
  })

  it('uses the nested effort object on the Responses route', () => {
    expect(buildReasoningParams('google/gemini-4-carbon', 'low', 'responses')).toEqual({
      reasoning: { effort: 'low' }
    })
  })
})

describe('opaque reasoning artifacts', () => {
  it('merges details verbatim, including signatures and encrypted content', () => {
    const first = [
      { type: 'reasoning.text', text: 'step 1', signature: 'sig-abc' },
      { type: 'reasoning.encrypted', data: 'ZW5jcnlwdGVk' }
    ]
    const second = { type: 'reasoning.text', text: 'step 2', signature: 'sig-def' }
    const merged = mergeReasoningDetails(first, second)
    expect(merged).toEqual([
      { type: 'reasoning.text', text: 'step 1', signature: 'sig-abc' },
      { type: 'reasoning.encrypted', data: 'ZW5jcnlwdGVk' },
      { type: 'reasoning.text', text: 'step 2', signature: 'sig-def' }
    ])
    // Original objects are passed through, never rewritten.
    expect((merged as unknown[])[0]).toBe(first[0])
    expect((merged as unknown[])[2]).toBe(second)
  })

  it('returns the incoming value untouched when there is no prior detail', () => {
    const incoming = [{ type: 'thinking', signature: 's', thinking: 't' }]
    expect(mergeReasoningDetails(undefined, incoming)).toBe(incoming)
    expect(mergeReasoningDetails(incoming, undefined)).toBe(incoming)
  })

  it('treats empty thinking keep-alive chunks as keep-alives', () => {
    expect(isThinkingKeepAlive({ type: 'thinking_delta', thinking: '' })).toBe(true)
    expect(isThinkingKeepAlive({ type: 'reasoning', reasoning: '' })).toBe(true)
    expect(isThinkingKeepAlive({ type: 'reasoning' })).toBe(true)
    expect(isThinkingKeepAlive({ type: 'reasoning', reasoning: 'actual text' })).toBe(false)
    expect(isThinkingKeepAlive({ type: 'text', text: 'hi' })).toBe(false)
  })
})