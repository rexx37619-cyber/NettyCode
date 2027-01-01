import { randomUUID } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ProviderConfig, SessionRecord, Settings } from '@shared/types'
import { accountBackupDir, accountDir, accountFile, GUEST_ACCOUNT_ID } from './accountPaths'
import {
  adoptLegacySessionsJson,
  countSessionsInDbFile,
  readSessionRecordsFromDbFile,
  writeSessionRecordsToDbFile
} from '../sessions/store'
import { mergeSyncableSettings, pickSyncableSettings } from '../sync/syncCore'

const LEGACY_ADOPTED_FILES = ['settings.json', 'providers.json', 'library.json', 'checkpoints.json'] as const

export interface GuestDataSummary {
  sessions: number
  hasSettings: boolean
  hasProviders: boolean
}

/**
 * Adopt legacy top-level files (`userData/sessions.json`, `settings.json`,
 * `providers.json`, `library.json`, `checkpoints.json`) into the guest account
 * folder as COPIES. The legacy files are never modified or deleted.
 */
export function adoptLegacyGuestData(userData: string): void {
  adoptLegacySessionsJson(userData)
  try {
    for (const name of LEGACY_ADOPTED_FILES) {
      const legacy = join(userData, name)
      const target = accountFile(userData, GUEST_ACCOUNT_ID, name)
      if (!existsSync(target) && existsSync(legacy)) {
        mkdirSync(accountDir(userData, GUEST_ACCOUNT_ID), { recursive: true })
        copyFileSync(legacy, target)
      }
    }
  } catch {
    // best-effort adoption (never deletes the legacy file)
  }
}

export function guestDataSummary(userData: string): GuestDataSummary {
  adoptLegacyGuestData(userData)
  const guestDb = accountFile(userData, GUEST_ACCOUNT_ID, 'sessions.sqlite')
  const sessions = countSessionsInDbFile(guestDb)
  const hasSettings =
    existsSync(accountFile(userData, GUEST_ACCOUNT_ID, 'settings.json')) || existsSync(join(userData, 'settings.json'))
  const hasProviders =
    existsSync(accountFile(userData, GUEST_ACCOUNT_ID, 'providers.json')) || existsSync(join(userData, 'providers.json'))
  return { sessions, hasSettings, hasProviders }
}

export function guestHasData(userData: string): boolean {
  const summary = guestDataSummary(userData)
  return summary.sessions > 0 || summary.hasSettings || summary.hasProviders
}

/** Copy the guest account folder to `accounts-backups/local-default-<stamp>/`. */
export function backupGuestAccount(userData: string, stamp: string = new Date().toISOString()): string {
  adoptLegacyGuestData(userData)
  const source = accountDir(userData, GUEST_ACCOUNT_ID)
  const destination = accountBackupDir(userData, GUEST_ACCOUNT_ID, stamp)
  try {
    if (existsSync(source)) cpSync(source, destination, { recursive: true })
    else mkdirSync(destination, { recursive: true })
  } catch {
    // Backup failures must never delete or block anything.
  }
  return destination
}

export interface MigrationMergeResult {
  backupDir: string
  sessionsMerged: number
  settingsMerged: boolean
  providersMerged: boolean
}

function readSettingsFile(path: string): Partial<Settings> | null {
  try {
    if (!existsSync(path)) return null
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<Settings>
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

/**
 * Merge the guest profile's local chats & settings into a (new) Google account.
 * - Always backs up the guest folder first (never deletes local data).
 * - Sessions: newer copy wins; a losing duplicate is preserved as a
 *   "<title> (conflict copy)" session so zero messages are lost.
 * - Settings: synced UI prefs / provider / fallback order merge onto the target.
 * - Provider definitions: guest overrides/custom providers fill gaps.
 */
export function mergeGuestIntoAccount(userData: string, accountId: string, stamp?: string): MigrationMergeResult {
  adoptLegacyGuestData(userData)
  const backupDir = backupGuestAccount(userData, stamp)
  const guestDb = accountFile(userData, GUEST_ACCOUNT_ID, 'sessions.sqlite')
  const targetDb = accountFile(userData, accountId, 'sessions.sqlite')

  let sessionsMerged = 0
  try {
    const guestRecords = readSessionRecordsFromDbFile(guestDb)
    const targetRecords = readSessionRecordsFromDbFile(targetDb)
    const targetById = new Map(targetRecords.map((record) => [record.id, record]))
    const toWrite: SessionRecord[] = []
    const now = new Date().toISOString()
    for (const guest of guestRecords) {
      const existing = targetById.get(guest.id)
      if (!existing) {
        toWrite.push(guest)
      } else if (guest.updatedAt > existing.updatedAt) {
        // Guest is newer: keep it active, preserve the older Google copy.
        toWrite.push({
          ...existing,
          id: randomUUID(),
          title: `${existing.title.replace(/ \(conflict copy\)$/, '').slice(0, 183).trimEnd()} (conflict copy)`,
          createdAt: now,
          updatedAt: now
        })
        toWrite.push(guest)
      } else if (guest.updatedAt < existing.updatedAt) {
        // Google copy is newer: preserve the guest copy as a conflict copy.
        toWrite.push({
          ...guest,
          id: randomUUID(),
          title: `${guest.title.replace(/ \(conflict copy\)$/, '').slice(0, 183).trimEnd()} (conflict copy)`,
          createdAt: now,
          updatedAt: now
        })
      }
      sessionsMerged += 1
    }
    if (toWrite.length) writeSessionRecordsToDbFile(targetDb, toWrite, { dirty: true })
  } catch {
    // best-effort merge — never destroys guest data
  }

  let settingsMerged = false
  try {
    const guestSettingsPath = accountFile(userData, GUEST_ACCOUNT_ID, 'settings.json')
    const targetSettingsPath = accountFile(userData, accountId, 'settings.json')
    if (existsSync(guestSettingsPath)) {
      mkdirSync(accountDir(userData, accountId), { recursive: true })
      const guestSettings = readSettingsFile(guestSettingsPath)
      const targetSettings = readSettingsFile(targetSettingsPath)
      if (guestSettings && !targetSettings) {
        copyFileSync(guestSettingsPath, targetSettingsPath)
        settingsMerged = true
      } else if (guestSettings && targetSettings) {
        const merged = mergeSyncableSettings(targetSettings as Settings, pickSyncableSettings(guestSettings as Settings))
        writeFileSync(targetSettingsPath, JSON.stringify(merged, null, 2), { encoding: 'utf8', mode: 0o600 })
        settingsMerged = true
      }
    }
  } catch {
    // best-effort
  }

  let providersMerged = false
  try {
    const guestProvidersPath = accountFile(userData, GUEST_ACCOUNT_ID, 'providers.json')
    const targetProvidersPath = accountFile(userData, accountId, 'providers.json')
    if (existsSync(guestProvidersPath)) {
      mkdirSync(accountDir(userData, accountId), { recursive: true })
      if (!existsSync(targetProvidersPath)) {
        copyFileSync(guestProvidersPath, targetProvidersPath)
        providersMerged = true
      } else {
        const guestState = JSON.parse(readFileSync(guestProvidersPath, 'utf8')) as {
          overrides?: Record<string, ProviderConfig>
          custom?: unknown[]
        }
        const targetState = JSON.parse(readFileSync(targetProvidersPath, 'utf8')) as {
          overrides?: Record<string, ProviderConfig>
          custom?: unknown[]
        }
        const customById = new Map<string, unknown>()
        for (const entry of [...(targetState.custom ?? []), ...(guestState.custom ?? [])]) {
          const id = (entry as { id?: string })?.id
          if (id && !customById.has(id)) customById.set(id, entry)
        }
        const merged = {
          version: 1,
          overrides: { ...(guestState.overrides ?? {}), ...(targetState.overrides ?? {}) },
          custom: [...customById.values()]
        }
        writeFileSync(targetProvidersPath, JSON.stringify(merged, null, 2), { encoding: 'utf8', mode: 0o600 })
        providersMerged = true
      }
    }
  } catch {
    // best-effort
  }

  return { backupDir, sessionsMerged, settingsMerged, providersMerged }
}