import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import type {
  ApprovalResponse,
  ChatRequest,
  ContextPin,
  CustomFontInfo,
  CustomProviderInput,
  CheckpointGroup,
  ConnectorStatusQuery,
  ExportResult,
  LibraryItem,
  LibraryReadResult,
  McpServerConfig,
  PluginInfo,
  ProviderConfigPatch,
  RewindMode,
  RewindResult,
  SearchProvider,
  SearchKeyStatus,
  SessionSaveInput,
  Settings,
  SkillInfo,
  TabsUiState,
  ToolCatalogItem,
  WorkspaceInfo
} from '@shared/types'
import {
  apiKeySchema,
  approvalResponseSchema,
  chatRequestSchema,
  customProviderSchema,
  pinsSchema,
  providerConfigPatchSchema,
  providerIdSchema,
  providerKeySchema,
  sessionExportSchema,
  sessionRenameSchema,
  sessionSaveSchema,
  settingsPatchSchema,
  streamIdSchema,
  tabsUiSchema,
  terminalCreateSchema,
  terminalResizeSchema,
  terminalWriteSchema,
  chatSteerSchema,
  rewindSchema,
  searchKeySchema,
  skillNameSchema,
  skillUpdateSchema,
  puterModelSlugSchema,
  puterModelReasoningSchema,
  connectorStatusQuerySchema,
  nativeConnectorIdSchema
} from '@shared/schemas'
import { formatProviderError } from '@shared/errors'
import { setPrivateModelReasoning, setPrivateModelSlug } from '@private-workspace'
import { coerceNativeConnectors } from './connectors/config'
import { getNativeConnectorStatuses, openBlender, reconnectNativeConnector } from './connectors/runtime'
import { getSettings, updateSettings } from './settings'
import { clearApiKey, setApiKey, vaultStatus } from './security/vault'
import { listProvidersWithKeys } from './security/vault'
import { assertTrustedSender } from './security/senderGuard'
import { resolveApproval } from './agent/approvals'
import { abortChatStream, startChatStream } from './agent/loop'
import { queueSteer } from './agent/steering'
import { loadPlugins, loadWorkspaceSkills, parsePluginManifest, readSkillBody, writeSkillBody } from './agent/resources'
import { builtinSkillInfos } from './skills/builtin'
import { listToolCatalog } from './tools'
import { clearCustomFont, pickCustomFont, readCustomFont } from './fonts'
import { clearSearchKey, searchKeyStatus, setSearchKey } from './searchKeys'
import { isRestricted } from './security/restricted'
import { resolveInWorkspace } from './security/pathGuard'
import { checkpointStore, libraryStore } from './runtimeStores'
import { isPrivateUnlocked, listModels, refreshModels, syncPuterModels } from './providers/registry'
import {
  addCustomProvider,
  listProviderViews,
  providerKeyStatus,
  refreshProviderModels,
  removeCustomProvider,
  removeProviderKey,
  storeProviderKey,
  testProviderConnection,
  updateProviderConfig
} from './providers/providerRegistry'
import { disposeMcpPool, testMcpServer } from './mcp'
import { resolveTargets } from './providers/router'
import { activeProfile } from './auth/accounts'
import { publicAccountProfile } from './auth/authStatus'
import {
  authStatus,
  cancelGoogleSignIn,
  completeOnboarding,
  resolveMigration,
  setAccountEventSink,
  setGoogleClientId,
  signInWithGoogleAccount,
  signOutGoogle,
  switchAccount
} from './auth/authService'
import {
  authAccountIdSchema,
  authClientIdSchema,
  authMigrationSchema,
  authSignOutSchema,
  deleteCloudBackupSchema,
  keyVaultActionSchema,
  syncSettingsPatchSchema
} from '@shared/schemas'
import type {
  AuthActionResult,
  AuthMigrationInput,
  AuthSignOutInput,
  KeyVaultActionInput,
  SyncDiagnosticsExport,
  SyncExportResult,
  SyncRecoveryResult,
  SyncResetResult,
  SyncSettings,
  SyncStatus
} from '@shared/types'
import { pickSyncableSettings, portableMcpServers, sanitizeProvidersState } from './sync/syncCore'
import { getDriveSync, initDriveSync } from './sync/syncService'
import { exportProviderState } from './providers/providerRegistry'
import { listAllSessionRecords, repairCurrentAccountDb } from './sessions/store'
import { appDiagnosticLog } from './diagnostics/appDiagnostics'
import { redactDiagnostics } from './diagnostics/diagnosticLog'
import os from 'node:os'
import { puterSignIn, puterSignOut, puterStatus } from './providers/puter'
import { canonicalRoot } from './security/pathGuard'
import { buildTree } from './workspace/tree'
import { resolvePins } from './workspace/pins'
import {
  deleteSession,
  getTabsUi,
  listSessions,
  loadSession,
  renameSession,
  saveSession,
  setTabsUi
} from './sessions/store'
import { exportFilename, sessionToJson, sessionToMarkdown } from './sessions/export'
import {
  createTerminal,
  disposeTerminal,
  loadNodePty,
  resizeTerminal,
  writeTerminal
} from './terminal/pty'

/** Read the current branch from .git/HEAD without spawning git; null when not a repo. */
async function readGitBranch(root: string): Promise<string | null> {
  try {
    const head = (await readFile(join(root, '.git', 'HEAD'), 'utf8')).trim()
    const match = /^ref:\s*refs\/heads\/(.+)$/.exec(head)
    if (match) return match[1]
    if (/^[0-9a-f]{7,40}$/i.test(head)) return head.slice(0, 7)
    return null
  } catch {
    return null
  }
}

export function registerIpc(window: BrowserWindow): () => void {
  const guarded =
    <T extends unknown[], R>(handler: (...args: T) => R | Promise<R>) =>
    async (event: Electron.IpcMainInvokeEvent, ...args: T): Promise<R> => {
      assertTrustedSender(event, window.webContents)
      return handler(...args)
    }

  const channels: string[] = []
  const handle = <T extends unknown[], R>(
    channel: string,
    handler: (...args: T) => R | Promise<R>
  ): void => {
    channels.push(channel)
    ipcMain.handle(channel, guarded(handler))
  }

  const sendEvent = (event: unknown): void => {
    if (window.isDestroyed() || window.webContents.isDestroyed()) return
    window.webContents.send('netty:event', event)
  }
  setAccountEventSink((event) => sendEvent(event))
  initDriveSync((status) => sendEvent({ type: 'sync:status', status }))

  handle('app:info', () => ({ version: app.getVersion(), platform: process.platform, restricted: isRestricted() }))
  handle('app:minimize', () => window.minimize())
  handle('app:toggle-maximize', () => {
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
    return window.isMaximized()
  })
  handle('app:close', () => window.close())
  handle('app:pick-font', async (): Promise<CustomFontInfo | null> => pickCustomFont(window))
  handle('app:custom-font', async (): Promise<CustomFontInfo | null> => {
    const { customFont } = await getSettings()
    return customFont ? readCustomFont(customFont) : null
  })
  handle('app:clear-font', () => clearCustomFont())

  handle('search:status', (): Promise<SearchKeyStatus> => searchKeyStatus())
  handle('search:set-key', (raw: { provider: SearchProvider; key: string }): Promise<SearchKeyStatus> => {
    const parsed = searchKeySchema.parse(raw)
    return setSearchKey(parsed.provider, parsed.key)
  })
  handle('search:clear-key', (): Promise<SearchKeyStatus> => clearSearchKey())
  handle('tools:list', (): ToolCatalogItem[] => listToolCatalog())

  handle('settings:get', getSettings)
  handle('settings:update', (raw: Partial<Settings>) =>
    updateSettings(settingsPatchSchema.parse(raw) as Partial<Settings>)
  )
  handle('vault:status', vaultStatus)
  handle('vault:set-key', (raw: string) => setApiKey(apiKeySchema.parse(raw)))
  handle('vault:clear-key', clearApiKey)

  /* ---------------- Accounts, Google Sign-In & cloud sync ---------------- */

  handle('auth:status', () => authStatus())
  handle('auth:set-client-id', (raw: string | null) => setGoogleClientId(authClientIdSchema.parse(raw)))
  handle('auth:sign-in', (): Promise<AuthActionResult> => signInWithGoogleAccount())
  handle('auth:cancel-sign-in', () => cancelGoogleSignIn())
  handle('auth:switch-account', (raw: string) => switchAccount(authAccountIdSchema.parse(raw)))
  handle('auth:sign-out', (raw: AuthSignOutInput) =>
    signOutGoogle(authSignOutSchema.parse(raw) as AuthSignOutInput)
  )
  handle('auth:reconnect', (): Promise<AuthActionResult> => signInWithGoogleAccount())
  handle('auth:resolve-migration', (raw: AuthMigrationInput) =>
    resolveMigration(authMigrationSchema.parse(raw) as AuthMigrationInput)
  )
  handle('auth:complete-onboarding', () => completeOnboarding())

  handle('sync:status', (): SyncStatus => getDriveSync().status())
  handle('sync:now', (): Promise<SyncStatus> => getDriveSync().syncNow())
  handle('sync:get-settings', (): SyncSettings => getDriveSync().getSyncSettings())
  handle('sync:set-settings', (raw: Partial<SyncSettings>) =>
    getDriveSync().setSyncSettings(syncSettingsPatchSchema.parse(raw) as Partial<SyncSettings>)
  )
  handle('sync:key-vault', (raw: KeyVaultActionInput) =>
    getDriveSync().keyVaultAction(keyVaultActionSchema.parse(raw) as KeyVaultActionInput)
  )
  handle('sync:delete-cloud-backup', (raw: { confirm: string }) => {
    const { confirm } = deleteCloudBackupSchema.parse(raw)
    return getDriveSync().deleteCloudBackup(confirm)
  })
  handle('sync:export-backup', async (): Promise<SyncExportResult> => {
    try {
      const profile = activeProfile()
      const settings = await getSettings()
      const providers = sanitizeProvidersState(await exportProviderState())
      const mcpServers = portableMcpServers(settings.mcpServers ?? [], os.homedir())
      const sessions = listAllSessionRecords()
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
      const payload = {
        schemaVersion: 1,
        app: 'netty-code',
        exportedAt: new Date().toISOString(),
        account: publicAccountProfile(profile),
        settings: pickSyncableSettings(settings),
        providers,
        mcpServers,
        sessions
      }
      const result = await dialog.showSaveDialog(window, {
        title: 'Export local account backup',
        defaultPath: `netty-code-${profile.kind === 'google' ? 'google' : 'local'}-backup-${stamp}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (result.canceled || !result.filePath) return { saved: false }
      await writeFile(result.filePath, JSON.stringify(payload, null, 2), { encoding: 'utf8' })
      return { saved: true, path: result.filePath }
    } catch (error) {
      return { saved: false, error: formatProviderError(error).message }
    }
  })
  handle('sync:repair-database', (): SyncRecoveryResult => {
    const result = repairCurrentAccountDb()
    appDiagnosticLog().info('Local database repair requested', {
      repaired: result.repaired,
      quarantined: result.quarantined,
      restoredFromBackup: result.restoredFromBackup,
      localSchemaVersion: result.localSchemaVersion
    })
    return result
  })
  handle('sync:reset-state', async (): Promise<SyncResetResult> => {
    const result = await getDriveSync().resetSyncState()
    appDiagnosticLog().info('Sync state reset — re-pulling from Google Drive')
    return result
  })
  handle('sync:export-diagnostics', async (): Promise<SyncDiagnosticsExport> => {
    try {
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
      const profile = activeProfile()
      const payload = {
        schemaVersion: 1,
        app: 'netty-code',
        appVersion: app.getVersion(),
        platform: process.platform,
        generatedAt: new Date().toISOString(),
        account: { id: profile.id, kind: profile.kind, needsReconnect: Boolean(profile.needsReconnect) },
        auth: authStatus(),
        sync: getDriveSync().status(),
        logTail: appDiagnosticLog().readTail(128 * 1024)
      }
      // Belt-and-braces: the whole document is passed through the secret redactor before saving.
      const safe = redactDiagnostics(JSON.stringify(payload, null, 2))
      const result = await dialog.showSaveDialog(window, {
        title: 'Export safe diagnostics',
        defaultPath: `netty-code-diagnostics-${stamp}.json`,
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (result.canceled || !result.filePath) return { saved: false }
      await writeFile(result.filePath, safe, { encoding: 'utf8' })
      return { saved: true, path: result.filePath }
    } catch (error) {
      return { saved: false, error: formatProviderError(error).message }
    }
  })

  handle('workspace:choose', async (): Promise<WorkspaceInfo | null> => {
    const result = await dialog.showOpenDialog(window, {
      title: 'Select a workspace folder',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || !result.filePaths[0]) return null
    try {
      const root = await canonicalRoot(result.filePaths[0])
      await updateSettings({ workspaceRoot: root })
      return { root, name: basename(root), branch: await readGitBranch(root) }
    } catch {
      return null
    }
  })
  handle('workspace:current', async (): Promise<WorkspaceInfo | null> => {
    const { workspaceRoot } = await getSettings()
    if (!workspaceRoot) return null
    try {
      const root = await canonicalRoot(workspaceRoot)
      return { root, name: basename(root), branch: await readGitBranch(root) }
    } catch {
      return null
    }
  })
  handle('workspace:tree', async () => {
    const { workspaceRoot } = await getSettings()
    if (!workspaceRoot) return []
    try {
      return await buildTree(workspaceRoot)
    } catch {
      return []
    }
  })
  handle('workspace:resolve-pins', async (raw: ContextPin[]) => {
    const pins = pinsSchema.parse(raw)
    const { workspaceRoot } = await getSettings()
    if (!workspaceRoot || pins.length === 0) return []
    return resolvePins(workspaceRoot, pins)
  })

  handle('models:list', () => listModels())
  handle('models:refresh', () => refreshModels())
  handle('providers:list', () => listProviderViews())
  handle('providers:update', (raw: { id: string; patch: ProviderConfigPatch }) => {
    const id = providerIdSchema.parse(raw?.id)
    return updateProviderConfig(id, providerConfigPatchSchema.parse(raw?.patch ?? {}) as ProviderConfigPatch)
  })
  handle('providers:add-custom', (raw: CustomProviderInput) =>
    addCustomProvider(customProviderSchema.parse(raw) as CustomProviderInput)
  )
  handle('providers:remove-custom', (raw: string) => removeCustomProvider(providerIdSchema.parse(raw)))
  handle('providers:set-key', (raw: { id: string; apiKey: string }) => {
    const parsed = providerKeySchema.parse(raw)
    return storeProviderKey(parsed.id, parsed.apiKey)
  })
  handle('providers:clear-key', (raw: string) => removeProviderKey(providerIdSchema.parse(raw)))
  handle('providers:key-status', (raw: string) => providerKeyStatus(providerIdSchema.parse(raw)))
  handle('providers:test', (raw: string) => testProviderConnection(providerIdSchema.parse(raw)))
  handle('providers:fetch-models', (raw: string) => refreshProviderModels(providerIdSchema.parse(raw)))
  handle('puter:status', () => puterStatus())
  handle('puter:sign-in', () => puterSignIn())
  handle('puter:sign-out', () => puterSignOut())
  handle('puter:sync-models', () => syncPuterModels())
  handle('puter:set-model-slug', (raw: { id: string; puterModelId: string }) => {
    const parsed = puterModelSlugSchema.parse(raw)
    setPrivateModelSlug(parsed.id, parsed.puterModelId)
  })
  handle('puter:set-model-reasoning', (raw: { id: string; enabled: boolean | null }) => {
    const parsed = puterModelReasoningSchema.parse(raw)
    setPrivateModelReasoning(parsed.id, parsed.enabled)
  })

  handle('connectors:status', async (raw?: ConnectorStatusQuery) => {
    const query = connectorStatusQuerySchema.parse(raw ?? {}) as ConnectorStatusQuery
    const settings = await getSettings()
    return getNativeConnectorStatuses(coerceNativeConnectors(settings.nativeConnectors), query)
  })
  handle('connectors:reconnect', async (raw: string) => {
    const id = nativeConnectorIdSchema.parse(raw)
    const settings = await getSettings()
    return reconnectNativeConnector(id, coerceNativeConnectors(settings.nativeConnectors))
  })
  handle('connectors:open-blender', async () => {
    const settings = await getSettings()
    return openBlender(coerceNativeConnectors(settings.nativeConnectors).blender)
  })
  handle('connectors:pick-blender-executable', async (): Promise<string | null> => {
    const picked = await dialog.showOpenDialog(window, {
      title: 'Choose the blender-mcp executable',
      properties: ['openFile'],
      filters: [{ name: 'Executable', extensions: ['exe'] }]
    })
    return picked.canceled || !picked.filePaths[0] ? null : picked.filePaths[0]
  })

  handle('chat:start', async (raw: ChatRequest) => {
    const request = chatRequestSchema.parse(raw)
    const settings = await getSettings()
    const effective: ChatRequest = {
      ...request,
      providerId: request.providerId ?? settings.providerId,
      workspaceRoot: request.workspaceRoot ?? settings.workspaceRoot
    }
    // Validate the provider selection (and fallback chain) before opening a stream so
    // configuration problems surface immediately as a clear message in the UI.
    await resolveTargets(settings, effective)
    const streamId = startChatStream(window.webContents, settings, effective)
    return { streamId }
  })
  handle('chat:abort', (raw: string) => abortChatStream(streamIdSchema.parse(raw)))
  handle('chat:steer', (raw: { streamId: string; text: string }) => {
    const parsed = chatSteerSchema.parse(raw)
    queueSteer(parsed.streamId, parsed.text)
  })
  handle('checkpoints:list', (): Promise<CheckpointGroup[]> => checkpointStore().listGroups())
  handle('checkpoints:rewind', async (raw: { turnId: string; mode: RewindMode }): Promise<RewindResult> => {
    const { turnId, mode } = rewindSchema.parse(raw)
    if (mode === 'conversation') return { restored: [], removed: 0, missing: 0 }
    const { workspaceRoot } = await getSettings()
    if (!workspaceRoot) throw new Error('Open the workspace folder before rewinding files.')
    return checkpointStore().rewind(turnId, async (relPath, existed, content) => {
      try {
        const abs = await resolveInWorkspace(workspaceRoot, relPath)
        if (existed) {
          await mkdir(dirname(abs), { recursive: true })
          await writeFile(abs, content ?? '', 'utf8')
        } else {
          await rm(abs, { force: true })
        }
        return true
      } catch {
        return false
      }
    })
  })
  handle('library:list', (): Promise<LibraryItem[]> => libraryStore().list())
  handle('library:read', async (raw: string): Promise<LibraryReadResult> => {
    const id = streamIdSchema.parse(raw)
    const item = await libraryStore().get(id)
    if (!item) return { ok: false, error: 'Item not found in library.' }
    try {
      const info = await stat(item.path)
      if (!info.isFile()) return { ok: false, error: 'File no longer exists on disk.' }
      if (item.kind === 'image') {
        const ext = extname(item.path).toLowerCase()
        if (ext === '.svg') {
          const buffer = await readFile(item.path)
          return { ok: true, text: buffer.subarray(0, 200_000).toString('utf8') }
        }
        if (info.size > 3_000_000) return { ok: false, error: 'Image is larger than 3 MB — open it in the folder instead.' }
        const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.gif' ? 'image/gif' : ext === '.webp' ? 'image/webp' : ext === '.bmp' ? 'image/bmp' : 'image/png'
        const buffer = await readFile(item.path)
        return { ok: true, dataUrl: `data:${mime};base64,${buffer.toString('base64')}`, truncated: false }
      }
      const buffer = await readFile(item.path)
      const max = 200_000
      return { ok: true, text: buffer.subarray(0, max).toString('utf8'), truncated: buffer.length > max }
    } catch (error) {
      return { ok: false, error: formatProviderError(error).message }
    }
  })
  handle('library:open', async (raw: string) => {
    const id = streamIdSchema.parse(raw)
    const item = await libraryStore().get(id)
    if (!item) throw new Error('Item not found in library.')
    if (!existsSync(item.path)) throw new Error('File no longer exists on disk.')
    shell.showItemInFolder(item.path)
  })
  handle('library:delete', async (raw: string) => {
    const id = streamIdSchema.parse(raw)
    const item = await libraryStore().remove(id)
    if (item?.source === 'export') await rm(item.path, { force: true }).catch(() => undefined)
  })

  handle('agent:respond', (raw: ApprovalResponse) => {
    resolveApproval(approvalResponseSchema.parse(raw))
  })

  handle('sessions:list', () => listSessions())
  handle('sessions:load', (raw: string) => loadSession(streamIdSchema.parse(raw)))
  handle('sessions:save', (raw: SessionSaveInput) =>
    saveSession(sessionSaveSchema.parse(raw) as SessionSaveInput)
  )
  handle('sessions:delete', (raw: string) => deleteSession(streamIdSchema.parse(raw)))
  handle('sessions:rename', (raw: { id: string; title: string }) => {
    const { id, title } = sessionRenameSchema.parse(raw)
    return renameSession(id, title)
  })
  handle('sessions:get-ui', () => getTabsUi())
  handle('sessions:set-ui', (raw: TabsUiState) => setTabsUi(tabsUiSchema.parse(raw) as TabsUiState))
  handle('sessions:export', async (raw: { id: string; format: 'md' | 'json' }): Promise<ExportResult> => {
    const { id, format } = sessionExportSchema.parse(raw)
    const record = await loadSession(id)
    if (!record) throw new Error('Session not found.')
    const text = format === 'md' ? sessionToMarkdown(record) : sessionToJson(record)
    const result = await dialog.showSaveDialog(window, {
      title: 'Export session',
      defaultPath: exportFilename(record, format),
      filters:
        format === 'md'
          ? [{ name: 'Markdown', extensions: ['md'] }]
          : [{ name: 'JSON', extensions: ['json'] }]
    })
    if (result.canceled || !result.filePath) return { saved: false }
    await writeFile(result.filePath, text, 'utf8')
    await libraryStore().add({ title: exportFilename(record, format), path: result.filePath, source: 'export' }).catch(() => undefined)
    return { saved: true, path: result.filePath }
  })

  handle('terminal:create', async (raw: { cols: number; rows: number }) => {
    const { cols, rows } = terminalCreateSchema.parse(raw)
    const { workspaceRoot } = await getSettings()
    return createTerminal(window.webContents, workspaceRoot || null, cols, rows)
  })
  handle('terminal:resize', (raw: { id: string; cols: number; rows: number }) => {
    const { id, cols, rows } = terminalResizeSchema.parse(raw)
    resizeTerminal(window.webContents.id, id, cols, rows)
  })
  handle('terminal:dispose', (raw: string) => {
    disposeTerminal(streamIdSchema.parse(raw), window.webContents.id)
  })

  handle('project:init', async () => {
    const { workspaceRoot } = await getSettings()
    if (!workspaceRoot) throw new Error('Open a workspace folder before running /init.')
    const root = await canonicalRoot(workspaceRoot)
    const target = join(root, 'NETTY.md')
    let created = false
    try {
      await readFile(target, 'utf8')
    } catch {
      const template = [
        '# NETTY.md — project instructions for Netty Code',
        '',
        'Describe how Netty Code should work in this repository. This file is loaded as project memory on every turn.',
        '',
        '## Commands',
        '- Install: ',
        '- Dev: ',
        '- Test: ',
        '',
        '## Conventions',
        '- ',
        '',
        '## Do not touch',
        '- ',
        ''
      ].join('\n')
      await writeFile(target, template, 'utf8')
      created = true
    }
    return { created, path: target }
  })
  handle('project:memory', async () => {
    const { workspaceRoot } = await getSettings()
    if (!workspaceRoot) return { content: null }
    try {
      const root = await canonicalRoot(workspaceRoot)
      const text = await readFile(join(root, 'NETTY.md'), 'utf8').catch(() => null)
      return { content: text }
    } catch {
      return { content: null }
    }
  })
  handle('skills:list', async (): Promise<SkillInfo[]> => {
    const { workspaceRoot, disabledPlugins, disabledSkills } = await getSettings()
    if (isRestricted()) return []
    const disabled = disabledSkills ?? []
    let root: string | null = null
    if (workspaceRoot) {
      try {
        root = await canonicalRoot(workspaceRoot)
      } catch {
        root = null
      }
    }
    if (!root) return builtinSkillInfos(disabled)
    try {
      return await loadWorkspaceSkills(root, disabledPlugins ?? [], disabled, false)
    } catch {
      return builtinSkillInfos(disabled)
    }
  })
  handle('skills:create', async (raw: { name: string; description: string; body: string }): Promise<SkillInfo> => {
    const { workspaceRoot } = await getSettings()
    if (!workspaceRoot) throw new Error('Open a workspace folder before creating a skill.')
    const name = String(raw?.name ?? '').trim()
    const description = String(raw?.description ?? '').trim().slice(0, 400)
    const body = String(raw?.body ?? '').trim().slice(0, 30_000)
    if (!/^[a-z0-9][a-z0-9-_]{1,48}$/i.test(name)) throw new Error('Skill name: 2–49 letters, digits, - or _.')
    if (!description) throw new Error('Add a short description so Netty knows when to use the skill.')
    const root = await canonicalRoot(workspaceRoot)
    const dir = join(root, '.netty', 'skills', name)
    await mkdir(dir, { recursive: true })
    const content = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${body || '# ' + name + '\n\nDescribe the workflow Netty should follow.'}\n`
    const file = join(dir, 'SKILL.md')
    await writeFile(file, content, 'utf8')
    return {
      name,
      description,
      source: 'project',
      path: relative(root, file).split(sep).join('/'),
      tokensEstimate: Math.ceil(content.length / 4)
    }
  })
  handle('skills:read', async (raw: string): Promise<string> => {
    const { workspaceRoot, disabledPlugins, disabledSkills } = await getSettings()
    if (!workspaceRoot) throw new Error('Open a workspace folder first.')
    const name = skillNameSchema.parse(String(raw ?? '').trim())
    return readSkillBody(await canonicalRoot(workspaceRoot), name, disabledPlugins ?? [], disabledSkills ?? [], isRestricted())
  })
  handle('skills:update', async (raw: { name: string; body: string }): Promise<SkillInfo> => {
    const { name, body } = skillUpdateSchema.parse(raw)
    const { workspaceRoot, disabledPlugins, disabledSkills } = await getSettings()
    if (!workspaceRoot) throw new Error('Open a workspace folder first.')
    return writeSkillBody(await canonicalRoot(workspaceRoot), name, body, disabledPlugins ?? [], disabledSkills ?? [], isRestricted())
  })
  handle('mcp:test', async (raw: McpServerConfig) => {
    if (isRestricted()) return { ok: false, error: 'MCP servers are disabled under --restricted.' }
    return testMcpServer(raw)
  })
  handle('mcp:disconnect-all', () => disposeMcpPool())
  handle('plugins:list', async (): Promise<PluginInfo[]> => {
    const { workspaceRoot, disabledPlugins, disabledSkills } = await getSettings()
    if (!workspaceRoot || isRestricted()) return []
    try {
      return (await loadPlugins(await canonicalRoot(workspaceRoot), disabledPlugins ?? [], disabledSkills ?? [])).plugins
    } catch {
      return []
    }
  })
  handle('plugins:open-folder', async (): Promise<string> => {
    const { workspaceRoot } = await getSettings()
    if (!workspaceRoot) throw new Error('Open a workspace folder first.')
    const root = await canonicalRoot(workspaceRoot)
    const dir = join(root, '.netty', 'plugins')
    await mkdir(dir, { recursive: true })
    const error = await shell.openPath(dir)
    if (error) throw new Error(error)
    return dir
  })
  handle('plugins:install-local', async (): Promise<PluginInfo | null> => {
    if (isRestricted()) throw new Error('Plugins are disabled under --restricted.')
    const { workspaceRoot, disabledPlugins, disabledSkills } = await getSettings()
    if (!workspaceRoot) throw new Error('Open a workspace folder before installing a plugin.')
    const picked = await dialog.showOpenDialog(window, {
      title: 'Choose a local plugin folder (must contain plugin.json)',
      properties: ['openDirectory']
    })
    const source = picked.filePaths[0]
    if (picked.canceled || !source) return null
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(join(source, 'plugin.json'), 'utf8'))
    } catch {
      throw new Error('That folder does not contain a readable plugin.json.')
    }
    const root = await canonicalRoot(workspaceRoot)
    const slug = basename(source)
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48)
    const id = slug || `plugin-${Date.now().toString(36)}`
    const parsed = parsePluginManifest(raw, id)
    if (parsed.error || !parsed.plugin) throw new Error(parsed.error ?? 'Invalid plugin.json.')
    const pluginsDir = join(root, '.netty', 'plugins')
    await mkdir(pluginsDir, { recursive: true })
    const dest = join(pluginsDir, id)
    if (resolve(dest) === resolve(source)) throw new Error('That folder is already installed in .netty/plugins.')
    await rm(dest, { recursive: true, force: true })
    await cp(source, dest, {
      recursive: true,
      filter: (src) => !/[\\/](node_modules|\.git)([\\/]|$)/.test(src)
    })
    const plugins = (await loadPlugins(root, disabledPlugins ?? [], disabledSkills ?? [])).plugins
    return plugins.find((plugin) => plugin.id === id) ?? null
  })
  handle('plugins:import-config', async (): Promise<{ imported: number; skipped: number }> => {
    if (isRestricted()) throw new Error('Plugins are disabled under --restricted.')
    const picked = await dialog.showOpenDialog(window, {
      title: 'Import MCP server config (JSON with an mcpServers object)',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (picked.canceled || !picked.filePaths[0]) return { imported: 0, skipped: 0 }
    const text = await readFile(picked.filePaths[0], 'utf8')
    if (text.length > 500_000) throw new Error('Config file is larger than 500 KB.')
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      throw new Error('Config file is not valid JSON.')
    }
    const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
    const parsed = parsePluginManifest({ ...source, name: 'Imported config' }, 'import')
    if (parsed.mcpServers.length === 0) throw new Error('No mcpServers entries found in that config file.')
    const { mcpServers } = await getSettings()
    const existing = mcpServers ?? []
    const existingNames = new Set(existing.map((server) => server.name.toLowerCase()))
    const added: McpServerConfig[] = []
    let skipped = 0
    for (const server of parsed.mcpServers.slice(0, 20)) {
      const name = server.name.replace(/^Imported config:/, 'Imported: ').slice(0, 80)
      if (existingNames.has(name.toLowerCase())) {
        skipped += 1
        continue
      }
      existingNames.add(name.toLowerCase())
      const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36)
      added.push({ ...server, id: `mcp-${slug || 'server'}-${Date.now().toString(36)}-${added.length}`, name, enabled: true })
    }
    if (added.length) await updateSettings({ mcpServers: [...existing, ...added].slice(0, 30) })
    return { imported: added.length, skipped }
  })
  handle('project:doctor', async () => {
    const settings = await getSettings()
    const [providers, keyIds, puter] = await Promise.all([
      listProviderViews(),
      listProvidersWithKeys().catch(() => []),
      puterStatus()
    ])
    const { module: pty } = loadNodePty()
    return {
      providerId: settings.providerId,
      modelId: settings.modelId,
      providerCount: providers.length,
      storedKeys: keyIds.length,
      workspaceRoot: settings.workspaceRoot,
      terminalAvailable: Boolean(pty),
      privateBuild: Boolean(puter.privateBuild),
      puterUnlocked: isPrivateUnlocked(puter)
    }
  })

  const listeners: { channel: string; listener: (...args: any[]) => void }[] = []
  const onTerminalWrite = (event: Electron.IpcMainEvent, rawId: unknown, rawData: unknown): void => {
    try {
      assertTrustedSender(event, window.webContents)
      const id = streamIdSchema.parse(rawId)
      const data = terminalWriteSchema.parse(rawData)
      writeTerminal(window.webContents.id, id, data)
    } catch {
      // Drop malformed or untrusted terminal input silently.
    }
  }
  ipcMain.on('terminal:write', onTerminalWrite)
  listeners.push({ channel: 'terminal:write', listener: onTerminalWrite })

  return () => {
    for (const channel of channels) ipcMain.removeHandler(channel)
    for (const { channel, listener } of listeners) ipcMain.removeListener(channel, listener)
  }
}