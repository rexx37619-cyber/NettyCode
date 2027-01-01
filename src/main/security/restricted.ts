import type { PermissionMode } from '@shared/types'

/** True when the app was launched with `--restricted` (safe evaluation mode). */
export function isRestrictedFlag(argv: readonly string[] = process.argv): boolean {
  return argv.includes('--restricted')
}

export function isRestricted(): boolean {
  return isRestrictedFlag(process.argv)
}

/** Restricted mode always forces Ask: bypass/auto/auto-edit are downgraded. */
export function effectivePermissionMode(mode: PermissionMode, restricted: boolean = isRestricted()): PermissionMode {
  return restricted ? 'ask' : mode
}

export const RESTRICTED_BANNER =
  'Restricted mode: shell commands, project instructions, plugins, skills and MCP servers are disabled for this run.'
