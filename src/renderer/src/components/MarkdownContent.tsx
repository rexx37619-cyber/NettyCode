import { Check, Copy } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { highlightLines, type HighlightToken } from '../lib/highlight'
import { useAppStore } from '../stores/appStore'

const BLOCK_LANG: Record<string, string> = {
  ts: 'typescript',
  typescript: 'typescript',
  mts: 'typescript',
  tsx: 'tsx',
  js: 'javascript',
  javascript: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  jsx: 'jsx',
  json: 'json',
  jsonc: 'json',
  css: 'css',
  scss: 'css',
  less: 'css',
  html: 'html',
  htm: 'html',
  md: 'markdown',
  markdown: 'markdown',
  py: 'python',
  python: 'python',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  shell: 'bash',
  ps1: 'bash',
  sql: 'sql',
  yaml: 'yaml',
  yml: 'yaml',
  xml: 'xml',
  svg: 'xml',
  rs: 'rust',
  rust: 'rust',
  go: 'go',
  java: 'java',
  cs: 'csharp',
  csharp: 'csharp',
  c: 'cpp',
  cpp: 'cpp',
  'c++': 'cpp',
  diff: 'diff',
  patch: 'diff'
}

function normalizeLang(lang: string): string {
  const key = lang.trim().toLowerCase()
  if (!key) return 'text'
  return BLOCK_LANG[key] ?? 'text'
}

function CodeBlock({ code, lang }: { code: string; lang: string }): React.JSX.Element {
  const theme = useAppStore((state) => state.settings?.theme ?? 'dark')
  const [tokens, setTokens] = useState<HighlightToken[][] | null>(null)
  const [copied, setCopied] = useState(false)
  const normalized = normalizeLang(lang)

  useEffect(() => {
    let alive = true
    if (normalized === 'text' || code.length > 60_000) {
      setTokens(null)
      return
    }
    void highlightLines(
      code,
      normalized,
      theme === 'light' ? 'github-light-default' : 'github-dark-default'
    ).then((result) => {
      if (alive) setTokens(result)
    })
    return () => {
      alive = false
    }
  }, [code, normalized, theme])

  const copy = (): void => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    })
  }

  return (
    <div className="md-code">
      <div className="md-code-head">
        <span className="md-code-lang">{lang || 'text'}</span>
        <button className="md-code-copy" onClick={copy} aria-label="Copy code" title="Copy code">
          {copied ? <Check /> : <Copy />}
          <span>{copied ? 'Copied' : 'Copy'}</span>
        </button>
      </div>
      <pre className="md-code-pre">
        <code>
          {tokens
            ? tokens.map((line, index) => (
                <span className="md-code-line" key={index}>
                  {line.length === 0
                    ? '\n'
                    : line.map((token, tokenIndex) => (
                        <span
                          key={tokenIndex}
                          style={token.color ? { color: token.color } : undefined}
                        >
                          {token.content}
                        </span>
                      ))}
                  {index < tokens.length - 1 ? '\n' : ''}
                </span>
              ))
            : code}
        </code>
      </pre>
    </div>
  )
}

export function MarkdownContent({ text }: { text: string }): React.JSX.Element {
  const components = useMemo(
    () => ({
      pre({ children }: { children?: React.ReactNode }) {
        const child = Array.isArray(children) ? children[0] : children
        const props = (child as { props?: { className?: string; children?: React.ReactNode } } | null)?.props ?? {}
        const raw = Array.isArray(props.children)
          ? props.children.map((part) => (typeof part === 'string' ? part : '')).join('')
          : String(props.children ?? '')
        const code = raw.replace(/\n$/, '')
        const match = /language-([\w+#.-]+)/.exec(props.className ?? '')
        return <CodeBlock code={code} lang={match?.[1] ?? ''} />
      },
      code({ children, className }: { children?: React.ReactNode; className?: string }) {
        return <code className={`md-inline-code ${className ?? ''}`}>{children}</code>
      },
      a({ href, children }: { href?: string; children?: React.ReactNode }) {
        return (
          <a
            className="md-link"
            href={href}
            title={href}
            onClick={(event) => {
              // Navigation stays inside the app shell; external links are never opened blindly.
              event.preventDefault()
            }}
          >
            {children}
          </a>
        )
      }
    }),
    []
  )
  return (
    <div className="md-body">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
}