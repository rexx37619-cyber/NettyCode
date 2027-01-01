/** Tiny main-process event bus: local writes announce themselves so sync can debounce a push. */
export type AccountDataKind = 'sessions' | 'settings' | 'providers' | 'mcp' | 'vault'

const listeners = new Set<(kind: AccountDataKind) => void>()

export function onAccountDataChanged(listener: (kind: AccountDataKind) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function markAccountDataDirty(kind: AccountDataKind): void {
  for (const listener of listeners) {
    try {
      listener(kind)
    } catch {
      // a listener must never break a local write
    }
  }
}