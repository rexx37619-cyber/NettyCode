import { accountDir } from './auth/accountPaths'
import { activeAccountId, activeUserData } from './auth/accounts'
import { CheckpointStore, defaultCheckpointPath } from './checkpoints'
import { LibraryStore, defaultLibraryPath } from './library'

/** Main-process singletons stored inside the active account's folder. */
let checkpoints: CheckpointStore | null = null
let library: LibraryStore | null = null

function currentAccountDir(): string {
  return accountDir(activeUserData(), activeAccountId())
}

export function checkpointStore(): CheckpointStore {
  if (!checkpoints) checkpoints = new CheckpointStore(defaultCheckpointPath(currentAccountDir()))
  return checkpoints
}

export function libraryStore(): LibraryStore {
  if (!library) library = new LibraryStore(defaultLibraryPath(currentAccountDir()))
  return library
}

/** Drop cached store instances (call after switching accounts). */
export function resetRuntimeStores(): void {
  checkpoints = null
  library = null
}