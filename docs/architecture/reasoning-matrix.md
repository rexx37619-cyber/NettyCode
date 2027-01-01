# Netty Code — Reasoning Parameter Matrix (Phase 3)

Sources checked: `https://docs.puter.com/AI/chat/` (fetched during planning) and the installed
`@heyputer/puter.js@2.6.5` source (`src/modules/ai/types.js`, `chat.js`, `models.js`). Exact premium
slugs are re-verified whenever an unlocked private build refreshes the Puter catalog
(`puter.ai.listModels()`), which merges newer models dynamically.

## Wire contract (Puter.js `puter.ai.chat`)

- `reasoning_effort` (flat) or `reasoning: { effort }` — accepted: `none`, `minimal`, `low`,
  `medium`, `high`, `xhigh`, `max` (availability varies by model).
- `thinking` — `{ type: 'adaptive' | 'enabled' | 'disabled' | 'between_tools', budgetTokens?, display?: 'summarized' | 'omitted' | 'updates' }`; `null` sends no thinking configuration.
- Streaming chunks (`ChatResponseChunk`): `text`, `reasoning`, `reasoning_start`,
  `reasoning_detail` (`detail` = verbatim replayable artifact → push into `message.reasoning_details`),
  `tool_use`, `usage` (with `usageDetails`), `error`.
- `ChatMessage.reasoning_details` — opaque provider artifacts (Anthropic thinking signatures,
  OpenAI reasoning item ids / encrypted content). Resent **verbatim** on continuations.

## Per-model policy (`src/shared/reasoning/policy.ts`)

| Model family | Curated slugs | Selector levels (default) | Request fields | Notes |
|---|---|---|---|---|
| Opus 5.6 family | local private catalog entry (not published) | `low, medium, high, xhigh, max` (`medium`) | `reasoning: { effort }` + `thinking: { type: 'adaptive', display: 'summarized' }` when summaries requested | Empty `thinking_delta` keep-alives are consumed silently; Netty Code has no client idle timeout that could abort a long think. |
| Claude Opus 5.5 | `anthropic/claude-opus-5-5` | `low, medium, high, xhigh, max` (`medium`) | Same as 5.6 | **Never** sends `{ type: 'disabled' }`; `none`/`disabled` requests fall back to `medium`. `display: 'summarized'` only when summaries are requested (`showReasoning`). |
| Gemini 4 Carbon / Neon / Hydrogen | `google/gemini-4-carbon`, `google/gemini-4-neon`, `google/gemini-4-hydrogen` | `low, medium, high, xhigh` (`medium`) | `reasoning_effort` (flat) | `max` clamps to `xhigh`, `minimal` clamps to `low`. |
| Gemini Helium | `google/gemini-helium` | `minimal, low, medium, high, xhigh` (`medium`) | `reasoning_effort` (flat) | Adds `minimal`; `none` maps to `minimal`. |
| GPT-6.3 Astra / GPT-6.2 Astra | `openai/gpt-6.3-astra`, `openai/gpt-6.2-astra` | `low, medium, high, xhigh` (`medium`) | `reasoning_effort` (flat) | `none` / `minimal` clamp to `low`; `max` clamps to `xhigh`. |
| DeepSeek (public default) | `deepseek/deepseek-v4.1-flash-1214-free` | `low, medium, high` (`medium`) | `reasoning_effort` (flat) on chat completions; `reasoning: { effort }` on `/responses` | `minimal` → `low`; `xhigh`/`max` → `high`. |
| Any other OpenAI-compatible model | user-editable Model ID | `low, medium, high` (`medium`) | `reasoning_effort` | Safe generic fallback. |

## Round-tripping

- `mergeReasoningDetails(existing, incoming)` appends provider artifacts untouched (no re-ordering,
  no re-serialisation of fields) and is asserted by unit tests.
- In the agent loop each turn's opaque details are merged; the final merged array is stored on the
  assistant message and re-sent as `reasoning_details` on the assistant wire message for every
  subsequent multi-turn / tool-use continuation (OpenAI-compatible `chat_completions`, `responses`
  where supported, and Puter).
- Chat-completions adapters capture streamed `delta.reasoning_details` arrays verbatim; Puter turns
  push every `reasoning_detail` chunk's `detail` object verbatim.

## Selector behaviour

`ReasoningSelector` renders only `ModelInfo.reasoningLevels` for the active model (and hides itself
for models without reasoning). Switching models in `ModelPicker` resets the effort to the new
model's default. Values are clamped again in the adapter (`clampReasoningLevel`) so a stale or
crafted request can never send an unsupported value.