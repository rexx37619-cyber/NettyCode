import {
  AlertTriangle,
  Check,
  CloudOff,
  Download,
  KeyRound,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserRound,
  UserRoundCheck
} from 'lucide-react'
import { useEffect, useState } from 'react'
import type { AccountProfile, SyncSettings } from '@shared/types'
import { AccountAvatar } from '../../components/AccountAvatar'
import { SyncPill } from '../../components/SyncPill'
import { PERMISSION_LABELS, useAppStore } from '../../stores/appStore'
import { useAuthStore } from '../../stores/authStore'
import { googleClientMismatch, googleCredentialDiagnosticLine } from '../../lib/googleClientDiagnostics'
import { useChatStore } from '../../stores/chatStore'
import { useSessionStore } from '../../stores/sessionStore'

const DEFAULT_SYNC_SETTINGS: SyncSettings = {
  enabled: true,
  chats: true,
  settings: true,
  providers: true,
  mcp: true,
  keySync: false
}

function ToggleRow({
  label,
  description,
  on,
  disabled,
  onChange
}: {
  label: string
  description: string
  on: boolean
  disabled?: boolean
  onChange: () => void
}): React.JSX.Element {
  return (
    <div className={`toggle-row ${disabled ? 'disabled' : ''}`}>
      <div>
        <strong>{label}</strong>
        <small>{description}</small>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        className={`switch ${on ? 'on' : ''}`}
        disabled={disabled}
        onClick={onChange}
      >
        <span />
      </button>
    </div>
  )
}

function accountLabel(profile: AccountProfile): string {
  if (profile.kind === 'google') return profile.name?.trim() || profile.email?.trim() || 'Google account'
  return 'Guest (this device only)'
}

function accountSubLabel(profile: AccountProfile): string {
  if (profile.kind === 'google') {
    if (profile.name && profile.email) return profile.email
    return 'Signed in with Google'
  }
  return 'Local profile · works offline'
}

export function AccountSyncPanel(): React.JSX.Element {
  const authStore = useAuthStore()
  const {
    auth,
    sync,
    syncSettings,
    busy,
    error,
    signIn,
    cancelSignIn,
    reconnect,
    switchAccount,
    signOut,
    setClientId,
    setSyncSettings,
    syncNow,
    keyVault,
    deleteCloudBackup,
    exportBackup,
    repairDatabase,
    resetSyncState,
    exportDiagnostics
  } = authStore
  const { settings, providers, puter, showToast, openSettings, setSearchOpen } = useAppStore()
  const chatUsage = useChatStore((state) => state.usage)
  const summaries = useSessionStore((state) => state.summaries)

  const [clientIdDraft, setClientIdDraft] = useState('')
  const [pass1, setPass1] = useState('')
  const [pass2, setPass2] = useState('')
  const [unlockPass, setUnlockPass] = useState('')
  const [rewrapOpen, setRewrapOpen] = useState(false)
  const [rewrap1, setRewrap1] = useState('')
  const [rewrap2, setRewrap2] = useState('')
  const [keySyncSetupOpen, setKeySyncSetupOpen] = useState(false)
  const [deleteConfirm, setDeleteConfirm] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)

  const configuredClientId = auth?.google.clientId ?? null
  useEffect(() => {
    setClientIdDraft(configuredClientId ?? '')
  }, [configuredClientId])

  if (!auth || !settings) {
    return (
      <div className="settings-section">
        <div className="section-title">
          <h3>Account &amp; Sync</h3>
          <p>Loading account…</p>
        </div>
      </div>
    )
  }

  const active = auth.active
  const isGoogle = active.kind === 'google'
  const google = auth.google
  const effectiveSync = syncSettings ?? DEFAULT_SYNC_SETTINGS
  const keyVaultStatus = sync?.keyVault
  const counts = sync?.syncedCounts
  const privateBuild = Boolean(puter?.privateBuild)
  const activeProviderName = (() => {
    if (settings.providerId === 'puter') return 'Puter Private Workspace'
    const provider = providers.find((item) => item.id === settings.providerId)
    return provider?.name ?? settings.providerId
  })()
  const switchTargets: AccountProfile[] = [auth.guest, ...auth.accounts.filter((item) => item.id !== auth.guest.id)]

  const saveClientId = async (): Promise<void> => {
    const value = clientIdDraft.trim() || null
    await setClientId(value)
    const next = useAuthStore.getState().auth?.google
    showToast(
      next?.configured
        ? `Google Client ID saved (source: ${next.clientIdSource === 'byo' ? 'this device' : 'environment'}).`
        : 'Client ID override cleared — no Google Client ID is configured.'
    )
  }

  const resetToEnvClientId = async (): Promise<void> => {
    setClientIdDraft('')
    await setClientId(null)
    const next = useAuthStore.getState().auth?.google
    showToast(
      next?.hasEnvClientId
        ? 'Saved override cleared — using NETTY_GOOGLE_CLIENT_ID from the environment.'
        : 'Saved Client ID override cleared — no Google Client ID is configured.'
    )
  }

  const enableKeySync = async (): Promise<void> => {
    setLocalError(null)
    if (pass1.length < 12) {
      setLocalError('Use a sync passphrase of at least 12 characters.')
      return
    }
    if (pass1 !== pass2) {
      setLocalError('The passphrases do not match.')
      return
    }
    await keyVault({ action: 'enable', passphrase: pass1 })
    const next = useAuthStore.getState().sync?.keyVault
    if (next?.unlocked) {
      setPass1('')
      setPass2('')
      setKeySyncSetupOpen(false)
      showToast('Encrypted key sync is on — provider keys are encrypted before upload.')
    } else if (next?.error) {
      setLocalError(next.error)
    }
  }

  const unlockKeyVault = async (): Promise<void> => {
    setLocalError(null)
    if (!unlockPass) {
      setLocalError('Enter your sync passphrase to unlock keys on this device.')
      return
    }
    await keyVault({ action: 'unlock', passphrase: unlockPass })
    const next = useAuthStore.getState().sync?.keyVault
    if (next?.unlocked) {
      setUnlockPass('')
      showToast(`Unlocked — ${next.keyCount} provider key${next.keyCount === 1 ? '' : 's'} loaded on this device.`)
    } else if (next?.error) {
      setLocalError(next.error)
    }
  }

  const rewrapKeyVault = async (): Promise<void> => {
    setLocalError(null)
    if (rewrap1.length < 12) {
      setLocalError('Use a new passphrase of at least 12 characters.')
      return
    }
    if (rewrap1 !== rewrap2) {
      setLocalError('The new passphrases do not match.')
      return
    }
    await keyVault({ action: 'rewrap', passphrase: rewrap1 })
    const next = useAuthStore.getState().sync?.keyVault
    if (next?.unlocked) {
      setRewrap1('')
      setRewrap2('')
      setRewrapOpen(false)
      showToast('Sync passphrase changed — the encrypted vault was re-encrypted.')
    } else if (next?.error) {
      setLocalError(next.error)
    }
  }

  const turnOffKeySync = async (): Promise<void> => {
    if (
      !window.confirm(
        'Turn off encrypted key sync and delete the encrypted key vault from Google Drive?\n\nThe API keys already saved on this device are not deleted.'
      )
    ) {
      return
    }
    await keyVault({ action: 'disable' })
    setKeySyncSetupOpen(false)
    showToast('Encrypted key sync is off and the cloud key vault was removed.')
  }

  const handleDeleteCloudBackup = async (): Promise<void> => {
    if (deleteConfirm !== 'DELETE CLOUD BACKUP') return
    const ok = await deleteCloudBackup(deleteConfirm)
    if (ok) {
      setDeleteConfirm('')
      showToast('Cloud backup deleted from your Google Drive appDataFolder. Local data is untouched.')
    }
  }

  const handleExport = async (): Promise<void> => {
    const result = await exportBackup()
    if (result.saved && result.path) showToast(`Local account backup exported to ${result.path}`)
    else if (result.error) showToast(`Export failed: ${result.error}`)
  }

  const handleRepairDatabase = async (): Promise<void> => {
    const result = await repairDatabase()
    showToast(result.message)
  }

  const handleResetSyncState = async (): Promise<void> => {
    const ok = window.confirm(
      'Reset sync state and re-pull from the cloud?\n\nNetty Code forgets what it last synced (manifest, collection and session hashes) and pulls the latest state from Google Drive again. Local chats and settings are NOT deleted.'
    )
    if (!ok) return
    const result = await resetSyncState()
    showToast(result.message)
  }

  const handleExportDiagnostics = async (): Promise<void> => {
    const result = await exportDiagnostics()
    if (result.saved && result.path) showToast(`Safe diagnostics exported to ${result.path}`)
    else if (result.error) showToast(`Diagnostics export failed: ${result.error}`)
  }

  const signOutActive = async (forgetDevice: boolean): Promise<void> => {
    if (forgetDevice) {
      const ok = window.confirm(
        'Sign out and forget this device?\n\nNetty Code removes the stored Google sign-in for this account on this PC and deletes its local cache folder. Your cloud backup in Google Drive is NOT deleted.'
      )
      if (!ok) return
      await signOut({ forgetDevice: true, deleteLocalData: true })
      showToast('Signed out and forgot this device — back on the Guest profile.')
    } else {
      await signOut({})
      showToast('Signed out — back on the Guest profile. Switch back any time without signing in again.')
    }
  }

  return (
    <div className="settings-section account-sync">
      <div className="section-title">
        <h3>Account &amp; Sync</h3>
        <p>
          Sign in with Google to sync chats, settings and provider definitions between devices through the hidden{' '}
          <code>appDataFolder</code> in your own Google Drive. Every account gets its own isolated local workspace; Guest always works
          offline.
        </p>
      </div>

      {/* ---------------- Account card ---------------- */}
      <div className="account-sync-card">
        <AccountAvatar profile={active} size={46} color={settings.profile?.avatarColor || '#d47454'} />
        <div className="account-sync-id">
          <strong>{isGoogle ? accountLabel(active) : settings.profile?.displayName?.trim() || 'Guest'}</strong>
          <span>{isGoogle ? accountSubLabel(active) : 'Local profile · not signed in to Google'}</span>
          <div className="account-sync-chips">
            {isGoogle ? (
              <span className="mini-chip ok">
                <UserRoundCheck size={11} /> Google account
              </span>
            ) : (
              <span className="mini-chip">
                <UserRound size={11} /> Guest · local only
              </span>
            )}
            {active.needsReconnect && (
              <span className="mini-chip warn">
                <AlertTriangle size={11} /> Reconnect Google
              </span>
            )}
            {isGoogle && <SyncPill sync={sync} />}
          </div>
        </div>
        <div className="account-sync-card-actions">
          {!isGoogle && (
            <button
              type="button"
              className="primary-button small"
              disabled={busy || auth.signingIn}
              onClick={() => (auth.signingIn ? void cancelSignIn() : void signIn())}
            >
              {auth.signingIn ? 'Cancel sign-in' : 'Sign in with Google'}
            </button>
          )}
          {isGoogle && active.needsReconnect && (
            <button type="button" className="primary-button small" disabled={busy || auth.signingIn} onClick={() => void reconnect()}>
              {auth.signingIn ? 'Waiting for browser…' : 'Reconnect Google'}
            </button>
          )}
          {isGoogle && auth.signingIn && (
            <button type="button" className="secondary-button small" onClick={() => void cancelSignIn()}>
              Cancel sign-in
            </button>
          )}
          {isGoogle && !active.needsReconnect && (
            <button type="button" className="secondary-button small" disabled={busy} onClick={() => void signOutActive(false)}>
              <LogOut size={13} /> Sign out
            </button>
          )}
          {isGoogle && (
            <button type="button" className="secondary-button small danger-outline" disabled={busy} onClick={() => void signOutActive(true)}>
              Sign out &amp; forget this device
            </button>
          )}
        </div>
      </div>

      {isGoogle && active.needsReconnect && (
        <div className="inline-warning" role="alert">
          <AlertTriangle size={15} />
          <span>
            Your Google sign-in expired or was revoked (Google Testing-mode refresh tokens expire after 7 days). Click{' '}
            <strong>Reconnect Google</strong> — nothing on this device is lost, and queued changes sync once you are back in.
          </span>
        </div>
      )}

      {!google.configured && (
        <div className="inline-warning">
          <AlertTriangle size={15} />
          <span>
            No Google OAuth Client ID is configured yet. Paste a Desktop app Client ID below (or set{' '}
            <code>NETTY_GOOGLE_CLIENT_ID</code>) to enable Google sign-in.
          </span>
        </div>
      )}

      {auth.signingIn && (
        <div className="settings-info-card">
          <RefreshCw size={15} />
          <div>
            <strong>Waiting for your browser…</strong>
            <span>Finish choosing your Google account in the browser tab that opened. This times out after 3 minutes.</span>
          </div>
        </div>
      )}

      {error && (
        <div className="onboarding-error" role="alert">
          {error}
        </div>
      )}

      {/* ---------------- Switch account ---------------- */}
      <div className="account-switch-list">
        <div className="subsection-label">Switch account</div>
        {switchTargets.map((profile) => {
          const isActive = profile.id === auth.activeAccountId
          return (
            <button
              key={profile.id}
              type="button"
              className={`switch-account-row ${isActive ? 'active' : ''}`}
              disabled={busy || isActive}
              onClick={() => void switchAccount(profile.id)}
            >
              <AccountAvatar profile={profile} size={28} />
              <span className="switch-account-text">
                <strong>{accountLabel(profile)}</strong>
                <small>{accountSubLabel(profile)}</small>
              </span>
              {profile.needsReconnect && <span className="mini-chip warn">Reconnect</span>}
              {isActive && (
                <span className="mini-chip ok">
                  <Check size={11} /> Active
                </span>
              )}
            </button>
          )
        })}
      </div>

      {/* ---------------- Sync (Google accounts only) ---------------- */}
      {isGoogle ? (
        <>
          <div
            className="account-sync-card sync-status-card"
            title={
              effectiveSync.enabled
                ? 'Auto-sync is on · pushes ~30s after changes'
                : 'Auto-sync is paused — turn off Pause cloud sync to resume automatic syncing'
            }
          >
            <div className="account-sync-id">
              <strong>Google Drive sync</strong>
              <span title={effectiveSync.enabled ? 'Auto-sync is on · pushes ~30s after changes' : undefined}>
                Last synced: {sync?.lastSyncedAt ? new Date(sync.lastSyncedAt).toLocaleString() : 'Never'}
                {sync?.queued ? ` · ${sync.queued} change${sync.queued === 1 ? '' : 's'} queued` : ''}
              </span>
              <small className="account-note sync-auto-hint">
                {effectiveSync.enabled
                  ? 'Auto-sync is on · pushes ~30s after changes'
                  : 'Auto-sync is off — turn off Pause cloud sync to resume'}
              </small>
              <div className="sync-counts">
                <span className="mini-chip">Chats: {counts?.sessions ?? 0}</span>
                <span className={`mini-chip ${counts?.settings ? 'ok' : ''}`}>Settings {counts?.settings ? '✓' : '—'}</span>
                <span className={`mini-chip ${counts?.providers ? 'ok' : ''}`}>Providers {counts?.providers ? '✓' : '—'}</span>
                <span className={`mini-chip ${counts?.mcp ? 'ok' : ''}`}>MCP {counts?.mcp ? '✓' : '—'}</span>
                <span className={`mini-chip ${counts?.vault ? 'ok' : ''}`}>Key vault {counts?.vault ? '✓' : '—'}</span>
              </div>
            </div>
            <div className="account-sync-card-actions">
              <SyncPill sync={sync} />
              <button
                type="button"
                className="secondary-button small"
                disabled={!effectiveSync.enabled || sync?.state === 'syncing'}
                onClick={() => void syncNow()}
              >
                <RefreshCw size={13} /> Sync now
              </button>
            </div>
          </div>

          <div className="toggle-list">
            <ToggleRow
              label="Pause cloud sync"
              description="Temporarily stop all Google Drive traffic. Changes stay queued locally and sync resumes when you turn this off."
              on={!effectiveSync.enabled}
              onChange={() => void setSyncSettings({ enabled: !effectiveSync.enabled })}
            />
            <ToggleRow
              label="Sync this account to Google Drive"
              description="Offline-first: changes queue locally and push 30–60 seconds after you stop editing (or instantly with Sync now). No idle polling."
              on={effectiveSync.enabled}
              onChange={() => void setSyncSettings({ enabled: !effectiveSync.enabled })}
            />
            <ToggleRow
              label="Chats (sessions)"
              description="Only changed chats are uploaded. If the same chat changed on two devices, the newer one wins and the other becomes “<title> (conflict copy)”."
              on={effectiveSync.chats}
              disabled={!effectiveSync.enabled}
              onChange={() => void setSyncSettings({ chats: !effectiveSync.chats })}
            />
            <ToggleRow
              label="Settings & preferences"
              description="Active model/provider, fallback chain order, theme, typography and profile preferences. Device paths stay local."
              on={effectiveSync.settings}
              disabled={!effectiveSync.enabled}
              onChange={() => void setSyncSettings({ settings: !effectiveSync.settings })}
            />
            <ToggleRow
              label="Provider definitions"
              description="Connection config, base URLs, custom providers and enabled/pinned state — never API keys."
              on={effectiveSync.providers}
              disabled={!effectiveSync.enabled}
              onChange={() => void setSyncSettings({ providers: !effectiveSync.providers })}
            />
            <ToggleRow
              label="MCP servers"
              description="Portable configs with ${USER_HOME} paths. Servers arriving from another device stay disabled until you trust them here."
              on={effectiveSync.mcp}
              disabled={!effectiveSync.enabled}
              onChange={() => void setSyncSettings({ mcp: !effectiveSync.mcp })}
            />
          </div>

          {/* ---------------- Encrypted key sync ---------------- */}
          <div className="key-vault-card">
            <div className="key-vault-head">
              <KeyRound size={16} />
              <div>
                <strong>Encrypted Key Sync</strong>
                <span>
                  Off by default. Provider API keys are encrypted on this device with a passphrase only you know, then stored as a
                  single <code>vault.enc.json</code> (scrypt + AES-256-GCM) in your hidden appDataFolder.
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={effectiveSync.keySync}
                aria-label="Encrypted Key Sync"
                className={`switch ${effectiveSync.keySync ? 'on' : ''}`}
                disabled={busy}
                onClick={() => {
                  setLocalError(null)
                  if (effectiveSync.keySync) void turnOffKeySync()
                  else setKeySyncSetupOpen((open) => !open)
                }}
              >
                <span />
              </button>
            </div>

            {!effectiveSync.keySync && keySyncSetupOpen && (
              <div className="key-vault-form">
                <label className="field">
                  <span>Sync passphrase <small className="field-default">at least 12 characters</small></span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={pass1}
                    onChange={(event) => setPass1(event.target.value)}
                    placeholder="Something long that only you know"
                  />
                </label>
                <label className="field">
                  <span>Confirm passphrase</span>
                  <input
                    type="password"
                    autoComplete="new-password"
                    value={pass2}
                    onChange={(event) => setPass2(event.target.value)}
                  />
                </label>
                <div className="inline-warning subtle">
                  <AlertTriangle size={14} />
                  <span>
                    Your passphrase is never uploaded and never saved in Google Drive. If you forget it, the encrypted vault cannot be
                    recovered — you will have to re-enter your provider keys on each device. OAuth tokens (Google / Puter) are never
                    included in the vault.
                  </span>
                </div>
                <div className="settings-actions">
                  <button type="button" className="primary-button small" disabled={busy} onClick={() => void enableKeySync()}>
                    Turn on encrypted key sync
                  </button>
                  <button
                    type="button"
                    className="secondary-button small"
                    onClick={() => {
                      setKeySyncSetupOpen(false)
                      setLocalError(null)
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {effectiveSync.keySync && !keyVaultStatus?.unlocked && (
              <div className="key-vault-form">
                <div className="key-vault-state">
                  <span className="mini-chip warn">
                    <CloudOff size={11} /> Locked on this device
                  </span>
                  <small>Enter your sync passphrase once to load your provider keys on this PC.</small>
                </div>
                <div className="key-vault-unlock-row">
                  <input
                    type="password"
                    autoComplete="current-password"
                    aria-label="Sync passphrase"
                    value={unlockPass}
                    placeholder="Sync passphrase"
                    onChange={(event) => setUnlockPass(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void unlockKeyVault()
                    }}
                  />
                  <button type="button" className="primary-button small" disabled={busy} onClick={() => void unlockKeyVault()}>
                    Unlock
                  </button>
                </div>
              </div>
            )}

            {effectiveSync.keySync && keyVaultStatus?.unlocked && (
              <div className="key-vault-form">
                <div className="key-vault-state">
                  <span className="mini-chip ok">
                    <ShieldCheck size={11} /> Unlocked · {keyVaultStatus.keyCount} key{keyVaultStatus.keyCount === 1 ? '' : 's'} synced
                  </span>
                </div>
                {rewrapOpen ? (
                  <>
                    <label className="field">
                      <span>New sync passphrase <small className="field-default">at least 12 characters</small></span>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={rewrap1}
                        onChange={(event) => setRewrap1(event.target.value)}
                      />
                    </label>
                    <label className="field">
                      <span>Confirm new passphrase</span>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={rewrap2}
                        onChange={(event) => setRewrap2(event.target.value)}
                      />
                    </label>
                    <div className="settings-actions">
                      <button type="button" className="primary-button small" disabled={busy} onClick={() => void rewrapKeyVault()}>
                        Re-encrypt vault
                      </button>
                      <button
                        type="button"
                        className="secondary-button small"
                        onClick={() => {
                          setRewrapOpen(false)
                          setRewrap1('')
                          setRewrap2('')
                        }}
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="settings-actions">
                    <button type="button" className="secondary-button small" disabled={busy} onClick={() => setRewrapOpen(true)}>
                      Change passphrase
                    </button>
                    <button
                      type="button"
                      className="secondary-button small"
                      disabled={busy}
                      onClick={() => void keyVault({ action: 'lock' })}
                    >
                      Lock on this device
                    </button>
                    <button
                      type="button"
                      className="secondary-button small danger-outline"
                      disabled={busy}
                      onClick={() => void turnOffKeySync()}
                    >
                      Disable &amp; remove cloud vault
                    </button>
                  </div>
                )}
              </div>
            )}

            {(localError || keyVaultStatus?.error) && (
              <div className="onboarding-error" role="alert">
                {localError ?? keyVaultStatus?.error}
              </div>
            )}

            <p className="key-vault-note">
              Around the account: API keys stay local by default (OS-encrypted vault or environment variables). <code>providers.json</code>{' '}
              carries connection config only, so another PC shows <span className="mini-chip">Re-enter key on this device</span> or{' '}
              <span className="mini-chip">Loaded from env</span>. Google and Puter sign-in tokens are never synced anywhere.
            </p>
          </div>
        </>
      ) : (
        <div className="settings-info-card">
          <Sparkles size={15} />
          <div>
            <strong>Guest profile — local only</strong>
            <span>
              Sign in with Google above to turn on Drive sync, encrypted key sync and multi-device continuity. Your Guest chats,
              settings and providers stay on this device and can be merged into your Google account after signing in.
            </span>
          </div>
        </div>
      )}

      {/* ---------------- Google OAuth Client ID (BYO) ---------------- */}
      <div className="byo-client-card">
        <div className="subsection-label">Google OAuth Client ID</div>
        <p className="account-note">
          Public Client ID of a <strong>Desktop app</strong> OAuth client — never a secret. Current source:{' '}
          <strong>{google.clientIdSource === 'byo' ? 'saved on this device' : google.clientIdSource === 'env' ? 'NETTY_GOOGLE_CLIENT_ID environment variable' : 'not configured'}</strong>
          {google.clientIdTail ? (
            <>
              {' '}· <code>…{google.clientIdTail}.apps.googleusercontent.com</code>
            </>
          ) : null}
          {' · '}Client secret: {google.hasClientSecret ? 'supplied via environment' : 'not set'}.
        </p>
        <small className="account-note google-cred-diagnostics">{googleCredentialDiagnosticLine(google)}</small>
        {googleClientMismatch(google) && (
          <div className="inline-warning" role="alert">
            <AlertTriangle size={15} />
            <span>
              Saved BYO Client ID differs from NETTY_GOOGLE_CLIENT_ID
              {google.hasClientSecret ? ' — the environment client secret is not mixed with it' : ''}. Sign-in uses the saved override,
              so the environment pair (Client ID + Client Secret) will fail until you reset to the env Client ID.
            </span>
            <button type="button" className="secondary-button small" disabled={busy} onClick={() => void resetToEnvClientId()}>
              Reset to env Client ID
            </button>
          </div>
        )}
        <div className="byo-client-row">
          <input
            value={clientIdDraft}
            placeholder="1234567890-abc.apps.googleusercontent.com"
            spellCheck={false}
            autoComplete="off"
            aria-label="Google OAuth Client ID"
            onChange={(event) => setClientIdDraft(event.target.value)}
          />
          <button type="button" className="primary-button small" disabled={busy} onClick={() => void saveClientId()}>
            Save Client ID
          </button>
          {google.clientIdSource === 'byo' && (
            <button type="button" className="secondary-button small" disabled={busy} onClick={() => void resetToEnvClientId()}>
              Clear override
            </button>
          )}
        </div>
        <small className="account-note">
          In Google Cloud Console: enable the Google Drive API, configure the OAuth consent screen (External, Testing + add test
          users, scopes <code>openid</code>, <code>email</code>, <code>profile</code>, <code>https://www.googleapis.com/auth/drive.appdata</code>),
          then create an OAuth client ID of type <strong>Desktop app</strong> and paste its Client ID here. Only the hidden{' '}
          <code>drive.appdata</code> scope is requested — Netty Code can never see your other Drive files.
        </small>
      </div>

      {/* ---------------- Recovery controls ---------------- */}
      <div className="backup-card">
        <div className="subsection-label">Recovery</div>
        <div className="backup-row">
          <div>
            <strong>Repair local database</strong>
            <small>Checks this account&apos;s local sessions database. A corrupt file is quarantined as *.corrupt-&lt;timestamp&gt; and the last clean backup snapshot is restored.</small>
          </div>
          <button type="button" className="secondary-button small" disabled={busy} onClick={() => void handleRepairDatabase()}>
            <ShieldCheck size={13} /> Repair database
          </button>
        </div>
        <div className="backup-row">
          <div>
            <strong>Reset sync state (re-pull from cloud)</strong>
            <small>Forgets local sync hashes and the cached manifest, then re-pulls the latest state from Google Drive. Local chats and settings are kept.</small>
          </div>
          <button type="button" className="secondary-button small" disabled={!isGoogle || busy} onClick={() => void handleResetSyncState()}>
            <RefreshCw size={13} /> Reset sync state
          </button>
        </div>
        <div className="backup-row">
          <div>
            <strong>Export safe diagnostics</strong>
            <small>Writes a JSON report (app version, sync status, redacted log tail). Tokens, API keys, cookies, e-mails and prompt bodies are removed automatically.</small>
          </div>
          <button type="button" className="secondary-button small" onClick={() => void handleExportDiagnostics()}>
            <Download size={13} /> Export diagnostics
          </button>
        </div>
      </div>

      {/* ---------------- Backup & danger zone ---------------- */}
      <div className="backup-card">
        <div className="subsection-label">Backups</div>
        <div className="backup-row">
          <div>
            <strong>Export local account backup (.json)</strong>
            <small>Saves this account&apos;s chats, syncable settings, provider definitions (no keys) and portable MCP configs to a JSON file.</small>
          </div>
          <button type="button" className="secondary-button small" onClick={() => void handleExport()}>
            <Download size={13} /> Export backup
          </button>
        </div>
        {isGoogle && (
          <div className="backup-row danger-zone">
            <div>
              <strong>Delete cloud backup</strong>
              <small>
                Permanently deletes every Netty Code file in your Google Drive appDataFolder (manifest, chats, settings, provider
                configs, MCP and encrypted key vault). Local data on this device is not touched.
              </small>
            </div>
            <div className="delete-cloud-row">
              <input
                value={deleteConfirm}
                placeholder="Type DELETE CLOUD BACKUP"
                aria-label="Type DELETE CLOUD BACKUP to confirm"
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => setDeleteConfirm(event.target.value)}
              />
              <button
                type="button"
                className="secondary-button small danger-outline"
                disabled={busy || deleteConfirm !== 'DELETE CLOUD BACKUP' || sync?.state === 'guest'}
                onClick={() => void handleDeleteCloudBackup()}
              >
                <Trash2 size={13} /> Delete cloud backup
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ---------------- Usage (kept from Account & Usage) ---------------- */}
      <div className="account-usage-block">
        <div className="subsection-label">Usage</div>
        <div className="stat-grid">
          <div className="stat-card">
            <small>Active workspace</small>
            <strong>{settings.providerId === 'puter' ? 'Private Puter IDE' : 'Local Public'}</strong>
            <span>{activeProviderName}</span>
          </div>
          <div className="stat-card">
            <small>Active model</small>
            <strong className="mono">{settings.modelId}</strong>
            <span>
              {settings.reasoningLevel} effort · {PERMISSION_LABELS[settings.permissionMode]}
            </span>
          </div>
          <div className="stat-card">
            <small>Session tokens</small>
            <strong>{chatUsage ? chatUsage.totalTokens.toLocaleString() : '0'}</strong>
            <span>
              {chatUsage
                ? `${chatUsage.promptTokens.toLocaleString()} in · ${chatUsage.completionTokens.toLocaleString()} out`
                : 'No requests yet in this session'}
            </span>
          </div>
          <div className="stat-card">
            <small>Saved sessions</small>
            <strong>{summaries.length}</strong>
            <span>Stored in accounts/{active.id}/sessions.sqlite</span>
          </div>
        </div>
        <div className="settings-info-card">
          <Sparkles size={15} />
          <div>
            <strong>Puter Private Developer Workspace</strong>
            <span>
              {!privateBuild
                ? 'Public build — the Private Developer Workspace module is stripped. Use the private build for Puter User-Pays premium models.'
                : puter?.signedIn
                  ? `Signed in as @${puter.username ?? 'unknown'} · ${puter.allowed ? 'allowlisted (unlocked)' : 'not on the allowlist (locked)'}`
                  : 'Not connected — open Private Workspace to sign in with Puter.'}
            </span>
          </div>
        </div>
        <div className="settings-actions">
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              useChatStore.setState({ usage: null })
              showToast('Session usage meter reset.')
            }}
          >
            Reset session usage
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={() =>
              showToast(
                chatUsage
                  ? `Usage: ${chatUsage.totalTokens.toLocaleString()} tokens (${chatUsage.promptTokens.toLocaleString()} input, ${chatUsage.completionTokens.toLocaleString()} output${chatUsage.reasoningTokens ? `, ${chatUsage.reasoningTokens.toLocaleString()} reasoning` : ''}).`
                  : 'No usage recorded in this session yet.'
              )
            }
          >
            Export usage summary
          </button>
          <button
            type="button"
            className="secondary-button"
            onClick={() => {
              openSettings(false)
              setSearchOpen(true)
            }}
          >
            Open global search (Ctrl+K)
          </button>
        </div>
      </div>
    </div>
  )
}
