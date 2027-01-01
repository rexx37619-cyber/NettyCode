import {
  BadgeCheck,
  Brain,
  ChevronDown,
  Clock,
  Container,
  Database,
  FileText,
  FolderOpen,
  GitBranch,
  Github,
  Globe,
  ListTree,
  Monitor,
  MoreHorizontal,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  X,
  type LucideIcon
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { McpConnectorStatus, McpServerConfig, McpTestResult, NativeConnectorId, PluginInfo, SkillInfo } from '@shared/types'
import { Dropdown } from '../../components/Dropdown'
import { SegmentedPill } from '../../components/SegmentedPill'
import { NativeConnectorPanel } from '../connectors/NativeConnectorPanel'
import { useAppStore } from '../../stores/appStore'
import { BrandIcon, isBrandIcon } from './BrandIcons'

type KindFilter = 'all' | 'connectors' | 'skills'
type StatusFilter = 'all' | 'installed' | 'available' | 'needs-setup'

interface StarterConnector {
  id: string
  name: string
  description: string
  subtitle: string
  icon: string
  tone: string
  transport: 'stdio' | 'http'
  command?: string
  args?: string[]
  url?: string
  note: string
  needsSetup: boolean
}

const STARTERS: StarterConnector[] = [
  {
    id: 'github-cli',
    name: 'GitHub CLI',
    description: 'Read issues, pull requests and checks through your local gh login — no OAuth flow inside Netty.',
    subtitle: 'Connector · Local MCP',
    icon: 'github',
    tone: 'slate',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    note: 'Needs Node (npx) and the GitHub CLI (gh) signed in locally. The server reads GITHUB_PERSONAL_ACCESS_TOKEN from your environment.',
    needsSetup: true
  },
  {
    id: 'filesystem',
    name: 'Filesystem',
    description: 'Read, search and organise files inside folders you list explicitly in the arguments.',
    subtitle: 'Connector · Local MCP',
    icon: 'folder',
    tone: 'amber',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
    note: 'Uses npx. Replace "." with the absolute folders you want to expose.',
    needsSetup: false
  },
  {
    id: 'fetch',
    name: 'Fetch',
    description: 'Fetch a URL and convert the page to readable Markdown the model can summarise.',
    subtitle: 'Connector · Local MCP',
    icon: 'globe',
    tone: 'terracotta',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-fetch'],
    note: 'Uses uvx (Python). Network access follows your machine settings.',
    needsSetup: false
  },
  {
    id: 'sqlite',
    name: 'SQLite',
    description: 'Inspect tables, run queries and read schema from a local SQLite database file.',
    subtitle: 'Connector · Local MCP',
    icon: 'database',
    tone: 'olive',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-sqlite', '--db-path', './data.db'],
    note: 'Uses uvx (Python). Point --db-path at your database file.',
    needsSetup: false
  },
  {
    id: 'memory',
    name: 'Memory',
    description: 'A persistent knowledge graph of notes and entities that survives between sessions.',
    subtitle: 'Connector · Local MCP',
    icon: 'brain',
    tone: 'burgundy',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-memory'],
    note: 'Uses npx. Stores its graph in a local JSON file.',
    needsSetup: false
  },
  {
    id: 'playwright',
    name: 'Playwright',
    description: 'Drive a local browser for accessibility snapshots, clicks and screenshots.',
    subtitle: 'Connector · Local MCP',
    icon: 'playwright',
    tone: 'slate',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest'],
    note: 'Needs npx plus Playwright browser binaries (npx playwright install chromium).',
    needsSetup: true
  },
  {
    id: 'git',
    name: 'Git',
    description: 'Inspect commits, diffs, branches and status of a local repository.',
    subtitle: 'Connector · Local MCP',
    icon: 'git',
    tone: 'amber',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-git', '--repository', '.'],
    note: 'Uses uvx (Python). Point --repository at the repository folder.',
    needsSetup: false
  },
  {
    id: 'sequential-thinking',
    name: 'Sequential Thinking',
    description: 'A structured step-by-step reasoning helper — no external accounts or keys required.',
    subtitle: 'Connector · Local MCP',
    icon: 'list',
    tone: 'terracotta',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
    note: 'Uses npx. Runs entirely locally.',
    needsSetup: false
  },
  {
    id: 'time',
    name: 'Time',
    description: 'Current time in any timezone plus timezone conversion helpers.',
    subtitle: 'Connector · Local MCP',
    icon: 'clock',
    tone: 'olive',
    transport: 'stdio',
    command: 'uvx',
    args: ['mcp-server-time'],
    note: 'Uses uvx (Python).',
    needsSetup: false
  },
  {
    id: 'postgres',
    name: 'PostgreSQL',
    description: 'Run read-only SQL and inspect schema against a PostgreSQL connection string.',
    subtitle: 'Connector · Local MCP',
    icon: 'postgres',
    tone: 'slate',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-postgres', 'postgresql://localhost/app'],
    note: 'Needs npx and a reachable PostgreSQL database; edit the connection string before adding.',
    needsSetup: true
  },
  {
    id: 'docker',
    name: 'Docker',
    description: 'List containers, read logs and inspect images through the local Docker CLI.',
    subtitle: 'Connector · Local MCP',
    icon: 'docker',
    tone: 'amber',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'docker-mcp'],
    note: 'Needs npx and a running Docker daemon on this machine.',
    needsSetup: true
  },
  {
    id: 'brave-search',
    name: 'Brave Search',
    description: 'Web search through the Brave Search API using your own API key.',
    subtitle: 'Connector · Local MCP',
    icon: 'brave',
    tone: 'terracotta',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-brave-search'],
    note: 'Needs npx and BRAVE_API_KEY in your environment — no account is bundled with Netty.',
    needsSetup: true
  }
]

const ICONS: Record<string, LucideIcon> = {
  github: Github,
  folder: FolderOpen,
  globe: Globe,
  database: Database,
  brain: Brain,
  monitor: Monitor,
  git: GitBranch,
  list: ListTree,
  clock: Clock,
  container: Container,
  search: Search,
  plug: Plug,
  skill: Sparkles,
  plugin: FileText
}

interface NativeConnectorEntry {
  id: NativeConnectorId
  name: string
  description: string
  icon: string
}

/** Built-in native MCP connectors wired in src/main/mcp.ts + connectors/runtime.ts. */
const NATIVE_CONNECTORS: NativeConnectorEntry[] = [
  {
    id: 'roblox-studio',
    name: 'Roblox Studio',
    description:
      'Built-in native MCP connector for Roblox Studio — defaults to the official stdio bridge (%LOCALAPPDATA%\\Roblox\\mcp.bat), with an editable Streamable HTTP / SSE URL option. Loads the Studio tools live with mandatory Ask approval on uploads.',
    icon: 'monitor'
  },
  {
    id: 'blender',
    name: 'Blender',
    description:
      'Built-in native MCP connector for your installed blender-mcp (stdio) and the Blender add-on bridge on port 9877. Spawns the server with your BLENDER_* environment and cleans it up on quit.',
    icon: 'plug'
  }
]

interface DirectoryEntry {
  id: string
  name: string
  description: string
  icon: string
  note: string
}

/** Brand directory entries shown alongside installed items. Nothing is claimed to be bundled: each opens an honest setup drawer. */
const DIRECTORY: DirectoryEntry[] = [
  {
    id: 'google-drive',
    name: 'Google Drive',
    description: 'Search, read and upload files from Drive through a community MCP server you install yourself.',
    icon: 'gdrive',
    note: 'Netty Code does not bundle a Google Drive integration and has no built-in Google OAuth flow. Add a community Drive MCP server with Add custom MCP server — it runs locally and every tool call asks for approval.'
  },
  {
    id: 'gmail',
    name: 'Gmail',
    description: 'Draft replies, summarize threads and search your inbox via an MCP server.',
    icon: 'gmail',
    note: 'Netty Code does not bundle Gmail access or ship Google OAuth credentials. Point a community Gmail MCP server (using your own OAuth client or app password) at Netty with Add custom MCP server.'
  },
  {
    id: 'google-calendar',
    name: 'Google Calendar',
    description: 'View and manage events and find free time through an MCP server.',
    icon: 'gcal',
    note: 'Netty Code does not ship a Google Calendar connector. Add a community Calendar MCP server with your own credentials via Add custom MCP server.'
  },
  {
    id: 'google-sheets',
    name: 'Google Sheets',
    description: 'Read, analyze and update spreadsheets through an MCP server.',
    icon: 'gsheets',
    note: 'Netty Code does not ship a Google Sheets connector. Add a community Sheets MCP server with your own credentials via Add custom MCP server.'
  },
  {
    id: 'slack',
    name: 'Slack',
    description: 'Search channels and send messages through a workspace bot you configure.',
    icon: 'slack',
    note: 'Netty Code does not bundle a Slack app or token. Add a community Slack MCP server with your own bot token via Add custom MCP server.'
  },
  {
    id: 'notion',
    name: 'Notion',
    description: 'Search pages and databases, and read or append notes through an MCP server.',
    icon: 'notion',
    note: 'Netty Code does not ship a Notion integration. Add a community Notion MCP server with your own internal integration token via Add custom MCP server.'
  },
  {
    id: 'figma',
    name: 'Figma',
    description: 'Inspect design files, components and styles via an MCP server.',
    icon: 'figma',
    note: 'Netty Code does not ship a Figma connector. Add a community Figma MCP server with your own access token via Add custom MCP server.'
  },
  {
    id: 'linear',
    name: 'Linear',
    description: 'Read and update issues and projects through an MCP server.',
    icon: 'linear',
    note: 'Netty Code does not ship a Linear connector. Add a community Linear MCP server with your own API key via Add custom MCP server.'
  },
  {
    id: 'discord',
    name: 'Discord',
    description: 'Read channels and send messages through a bot you control.',
    icon: 'discord',
    note: 'Netty Code does not bundle a Discord bot. Add a community Discord MCP server with your own bot token via Add custom MCP server.'
  },
  {
    id: 'dropbox',
    name: 'Dropbox',
    description: 'List, search and read Dropbox files via an MCP server.',
    icon: 'dropbox',
    note: 'Netty Code does not ship a Dropbox connector. Add a community Dropbox MCP server with your own access token via Add custom MCP server.'
  },
  {
    id: 'jira',
    name: 'Jira',
    description: 'Read and update issues, sprints and comments through an MCP server.',
    icon: 'jira',
    note: 'Netty Code does not ship a Jira connector. Add a community Jira MCP server with your own API token via Add custom MCP server.'
  },
  {
    id: 'trello',
    name: 'Trello',
    description: 'Inspect boards, lists and cards through an MCP server.',
    icon: 'trello',
    note: 'Netty Code does not ship a Trello connector. Add a community Trello MCP server with your own API key and token via Add custom MCP server.'
  },
  {
    id: 'asana',
    name: 'Asana',
    description: 'Browse projects and update tasks via an MCP server.',
    icon: 'asana',
    note: 'Netty Code does not ship an Asana connector. Add a community Asana MCP server with your own personal access token via Add custom MCP server.'
  },
  {
    id: 'stripe',
    name: 'Stripe',
    description: 'Look up customers, invoices and payments with a restricted API key.',
    icon: 'stripe',
    note: 'Netty Code does not ship a Stripe connector. Add a community Stripe MCP server with a restricted API key via Add custom MCP server.'
  }
]

interface DirectoryItem {
  id: string
  kind: 'connector' | 'skill' | 'plugin'
  name: string
  /** Display title when it differs from the invocation name (built-in skills). */
  title?: string
  description: string
  subtitle: string
  icon: string
  tone: string
  installed: boolean
  verified: boolean
  enabled?: boolean
  needsSetup?: boolean
  server?: McpServerConfig
  starter?: StarterConnector
  directory?: DirectoryEntry
  native?: NativeConnectorId
  skill?: SkillInfo
  plugin?: PluginInfo
}

const STATUS_LABELS: Record<StatusFilter, string> = {
  all: 'All statuses',
  installed: 'Installed',
  available: 'Available',
  'needs-setup': 'Needs setup'
}

function stateOf(
  item: DirectoryItem,
  nativeStatus?: McpConnectorStatus | null
): { label: string; tone: 'on' | 'off' | 'warn' | 'idle' } {
  if (item.native) {
    if (!nativeStatus) return { label: 'Built-in', tone: 'idle' }
    if (nativeStatus.state === 'restricted') return { label: 'Restricted', tone: 'off' }
    if (!nativeStatus.enabled || nativeStatus.state === 'disabled') return { label: 'Disabled', tone: 'off' }
    if (nativeStatus.state === 'connected') return { label: 'Connected', tone: 'on' }
    if (nativeStatus.state === 'waiting') return { label: 'Blender not open', tone: 'warn' }
    if (nativeStatus.state === 'unreachable') return { label: 'Not reachable', tone: 'warn' }
    if (nativeStatus.state === 'missing-executable') return { label: 'Needs setup', tone: 'warn' }
    return { label: 'Error', tone: 'warn' }
  }
  if (item.plugin?.error) return { label: 'Needs setup', tone: 'warn' }
  if (item.installed) {
    if (item.kind === 'connector') return item.enabled ? { label: 'Connected', tone: 'on' } : { label: 'Disabled', tone: 'off' }
    return item.enabled ? { label: 'Enabled', tone: 'on' } : { label: 'Disabled', tone: 'off' }
  }
  if (item.needsSetup) return { label: 'Needs setup', tone: 'warn' }
  return { label: 'Available', tone: 'idle' }
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
}

function parseArgs(value: string): string[] {
  const out: string[] = []
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(value)) !== null) out.push(match[1] ?? match[2] ?? match[3] ?? '')
  return out.filter(Boolean).slice(0, 30)
}

export function PluginsPage(): React.JSX.Element {
  const { settings, updateSettings, openSettings, showToast } = useAppStore()
  const [skills, setSkills] = useState<SkillInfo[]>([])
  const [plugins, setPlugins] = useState<PluginInfo[]>([])
  const [nativeStatuses, setNativeStatuses] = useState<Partial<Record<NativeConnectorId, McpConnectorStatus>>>({})
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<KindFilter>('all')
  const [status, setStatus] = useState<StatusFilter>('all')
  const [showAll, setShowAll] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)

  // Dialog state: local skill creator, MCP connector form.
  const [skillDialog, setSkillDialog] = useState(false)
  const [skillForm, setSkillForm] = useState({ name: '', description: '', body: '' })
  const [mcpDialog, setMcpDialog] = useState<{ open: boolean; name: string; transport: 'stdio' | 'http'; command: string; args: string; url: string } | null>(null)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [dialogBusy, setDialogBusy] = useState(false)

  // Drawer state: MCP test result, skill preview/edit.
  const [mcpResults, setMcpResults] = useState<Record<string, McpTestResult>>({})
  const [mcpBusy, setMcpBusy] = useState<string | null>(null)
  const [skillBody, setSkillBody] = useState<string | null>(null)
  const [skillBodyError, setSkillBodyError] = useState<string | null>(null)
  const [skillEditing, setSkillEditing] = useState(false)
  const [skillDraft, setSkillDraft] = useState('')
  const [skillBusy, setSkillBusy] = useState(false)

  const loadAll = useCallback(
    async (announce = false): Promise<void> => {
      setLoading(true)
      try {
        const [skillList, pluginList, connectorStatuses] = await Promise.all([
          window.netty.skills.list().catch(() => [] as SkillInfo[]),
          window.netty.plugins.reload().catch(() => [] as PluginInfo[]),
          window.netty.connectors.status().catch(() => [] as McpConnectorStatus[])
        ])
        setSkills(skillList)
        setPlugins(pluginList)
        setNativeStatuses(
          Object.fromEntries(connectorStatuses.map((status) => [status.id, status])) as Partial<
            Record<NativeConnectorId, McpConnectorStatus>
          >
        )
        if (announce) showToast('Plugins, skills and connectors reloaded.')
      } finally {
        setLoading(false)
      }
    },
    [showToast]
  )

  useEffect(() => {
    void loadAll()
  }, [loadAll, settings?.workspaceRoot, settings?.disabledPlugins, settings?.disabledSkills])

  useEffect(() => {
    if (!menuOpen) return
    const onDown = (event: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [menuOpen])

  const items = useMemo<DirectoryItem[]>(() => {
    const list: DirectoryItem[] = []
    const servers = settings?.mcpServers ?? []
    const installedNames = new Set(servers.map((server) => server.name.toLowerCase()))

    for (const native of NATIVE_CONNECTORS) {
      list.push({
        id: `native:${native.id}`,
        kind: 'connector',
        name: native.name,
        description: native.description,
        subtitle: 'Connector · Built-in · MCP',
        icon: native.icon,
        tone: 'terracotta',
        installed: true,
        verified: true,
        enabled: nativeStatuses[native.id]?.enabled ?? true,
        native: native.id
      })
    }
    for (const server of servers) {
      list.push({
        id: `mcp:${server.id}`,
        kind: 'connector',
        name: server.name,
        description:
          server.transport === 'http'
            ? `Remote MCP server at ${server.url ?? 'unset URL'} — tools are listed live when a session runs.`
            : `Local MCP server started with ${server.command ?? 'unset command'}. Tools are listed live when a session runs.`,
        subtitle: 'Connector · Local MCP',
        icon: server.transport === 'http' ? 'globe' : 'plug',
        tone: 'terracotta',
        installed: true,
        verified: true,
        enabled: server.enabled,
        server
      })
    }
    for (const plugin of plugins) {
      list.push({
        id: `plugin:${plugin.id}`,
        kind: 'plugin',
        name: plugin.name,
        description: plugin.error ? `Invalid bundle: ${plugin.error}` : plugin.description || 'Workspace plugin bundle',
        subtitle: `Plugin · Workspace Bundle · v${plugin.version}`,
        icon: 'plugin',
        tone: 'burgundy',
        installed: true,
        verified: !plugin.error,
        enabled: plugin.enabled,
        needsSetup: Boolean(plugin.error),
        plugin
      })
    }
    for (const entry of DIRECTORY) {
      if (installedNames.has(entry.name.toLowerCase())) continue
      list.push({
        id: `dir:${entry.id}`,
        kind: 'connector',
        name: entry.name,
        description: entry.description,
        subtitle: 'Connector · Directory',
        icon: entry.icon,
        tone: 'brand',
        installed: false,
        verified: false,
        needsSetup: true,
        directory: entry
      })
    }
    for (const starter of STARTERS) {
      if (installedNames.has(starter.name.toLowerCase())) continue
      list.push({
        id: `starter:${starter.id}`,
        kind: 'connector',
        name: starter.name,
        description: starter.description,
        subtitle: starter.subtitle,
        icon: starter.icon,
        tone: starter.tone,
        installed: false,
        verified: false,
        needsSetup: starter.needsSetup,
        starter
      })
    }
    // Skills come after the connector/plugin directory so "Popular plugins" leads with connectors and brand entries.
    for (const skill of skills) {
      const sourceLabel =
        skill.source === 'plugin'
          ? `Skill · Plugin${skill.plugin ? `: ${skill.plugin}` : ''}`
          : skill.source === 'compat'
            ? 'Skill · .claude/skills'
            : skill.source === 'builtin'
              ? `Skill · Built-in${skill.category ? ` · ${skill.category}` : ''}`
              : 'Skill · .netty/skills'
      list.push({
        id: `skill:${skill.name}`,
        kind: 'skill',
        name: skill.name,
        ...(skill.title ? { title: skill.title } : {}),
        description: skill.description || 'No description',
        subtitle: sourceLabel,
        icon: 'skill',
        tone: skill.source === 'builtin' ? 'burgundy' : skill.source === 'plugin' ? 'olive' : 'amber',
        installed: true,
        verified: true,
        enabled: skill.enabled !== false,
        skill
      })
    }
    return list
  }, [settings?.mcpServers, skills, plugins, nativeStatuses])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = items.filter((item) => {
      if (kind === 'connectors' && item.kind === 'skill') return false
      if (kind === 'skills' && item.kind !== 'skill') return false
      if (status === 'installed' && !item.installed) return false
      if (status === 'available' && item.installed) return false
      if (status === 'needs-setup' && !(item.plugin?.error || item.needsSetup || (item.installed && item.enabled === false))) return false
      if (!q) return true
      return `${item.title ?? ''} ${item.name} ${item.description} ${item.subtitle}`.toLowerCase().includes(q)
    })
    return filtered
  }, [items, kind, status, query])

  const shown = showAll ? visible : visible.slice(0, 10)
  const selected = selectedId ? items.find((item) => item.id === selectedId) ?? null : null

  // Load the SKILL.md body whenever a skill drawer is opened (or its enabled state changes).
  const selectedSkillKey = selected?.kind === 'skill' ? selected.id : null
  const selectedSkillEnabled = selected?.kind === 'skill' ? selected.enabled !== false : false
  useEffect(() => {
    setSkillBody(null)
    setSkillBodyError(null)
    setSkillEditing(false)
    setSkillDraft('')
    if (!selectedSkillKey) return
    let alive = true
    const name = selectedSkillKey.replace(/^skill:/, '')
    if (!selectedSkillEnabled) {
      setSkillBodyError('This skill is disabled — enable it to preview or edit its body.')
      return () => {
        alive = false
      }
    }
    void (async () => {
      try {
        const body = await window.netty.skills.read(name)
        if (alive) setSkillBody(body)
      } catch (error) {
        if (alive) setSkillBodyError(error instanceof Error ? error.message : String(error))
      }
    })()
    return () => {
      alive = false
    }
  }, [selectedSkillKey, selectedSkillEnabled])

  useEffect(() => {
    if (!selectedId) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !mcpDialog && !skillDialog) setSelectedId(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectedId, mcpDialog, skillDialog])

  const saveMcpServers = async (servers: McpServerConfig[]): Promise<void> => {
    await updateSettings({ mcpServers: servers.slice(0, 30) })
  }

  const toggleConnector = async (server: McpServerConfig): Promise<void> => {
    const servers = settings?.mcpServers ?? []
    await saveMcpServers(servers.map((item) => (item.id === server.id ? { ...item, enabled: !item.enabled } : item)))
  }

  const removeConnector = async (server: McpServerConfig): Promise<void> => {
    const servers = settings?.mcpServers ?? []
    await saveMcpServers(servers.filter((item) => item.id !== server.id))
    setSelectedId(null)
    showToast(`Removed connector: ${server.name}`)
  }

  const testConnector = async (server: McpServerConfig): Promise<void> => {
    setMcpBusy(server.id)
    try {
      const result = await window.netty.mcp.test(server)
      setMcpResults((current) => ({ ...current, [server.id]: result }))
    } catch (error) {
      setMcpResults((current) => ({
        ...current,
        [server.id]: { ok: false, error: error instanceof Error ? error.message : String(error) }
      }))
    } finally {
      setMcpBusy(null)
    }
  }

  const toggleSkill = async (skill: SkillInfo): Promise<void> => {
    const disabled = settings?.disabledSkills ?? []
    const isDisabled = disabled.includes(skill.name)
    await updateSettings({
      disabledSkills: isDisabled ? disabled.filter((name) => name !== skill.name) : [...disabled, skill.name]
    })
  }

  const togglePlugin = async (plugin: PluginInfo): Promise<void> => {
    const disabled = settings?.disabledPlugins ?? []
    const isDisabled = disabled.includes(plugin.id)
    await updateSettings({
      disabledPlugins: isDisabled ? disabled.filter((id) => id !== plugin.id) : [...disabled, plugin.id]
    })
  }

  const saveSkillEdit = async (name: string): Promise<void> => {
    setSkillBusy(true)
    try {
      await window.netty.skills.update(name, skillDraft)
      const saved = skillDraft.trim()
      setSkillBody(saved || '(empty skill body)')
      setSkillEditing(false)
      showToast(`Saved SKILL.md for “${name}”.`)
      await loadAll()
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error))
    } finally {
      setSkillBusy(false)
    }
  }

  const openMcpDialog = (prefill?: { name?: string; transport?: 'stdio' | 'http'; command?: string; args?: string[]; url?: string }): void => {
    setDialogError(null)
    setMcpDialog({
      open: true,
      name: prefill?.name ?? '',
      transport: prefill?.transport ?? 'stdio',
      command: prefill?.command ?? '',
      args: (prefill?.args ?? []).join(' '),
      url: prefill?.url ?? ''
    })
  }

  const submitMcpDialog = async (): Promise<void> => {
    if (!mcpDialog) return
    const name = mcpDialog.name.trim()
    if (!name) {
      setDialogError('Give the connector a name.')
      return
    }
    if (mcpDialog.transport === 'stdio' && !mcpDialog.command.trim()) {
      setDialogError('A stdio connector needs a command (for example npx or uvx).')
      return
    }
    if (mcpDialog.transport === 'http' && !/^https?:\/\//i.test(mcpDialog.url.trim())) {
      setDialogError('An HTTP connector needs an http:// or https:// URL.')
      return
    }
    setDialogBusy(true)
    try {
      const servers = settings?.mcpServers ?? []
      if (servers.some((server) => server.name.toLowerCase() === name.toLowerCase())) {
        setDialogError('A connector with that name already exists.')
        return
      }
      const server: McpServerConfig = {
        id: `mcp-${slugify(name) || 'server'}-${Date.now().toString(36)}`,
        name: name.slice(0, 80),
        transport: mcpDialog.transport,
        ...(mcpDialog.transport === 'stdio'
          ? { command: mcpDialog.command.trim().slice(0, 500), args: parseArgs(mcpDialog.args) }
          : { url: mcpDialog.url.trim().slice(0, 800) }),
        enabled: true
      }
      await saveMcpServers([...servers, server])
      setMcpDialog(null)
      setDialogError(null)
      showToast(`Connector added: ${server.name}`)
      setSelectedId(`mcp:${server.id}`)
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : String(error))
    } finally {
      setDialogBusy(false)
    }
  }

  const submitSkillDialog = async (): Promise<void> => {
    setDialogBusy(true)
    setDialogError(null)
    try {
      const created = await window.netty.skills.create({
        name: skillForm.name.trim(),
        description: skillForm.description.trim(),
        body: skillForm.body.trim()
      })
      setSkillDialog(false)
      setSkillForm({ name: '', description: '', body: '' })
      showToast(`Skill created: ${created.name}`)
      await loadAll()
      setSelectedId(`skill:${created.name}`)
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : String(error))
    } finally {
      setDialogBusy(false)
    }
  }

  const runAddAction = (action: string): void => {
    if (action === 'skill') {
      setDialogError(null)
      setSkillForm({ name: '', description: '', body: '' })
      setSkillDialog(true)
      return
    }
    if (action === 'mcp') {
      openMcpDialog()
      return
    }
    if (action === 'install') {
      void (async () => {
        try {
          const installed = await window.netty.plugins.installLocal()
          if (!installed) return
          showToast(`Plugin installed: ${installed.name}`)
          await loadAll()
          setSelectedId(`plugin:${installed.id}`)
        } catch (error) {
          showToast(error instanceof Error ? error.message : String(error))
        }
      })()
      return
    }
    if (action === 'import') {
      void (async () => {
        try {
          const result = await window.netty.plugins.importConfig()
          if (result.imported === 0 && result.skipped === 0) return
          // The main process wrote settings directly; refresh the renderer copy so new connectors appear.
          const fresh = await window.netty.settings.get().catch(() => null)
          if (fresh) useAppStore.setState({ settings: fresh })
          showToast(`Imported ${result.imported} MCP connector${result.imported === 1 ? '' : 's'}${result.skipped ? ` · ${result.skipped} skipped (already present)` : ''}.`)
        } catch (error) {
          showToast(error instanceof Error ? error.message : String(error))
        }
      })()
    }
  }

  const iconFor = (item: DirectoryItem): React.JSX.Element => {
    if (isBrandIcon(item.icon)) return <BrandIcon id={item.icon} />
    const Icon = ICONS[item.icon] ?? Plug
    return <Icon />
  }

  const iconClass = (item: DirectoryItem): string => `plugin-icon ${isBrandIcon(item.icon) ? 'brand' : `tone-${item.tone}`}`
  const displayName = (item: DirectoryItem): string => item.title ?? item.name

  return (
    <section className="plugins-page" aria-label="Plugins and connectors">
      <header className="page-head">
        <h1 className="page-title">Plugins</h1>
        <div className="plugins-overflow" ref={menuRef}>
          <button
            className="icon-button"
            aria-label="Plugin options"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((value) => !value)}
          >
            <MoreHorizontal />
          </button>
          {menuOpen && (
            <div className="plugins-overflow-menu" role="menu">
              <button
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false)
                  void loadAll(true)
                }}
              >
                <RefreshCw /> Reload plugins
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false)
                  void window.netty.plugins
                    .openFolder()
                    .then((dir) => showToast(`Opened ${dir}`))
                    .catch((error: unknown) => showToast(error instanceof Error ? error.message : String(error)))
                }}
              >
                <FolderOpen /> Open .netty/plugins folder
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false)
                  openSettings(true, 'connectors')
                }}
              >
                <Settings /> Manage in Settings
              </button>
            </div>
          )}
        </div>
      </header>

      <div className="plugins-toolbar">
        <div className="plugins-search">
          <Search />
          <input
            value={query}
            placeholder="Search"
            aria-label="Search plugins, connectors and skills"
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <div className="plugins-toolbar-right">
          <SegmentedPill<KindFilter>
            ariaLabel="Plugin type filter"
            className="plugins-kind-pill"
            value={kind}
            options={[
              { value: 'all', label: 'All' },
              { value: 'connectors', label: 'Connectors' },
              { value: 'skills', label: 'Skills' }
            ]}
            onChange={setKind}
          />
          <Dropdown
            ariaLabel="Filter by install status"
            className="plugins-status-dropdown"
            align="right"
            value={status}
            options={[
              { value: 'all', label: 'All statuses', description: 'Every connector, plugin and skill' },
              { value: 'installed', label: 'Installed', description: 'Connectors, plugins and skills you already have' },
              { value: 'available', label: 'Available', description: 'Starter connectors you can add' },
              { value: 'needs-setup', label: 'Needs setup', description: 'Disabled items, broken manifests and starters that need extra tools' }
            ]}
            onChange={(next) => setStatus(next as StatusFilter)}
            renderTrigger={(_active, open) => (
              <>
                <SlidersHorizontal />
                <span>{STATUS_LABELS[status]}</span>
                <ChevronDown className={`dropdown-caret ${open ? 'rotated' : ''}`} />
              </>
            )}
          />
          <div className="plugins-add">
            <AddMenu onPick={runAddAction} />
          </div>
        </div>
      </div>

      <div className="plugins-section-head">
        <h2>Popular plugins</h2>
        <button className="plugins-showall" onClick={() => setShowAll((value) => !value)}>
          {showAll ? 'Show less' : 'Show all'} <span aria-hidden="true">{showAll ? '↑' : '→'}</span>
        </button>
      </div>

      {shown.length === 0 ? (
        <div className="plugins-empty">
          <strong>No plugins match these filters</strong>
          <p>
            Try a different search, clear the filters, or add a connector with <code>Add</code>. Installed plugins live in{' '}
            <code>.netty/plugins</code>, skills in <code>.netty/skills</code>.
          </p>
        </div>
      ) : (
        <div className="plugins-grid" aria-busy={loading}>
          {shown.map((item) => {
            const st = stateOf(item, item.native ? nativeStatuses[item.native] : null)
            return (
              <button
                key={item.id}
                className={`plugin-row ${selectedId === item.id ? 'selected' : ''}`}
                onClick={() => setSelectedId(item.id)}
              >
                <span className={iconClass(item)} aria-hidden="true">
                  {iconFor(item)}
                </span>
                <span className="plugin-row-text">
                  <span className="plugin-row-title">
                    <strong>{displayName(item)}</strong>
                    {item.verified && <BadgeCheck className="plugin-verified" aria-label="Installed and verified" />}
                  </span>
                  <span className="plugin-row-desc">{item.description}</span>
                  <span className="plugin-row-sub">{item.subtitle}</span>
                </span>
                <span className={`plugin-state ${st.tone}`}>
                  <i aria-hidden="true" />
                  {st.label}
                </span>
              </button>
            )
          })}
        </div>
      )}

      {selected && (
        <div className="plugins-drawer-layer" onMouseDown={() => setSelectedId(null)}>
          <aside
            className="plugins-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={`${selected.name} details`}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header className="plugins-drawer-head">
              <span className={iconClass(selected)} aria-hidden="true">
                {iconFor(selected)}
              </span>
              <div className="plugins-drawer-title">
                <strong>
                  {displayName(selected)}
                  {selected.verified && <BadgeCheck className="plugin-verified" aria-label="Installed and verified" />}
                </strong>
                <small>{selected.subtitle}</small>
              </div>
              <button className="icon-button" aria-label="Close details" onClick={() => setSelectedId(null)}>
                <X />
              </button>
            </header>
            <div className="plugins-drawer-body">
              <p className="plugins-drawer-desc">{selected.description}</p>

              {selected.kind === 'connector' && selected.native && (
                <NativeConnectorPanel
                  key={selected.native}
                  connectorId={selected.native}
                  initialStatus={nativeStatuses[selected.native] ?? null}
                  onStatusChange={(next) =>
                    setNativeStatuses((current) => ({ ...current, [selected.native!]: next }))
                  }
                />
              )}

              {selected.kind === 'connector' && selected.server && (
                <>
                  <div className="plugins-drawer-toggle-row">
                    <div>
                      <strong>Enabled</strong>
                      <small>When on, this MCP server's tools are offered to the Agent loop.</small>
                    </div>
                    <button
                      role="switch"
                      aria-checked={Boolean(selected.server.enabled)}
                      aria-label={`Enable ${selected.name}`}
                      className={`switch-pill ${selected.server.enabled ? 'on' : ''}`}
                      onClick={() => void toggleConnector(selected.server!)}
                    >
                      <span />
                    </button>
                  </div>
                  <div className="plugins-config">
                    <span className="plugins-config-label">Configuration</span>
                    <code>
                      {selected.server.transport === 'http'
                        ? `http · ${selected.server.url ?? ''}`
                        : `${selected.server.command ?? ''} ${(selected.server.args ?? []).join(' ')}`.trim()}
                    </code>
                  </div>
                  <div className="plugins-drawer-actions">
                    <button
                      className="primary-button small"
                      disabled={mcpBusy === selected.server.id}
                      onClick={() => void testConnector(selected.server!)}
                    >
                      <Play /> {mcpBusy === selected.server.id ? 'Testing…' : 'Test connection'}
                    </button>
                    <button className="secondary-button small danger-text" onClick={() => void removeConnector(selected.server!)}>
                      <Trash2 /> Remove
                    </button>
                  </div>
                  {mcpResults[selected.server.id] && (
                    <div className={`plugins-test-result ${mcpResults[selected.server.id].ok ? 'ok' : 'fail'}`} role="status">
                      {mcpResults[selected.server.id].ok ? (
                        <>
                          <strong>Connected{mcpResults[selected.server.id].latencyMs !== undefined ? ` in ${mcpResults[selected.server.id].latencyMs} ms` : ''}</strong>
                          <span>
                            {(mcpResults[selected.server.id].tools?.length ?? 0) > 0
                              ? `Tools: ${(mcpResults[selected.server.id].tools ?? []).slice(0, 12).map((tool) => tool.name).join(', ')}${(mcpResults[selected.server.id].tools?.length ?? 0) > 12 ? ' …' : ''}`
                              : 'The server answered but advertised no tools.'}
                          </span>
                        </>
                      ) : (
                        <>
                          <strong>Connection failed</strong>
                          <span>{mcpResults[selected.server.id].error ?? 'The server did not respond.'}</span>
                        </>
                      )}
                    </div>
                  )}
                </>
              )}

              {selected.kind === 'connector' && selected.starter && (
                <>
                  <div className="plugins-config">
                    <span className="plugins-config-label">Suggested configuration</span>
                    <code>
                      {selected.starter.transport === 'http'
                        ? `http · ${selected.starter.url ?? ''}`
                        : `${selected.starter.command ?? ''} ${(selected.starter.args ?? []).join(' ')}`.trim()}
                    </code>
                  </div>
                  <p className="plugins-drawer-note">{selected.starter.note}</p>
                  <div className="plugins-drawer-actions">
                    <button
                      className="primary-button small"
                      onClick={() => openMcpDialog({ name: selected.starter!.name, transport: selected.starter!.transport, command: selected.starter!.command, args: selected.starter!.args, url: selected.starter!.url })}
                    >
                      <Plus /> Add connector
                    </button>
                  </div>
                </>
              )}

              {selected.kind === 'connector' && selected.directory && (
                <>
                  <div className="plugins-config">
                    <span className="plugins-config-label">Status</span>
                    <code>Not bundled · Bring your own MCP server</code>
                  </div>
                  <p className="plugins-drawer-note">{selected.directory.note}</p>
                  <div className="plugins-drawer-actions">
                    <button className="primary-button small" onClick={() => openMcpDialog({ name: selected.name, transport: 'stdio' })}>
                      <Plus /> Add custom MCP server…
                    </button>
                  </div>
                </>
              )}

              {selected.kind === 'skill' && selected.skill && (
                <>
                  <div className="plugins-drawer-toggle-row">
                    <div>
                      <strong>Enabled</strong>
                      <small>Disabled skills are hidden from the / slash palette and never injected into context.</small>
                    </div>
                    <button
                      role="switch"
                      aria-checked={selected.skill.enabled !== false}
                      aria-label={`Enable ${selected.name}`}
                      className={`switch-pill ${selected.skill.enabled !== false ? 'on' : ''}`}
                      onClick={() => void toggleSkill(selected.skill!)}
                    >
                      <span />
                    </button>
                  </div>
                  <div className="plugins-config">
                    <span className="plugins-config-label">{selected.skill.source === 'builtin' ? 'Built-in skill' : 'Skill file'}</span>
                    <code>
                      {selected.skill.source === 'builtin'
                        ? `/${selected.skill.name} · v${selected.skill.version ?? '1.0.0'}${selected.skill.category ? ` · ${selected.skill.category}` : ''}`
                        : selected.skill.path}
                    </code>
                    <small>~{selected.skill.tokensEstimate.toLocaleString()} tokens when loaded</small>
                    {selected.skill.recommendedTools && selected.skill.recommendedTools.length > 0 && (
                      <small>Recommended tools: {selected.skill.recommendedTools.join(', ')}</small>
                    )}
                  </div>
                  <div className="plugins-skill-preview">
                    <div className="plugins-skill-preview-head">
                      <span className="plugins-config-label">{selected.skill.source === 'builtin' ? 'SKILL.md (read-only)' : 'SKILL.md'}</span>
                      {skillBody !== null && !skillEditing && selected.skill.source !== 'builtin' && (
                        <button
                          className="link-button"
                          onClick={() => {
                            setSkillDraft(skillBody)
                            setSkillEditing(true)
                          }}
                        >
                          Edit
                        </button>
                      )}
                    </div>
                    {selected.skill.source === 'builtin' && (
                      <p className="plugins-drawer-note">Built-in playbooks are read-only. Create a project skill with the same id in .netty/skills to override it.</p>
                    )}
                    {skillBodyError && <p className="plugins-drawer-note">{skillBodyError}</p>}
                    {!skillBodyError && skillBody === null && <p className="plugins-drawer-note">Loading skill body…</p>}
                    {skillBody !== null && !skillEditing && <pre className="plugins-skill-pre">{skillBody}</pre>}
                    {skillEditing && (
                      <>
                        <textarea
                          className="plugins-skill-edit"
                          value={skillDraft}
                          aria-label={`Edit ${selected.name} SKILL.md body`}
                          rows={10}
                          onChange={(event) => setSkillDraft(event.target.value)}
                        />
                        <div className="plugins-drawer-actions">
                          <button className="primary-button small" disabled={skillBusy} onClick={() => void saveSkillEdit(selected.skill!.name)}>
                            {skillBusy ? 'Saving…' : 'Save'}
                          </button>
                          <button
                            className="secondary-button small"
                            onClick={() => {
                              setSkillEditing(false)
                              setSkillDraft('')
                            }}
                          >
                            Cancel
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </>
              )}

              {selected.kind === 'plugin' && selected.plugin && (
                <>
                  <div className="plugins-drawer-toggle-row">
                    <div>
                      <strong>Enabled</strong>
                      <small>Disabled bundles contribute no skills and no MCP servers.</small>
                    </div>
                    <button
                      role="switch"
                      aria-checked={selected.plugin.enabled}
                      aria-label={`Enable ${selected.name}`}
                      className={`switch-pill ${selected.plugin.enabled ? 'on' : ''}`}
                      onClick={() => void togglePlugin(selected.plugin!)}
                    >
                      <span />
                    </button>
                  </div>
                  <div className="plugins-config">
                    <span className="plugins-config-label">Bundle contents</span>
                    <code>
                      v{selected.plugin.version} · {selected.plugin.mcpServers} MCP server{selected.plugin.mcpServers === 1 ? '' : 's'} ·{' '}
                      {selected.plugin.skills.length} skill{selected.plugin.skills.length === 1 ? '' : 's'}
                    </code>
                    {selected.plugin.skills.length > 0 && <small>Skills: {selected.plugin.skills.join(', ')}</small>}
                  </div>
                  {selected.plugin.error && (
                    <div className="plugins-test-result fail" role="status">
                      <strong>Manifest error</strong>
                      <span>{selected.plugin.error}</span>
                    </div>
                  )}
                </>
              )}
            </div>
          </aside>
        </div>
      )}

      {skillDialog && (
        <div className="modal-backdrop" onMouseDown={() => !dialogBusy && setSkillDialog(false)}>
          <form
            className="plugins-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Create local skill"
            onMouseDown={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault()
              void submitSkillDialog()
            }}
          >
            <header className="plugins-dialog-head">
              <div>
                <span className="eyebrow">Local skill</span>
                <h3>Create a skill</h3>
              </div>
              <button type="button" className="icon-button" aria-label="Close" onClick={() => setSkillDialog(false)}>
                <X />
              </button>
            </header>
            <label className="field">
              <span>Name</span>
              <input autoFocus value={skillForm.name} placeholder="release-notes" onChange={(event) => setSkillForm({ ...skillForm, name: event.target.value })} />
            </label>
            <label className="field">
              <span>Description</span>
              <input value={skillForm.description} placeholder="Draft release notes from merged PRs and commits" onChange={(event) => setSkillForm({ ...skillForm, description: event.target.value })} />
            </label>
            <label className="field">
              <span>Instructions (SKILL.md body)</span>
              <textarea rows={6} value={skillForm.body} placeholder="Step 1: …" onChange={(event) => setSkillForm({ ...skillForm, body: event.target.value })} />
            </label>
            {dialogError && <p className="form-error">{dialogError}</p>}
            <div className="plugins-dialog-actions">
              <button type="submit" className="primary-button small" disabled={dialogBusy || !skillForm.name.trim() || !skillForm.description.trim()}>
                {dialogBusy ? 'Creating…' : 'Create skill'}
              </button>
              <button type="button" className="secondary-button small" onClick={() => setSkillDialog(false)}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {mcpDialog && mcpDialog.open && (
        <div className="modal-backdrop" onMouseDown={() => !dialogBusy && setMcpDialog(null)}>
          <form
            className="plugins-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Add MCP connector"
            onMouseDown={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault()
              void submitMcpDialog()
            }}
          >
            <header className="plugins-dialog-head">
              <div>
                <span className="eyebrow">MCP connector</span>
                <h3>Add a connector</h3>
              </div>
              <button type="button" className="icon-button" aria-label="Close" onClick={() => setMcpDialog(null)}>
                <X />
              </button>
            </header>
            <label className="field">
              <span>Name</span>
              <input autoFocus value={mcpDialog.name} placeholder="Filesystem" onChange={(event) => setMcpDialog({ ...mcpDialog, name: event.target.value })} />
            </label>
            <div className="field">
              <span>Transport</span>
              <SegmentedPill<'stdio' | 'http'>
                ariaLabel="MCP transport"
                className="plugins-transport-pill"
                value={mcpDialog.transport}
                options={[
                  { value: 'stdio', label: 'stdio (local command)' },
                  { value: 'http', label: 'HTTP (remote URL)' }
                ]}
                onChange={(transport) => setMcpDialog({ ...mcpDialog, transport })}
              />
            </div>
            {mcpDialog.transport === 'stdio' ? (
              <>
                <label className="field">
                  <span>Command</span>
                  <input value={mcpDialog.command} placeholder="npx" onChange={(event) => setMcpDialog({ ...mcpDialog, command: event.target.value })} />
                </label>
                <label className="field">
                  <span>Arguments</span>
                  <input value={mcpDialog.args} placeholder="-y @modelcontextprotocol/server-filesystem ." onChange={(event) => setMcpDialog({ ...mcpDialog, args: event.target.value })} />
                </label>
              </>
            ) : (
              <label className="field">
                <span>URL</span>
                <input value={mcpDialog.url} placeholder="https://mcp.example.com" onChange={(event) => setMcpDialog({ ...mcpDialog, url: event.target.value })} />
              </label>
            )}
            <p className="plugins-drawer-note">
              Connectors are disabled under <code>--restricted</code>. Every tool call still asks for approval unless you choose Bypass.
            </p>
            {dialogError && <p className="form-error">{dialogError}</p>}
            <div className="plugins-dialog-actions">
              <button type="submit" className="primary-button small" disabled={dialogBusy}>
                {dialogBusy ? 'Adding…' : 'Add connector'}
              </button>
              <button type="button" className="secondary-button small" onClick={() => setMcpDialog(null)}>
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  )
}

/** "Add ▾" portal dropdown (uses the shared Dropdown component). */
function AddMenu({ onPick }: { onPick(action: string): void }): React.JSX.Element {
  return (
    <Dropdown
      ariaLabel="Add to plugins"
      className="plugins-add-dropdown"
      align="right"
      menuWidth={280}
      value=""
      options={[
        { value: 'mcp', label: 'Add custom MCP server', description: 'stdio command or HTTP endpoint' },
        { value: 'skill', label: 'Create SKILL.md', description: 'Write a .netty/skills/<name>/SKILL.md playbook' },
        { value: 'install', label: 'Install local plugin folder', description: 'Copy a folder with plugin.json into .netty/plugins' },
        { value: 'import', label: 'Import opencode.json / mcp.json', description: 'Import mcpServers from a JSON config file' }
      ]}
      onChange={(value) => {
        if (value) onPick(value)
      }}
      renderTrigger={(_active, open) => (
        <>
          Add <ChevronDown className={`dropdown-caret ${open ? 'rotated' : ''}`} />
        </>
      )}
    />
  )
}
