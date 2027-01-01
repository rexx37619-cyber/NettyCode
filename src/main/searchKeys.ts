import { app, safeStorage } from 'electron'
import { readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { SearchKeyStatus, SearchProvider } from '@shared/types'
import { writeJsonAtomic } from './storage/atomicJson'

const ENV: Record<SearchProvider, string> = {
  brave: 'BRAVE_API_KEY',
  tavily: 'TAVILY_API_KEY',
  exa: 'EXA_API_KEY',
  serper: 'SERPER_API_KEY'
}
const PROVIDERS: SearchProvider[] = ['brave', 'tavily', 'exa', 'serper']

interface StoredSearchKey {
  provider?: SearchProvider
  encrypted?: string
}

function filePath(): string {
  return join(app.getPath('userData'), 'search-keys.json')
}

async function readStored(): Promise<StoredSearchKey> {
  try {
    const raw = JSON.parse(await readFile(filePath(), 'utf8')) as StoredSearchKey
    return raw && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

/** Store one web-search API key encrypted with safeStorage (main process only). */
export async function setSearchKey(provider: SearchProvider, key: string): Promise<SearchKeyStatus> {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('safeStorage encryption is not available on this machine.')
  const encrypted = safeStorage.encryptString(key).toString('base64')
  await writeJsonAtomic(filePath(), { provider, encrypted }, { mode: 0o600 })
  return searchKeyStatus()
}

export async function clearSearchKey(): Promise<SearchKeyStatus> {
  await unlink(filePath()).catch(() => undefined)
  return searchKeyStatus()
}

export async function searchKeyStatus(): Promise<SearchKeyStatus> {
  for (const provider of PROVIDERS) {
    if (process.env[ENV[provider]]?.trim()) return { configured: true, provider, source: 'env' }
  }
  const stored = await readStored()
  if (stored.provider && PROVIDERS.includes(stored.provider) && stored.encrypted) {
    return { configured: true, provider: stored.provider, source: 'vault' }
  }
  return { configured: false, provider: null, source: null }
}

/** Resolve the active search key: stored safeStorage entry first, then environment variables. */
export async function getSearchKey(): Promise<{ provider: SearchProvider; key: string } | null> {
  const stored = await readStored()
  if (stored.provider && PROVIDERS.includes(stored.provider) && stored.encrypted && safeStorage.isEncryptionAvailable()) {
    try {
      const key = safeStorage.decryptString(Buffer.from(stored.encrypted, 'base64'))
      if (key) return { provider: stored.provider, key }
    } catch {
      // fall through to environment variables
    }
  }
  for (const provider of PROVIDERS) {
    const value = process.env[ENV[provider]]?.trim()
    if (value) return { provider, key: value }
  }
  return null
}
