import type { ModelInfo } from '@shared/models'
import type { PrivateModelSyncResult } from '@shared/types'

// Public build stub. The real curated catalog, allowlist, resolved-ID cache and
// refresh logic are compiled only in a private workspace build and are absent
// from this bundle.
export const privateBuildEnabled = false
export const privateAllowlistConfigured = false
export const curatedPrivateModels: readonly ModelInfo[] = []

export function verifyAllowlist(_identity: { username?: string | null; email?: string | null }): boolean {
  return false
}

export function currentPrivateModels(): ModelInfo[] {
  return []
}

export function applyPuterCatalogSync(_remote: unknown[]): PrivateModelSyncResult {
  return {
    ok: false,
    matched: 0,
    total: 0,
    unmatched: [],
    error: 'Private Developer Workspace is not included in this build.'
  }
}

export function setPrivateModelSlug(_id: string, _puterModelId: string): void {
  throw new Error('Private Developer Workspace is not included in this build.')
}

export function setPrivateModelReasoning(_id: string, _enabled: boolean | null): void {
  throw new Error('Private Developer Workspace is not included in this build.')
}

export function privateModelExists(_id: string): boolean {
  return false
}
