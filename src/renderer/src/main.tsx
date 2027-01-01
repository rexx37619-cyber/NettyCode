import '@fontsource/source-sans-3/400.css'
import '@fontsource/source-sans-3/500.css'
import '@fontsource/source-sans-3/600.css'
import '@fontsource-variable/jetbrains-mono'
import '@fontsource-variable/source-serif-4/opsz.css'
import './styles.css'
import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'

interface BoundaryState {
  error: Error | null
  componentStack: string
}

/** Last-resort error boundary so a renderer bug never leaves a blank window. */
class ErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { error: null, componentStack: '' }

  static getDerivedStateFromError(error: Error): Partial<BoundaryState> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    const record = { message: error.message, stack: error.stack, componentStack: info.componentStack }
    ;(window as unknown as { __nettyBootError?: unknown }).__nettyBootError = record
    console.error('Netty Code renderer error:', record)
    this.setState({ componentStack: info.componentStack ?? '' })
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div className="loading" role="alert">
        <strong>Netty Code hit an unexpected interface error.</strong>
        <span>{this.state.error.message}</span>
        <button
          className="secondary-button"
          onClick={() => {
            this.setState({ error: null, componentStack: '' })
            window.location.reload()
          }}
        >
          Reload window
        </button>
        {this.state.componentStack && (
          <pre style={{ maxWidth: 640, whiteSpace: 'pre-wrap', fontSize: 11, opacity: 0.7 }}>
            {this.state.componentStack.trim().slice(0, 1200)}
          </pre>
        )}
      </div>
    )
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
)