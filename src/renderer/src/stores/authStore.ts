import { create } from 'zustand'
import type {
  AccountEvent,
  AuthActionResult,
  AuthMigrationInput,
  AuthSignOutInput,
  AuthStatus,
  KeyVaultActionInput,
  SyncDiagnosticsExport,
  SyncExportResult,
  SyncRecoveryResult,
  SyncResetResult,
  SyncSettings,
  SyncStatus
} from '@shared/types'
import { useAppStore } from './appStore'
import { useSessionStore } from './sessionStore'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface AuthState {
  auth: AuthStatus | null
  sync: SyncStatus | null
  syncSettings: SyncSettings | null
  busy: boolean
  error: string | null
  initialized: boolean
  init(): Promise<void>
  refresh(): Promise<void>
  refreshSync(): Promise<void>
  setError(error: string | null): void
  signIn(): Promise<AuthActionResult>
  cancelSignIn(): Promise<void>
  switchAccount(accountId: string): Promise<void>
  signOut(input: AuthSignOutInput): Promise<void>
  reconnect(): Promise<AuthActionResult>
  resolveMigration(input: AuthMigrationInput): Promise<void>
  completeOnboarding(): Promise<void>
  setClientId(clientId: string | null): Promise<void>
  setSyncSettings(patch: Partial<SyncSettings>): Promise<void>
  syncNow(): Promise<void>
  keyVault(input: KeyVaultActionInput): Promise<void>
  deleteCloudBackup(confirm: string): Promise<boolean>
  exportBackup(): Promise<SyncExportResult>
  repairDatabase(): Promise<SyncRecoveryResult>
  resetSyncState(): Promise<SyncResetResult>
  exportDiagnostics(): Promise<SyncDiagnosticsExport>
  handleEvent(event: AccountEvent): void
}

let subscribed = false

async function reloadAccountScopedData(): Promise<void> {
  // Each reload is independent and best-effort so one slow/failing IPC call can never
  // deadlock the others or block the UI from leaving the onboarding screen.
  try {
    await useAppStore.getState().reloadForAccount()
  } catch {
    // keep previous app settings/models; session + sync still reload
  }
  try {
    await useSessionStore.getState().reloadForAccount()
  } catch {
    // keep previous tabs; never blocks account switch
  }
  try {
    await useAuthStore.getState().refreshSync()
  } catch {
    // sync status refresh is best-effort
  }
}

async function flushBeforeSwitch(): Promise<void> {
  try {
    await useSessionStore.getState().flushAndStop()
  } catch {
    // never block an account action on a flush failure
  }
}

export const useAuthStore = create<AuthState>((set, get) => ({
  auth: null,
  sync: null,
  syncSettings: null,
  busy: false,
  error: null,
  initialized: false,

  async init() {
    if (!subscribed) {
      subscribed = true
      window.netty.onEvent((event) => {
        if (event.type === 'auth:changed' || event.type === 'sync:status') get().handleEvent(event)
      })
    }
    if (get().initialized) return
    set({ initialized: true })
    const [auth, sync, syncSettings] = await Promise.all([
      window.netty.auth.status().catch(() => null),
      window.netty.sync.status().catch(() => null),
      window.netty.sync.getSettings().catch(() => null)
    ])
    set({ auth, sync, syncSettings })
  },

  async refresh() {
    const auth = await window.netty.auth.status().catch(() => get().auth)
    set({ auth })
  },

  async refreshSync() {
    const [sync, syncSettings] = await Promise.all([
      window.netty.sync.status().catch(() => get().sync),
      window.netty.sync.getSettings().catch(() => get().syncSettings)
    ])
    set({ sync, syncSettings })
  },

  setError(error) {
    set({ error })
  },

  async signIn() {
    if (get().busy) {
      return { ok: false, status: get().auth as AuthStatus, error: 'A Google sign-in is already in progress.' }
    }
    set({ busy: true, error: null })
    try {
      await flushBeforeSwitch()
      const result = await window.netty.auth.signIn()
      // Apply the IPC payload directly (never rely on the auth:changed event race), and surface
      // any post-/token failure as an inline onboarding error.
      set({
        auth: result.status ?? get().auth,
        error: result.ok ? null : result.error || 'Google sign-in could not be completed. Check the diagnostic log for details.'
      })
      if (result.ok) await reloadAccountScopedData()
      return result
    } catch (error) {
      const message = errorMessage(error)
      set({ error: message })
      return { ok: false, status: get().auth as AuthStatus, error: message }
    } finally {
      set({ busy: false })
      await get().refreshSync().catch(() => undefined)
    }
  },

  async cancelSignIn() {
    await window.netty.auth.cancelSignIn().catch(() => undefined)
  },

  async switchAccount(accountId) {
    if (get().busy || accountId === get().auth?.activeAccountId) return
    set({ busy: true, error: null })
    try {
      await flushBeforeSwitch()
      const status = await window.netty.auth.switchAccount(accountId)
      set({ auth: status })
    } catch (error) {
      set({ error: errorMessage(error) })
    } finally {
      set({ busy: false })
      await get().refreshSync()
    }
  },

  async signOut(input) {
    if (get().busy) return
    set({ busy: true, error: null })
    try {
      await flushBeforeSwitch()
      const status = await window.netty.auth.signOut(input)
      set({ auth: status })
    } catch (error) {
      set({ error: errorMessage(error) })
    } finally {
      set({ busy: false })
      await get().refreshSync()
    }
  },

  async reconnect() {
    if (get().busy) {
      return { ok: false, status: get().auth as AuthStatus, error: 'A Google sign-in is already in progress.' }
    }
    set({ busy: true, error: null })
    try {
      await flushBeforeSwitch()
      const result = await window.netty.auth.reconnect()
      set({
        auth: result.status ?? get().auth,
        error: result.ok ? null : result.error || 'Google sign-in could not be completed. Check the diagnostic log for details.'
      })
      if (result.ok) await reloadAccountScopedData()
      return result
    } catch (error) {
      const message = errorMessage(error)
      set({ error: message })
      return { ok: false, status: get().auth as AuthStatus, error: message }
    } finally {
      set({ busy: false })
      await get().refreshSync().catch(() => undefined)
    }
  },

  async resolveMigration(input) {
    set({ busy: true, error: null })
    try {
      await flushBeforeSwitch()
      const status = await window.netty.auth.resolveMigration(input)
      set({ auth: status })
      await reloadAccountScopedData()
    } catch (error) {
      set({ error: errorMessage(error) })
    } finally {
      set({ busy: false })
    }
  },

  async completeOnboarding() {
    try {
      const status = await window.netty.auth.completeOnboarding()
      set({ auth: status })
    } catch (error) {
      set({ error: errorMessage(error) })
      // Never trap the user on the onboarding screen if persisting the flag fails.
      const current = get().auth
      if (current) set({ auth: { ...current, onboardingSeen: true } })
    }
  },

  async setClientId(clientId) {
    set({ error: null })
    try {
      const status = await window.netty.auth.setClientId(clientId)
      set({ auth: status })
    } catch (error) {
      set({ error: errorMessage(error) })
    }
  },

  async setSyncSettings(patch) {
    try {
      const syncSettings = await window.netty.sync.setSettings(patch)
      set({ syncSettings })
      await get().refreshSync()
    } catch (error) {
      set({ error: errorMessage(error) })
    }
  },

  async syncNow() {
    try {
      const sync = await window.netty.sync.now()
      set({ sync })
    } catch (error) {
      set({ error: errorMessage(error) })
    }
  },

  async keyVault(input) {
    try {
      const sync = await window.netty.sync.keyVault(input)
      const syncSettings = await window.netty.sync.getSettings().catch(() => get().syncSettings)
      set({ sync, syncSettings })
    } catch (error) {
      set({ error: errorMessage(error) })
    }
  },

  async deleteCloudBackup(confirm) {
    set({ error: null })
    try {
      const sync = await window.netty.sync.deleteCloudBackup({ confirm })
      set({ sync })
      return true
    } catch (error) {
      set({ error: errorMessage(error) })
      return false
    }
  },

  async exportBackup() {
    return window.netty.sync.exportBackup()
  },

  async repairDatabase() {
    try {
      return await window.netty.sync.repairDatabase()
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
  },

  async resetSyncState() {
    try {
      const result = await window.netty.sync.resetState()
      set({ sync: result.status })
      return result
    } catch (error) {
      const message = errorMessage(error)
      set({ error: message })
      return { status: get().sync as SyncStatus, message }
    }
  },

  async exportDiagnostics() {
    return window.netty.sync.exportDiagnostics()
  },

  handleEvent(event) {
    if (event.type === 'sync:status') {
      set({ sync: event.status })
      return
    }
    const previous = get().auth?.activeAccountId
    const next = event.status
    set({ auth: next })
    if (previous !== undefined && previous !== next.activeAccountId) {
      void reloadAccountScopedData().catch(() => undefined)
    } else if (next.pendingMigration === null && get().sync === null) {
      void get().refreshSync()
    }
  }
}))
