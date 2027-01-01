import { app } from 'electron'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Settings } from '@shared/types'
import { accountFile, GUEST_ACCOUNT_ID } from './auth/accountPaths'
import { activeAccountId, activeUserData } from './auth/accounts'
import { markAccountDataDirty } from './sync/dirtyBus'
import { coerceNativeConnectors, defaultNativeConnectors } from './connectors/config'
import { getRuntimePermissionOverride, setRuntimePermissionOverride } from './permissionState'
import { isRestricted } from './security/restricted'
import { writeJsonAtomic } from './storage/atomicJson'

export const DEFAULT_SETTINGS: Settings = {
  providerId: 'tokenrouter',
  baseUrl: 'https://api.tokenrouter.com/v1',
  modelId: 'deepseek/deepseek-v4.1-flash-1214-free',
  route: 'chat_completions',
  theme: 'dark',
  reasoningLevel: 'medium',
  showReasoning: true,
  workspaceRoot: '',
  fallbacks: [],
  // Automatic quota/429 failover chain across configured/keyless free providers.
  // On by default so a capped provider falls back instead of failing the turn; the
  // Settings → Providers toggle turns it off.
  fallbackChain: true,
  permissionMode: 'ask',
  profile: {
    displayName: 'Local Developer',
    handle: '',
    avatarColor: '#d47454',
    instructions: ''
  },
  viewDensity: 'normal',
  followSystemTheme: false,
  fontSize: 14,
  readingWidth: 780,
  reducedMotion: false,
  memory: {
    projectMemory: true,
    chatMemory: true,
    autoMemory: true
  },
  typographyMode: 'claude',
  customFont: '',
  projects: [],
  activeProjectId: '',
  mcpServers: [],
  nativeConnectors: defaultNativeConnectors(),
  disabledPlugins: [],
  disabledSkills: [],
  recentsOpen: true,
  language: 'en',
  disabledTools: []
}

/** Per-account settings live under `<userData>/accounts/<accountId>/settings.json`. */
function path(): string {
  return accountFile(activeUserData(), activeAccountId(), 'settings.json')
}

/** Legacy single-profile `userData/settings.json` (kept as a backup, never deleted). */
export function legacySettingsPath(userData: string = activeUserData()): string {
  return join(userData, 'settings.json')
}

/**
 * First run after the multi-account upgrade: adopt the legacy top-level
 * settings into the guest account (copy only — the legacy file stays intact).
 */
export function adoptLegacyGuestSettings(userData: string = activeUserData()): boolean {
  try {
    const legacy = legacySettingsPath(userData)
    const guestTarget = accountFile(userData, GUEST_ACCOUNT_ID, 'settings.json')
    if (!existsSync(guestTarget) && existsSync(legacy)) {
      mkdirSync(dirname(guestTarget), { recursive: true })
      copyFileSync(legacy, guestTarget)
      return true
    }
  } catch {
    // best-effort adoption
  }
  return false
}

async function readPersisted(): Promise<Settings> {
  try {
    if (activeAccountId() === GUEST_ACCOUNT_ID) adoptLegacyGuestSettings()
    const stored = JSON.parse(await readFile(path(), 'utf8')) as Partial<Settings>
    return {
      ...DEFAULT_SETTINGS,
      ...stored,
      profile: { ...DEFAULT_SETTINGS.profile, ...(stored.profile ?? {}) },
      memory: { ...DEFAULT_SETTINGS.memory, ...(stored.memory ?? {}) },
      nativeConnectors: coerceNativeConnectors(stored.nativeConnectors)
    }
  } catch {
    return { ...DEFAULT_SETTINGS, nativeConnectors: defaultNativeConnectors() }
  }
}

export async function getSettings(): Promise<Settings> {
  const stored = await readPersisted()
  // Bypass is session-only and never persisted; restricted mode forces Ask.
  const override = getRuntimePermissionOverride()
  const permissionMode = isRestricted() ? 'ask' : (override ?? stored.permissionMode)
  return { ...stored, permissionMode }
}

export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = await getSettings()
  const currentNative = coerceNativeConnectors(current.nativeConnectors)
  const patchNative = patch.nativeConnectors as
    | {
        roblox?: Partial<Settings['nativeConnectors']['roblox']>
        blender?: Partial<Settings['nativeConnectors']['blender']>
      }
    | undefined
  const next: Settings = {
    ...current,
    ...patch,
    profile: { ...current.profile, ...(patch.profile ?? {}) },
    memory: { ...current.memory, ...(patch.memory ?? {}) },
    nativeConnectors: coerceNativeConnectors({
      roblox: { ...currentNative.roblox, ...(patchNative?.roblox ?? {}) },
      blender: {
        ...currentNative.blender,
        ...(patchNative?.blender ?? {}),
        env:
          patchNative?.blender?.env !== undefined
            ? { ...patchNative.blender.env }
            : { ...currentNative.blender.env }
      }
    })
  }
  let toPersist: Settings = next
  if (patch.permissionMode !== undefined) {
    if (patch.permissionMode === 'bypass') {
      if (isRestricted()) {
        setRuntimePermissionOverride(null)
        next.permissionMode = 'ask'
        toPersist = { ...next, permissionMode: 'ask' }
      } else {
        // Persist the previous non-bypass mode; keep Bypass alive in memory for this session only.
        const backing = current.permissionMode === 'bypass' ? 'ask' : current.permissionMode
        setRuntimePermissionOverride('bypass')
        next.permissionMode = 'bypass'
        toPersist = { ...next, permissionMode: backing }
      }
    } else {
      setRuntimePermissionOverride(null)
      if (isRestricted()) {
        next.permissionMode = 'ask'
        toPersist = { ...next, permissionMode: 'ask' }
      }
    }
  }
  await writeJsonAtomic(path(), toPersist, { mode: 0o600, pretty: true })
  markAccountDataDirty('settings')
  if (patch.mcpServers !== undefined) markAccountDataDirty('mcp')
  return next
}
