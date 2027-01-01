import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const electronState = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? electronState.userData : tmpdir())
  },
  net: {
    isOnline: () => true
  },
  safeStorage: {
    isEncryptionAvailable: () => false,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (buffer: Buffer) => buffer.toString('utf8')
  },
  shell: {
    openExternal: async () => true
  }
}))

import { googleAccountId } from '../../src/main/auth/accountPaths'
import {
  initializeAccounts,
  registerGoogleAccount,
  reloadAccountsRegistry,
  setPendingMigration,
  switchActiveAccount
} from '../../src/main/auth/accounts'
import { notifyAuthChanged } from '../../src/main/auth/authService'
import { DriveSyncEngine } from '../../src/main/sync/driveSync'
import { getDriveSync, initDriveSync } from '../../src/main/sync/syncService'

const NOW = '2026-03-01T12:00:00.000Z'
let dir = ''

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'netty-sync-service-'))
  electronState.userData = dir
  mkdirSync(join(dir, 'accounts'), { recursive: true })
  reloadAccountsRegistry()
  initializeAccounts()
})

afterAll(() => {
  try {
    getDriveSync().configure(null)
  } catch {
    // ignore
  }
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    // temp folder is disposable
  }
})

describe('syncService automatic initial sync after sign-in / migration', () => {
  it('schedules an automatic reconcile (no syncNow click) when a Google account signs in and when migration resolves', async () => {
    const scheduleSpy = vi.spyOn(DriveSyncEngine.prototype, 'scheduleAutoSyncSoon')
    try {
      initDriveSync()
      scheduleSpy.mockClear()

      const accountId = googleAccountId('sub-auto-sync')
      registerGoogleAccount({
        id: accountId,
        kind: 'google',
        sub: 'sub-auto-sync',
        email: 'auto@example.com',
        name: 'Auto Sync',
        addedAt: NOW
      })
      await switchActiveAccount(accountId)
      // Simulates the auth:changed emitted by a successful Google sign-in.
      notifyAuthChanged()
      expect(scheduleSpy).toHaveBeenCalledTimes(1)

      // A pending local-default migration alone does not trigger another sync ...
      setPendingMigration({
        accountId,
        from: 'local-default',
        sessions: 2,
        hasSettings: true,
        hasProviders: false
      })
      notifyAuthChanged()
      expect(scheduleSpy).toHaveBeenCalledTimes(1)

      // ... but resolving it does, automatically and without any manual action.
      setPendingMigration(null)
      notifyAuthChanged()
      expect(scheduleSpy).toHaveBeenCalledTimes(2)

      // Unrelated auth status changes (e.g. onboarding seen) do not schedule extra passes.
      notifyAuthChanged()
      expect(scheduleSpy).toHaveBeenCalledTimes(2)
    } finally {
      getDriveSync().configure(null)
      scheduleSpy.mockRestore()
    }
  })
})
