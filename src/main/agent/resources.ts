import { readdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import type { McpServerConfig, PluginInfo, SkillInfo } from '@shared/types'
import { resolveInWorkspace } from '../security/pathGuard'
import { builtinSkillInfos, findBuiltinSkill } from '../skills/builtin'

export function parseFrontmatter(text: string): { name?: string; description?: string; body: string } {
  const normalized = text.replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normalized)
  if (!match) return { body: normalized.trim() }
  const front = match[1]
  const field = (key: string): string | undefined =>
    new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(front)?.[1]?.replace(/^['"]|['"]$/g, '').trim()
  return { name: field('name'), description: field('description'), body: normalized.slice(match[0].length).trim() }
}

export function skillSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

/** Enabled skills only (used for the slash palette and context injection). */
export function filterEnabledSkills(skills: SkillInfo[], disabledSkills: string[]): SkillInfo[] {
  const disabled = new Set(disabledSkills.map((name) => name.toLowerCase()))
  return skills.filter((skill) => skill.enabled !== false && !disabled.has(skill.name.toLowerCase()))
}

/** Validate a local plugin.json manifest and convert any bundled mcpServers to configs. */
export function parsePluginManifest(
  raw: unknown,
  id: string
): { plugin?: PluginInfo; mcpServers: McpServerConfig[]; error?: string } {
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('plugin.json must be a JSON object.')
    const data = raw as Record<string, unknown>
    if (typeof data.name !== 'string' || !data.name.trim()) throw new Error('plugin.json needs a non-empty "name" string.')
    const mcpServers: McpServerConfig[] = []
    const addServer = (name: string, cfg: unknown): void => {
      if (!cfg || typeof cfg !== 'object') return
      const c = cfg as Record<string, unknown>
      const transport: 'stdio' | 'http' = c.transport === 'http' || (typeof c.url === 'string' && !c.command) ? 'http' : 'stdio'
      if (transport === 'stdio' && typeof c.command !== 'string') return
      if (transport === 'http' && typeof c.url !== 'string') return
      mcpServers.push({
        id: `plugin-${id}-${skillSlug(name) || 'server'}`,
        name: `${data.name as string}:${name}`,
        transport,
        ...(typeof c.command === 'string' ? { command: c.command } : {}),
        ...(Array.isArray(c.args) ? { args: (c.args as unknown[]).map(String).slice(0, 20) } : {}),
        ...(typeof c.url === 'string' ? { url: c.url } : {}),
        enabled: true
      })
    }
    if (Array.isArray(data.mcpServers)) {
      data.mcpServers.forEach((entry, index) => {
        if (entry && typeof entry === 'object') {
          const e = entry as Record<string, unknown>
          addServer(typeof e.name === 'string' ? e.name : `server-${index + 1}`, e)
        }
      })
    } else if (data.mcpServers && typeof data.mcpServers === 'object') {
      for (const [name, cfg] of Object.entries(data.mcpServers as Record<string, unknown>)) addServer(name, cfg)
    }
    const plugin: PluginInfo = {
      id,
      name: data.name.trim(),
      version: typeof data.version === 'string' ? data.version : '0.0.0',
      description: typeof data.description === 'string' ? data.description.slice(0, 300) : '',
      skills: Array.isArray(data.skills) ? (data.skills as unknown[]).map(String).slice(0, 40) : [],
      mcpServers: mcpServers.length,
      enabled: true
    }
    return { plugin, mcpServers }
  } catch (error) {
    return { mcpServers: [], error: error instanceof Error ? error.message : String(error) }
  }
}

async function readSkillFile(
  root: string,
  file: string,
  source: SkillInfo['source'],
  disabledSkills: string[],
  plugin?: string
): Promise<SkillInfo | null> {
  try {
    const text = await readFile(file, 'utf8')
    if (text.length > 200_000) return null
    const front = parseFrontmatter(text)
    const name = front.name || basename(dirname(file))
    return {
      name,
      description: front.description || 'No description',
      source,
      path: relative(root, file).split(sep).join('/'),
      tokensEstimate: Math.ceil(text.length / 4),
      enabled: !disabledSkills.map((item) => item.toLowerCase()).includes(name.toLowerCase()),
      ...(plugin ? { plugin } : {})
    }
  } catch {
    return null
  }
}

export interface PluginBundles {
  plugins: PluginInfo[]
  mcpServers: McpServerConfig[]
  skills: SkillInfo[]
}

/** Discover local plugins and load their bundled skills + mcpServers (runtime loading). */
export async function loadPlugins(
  root: string,
  disabledPlugins: string[],
  disabledSkills: string[] = []
): Promise<PluginBundles> {
  const plugins: PluginInfo[] = []
  const mcpServers: McpServerConfig[] = []
  const skills: SkillInfo[] = []
  const dir = join(root, '.netty', 'plugins')
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return { plugins, mcpServers, skills }
  }
  for (const entry of entries.slice(0, 60)) {
    if (!entry.isDirectory()) continue
    const id = entry.name
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(join(dir, id, 'plugin.json'), 'utf8'))
    } catch (error) {
      plugins.push({
        id,
        name: id,
        version: '—',
        description: '',
        skills: [],
        mcpServers: 0,
        enabled: false,
        error: error instanceof Error ? error.message : 'Invalid plugin.json'
      })
      continue
    }
    const parsed = parsePluginManifest(raw, id)
    if (parsed.error || !parsed.plugin) {
      plugins.push({ id, name: id, version: '—', description: '', skills: [], mcpServers: 0, enabled: false, error: parsed.error ?? 'Invalid manifest' })
      continue
    }
    const enabled = !disabledPlugins.includes(id)
    let skillFolders: string[] = []
    try {
      skillFolders = (await readdir(join(dir, id, 'skills'), { withFileTypes: true })).filter((child) => child.isDirectory()).map((child) => child.name)
    } catch {
      // plugin has no skills folder
    }
    const pluginSkills: SkillInfo[] = []
    for (const folder of skillFolders.slice(0, 40)) {
      const skill = await readSkillFile(root, join(dir, id, 'skills', folder, 'SKILL.md'), 'plugin', disabledSkills, parsed.plugin.name)
      if (skill) {
        skill.enabled = enabled && skill.enabled !== false
        pluginSkills.push(skill)
      }
    }
    skills.push(...pluginSkills)
    plugins.push({ ...parsed.plugin, skills: pluginSkills.length ? pluginSkills.map((skill) => skill.name) : parsed.plugin.skills, enabled })
    if (enabled) mcpServers.push(...parsed.mcpServers)
  }
  return { plugins, mcpServers, skills }
}

export async function loadWorkspaceSkills(
  root: string,
  disabledPlugins: string[],
  disabledSkills: string[],
  restricted = false
): Promise<SkillInfo[]> {
  if (restricted) return []
  const out: SkillInfo[] = []
  const dirs: [SkillInfo['source'], string][] = [
    ['project', join(root, '.netty', 'skills')],
    ['compat', join(root, '.claude', 'skills')]
  ]
  for (const [source, dir] of dirs) {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries.slice(0, 80)) {
      if (!entry.isDirectory()) continue
      const skill = await readSkillFile(root, join(dir, entry.name, 'SKILL.md'), source, disabledSkills)
      if (skill) out.push(skill)
    }
  }
  const bundles = await loadPlugins(root, disabledPlugins, disabledSkills)
  const workspaceAndPlugins = [...out, ...bundles.skills]
  const overridden = new Set(workspaceAndPlugins.map((skill) => skill.name.toLowerCase()))
  const builtins = builtinSkillInfos(disabledSkills).filter((skill) => !overridden.has(skill.name.toLowerCase()))
  return [...builtins, ...workspaceAndPlugins]
}

export async function readSkillBody(
  root: string,
  name: string,
  disabledPlugins: string[],
  disabledSkills: string[],
  restricted = false
): Promise<string> {
  const skills = await loadWorkspaceSkills(root, disabledPlugins, disabledSkills, restricted)
  const key = name.toLowerCase()
  const target =
    skills.find((skill) => skill.name.toLowerCase() === key) ??
    skills.find((skill) => (skill.title ?? '').toLowerCase() === key)
  if (!target) throw new Error(`Skill not found: ${name}`)
  if (target.enabled === false) throw new Error(`Skill "${target.name}" is disabled in Settings → Skills.`)
  if (target.source === 'builtin') {
    const builtin = findBuiltinSkill(target.name)
    if (!builtin) throw new Error(`Built-in skill not found: ${name}`)
    return builtin.body
  }
  const abs = await resolveInWorkspace(root, target.path)
  return parseFrontmatter(await readFile(abs, 'utf8')).body || '(empty skill body)'
}

/** Rewrite a skill's SKILL.md body while preserving its frontmatter (name/description). */
export async function writeSkillBody(
  root: string,
  name: string,
  body: string,
  disabledPlugins: string[],
  disabledSkills: string[],
  restricted = false
): Promise<SkillInfo> {
  if (restricted) throw new Error('Skills are read-only under --restricted.')
  const skills = await loadWorkspaceSkills(root, disabledPlugins, disabledSkills, false)
  const target = skills.find((skill) => skill.name.toLowerCase() === name.toLowerCase())
  if (!target) throw new Error(`Skill not found: ${name}`)
  if (target.source === 'builtin') {
    throw new Error('Built-in skills are read-only. Copy one into .netty/skills/<name>/SKILL.md to customise it.')
  }
  const abs = await resolveInWorkspace(root, target.path)
  const existing = await readFile(abs, 'utf8').catch(() => '')
  const cleanBody = body.replace(/\r\n/g, '\n').trim().slice(0, 30_000)
  const normalized = existing.replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normalized)
  const next = match ? `---\n${match[1]}\n---\n\n${cleanBody}\n` : `${cleanBody}\n`
  const temp = `${abs}.tmp`
  await writeFile(temp, next, 'utf8')
  await rename(temp, abs)
  return { ...target, tokensEstimate: Math.ceil(next.length / 4) }
}

/** Read project knowledge files with pathGuard + size caps into a single context block. */
export async function loadProjectKnowledge(root: string, files: string[] | undefined): Promise<string> {
  if (!files || files.length === 0) return ''
  const chunks: string[] = []
  let total = 0
  for (const file of files.slice(0, 20)) {
    try {
      const abs = await resolveInWorkspace(root, file)
      const info = await stat(abs)
      if (!info.isFile() || info.size > 512 * 1024) continue
      const buffer = await readFile(abs)
      if (buffer.includes(0)) continue
      const text = buffer.toString('utf8')
      const room = 60_000 - total
      if (room <= 0) break
      const slice = text.length > room ? `${text.slice(0, room)}\n…[truncated]` : text
      total += slice.length
      chunks.push(`===== knowledge: ${file} =====\n${slice}`)
    } catch {
      chunks.push(`===== knowledge: ${file} (unreadable — skipped) =====`)
    }
  }
  return chunks.join('\n\n')
}
