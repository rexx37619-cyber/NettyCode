import { Minus, Square, X } from 'lucide-react'
import { BrandEmblem } from './BrandEmblem'

/** Frameless 34px title bar: minimal emblem mark (wordmark lives in the sidebar) + window controls. */
export function TitleBar(): React.JSX.Element {
  return (
    <header className="titlebar">
      <div className="titlebar-brand" title="Netty Code">
        <BrandEmblem size={17} />
      </div>
      <div className="window-controls">
        <button aria-label="Minimize" title="Minimize" onClick={() => void window.netty.app.minimize()}>
          <Minus />
        </button>
        <button
          aria-label="Maximize"
          title="Maximize"
          onClick={() => void window.netty.app.toggleMaximize()}
        >
          <Square />
        </button>
        <button
          className="window-close"
          aria-label="Close"
          title="Close"
          onClick={() => void window.netty.app.close()}
        >
          <X />
        </button>
      </div>
    </header>
  )
}