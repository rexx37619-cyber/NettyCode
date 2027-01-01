import { Bot, MessageCircle } from 'lucide-react'
import type { ChatMode } from '@shared/types'
import { SegmentedPill } from '../../components/SegmentedPill'
import { useChatStore } from '../../stores/chatStore'
import { useSessionStore } from '../../stores/sessionStore'

/**
 * Chat | Agent switcher shown inside the chat area (Home and active thread).
 * Chat = conversational; Agent = full tool loop. The choice is persisted per
 * session and enforced by the main process in agent/loop.ts.
 */
export function ChatAgentToggle({ className = '' }: { className?: string }): React.JSX.Element {
  const mode = useChatStore((state) => state.mode)
  const setChatMode = useSessionStore((state) => state.setChatMode)
  return (
    <SegmentedPill<ChatMode>
      ariaLabel="Conversation mode"
      className={`chat-agent-toggle mode-${mode} ${className}`}
      value={mode}
      options={[
        {
          value: 'chat',
          label: 'Chat',
          icon: <MessageCircle />,
          title: 'Chat mode — conversational replies. Workspace edits, shell commands and MCP tools are disabled.'
        },
        {
          value: 'agent',
          label: 'Agent',
          icon: <Bot />,
          title: 'Agent mode — full tool loop: workspace reads and edits, diffs, shell commands, MCP tools and permission modes.'
        }
      ]}
      onChange={(next) => {
        void setChatMode(next)
      }}
    />
  )
}
