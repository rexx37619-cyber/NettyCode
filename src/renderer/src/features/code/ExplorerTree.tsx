import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  RefreshCw
} from 'lucide-react'
import { useMemo, useState } from 'react'
import type { TreeNode } from '@shared/types'
import { useAppStore } from '../../stores/appStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'

function iconForFile(name: string): React.JSX.Element {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'json' || ext === 'jsonc') return <FileJson className="file-icon json" />
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'css', 'html', 'py', 'rs', 'go'].includes(ext))
    return <FileCode2 className="file-icon code" />
  return <FileText className="file-icon plain" />
}

interface NodeProps {
  node: TreeNode
  depth: number
  expanded: Set<string>
  toggle(path: string): void
  pins: Set<string>
  onPinFile(path: string): void
  activePath: string | null
}

function TreeRow({
  node,
  depth,
  expanded,
  toggle,
  pins,
  onPinFile,
  activePath
}: NodeProps): React.JSX.Element {
  const isDir = node.type === 'dir'
  const open = expanded.has(node.path)
  const pinned = pins.has(node.path)
  return (
    <>
      <button
        className={`tree-row ${isDir ? 'dir' : 'file'} ${activePath === node.path ? 'active' : ''} ${
          pinned ? 'pinned' : ''
        }`}
        style={{ paddingLeft: 10 + depth * 14 }}
        title={isDir ? node.path : `${node.path} — click to pin in chat`}
        onClick={() => (isDir ? toggle(node.path) : onPinFile(node.path))}
      >
        <span className="tree-chevron">
          {isDir ? open ? <ChevronDown /> : <ChevronRight /> : null}
        </span>
        {isDir ? open ? <FolderOpen className="file-icon dir" /> : <Folder className="file-icon dir" /> : iconForFile(node.name)}
        <span className="tree-label">{node.name}</span>
        {isDir && node.children && (
          <span className="tree-count">{node.children.length}</span>
        )}
        {pinned && <span className="pin-dot" aria-label="Pinned for chat" />}
      </button>
      {isDir && open && node.children && (
        <div className="tree-children">
          {node.children.map((child) => (
            <TreeRow
              key={child.path}
              node={child}
              depth={depth + 1}
              expanded={expanded}
              toggle={toggle}
              pins={pins}
              onPinFile={onPinFile}
              activePath={activePath}
            />
          ))}
        </div>
      )}
    </>
  )
}

export function ExplorerTree(): React.JSX.Element {
  const { info, tree, pins, addPin, refresh } = useWorkspaceStore()
  const chooseWorkspace = useAppStore((state) => state.chooseWorkspace)
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const [filter, setFilter] = useState('')
  const [activePath, setActivePath] = useState<string | null>(null)

  const pinSet = useMemo(() => new Set(pins.map((pin) => pin.path)), [pins])

  const toggle = (path: string): void => {
    setExpanded((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const visibleTree = useMemo(() => {
    const query = filter.trim().toLowerCase()
    if (!query) return tree
    const matches = (node: TreeNode): boolean => {
      if (node.name.toLowerCase().includes(query)) return true
      return (node.children ?? []).some(matches)
    }
    const prune = (nodes: TreeNode[]): TreeNode[] =>
      nodes
        .filter(matches)
        .map((node) =>
          node.type === 'dir' && node.children
            ? { ...node, children: prune(node.children) }
            : node
        )
    return prune(tree)
  }, [tree, filter])

  const autoExpanded = useMemo(() => {
    if (!filter.trim()) return expanded
    const all = new Set(expanded)
    const visit = (nodes: TreeNode[]): void => {
      for (const node of nodes) {
        if (node.type === 'dir') {
          all.add(node.path)
          if (node.children) visit(node.children)
        }
      }
    }
    visit(visibleTree)
    return all
  }, [expanded, filter, visibleTree])

  return (
    <aside className="explorer">
      <header className="explorer-header">
        <span>Explorer</span>
        <div>
          <button title="Refresh tree" aria-label="Refresh tree" onClick={() => void refresh()}>
            <RefreshCw />
          </button>
          <button
            title="Switch workspace folder"
            aria-label="Switch workspace folder"
            onClick={() => void chooseWorkspace()}
          >
            <FolderOpen />
          </button>
        </div>
      </header>
      {info ? (
        <>
          <div className="explorer-root">
            <ChevronDown />
            <span>{info.name.toUpperCase()}</span>
          </div>
          <input
            className="explorer-filter"
            placeholder="Filter files…"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <div className="tree-scroll">
            {visibleTree.length === 0 ? (
              <div className="explorer-empty">
                {tree.length === 0 ? 'No readable files in this folder.' : 'No files match the filter.'}
              </div>
            ) : (
              visibleTree.map((node) => (
                <TreeRow
                  key={node.path}
                  node={node}
                  depth={0}
                  expanded={autoExpanded}
                  toggle={toggle}
                  pins={pinSet}
                  activePath={activePath}
                  onPinFile={(path) => {
                    addPin({ path, kind: 'file' })
                    setActivePath(path)
                  }}
                />
              ))
            )}
          </div>
          <footer className="explorer-footer">
            <span>Click a file to pin it to chat</span>
            <span className="muted">{info.root}</span>
          </footer>
        </>
      ) : (
        <div className="explorer-empty-state">
          <FolderOpen />
          <strong>No folder open</strong>
          <p>Open a workspace folder to browse files, pin context, and let Netty read and edit code with your approval.</p>
          <button className="primary-button" onClick={() => void chooseWorkspace()}>
            Select folder
          </button>
        </div>
      )}
    </aside>
  )
}