# Netty Code

Netty Code is a local-first AI coding and chat workspace built with Electron, TypeScript and React. It combines a
warm, distraction-free desktop chat UI with a workspace-aware agent tool loop (approvals, diffs, terminal),
multi-tab sessions stored in local SQLite, and optional Google Drive sync through a hidden `appDataFolder`.

## Highlights

- **Zero-setup local Guest mode** — launch without an account and work locally; chats, settings and provider keys stay
  on this device.
- **Free provider routing** — built-in support for `dl.new`, keyless Kilo Gateway, APInex, FreeInference, NVIDIA NIM
  and OpenRouter `:free` models, alongside a broad provider catalog and custom OpenAI-compatible endpoints.
- **Optional Google Sign-In + Drive auto-sync** — sign in with Google to sync chats, syncable settings, provider
  definitions and portable MCP configs to the hidden Google Drive `appDataFolder` of your own account. Sync runs
  automatically in the background (a ~30 s debounce after changes, startup reconcile and refocus checks); `Sync now`
  is only a manual override. No Netty Code server or telemetry is involved.
- **Workspace-aware coding tools** — folder explorer, file read/write/apply-diff tools, search, shell commands with
  approvals, a multi-tab code workspace and an integrated terminal.
- **Bring your own OAuth client** — source builds read `NETTY_GOOGLE_CLIENT_ID` and `NETTY_GOOGLE_CLIENT_SECRET` from
  the environment (Desktop app OAuth client; scopes `openid`, `email`, `profile`, `drive.appdata`), or you can save a
  public Desktop app Client ID in Settings → Account & Sync.

## Setup & Development

```bash
npm install
npm run typecheck      # tsc --noEmit for main/preload/shared and renderer
npx vitest run         # unit tests
npm run build          # production build into out/
npx electron .         # launch the built app
```

Development with hot reload: `npm run dev`.

Other useful scripts:

- `npm run dev:public` — development build without optional local modules.
- `npm run icons` — regenerate app icons from the SVG brand assets.
- `npm run package` — build and package with electron-builder.

> `node-pty` ships with a prebuilt N-API binary for Electron; `npm run rebuild:pty` is only needed if you want to
> rebuild it against your local toolchain (requires C++ build tools).

## Security & Privacy

- **Local-first storage** — sessions live in a per-account SQLite database under Electron's `userData`; nothing is
  uploaded unless you enable Google Drive sync.
- **Sandboxed renderer** — `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, a typed preload bridge
  and a strict Content Security Policy; IPC is validated with Zod schemas in the main process.
- **Secrets stay in main** — provider API keys and OAuth tokens are encrypted with Electron `safeStorage` and decrypted
  only in the main process; token/secret values are never exposed to the renderer or written to logs.
- **Redacted diagnostics** — the optional diagnostic log is local, size-capped and automatically scrubs tokens, keys,
  cookies, e-mail addresses and chat bodies.
- **Zero telemetry** — Netty Code has no analytics or telemetry server. Google Drive sync talks directly from your
  machine to Google's APIs using your own OAuth client and tokens.

## License

[MIT](LICENSE) © 2027 rexx37619-cyber
