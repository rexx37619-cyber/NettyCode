import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import ignore, { type Ignore } from 'ignore'

/** Always excluded regardless of .gitignore contents. */
const ALWAYS_IGNORED = new Set(['.git', 'node_modules', '.DS_Store', 'Thumbs.db'])

export interface WorkspaceMatcher {
  ignores(relativePath: string, isDir: boolean): boolean
}

export async function loadWorkspaceMatcher(root: string): Promise<WorkspaceMatcher> {
  const ig: Ignore = ignore()
  ig.add(['node_modules/', '.git/'])
  try {
    const gitignore = await readFile(join(root, '.gitignore'), 'utf8')
    ig.add(gitignore)
  } catch {
    // No .gitignore — built-in exclusions still apply.
  }
  return {
    ignores(relativePath: string, isDir: boolean): boolean {
      const normalized = relativePath.replace(/\\/g, '/').replace(/^\.\//, '')
      if (!normalized) return false
      if (ALWAYS_IGNORED.has(normalized.split('/')[0])) return true
      return ig.ignores(isDir ? `${normalized}/` : normalized)
    }
  }
}