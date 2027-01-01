import type { PermissionMode } from '@shared/types'

/**
 * Session-only permission override. Used for Bypass mode so it can be active for the
 * current run without ever being persisted as the startup default.
 */
let runtimeOverride: PermissionMode | null = null

export function setRuntimePermissionOverride(mode: PermissionMode | null): void {
  runtimeOverride = mode
}

export function getRuntimePermissionOverride(): PermissionMode | null {
  return runtimeOverride
}
