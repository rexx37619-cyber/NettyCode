export type AutoDecision = {
  time: string
  tool: string
  target: string
  decision: 'allow' | 'ask'
  reason: string
}

const MAX_LOG = 200
const log: AutoDecision[] = []

/** Commands that are never auto-approved under Auto mode — they always fall back to Ask. */
export function isDestructiveShellCommand(command: string): boolean {
  const c = command.trim()
  if (!c) return false
  const patterns: RegExp[] = [
    /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|-rf|-fr|-r\s+-f|-f\s+-r)\b/i,
    /remove-item\b[^\n]*-recurse[^\n]*-force|remove-item\b[^\n]*-force[^\n]*-recurse/i,
    /\b(del|erase)\b[^\n]*\/s/i,
    /\b(rd|rmdir)\b[^\n]*\/s/i,
    /\bformat\b\s+[a-z]:/i,
    /\bmkfs\b/i,
    /\bdd\b[^\n]*\bof=\/dev\//i,
    /\bgit\s+push\b[^\n]*(\s--force(-with-lease)?\b|\s-f\b)/i,
    /\bgit\s+reset\b[^\n]*--hard\b/i,
    /\bgit\s+clean\b[^\n]*-[a-z]*f/i,
    /\b(shutdown|restart-computer|stop-computer)\b/i,
    /\breg\s+delete\b/i,
    /\bdiskpart\b/i,
    /\b(bcdedit|takeown|icacls)\b/i,
    /\bchmod\s+-R\s+777\s+\//i,
    /:\s*\(\s*\)\s*\{/,
    /\b(curl|wget|irm|invoke-webrequest)\b[^\n]*\|\s*(sh|bash|iex|powershell|cmd)\b/i
  ]
  return patterns.some((pattern) => pattern.test(c))
}

export function isSystemPath(target: string): boolean {
  return /^(c:\\windows|c:\\program files|c:\\programdata|\/etc\/|\/usr\/|\/bin\/|\/sbin\/|\/system\/|\/library\/)/i.test(
    target.trim()
  )
}

/** Auto mode: shell commands are auto-approved only when they are not destructive. */
export function classifyAutoShell(command: string): { allow: boolean; reason: string } {
  if (isDestructiveShellCommand(command)) {
    return { allow: false, reason: 'destructive shell pattern — requires Ask approval' }
  }
  return { allow: true, reason: 'non-destructive shell command' }
}

export function logAutoDecision(entry: Omit<AutoDecision, 'time'>): AutoDecision {
  const record: AutoDecision = { ...entry, time: new Date().toISOString() }
  log.push(record)
  if (log.length > MAX_LOG) log.shift()
  console.log(`[auto-policy] ${record.decision.toUpperCase()} ${record.tool} ${record.target} — ${record.reason}`)
  return record
}

export function getAutoLog(): AutoDecision[] {
  return [...log]
}

export function clearAutoLog(): void {
  log.length = 0
}
