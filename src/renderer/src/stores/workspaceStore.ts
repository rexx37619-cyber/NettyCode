import { create } from 'zustand'
import type { ContextPin, TreeNode, WorkspaceInfo } from '@shared/types'

export interface FlatFile {
  path: string
  name: string
}

export function flattenFiles(tree: TreeNode[]): FlatFile[] {
  const files: FlatFile[] = []
  const visit = (nodes: TreeNode[]): void => {
    for (const node of nodes) {
      if (node.type === 'file') files.push({ path: node.path, name: node.name })
      else if (node.children) visit(node.children)
    }
  }
  visit(tree)
  return files
}

export function flattenFolders(tree: TreeNode[]): FlatFile[] {
  const dirs: FlatFile[] = []
  const visit = (nodes: TreeNode[]): void => {
    for (const node of nodes) {
      if (node.type === 'dir') {
        dirs.push({ path: node.path, name: node.name })
        if (node.children) visit(node.children)
      }
    }
  }
  visit(tree)
  return dirs
}

interface WorkspaceState {
  info: WorkspaceInfo | null
  tree: TreeNode[]
  pins: ContextPin[]
  loading: boolean
  refresh(): Promise<void>
  addPin(pin: ContextPin): void
  removePin(path: string): void
  clearPins(): void
}

export const useWorkspaceStore = create<WorkspaceState>((set, get) => ({
  info: null,
  tree: [],
  pins: [],
  loading: false,
  async refresh() {
    set({ loading: true })
    try {
      const info = await window.netty.workspace.current()
      const tree = info ? await window.netty.workspace.tree() : []
      set({ info, tree })
    } finally {
      set({ loading: false })
    }
  },
  addPin(pin) {
    const pins = get().pins
    if (pins.some((existing) => existing.path === pin.path && existing.kind === pin.kind)) return
    set({ pins: [...pins, pin] })
  },
  removePin(path) {
    set({ pins: get().pins.filter((pin) => pin.path !== path) })
  },
  clearPins() {
    set({ pins: [] })
  }
}))