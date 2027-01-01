# Netty Code — Final Feature & Settings Audit (updated after ui-parity-2)

Runtime verification (Electron 45.8.2, public build, CDP on `127.0.0.1:9222`):
- `document.fonts`: 19 FontFace entries, **4 loaded variable faces**: `Inter Variable 100–900`, `JetBrains Mono Variable 100–800` (×2 subsets), `Newsreader Variable 200–800`. Computed fonts: `body` = `"Inter Variable", Inter, system-ui, …`; `.home-greeting h1` = `"Newsreader Variable", Newsreader, "Source Serif 4", Georgia, serif`; buttons = `Inter Variable`. No Segoe UI / Arial / Times fallback in use.
- Native `<select>` elements in the DOM: **0** (checked on Home, Reasoning popover, Profile popover, Settings → 3 tabs, Code workspace + Terminal).
- Settings modal: **12 sections**; no literal markdown backticks in rendered UI text (`document.body.innerText.includes('`') === false` on tested tabs).
- `node-pty`: loads via its bundled N-API prebuild in Electron 45; PowerShell xterm renders (`xterm=1`, no fallback banner). `electron-rebuild -f -w node-pty` fails on this machine (no Visual Studio C++ Build Tools) — the drawer shows a clean fallback banner only if loading fails.
- Catalog: **341 providers** (35 curated + 306 models.dev) — **316 with verified http(s) URLs**, **25 Requires configuration**.
- Builds: public ✅, private ✅ (private workspace build flag); the public bundle strips the private catalog and allowlist, and a private bundle uses a local, untracked catalog plus a runtime allowlist configured outside version control.
- Vitest 34/34 ✅ · TypeScript typecheck ✅.

## Working (verified in code + live run)

| Area | Notes |
|---|---|
| Electron security | contextIsolation on, nodeIntegration off, sandbox on, strict CSP (`font-src 'self' data:`), sender/arg validation, typed contextBridge |
| Per-provider `safeStorage` keys | `vault.json → providerKeys[id]` encrypted independently; decrypted only in main |
| 341 provider catalog, TokenRouter default | Base URL `https://api.tokenrouter.com/v1`, model `deepseek/deepseek-v4.1-flash-1214-free` |
| Protocol adapters | openai-compatible (chat completions + responses), anthropic-messages, google-gemini, azure-openai implemented; AWS Bedrock / Google Vertex = Local Adapter interface (clear error) |
| Fallback / rotation chain | opt-in up to 4; retried on 429/408/5xx/network before first byte; route + notice show answering provider |
| Settings → Providers | searchable 341, category tabs, windowed list, Base URL, Model ID + fetch live models, key, route (custom Dropdown), headers, context/output overrides, Test connection, Enable/Pin, Use for chat, custom providers, fallback editor |
| Composer model picker | searchable custom popover, windowed 80+80, All/Configured/Pinned/Recommended |
| Reasoning popover | custom menu: Extended thinking toggle, per-model levels with 1-line subtitles, terracotta check, max-effort footer, collision-aware, keyboard nav |
| Custom dropdowns | single `Dropdown` component replaces every native select (Reasoning, provider Route, custom Protocol, fallback Provider, settings View mode, permission default) |
| Typography | `@fontsource-variable` Inter / JetBrains Mono / Newsreader bundled locally, forced globally on controls, serif greeting, mono code/diffs/paths/terminal |
| Home | dead-centered serif greeting + flat terracotta emblem, selector pills, calm composer border (terracotta only on focus-within), suggestion cards with mono chips, minimal title bar emblem |
| Thread | 780px (configurable) column, user bubbles, assistant markdown with Shiki code blocks + copy, collapsible Thinking, tool cards, approvals, diffs (unified/split, per-hunk), Verbose / Normal / Summary density |
| Code workspace | 48px rail, collapsible explorer (.gitignore/node_modules filtered), multi-tab strip, outlined bottom composer, terminal drawer (xterm + node-pty), 24px status bar |
| Profile bar + account popover | avatar initials/color, display name/handle, tier badge, session usage meter, workspace quick switch (Local / Private Puter), Appearance Dark/Light/System, View mode, Settings, Customize, Shortcuts, Doctor, About, Puter sign in/out (private build) |
| Sidebar nav | Chat/Code toggle, New session (Ctrl+N), Search (Ctrl+K), Customize, Incognito (skips session persistence), Sessions list (rename, export md/json, delete), collapsible rail |
| Global search (Ctrl+K) | filters All / Sessions / Providers / Commands; keyboard navigate/Enter/Esc |
| Settings sections | General & Profile (name, handle, avatar color, Instructions, View mode); Account & Usage; Providers; Private Workspace (Puter status/sign-in in private build, clean note in public); Appearance & Editor (Dark/Light/System, font size, reading width, font preview, reduced motion, reasoning summaries); Memory & Capabilities (chat/project/auto-memory toggles, NETTY.md create/view); Permissions & Sandbox (default mode + policy); Connectors/MCP (status); Skills, Hooks & Plugins (skills list + create, token audit); Keyboard Shortcuts (table); Privacy & Diagnostics (doctor, clear history); About |
| Workspace memory | `NETTY.md` + `.netty/rules/*.md` loaded into system prompt when Project memory on; profile Instructions appended always |
| Skills | `.netty/skills/<name>/SKILL.md` create/list (+ `.claude/skills` read compat); `/skill-doctor` audit |
| Puter Private Workspace | main-process `init.cjs` + `getAuthToken()` / `PUTER_AUTH_TOKEN`; local private build flag + runtime username/email allowlist from environment variables; curated local catalog; reasoning + verbatim `reasoning_details` |
| Slash palette | `/help /init /memory /clear /status /usage /context /compact /model /providers /effort /theme /permissions /plan /rename /export /doctor /skill-doctor` |
| Sessions & export | multi-tab, JSON history, Markdown/JSON export, sidebar rename/delete/export |

## Local Adapter (interface / honest status only)

- AWS Bedrock, Google Vertex — catalog entries marked Requires configuration; clear adapter error.
- Connectors / MCP — status card only (no server manager).
- Community relays (Freepi, 100M Seek) — Requires configuration; enter your own Base URL/key.
- Auto-memory notes toggle — saved preference only; no automatic note capture yet.

## Deferred (not built in this pass — no mock controls shown)

Permission `Auto` (classifier) and `Bypass`; granular allow/ask/deny rule editor, denial log, OS sandbox/WSL2 config; mid-turn steering; per-turn checkpoints & `/rewind`; diff line comments; browser/preview pane; git worktrees; MCP server manager; Hooks engine; Plugins/marketplace/`plugin eval`; **Subagents / Fork Mode / Agent Teams**; Projects; Artifacts panel (HTML/React/SVG/Mermaid/Slides/3D/exports); Scheduled tasks; Agent View dashboard; cross-session messaging; side chat `/btw` (Ctrl+;); pop-out panes; drag-and-drop pane layout; Focus View; custom status-line template; Quick Write; voice/dictation/TTS; system theme watcher events (System is sampled on change); Incognito for provider calls beyond history suppression; remaining slash commands (`/goal /btw /recap /branch /fork /batch /loop /diff /code-review /security-review /simplify /commit /commit-push-pr /ship /design /design-sync /plugin /reload-plugins /fast /style /add-dir /cd /mcp /hooks /sandbox /config /resume /copy /cost /insights /tasks /background /debug`).