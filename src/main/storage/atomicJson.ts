import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * Crash-safe JSON/file writes: write to a sibling temp file, fsync it, then
 * atomically rename over the destination. A live file is never truncated in
 * place, so a crash mid-write leaves the previous version intact.
 */

let tempCounter = 0

function tempPathFor(destination: string): string {
  tempCounter += 1
  const base = destination.split(/[\\/]/).pop() ?? 'file'
  return join(dirname(destination), `.${base}.${process.pid}.${Date.now().toString(36)}.${tempCounter}.tmp`)
}

export interface AtomicWriteHooks {
  /** Test seam: runs after fsync and before the rename (throwing leaves the destination untouched). */
  beforeRename?: (temp: string, destination: string) => void
}

export interface AtomicWriteOptions {
  mode?: number
  encoding?: BufferEncoding
  hooks?: AtomicWriteHooks
}

export function writeFileAtomicSync(destination: string, data: string | Buffer, options: AtomicWriteOptions = {}): void {
  const mode = options.mode ?? 0o600
  const directory = dirname(destination)
  mkdirSync(directory, { recursive: true })
  const temp = tempPathFor(destination)
  const buffer = typeof data === 'string' ? Buffer.from(data, options.encoding ?? 'utf8') : data
  let fd: number | null = null
  try {
    fd = openSync(temp, 'wx', mode)
    let offset = 0
    while (offset < buffer.length) {
      offset += writeSync(fd, buffer, offset, buffer.length - offset)
    }
    fsyncSync(fd)
    closeSync(fd)
    fd = null
    options.hooks?.beforeRename?.(temp, destination)
    renameSync(temp, destination)
  } catch (error) {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        // already closed
      }
    }
    try {
      rmSync(temp, { force: true })
    } catch {
      // best-effort cleanup
    }
    throw error
  }
}

export function writeJsonAtomicSync(destination: string, value: unknown, options: AtomicWriteOptions & { pretty?: boolean } = {}): void {
  const text = options.pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value)
  writeFileAtomicSync(destination, text, options)
}

export async function writeFileAtomic(destination: string, data: string | Buffer, options: AtomicWriteOptions = {}): Promise<void> {
  const mode = options.mode ?? 0o600
  const directory = dirname(destination)
  await mkdir(directory, { recursive: true })
  const temp = tempPathFor(destination)
  const buffer = typeof data === 'string' ? Buffer.from(data, options.encoding ?? 'utf8') : data
  let handle: Awaited<ReturnType<typeof open>> | null = null
  try {
    handle = await open(temp, 'wx', mode)
    await handle.writeFile(buffer)
    await handle.sync()
    await handle.close()
    handle = null
    options.hooks?.beforeRename?.(temp, destination)
    await rename(temp, destination)
  } catch (error) {
    if (handle) {
      try {
        await handle.close()
      } catch {
        // already closed
      }
    }
    try {
      await unlink(temp)
    } catch {
      // best-effort cleanup
    }
    throw error
  }
}

export async function writeJsonAtomic(destination: string, value: unknown, options: AtomicWriteOptions & { pretty?: boolean } = {}): Promise<void> {
  const text = options.pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value)
  await writeFileAtomic(destination, text, options)
}

/** Read a JSON file, returning null when missing or malformed. */
export function readJsonSafe<T = unknown>(path: string): T | null {
  try {
    const { readFileSync } = require('node:fs') as typeof import('node:fs')
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}
