import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { platform } from 'node:os'
import { z } from 'zod'
import { fail, gateShell, ok, requireRoot, runShell, type ShellResult } from './shared'
import { defineTool, type ToolContext, type ToolDefinition, type ToolResult } from './types'

async function pathExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

interface PackageJson {
  name?: string
  version?: string
  scripts?: Record<string, string>
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  packageManager?: string
  main?: string
  type?: string
}

async function readPackageJson(root: string): Promise<PackageJson | null> {
  try {
    const raw = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as PackageJson
    return raw && typeof raw === 'object' ? raw : null
  } catch {
    return null
  }
}

/** Quote a command for the shell that runShell uses (PowerShell on Windows, /bin/sh elsewhere). */
function localBin(root: string, bin: string, extra: string): string {
  const win = platform() === 'win32'
  const rel = `node_modules/.bin/${bin}${win ? '.cmd' : ''}`
  const invocation = win ? `& "./${rel}"` : `./${rel}`
  void root
  return `${invocation} ${extra}`
}

async function hasLocalBin(root: string, bin: string): Promise<boolean> {
  return pathExists(join(root, 'node_modules', '.bin', `${bin}${platform() === 'win32' ? '.cmd' : ''}`))
}

async function runCheckedCommand(
  ctx: ToolContext,
  command: string,
  title: string,
  timeoutMs: number
): Promise<{ result?: ToolResult; ran?: ShellResult }> {
  const root = requireRoot(ctx)
  const gate = await gateShell(ctx, command, { grantKey: `cmd:${command}`, title, note: `Runs in the open workspace: ${command.slice(0, 180)} (timeout ${Math.round(timeoutMs / 1000)}s)` })
  if (!gate.allowed) return { result: gate.result! }
  const ran = await runShell(command, root, timeoutMs, ctx.signal)
  if (ctx.signal.aborted) throw new Error('aborted')
  const content = `$ ${command}\nExit code: ${ran.exitCode ?? 'none'}${ran.timedOut ? ' (timed out)' : ''}\n${ran.output.slice(0, 24_000) || '(no output)'}`
  return { ran, result: ok(`${title} → exit ${ran.exitCode ?? '?'}`, content, { command, exitCode: ran.exitCode, timedOut: ran.timedOut }) }
}

const detectStackTool = defineTool(z.object({}), {
  id: 'detect_project_stack',
  name: 'detect_project_stack',
  category: 'Code Quality, Build & Test',
  permission: 'read',
  description: 'Detect the workspace technology stack (Node/TypeScript, Python, Rust, Go, .NET, Unity, Docker, etc.) and list the likely commands.',
  handler: async (_args, ctx): Promise<ToolResult> => {
    const root = requireRoot(ctx)
    let entries: string[] = []
    try {
      entries = (await readdir(root, { withFileTypes: true })).map((entry) => entry.name).filter((name) => name !== 'node_modules' && name !== '.git')
    } catch {
      return fail('unreadable', 'Could not read the workspace root.')
    }
    const has = (name: string): boolean => entries.includes(name)
    const lower = entries.map((name) => name.toLowerCase())
    const stacks: string[] = []
    const hints: string[] = []
    const pkg = await readPackageJson(root)
    if (pkg) {
      stacks.push('Node.js')
      if (has('tsconfig.json') || pkg.devDependencies?.typescript || pkg.dependencies?.typescript) stacks.push('TypeScript')
      if (pkg.dependencies?.electron || pkg.devDependencies?.electron) stacks.push('Electron')
      if (pkg.dependencies?.react || pkg.dependencies?.next) stacks.push(pkg.dependencies?.next ? 'Next.js' : 'React')
      if (pkg.dependencies?.vue) stacks.push('Vue')
      if (pkg.dependencies?.svelte) stacks.push('Svelte')
      if (has('pnpm-lock.yaml')) stacks.push('pnpm')
      else if (has('yarn.lock')) stacks.push('Yarn')
      else if (has('bun.lockb') || has('bun.lock')) stacks.push('Bun')
      else if (has('package-lock.json')) stacks.push('npm')
      if (pkg.scripts) hints.push(...Object.entries(pkg.scripts).slice(0, 30).map(([name, cmd]) => `npm run ${name} — ${cmd}`))
    }
    if (has('pyproject.toml') || has('requirements.txt') || has('setup.py') || has('Pipfile') || lower.some((name) => name.endsWith('.py'))) stacks.push('Python')
    if (has('pyproject.toml')) {
      const pyproject = await readFile(join(root, 'pyproject.toml'), 'utf8').catch(() => '')
      if (/\[tool\.(pytest|poetry|ruff|mypy|uv)/.test(pyproject)) stacks.push('pyproject tools')
      if (/\[tool\.ruff/.test(pyproject) || has('ruff.toml')) hints.push('ruff check .')
      if (/\[tool\.mypy/.test(pyproject)) hints.push('python -m mypy .')
      if (/pytest/.test(pyproject) || has('pytest.ini') || has('tests')) hints.push('python -m pytest -q')
    }
    if (has('Cargo.toml')) {
      stacks.push('Rust / Cargo')
      hints.push('cargo check', 'cargo test', 'cargo build')
    }
    if (has('go.mod')) {
      stacks.push('Go')
      hints.push('go test ./...', 'go build ./...')
    }
    if (lower.some((name) => name.endsWith('.csproj') || name.endsWith('.sln'))) {
      stacks.push('.NET / C#')
      hints.push('dotnet build', 'dotnet test')
    }
    if (has('ProjectSettings') && (await pathExists(join(root, 'ProjectSettings', 'ProjectVersion.txt')))) {
      stacks.push('Unity')
    }
    if (has('Dockerfile') || has('docker-compose.yml') || has('compose.yaml')) stacks.push('Docker')
    if (has('.github')) stacks.push('GitHub Actions')
    if (has('NETTY.md')) stacks.push('Netty project memory')
    const data = { stacks, hints, rootEntries: entries.slice(0, 40) }
    const content = stacks.length
      ? `Stacks: ${stacks.join(', ')}\n${hints.length ? `\nLikely commands:\n${hints.map((hint) => `- ${hint}`).join('\n')}` : '\nNo standard scripts detected.'}`
      : `No recognized project stack. Root entries: ${entries.slice(0, 30).join(', ') || '(empty folder)'}`
    return ok(`Stack: ${stacks.join(', ') || 'unknown'}`, content, data)
  }
})

const packageJsonInspectTool = defineTool(z.object({}), {
  id: 'package_json_inspect',
  name: 'package_json_inspect',
  category: 'Code Quality, Build & Test',
  permission: 'read',
  description: 'Summarize the workspace package.json: name, version, scripts, dependency counts and top-level dependencies.',
  handler: async (_args, ctx): Promise<ToolResult> => {
    const root = requireRoot(ctx)
    const pkg = await readPackageJson(root)
    if (!pkg) return fail('not_found', 'No readable package.json in the workspace root.')
    const deps = Object.keys(pkg.dependencies ?? {})
    const devDeps = Object.keys(pkg.devDependencies ?? {})
    const scripts = pkg.scripts ?? {}
    const lines = [
      `${pkg.name ?? '(unnamed)'}@${pkg.version ?? '0.0.0'}${pkg.type ? ` (type: ${pkg.type})` : ''}`,
      `Scripts (${Object.keys(scripts).length}): ${Object.keys(scripts).join(', ') || '(none)'}`,
      `Dependencies (${deps.length}): ${deps.slice(0, 40).join(', ') || '(none)'}`,
      `Dev dependencies (${devDeps.length}): ${devDeps.slice(0, 40).join(', ') || '(none)'}`,
      ...(pkg.packageManager ? [`Package manager: ${pkg.packageManager}`] : []),
      ...(pkg.main ? [`Main: ${pkg.main}`] : [])
    ]
    return ok(`package.json (${deps.length + devDeps.length} deps)`, lines.join('\n'), {
      name: pkg.name ?? null,
      version: pkg.version ?? null,
      scripts,
      dependencies: deps,
      devDependencies: devDeps
    })
  }
})

const runTypecheckTool = defineTool(z.object({}), {
  id: 'run_typecheck',
  name: 'run_typecheck',
  category: 'Code Quality, Build & Test',
  permission: 'exec',
  description: 'Run the workspace type checker: local tsc --noEmit when TypeScript is configured, or python -m mypy when mypy is configured. Approval-gated.',
  handler: async (_args, ctx): Promise<ToolResult> => {
    const root = requireRoot(ctx)
    const pkg = await readPackageJson(root)
    if ((await pathExists(join(root, 'tsconfig.json'))) && ((await hasLocalBin(root, 'tsc')) || Boolean(pkg?.devDependencies?.typescript || pkg?.dependencies?.typescript))) {
      const command = (await hasLocalBin(root, 'tsc')) ? localBin(root, 'tsc', '--noEmit') : 'npx --no-install tsc --noEmit'
      const { result } = await runCheckedCommand(ctx, command, 'Typecheck', 120_000)
      return result!
    }
    const pyproject = await readFile(join(root, 'pyproject.toml'), 'utf8').catch(() => '')
    const mypyConfig = (await pathExists(join(root, 'mypy.ini'))) || (await pathExists(join(root, 'setup.cfg'))) || /\[tool\.mypy/.test(pyproject)
    if (mypyConfig) {
      const { result } = await runCheckedCommand(ctx, 'python -m mypy .', 'Typecheck (mypy)', 120_000)
      return result!
    }
    return fail('no_typechecker', 'No TypeScript (tsconfig.json + tsc) or mypy configuration was detected in this workspace.', 'Add a tsconfig.json with TypeScript installed, or configure [tool.mypy] in pyproject.toml.')
  }
})

const runTestsTool = defineTool(z.object({ pattern: z.string().max(200).optional() }), {
  id: 'run_tests',
  name: 'run_tests',
  category: 'Code Quality, Build & Test',
  permission: 'exec',
  description: 'Run the project test suite: npm test script, local vitest/jest, pytest, cargo test or go test — whichever the workspace configures. Approval-gated.',
  handler: async (args, ctx): Promise<ToolResult> => {
    const root = requireRoot(ctx)
    const pkg = await readPackageJson(root)
    const extra = args.pattern ? ` ${args.pattern.replace(/[^\w\s./-]/g, '')}` : ''
    if (pkg?.scripts?.test && !/no test specified/i.test(pkg.scripts.test)) {
      const { result } = await runCheckedCommand(ctx, `npm test${extra}`, 'Tests', 180_000)
      return result!
    }
    if (await hasLocalBin(root, 'vitest')) {
      const { result } = await runCheckedCommand(ctx, localBin(root, 'vitest', `run${extra}`), 'Tests (vitest)', 180_000)
      return result!
    }
    if (await hasLocalBin(root, 'jest')) {
      const { result } = await runCheckedCommand(ctx, localBin(root, 'jest', `--ci${extra}`), 'Tests (jest)', 180_000)
      return result!
    }
    if ((await pathExists(join(root, 'pyproject.toml'))) || (await pathExists(join(root, 'pytest.ini'))) || (await pathExists(join(root, 'tests')))) {
      const { result } = await runCheckedCommand(ctx, `python -m pytest -q${extra}`, 'Tests (pytest)', 180_000)
      return result!
    }
    if (await pathExists(join(root, 'Cargo.toml'))) {
      const { result } = await runCheckedCommand(ctx, `cargo test${extra}`, 'Tests (cargo)', 240_000)
      return result!
    }
    if (await pathExists(join(root, 'go.mod'))) {
      const { result } = await runCheckedCommand(ctx, `go test ./...${extra}`, 'Tests (go)', 180_000)
      return result!
    }
    return fail('no_tests', 'No test runner was detected (no test script, vitest/jest binary, pytest setup, Cargo.toml or go.mod).', 'Add a test script to package.json or install a test runner, then retry.')
  }
})

const runLinterTool = defineTool(z.object({}), {
  id: 'run_linter',
  name: 'run_linter',
  category: 'Code Quality, Build & Test',
  permission: 'exec',
  description: 'Run the configured linter: local ESLint when available, or ruff for Python projects. Approval-gated.',
  handler: async (_args, ctx): Promise<ToolResult> => {
    const root = requireRoot(ctx)
    if (await hasLocalBin(root, 'eslint')) {
      const { result } = await runCheckedCommand(ctx, localBin(root, 'eslint', '.'), 'Lint (eslint)', 120_000)
      return result!
    }
    const pyproject = await readFile(join(root, 'pyproject.toml'), 'utf8').catch(() => '')
    if (/\[tool\.ruff/.test(pyproject) || (await pathExists(join(root, 'ruff.toml'))) || (await pathExists(join(root, '.ruff.toml')))) {
      const { result } = await runCheckedCommand(ctx, 'ruff check .', 'Lint (ruff)', 60_000)
      return result!
    }
    const eslintConfig = ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs', '.eslintrc', '.eslintrc.json', '.eslintrc.cjs']
    for (const name of eslintConfig) {
      if (!(await pathExists(join(root, name)))) continue
      if ((await pathExists(join(root, 'node_modules', 'eslint')))) {
        const { result } = await runCheckedCommand(ctx, 'npx --no-install eslint .', 'Lint (eslint)', 120_000)
        return result!
      }
      return fail('no_linter_binary', 'An ESLint config exists but ESLint is not installed locally.', 'Run npm install (or add eslint to devDependencies), then retry.')
    }
    return fail('no_linter', 'No linter configuration (ESLint or ruff) was detected in this workspace.', 'Install and configure eslint or ruff, then retry.')
  }
})

const runBuildTool = defineTool(z.object({}), {
  id: 'run_build',
  name: 'run_build',
  category: 'Code Quality, Build & Test',
  permission: 'exec',
  description: 'Run the workspace build: package.json "build" script, cargo build or go build. Approval-gated.',
  handler: async (_args, ctx): Promise<ToolResult> => {
    const root = requireRoot(ctx)
    const pkg = await readPackageJson(root)
    if (pkg?.scripts?.build) {
      const { result } = await runCheckedCommand(ctx, 'npm run build', 'Build', 300_000)
      return result!
    }
    if (await pathExists(join(root, 'Cargo.toml'))) {
      const { result } = await runCheckedCommand(ctx, 'cargo build', 'Build (cargo)', 300_000)
      return result!
    }
    if (await pathExists(join(root, 'go.mod'))) {
      const { result } = await runCheckedCommand(ctx, 'go build ./...', 'Build (go)', 300_000)
      return result!
    }
    return fail('no_build', 'No build command was detected (no package.json "build" script, Cargo.toml or go.mod).', 'Add a "build" script to package.json or build with the appropriate toolchain directly.')
  }
})

interface AuditVulnerabilities {
  info?: number
  low?: number
  moderate?: number
  high?: number
  critical?: number
  total?: number
}

const dependencyAuditTool = defineTool(z.object({}), {
  id: 'dependency_audit_summary',
  name: 'dependency_audit_summary',
  category: 'Code Quality, Build & Test',
  permission: 'exec',
  description: 'Summarize dependency vulnerabilities with npm audit (requires package-lock.json and network access to the npm registry). Approval-gated.',
  handler: async (_args, ctx): Promise<ToolResult> => {
    const root = requireRoot(ctx)
    if (!(await pathExists(join(root, 'package-lock.json')))) {
      return fail('no_lockfile', 'npm audit needs a package-lock.json in the workspace root.', 'Run npm install to create a lockfile, or audit dependencies with your package manager directly.')
    }
    const gate = await gateShell(ctx, 'npm audit --json', { grantKey: 'cmd:npm audit --json', title: 'Dependency audit (npm audit)' })
    if (!gate.allowed) return gate.result!
    const ran = await runShell('npm audit --json', root, 90_000, ctx.signal)
    if (ctx.signal.aborted) throw new Error('aborted')
    const start = ran.output.indexOf('{')
    if (start >= 0) {
      try {
        const parsed = JSON.parse(ran.output.slice(start)) as { metadata?: { vulnerabilities?: AuditVulnerabilities }; error?: { summary?: string } }
        const v = parsed.metadata?.vulnerabilities
        if (v) {
          const lines = [
            `Total vulnerabilities: ${v.total ?? 0}`,
            `critical: ${v.critical ?? 0} · high: ${v.high ?? 0} · moderate: ${v.moderate ?? 0} · low: ${v.low ?? 0} · info: ${v.info ?? 0}`,
            `npm audit exit code: ${ran.exitCode ?? 'none'} (non-zero means vulnerabilities were found)`
          ]
          return ok(`npm audit: ${v.total ?? 0} vulnerabilities`, lines.join('\n'), { vulnerabilities: v })
        }
      } catch {
        // fall through to raw output
      }
    }
    const content = `npm audit output (exit ${ran.exitCode ?? 'none'}):\n${ran.output.slice(0, 4000) || '(no output)'}`
    return ok('npm audit summary', content, { exitCode: ran.exitCode })
  }
})

export const qualityTools: ToolDefinition[] = [
  detectStackTool,
  packageJsonInspectTool,
  runTypecheckTool,
  runTestsTool,
  runLinterTool,
  runBuildTool,
  dependencyAuditTool
]
