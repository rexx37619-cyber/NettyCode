import { Cloud, Loader2, ShieldCheck, UserRound } from 'lucide-react'
import { useState } from 'react'
import { BrandEmblem } from './BrandEmblem'
import { TitleBar } from './TitleBar'
import { useAuthStore } from '../stores/authStore'
import { googleClientMismatch, googleCredentialDiagnosticLine } from '../lib/googleClientDiagnostics'

function GoogleMark(): React.JSX.Element {
  return (
    <svg className="google-mark" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8Z" />
      <path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.9-3c-1.1.7-2.4 1.2-4 1.2-3.1 0-5.7-2.1-6.7-4.9H1.3v3.1A12 12 0 0 0 12 24Z" />
      <path fill="#FBBC05" d="M5.3 14.4a7.2 7.2 0 0 1 0-4.6V6.7H1.3a12 12 0 0 0 0 10.8l4-3.1Z" />
      <path fill="#EA4335" d="M12 4.8c1.8 0 3.4.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.3 6.7l4 3.1C6.3 6.9 8.9 4.8 12 4.8Z" />
    </svg>
  )
}

/** Skippable first-launch sign-in screen. Continue with Google or continue locally without an account. */
export function OnboardingScreen(): React.JSX.Element {
  const { auth, busy, error, signIn, cancelSignIn, completeOnboarding, setClientId, setError } = useAuthStore()
  const [showConfig, setShowConfig] = useState(false)
  const [clientIdDraft, setClientIdDraft] = useState(auth?.google.clientId ?? '')
  const [saving, setSaving] = useState(false)
  const signingIn = Boolean(auth?.signingIn)
  const configured = Boolean(auth?.google.configured)
  const restricted = Boolean(auth?.restricted)
  const google = auth?.google
  const clientIdMismatch = googleClientMismatch(google)

  const useEnvClientId = async (): Promise<void> => {
    setClientIdDraft('')
    await setClientId(null)
    setError(null)
  }

  const startGoogle = async (): Promise<void> => {
    if (restricted) {
      setError('Google sign-in is disabled in --restricted mode. Continue locally to work offline.')
      return
    }
    if (!configured) {
      setShowConfig(true)
      return
    }
    await signIn()
  }

  const saveClientAndContinue = async (): Promise<void> => {
    const value = clientIdDraft.trim()
    if (!value) {
      setError('Paste your Google OAuth Client ID (it ends in .apps.googleusercontent.com).')
      return
    }
    setSaving(true)
    try {
      await setClientId(value)
      const next = useAuthStore.getState().auth
      if (next?.google.configured) {
        setShowConfig(false)
        await signIn()
      } else {
        setError('That Client ID does not look valid. Copy the Client ID from Google Cloud Console → Credentials.')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="app-shell onboarding-root">
      <TitleBar />
      <div className="onboarding-body">
        <div className="onboarding-card">
          <div className="onboarding-brand">
            <BrandEmblem size={40} />
            <div>
              <h1>Welcome to Netty Code</h1>
              <p>Sign in to carry your chats, settings and provider setup between devices — or skip and work locally.</p>
            </div>
          </div>

          {signingIn ? (
            <div className="onboarding-waiting" role="status" aria-live="polite">
              <Loader2 className="spin" size={18} />
              <div>
                <strong>Waiting for your browser…</strong>
                <span>Finish signing in with Google in the tab that opened, then come back here.</span>
              </div>
              <button type="button" className="secondary-button" onClick={() => void cancelSignIn()}>
                Cancel
              </button>
            </div>
          ) : (
            <div className="onboarding-actions">
              <button
                type="button"
                className="primary-button onboarding-google"
                disabled={busy || restricted}
                title={restricted ? 'Google sign-in is disabled in --restricted mode' : undefined}
                onClick={() => void startGoogle()}
              >
                <GoogleMark /> Continue with Google
              </button>
              <button
                type="button"
                className="secondary-button onboarding-local"
                disabled={busy}
                onClick={() => void completeOnboarding()}
              >
                <UserRound size={15} /> Continue locally (no account)
              </button>
            </div>
          )}

          {showConfig && !configured && !restricted && !signingIn && (
            <div className="onboarding-config">
              <label className="field">
                <span>Google OAuth Client ID</span>
                <input
                  value={clientIdDraft}
                  placeholder="1234567890-abc.apps.googleusercontent.com"
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(event) => setClientIdDraft(event.target.value)}
                />
                <small>
                  Create a <strong>Desktop app</strong> OAuth client in Google Cloud Console (Google Drive API enabled, scopes{' '}
                  <code>openid</code>, <code>email</code>, <code>profile</code>, <code>drive.appdata</code>) and paste its Client ID.
                  You can also set <code>NETTY_GOOGLE_CLIENT_ID</code> in your environment.
                </small>
              </label>
              <div className="settings-actions">
                <button
                  type="button"
                  className="primary-button small"
                  disabled={saving || !clientIdDraft.trim()}
                  onClick={() => void saveClientAndContinue()}
                >
                  {saving ? 'Saving…' : 'Save & continue with Google'}
                </button>
                <button type="button" className="secondary-button small" onClick={() => setShowConfig(false)}>
                  Cancel
                </button>
              </div>
            </div>
          )}

          {clientIdMismatch && (
            <div className="inline-warning" role="alert">
              <span>
                Saved BYO Client ID differs from NETTY_GOOGLE_CLIENT_ID
                {google?.hasClientSecret ? ' — the environment client secret is not mixed with it' : ''}.
              </span>
              <button type="button" className="secondary-button small" onClick={() => void useEnvClientId()}>
                Use env Client ID (clear override)
              </button>
            </div>
          )}

          {error && (
            <div className="onboarding-error" role="alert">
              {error}
            </div>
          )}

          {(error || clientIdMismatch) && (
            <small className="account-note google-cred-diagnostics">{googleCredentialDiagnosticLine(google)}</small>
          )}

          <div className="onboarding-privacy">
            <ShieldCheck size={15} />
            <span>
              Your chats and settings stay on this device. With Google, sync goes only to the hidden{' '}
              <code>appDataFolder</code> in your own Google Drive — it never appears as visible Drive files, and Netty Code has zero
              telemetry. API keys stay local unless you opt in to encrypted key sync.
            </span>
          </div>
          <div className="onboarding-foot">
            <Cloud size={13} /> You can sign in or switch accounts any time in Settings → Account &amp; Sync.
          </div>
        </div>
      </div>
    </div>
  )
}
