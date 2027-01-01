import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { listWorkspaceFiles } from './tree'
import { canonicalRoot, resolveInWorkspace } from '../security/pathGuard'

const MAX_GREP_FILE_BYTES = 512 * 1024

export function globToRegExp(pattern: string): RegExp {
  let out = ''
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index += 1
        if (pattern[index + 1] === '/') index += 1
        out += '(?:.*/)?'
      } else {
        out += '[^/]*'
      }
    } else if (char === '?') {
      out += '[^/]'
    } else if (char === '{') {
      const close = pattern.indexOf('}', index)
      if (close > index) {
        const options = pattern
          .slice(index + 1, close)
          .split(',')
          .map((item) => item.replace(/[.+^$()|[\]\\]/g, '\\$&'))
        out += `(?:${options.join('|')})`
        index = close
      } else {
        out += '\\{'
      }
    } else {
      out += char.replace(/[.+^$()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${out}$`, 'i')
}

export async function globSearch(
  root: string,
  pattern: string,
  subPath = '.'
): Promise<{ files: string[]; truncated: boolean }> {
  const canonical = await canonicalRoot(root)
  const prefix = subPath && subPath !== '.' ? subPath.replace(/\\/g, '/').replace(/\/+$/, '') : ''
  if (prefix) await resolveInWorkspace(canonical, prefix)
  const matcher = globToRegExp(pattern.replace(/\\/g, '/'))
  const all = await listWorkspaceFiles(canonical)
  const matched: string[] = []
  for (const file of all) {
    if (prefix && !(file === prefix || file.startsWith(`${prefix}/`))) continue
    const target = prefix ? file.slice(prefix.length + 1) : file
    if (matcher.test(target) || matcher.test(file)) matched.push(file)
    if (matched.length >= 200) break
  }
  return { files: matched, truncated: matched.length >= 200 }
}

export interface GrepMatch {
  path: string
  line: number
  text: string
}

export async function grepSearch(
  root: string,
  query: string,
  options: { glob?: string; maxResults?: number } = {}
): Promise<{ matches: GrepMatch[]; truncated: boolean }> {
  const canonical = await canonicalRoot(root)
  const maxResults = options.maxResults ?? 80
  let pattern: RegExp
  try {
    pattern = new RegExp(query, 'i')
  } catch {
    pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')
  }
  const globFilter = options.glob ? globToRegExp(options.glob.replace(/\\/g, '/')) : null
  const files = await listWorkspaceFiles(canonical)
  const matches: GrepMatch[] = []
  let truncated = false
  for (const file of files) {
    if (globFilter && !globFilter.test(file)) continue
    const abs = join(canonical, file)
    try {
      const info = await stat(abs)
      if (info.size > MAX_GREP_FILE_BYTES) continue
      const buffer = await readFile(abs)
      if (buffer.includes(0)) continue
      const lines = buffer.toString('utf8').split(/\r?\n/)
      for (let index = 0; index < lines.length; index += 1) {
        if (!pattern.test(lines[index])) continue
        matches.push({ path: file, line: index + 1, text: lines[index].trim().slice(0, 240) })
        if (matches.length >= maxResults) {
          truncated = true
          return { matches, truncated }
        }
      }
    } catch {
      // Skip unreadable files.
    }
  }
  return { matches, truncated }
}