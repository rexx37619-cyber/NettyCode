import { net } from 'electron'
import os from 'node:os'
import type { SyncStatus } from '@shared/types'
import { accountDir } from '../auth/accountPaths'
import { activeProfile, activeUserData, registerAccountSwitchHook, updateAccountProfile } from '../auth/accounts'
import { authStatus, onAuthChanged } from '../auth/authService'
import { getFreshAccessToken } from '../auth/googleAuth'
import { getSettings, updateSettings } from '../settings'
import { exportProviderState, importProviderState, resetProviderState } from '../providers/providerRegistry'
import * as sessions from '../sessions/store'
import { exportProviderKeyMap, importProviderKeyMap } from '../security/vault'
import { resetRuntimeStores } from '../runtimeStores'
import {
  DriveSyncEngine,
  authChangeRequiresSync,
  type AuthSyncTransition,
  type SyncAccount,
  type SyncEngineDeps
} from './driveSync'
import { HttpDriveTransport } from './driveClient'
import { appDiagnosticLog } from '../diagnostics/appDiagnostics'

let engine: DriveSyncEngine | null = null
let statusSink: ((status: SyncStatus) => void) | null = null
let hooksRegistered = false
let lastAuthTransition: AuthSyncTransition = { accountId: null, pendingMigrationAccountId: null }

function currentGoogleAccount(): SyncAccount | null {
  const profile = activeProfile()
  if (profile.kind !== 'google' || !profile.sub) return null
  return { accountId: profile.id, sub: profile.sub, accountDir: accountDir(activeUserData(), profile.id) }
}

function registerCacheResetHooks(): void {
  if (hooksRegistered) return
  hooksRegistered = true
  registerAccountSwitchHook(() => {
    try {
      sessions.resetSessionStore()
    } catch {
      // ignore
    }
    try {
      resetProviderState()
    } catch {
      // ignore
    }
    try {
      resetRuntimeStores()
    } catch {
      // ignore
    }
  })
}

/**
 * Wire the Drive sync engine to the Electron main process. `statusSink`
 * forwards status changes to the renderer over `netty:event` (renderer-safe
 * SyncStatus only — never tokens or keys).
 */
export function initDriveSync(statusSinkFn?: (status: SyncStatus) => void): DriveSyncEngine {
  if (statusSinkFn) statusSink = statusSinkFn
  registerCacheResetHooks()
  if (engine) return engine
  const deps: SyncEngineDeps = {
    isOnline: () => {
      try {
        return net.isOnline()
      } catch {
        return true
      }
    },
    getAccessToken: (sub) => getFreshAccessToken(sub),
    getSettings: () => getSettings(),
    updateSettings: (patch) => updateSettings(patch),
    exportProviders: () => exportProviderState(),
    importProviders: (state) => importProviderState(state),
    sessionRows: () => sessions.sessionSyncRows(),
    loadSession: (id) => sessions.loadSession(id),
    upsertSession: (record, options) => sessions.upsertSessionRecord(record, options),
    markSessionsSynced: (entries) => sessions.markSessionsSynced(entries),
    tombstones: () => sessions.listSessionTombstones(),
    clearTombstones: (ids) => sessions.clearSessionTombstones(ids),
    exportProviderKeys: () => exportProviderKeyMap(),
    importProviderKeys: (keys) => importProviderKeyMap(keys),
    clearSyncQueue: () => sessions.clearSyncQueue(),
    syncQueueCount: () => sessions.syncQueueCount(),
    log: (level, message, details) => appDiagnosticLog().append(level, message, details),
    homeDir: os.homedir(),
    env: process.env,
    onStatus: (status) => {
      try {
        statusSink?.(status)
      } catch {
        // renderer may be gone
      }
    },
    onReauthNeeded: () => {
      const profile = activeProfile()
      if (profile.kind === 'google') updateAccountProfile(profile.id, { needsReconnect: true })
    }
  }
  engine = new DriveSyncEngine(deps, new HttpDriveTransport())
  // Account switches wait (bounded) for an in-flight sync pass to settle before the
  // active account id changes, so a sync never reads the next account's stores.
  registerAccountSwitchHook(async () => {
    await engine?.whenIdle()
  })
  const initialAccount = currentGoogleAccount()
  const initialStatus = authStatus()
  engine.configure(initialAccount)
  lastAuthTransition = {
    accountId: initialAccount?.accountId ?? null,
    pendingMigrationAccountId: initialStatus.pendingMigration?.accountId ?? null
  }
  onAuthChanged((status) => {
    const account = currentGoogleAccount()
    engine?.configure(account)
    const next: AuthSyncTransition = {
      accountId: account?.accountId ?? null,
      pendingMigrationAccountId: status.pendingMigration?.accountId ?? null
    }
    // Right after Google sign-in / account switch / migration resolution: automatic
    // short-jitter reconcile — the user never has to click Sync now.
    if (authChangeRequiresSync(lastAuthTransition, next)) engine?.scheduleAutoSyncSoon()
    lastAuthTransition = next
  })
  return engine
}

export function getDriveSync(): DriveSyncEngine {
  if (!engine) return initDriveSync()
  return engine
}