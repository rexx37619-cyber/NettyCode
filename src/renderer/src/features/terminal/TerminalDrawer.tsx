import { FitAddon } from '@xterm/addon-fit'
import { Terminal, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { CircleAlert, RefreshCw, TerminalSquare, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useAppStore } from '../../stores/appStore'
import { useTerminalStore } from '../../stores/terminalStore'

type Status = 'idle' | 'starting' | 'ready' | 'exited' | 'unavailable'

const DARK_THEME: ITheme = {
  background: '#161614',
  foreground: '#d8d4cc',
  cursor: '#d47454',
  cursorAccent: '#161614',
  selectionBackground: 'rgba(212,116,84,0.24)',
  black: '#1e1e1c',
  red: '#e2706a',
  green: '#7fbf8e',
  yellow: '#d9a441',
  blue: '#8fa8c8',
  magenta: '#b48ab5',
  cyan: '#9fb7b3',
  white: '#d8d4cc',
  brightBlack: '#7c7872',
  brightRed: '#eda19b',
  brightGreen: '#a5d3ae',
  brightYellow: '#e8c477',
  brightBlue: '#b1c4dc',
  brightMagenta: '#cfa8cf',
  brightCyan: '#bccfcb',
  brightWhite: '#ffffff'
}

const LIGHT_THEME: ITheme = {
  background: '#f6f5f0',
  foreground: '#1c1b18',
  cursor: '#c9643f',
  cursorAccent: '#f6f5f0',
  selectionBackground: 'rgba(201,100,63,0.18)',
  black: '#1c1b18',
  red: '#c0392b',
  green: '#2f855a',
  yellow: '#a16207',
  blue: '#3b6ea5',
  magenta: '#8a4f8f',
  cyan: '#4f7e7a',
  white: '#4e4b45',
  brightBlack: '#807c73',
  brightRed: '#c0392b',
  brightGreen: '#2f855a',
  brightYellow: '#a16207',
  brightBlue: '#3b6ea5',
  brightMagenta: '#8a4f8f',
  brightCyan: '#4f7e7a',
  brightWhite: '#1c1b18'
}

const TERMINAL_NAME = 'xterm-256color'

export function TerminalDrawer(): React.JSX.Element {
  const open = useTerminalStore((state) => state.open)
  const height = useTerminalStore((state) => state.height)
  const setHeight = useTerminalStore((state) => state.setHeight)
  const closeDrawer = useTerminalStore((state) => state.closeDrawer)
  const theme = useAppStore((state) => state.settings?.theme ?? 'dark')

  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const idRef = useRef<string | null>(null)
  const statusRef = useRef<Status>('idle')
  const [status, setStatus] = useState<Status>('idle')
  const [error, setError] = useState<string | null>(null)
  const [shell, setShell] = useState<string>('')

  const setPhase = (next: Status): void => {
    statusRef.current = next
    setStatus(next)
  }

  const fitNow = useCallback((): void => {
    const term = termRef.current
    const fit = fitRef.current
    const host = hostRef.current
    const id = idRef.current
    if (!term || !fit || !host || !id) return
    if (host.clientWidth < 120 || host.clientHeight < 50) return
    try {
      fit.fit()
      void window.netty.terminal.resize(id, term.cols, term.rows)
    } catch {
      // Ignore transient fit errors while the drawer animates.
    }
  }, [])

  const connect = useCallback(async (): Promise<void> => {
    if (statusRef.current === 'starting' || statusRef.current === 'ready') return
    setPhase('starting')
    setError(null)
    try {
      const result = await window.netty.terminal.create({ cols: 100, rows: 24 })
      setShell(result.shell)
      if (!result.available || !result.id) {
        setError(result.error ?? 'The integrated terminal is unavailable on this system.')
        setPhase('unavailable')
        return
      }
      idRef.current = result.id
      if (!termRef.current) {
        const term = new Terminal({
          fontFamily: "'JetBrains Mono Variable', 'Cascadia Mono', Consolas, monospace",
          fontSize: 12.5,
          lineHeight: 1.3,
          cursorBlink: true,
          scrollback: 5000,
          theme: theme === 'light' ? LIGHT_THEME : DARK_THEME
        })
        const fit = new FitAddon()
        term.loadAddon(fit)
        term.onData((data) => {
          const id = idRef.current
          if (id) window.netty.terminal.write(id, data)
        })
        termRef.current = term
        fitRef.current = fit
      } else {
        termRef.current.options.theme = theme === 'light' ? LIGHT_THEME : DARK_THEME
      }
      const host = hostRef.current
      if (host && !termRef.current.element) termRef.current.open(host)
      setPhase('ready')
      requestAnimationFrame(() => {
        fitNow()
        termRef.current?.focus()
      })
    } catch (connectError) {
      setError(connectError instanceof Error ? connectError.message : String(connectError))
      setPhase('unavailable')
    }
  }, [fitNow, theme])

  // Terminal stream events (data + exit) for this drawer's PTY.
  useEffect(() => {
    return window.netty.onEvent((event) => {
      if (event.type === 'terminal:data') {
        if (event.id === idRef.current) termRef.current?.write(event.data)
      } else if (event.type === 'terminal:exit') {
        if (event.id === idRef.current) {
          idRef.current = null
          termRef.current?.writeln(`\r\n[shell exited with code ${event.exitCode}]`)
          setPhase('exited')
        }
      }
    })
  }, [])

  // Create the PTY the first time the drawer opens; keep it alive across close/reopen.
  useEffect(() => {
    if (!open) return
    if (statusRef.current === 'idle') void connect()
    const frame = requestAnimationFrame(() => fitNow())
    return () => cancelAnimationFrame(frame)
  }, [open, connect, fitNow])

  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = theme === 'light' ? LIGHT_THEME : DARK_THEME
  }, [theme])

  // Keep xterm sized to the drawer container.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => fitNow())
    })
    observer.observe(host)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [fitNow])

  // Dispose the PTY when the workspace unmounts.
  useEffect(() => {
    return () => {
      const id = idRef.current
      idRef.current = null
      if (id) void window.netty.terminal.dispose(id).catch(() => undefined)
      termRef.current?.dispose()
      termRef.current = null
    }
  }, [])

  const restart = async (): Promise<void> => {
    const old = idRef.current
    idRef.current = null
    if (old) await window.netty.terminal.dispose(old).catch(() => undefined)
    termRef.current?.reset()
    setPhase('idle')
    await connect()
  }

  const startDrag = (event: React.MouseEvent): void => {
    event.preventDefault()
    const startY = event.clientY
    const startHeight = height
    const onMove = (move: MouseEvent): void => setHeight(startHeight + (startY - move.clientY))
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  return (
    <section
      className={`terminal-drawer ${open ? 'open' : 'closed'}`}
      style={open ? { height } : undefined}
      aria-label="Integrated terminal"
    >
      <div className="terminal-resize-handle" onMouseDown={startDrag} title="Drag to resize terminal" />
      <header className="terminal-header">
        <div className="terminal-title">
          <TerminalSquare />
          <span>Terminal</span>
          {shell && <span className="terminal-shell">{shell}</span>}
          {status === 'ready' && <span className="terminal-live">live</span>}
        </div>
        <div className="terminal-actions">
          <button
            title="Restart shell"
            aria-label="Restart shell"
            onClick={() => void restart()}
          >
            <RefreshCw className={status === 'starting' ? 'spin' : ''} />
          </button>
          <button title="Hide terminal (Ctrl+`)" aria-label="Hide terminal" onClick={closeDrawer}>
            <X />
          </button>
        </div>
      </header>
      {status === 'unavailable' ? (
        <div className="terminal-fallback" role="alert">
          <div className="terminal-fallback-icon">
            <CircleAlert />
          </div>
          <div>
            <strong>Integrated terminal unavailable</strong>
            <p>
              node-pty could not start a shell on this machine. The rest of Netty Code works
              normally. Install Visual Studio C++ Build Tools, run{' '}
              <code>npm run rebuild:pty</code>, then restart the app.
            </p>
            {error && <code className="terminal-error">{error}</code>}
          </div>
          <button className="secondary-button" onClick={() => void restart()}>
            <RefreshCw /> Retry
          </button>
        </div>
      ) : (
        <div className="terminal-body">
          <div ref={hostRef} className="terminal-host" />
          {status === 'starting' && <div className="terminal-starting">Starting {shell || 'shell'}…</div>}
        </div>
      )}
    </section>
  )
}

export { TERMINAL_NAME }