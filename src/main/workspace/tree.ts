import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { TreeNode } from '@shared/types'
import { canonicalRoot } from '../security/pathGuard'
import { loadWorkspaceMatcher } from './ignore'

export interface WalkOptions {
  maxDepth?: number
  maxEntries?: number
}

export async function buildTree(rootInput: string, options: WalkOptions = {}): Promise<TreeNode[]> {
  const root = await canonicalRoot(rootInput)
  const matcher = await loadWorkspaceMatcher(root)
  const maxDepth = options.maxDepth ?? 8
  const maxEntries = options.maxEntries ?? 5000
  let seen = 0

  async function walk(absDir: string, relDir: string, depth: number): Promise<TreeNode[]> {
    if (depth > maxDepth || seen >= maxEntries) return []
    let entries
    try {
      entries = await readdir(absDir, { withFileTypes: true })
    } catch {
      return []
    }
    const dirs: TreeNode[] = []
    const files: TreeNode[] = []
    for (const entry of entries) {
      if (seen >= maxEntries) break
      if (entry.isSymbolicLink()) continue
      if (!entry.isDirectory() && !entry.isFile()) continue
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name
      if (matcher.ignores(rel, entry.isDirectory())) continue
      seen += 1
      if (entry.isDirectory()) {
        const children = depth < maxDepth ? await walk(join(absDir, entry.name), rel, depth + 1) : []
        dirs.push({ name: entry.name, path: rel, type: 'dir', children })
      } else {
        files.push({ name: entry.name, path: rel, type: 'file' })
      }
    }
    const byName = (a: TreeNode, b: TreeNode): number =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    dirs.sort(byName)
    files.sort(byName)
    return [...dirs, ...files]
  }

  return walk(root, '', 0)
}

/** Flatten the tree into a sorted list of workspace-relative file paths. */
export async function listWorkspaceFiles(rootInput: string, limit = 6000): Promise<string[]> {
  const tree = await buildTree(rootInput, { maxDepth: 12, maxEntries: limit })
  const files: string[] = []
  const visit = (nodes: TreeNode[]): void => {
    for (const node of nodes) {
      if (node.type === 'file') files.push(node.path)
      else if (node.children) visit(node.children)
    }
  }
  visit(tree)
  return files
}