export type Theme = 'dark' | 'light'
export type ViewMode = 'chat' | 'code'
export type ChatMode = 'chat' | 'agent'
export type LanguageCode = 'en' | 'es' | 'fr' | 'de' | 'pt' | 'ja' | 'zh'
export type PermissionMode = 'ask' | 'auto-edit' | 'plan' | 'auto' | 'bypass'
export type ViewDensity = 'verbose' | 'normal' | 'summary'
export type TypographyMode = 'claude' | 'all-serif' | 'custom'

export interface CustomFontInfo {
  name: string
  file: string
  format: 'woff2' | 'opentype' | 'truetype'
  bytes?: number
  dataUrl?: string
}

export interface ProjectRecord {
  id: string
  name: string
  instructions: string
  folder: string
  knowledgeFiles?: string[]
  providerId?: string
  modelId?: string
}

export interface ToolImage {
  mimeType: string
  data: string
}

export interface CheckpointEntry {
  id: string
  turnId: string
  path: string
  existed: boolean
  createdAt: string
}

export interface CheckpointGroup {
  turnId: string
  createdAt: string
  files: string[]
}

export type RewindMode = 'code' | 'conversation' | 'both'
export interface RewindResult {
  restored: string[]
  removed: number
  missing: number
}

export interface LibraryItem {
  id: string
  title: string
  kind: 'markdown' | 'json' | 'code' | 'html' | 'image' | 'other'
  path: string
  createdAt: string
  source: 'export' | 'artifact'
  bytes: number
}

export interface LibraryReadResult {
  ok: boolean
  text?: string
  dataUrl?: string
  truncated?: boolean
  error?: string
}

export interface AppInfo {
  version: string
  platform: string
  restricted: boolean
}

export interface McpServerConfig {
  id: string
  name: string
  transport: 'stdio' | 'http'
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  /** Working directory for stdio servers (optional). */
  cwd?: string
  /** Pass args verbatim to CreateProcess (needed for `cmd.exe /d /s /c "…"` bridges on Windows). */
  windowsVerbatimArguments?: boolean
  enabled: boolean
  /** Synced from another device and disabled until the local user explicitly trusts it here. */
  pendingTrust?: boolean
}

export interface McpToolInfo {
  name: string
  description: string
  inputSchema?: Record<string, unknown>
  annotations?: Record<string, unknown>
}

export interface McpTestResult {
  ok: boolean
  tools?: McpToolInfo[]
  error?: string
  latencyMs?: number
}

export type NativeConnectorId = 'roblox-studio' | 'blender'

/** Roblox Studio transport: the official local stdio bridge (mcp.bat) or a custom Streamable HTTP URL. */
export type RobloxConnectorTransport = 'stdio' | 'http'

export interface RobloxConnectorPrefs {
  enabled: boolean
  /** 'stdio' (default) launches %LOCALAPPDATA%\\Roblox\\mcp.bat; 'http' uses the editable URL. */
  transport: RobloxConnectorTransport
  url: string
  pack: boolean
}

export interface BlenderConnectorPrefs {
  enabled: boolean
  command: string
  args: string[]
  env: Record<string, string>
  pack: boolean
}

export interface NativeConnectorsSettings {
  roblox: RobloxConnectorPrefs
  blender: BlenderConnectorPrefs
}

export type NativeConnectorState =
  | 'connected'
  | 'waiting'
  | 'unreachable'
  | 'missing-executable'
  | 'error'
  | 'disabled'
  | 'restricted'

export interface McpConnectorStatus {
  id: NativeConnectorId
  name: string
  enabled: boolean
  packEnabled: boolean
  state: NativeConnectorState
  /** Short badge/title text, e.g. "Connected · 26 tools loaded". */
  label: string
  /** One-line reconnect instruction or fallback guidance. */
  detail?: string
  error?: string
  endpoint?: string
  /** Resolved Roblox transport actually attempted (stdio bridge or Streamable HTTP). */
  transport?: RobloxConnectorTransport
  /** Roblox only: whether %LOCALAPPDATA%\\Roblox\\mcp.bat was found. */
  studioBridgeFound?: boolean
  hostPort?: string
  port?: number
  executableFound?: boolean
  tools: McpToolInfo[]
  toolCount: number
  lastCheckedAt: string
}

export interface ConnectorStatusQuery {
  refresh?: boolean
  id?: NativeConnectorId
}

export interface OpenBlenderResult {
  ok: boolean
  error?: string
  pid?: number
}

export interface PrivateModelSyncResult {
  ok: boolean
  matched: number
  total: number
  unmatched: string[]
  error?: string
  syncedAt?: string
}

export interface PluginInfo {
  id: string
  name: string
  version: string
  description: string
  skills: string[]
  mcpServers: number
  enabled: boolean
  error?: string
}

export interface ProfileSettings {
  displayName: string
  handle: string
  avatarColor: string
  instructions: string
}

export interface MemorySettings {
  projectMemory: boolean
  chatMemory: boolean
  autoMemory: boolean
}

export type SettingsPatch = Omit<Partial<Settings>, 'profile' | 'memory' | 'nativeConnectors'> & {
  profile?: Partial<ProfileSettings>
  memory?: Partial<MemorySettings>
  nativeConnectors?: {
    roblox?: Partial<RobloxConnectorPrefs>
    blender?: Partial<BlenderConnectorPrefs>
  }
}

export interface DoctorReport {
  providerId: string
  modelId: string
  providerCount: number
  storedKeys: number
  workspaceRoot: string
  terminalAvailable: boolean
  privateBuild: boolean
  puterUnlocked: boolean
}
export type ReasoningLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

import type { ModelInfo, PuterStatus } from './models'
export type { ModelInfo, PuterStatus }

export interface Settings {
  providerId: string
  baseUrl: string
  modelId: string
  route: 'chat_completions' | 'responses'
  theme: Theme
  reasoningLevel: ReasoningLevel
  showReasoning: boolean
  workspaceRoot: string
  fallbacks: FallbackEntry[]
  /** Automatic quota/429 failover across configured free providers (after the active provider). */
  fallbackChain: boolean
  permissionMode: PermissionMode
  profile: ProfileSettings
  viewDensity: ViewDensity
  followSystemTheme: boolean
  fontSize: number
  readingWidth: number
  reducedMotion: boolean
  memory: MemorySettings
  typographyMode: TypographyMode
  /** Stored file name (inside userData/fonts) of the optional local custom font. */
  customFont: string
  projects: ProjectRecord[]
  activeProjectId: string
  mcpServers: McpServerConfig[]
  nativeConnectors: NativeConnectorsSettings
  disabledPlugins: string[]
  disabledSkills: string[]
  recentsOpen: boolean
  language: LanguageCode
  /** Tool ids switched off in the Tools Explorer (never advertised or executed). */
  disabledTools: string[]
}

export interface SkillInfo {
  /** Invocation key: kebab-case id for built-in skills, frontmatter/folder name for workspace skills. */
  name: string
  /** Human title for built-in skills (frontmatter `name`); falls back to `name` when absent. */
  title?: string
  description: string
  source: 'builtin' | 'project' | 'compat' | 'plugin'
  category?: string
  recommendedTools?: string[]
  version?: string
  path: string
  tokensEstimate: number
  enabled?: boolean
  plugin?: string
}

export interface ToolCatalogItem {
  id: string
  name: string
  category: string
  description: string
  permission: 'read' | 'write' | 'exec' | 'network' | 'meta'
  core: boolean
}

export type SearchProvider = 'brave' | 'tavily' | 'exa' | 'serper'

export interface SearchKeyStatus {
  configured: boolean
  provider: SearchProvider | null
  source: 'env' | 'vault' | null
}

export type ProviderProtocol =
  | 'openai-compatible'
  | 'anthropic-messages'
  | 'google-gemini'
  | 'azure-openai'
  | 'aws-bedrock'
  | 'google-vertex'
  | 'custom'

export type ProviderCategory = 'routers' | 'cloud' | 'fast-inference' | 'free-relays' | 'local' | 'labs' | 'custom'

export type ProviderRoute = 'chat_completions' | 'responses'

export interface FallbackEntry {
  providerId: string
  modelId: string
}

export interface ProviderCatalogEntry {
  id: string
  name: string
  protocol: ProviderProtocol
  baseUrl: string
  defaultModel: string
  models: string[]
  docUrl?: string
  envVars: string[]
  category: ProviderCategory
  recommended: boolean
  requiresConfiguration: boolean
  local?: boolean
  /** True for providers that work without any API key (e.g. Kilo Gateway `kilo-auto/free`). */
  keyless?: boolean
  /** Context window advertised by the provider for its pre-seeded default model. */
  contextWindow?: number
  supportsImages?: boolean
  supportsParallelToolCalls?: boolean
  note?: string
  source: 'curated' | 'models.dev' | 'custom'
}

export interface ProviderConfig {
  enabled: boolean
  pinned: boolean
  baseUrl?: string
  modelId?: string
  route?: ProviderRoute
  extraHeaders?: Record<string, string>
  contextWindow?: number
  maxOutputTokens?: number
  modelsCache?: string[]
}

export interface ProviderConfigPatch {
  enabled?: boolean
  pinned?: boolean
  baseUrl?: string
  modelId?: string
  route?: ProviderRoute
  extraHeaders?: Record<string, string>
  contextWindow?: number
  maxOutputTokens?: number
  modelsCache?: string[]
}

/** Where a provider's credential came from. Never carries the secret itself. */
export type ProviderKeySource = 'vault' | 'env' | 'none'

/** Renderer-safe credential presence: the ONLY shape the renderer ever receives. */
export interface ProviderKeyStatus {
  hasKey: boolean
  source: ProviderKeySource
}

export interface ProviderView extends ProviderCatalogEntry {
  config: ProviderConfig
  hasApiKey: boolean
  configured: boolean
  isCustom: boolean
  keyStatus: ProviderKeyStatus
}

export interface ProviderTestResult {
  ok: boolean
  message: string
  latencyMs?: number
  status?: number
}

export interface ProviderModelsResult {
  ok: boolean
  models?: string[]
  error?: string
}

export interface CustomProviderInput {
  name: string
  protocol: 'openai-compatible' | 'anthropic-messages' | 'google-gemini'
  baseUrl: string
  modelId?: string
  apiKey?: string
  headers?: Record<string, string>
  contextWindow?: number
  maxOutputTokens?: number
}

export interface VaultStatus {
  hasApiKey: boolean
  encryptionAvailable: boolean
  updatedAt?: string
}

export interface WorkspaceInfo {
  root: string
  name: string
  branch?: string | null
}

export interface TreeNode {
  name: string
  path: string
  type: 'file' | 'dir'
  children?: TreeNode[]
}

export interface ContextPin {
  path: string
  kind: 'file' | 'folder'
}

export interface ResolvedPin {
  pin: ContextPin
  content: string
  truncated: boolean
  files: number
}

export interface ToolCall {
  id: string
  name: string
  arguments: string
}

export type ToolStatus =
  | 'running'
  | 'awaiting-approval'
  | 'approved'
  | 'denied'
  | 'done'
  | 'error'

export interface ToolCallRecord extends ToolCall {
  summary?: string
  status: ToolStatus
  result?: string
  images?: ToolImage[]
}

export interface DiffHunk {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}

export type ApprovalTool = 'write_file' | 'apply_diff' | 'run_shell_command' | 'mcp_tool' | 'tool'

export interface ApprovalRequest {
  approvalId: string
  streamId: string
  toolCallId: string
  tool: ApprovalTool
  title: string
  filePath?: string
  command?: string
  cwd?: string
  kind?: 'create' | 'modify'
  hunks?: DiffHunk[]
  original?: string
  proposed?: string
  note?: string
  /** False when the approval cannot be remembered with "Allow for session" (permanent uploads). */
  allowSession?: boolean
}

export type ApprovalChoice = 'once' | 'session' | 'deny'

export interface ApprovalResponse {
  approvalId: string
  choice: ApprovalChoice
  selectedHunks?: number[]
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  reasoning?: string
  reasoningDetails?: unknown
  toolCalls?: ToolCallRecord[]
  turnId?: string
  createdAt: string
  /** Frozen wall-clock duration of the assistant turn, in milliseconds. */
  elapsedMs?: number
  /** How the turn ended, used for the frozen `Worked for` / `Stopped ·` / `Failed ·` label. */
  outcome?: 'done' | 'stopped' | 'failed'
  /** Set when the turn failed, so the inline error card survives a reload of the thread. */
  error?: ChatErrorInfo
  /** Token accounting for the last provider round of the turn (includes cached prompt tokens). */
  usage?: TokenUsage
}

/** Everything the inline error card needs, extracted in the main process. */
export interface ChatErrorInfo {
  message: string
  detail?: string
  code?: string
  status?: number
  providerId?: string
  modelId?: string
  hint?: string
  elapsedMs?: number
}

export interface TokenUsage {
  promptTokens: number
  completionTokens: number
  reasoningTokens?: number
  cachedTokens?: number
  totalTokens: number
}

export interface ChatRequest {
  messages: ChatMessage[]
  providerId?: string
  modelId?: string
  reasoningLevel?: ReasoningLevel
  workspaceRoot?: string
  pins?: ContextPin[]
  /** Conversation mode enforced by the main process: 'chat' is conversational, 'agent' enables the full tool loop. */
  mode?: ChatMode
}

export type ChatStreamEvent =
  | { type: 'chat:text-delta'; streamId: string; text: string }
  | { type: 'chat:reasoning-delta'; streamId: string; text: string }
  | { type: 'chat:usage'; streamId: string; usage: TokenUsage }
  | { type: 'chat:tool-call'; streamId: string; tool: ToolCallRecord }
  | {
      type: 'chat:route'
      streamId: string
      turnId: string
      providerId: string
      providerName: string
      modelId: string
      viaFallback: boolean
    }
  | {
      type: 'chat:notice'
      streamId: string
      text: string
      /** 'failover' renders as a subtle inline pill on the turn; detail is the inspectable real reason. */
      kind?: 'failover' | 'info'
      detail?: string
    }
  | { type: 'chat:steer-applied'; streamId: string; text: string }
  | {
      type: 'chat:tool-update'
      streamId: string
      toolCallId: string
      patch: Partial<ToolCallRecord>
    }
  | { type: 'agent:approval-request'; streamId: string; approval: ApprovalRequest }
  | {
      type: 'agent:approval-resolved'
      streamId: string
      approvalId: string
      choice: ApprovalChoice
    }
  | { type: 'chat:done'; streamId: string; finishReason: string; reasoningDetails?: unknown }
  | { type: 'chat:cancelled'; streamId: string }
  | {
      type: 'chat:error'
      streamId: string
      message: string
      /** Full one-line rendering: reason + code + provider/model + hint. */
      detail?: string
      code?: string
      status?: number
      providerId?: string
      modelId?: string
      hint?: string
    }

export interface TerminalCreateResult {
  available: boolean
  id?: string
  shell: string
  cwd?: string
  error?: string
}

export type TerminalEvent =
  | { type: 'terminal:data'; id: string; data: string }
  | { type: 'terminal:exit'; id: string; exitCode: number }

/* ---------------- Accounts, Google Sign-In & encrypted Drive sync ---------------- */

export type AccountKind = 'local' | 'google'

/** Renderer-safe account profile. Never contains OAuth tokens, refresh tokens or keys. */
export interface AccountProfile {
  /** `local-default` for the guest/local profile, `google-<sub>` for Google accounts. */
  id: string
  kind: AccountKind
  /** Immutable Google subject id — accounts are keyed strictly by sub, never by email. */
  sub?: string
  email?: string
  name?: string
  /** Cached avatar as a CSP-safe data: URL (never an external URL). */
  avatarDataUrl?: string
  addedAt: string
  lastUsedAt?: string
  /** True when the refresh token was revoked/expired (e.g. 7-day Testing-mode expiry). */
  needsReconnect?: boolean
}

export interface GoogleClientConfigStatus {
  configured: boolean
  /** Public OAuth client id (never a secret) — env value or BYO override. */
  clientId: string | null
  clientIdSource: 'byo' | 'env' | 'none'
  clientSecretConfigured: boolean
  /** Safe non-secret diagnostics — the 12 chars immediately before `.apps.googleusercontent.com`. */
  clientIdTail: string | null
  hasEnvClientId: boolean
  /** null when either side is missing; false means the saved BYO Client ID differs from the env one. */
  byoMatchesEnv: boolean | null
  hasClientSecret: boolean
  clientSecretLength: number
  clientSecretPrefixOk: boolean
}

export interface PendingMigration {
  accountId: string
  from: 'local-default'
  sessions: number
  hasSettings: boolean
  hasProviders: boolean
}

export interface AuthStatus {
  activeAccountId: string
  active: AccountProfile
  accounts: AccountProfile[]
  guest: AccountProfile
  google: GoogleClientConfigStatus
  restricted: boolean
  onboardingSeen: boolean
  pendingMigration: PendingMigration | null
  signingIn: boolean
}

export interface AuthActionResult {
  ok: boolean
  status: AuthStatus
  error?: string
  pendingMigration?: PendingMigration | null
}

export interface AuthSignOutInput {
  /** Also delete the local refresh token from safeStorage ("Sign out & forget this device"). */
  forgetDevice?: boolean
  /** Also delete this account's local cache folder under userData/accounts/<id>. */
  deleteLocalData?: boolean
}

export interface AuthMigrationInput {
  accountId: string
  choice: 'merge' | 'fresh'
}

export interface SyncSettings {
  enabled: boolean
  chats: boolean
  settings: boolean
  providers: boolean
  mcp: boolean
  /** Opt-in encrypted key bundle (vault.enc.json). OFF by default. */
  keySync: boolean
}

export type SyncStateLabel =
  | 'disabled'
  | 'guest'
  | 'reauth'
  | 'synced'
  | 'syncing'
  | 'offline'
  | 'error'
  | 'rate_limited'
  | 'quota_full'
  | 'update_required'

export interface KeyVaultStatus {
  enabled: boolean
  unlocked: boolean
  keyCount: number
  existsInCloud?: boolean
  error?: string
}

export interface SyncStatus {
  state: SyncStateLabel
  /**
   * Short human status: `Synced · just now`, `Syncing…`, `Offline — queued`, `Re-auth needed`,
   * `Rate-limited · retrying in Xs`, `Drive storage full`, `Update required (sync paused)`, `Error: <reason>`.
   */
  label: string
  lastSyncedAt: string | null
  syncedCounts: { sessions: number; settings: boolean; providers: boolean; mcp: boolean; vault: boolean }
  /** Local changes waiting for the next push. */
  queued: number
  /** Remaining circuit-breaker cooldown when rate-limited / backing off. */
  retryInMs?: number
  error?: string
  keyVault: KeyVaultStatus
}

export interface SyncExportResult {
  saved: boolean
  path?: string
  error?: string
}

/** Result of "Repair local database" (quarantine corrupt DB, restore last clean backup). */
export interface SyncRecoveryResult {
  ok: boolean
  message: string
  repaired?: boolean
  quarantined?: boolean
  restoredFromBackup?: boolean
  localSchemaVersion?: number
}

/** Result of "Reset sync state (re-pull from cloud)". */
export interface SyncResetResult {
  status: SyncStatus
  message: string
}

/** Result of "Export safe diagnostics". */
export interface SyncDiagnosticsExport {
  saved: boolean
  path?: string
  error?: string
}

export interface KeyVaultActionInput {
  action: 'enable' | 'disable' | 'unlock' | 'lock' | 'rewrap'
  passphrase?: string
}

export type AccountEvent =
  | { type: 'auth:changed'; status: AuthStatus }
  | { type: 'sync:status'; status: SyncStatus }

export type AppEvent = ChatStreamEvent | TerminalEvent | AccountEvent

export interface SessionRecord {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  modelId?: string
  reasoningLevel?: ReasoningLevel
  workspaceRoot?: string
  mode?: ChatMode
  messages: ChatMessage[]
  totalUsage?: TokenUsage
}

export interface SessionSummary {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  messageCount: number
  preview: string
  modelId?: string
  mode?: ChatMode
  totalUsage?: TokenUsage
}

export interface SessionSaveInput {
  id: string
  title?: string
  messages: ChatMessage[]
  modelId?: string
  reasoningLevel?: ReasoningLevel
  workspaceRoot?: string
  mode?: ChatMode
  totalUsage?: TokenUsage
}

export interface SessionTab {
  id: string
  sessionId: string
  title: string
}

export interface TabsUiState {
  tabs: SessionTab[]
  activeTabId: string | null
}

export interface ExportResult {
  saved: boolean
  path?: string
}

export interface NettyApi {
  app: {
    info(): Promise<AppInfo>
    minimize(): Promise<void>
    toggleMaximize(): Promise<boolean>
    close(): Promise<void>
    pickFont(): Promise<CustomFontInfo | null>
    customFont(): Promise<CustomFontInfo | null>
    clearFont(): Promise<void>
  }
  auth: {
    status(): Promise<AuthStatus>
    setClientId(clientId: string | null): Promise<AuthStatus>
    signIn(): Promise<AuthActionResult>
    cancelSignIn(): Promise<void>
    switchAccount(accountId: string): Promise<AuthStatus>
    signOut(input: AuthSignOutInput): Promise<AuthStatus>
    reconnect(): Promise<AuthActionResult>
    resolveMigration(input: AuthMigrationInput): Promise<AuthStatus>
    completeOnboarding(): Promise<AuthStatus>
  }
  sync: {
    status(): Promise<SyncStatus>
    now(): Promise<SyncStatus>
    getSettings(): Promise<SyncSettings>
    setSettings(patch: Partial<SyncSettings>): Promise<SyncSettings>
    keyVault(input: KeyVaultActionInput): Promise<SyncStatus>
    deleteCloudBackup(input: { confirm: string }): Promise<SyncStatus>
    exportBackup(): Promise<SyncExportResult>
    repairDatabase(): Promise<SyncRecoveryResult>
    resetState(): Promise<SyncResetResult>
    exportDiagnostics(): Promise<SyncDiagnosticsExport>
  }
  settings: {
    get(): Promise<Settings>
    update(patch: SettingsPatch): Promise<Settings>
  }
  vault: {
    status(): Promise<VaultStatus>
    setApiKey(apiKey: string): Promise<VaultStatus>
    clearApiKey(): Promise<VaultStatus>
  }
  chat: {
    start(request: ChatRequest): Promise<{ streamId: string }>
    abort(streamId: string): Promise<void>
    steer(streamId: string, text: string): Promise<void>
    onEvent(listener: (event: AppEvent) => void): () => void
  }
  checkpoints: {
    list(): Promise<CheckpointGroup[]>
    rewind(input: { turnId: string; mode: RewindMode }): Promise<RewindResult>
  }
  library: {
    list(): Promise<LibraryItem[]>
    read(id: string): Promise<LibraryReadResult>
    open(id: string): Promise<void>
    delete(id: string): Promise<void>
  }
  models: {
    list(): Promise<ModelInfo[]>
    refresh(): Promise<ModelInfo[]>
  }
  providers: {
    list(): Promise<ProviderView[]>
    update(id: string, patch: ProviderConfigPatch): Promise<ProviderView>
    addCustom(input: CustomProviderInput): Promise<ProviderView>
    removeCustom(id: string): Promise<void>
    setKey(id: string, apiKey: string): Promise<void>
    clearKey(id: string): Promise<void>
    /** Renderer-safe credential presence only: `{ hasKey, source }`, never the key. */
    keyStatus(id: string): Promise<ProviderKeyStatus>
    test(id: string): Promise<ProviderTestResult>
    fetchModels(id: string): Promise<ProviderModelsResult>
  }
  puter: {
    status(): Promise<PuterStatus>
    signIn(): Promise<PuterStatus>
    signOut(): Promise<PuterStatus>
    syncModels(): Promise<PrivateModelSyncResult>
    setModelSlug(id: string, puterModelId: string): Promise<void>
    setModelReasoning(id: string, enabled: boolean | null): Promise<void>
  }
  connectors: {
    status(query?: ConnectorStatusQuery): Promise<McpConnectorStatus[]>
    reconnect(id: NativeConnectorId): Promise<McpConnectorStatus>
    openBlender(): Promise<OpenBlenderResult>
    pickBlenderExecutable(): Promise<string | null>
  }
  workspace: {
    choose(): Promise<WorkspaceInfo | null>
    current(): Promise<WorkspaceInfo | null>
    tree(): Promise<TreeNode[]>
    resolvePins(pins: ContextPin[]): Promise<ResolvedPin[]>
  }
  agent: {
    respond(response: ApprovalResponse): Promise<void>
  }
  sessions: {
    list(): Promise<SessionSummary[]>
    load(id: string): Promise<SessionRecord | null>
    save(input: SessionSaveInput): Promise<SessionSummary>
    delete(id: string): Promise<TabsUiState>
    rename(id: string, title: string): Promise<SessionSummary | null>
    getUi(): Promise<TabsUiState>
    setUi(ui: TabsUiState): Promise<void>
    export(id: string, format: 'md' | 'json'): Promise<ExportResult>
  }
  terminal: {
    create(input: { cols: number; rows: number }): Promise<TerminalCreateResult>
    write(id: string, data: string): void
    resize(id: string, cols: number, rows: number): Promise<void>
    dispose(id: string): Promise<void>
  }
  project: {
    init(): Promise<{ created: boolean; path: string }>
    memory(): Promise<{ content: string | null }>
    doctor(): Promise<DoctorReport>
  }
  skills: {
    list(): Promise<SkillInfo[]>
    create(input: { name: string; description: string; body: string }): Promise<SkillInfo>
    read(name: string): Promise<string>
    update(name: string, body: string): Promise<SkillInfo>
  }
  tools: {
    list(): Promise<ToolCatalogItem[]>
  }
  search: {
    status(): Promise<SearchKeyStatus>
    setKey(provider: SearchProvider, key: string): Promise<SearchKeyStatus>
    clearKey(): Promise<SearchKeyStatus>
  }
  mcp: {
    test(server: McpServerConfig): Promise<McpTestResult>
  }
  plugins: {
    list(): Promise<PluginInfo[]>
    reload(): Promise<PluginInfo[]>
    openFolder(): Promise<string>
    installLocal(): Promise<PluginInfo | null>
    importConfig(): Promise<{ imported: number; skipped: number }>
  }
  onEvent(listener: (event: AppEvent) => void): () => void
}