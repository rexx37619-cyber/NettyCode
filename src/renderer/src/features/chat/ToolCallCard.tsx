import {
  Ban,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock,
  Loader2,
  TerminalSquare
} from 'lucide-react'
import { useState } from 'react'
import type { ToolCallRecord } from '@shared/types'

const STATUS_LABEL: Record<ToolCallRecord['status'], string> = {
  running: 'Running',
  'awaiting-approval': 'Waiting for approval',
  approved: 'Approved',
  denied: 'Denied',
  done: 'Done',
  error: 'Failed'
}

function StatusIcon({ status }: { status: ToolCallRecord['status'] }): React.JSX.Element {
  switch (status) {
    case 'running':
      return <Loader2 className="spin" />
    case 'awaiting-approval':
      return <Clock />
    case 'denied':
      return <Ban />
    case 'error':
      return <CircleAlert />
    default:
      return <CircleCheck />
  }
}

export function ToolCallCard({ tool, defaultOpen = false }: { tool: ToolCallRecord; defaultOpen?: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(defaultOpen)
  const isShell = tool.name === 'run_shell_command'
  return (
    <div className={`tool-card status-${tool.status}`}>
      <button className="tool-card-head" onClick={() => setOpen(!open)}>
        {isShell ? <TerminalSquare className="tool-icon" /> : <StatusIcon status={tool.status} />}
        <span className="tool-name">{tool.name}</span>
        <span className="tool-summary">{tool.summary ?? tool.name}</span>
        <span className="tool-status">{STATUS_LABEL[tool.status]}</span>
        <ChevronRight className={open ? 'rotated' : ''} />
      </button>
      <div className={`collapsible ${open ? 'open' : ''}`}>
        <div className="collapsible-inner">
          <div className="tool-card-body">
            {tool.arguments && tool.arguments !== '{}' && <pre className="tool-args">{tool.arguments}</pre>}
            {tool.result && <pre className="tool-result">{tool.result}</pre>}
            {tool.images && tool.images.length > 0 && (
              <div className="tool-images">
                {tool.images.map((image, index) => (
                  <img
                    key={index}
                    src={`data:${image.mimeType};base64,${image.data}`}
                    alt={`Tool image ${index + 1}`}
                    loading="lazy"
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}