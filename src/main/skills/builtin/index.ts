import { parse as parseYaml } from 'yaml'
import type { SkillInfo } from '@shared/types'

export const SKILL_CATEGORIES = [
  'Coding',
  'Debugging',
  'Architecture',
  'Security',
  'Testing',
  'Git & PR',
  'Web & UI',
  'Backend & API',
  'Data & SQL',
  'DevOps',
  'Game Dev',
  'Docs & Writing',
  'Research'
] as const

export type SkillCategory = (typeof SKILL_CATEGORIES)[number]

export interface BuiltinSkill {
  id: string
  name: string
  category: SkillCategory
  description: string
  recommendedTools: string[]
  version: string
  body: string
  file: string
}

/** Parse one built-in SKILL.md with the exact YAML frontmatter schema; returns null when invalid. */
export function parseBuiltinSkill(file: string, raw: string): BuiltinSkill | null {
  const normalized = raw.replace(/\r\n/g, '\n')
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normalized)
  if (!match) return null
  let meta: Record<string, unknown>
  try {
    meta = parseYaml(match[1]) as Record<string, unknown>
  } catch {
    return null
  }
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null
  const id = typeof meta.id === 'string' ? meta.id.trim() : ''
  const name = typeof meta.name === 'string' ? meta.name.trim() : ''
  const category = typeof meta.category === 'string' ? meta.category.trim() : ''
  const description = typeof meta.description === 'string' ? meta.description.trim() : ''
  const version = typeof meta.version === 'string' ? meta.version.trim() : ''
  const recommendedTools = Array.isArray(meta.recommended_tools) ? (meta.recommended_tools as unknown[]).map(String).filter(Boolean) : []
  if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(id) || !name || !description || description.length >= 140) return null
  if (!(SKILL_CATEGORIES as readonly string[]).includes(category)) return null
  if (!/^\d+\.\d+\.\d+$/.test(version)) return null
  const body = normalized.slice(match[0].length).trim()
  if (!body) return null
  return { id, name, category: category as SkillCategory, description, recommendedTools, version, body, file }
}

const rawModules = import.meta.glob('./*.md', { query: '?raw', import: 'default', eager: true }) as Record<string, string>

/** All valid built-in skills bundled with the app (60 SKILL.md playbooks). */
export const BUILTIN_SKILLS: BuiltinSkill[] = Object.entries(rawModules)
  .map(([file, raw]) => parseBuiltinSkill(file.replace(/^\.\//, ''), String(raw)))
  .filter((skill): skill is BuiltinSkill => Boolean(skill))
  .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name))

export function findBuiltinSkill(query: string): BuiltinSkill | undefined {
  const key = query.trim().toLowerCase()
  if (!key) return undefined
  const exact = BUILTIN_SKILLS.find((skill) => skill.id.toLowerCase() === key || skill.name.toLowerCase() === key)
  if (exact) return exact
  if (key.length >= 4) return BUILTIN_SKILLS.find((skill) => skill.id.includes(key) || skill.name.toLowerCase().includes(key))
  return undefined
}

/** SkillInfo views for the renderer (Settings, slash palette, Plugins page). */
export function builtinSkillInfos(disabledSkills: string[] = []): SkillInfo[] {
  const disabled = new Set(disabledSkills.map((name) => name.toLowerCase()))
  return BUILTIN_SKILLS.map((skill) => ({
    name: skill.id,
    title: skill.name,
    description: skill.description,
    source: 'builtin' as const,
    category: skill.category,
    recommendedTools: skill.recommendedTools,
    version: skill.version,
    path: `builtin://${skill.id}`,
    tokensEstimate: Math.ceil((skill.body.length + skill.description.length) / 4),
    enabled: !disabled.has(skill.id.toLowerCase())
  }))
}
