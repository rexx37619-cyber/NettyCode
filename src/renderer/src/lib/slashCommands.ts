import { useAppStore } from '../stores/appStore'
import { useChatStore } from '../stores/chatStore'
import { useSessionStore } from '../stores/sessionStore'
import { useWorkspaceStore } from '../stores/workspaceStore'

export interface SlashCommand {
  name: string
  description: string
  run(args: string): Promise<string | void>
}

/** Slash commands that are fully functional locally (see the parity matrix for deferred ones). */
export const SLASH_COMMANDS: SlashCommand[] = [
  {
    name: 'help',
    description: 'List the slash commands available in this build',
    run: async () =>
      SLASH_COMMANDS.map((command) => `/${command.name} — ${command.description}`).join('\n')
  },
  {
    name: 'init',
    description: 'Scaffold NETTY.md project memory in the open workspace',
    run: async () => {
      const result = await window.netty.project.init()
      return result.created
        ? `Created NETTY.md at ${result.path}. Netty Code loads it as project memory on every turn.`
        : `NETTY.md already exists at ${result.path}. Edit it to teach Netty Code your project rules.`
    }
  },
  {
    name: 'memory',
    description: 'Show the NETTY.md project memory that is loaded into context',
    run: async () => {
      const { content } = await window.netty.project.memory()
      if (!content) return 'No NETTY.md in this workspace yet — run /init to create one.'
      return content.length > 420 ? `${content.slice(0, 420)}…` : content
    }
  },
  {
    name: 'clear',
    description: 'Start a fresh session tab (alias: /new)',
    run: async () => {
      await useSessionStore.getState().newTab()
      return 'Started a new session.'
    }
  },
  {
    name: 'status',
    description: 'Show active provider, model, reasoning level and workspace',
    run: async () => {
      const { settings, providers, puter } = useAppStore.getState()
      const workspace = useWorkspaceStore.getState().info
      const provider = providers.find((item) => item.id === settings?.providerId)
      const privateTier = settings?.providerId === 'puter'
      return [
        `Provider: ${privateTier ? 'Puter Private Workspace' : provider?.name ?? settings?.providerId}`,
        `Model: ${settings?.modelId}`,
        `Reasoning: ${settings?.reasoningLevel} · Permission mode: ${settings?.permissionMode}`,
        `Providers loaded: ${providers.length} · Workspace: ${workspace ? `${workspace.name}${workspace.branch ? ` (${workspace.branch})` : ''}` : 'none'}`,
        `Private workspace: ${puter?.privateBuild ? (puter.signedIn && puter.allowed ? 'unlocked' : 'locked') : 'not in this build'}`
      ].join('\n')
    }
  },
  {
    name: 'usage',
    description: 'Show token usage for the current session',
    run: async () => {
      const usage = useChatStore.getState().usage
      if (!usage) return 'No token usage recorded in this session yet.'
      const parts = [
        `${usage.totalTokens.toLocaleString()} total tokens`,
        `${usage.promptTokens.toLocaleString()} input`,
        `${usage.completionTokens.toLocaleString()} output`
      ]
      if (usage.reasoningTokens) parts.push(`${usage.reasoningTokens.toLocaleString()} reasoning`)
      if (usage.cachedTokens) parts.push(`${usage.cachedTokens.toLocaleString()} cached`)
      return parts.join(' · ')
    }
  },
  {
    name: 'context',
    description: 'Estimate the context window used by messages and pinned files',
    run: async () => {
      const chat = useChatStore.getState()
      const pins = useWorkspaceStore.getState().pins
      const messageChars = chat.messages.reduce((sum, message) => sum + message.content.length + (message.reasoning?.length ?? 0), 0)
      const streamingChars = chat.streamingText.length + chat.streamingReasoning.length
      const estimate = Math.round((messageChars + streamingChars) / 4)
      return `≈${estimate.toLocaleString()} tokens in conversation (${chat.messages.length} messages) · ${pins.length} pinned path${pins.length === 1 ? '' : 's'} · reasoning details kept verbatim across turns.`
    }
  },
  {
    name: 'compact',
    description: 'Trim the conversation to its most recent messages',
    run: async () => {
      const chat = useChatStore.getState()
      if (chat.messages.length <= 4) return 'Conversation is already short enough to compact.'
      const kept = chat.messages.slice(-4)
      useChatStore.getState().load(kept, chat.usage)
      await useSessionStore.getState().persistActive()
      return `Compacted to the last ${kept.length} messages.`
    }
  },
  {
    name: 'model',
    description: 'Open the searchable provider + model picker',
    run: async () => {
      window.dispatchEvent(new CustomEvent('netty:open-model-picker'))
    }
  },
  {
    name: 'providers',
    description: 'Open Settings → Providers (search 341 providers)',
    run: async () => {
      useAppStore.getState().openProviders()
    }
  },
  {
    name: 'effort',
    description: 'Cycle the reasoning effort supported by the active model',
    run: async () => {
      await useAppStore.getState().cycleReasoningLevel()
    }
  },
  {
    name: 'theme',
    description: 'Toggle the Dark / Light theme',
    run: async () => {
      const settings = useAppStore.getState().settings
      if (!settings) return
      const next = settings.theme === 'dark' ? 'light' : 'dark'
      await useAppStore.getState().updateSettings({ theme: next })
      return `Theme set to ${next}.`
    }
  },
  {
    name: 'permissions',
    description: 'Cycle the permission mode (Ask → Auto-Edit → Plan)',
    run: async () => {
      await useAppStore.getState().cyclePermissionMode()
    }
  },
  {
    name: 'plan',
    description: 'Switch to Plan mode (read-only analysis; edits and shell blocked)',
    run: async () => {
      await useAppStore.getState().updateSettings({ permissionMode: 'plan' })
      return 'Plan mode enabled: file edits and shell commands are blocked until you switch mode with Shift+Tab.'
    }
  },
  {
    name: 'rename',
    description: 'Rename the active session: /rename New title',
    run: async (args) => {
      const title = args.trim()
      if (!title) return 'Usage: /rename <new title>'
      const state = useSessionStore.getState()
      const active = state.tabs.find((tab) => tab.id === state.activeTabId)
      if (!active) return 'No active session tab.'
      await state.persistActive()
      await state.renameSession(active.sessionId, title)
      return `Renamed session to “${title}”.`
    }
  },
  {
    name: 'export',
    description: 'Export the active session to Markdown',
    run: async () => {
      const state = useSessionStore.getState()
      const active = state.tabs.find((tab) => tab.id === state.activeTabId)
      if (!active) return 'No active session tab.'
      const path = await state.exportSession(active.sessionId, 'md')
      return path ? `Exported to ${path}` : 'Export cancelled.'
    }
  },
  {
    name: 'cost',
    description: 'Show token usage and a rough cost hint for the current session',
    run: async () => {
      const usage = useChatStore.getState().usage
      if (!usage) return 'No usage recorded in this session yet. /cost uses the same local usage totals as /usage.'
      const provider = useAppStore.getState().settings?.providerId ?? 'tokenrouter'
      return `Session usage: ${usage.totalTokens.toLocaleString()} tokens (${usage.promptTokens.toLocaleString()} in · ${usage.completionTokens.toLocaleString()} out). Provider: ${provider}. Pricing depends on your provider plan — check your provider dashboard for billed cost.`
    }
  },
  {
    name: 'rewind',
    description: 'Restore files from the most recent checkpointed turn: /rewind [code]',
    run: async (args) => {
      const groups = await window.netty.checkpoints.list()
      if (groups.length === 0) return 'No checkpoints recorded yet — checkpoints are created automatically before file edits.'
      const group = groups[0]
      const mode = args.trim() === 'both' ? 'both' : 'code'
      const result = await window.netty.checkpoints.rewind({ turnId: group.turnId, mode })
      return `Rewound ${group.files.length} snapshot${group.files.length === 1 ? '' : 's'} (${group.files.join(', ')}): restored ${result.restored.length}, skipped ${result.missing}. Conversation-only rewind is available from the Rewind button on the assistant turn.`
    }
  },
  {
    name: 'skill-doctor',
    description: 'Audit workspace skills (.netty/skills, .claude/skills) and their token cost',
    run: async () => {
      const skills = await window.netty.skills.list()
      if (skills.length === 0) return 'No skills found in this workspace. Add one in Settings → Skills, Hooks & Plugins.'
      const total = skills.reduce((sum, skill) => sum + skill.tokensEstimate, 0)
      return `${skills.length} skill${skills.length === 1 ? '' : 's'} · ~${total.toLocaleString()} tokens if all are invoked:\n` +
        skills.map((skill) => `· ${skill.name} (${skill.source}) — ~${skill.tokensEstimate.toLocaleString()} tokens — ${skill.description}`).join('\n')
    }
  },
  {
    name: 'doctor',
    description: 'Diagnose providers, keys, workspace, terminal and private build gate',
    run: async () => {
      const report = await window.netty.project.doctor()
      return [
        `Provider: ${report.providerId} · Model: ${report.modelId}`,
        `Providers loaded: ${report.providerCount} · API keys stored: ${report.storedKeys}`,
        `Workspace: ${report.workspaceRoot || 'none'}`,
        `Terminal (node-pty): ${report.terminalAvailable ? 'available' : 'unavailable — fallback banner shown'}`,
        `Private Developer Workspace: ${report.privateBuild ? (report.puterUnlocked ? 'unlocked' : 'locked (Puter allowlist)') : 'public build (stripped)'}`
      ].join('\n')
    }
  }
]

export function filterSlashCommands(query: string): SlashCommand[] {
  const q = query.trim().toLowerCase()
  if (!q) return SLASH_COMMANDS
  return SLASH_COMMANDS.filter(
    (command) => command.name.includes(q) || command.description.toLowerCase().includes(q)
  )
}

export async function runSlashCommand(name: string, args: string): Promise<string | void> {
  const command = SLASH_COMMANDS.find((item) => item.name === name.toLowerCase())
  if (!command) return `Unknown command: /${name}. Try /help.`
  try {
    return await command.run(args)
  } catch (error) {
    return `/${name} failed: ${error instanceof Error ? error.message : String(error)}`
  }
}