import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ContextPin, ResolvedPin } from '@shared/types'
import { canonicalRoot, resolveInWorkspace } from '../security/pathGuard'
import { listWorkspaceFiles } from './tree'

const MAX_FILE_CHARS = 60_000
const MAX_FOLDER_CHARS = 80_000
const MAX_FOLDER_FILES = 40
const MAX_BINARY_SIZE = 512 * 1024

export async function resolvePins(rootInput: string, pins: ContextPin[]): Promise<ResolvedPin[]> {
  const root = await canonicalRoot(rootInput)
  const resolved: ResolvedPin[] = []
  for (const pin of pins.slice(0, 50)) {
    try {
      const abs = await resolveInWorkspace(root, pin.path)
      const info = await stat(abs)
      if (pin.kind === 'file') {
        if (!info.isFile()) throw new Error('Not a file')
        const buffer = await readFile(abs)
        if (buffer.includes(0)) {
          resolved.push({ pin, content: '[binary file omitted]', truncated: false, files: 1 })
          continue
        }
        const text = buffer.toString('utf8')
        const truncated = text.length > MAX_FILE_CHARS
        resolved.push({
          pin,
          content: truncated ? `${text.slice(0, MAX_FILE_CHARS)}\n…[truncated]` : text,
          truncated,
          files: 1
        })
      } else {
        if (!info.isDirectory()) throw new Error('Not a folder')
        const prefix = pin.path.replace(/\\/g, '/').replace(/\/+$/, '')
        const all = await listWorkspaceFiles(root)
        const inside = all.filter((file) =>
          prefix ? file === prefix || file.startsWith(`${prefix}/`) : true
        )
        const chosen = inside.slice(0, MAX_FOLDER_FILES)
        const chunks: string[] = []
        let total = 0
        let truncated = inside.length > chosen.length
        let files = 0
        for (const file of chosen) {
          try {
            const fileInfo = await stat(join(root, file))
            if (fileInfo.size > MAX_BINARY_SIZE) continue
            const buffer = await readFile(join(root, file))
            if (buffer.includes(0)) continue
            const text = buffer.toString('utf8')
            if (total + text.length > MAX_FOLDER_CHARS) {
              truncated = true
              break
            }
            total += text.length
            files += 1
            chunks.push(`===== ${file} =====\n${text}`)
          } catch {
            // Skip unreadable files.
          }
        }
        resolved.push({
          pin,
          content: chunks.join('\n\n') || '[no readable text files]',
          truncated,
          files
        })
      }
    } catch (error) {
      resolved.push({
        pin,
        content: `[could not read pin: ${error instanceof Error ? error.message : String(error)}]`,
        truncated: false,
        files: 0
      })
    }
  }
  return resolved
}