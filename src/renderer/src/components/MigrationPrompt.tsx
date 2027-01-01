import { GitMerge, HardDriveDownload } from 'lucide-react'
import { AccountAvatar } from './AccountAvatar'
import { useAuthStore } from '../stores/authStore'

/**
 * One-time prompt after the first Google sign-in on a device that already has
 * local guest data: merge local chats & settings (keeps a backup copy), or start fresh.
 */
export function MigrationPrompt(): React.JSX.Element | null {
  const { auth, busy, error, resolveMigration } = useAuthStore()
  const pending = auth?.pendingMigration
  if (!pending) return null
  const account = auth?.accounts.find((item) => item.id === pending.accountId) ?? null
  const label = account?.name || account?.email || 'this Google account'
  const items: string[] = []
  if (pending.sessions > 0) items.push(`${pending.sessions} local chat${pending.sessions === 1 ? '' : 's'}`)
  if (pending.hasSettings) items.push('settings & preferences')
  if (pending.hasProviders) items.push('provider definitions')

  return (
    <div className="modal-backdrop" role="presentation">
      <div className="migration-dialog" role="dialog" aria-modal="true" aria-labelledby="migration-title">
        <div className="migration-head">
          <AccountAvatar profile={account} size={40} />
          <div>
            <h3 id="migration-title">Bring your local work into {label}?</h3>
            <p>
              This device has local data on the Guest profile: {items.join(', ') || 'some local data'}.
            </p>
          </div>
        </div>
        <div className="migration-choices">
          <button
            type="button"
            className="migration-choice"
            disabled={busy}
            onClick={() => void resolveMigration({ accountId: pending.accountId, choice: 'merge' })}
          >
            <GitMerge size={18} />
            <span>
              <strong>Merge local chats &amp; settings</strong>
              <small>Copies your local history into this account. A backup of the Guest profile stays on this device.</small>
            </span>
          </button>
          <button
            type="button"
            className="migration-choice"
            disabled={busy}
            onClick={() => void resolveMigration({ accountId: pending.accountId, choice: 'fresh' })}
          >
            <HardDriveDownload size={18} />
            <span>
              <strong>Start fresh</strong>
              <small>Keep this account empty. Nothing local is deleted — the Guest profile stays available offline.</small>
            </span>
          </button>
        </div>
        {error && (
          <div className="onboarding-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </div>
  )
}
