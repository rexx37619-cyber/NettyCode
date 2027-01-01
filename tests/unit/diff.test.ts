import { describe, expect, it } from 'vitest'
import { structuredPatch } from 'diff'
import {
  applyFullPatch,
  applyHunks,
  countChanges,
  hunksToPatch,
  parseUnifiedDiff
} from '@shared/diff'
import type { DiffHunk } from '@shared/types'

function hunksOf(original: string, proposed: string): DiffHunk[] {
  return structuredPatch('file.ts', 'file.ts', original, proposed, '', '', { context: 3 }).hunks.map(
    (hunk) => ({
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
      lines: [...hunk.lines]
    })
  )
}

const originalLines = Array.from({ length: 25 }, (_, index) => `line ${index + 1}`)
const proposedLines = [...originalLines, 'line 26']
proposedLines[1] = 'line 2 changed'
proposedLines[19] = 'line 20 changed'
const ORIGINAL = `${originalLines.join('\n')}\n`
const PROPOSED = `${proposedLines.join('\n')}\n`

describe('applyHunks', () => {
  it('applies every hunk to reproduce the proposed file', () => {
    const hunks = hunksOf(ORIGINAL, PROPOSED)
    expect(hunks.length).toBeGreaterThanOrEqual(2)
    const result = applyHunks(ORIGINAL, hunks)
    expect(result).toEqual({ ok: true, content: PROPOSED })
  })

  it('applies only the accepted hunks and rejects the others', () => {
    const hunks = hunksOf(ORIGINAL, PROPOSED)
    const result = applyHunks(ORIGINAL, hunks, [0])
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.content).toContain('line 2 changed')
    expect(result.content).not.toContain('line 20 changed')
    expect(result.content).not.toContain('line 26')
    expect(result.content).toContain('line 25')
  })

  it('leaves the original untouched when every hunk is rejected', () => {
    const hunks = hunksOf(ORIGINAL, PROPOSED)
    expect(applyHunks(ORIGINAL, hunks, [])).toEqual({ ok: true, content: ORIGINAL })
  })

  it('creates a new file from an empty original', () => {
    const hunks = hunksOf('', 'hello\nworld\n')
    const result = applyHunks('', hunks)
    expect(result).toEqual({ ok: true, content: 'hello\nworld\n' })
  })

  it('fails cleanly when the file no longer matches the hunk', () => {
    const hunks = hunksOf(ORIGINAL, PROPOSED)
    const stale = ORIGINAL.replace('line 2\n', 'line 2 edited elsewhere\n')
    const result = applyHunks(stale, hunks)
    expect(result.ok).toBe(false)
  })
})

describe('unified diff parsing and round-trip', () => {
  it('parses a patch produced by hunksToPatch and applies it', () => {
    const hunks = hunksOf(ORIGINAL, PROPOSED)
    const patch = hunksToPatch('file.ts', hunks)
    const parsed = parseUnifiedDiff(patch)
    expect(parsed).toEqual(hunks)
    expect(applyFullPatch(ORIGINAL, parsed)).toEqual({ ok: true, content: PROPOSED })
  })

  it('parses hand-written patches without explicit line counts', () => {
    const patch = ['--- a/x.txt', '+++ b/x.txt', '@@ -1 +1 @@', '-old', '+new'].join('\n')
    const parsed = parseUnifiedDiff(patch)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-old', '+new'] })
    expect(applyHunks('old\n', parsed)).toEqual({ ok: true, content: 'new\n' })
  })

  it('counts additions and deletions', () => {
    expect(countChanges(hunksOf(ORIGINAL, PROPOSED))).toEqual({ additions: 3, deletions: 2 })
  })
})