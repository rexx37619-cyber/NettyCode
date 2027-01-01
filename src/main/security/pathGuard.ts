import { realpath, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'

function inside(root: string, target: string): boolean {
  if (target === root) return true
  const rel = relative(root, target)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

export async function canonicalRoot(root: string): Promise<string> {
  if (!root) throw new Error('No workspace folder is open.')
  return realpath(root)
}

/** Resolve a workspace-relative path and refuse anything that escapes the canonical root. */
export async function resolveInWorkspace(root: string, rel: string): Promise<string> {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new Error('Invalid workspace path.')
  const canonical = await canonicalRoot(root)
  const trimmed = rel.trim() === '' ? '.' : rel.trim()
  if (isAbsolute(trimmed)) throw new Error('Use workspace-relative paths, not absolute paths.')
  const candidate = resolve(canonical, trimmed)
  if (!inside(canonical, candidate)) throw new Error('Path is outside the open workspace.')

  // For existing paths, follow symlinks and check the real destination.
  try {
    const real = await realpath(candidate)
    if (!inside(canonical, real)) throw new Error('Symlink target escapes the workspace.')
    return real
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }

  // For new paths, verify the nearest existing ancestor is still inside the workspace.
  let ancestor = dirname(candidate)
  for (;;) {
    try {
      const realAncestor = await realpath(ancestor)
      if (!inside(canonical, realAncestor)) throw new Error('Symlink target escapes the workspace.')
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const parent = dirname(ancestor)
      if (parent === ancestor) break
      ancestor = parent
    }
  }
  return candidate
}

export async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isDirectory()
  } catch {
    return false
  }
}

export function relativeToWorkspace(root: string, abs: string): string {
  const rel = relative(root, abs)
  return (rel === '' ? basename(root) : rel).split(sep).join('/')
}