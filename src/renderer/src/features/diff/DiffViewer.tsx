import { Check, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { DiffHunk } from '@shared/types'
import { highlightLines, langForPath, type HighlightToken } from '../../lib/highlight'
import { useAppStore } from '../../stores/appStore'

type LineType = 'add' | 'del' | 'ctx'

interface Cell {
  type: LineType
  text: string
  no: number
  tokens?: HighlightToken[]
}

interface SplitRow {
  left?: Cell
  right?: Cell
}

interface HunkView {
  label: string
  unified: Cell[]
  split: SplitRow[]
}

function buildCells(
  hunk: DiffHunk,
  oldTokens: HighlightToken[][] | null,
  newTokens: HighlightToken[][] | null
): { unified: Cell[]; split: SplitRow[] } {
  const unified: Cell[] = []
  const split: SplitRow[] = []
  let oldNo = hunk.oldStart
  let newNo = hunk.newStart
  let oldIdx = 0
  let newIdx = 0
  let pendingDel: Cell[] = []
  let pendingAdd: Cell[] = []

  const flush = (): void => {
    const count = Math.max(pendingDel.length, pendingAdd.length)
    for (let index = 0; index < count; index += 1) {
      split.push({ left: pendingDel[index], right: pendingAdd[index] })
    }
    pendingDel = []
    pendingAdd = []
  }

  for (const raw of hunk.lines) {
    const marker = raw[0]
    const text = raw.slice(1)
    if (marker === '+') {
      const cell: Cell = { type: 'add', text, no: newNo, tokens: newTokens?.[newIdx] }
      newNo += 1
      newIdx += 1
      unified.push(cell)
      pendingAdd.push(cell)
    } else if (marker === '-') {
      const cell: Cell = { type: 'del', text, no: oldNo, tokens: oldTokens?.[oldIdx] }
      oldNo += 1
      oldIdx += 1
      unified.push(cell)
      pendingDel.push(cell)
    } else {
      flush()
      const tokens = newTokens?.[newIdx]
      const left: Cell = { type: 'ctx', text, no: oldNo, tokens: oldTokens?.[oldIdx] }
      const right: Cell = { type: 'ctx', text, no: newNo, tokens }
      oldNo += 1
      newNo += 1
      oldIdx += 1
      newIdx += 1
      unified.push(right)
      split.push({ left, right })
    }
  }
  flush()
  return { unified, split }
}

function LineContent({ cell }: { cell?: Cell }): React.JSX.Element {
  if (!cell) return <span className="diff-empty" />
  return (
    <span className="diff-code">
      {cell.tokens
        ? cell.tokens.map((token, index) => (
            <span key={index} style={token.color ? { color: token.color } : undefined}>
              {token.content}
            </span>
          ))
        : cell.text || ' '}
    </span>
  )
}

interface DiffViewerProps {
  filePath: string
  hunks: DiffHunk[]
  original?: string
  proposed?: string
  selectable?: boolean
  selected?: boolean[]
  onToggle?: (index: number) => void
  defaultMode?: 'unified' | 'split'
  compact?: boolean
}

export function DiffViewer({
  filePath,
  hunks,
  selectable = false,
  selected,
  onToggle,
  defaultMode = 'unified',
  compact = false
}: DiffViewerProps): React.JSX.Element {
  const theme = useAppStore((state) => state.settings?.theme ?? 'dark')
  const [mode, setMode] = useState<'unified' | 'split'>(defaultMode)
  const [tokens, setTokens] = useState<({ old: HighlightToken[][]; new: HighlightToken[][] } | null)[]>([])
  const runId = useRef(0)

  const totalLines = useMemo(
    () => hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0),
    [hunks]
  )

  useEffect(() => {
    const id = ++runId.current
    if (totalLines > 900) {
      setTokens(hunks.map(() => ({ old: [], new: [] })))
      return
    }
    const shikiTheme = theme === 'light' ? 'github-light-default' : 'github-dark-default'
    const lang = langForPath(filePath)
    void Promise.all(
      hunks.map(async (hunk) => {
        const oldText = hunk.lines
          .filter((line) => line[0] !== '+')
          .map((line) => line.slice(1))
          .join('\n')
        const newText = hunk.lines
          .filter((line) => line[0] !== '-')
          .map((line) => line.slice(1))
          .join('\n')
        const [old, next] = await Promise.all([
          highlightLines(oldText, lang, shikiTheme),
          highlightLines(newText, lang, shikiTheme)
        ])
        return { old, new: next }
      })
    ).then((result) => {
      if (id === runId.current) setTokens(result)
    })
    return () => {
      runId.current += 1
    }
  }, [filePath, hunks, theme, totalLines])

  const views = useMemo<HunkView[]>(
    () =>
      hunks.map((hunk, index) => ({
        label: `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
        ...buildCells(hunk, tokens[index]?.old ?? null, tokens[index]?.new ?? null)
      })),
    [hunks, tokens]
  )

  const isSelected = (index: number): boolean => (selected ? selected[index] !== false : true)

  return (
    <div className={`diff-viewer ${compact ? 'compact' : ''}`}>
      <div className="diff-toolbar">
        <span className="diff-path">{filePath}</span>
        <div className="diff-mode-toggle">
          <button
            className={mode === 'unified' ? 'active' : ''}
            onClick={() => setMode('unified')}
          >
            Unified
          </button>
          <button className={mode === 'split' ? 'active' : ''} onClick={() => setMode('split')}>
            Split
          </button>
        </div>
      </div>
      <div className="diff-body">
        {views.map((view, hunkIndex) => {
          const active = isSelected(hunkIndex)
          return (
            <section
              key={hunkIndex}
              className={`diff-hunk ${active ? '' : 'rejected'} ${selectable ? 'selectable' : ''}`}
            >
              <header className="diff-hunk-header">
                {selectable && onToggle && (
                  <button
                    className={`hunk-toggle ${active ? 'on' : 'off'}`}
                    aria-label={active ? 'Reject this hunk' : 'Accept this hunk'}
                    onClick={() => onToggle(hunkIndex)}
                  >
                    {active ? <Check /> : <X />}
                    {active ? 'Accepted' : 'Rejected'}
                  </button>
                )}
                <span className="hunk-label">{view.label}</span>
                <span className="hunk-index">Hunk {hunkIndex + 1}</span>
              </header>
              {mode === 'unified' ? (
                <div className="diff-table unified">
                  {view.unified.map((cell, lineIndex) => (
                    <div key={lineIndex} className={`diff-line ${cell.type}`}>
                      <span className="diff-no">{cell.type === 'add' ? '' : cell.no}</span>
                      <span className="diff-no">{cell.type === 'del' ? '' : cell.no}</span>
                      <span className="diff-sign">
                        {cell.type === 'add' ? '+' : cell.type === 'del' ? '-' : ' '}
                      </span>
                      <LineContent cell={cell} />
                    </div>
                  ))}
                </div>
              ) : (
                <div className="diff-table split">
                  {view.split.map((row, rowIndex) => (
                    <div key={rowIndex} className="diff-split-row">
                      {(['left', 'right'] as const).map((side) => {
                        const cell = row[side]
                        return (
                          <div
                            key={side}
                            className={`diff-line ${side} ${cell ? cell.type : 'empty'}`}
                          >
                            <span className="diff-no">{cell ? cell.no : ''}</span>
                            <span className="diff-sign">
                              {cell
                                ? cell.type === 'add'
                                  ? '+'
                                  : cell.type === 'del'
                                    ? '-'
                                    : ' '
                                : ''}
                            </span>
                            <LineContent cell={cell} />
                          </div>
                        )
                      })}
                    </div>
                  ))}
                </div>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}