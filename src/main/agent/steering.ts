/** Per-stream queue of mid-turn steering messages (in-memory, main process only). */
export interface SteerStore {
  push(streamId: string, text: string): void
  drain(streamId: string): string[]
  clear(streamId: string): void
  size(streamId: string): number
}

export function createSteerStore(): SteerStore {
  const map = new Map<string, string[]>()
  return {
    push(streamId, text) {
      const clean = text.trim()
      if (!clean || clean.length > 4000) return
      const list = map.get(streamId) ?? []
      list.push(clean)
      if (list.length > 8) list.splice(0, list.length - 8)
      map.set(streamId, list)
    },
    drain(streamId) {
      const list = map.get(streamId) ?? []
      map.delete(streamId)
      return list
    },
    clear(streamId) {
      map.delete(streamId)
    },
    size(streamId) {
      return map.get(streamId)?.length ?? 0
    }
  }
}

export const steerStore = createSteerStore()
export const queueSteer = (streamId: string, text: string): void => steerStore.push(streamId, text)
export const drainSteer = (streamId: string): string[] => steerStore.drain(streamId)
export const clearSteer = (streamId: string): void => steerStore.clear(streamId)
