# Netty Code — Design System

Clean-room visual language aligned with the Claude Desktop / Claude Code dark-mode desktop experience
(December 2026). No Anthropic trademarks, wordmarks, starburst logos, mascot or proprietary font files:
the mark is the original flat fishing-net emblem in warm terracotta, and all copy is Netty Code's own.
Visual reference notes are kept locally and are not part of the public repository.

## Palette (ZERO cyan / ZERO neon glow)

| Token | Dark (default) | Light |
|---|---|---|
| App chrome / sidebar | `#181817` | `#F2F0EA` |
| Canvas | `#1F1F1D` (ultra-subtle 24px dot grid on Home only: `rgba(255,255,255,0.045)`) | `#FAF9F5` (`rgba(20,18,14,0.07)` dots) |
| Elevated cards / composer / popovers | `#262624` | `#FFFFFF` |
| Hover surface | `#2F2F2C` | `#F7F5F0` |
| Secondary surface | `#30302E` | `#E8E6DC` (warm sand buttons) |
| Inset (user bubbles, code, tracks) | `#141413` | `#E8E6DC` |
| Hairline border | `rgba(255,255,255,0.08)` (`0.06` subtle, `0.14` hover) | `rgba(20,18,14,0.10)` |
| Primary text | `#FAF9F5` / `#ECEAE4` | `#141413` |
| Secondary text | `#B0AEA5` / `#A8A49B` | `#4D4C48` |
| Muted text | `#76726A` | `#7B786F` |
| Accent (terracotta) | `#D47454` · hover `#E08262` · active `#C36445` | `#C86444` · hover `#D47454` · active `#B3563A` |
| Accent soft / ring | `rgba(212,116,84,0.14)` / `rgba(212,116,84,0.35)` | `rgba(200,100,68,0.10)` / `0.35` |
| Danger / Warning / Success | `#E06C5F` / `#D9A441` / `#7FBF8E` | `#B9493C` / `#A16207` / `#2F855A` |

Terracotta is used sparingly: primary Send/Stop button, active/selected indicators, links, focus rings,
inline-code chips and the flat emblem. No glow filters, no neon borders, no heavy drop shadows
(elevation is flat; only modals/popovers carry `--shadow`).

## Typography (bundled locally via `@fontsource-variable`, CSP offline-safe)

| Role | Font | Details |
|---|---|---|
| Home greeting / display headings | `Newsreader Variable` (serif) | 34px, weight 450, tracking `-0.02em` ("Good morning / afternoon / evening") |
| UI chrome, controls, settings, chat | `Inter Variable` | 14px body, 12.5–13px meta, weights 400–600 |
| Code blocks, paths, diffs, terminal, chips | `JetBrains Mono Variable` | 13px, line-height 1.55, ligatures off in diffs/terminal |

## Geometry & chrome

- **Frameless title bar — 34px.** Left: flat fishing-net emblem (17px) + "Netty Code" (12px / 600). No duplicate
  centered title. Right: native-style minimize / maximize / close controls (44px wide). Drag region covers the bar;
  controls are `-webkit-app-region: no-drag`.
- **Sidebar — 264px, collapsible to 56px rail.** Header emblem + wordmark + collapse button; segmented `Chat | Code`
  pill (40px, `#141413` track, raised active pill); `+ New session`; scrollable Sessions list with hover actions
  (rename inline, export `.md` / `.json`, delete) and terracotta active bar; footer = Settings row + workspace pill
  ("Local workspace" / terracotta "Private Dev Workspace" toggle when the private workspace is unlocked).
- **Home / New session.** Dead-centered hero column (`min(760px, 100% - 64px)`), no floating "Chat workspace" pill.
  Order: serif greeting with flat emblem → two 48px selector pills (`Select folder` 1.68fr + `Local` / `Private Puter IDE`
  1fr with Git branch chip) → rounded-2xl composer (`min-height: 156px`, 16px radius, 1px border, `#262624`) →
  three flat suggestion cards (88px min-height, 12px radius, 12px gaps, mono terracotta inline-code chips).
- **Composer.** Top-left multi-line input (16px); bottom toolbar: left = permission-mode pill (`Ask → Auto-Edit → Plan`,
  cycles with click or `Shift+Tab`), `@` context pin, folder picker, Puter chip (private build only); right = searchable
  provider/model picker, adaptive reasoning-effort selector, 32px Send/Stop button (`#D47454`, white arrow / square).
  Focus ring: 1px terracotta border + `rgba(212,116,84,0.35)` halo.
- **Active thread.** Centered 780px column; user bubbles right-aligned near-black (`#141413`, 14px radius); assistant
  output left-aligned on canvas with tiny emblem + "Netty" label; syntax-highlighted code blocks (Shiki) with copy
  button; collapsible "Thinking" reasoning drawer; tool cards; approval cards with Allow once / Allow for session / Deny
  and per-hunk Accept/Reject diff viewer. Session header shows title + export buttons.
- **Code workspace.** 48px activity rail, 264px collapsible explorer (`.gitignore` / `node_modules` filtered), 38px
  tab strip (terracotta top line on the active tab, multi-tab sessions), flat chat pane with outlined bottom composer,
  terminal drawer (`xterm.js` + `node-pty`, PowerShell on Windows, fallback banner on failure), 24px status bar with
  workspace/branch/files, Terminal toggle, tier · provider · model, reasoning chip, token count and Settings.
- **Settings modal.** 920×640 (1180px wide on Providers): left nav (Providers, Private Workspace, Appearance, About),
  right scrollable panel. Providers = searchable list (341 providers, category tabs All / Configured / Pinned /
  Recommended / Routers / Cloud / Fast Inference / Free / Relays / Local / Custom, windowed 60+80 rows) + editor
  (Base URL, Model ID + live fetch, API key, route, extra headers, context/output overrides, Test connection,
  Enable/Pin, Use for chat) + custom provider form + fallback/rotation chain editor.
- **Light theme.** Warm parchment canvas `#FAF9F5`, `#F2F0EA` sidebar, crisp white cards/composer, sand
  `#E8E6DC` pills, ink `#141413`, terracotta `#C86444`. Toggle lives in Settings → Appearance; stored in settings.

## Buttons, inputs & motion

- Transition: `150ms cubic-bezier(0.22, 1, 0.36, 1)` on background, border-color, color, transform, opacity.
- `button:active:not(:disabled) { transform: scale(0.98) }`.
- Primary buttons: terracotta fill, white label, 34px (28px `.small`), 8px radius.
- Secondary: transparent with 1px hairline ring; hover tints terracotta-soft.
- Ghost icon/tool buttons: 6–8px radius, `rgba(255,255,255,0.06)` hover fade.
- Menus/popovers: 12px radius, 140ms enter fade + 6px lift (`popIn`), full keyboard nav (arrows / Enter / Esc).
- Focus ring: `rgba(212,116,84,0.35)`; thin 7px scrollbars that darken on hover.
- Reasoning/streaming: subtle caret and dot pulse only; `prefers-reduced-motion` respected.

## Brand mark

`assets/brand/netty-net.svg` (+ `netty-net-mono.svg` for 16–32px, PNG sizes and `icon.ico` in `build/icons/`):
four corner eyelets, taut diamond rope lattice, `</>` knot, flat terracotta gradient `#F6A888 → #E5805F → #CC6242`,
transparent background, no filter/glow, no text, no binary digits.