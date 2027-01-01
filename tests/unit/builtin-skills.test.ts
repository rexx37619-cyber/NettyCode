import { describe, expect, it } from 'vitest'
import { BUILTIN_SKILLS, SKILL_CATEGORIES, builtinSkillInfos, findBuiltinSkill, parseBuiltinSkill } from '../../src/main/skills/builtin'
import { getToolDefinition } from '../../src/main/tools'

describe('60 built-in SKILL.md playbooks', () => {
  it('ships exactly 60 valid skills with the exact frontmatter schema', () => {
    expect(BUILTIN_SKILLS).toHaveLength(60)
    const ids = BUILTIN_SKILLS.map((skill) => skill.id)
    expect(new Set(ids).size).toBe(60)
    for (const skill of BUILTIN_SKILLS) {
      expect(skill.id, skill.id).toMatch(/^[a-z0-9][a-z0-9-]{1,60}$/)
      expect(skill.name.length, skill.id).toBeGreaterThan(3)
      expect(SKILL_CATEGORIES, skill.id).toContain(skill.category)
      expect(skill.description.length, skill.id).toBeGreaterThan(20)
      expect(skill.description.length, skill.id).toBeLessThan(140)
      expect(skill.version, skill.id).toBe('1.0.0')
      expect(skill.recommendedTools.length, skill.id).toBeGreaterThanOrEqual(2)
      for (const tool of skill.recommendedTools) {
        expect(getToolDefinition(tool), `${skill.id} recommends unknown tool ${tool}`).toBeDefined()
      }
      expect(skill.body.length, skill.id).toBeGreaterThan(300)
      expect(skill.body, skill.id).toContain('## When to use')
      expect(skill.body, skill.id).toContain('## Workflow')
      expect(skill.body, skill.id).toContain('## Output')
    }
  })

  it('covers every category with at least three skills', () => {
    const counts = new Map<string, number>()
    for (const skill of BUILTIN_SKILLS) counts.set(skill.category, (counts.get(skill.category) ?? 0) + 1)
    for (const category of SKILL_CATEGORIES) expect(counts.get(category) ?? 0, category).toBeGreaterThanOrEqual(3)
  })

  it('rejects malformed frontmatter in the parser', () => {
    expect(parseBuiltinSkill('bad.md', '# no frontmatter')).toBeNull()
    expect(parseBuiltinSkill('bad.md', '---\nid: Bad_ID\nname: "X"\ncategory: Coding\ndescription: "ok"\nrecommended_tools: [read_file]\nversion: 1.0.0\n---\nBody')).toBeNull()
    expect(parseBuiltinSkill('bad.md', '---\nid: good-id\nname: "X"\ncategory: Unknown\ndescription: "ok"\nrecommended_tools: [read_file]\nversion: 1.0.0\n---\nBody')).toBeNull()
    expect(parseBuiltinSkill('bad.md', '---\nid: good-id\nname: "X"\ncategory: Coding\ndescription: "ok"\nrecommended_tools: [read_file]\nversion: 1.0.0\n---\n')).toBeNull()
    expect(parseBuiltinSkill('bad.md', `---\nid: good-id\nname: "X"\ncategory: Coding\ndescription: "${'x'.repeat(160)}"\nrecommended_tools: [read_file]\nversion: 1.0.0\n---\nBody`)).toBeNull()
    const okSkill = parseBuiltinSkill('ok.md', '---\nid: good-id\nname: "Good Skill"\ncategory: Coding\ndescription: "A valid skill description."\nrecommended_tools: [read_file, edit_file]\nversion: 1.0.0\n---\n# Body\n\n## Workflow\n1. Do it')
    expect(okSkill?.id).toBe('good-id')
    expect(okSkill?.recommendedTools).toEqual(['read_file', 'edit_file'])
  })

  it('finds skills by id or human title and exposes SkillInfo with disable state', () => {
    expect(findBuiltinSkill('systematic-debugging')?.name).toBe('Systematic Debugging')
    expect(findBuiltinSkill('systematic debugging')?.id).toBe('systematic-debugging')
    expect(findBuiltinSkill('no-such-skill-xyz')).toBeUndefined()
    const infos = builtinSkillInfos(['systematic-debugging'])
    expect(infos).toHaveLength(60)
    const debug = infos.find((info) => info.name === 'systematic-debugging')
    expect(debug?.source).toBe('builtin')
    expect(debug?.title).toBe('Systematic Debugging')
    expect(debug?.enabled).toBe(false)
    expect(debug?.category).toBe('Debugging')
    expect(infos.filter((info) => info.source === 'builtin')).toHaveLength(60)
  })
})
