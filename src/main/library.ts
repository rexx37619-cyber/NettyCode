import { readFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import type { LibraryItem } from '@shared/types'
import { writeJsonAtomic } from './storage/atomicJson'

interface LibraryFileData {
  version: 1
  items: LibraryItem[]
}

export function kindForPath(filePath: string): LibraryItem['kind'] {
  const ext = extname(filePath).toLowerCase()
  if (ext === '.md' || ext === '.markdown' || ext === '.txt') return 'markdown'
  if (ext === '.json') return 'json'
  if (ext === '.html' || ext === '.htm') return 'html'
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp'].includes(ext)) return 'image'
  if (['.ts', '.tsx', '.js', '.jsx', '.css', '.py', '.rs', '.go', '.sh', '.ps1', '.yml', '.yaml'].includes(ext)) return 'code'
  return 'other'
}

/** Lightweight persisted index of exported sessions and saved artifacts (userData/library.json). */
export class LibraryStore {
  private data: LibraryFileData = { version: 1, items: [] }
  private loaded = false

  constructor(private readonly filePath: string) {}

  private async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8')) as Partial<LibraryFileData>
      if (raw && Array.isArray(raw.items)) this.data = { version: 1, items: raw.items as LibraryItem[] }
    } catch {
      this.data = { version: 1, items: [] }
    }
  }

  private async save(): Promise<void> {
    await writeJsonAtomic(this.filePath, this.data, { mode: 0o600 })
  }

  async list(): Promise<LibraryItem[]> {
    await this.load()
    return [...this.data.items].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  }

  async get(id: string): Promise<LibraryItem | null> {
    await this.load()
    return this.data.items.find((item) => item.id === id) ?? null
  }

  async add(input: { title: string; path: string; source: LibraryItem['source'] }): Promise<LibraryItem> {
    await this.load()
    const existing = this.data.items.find((item) => item.path === input.path)
    let bytes = 0
    try {
      bytes = (await stat(input.path)).size
    } catch {
      // file may have been moved by the user
    }
    const item: LibraryItem = {
      id: existing?.id ?? randomUUID(),
      title: input.title || basename(input.path),
      kind: kindForPath(input.path),
      path: input.path,
      createdAt: new Date().toISOString(),
      source: input.source,
      bytes
    }
    this.data.items = [item, ...this.data.items.filter((entry) => entry.id !== item.id)].slice(0, 500)
    await this.save()
    return item
  }

  async remove(id: string): Promise<LibraryItem | null> {
    await this.load()
    const item = this.data.items.find((entry) => entry.id === id) ?? null
    if (!item) return null
    this.data.items = this.data.items.filter((entry) => entry.id !== id)
    await this.save()
    return item
  }
}

export function defaultLibraryPath(userData: string): string {
  return join(userData, 'library.json')
}
