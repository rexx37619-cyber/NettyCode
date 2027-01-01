import type { DiffHunk } from './types'

/**
 * Apply a chosen subset of unified-diff hunks to `original` content.
 * Pure and deterministic: hunks are applied from the bottom of the file upward so
 * original line offsets stay valid even when earlier hunks are rejected.
 */
export function applyHunks(
  original: string,
  hunks: DiffHunk[],
  selected?: number[]
): { ok: true; content: string } | { ok: false; error: string } {
  const picked = selected ? new Set(selected) : new Set(hunks.map((_, index) => index))
  const trailingNewline = original.endsWith('\n') || original.length === 0
  const originalLines = original.length === 0 ? [] : original.replace(/\n$/, '').split('\n')
  const indexed = hunks
    .map((hunk, index) => ({ hunk, index }))
    .filter(({ index }) => picked.has(index))
    .sort((a, b) => b.hunk.oldStart - a.hunk.oldStart || b.index - a.index)

  const output = [...originalLines]
  for (const { hunk } of indexed) {
    const oldBlock: string[] = []
    const newBlock: string[] = []
    for (const line of hunk.lines) {
      const marker = line[0]
      const text = line.slice(1)
      if (marker === ' ') {
        oldBlock.push(text)
        newBlock.push(text)
      } else if (marker === '-') {
        oldBlock.push(text)
      } else if (marker === '+') {
        newBlock.push(text)
      }
    }
    const start =
      hunk.oldLines === 0
        ? Math.min(Math.max(hunk.oldStart, 0), output.length)
        : Math.max(hunk.oldStart - 1, 0)
    const actual = output.slice(start, start + oldBlock.length)
    if (oldBlock.length !== actual.length || oldBlock.some((line, index) => line !== actual[index])) {
      return { ok: false, error: `Hunk at old line ${hunk.oldStart} does not match the current file.` }
    }
    output.splice(start, oldBlock.length, ...newBlock)
  }

  const joined = output.join('\n')
  return {
    ok: true,
    content: joined.length === 0 ? '' : trailingNewline ? `${joined}\n` : joined
  }
}

/** Apply an entire patch; fails if any hunk is out of date. */
export function applyFullPatch(
  original: string,
  hunks: DiffHunk[]
): { ok: true; content: string } | { ok: false; error: string } {
  return applyHunks(original, hunks, undefined)
}

/** Parse a classic unified diff (with ---/+++ headers) into typed hunks. */
export function parseUnifiedDiff(patch: string): DiffHunk[] {
  const lines = patch.replace(/\r\n/g, '\n').split('\n')
  const hunks: DiffHunk[] = []
  let current: DiffHunk | null = null
  const finish = (): void => {
    if (current) {
      hunks.push(current)
      current = null
    }
  }
  for (const line of lines) {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (match) {
      finish()
      current = {
        oldStart: Number(match[1]),
        oldLines: match[2] === undefined ? 1 : Number(match[2]),
        newStart: Number(match[3]),
        newLines: match[4] === undefined ? 1 : Number(match[4]),
        lines: []
      }
      continue
    }
    if (!current) continue
    if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('\\')) continue
    if (line === '' && current.lines.length > 0) continue
    if (/^[ +\-]/.test(line)) current.lines.push(line[0] === ' ' ? ` ${line.slice(1)}` : line)
  }
  finish()
  return hunks
}

export function countChanges(hunks: DiffHunk[]): { additions: number; deletions: number } {
  let additions = 0
  let deletions = 0
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line[0] === '+') additions += 1
      else if (line[0] === '-') deletions += 1
    }
  }
  return { additions, deletions }
}

export function hunksToPatch(filePath: string, hunks: DiffHunk[]): string {
  const header = `--- a/${filePath}\n+++ b/${filePath}`
  const body = hunks
    .map((hunk) => {
      const range = `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`
      return [range, ...hunk.lines].join('\n')
    })
    .join('\n')
  return `${header}\n${body}\n`
}