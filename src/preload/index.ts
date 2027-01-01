import { contextBridge, ipcRenderer } from 'electron'
import type {
  AppEvent,
  ApprovalResponse,
  ChatRequest,
  CheckpointGroup,
  ContextPin,
  CustomProviderInput,
  NettyApi,
  ProviderConfigPatch,
  SessionSaveInput,
  Settings,
  SettingsPatch,
  SkillInfo,
  McpServerConfig,
  McpTestResult,
  McpConnectorStatus,
  ConnectorStatusQuery,
  NativeConnectorId,
  OpenBlenderResult,
  PrivateModelSyncResult,
  PluginInfo,
  LibraryItem,
  LibraryReadResult,
  RewindMode,
  RewindResult,
  SearchProvider,
  TabsUiState,
  ToolCatalogItem,
  TerminalCreateResult,
  DoctorReport,
  AuthMigrationInput,
  AuthSignOutInput,
  KeyVaultActionInput,
  SyncSettings
} from '@shared/types'

function subscribe(listener: (event: AppEvent) => void): () => void {
  const wrapped = (_event: Electron.IpcRendererEvent, value: AppEvent): void => listener(value)
  ipcRenderer.on('netty:event', wrapped)
  return () => ipcRenderer.removeListener('netty:event', wrapped)
}

const api: NettyApi = {
  app: {
    info: () => ipcRenderer.invoke('app:info'),
    minimize: () => ipcRenderer.invoke('app:minimize'),
    toggleMaximize: () => ipcRenderer.invoke('app:toggle-maximize'),
    close: () => ipcRenderer.invoke('app:close'),
    pickFont: () => ipcRenderer.invoke('app:pick-font'),
    customFont: () => ipcRenderer.invoke('app:custom-font'),
    clearFont: () => ipcRenderer.invoke('app:clear-font')
  },
  search: {
    status: () => ipcRenderer.invoke('search:status'),
    setKey: (provider: SearchProvider, key: string) => ipcRenderer.invoke('search:set-key', { provider, key }),
    clearKey: () => ipcRenderer.invoke('search:clear-key')
  },
  tools: {
    list: (): Promise<ToolCatalogItem[]> => ipcRenderer.invoke('tools:list')
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    update: (patch: SettingsPatch) => ipcRenderer.invoke('settings:update', patch)
  },
  vault: {
    status: () => ipcRenderer.invoke('vault:status'),
    setApiKey: (apiKey: string) => ipcRenderer.invoke('vault:set-key', apiKey),
    clearApiKey: () => ipcRenderer.invoke('vault:clear-key')
  },
  auth: {
    status: () => ipcRenderer.invoke('auth:status'),
    setClientId: (clientId: string | null) => ipcRenderer.invoke('auth:set-client-id', clientId),
    signIn: () => ipcRenderer.invoke('auth:sign-in'),
    cancelSignIn: () => ipcRenderer.invoke('auth:cancel-sign-in'),
    switchAccount: (accountId: string) => ipcRenderer.invoke('auth:switch-account', accountId),
    signOut: (input: AuthSignOutInput) => ipcRenderer.invoke('auth:sign-out', input),
    reconnect: () => ipcRenderer.invoke('auth:reconnect'),
    resolveMigration: (input: AuthMigrationInput) => ipcRenderer.invoke('auth:resolve-migration', input),
    completeOnboarding: () => ipcRenderer.invoke('auth:complete-onboarding')
  },
  sync: {
    status: () => ipcRenderer.invoke('sync:status'),
    now: () => ipcRenderer.invoke('sync:now'),
    getSettings: () => ipcRenderer.invoke('sync:get-settings'),
    setSettings: (patch: Partial<SyncSettings>) => ipcRenderer.invoke('sync:set-settings', patch),
    keyVault: (input: KeyVaultActionInput) => ipcRenderer.invoke('sync:key-vault', input),
    deleteCloudBackup: (input: { confirm: string }) => ipcRenderer.invoke('sync:delete-cloud-backup', input),
    exportBackup: () => ipcRenderer.invoke('sync:export-backup'),
    repairDatabase: () => ipcRenderer.invoke('sync:repair-database'),
    resetState: () => ipcRenderer.invoke('sync:reset-state'),
    exportDiagnostics: () => ipcRenderer.invoke('sync:export-diagnostics')
  },
  workspace: {
    choose: () => ipcRenderer.invoke('workspace:choose'),
    current: () => ipcRenderer.invoke('workspace:current'),
    tree: () => ipcRenderer.invoke('workspace:tree'),
    resolvePins: (pins: ContextPin[]) => ipcRenderer.invoke('workspace:resolve-pins', pins)
  },
  models: {
    list: () => ipcRenderer.invoke('models:list'),
    refresh: () => ipcRenderer.invoke('models:refresh')
  },
  providers: {
    list: () => ipcRenderer.invoke('providers:list'),
    update: (id: string, patch: ProviderConfigPatch) => ipcRenderer.invoke('providers:update', { id, patch }),
    addCustom: (input: CustomProviderInput) => ipcRenderer.invoke('providers:add-custom', input),
    removeCustom: (id: string) => ipcRenderer.invoke('providers:remove-custom', id),
    setKey: (id: string, apiKey: string) => ipcRenderer.invoke('providers:set-key', { id, apiKey }),
    clearKey: (id: string) => ipcRenderer.invoke('providers:clear-key', id),
    keyStatus: (id: string) => ipcRenderer.invoke('providers:key-status', id),
    test: (id: string) => ipcRenderer.invoke('providers:test', id),
    fetchModels: (id: string) => ipcRenderer.invoke('providers:fetch-models', id)
  },
  puter: {
    status: () => ipcRenderer.invoke('puter:status'),
    signIn: () => ipcRenderer.invoke('puter:sign-in'),
    signOut: () => ipcRenderer.invoke('puter:sign-out'),
    syncModels: (): Promise<PrivateModelSyncResult> => ipcRenderer.invoke('puter:sync-models'),
    setModelSlug: (id: string, puterModelId: string) => ipcRenderer.invoke('puter:set-model-slug', { id, puterModelId }),
    setModelReasoning: (id: string, enabled: boolean | null) =>
      ipcRenderer.invoke('puter:set-model-reasoning', { id, enabled })
  },
  connectors: {
    status: (query?: ConnectorStatusQuery): Promise<McpConnectorStatus[]> => ipcRenderer.invoke('connectors:status', query),
    reconnect: (id: NativeConnectorId): Promise<McpConnectorStatus> => ipcRenderer.invoke('connectors:reconnect', id),
    openBlender: (): Promise<OpenBlenderResult> => ipcRenderer.invoke('connectors:open-blender'),
    pickBlenderExecutable: (): Promise<string | null> => ipcRenderer.invoke('connectors:pick-blender-executable')
  },
  chat: {
    start: (request: ChatRequest) => ipcRenderer.invoke('chat:start', request),
    abort: (streamId: string) => ipcRenderer.invoke('chat:abort', streamId),
    steer: (streamId: string, text: string) => ipcRenderer.invoke('chat:steer', { streamId, text }),
    onEvent: subscribe
  },
  checkpoints: {
    list: (): Promise<CheckpointGroup[]> => ipcRenderer.invoke('checkpoints:list'),
    rewind: (input: { turnId: string; mode: RewindMode }): Promise<RewindResult> =>
      ipcRenderer.invoke('checkpoints:rewind', input)
  },
  library: {
    list: (): Promise<LibraryItem[]> => ipcRenderer.invoke('library:list'),
    read: (id: string): Promise<LibraryReadResult> => ipcRenderer.invoke('library:read', id),
    open: (id: string) => ipcRenderer.invoke('library:open', id),
    delete: (id: string) => ipcRenderer.invoke('library:delete', id)
  },
  agent: {
    respond: (response: ApprovalResponse) => ipcRenderer.invoke('agent:respond', response)
  },
  sessions: {
    list: () => ipcRenderer.invoke('sessions:list'),
    load: (id: string) => ipcRenderer.invoke('sessions:load', id),
    save: (input: SessionSaveInput) => ipcRenderer.invoke('sessions:save', input),
    delete: (id: string) => ipcRenderer.invoke('sessions:delete', id),
    rename: (id: string, title: string) => ipcRenderer.invoke('sessions:rename', { id, title }),
    getUi: () => ipcRenderer.invoke('sessions:get-ui'),
    setUi: (ui: TabsUiState) => ipcRenderer.invoke('sessions:set-ui', ui),
    export: (id: string, format: 'md' | 'json') => ipcRenderer.invoke('sessions:export', { id, format })
  },
  terminal: {
    create: (input: { cols: number; rows: number }): Promise<TerminalCreateResult> =>
      ipcRenderer.invoke('terminal:create', input),
    write: (id: string, data: string) => ipcRenderer.send('terminal:write', id, data),
    resize: (id: string, cols: number, rows: number) =>
      ipcRenderer.invoke('terminal:resize', { id, cols, rows }),
    dispose: (id: string) => ipcRenderer.invoke('terminal:dispose', id)
  },
  project: {
    init: () => ipcRenderer.invoke('project:init'),
    memory: () => ipcRenderer.invoke('project:memory'),
    doctor: (): Promise<DoctorReport> => ipcRenderer.invoke('project:doctor')
  },
  skills: {
    list: (): Promise<SkillInfo[]> => ipcRenderer.invoke('skills:list'),
    create: (input: { name: string; description: string; body: string }): Promise<SkillInfo> =>
      ipcRenderer.invoke('skills:create', input),
    read: (name: string): Promise<string> => ipcRenderer.invoke('skills:read', name),
    update: (name: string, body: string): Promise<SkillInfo> => ipcRenderer.invoke('skills:update', { name, body })
  },
  mcp: {
    test: (server: McpServerConfig): Promise<McpTestResult> => ipcRenderer.invoke('mcp:test', server)
  },
  plugins: {
    list: (): Promise<PluginInfo[]> => ipcRenderer.invoke('plugins:list'),
    reload: (): Promise<PluginInfo[]> => ipcRenderer.invoke('plugins:list'),
    openFolder: (): Promise<string> => ipcRenderer.invoke('plugins:open-folder'),
    installLocal: (): Promise<PluginInfo | null> => ipcRenderer.invoke('plugins:install-local'),
    importConfig: (): Promise<{ imported: number; skipped: number }> => ipcRenderer.invoke('plugins:import-config')
  },
  onEvent: subscribe
}

contextBridge.exposeInMainWorld('netty', Object.freeze(api))