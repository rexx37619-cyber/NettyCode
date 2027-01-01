import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { CheckpointGroup, RewindMode, RewindResult } from '@shared/types'
import { writeJsonAtomic } from './storage/atomicJson'

export interface CheckpointRecord {
  id: string
  turnId: string
  path: string
  existed: boolean
  content: string | null
  createdAt: string
}

interface CheckpointFileData {
  version: 1
  records: CheckpointRecord[]
}

const MAX_RECORDS = 240
const MAX_TOTAL_CHARS = 2_500_000
const MAX_FILE_CHARS = 400_000

/** Bounded, persisted per-turn file checkpoints. Pure Node (no Electron) so it is unit-testable. */
export class CheckpointStore {
  private data: CheckpointFileData = { version: 1, records: [] }
  private loaded = false

  constructor(
    private readonly filePath: string,
    private readonly maxRecords: number = MAX_RECORDS,
    private readonly maxTotalChars: number = MAX_TOTAL_CHARS
  ) {}

  private async load(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const raw = JSON.parse(await readFile(this.filePath, 'utf8')) as Partial<CheckpointFileData>
      if (raw && Array.isArray(raw.records)) this.data = { version: 1, records: raw.records as CheckpointRecord[] }
    } catch {
      this.data = { version: 1, records: [] }
    }
  }

  private async save(): Promise<void> {
    await writeJsonAtomic(this.filePath, this.data, { mode: 0o600 })
  }

  private trim(): void {
    let total = this.data.records.reduce((sum, record) => sum + (record.content?.length ?? 0), 0)
    while (
      this.data.records.length > this.maxRecords ||
      (total > this.maxTotalChars && this.data.records.length > 0)
    ) {
      const removed = this.data.records.shift()
      if (!removed) break
      total -= removed.content?.length ?? 0
    }
  }

  /** Snapshot a file's prior state once per turn+path. Returns the record or null when skipped. */
  async record(turnId: string, relPath: string, existed: boolean, content: string | null): Promise<CheckpointRecord | null> {
    await this.load()
    if (this.data.records.some((record) => record.turnId === turnId && record.path === relPath)) return null
    if (content !== null && content.length > MAX_FILE_CHARS) return null
    const record: CheckpointRecord = {
      id: randomUUID(),
      turnId,
      path: relPath,
      existed,
      content: existed ? (content ?? '') : null,
      createdAt: new Date().toISOString()
    }
    this.data.records.push(record)
    this.trim()
    await this.save()
    return record
  }

  async listGroups(): Promise<CheckpointGroup[]> {
    await this.load()
    const groups = new Map<string, CheckpointGroup>()
    for (const record of this.data.records) {
      const group = groups.get(record.turnId) ?? { turnId: record.turnId, createdAt: record.createdAt, files: [] }
      if (!group.files.includes(record.path)) group.files.push(record.path)
      groups.set(record.turnId, group)
    }
    return [...groups.values()].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  }

  async hasTurn(turnId: string): Promise<boolean> {
    await this.load()
    return this.data.records.some((record) => record.turnId === turnId)
  }

  /**
   * Restore every snapshotted file for a turn (newest snapshot per path wins).
   * `restore` returns true on success; failed files are kept and reported as missing.
   */
  async rewind(
    turnId: string,
    restore: (relPath: string, existed: boolean, content: string | null) => Promise<boolean>
  ): Promise<RewindResult> {
    await this.load()
    const records = this.data.records.filter((record) => record.turnId === turnId)
    const restored: string[] = []
    let missing = 0
    const removeIds = new Set<string>()
    for (const record of [...records].reverse()) {
      if (removeIds.has(record.id)) continue
      let ok = false
      try {
        ok = await restore(record.path, record.existed, record.content)
      } catch {
        ok = false
      }
      if (ok) {
        restored.push(record.path)
        removeIds.add(record.id)
      } else {
        missing += 1
      }
    }
    if (removeIds.size > 0) {
      this.data.records = this.data.records.filter((record) => !removeIds.has(record.id))
      await this.save()
    }
    return { restored, removed: removeIds.size, missing }
  }

  async discardTurn(turnId: string): Promise<number> {
    await this.load()
    const before = this.data.records.length
    this.data.records = this.data.records.filter((record) => record.turnId !== turnId)
    const removed = before - this.data.records.length
    if (removed > 0) await this.save()
    return removed
  }
}

export function defaultCheckpointPath(userData: string): string {
  return join(userData, 'checkpoints.json')
}

export type { RewindMode }
