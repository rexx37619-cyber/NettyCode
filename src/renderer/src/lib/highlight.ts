import { createHighlighter, type Highlighter } from 'shiki'

export interface HighlightToken {
  content: string
  color?: string
}

const LANGS = [
  'tsx',
  'typescript',
  'javascript',
  'jsx',
  'json',
  'css',
  'html',
  'markdown',
  'python',
  'bash',
  'sql',
  'yaml',
  'xml',
  'rust',
  'go',
  'java',
  'csharp',
  'cpp',
  'diff'
] as const

const THEMES = ['github-dark-default', 'github-light-default'] as const
export type HighlightTheme = (typeof THEMES)[number]

let highlighterPromise: Promise<Highlighter> | null = null

function highlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighter({
      themes: [...THEMES],
      langs: [...LANGS]
    })
  }
  return highlighterPromise
}

const EXTENSION_MAP: Record<string, string> = {
  ts: 'typescript',
  tsx: 'tsx',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'jsx',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  css: 'css',
  scss: 'css',
  less: 'css',
  html: 'html',
  htm: 'html',
  vue: 'html',
  svelte: 'html',
  md: 'markdown',
  mdx: 'markdown',
  py: 'python',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  ps1: 'bash',
  sql: 'sql',
  yml: 'yaml',
  yaml: 'yaml',
  xml: 'xml',
  svg: 'xml',
  rs: 'rust',
  go: 'go',
  java: 'java',
  cs: 'csharp',
  c: 'cpp',
  h: 'cpp',
  cpp: 'cpp',
  hpp: 'cpp',
  diff: 'diff',
  patch: 'diff'
}

export function langForPath(filePath: string): string {
  const name = filePath.split('/').pop() ?? filePath
  const ext = name.includes('.') ? name.split('.').pop()?.toLowerCase() ?? '' : ''
  return EXTENSION_MAP[ext] ?? 'text'
}

export async function highlightLines(
  code: string,
  lang: string,
  theme: HighlightTheme
): Promise<HighlightToken[][]> {
  try {
    const instance = await highlighter()
    const loaded = instance.getLoadedLanguages()
    const safeLang = loaded.includes(lang) ? lang : 'text'
    const result = instance.codeToTokens(code, {
      lang: safeLang as never,
      theme
    })
    return result.tokens.map((line) =>
      line.map((token) => ({ content: token.content, color: token.color }))
    )
  } catch {
    return code.split('\n').map((line) => [{ content: line }])
  }
}