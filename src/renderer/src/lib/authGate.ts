import type { AuthStatus } from '@shared/types'

/**
 * True once the user has a signed-in Google account or a pending Guest → Google migration.
 * A registry written by an older run can hold an active Google account while the onboarding
 * flag is missing/false — such a user must never be sent back to the Welcome screen.
 */
export function hasCompletedGoogleSignIn(auth: AuthStatus | null | undefined): boolean {
  if (!auth) return false
  if (auth.pendingMigration) return true
  if (auth.active?.kind === 'google') return true
  return auth.accounts.some((account) => account.kind === 'google' && account.id === auth.activeAccountId)
}

/**
 * Renderer auth gate: show the onboarding screen only for a genuinely signed-out first run.
 * A pending migration (or an active Google account) always bypasses onboarding so the
 * MigrationPrompt is rendered directly and can never be hidden behind the Welcome screen.
 */
export function shouldShowOnboarding(auth: AuthStatus | null | undefined): boolean {
  if (!auth) return false
  if (hasCompletedGoogleSignIn(auth)) return false
  return !auth.onboardingSeen
}
