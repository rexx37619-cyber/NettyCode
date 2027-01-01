import { app, dialog } from 'electron'
import { copyFile, mkdir, readdir, readFile, stat, unlink } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import type { CustomFontInfo } from '@shared/types'

const MAX_FONT_BYTES = 6 * 1024 * 1024
const ALLOWED = ['.woff2', '.otf', '.ttf']

function fontsDir(): string {
  return join(app.getPath('userData'), 'fonts')
}

function formatFor(ext: string): CustomFontInfo['format'] {
  return ext === '.woff2' ? 'woff2' : ext === '.otf' ? 'opentype' : 'truetype'
}

async function clearFiles(): Promise<void> {
  const entries = await readdir(fontsDir()).catch(() => [] as string[])
  for (const entry of entries) await unlink(join(fontsDir(), entry)).catch(() => undefined)
}

/** Pick a local .woff2/.otf/.ttf font, copy it into userData/fonts and return metadata (no file path crosses IPC). */
export async function pickCustomFont(window: Electron.BrowserWindow): Promise<CustomFontInfo | null> {
  const picked = await dialog.showOpenDialog(window, {
    title: 'Choose a local font file',
    properties: ['openFile'],
    filters: [{ name: 'Fonts', extensions: ['woff2', 'otf', 'ttf'] }]
  })
  const source = picked.filePaths[0]
  if (picked.canceled || !source) return null
  const ext = extname(source).toLowerCase()
  if (!ALLOWED.includes(ext)) throw new Error('Only .woff2, .otf and .ttf font files are supported.')
  const info = await stat(source)
  if (!info.isFile()) throw new Error('That path is not a file.')
  if (info.size > MAX_FONT_BYTES) throw new Error('Font file is larger than 6 MB.')
  await mkdir(fontsDir(), { recursive: true })
  await clearFiles()
  const file = `custom-${Date.now().toString(36)}${ext}`
  await copyFile(source, join(fontsDir(), file))
  return { name: basename(source), file, format: formatFor(ext), bytes: info.size }
}

/** Read the stored custom font as a data: URL (CSP allows font-src 'self' data:). */
export async function readCustomFont(file: string): Promise<CustomFontInfo | null> {
  if (!file || basename(file) !== file) return null
  const ext = extname(file).toLowerCase()
  if (!ALLOWED.includes(ext)) return null
  try {
    const buffer = await readFile(join(fontsDir(), file))
    if (buffer.length > MAX_FONT_BYTES) return null
    const mime = ext === '.woff2' ? 'font/woff2' : ext === '.otf' ? 'font/otf' : 'font/ttf'
    return {
      name: file,
      file,
      format: formatFor(ext),
      bytes: buffer.length,
      dataUrl: `data:${mime};base64,${buffer.toString('base64')}`
    }
  } catch {
    return null
  }
}

export async function clearCustomFont(): Promise<void> {
  await clearFiles()
}
