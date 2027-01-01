import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Electron is mocked so the real main-process account registry, per-account
 * SQLite session store and Guest → Google migration can run against a temp
 * userData folder without launching the app.
 */
const electronState = vi.hoisted(() => ({ userData: '' }))

vi.mock('electron', () => ({
  app: {
    getPath: (name: string) => (name === 'userData' ? electronState.userData : tmpdir())
  }
}))

// Static imports are evaluated after the hoisted vi.mock above.
import {
  accountBackupDir,
  accountDir,
  accountFile,
  accountsRoot,
  accountSubHash,
  googleAccountId,
  isLegacyGoogleAccountId,
  isSafeAccountId,
  sanitizeAccountId,
  GUEST_ACCOUNT_ID
} from '../../src/main/auth/accountPaths'
import {
  accountProfiles,
  activeAccountId,
  activeProfile,
  applyActiveAccount,
  byoClientId,
  initializeAccounts,
  markOnboardingSeen,
  onboardingSeen,
  registerAccountSwitchHook,
  registerGoogleAccount,
  reloadAccountsRegistry,
  removeAccountProfile,
  setByoClientId,
  switchActiveAccount,
  updateAccountProfile
} from '../../src/main/auth/accounts'
import {
  adoptLegacyGuestData,
  backupGuestAccount,
  guestDataSummary,
  guestHasData,
  mergeGuestIntoAccount
} from '../../src/main/auth/migration'
import {
  readSessionRecordsFromDbFile,
  resetSessionStore,
  writeSessionRecordsToDbFile
} from '../../src/main/sessions/store'
import type { SessionRecord } from '../../src/shared/types'
import {
  authAccountIdSchema,
  authClientIdSchema,
  authMigrationSchema,
  authSignOutSchema,
  deleteCloudBackupSchema,
  keyVaultActionSchema,
  sessionRecordSchema,
  syncSettingsPatchSchema
} from '../../src/shared/schemas'
import { payloadContainsSecretKeys } from '../../src/main/auth/authStatus'
import { sanitizeProvidersState, pickSyncableSettings, portableMcpServers, snapshotContainsSecrets } from '../../src/main/sync/syncCore'

const SESSION_ID = '33333333-3333-4333-8333-333333333333'
const NOW = '2026-03-01T12:00:00.000Z'

function makeRecord(overrides: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: SESSION_ID,
    title: 'Guest chat',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-02-01T00:00:00.000Z',
    messages: [
      { id: 'g1', role: 'user', content: 'hello from guest', createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'g2', role: 'assistant', content: 'hi!', createdAt: '2026-01-01T00:00:01.000Z', elapsedMs: 1200, outcome: 'done' }
    ],
    ...overrides
  }
}

const tempDirs: string[] = []

function trackTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

beforeEach(() => {
  electronState.userData = trackTempDir('netty-userdata-')
  reloadAccountsRegistry()
  initializeAccounts()
})

afterEach(() => {
  resetSessionStore()
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // Windows may briefly hold SQLite handles; temp folders are disposable.
    }
  }
})

/* ------------------------------------------------------------------ */
/* Account ids + path isolation                                        */
/* ------------------------------------------------------------------ */

describe('Account ids and per-account path isolation', () => {
  it('keys Google accounts strictly by sha256(sub).slice(0, 24) (never email, never the raw sub) and rejects path-unsafe ids', () => {
    expect(accountSubHash('sub-1')).toMatch(/^[a-f0-9]{24}$/)
    expect(accountSubHash('sub-1')).toHaveLength(24)
    expect(googleAccountId('sub-1')).toBe(`google-${accountSubHash('sub-1')}`)
    expect(googleAccountId('sub-1')).toMatch(/^google-[a-f0-9]{24}$/)
    // The raw Google subject id never appears in the folder/account id.
    expect(googleAccountId('110169484474386276334')).not.toContain('110169484474386276334')
    expect(googleAccountId('110169484474386276334')).toBe(`google-${accountSubHash('110169484474386276334')}`)
    expect(googleAccountId('sub-1')).toBe(googleAccountId('sub-1'))
    expect(googleAccountId('sub-A')).not.toBe(googleAccountId('sub-B'))

    expect(() => googleAccountId('')).toThrow()
    expect(() => googleAccountId('   ')).toThrow()
    expect(() => googleAccountId('../evil')).toThrow()
    expect(() => googleAccountId('sub/with/slash')).toThrow()
    expect(() => googleAccountId('sub with space')).toThrow()
    expect(() => googleAccountId('a'.repeat(81))).toThrow()
    expect(googleAccountId('a'.repeat(80))).toBe(`google-${accountSubHash('a'.repeat(80))}`)

    expect(isSafeAccountId(GUEST_ACCOUNT_ID)).toBe(true)
    expect(isSafeAccountId(googleAccountId('sub_1-A'))).toBe(true)
    // Pre-hardening raw `google-<sub>` ids are no longer safe ids — they are only matched for migration.
    expect(isSafeAccountId('google-sub-1')).toBe(false)
    expect(isLegacyGoogleAccountId('google-sub-1')).toBe(true)
    expect(isLegacyGoogleAccountId(googleAccountId('sub-1'))).toBe(false)
    expect(isLegacyGoogleAccountId(GUEST_ACCOUNT_ID)).toBe(false)
    for (const bad of ['', 'guest', 'local-default ', 'google-', 'google-../x', 'google-a/b', 'google-a\\b', '../local-default', `google-${'a'.repeat(81)}`, 'google-sub-1', null, undefined, 42]) {
      expect(isSafeAccountId(bad)).toBe(false)
      expect(() => sanitizeAccountId(bad)).toThrow()
    }
  })

  it('gives every account its own folder and refuses traversal in file paths', () => {
    const root = 'C:/userdata'
    const idA = googleAccountId('sub-A')
    const idB = googleAccountId('sub-B')
    expect(accountsRoot(root)).toBe(join(root, 'accounts'))
    expect(accountDir(root, GUEST_ACCOUNT_ID)).toBe(join(root, 'accounts', 'local-default'))
    expect(accountDir(root, idA)).toBe(join(root, 'accounts', idA))
    expect(accountDir(root, idA)).not.toBe(accountDir(root, idB))
    expect(accountFile(root, idA, 'sessions.sqlite')).toBe(join(root, 'accounts', idA, 'sessions.sqlite'))

    expect(() => accountDir(root, '../local-default')).toThrow()
    expect(() => accountDir(root, 'google-../../other')).toThrow()
    expect(() => accountFile(root, idA, '..', 'settings.json')).toThrow()
    expect(() => accountFile(root, idA, '../other/settings.json')).toThrow()
    expect(() => accountFile(root, idA, 'sub/dir.json')).toThrow()
    expect(() => accountFile(root, idA, 'sub\\dir.json')).toThrow()
    expect(() => accountFile(root, idA, '')).toThrow()

    const backup = accountBackupDir(root, GUEST_ACCOUNT_ID, '2026-03-01T12:00:00.000Z')
    expect(backup.startsWith(join(root, 'accounts-backups', 'local-default-'))).toBe(true)
    // The timestamp is sanitised for Windows paths (no colons after the drive letter).
    expect(backup.slice(backup.lastIndexOf('local-default-'))).toBe('local-default-2026-03-01T12-00-00-000Z')
  })
})

/* ------------------------------------------------------------------ */
/* Registry: multiple Google accounts + guest                          */
/* ------------------------------------------------------------------ */

describe('Account registry (guest + multiple Google accounts)', () => {
  it('registers two different subs with the same email as separate isolated accounts', async () => {
    const userData = electronState.userData
    const idA = googleAccountId('sub-AAA')
    const idB = googleAccountId('sub-BBB')

    registerGoogleAccount({ id: idA, kind: 'google', sub: 'sub-AAA', email: 'same@example.com', name: 'One', addedAt: NOW })
    registerGoogleAccount({ id: idB, kind: 'google', sub: 'sub-BBB', email: 'same@example.com', name: 'Two', addedAt: NOW })

    const profiles = accountProfiles()
    expect(profiles.map((profile) => profile.id).sort()).toEqual([idA, idB].sort())
    expect(profiles.every((profile) => profile.kind === 'google')).toBe(true)

    // Default active account stays the local guest until explicitly switched.
    expect(activeAccountId()).toBe(GUEST_ACCOUNT_ID)
    expect(activeProfile().id).toBe(GUEST_ACCOUNT_ID)

    // Registering the same sub again updates the profile in place (no duplicate account).
    registerGoogleAccount({ id: idA, kind: 'google', sub: 'sub-AAA', email: 'renamed@example.com', name: 'One Renamed', addedAt: NOW })
    expect(accountProfiles()).toHaveLength(2)
    expect(accountProfiles().find((profile) => profile.id === idA)?.email).toBe('renamed@example.com')

    // Distinct isolated folders exist on disk.
    expect(accountDir(userData, idA)).not.toBe(accountDir(userData, idB))
    expect(existsSync(accountDir(userData, idA))).toBe(true)
    expect(existsSync(accountDir(userData, idB))).toBe(true)
    expect(existsSync(accountDir(userData, GUEST_ACCOUNT_ID))).toBe(true)

    let hookCalls = 0
    registerAccountSwitchHook(() => {
      hookCalls += 1
    })

    await switchActiveAccount(idA)
    expect(activeAccountId()).toBe(idA)
    expect(activeProfile().email).toBe('renamed@example.com')

    await switchActiveAccount(idB)
    expect(activeAccountId()).toBe(idB)
    expect(activeProfile().email).toBe('same@example.com')
    expect(hookCalls).toBeGreaterThanOrEqual(2)

    // Unknown account ids are rejected by the switch path.
    await expect(switchActiveAccount(googleAccountId('unknown-sub'))).rejects.toThrow('Unknown account')
    expect(activeAccountId()).toBe(idB)

    // Profile updates keep needsReconnect as a calm flag.
    const updated = updateAccountProfile(idA, { needsReconnect: true })
    expect(updated?.needsReconnect).toBe(true)
    expect(updateAccountProfile(idA, { needsReconnect: false })?.needsReconnect).toBeUndefined()

    // Persisted registry round-trips through disk.
    reloadAccountsRegistry()
    expect(activeAccountId()).toBe(idB)
    expect(accountProfiles()).toHaveLength(2)
  })

  it('removes a forgotten account and falls back to the guest profile', async () => {
    const userData = electronState.userData
    const id = googleAccountId('sub-forget')
    registerGoogleAccount({ id, kind: 'google', sub: 'sub-forget', email: 'forget@example.com', name: 'Forget', addedAt: NOW })
    await switchActiveAccount(id)
    expect(activeAccountId()).toBe(id)

    removeAccountProfile(id)
    expect(accountProfiles()).toEqual([])
    expect(activeAccountId()).toBe(GUEST_ACCOUNT_ID)
    expect(activeProfile().kind).toBe('local')

    // Removing the guest id is a no-op — guest always exists.
    removeAccountProfile(GUEST_ACCOUNT_ID)
    expect(activeProfile().id).toBe(GUEST_ACCOUNT_ID)

    // The account folder on disk is not silently deleted by registry removal.
    expect(existsSync(accountDir(userData, id))).toBe(true)
  })

  it('stores onboarding + BYO client id (public, not a secret) at device level', () => {
    expect(onboardingSeen()).toBe(false)
    markOnboardingSeen()
    expect(onboardingSeen()).toBe(true)

    expect(byoClientId()).toBeNull()
    setByoClientId('1234567890-abcdef.apps.googleusercontent.com')
    expect(byoClientId()).toBe('1234567890-abcdef.apps.googleusercontent.com')
    reloadAccountsRegistry()
    expect(byoClientId()).toBe('1234567890-abcdef.apps.googleusercontent.com')

    // Invalid client ids are rejected and clear the override.
    setByoClientId('https://evil.example/not a client id')
    expect(byoClientId()).toBeNull()
    setByoClientId('valid-client-id-12345')
    applyActiveAccount(GUEST_ACCOUNT_ID)
    setByoClientId('   ')
    expect(byoClientId()).toBeNull()
  })
})

/* ------------------------------------------------------------------ */
/* Legacy adoption + Guest → Google migration                          */
/* ------------------------------------------------------------------ */

describe('Guest workspace adoption and first-sign-in migration', () => {
  function seedLegacyUserData(): { legacySessionsText: string; legacySettingsText: string; legacyProvidersText: string } {
    const userData = electronState.userData
    const guestRecord = makeRecord()
    const legacySessionsText = JSON.stringify({ sessions: [guestRecord] })
    const legacySettingsText = JSON.stringify({
      providerId: 'openai',
      baseUrl: 'https://api.example.com/v1',
      modelId: 'gpt-test',
      route: 'chat_completions',
      theme: 'dark',
      reasoningLevel: 'high',
      showReasoning: true,
      workspaceRoot: 'C:\\work\\legacy',
      fallbacks: [],
      fallbackChain: true,
      viewDensity: 'normal',
      followSystemTheme: false,
      fontSize: 15,
      readingWidth: 800,
      reducedMotion: false,
      typographyMode: 'all-serif',
      language: 'en',
      recentsOpen: false,
      profile: { displayName: 'Guest User', handle: 'guest', avatarColor: '#d47454', instructions: 'Keep answers short.' }
    })
    const legacyProvidersText = JSON.stringify({
      version: 1,
      overrides: { openai: { enabled: true, pinned: true, baseUrl: 'https://api.example.com/v1', modelId: 'gpt-test' } },
      custom: []
    })
    writeFileSync(join(userData, 'sessions.json'), legacySessionsText, 'utf8')
    writeFileSync(join(userData, 'settings.json'), legacySettingsText, 'utf8')
    writeFileSync(join(userData, 'providers.json'), legacyProvidersText, 'utf8')
    return { legacySessionsText, legacySettingsText, legacyProvidersText }
  }

  it('copies legacy top-level files into the guest account without modifying or deleting the originals', () => {
    const userData = electronState.userData
    const { legacySessionsText, legacySettingsText, legacyProvidersText } = seedLegacyUserData()

    adoptLegacyGuestData(userData)

    // Guest account now owns copies.
    expect(readFileSync(accountFile(userData, GUEST_ACCOUNT_ID, 'settings.json'), 'utf8')).toBe(legacySettingsText)
    expect(readFileSync(accountFile(userData, GUEST_ACCOUNT_ID, 'providers.json'), 'utf8')).toBe(legacyProvidersText)
    const guestRecords = readSessionRecordsFromDbFile(accountFile(userData, GUEST_ACCOUNT_ID, 'sessions.sqlite'))
    expect(guestRecords).toHaveLength(1)
    expect(guestRecords[0].id).toBe(SESSION_ID)
    expect(guestRecords[0].messages).toHaveLength(2)
    expect(guestRecords[0].messages[1].elapsedMs).toBe(1200)
    expect(guestRecords[0].messages[1].outcome).toBe('done')

    // Legacy files remain untouched as backups.
    expect(readFileSync(join(userData, 'sessions.json'), 'utf8')).toBe(legacySessionsText)
    expect(readFileSync(join(userData, 'settings.json'), 'utf8')).toBe(legacySettingsText)
    expect(readFileSync(join(userData, 'providers.json'), 'utf8')).toBe(legacyProvidersText)

    expect(guestDataSummary(userData)).toEqual({ sessions: 1, hasSettings: true, hasProviders: true })
    expect(guestHasData(userData)).toBe(true)

    // Repeated adoption never duplicates sessions or overwrites guest copies.
    adoptLegacyGuestData(userData)
    expect(readSessionRecordsFromDbFile(accountFile(userData, GUEST_ACCOUNT_ID, 'sessions.sqlite'))).toHaveLength(1)
  })

  it('merges guest chats & settings into a Google account, keeps a backup copy and preserves conflicts', () => {
    const userData = electronState.userData
    seedLegacyUserData()
    adoptLegacyGuestData(userData)

    const googleId = googleAccountId('sub-google-1')
    // Pre-existing Google copy of the same session, older than the guest copy.
    const googleDb = accountFile(userData, googleId, 'sessions.sqlite')
    const olderGoogleCopy = makeRecord({
      title: 'Google old copy',
      updatedAt: '2026-01-15T00:00:00.000Z',
      messages: [{ id: 'old-1', role: 'user', content: 'older google content', createdAt: '2026-01-15T00:00:00.000Z' }]
    })
    writeSessionRecordsToDbFile(googleDb, [olderGoogleCopy], { dirty: true })

    const stamp = '2026-03-01T12-00-00-000Z'
    const result = mergeGuestIntoAccount(userData, googleId, stamp)

    // Backup is always made first and kept under accounts-backups/local-default-*.
    expect(result.backupDir).toBe(accountBackupDir(userData, GUEST_ACCOUNT_ID, stamp))
    expect(existsSync(result.backupDir)).toBe(true)
    expect(readFileSync(join(result.backupDir, 'settings.json'), 'utf8')).toContain('"theme":"dark"')
    expect(readSessionRecordsFromDbFile(join(result.backupDir, 'sessions.sqlite'))).toHaveLength(1)

    expect(result.sessionsMerged).toBe(1)
    expect(result.settingsMerged).toBe(true)
    expect(result.providersMerged).toBe(true)

    // Guest data is never deleted by the merge.
    const guestAfter = readSessionRecordsFromDbFile(accountFile(userData, GUEST_ACCOUNT_ID, 'sessions.sqlite'))
    expect(guestAfter).toHaveLength(1)
    expect(guestAfter[0].title).toBe('Guest chat')
    expect(existsSync(accountFile(userData, GUEST_ACCOUNT_ID, 'settings.json'))).toBe(true)

    // Google account: newer guest copy stays active, older Google copy kept as a conflict copy.
    const merged = readSessionRecordsFromDbFile(googleDb)
    expect(merged).toHaveLength(2)
    const active = merged.find((record) => record.id === SESSION_ID)
    expect(active?.title).toBe('Guest chat')
    expect(active?.messages[0].content).toBe('hello from guest')
    const conflict = merged.find((record) => record.id !== SESSION_ID)
    expect(conflict?.title).toBe('Google old copy (conflict copy)')
    expect(conflict?.messages[0].content).toBe('older google content')
    expect(sessionRecordSchema.safeParse(active).success).toBe(true)

    // Settings + provider definitions carried over to the Google account folder.
    const googleSettingsPath = accountFile(userData, googleId, 'settings.json')
    expect(existsSync(googleSettingsPath)).toBe(true)
    const googleSettings = JSON.parse(readFileSync(googleSettingsPath, 'utf8')) as { theme?: string; fontSize?: number }
    expect(googleSettings.theme).toBe('dark')
    expect(googleSettings.fontSize).toBe(15)
    const googleProviders = JSON.parse(readFileSync(accountFile(userData, googleId, 'providers.json'), 'utf8')) as {
      overrides: Record<string, { baseUrl?: string }>
    }
    expect(googleProviders.overrides.openai.baseUrl).toBe('https://api.example.com/v1')

    // Account folders are fully isolated from one another.
    expect(googleDb).not.toBe(accountFile(userData, GUEST_ACCOUNT_ID, 'sessions.sqlite'))
    expect(readdirSync(accountDir(userData, googleId)).length).toBeGreaterThan(0)
  })

  it('backs up the guest folder even when the guest has no legacy files yet', () => {
    const userData = electronState.userData
    const backupDir = backupGuestAccount(userData, 'stamp-1')
    expect(backupDir).toBe(accountBackupDir(userData, GUEST_ACCOUNT_ID, 'stamp-1'))
    expect(existsSync(backupDir)).toBe(true)
    expect(statSync(backupDir).isDirectory()).toBe(true)
    // No guest data yet → summary is empty and hasData is false.
    expect(guestDataSummary(userData)).toEqual({ sessions: 0, hasSettings: false, hasProviders: false })
    expect(guestHasData(userData)).toBe(false)
  })
})

/* ------------------------------------------------------------------ */
/* IPC contract: Zod input validation + no secrets to renderer         */
/* ------------------------------------------------------------------ */

describe('IPC input schemas for auth/sync', () => {
  it('validates account ids, sign-out, migration choices and client ids strictly', () => {
    const hashedId = googleAccountId('sub-1')
    expect(authAccountIdSchema.safeParse(hashedId).success).toBe(true)
    expect(authAccountIdSchema.safeParse('local-default').success).toBe(true)
    expect(authAccountIdSchema.safeParse('google-../x').success).toBe(false)
    expect(authAccountIdSchema.safeParse('google-sub-1').success).toBe(false)
    expect(authAccountIdSchema.safeParse('guest').success).toBe(false)

    expect(authSignOutSchema.safeParse({}).success).toBe(true)
    expect(authSignOutSchema.safeParse({ forgetDevice: true, deleteLocalData: true }).success).toBe(true)
    expect(authSignOutSchema.safeParse({ forgetDevice: 'yes' }).success).toBe(false)
    expect(authSignOutSchema.safeParse({ deleteEverything: true }).success).toBe(false)

    expect(authMigrationSchema.safeParse({ accountId: hashedId, choice: 'merge' }).success).toBe(true)
    expect(authMigrationSchema.safeParse({ accountId: hashedId, choice: 'fresh' }).success).toBe(true)
    expect(authMigrationSchema.safeParse({ accountId: hashedId, choice: 'delete' }).success).toBe(false)
    expect(authMigrationSchema.safeParse({ accountId: 'google-../x', choice: 'merge' }).success).toBe(false)

    expect(authClientIdSchema.safeParse(null).success).toBe(true)
    expect(authClientIdSchema.safeParse('1234-abc.apps.googleusercontent.com').success).toBe(true)
    expect(authClientIdSchema.safeParse('https://evil.example').success).toBe(false)
    expect(authClientIdSchema.safeParse('has space').success).toBe(false)
  })

  it('keeps encrypted key sync off-by-default and enforces min-12 passphrases + typed delete confirmation', () => {
    expect(syncSettingsPatchSchema.safeParse({ keySync: true }).success).toBe(true)
    expect(syncSettingsPatchSchema.safeParse({}).success).toBe(true)
    // Unknown fields are rejected (no way to smuggle tokens through settings patches).
    expect(syncSettingsPatchSchema.safeParse({ keySync: true, refreshToken: 'x' }).success).toBe(false)

    expect(keyVaultActionSchema.safeParse({ action: 'enable', passphrase: 'x'.repeat(12) }).success).toBe(true)
    expect(keyVaultActionSchema.safeParse({ action: 'enable', passphrase: 'x'.repeat(11) }).success).toBe(false)
    expect(keyVaultActionSchema.safeParse({ action: 'lock' }).success).toBe(true)
    expect(keyVaultActionSchema.safeParse({ action: 'enable', passphrase: 'x'.repeat(12), remember: true }).success).toBe(false)
    expect(keyVaultActionSchema.safeParse({ action: 'upload' }).success).toBe(false)

    expect(deleteCloudBackupSchema.safeParse({ confirm: 'DELETE CLOUD BACKUP' }).success).toBe(true)
    expect(deleteCloudBackupSchema.safeParse({ confirm: 'delete cloud backup' }).success).toBe(false)
    expect(deleteCloudBackupSchema.safeParse({ confirm: 'DELETE CLOUD BACKUP', force: true }).success).toBe(false)
  })
})

describe('Renderer IPC surface never carries raw OAuth tokens, refresh tokens or API keys', () => {
  const root = resolve(__dirname, '..', '..')

  function walk(dir: string): string[] {
    const out: string[] = []
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      if (statSync(full).isDirectory()) out.push(...walk(full))
      else if (/\.(ts|tsx)$/.test(entry)) out.push(full)
    }
    return out
  }

  it('preload auth/sync channels match the exact handlers registered in main (and never mention token/secret)', () => {
    const preloadSource = readFileSync(join(root, 'src', 'preload', 'index.ts'), 'utf8')
    const ipcSource = readFileSync(join(root, 'src', 'main', 'ipc.ts'), 'utf8')

    const preloadChannels = new Set(
      [...preloadSource.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((match) => match[1]).filter((name) => /^(auth|sync):/.test(name))
    )
    const handledChannels = new Set(
      [...ipcSource.matchAll(/\bhandle\('([^']+)'/g)].map((match) => match[1]).filter((name) => /^(auth|sync):/.test(name))
    )

    expect([...preloadChannels].sort()).toEqual([...handledChannels].sort())
    expect(preloadChannels.size).toBe(19)
    expect([...preloadChannels].sort()).toEqual(
      [
        'auth:cancel-sign-in',
        'auth:complete-onboarding',
        'auth:reconnect',
        'auth:resolve-migration',
        'auth:set-client-id',
        'auth:sign-in',
        'auth:sign-out',
        'auth:status',
        'auth:switch-account',
        'sync:delete-cloud-backup',
        'sync:export-backup',
        'sync:export-diagnostics',
        'sync:get-settings',
        'sync:key-vault',
        'sync:now',
        'sync:repair-database',
        'sync:reset-state',
        'sync:set-settings',
        'sync:status'
      ].sort()
    )

    // Channel names themselves must never hint at token/secret material moving to the renderer.
    for (const channel of preloadChannels) {
      expect(channel).not.toMatch(/token|secret|password|passphrase|api[-_]?key/i)
    }
    // The main process projects auth status through the allowlist helper.
    expect(ipcSource).toContain("handle('auth:status'")
  })

  it('no renderer, preload or shared source references raw OAuth / client-secret identifiers', () => {
    // (Pre-existing provider panels may name the local `apiKey` the user types for a provider;
    // raw OAuth tokens, refresh tokens and client secrets must never appear anywhere outside main.)
    const oauthIdentifiers = /\b(accessToken|refreshToken|idToken|access_token|refresh_token|id_token|clientSecret|client_secret)\b/
    const files = [
      ...walk(join(root, 'src', 'renderer', 'src')),
      join(root, 'src', 'preload', 'index.ts'),
      join(root, 'src', 'preload', 'index.d.ts'),
      join(root, 'src', 'shared', 'types.ts'),
      join(root, 'src', 'shared', 'schemas.ts')
    ]
    const offenders: string[] = []
    for (const file of files) {
      if (!existsSync(file)) continue
      const source = readFileSync(file, 'utf8')
      const match = source.match(oauthIdentifiers)
      if (match) offenders.push(`${file}: ${match[0]}`)
    }
    expect(offenders).toEqual([])
    // The only allowed secret-adjacent field is the boolean `clientSecretConfigured`.
    expect(readFileSync(join(root, 'src', 'shared', 'types.ts'), 'utf8')).toContain('clientSecretConfigured: boolean')

    // New auth/sync renderer + preload code never handles raw API keys either.
    const authSyncFiles = [
      'src/renderer/src/stores/authStore.ts',
      'src/renderer/src/components/AccountAvatar.tsx',
      'src/renderer/src/components/SyncPill.tsx',
      'src/renderer/src/components/OnboardingScreen.tsx',
      'src/renderer/src/components/MigrationPrompt.tsx',
      'src/renderer/src/features/settings/AccountSyncPanel.tsx',
      'src/preload/index.ts'
    ]
    const keyPattern = /\b(apiKey|api_key|password|passphrase|ciphertext)\b/
    const keyOffenders: string[] = []
    for (const relative of authSyncFiles) {
      const full = join(root, relative)
      if (!existsSync(full)) continue
      // Preload/bridge may type the key-vault `passphrase` request field the user types; the
      // renderer never receives key or passphrase values back (KeyVaultStatus has no such field).
      const source = relative.endsWith('preload/index.ts')
        ? readFileSync(full, 'utf8').split('\n').filter((line) => /'(auth|sync):/.test(line)).join('\n')
        : readFileSync(full, 'utf8')
      const match = source.match(relative.endsWith('AccountSyncPanel.tsx') ? /\b(apiKey|api_key|ciphertext)\b/ : keyPattern)
      if (match) keyOffenders.push(`${relative}: ${match[0]}`)
    }
    expect(keyOffenders).toEqual([])
  })

  it('local backup export payload and sync status payloads contain no secret keys or values', () => {
    const exportPayload = {
      schemaVersion: 1,
      app: 'netty-code',
      exportedAt: NOW,
      account: { id: `google-${accountSubHash('sub-1')}`, kind: 'google', sub: 'sub-1', email: 'ada@example.com', addedAt: NOW },
      settings: pickSyncableSettings({
        providerId: 'openai',
        baseUrl: 'https://api.example.com/v1',
        modelId: 'gpt-test',
        route: 'chat_completions',
        theme: 'dark',
        reasoningLevel: 'high',
        showReasoning: true,
        workspaceRoot: 'C:\\work',
        fallbacks: [],
        fallbackChain: false,
        permissionMode: 'ask',
        profile: { displayName: 'Tess', handle: 'tess', avatarColor: '#d47454', instructions: '' },
        viewDensity: 'normal',
        followSystemTheme: false,
        fontSize: 14,
        readingWidth: 760,
        reducedMotion: false,
        memory: { projectMemory: false, chatMemory: false, autoMemory: false },
        typographyMode: 'claude',
        customFont: '',
        projects: [],
        activeProjectId: '',
        mcpServers: [],
        nativeConnectors: {} as never,
        disabledPlugins: [],
        disabledSkills: [],
        recentsOpen: false,
        language: 'en',
        disabledTools: []
      }),
      providers: sanitizeProvidersState({
        version: 1,
        overrides: {
          openai: {
            enabled: true,
            pinned: false,
            extraHeaders: { Authorization: 'Bearer RAW_EXPORT_SECRET', 'X-Title': 'Netty' }
          }
        },
        custom: []
      }),
      mcpServers: portableMcpServers(
        [
          {
            id: 'tool',
            name: 'Tool',
            transport: 'stdio',
            command: 'C:\\Users\\Ada\\bin\\tool.exe',
            env: { GITHUB_TOKEN: 'RAW_ENV_SECRET', SAFE_FLAG: '1' },
            enabled: true
          }
        ],
        'C:\\Users\\Ada'
      ),
      sessions: [makeRecord()]
    }

    const serialized = JSON.stringify(exportPayload)
    expect(payloadContainsSecretKeys(exportPayload)).toBe(false)
    expect(snapshotContainsSecrets(exportPayload.providers)).toBe(false)
    expect(serialized).not.toContain('RAW_EXPORT_SECRET')
    expect(serialized).not.toContain('RAW_ENV_SECRET')
    expect(serialized).not.toContain('Authorization')
    expect(serialized).not.toContain('GITHUB_TOKEN')
    expect(serialized).not.toContain('C:\\\\Users\\\\Ada')
    expect(serialized).toContain('${USER_HOME}/bin/tool.exe')
  })
})
