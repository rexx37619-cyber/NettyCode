// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createElement } from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountProfile, AuthActionResult, AuthStatus, PendingMigration } from '../../src/shared/types'
import { AccountAvatar, initialsOf } from '../../src/renderer/src/components/AccountAvatar'
import { MigrationPrompt } from '../../src/renderer/src/components/MigrationPrompt'
import { OnboardingScreen } from '../../src/renderer/src/components/OnboardingScreen'
import { hasCompletedGoogleSignIn, shouldShowOnboarding } from '../../src/renderer/src/lib/authGate'
import { useAppStore } from '../../src/renderer/src/stores/appStore'
import { useAuthStore } from '../../src/renderer/src/stores/authStore'

const NOW = '2026-03-01T12:00:00.000Z'
const GOOGLE_ID = 'google-aaaaaaaaaaaaaaaaaaaaaaaa'
const GUEST: AccountProfile = { id: 'local-default', kind: 'local', name: 'Guest', addedAt: NOW }
const GOOGLE_PROFILE: AccountProfile = {
  id: GOOGLE_ID,
  kind: 'google',
  sub: 'sub-flow',
  email: 'flow@example.com',
  name: 'Flow Tester',
  addedAt: NOW
}

const SEEN_PENDING_MIGRATION: PendingMigration = {
  accountId: GOOGLE_ID,
  from: 'local-default',
  sessions: 3,
  hasSettings: true,
  hasProviders: false
}

function makeStatus(overrides: Partial<AuthStatus> = {}): AuthStatus {
  return {
    activeAccountId: 'local-default',
    active: GUEST,
    accounts: [],
    guest: GUEST,
    google: {
      configured: true,
      clientId: 'test-client-id.apps.googleusercontent.com',
      clientIdSource: 'env',
      clientSecretConfigured: true,
      clientIdTail: 'ent-id',
      hasEnvClientId: true,
      byoMatchesEnv: null,
      hasClientSecret: true,
      clientSecretLength: 35,
      clientSecretPrefixOk: true
    },
    restricted: false,
    onboardingSeen: false,
    pendingMigration: null,
    signingIn: false,
    ...overrides
  }
}

function googleRefreshedStatus(options: { pendingMigration?: PendingMigration | null } = {}): AuthStatus {
  return makeStatus({
    activeAccountId: GOOGLE_ID,
    active: GOOGLE_PROFILE,
    accounts: [GOOGLE_PROFILE],
    onboardingSeen: true,
    pendingMigration: options.pendingMigration ?? null
  })
}

/** Mirrors App.tsx: OnboardingScreen only for a signed-out first run; otherwise app + MigrationPrompt. */
function GateHarness(): React.JSX.Element {
  const auth = useAuthStore((state) => state.auth)
  if (auth && shouldShowOnboarding(auth)) return createElement(OnboardingScreen)
  return createElement(
    'div',
    { 'data-testid': 'app-home' },
    createElement(MigrationPrompt)
  )
}

let signInImpl: () => Promise<AuthActionResult>
let netty: {
  auth: Record<string, ReturnType<typeof vi.fn>>
  sync: Record<string, ReturnType<typeof vi.fn>>
  settings: Record<string, ReturnType<typeof vi.fn>>
  vault: Record<string, ReturnType<typeof vi.fn>>
  puter: Record<string, ReturnType<typeof vi.fn>>
  models: Record<string, ReturnType<typeof vi.fn>>
  providers: Record<string, ReturnType<typeof vi.fn>>
  app: Record<string, ReturnType<typeof vi.fn>>
  skills: Record<string, ReturnType<typeof vi.fn>>
  workspace: Record<string, ReturnType<typeof vi.fn>>
  sessions: Record<string, ReturnType<typeof vi.fn>>
  onEvent: ReturnType<typeof vi.fn>
}

beforeEach(() => {
  if (typeof globalThis.crypto?.randomUUID !== 'function') {
    const fallback = { randomUUID: () => '00000000-0000-4000-8000-000000000000' }
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: fallback })
  }
  signInImpl = async () => ({ ok: true, status: googleRefreshedStatus() })
  netty = {
    onEvent: vi.fn(() => () => undefined),
    auth: {
      status: vi.fn(async () => makeStatus()),
      signIn: vi.fn(async () => signInImpl()),
      reconnect: vi.fn(async () => signInImpl()),
      cancelSignIn: vi.fn(async () => undefined),
      completeOnboarding: vi.fn(async () => makeStatus({ onboardingSeen: true })),
      setClientId: vi.fn(async () => makeStatus()),
      switchAccount: vi.fn(async () => makeStatus()),
      signOut: vi.fn(async () => makeStatus()),
      resolveMigration: vi.fn(async () => makeStatus({ onboardingSeen: true })),
      setClientIdRaw: vi.fn()
    },
    sync: {
      status: vi.fn(async () => ({ state: 'idle' })),
      getSettings: vi.fn(async () => ({ enabled: true }))
    },
    settings: {
      get: vi.fn(async () => ({
        theme: 'dark',
        followSystemTheme: false,
        typographyMode: 'claude',
        fontSize: 14,
        readingWidth: 780,
        reducedMotion: false
      })),
      update: vi.fn(async (patch: unknown) => patch)
    },
    vault: { status: vi.fn(async () => null) },
    puter: { status: vi.fn(async () => null) },
    models: { list: vi.fn(async () => []) },
    providers: { list: vi.fn(async () => []) },
    app: {
      customFont: vi.fn(async () => null),
      info: vi.fn(async () => ({ restricted: false })),
      minimize: vi.fn(),
      toggleMaximize: vi.fn(),
      close: vi.fn()
    },
    skills: { list: vi.fn(async () => []) },
    workspace: { current: vi.fn(async () => null), tree: vi.fn(async () => []) },
    sessions: {
      list: vi.fn(async () => []),
      getUi: vi.fn(async () => ({ tabs: [], activeTabId: null })),
      load: vi.fn(async () => null),
      save: vi.fn(),
      setUi: vi.fn(async () => undefined)
    }
  }
  Object.defineProperty(window, 'netty', { configurable: true, writable: true, value: netty })
  useAuthStore.setState({
    auth: makeStatus(),
    sync: null,
    syncSettings: null,
    busy: false,
    error: null,
    initialized: true
  })
  useAppStore.setState({ settings: null, vault: null, puter: null, models: [], providers: [], skillsCatalog: [] })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('renderer auth gate', () => {
  it('shows onboarding only for a signed-out first run and bypasses it for signed-in/migrating Google accounts', () => {
    expect(shouldShowOnboarding(makeStatus())).toBe(true)
    expect(shouldShowOnboarding(makeStatus({ onboardingSeen: true }))).toBe(false)
    expect(shouldShowOnboarding(null)).toBe(false)

    // A signed-in Google account whose onboarding flag is missing/false must bypass onboarding.
    const staleSignedIn = makeStatus({
      activeAccountId: GOOGLE_ID,
      active: GOOGLE_PROFILE,
      accounts: [GOOGLE_PROFILE],
      onboardingSeen: false
    })
    expect(hasCompletedGoogleSignIn(staleSignedIn)).toBe(true)
    expect(shouldShowOnboarding(staleSignedIn)).toBe(false)

    // A pending local-default migration always bypasses onboarding so MigrationPrompt is visible.
    const stalePending = makeStatus({ onboardingSeen: false, pendingMigration: SEEN_PENDING_MIGRATION })
    expect(hasCompletedGoogleSignIn(stalePending)).toBe(true)
    expect(shouldShowOnboarding(stalePending)).toBe(false)

    // An existing Google account that is active via accounts[] only (active profile snapshot) still bypasses.
    const activeMatched = makeStatus({
      activeAccountId: GOOGLE_ID,
      active: GUEST,
      accounts: [GOOGLE_PROFILE],
      onboardingSeen: false
    })
    expect(shouldShowOnboarding(activeMatched)).toBe(false)
  })

  it('App.tsx wires the gate and MigrationPrompt is never hidden behind OnboardingScreen', () => {
    const appSource = readFileSync(resolve(process.cwd(), 'src', 'renderer', 'src', 'App.tsx'), 'utf8')
    expect(appSource).toContain('shouldShowOnboarding(auth)')
    expect(appSource).not.toContain('if (auth && !auth.onboardingSeen)')
    expect(appSource).toContain('<MigrationPrompt />')
    // ChatHome renders MigrationPrompt too, so after onboarding leaves the dialog is visible.
    const chatHomeBlocks = appSource.split('function ChatHome').length - 1
    expect(chatHomeBlocks).toBe(1)
  })
})

describe('Google sign-in from onboarding leaves the Welcome screen', () => {
  it('renders OnboardingScreen first, then leaves it on a successful sign-in and reloads app/session data', async () => {
    signInImpl = async () => ({ ok: true, status: googleRefreshedStatus() })
    const { container, getByText } = render(createElement(GateHarness))
    expect(container.querySelector('.onboarding-root')).not.toBeNull()
    expect(getByText('Welcome to Netty Code')).toBeTruthy()

    fireEvent.click(container.querySelector('.onboarding-google') as HTMLButtonElement)

    await waitFor(() => {
      expect(container.querySelector('.onboarding-root')).toBeNull()
    })
    expect(container.querySelector('[data-testid="app-home"]')).not.toBeNull()
    expect(container.querySelector('.migration-dialog')).toBeNull()

    // Store updated directly from the IPC payload (no auth:changed event was delivered).
    const state = useAuthStore.getState()
    expect(state.busy).toBe(false)
    expect(state.error).toBeNull()
    expect(state.auth?.active.kind).toBe('google')
    expect(state.auth?.onboardingSeen).toBe(true)

    // Account-scoped data reloaded cleanly: appStore, sessionStore and sync settings.
    expect(netty.settings.get).toHaveBeenCalled()
    expect(netty.sessions.list).toHaveBeenCalled()
    expect(netty.sessions.getUi).toHaveBeenCalled()
    expect(netty.sync.status).toHaveBeenCalled()
    expect(netty.sync.getSettings).toHaveBeenCalled()
  })

  it('renders MigrationPrompt directly (not blocked by OnboardingScreen) when local-default migration is pending', async () => {
    signInImpl = async () => ({ ok: true, status: googleRefreshedStatus({ pendingMigration: SEEN_PENDING_MIGRATION }) })
    const { container, getByText } = render(createElement(GateHarness))
    expect(container.querySelector('.onboarding-root')).not.toBeNull()

    fireEvent.click(container.querySelector('.onboarding-google') as HTMLButtonElement)

    await waitFor(() => {
      expect(container.querySelector('.onboarding-root')).toBeNull()
      expect(container.querySelector('.migration-dialog')).not.toBeNull()
    })
    expect(getByText('Bring your local work into Flow Tester?')).toBeTruthy()
    // OnboardingScreen is gone, so nothing can cover or replace the migration dialog.
    expect(container.querySelector('.onboarding-card')).toBeNull()
    expect(useAuthStore.getState().auth?.pendingMigration?.accountId).toBe(GOOGLE_ID)
  })

  it('an existing active Google account with onboarding unset/false bypasses OnboardingScreen on load', () => {
    useAuthStore.setState({
      auth: makeStatus({
        activeAccountId: GOOGLE_ID,
        active: GOOGLE_PROFILE,
        accounts: [GOOGLE_PROFILE],
        onboardingSeen: false
      })
    })
    const { container } = render(createElement(GateHarness))
    expect(container.querySelector('.onboarding-root')).toBeNull()
    expect(container.querySelector('[data-testid="app-home"]')).not.toBeNull()
  })

  it('shows MigrationPrompt (never OnboardingScreen) for the stale live registry shape', () => {
    useAuthStore.setState({
      auth: makeStatus({
        activeAccountId: GOOGLE_ID,
        active: GOOGLE_PROFILE,
        accounts: [GOOGLE_PROFILE],
        onboardingSeen: false,
        pendingMigration: SEEN_PENDING_MIGRATION
      })
    })
    const { container } = render(createElement(GateHarness))
    expect(container.querySelector('.onboarding-root')).toBeNull()
    expect(container.querySelector('.migration-dialog')).not.toBeNull()
  })
})

describe('post-/token failures surface inline instead of failing silently', () => {
  it('shows the post-token error inside OnboardingScreen when auth:sign-in returns ok:false', async () => {
    const message = 'Google sign-in could not finish after the token exchange (activation failed).'
    signInImpl = async () => ({ ok: false, status: makeStatus(), error: message })
    const { container } = render(createElement(GateHarness))
    fireEvent.click(container.querySelector('.onboarding-google') as HTMLButtonElement)

    await waitFor(() => {
      const errorBox = container.querySelector('.onboarding-error')
      expect(errorBox).not.toBeNull()
      expect(errorBox?.textContent).toContain(message)
    })
    // Still on onboarding so the error is visible and actionable.
    expect(container.querySelector('.onboarding-root')).not.toBeNull()
    expect(container.querySelector('[data-testid="app-home"]')).toBeNull()
    expect(useAuthStore.getState().error).toBe(message)
    expect(useAuthStore.getState().busy).toBe(false)
  })

  it('shows an IPC rejection message inline on OnboardingScreen', async () => {
    signInImpl = async () => {
      throw new Error('IPC channel auth:sign-in failed')
    }
    const { container } = render(createElement(GateHarness))
    fireEvent.click(container.querySelector('.onboarding-google') as HTMLButtonElement)

    await waitFor(() => {
      expect(container.querySelector('.onboarding-error')?.textContent).toContain('IPC channel auth:sign-in failed')
    })
    expect(useAuthStore.getState().busy).toBe(false)
    expect(container.querySelector('.onboarding-root')).not.toBeNull()
  })
})

describe('avatar fallback to initials', () => {
  it('renders initials when the avatar download is absent/failed and the data URL when present', () => {
    expect(initialsOf('Flow Tester')).toBe('FT')
    const withoutAvatar = render(createElement(AccountAvatar, { profile: GOOGLE_PROFILE }))
    expect(withoutAvatar.container.querySelector('img')).toBeNull()
    expect(withoutAvatar.container.textContent).toBe('FT')
    withoutAvatar.unmount()

    const withAvatar = render(
      createElement(AccountAvatar, {
        profile: { ...GOOGLE_PROFILE, avatarDataUrl: 'data:image/png;base64,AQID' }
      })
    )
    const img = withAvatar.container.querySelector('img')
    expect(img).not.toBeNull()
    expect(img?.getAttribute('src')).toBe('data:image/png;base64,AQID')
  })
})
