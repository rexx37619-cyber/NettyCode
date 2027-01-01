import { FilePlus2, FilePen, ShieldAlert, TerminalSquare } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { ApprovalRequest } from '@shared/types'
import { DiffViewer } from '../diff/DiffViewer'
import { useChatStore } from '../../stores/chatStore'

function ApprovalCard({ approval }: { approval: ApprovalRequest }): React.JSX.Element {
  const respondApproval = useChatStore((state) => state.respondApproval)
  const hunkCount = approval.hunks?.length ?? 0
  const [selected, setSelected] = useState<boolean[]>(() => Array(hunkCount).fill(true))
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setSelected(Array(hunkCount).fill(true))
  }, [hunkCount])

  const chosenHunks = selected
    .map((on, index) => (on ? index : -1))
    .filter((index) => index >= 0)
  const allowDisabled = busy || (hunkCount > 0 && chosenHunks.length === 0)

  const respond = async (
    choice: 'once' | 'session' | 'deny'
  ): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      await respondApproval(
        approval.approvalId,
        choice,
        hunkCount > 0 && choice !== 'deny' ? chosenHunks : undefined
      )
    } finally {
      setBusy(false)
    }
  }

  const isShell = approval.tool === 'run_shell_command'
  const Icon = isShell
    ? TerminalSquare
    : approval.kind === 'create'
      ? FilePlus2
      : FilePen

  return (
    <section className="approval-card" aria-label="Approval required">
      <header className="approval-header">
        <div className="approval-icon">
          <Icon />
        </div>
        <div>
          <span className="eyebrow">Approval required · {approval.tool}</span>
          <h3>{approval.title}</h3>
        </div>
        <ShieldAlert className="approval-shield" />
      </header>

      {isShell && (
        <div className="approval-shell">
          <code>$ {approval.command}</code>
          <small>Working directory: {approval.cwd}</small>
          {approval.note && <small>{approval.note}</small>}
        </div>
      )}

      {!isShell && approval.note && (
        <div className="approval-mcp-note">
          <pre>{approval.note}</pre>
        </div>
      )}

      {hunkCount > 0 && approval.hunks && (
        <>
          <p className="approval-note">
            Nothing is written until you approve. Toggle a hunk to reject it, or deny the whole
            change.
          </p>
          <DiffViewer
            filePath={approval.filePath ?? 'file'}
            hunks={approval.hunks}
            original={approval.original}
            proposed={approval.proposed}
            selectable
            selected={selected}
            onToggle={(index) =>
              setSelected((current) => current.map((value, i) => (i === index ? !value : value)))
            }
            compact
          />
        </>
      )}

      <footer className="approval-actions">
        <button className="deny-button" disabled={busy} onClick={() => void respond('deny')}>
          Deny
        </button>
        <span className="approval-spacer" />
        {approval.allowSession === false ? (
          <small className="approval-permanent-note">Permanent action — approval is required for every call.</small>
        ) : (
          <button
            className="secondary-button"
            disabled={allowDisabled}
            onClick={() => void respond('session')}
          >
            Allow for session
          </button>
        )}
        <button
          className="primary-button"
          disabled={allowDisabled}
          onClick={() => void respond('once')}
        >
          Allow once
        </button>
      </footer>
    </section>
  )
}

export function ApprovalGate(): React.JSX.Element | null {
  const approvals = useChatStore((state) => state.approvals)
  if (approvals.length === 0) return null
  return (
    <div className="approval-stack">
      {approvals.map((approval) => (
        <ApprovalCard key={approval.approvalId} approval={approval} />
      ))}
    </div>
  )
}