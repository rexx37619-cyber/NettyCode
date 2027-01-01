import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Local diagnostic log with automatic secret redaction and size-capped rotation.
 * Pure Node (no Electron import) so redaction + rotation are unit-testable.
 *
 * Redacts: bearer tokens, `sk-...`, `nvapi-...`, PUTER keys/tokens, Authorization
 * headers, cookies, e-mail addresses, Google OAuth tokens and prompt/chat bodies.
 */

export const DIAGNOSTIC_LOG_MAX_BYTES = 5 * 1024 * 1024
export const DIAGNOSTIC_LOG_MAX_FILES = 2

const REDACTIONS: Array<[RegExp, string]> = [
  // Authorization: Bearer <token> / Bearer <token>
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]'],
  [/(Authorization\s*[:=]\s*["']?)(?:Bearer\s+)?[^\s"',}\r\n]+/gi, '$1[REDACTED]'],
  // Provider API keys
  [/\bsk-[A-Za-z0-9_-]{6,}/g, 'sk-[REDACTED]'],
  [/\bnvapi-[A-Za-z0-9_-]{6,}/g, 'nvapi-[REDACTED]'],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, '[REDACTED-GOOGLE-KEY]'],
  // PUTER tokens / keys (env vars, JSON fields, prefixed values)
  [/\bPUTER[A-Z0-9_]*\s*[:=]\s*["']?[^\s"',}\r\n]+/gi, 'PUTER_[REDACTED]=[REDACTED]'],
  [/\bputer[_-](?:api[_-]?)?(?:key|token|secret)[\s"']*[:=]\s*["']?[A-Za-z0-9._~+/=-]{6,}/gi, 'puter_key=[REDACTED]'],
  [/\bputer[_-][A-Za-z0-9_-]{8,}/gi, 'puter_[REDACTED]'],
  // Google OAuth tokens
  [/\bya29\.[A-Za-z0-9._-]{10,}/g, '[REDACTED-GOOGLE-ACCESS]'],
  [/\b1\/\/[A-Za-z0-9._-]{10,}/g, '[REDACTED-GOOGLE-REFRESH]'],
  // Cookies
  [/((?:Set-)?Cookie\s*[:=]\s*)[^\r\n]+/gi, '$1[REDACTED]'],
  [/\b(?:sessionid|SID|HSID|SSID|APISID|SAPISID|__Secure-[A-Za-z0-9_-]+)=([^;\s]+)/g, '[COOKIE]=[REDACTED]'],
  // E-mail addresses
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[redacted-email]'],
  // Prompt / chat bodies (JSON fields and key: value lines)
  [
    /("?(?:prompt|content|messages|text|body|instructions|systemPrompt)"?\s*:\s*)("(?:[^"\\]|\\.)*"|\[[\s\S]*?\]|[^\r\n,}]+)/gi,
    '$1"[redacted-body]"'
  ],
  [/((?:^|\s)(?:prompt|user message|assistant message|response)\s*[:=]\s*)[^\r\n]+/gi, '$1[redacted-body]']
]

/** Remove secrets, tokens, cookies, e-mails and prompt bodies from a log line. */
export function redactDiagnostics(input: string): string {
  let text = typeof input === 'string' ? input : String(input ?? '')
  for (const [pattern, replacement] of REDACTIONS) {
    text = text.replace(pattern, replacement)
  }
  return text
}

export interface DiagnosticLogOptions {
  maxBytes?: number
  maxBackups?: number
  fileName?: string
}

/** Append-only diagnostic log that rotates before crossing `maxBytes` (default 5 MB). */
export class RotatingDiagnosticLog {
  private readonly maxBytes: number
  private readonly maxBackups: number
  private readonly fileName: string

  constructor(
    readonly dir: string,
    options: DiagnosticLogOptions = {}
  ) {
    this.maxBytes = options.maxBytes ?? DIAGNOSTIC_LOG_MAX_BYTES
    this.maxBackups = options.maxBackups ?? DIAGNOSTIC_LOG_MAX_FILES
    this.fileName = options.fileName ?? 'diagnostic.log'
  }

  get filePath(): string {
    return join(this.dir, this.fileName)
  }

  private rotationPath(index: number): string {
    return `${this.filePath}.${index}`
  }

  private rotateIfNeeded(incomingBytes: number): void {
    if (!existsSync(this.filePath)) return
    const size = statSync(this.filePath).size
    if (size + incomingBytes <= this.maxBytes) return
    // Drop the oldest backup, shift the rest, then move the active file to `.1`.
    try {
      rmSync(this.rotationPath(this.maxBackups), { force: true })
    } catch {
      // best-effort
    }
    for (let index = this.maxBackups - 1; index >= 1; index -= 1) {
      const from = this.rotationPath(index)
      if (existsSync(from)) {
        try {
          renameSync(from, this.rotationPath(index + 1))
        } catch {
          // best-effort
        }
      }
    }
    try {
      renameSync(this.filePath, this.rotationPath(1))
    } catch {
      // if rotation fails we still truncate below by removing the oversized file
      try {
        rmSync(this.filePath, { force: true })
      } catch {
        // give up on rotation; next append starts fresh
      }
    }
  }

  append(level: 'info' | 'warn' | 'error', message: string, details?: Record<string, unknown>): void {
    const payload = details ? `${message} ${JSON.stringify(details)}` : message
    const safe = redactDiagnostics(payload).replace(/[\r\n]+/g, ' ')
    const line = `${new Date().toISOString()} [${level}] ${safe}\n`
    const bytes = Buffer.byteLength(line, 'utf8')
    try {
      mkdirSync(this.dir, { recursive: true })
      this.rotateIfNeeded(bytes)
      appendFileSync(this.filePath, line, { encoding: 'utf8', mode: 0o600 })
    } catch {
      // Diagnostics must never break the app.
    }
  }

  info(message: string, details?: Record<string, unknown>): void {
    this.append('info', message, details)
  }

  warn(message: string, details?: Record<string, unknown>): void {
    this.append('warn', message, details)
  }

  error(message: string, details?: Record<string, unknown>): void {
    this.append('error', message, details)
  }

  /** Current byte size of the active log (0 when missing). */
  sizeBytes(): number {
    try {
      return existsSync(this.filePath) ? statSync(this.filePath).size : 0
    } catch {
      return 0
    }
  }

  /** Last `maxBytes` of the already-redacted log file, for safe diagnostics export. */
  readTail(maxBytes = 64 * 1024): string {
    try {
      if (!existsSync(this.filePath)) return ''
      const content = readFileSync(this.filePath, 'utf8')
      if (Buffer.byteLength(content, 'utf8') <= maxBytes) return content
      return content.slice(-maxBytes)
    } catch {
      return ''
    }
  }
}
