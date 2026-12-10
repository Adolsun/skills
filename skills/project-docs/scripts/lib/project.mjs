import { existsSync } from 'node:fs'
import { basename, join, relative, resolve, sep } from 'node:path'
import { git, isDir, listEntries, listFiles, readText, relPosix, toPosix, utf8 } from './common.mjs'

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  '.workbuddy',
  '.dsh',
  '.agents',
  'dist',
  'build',
  'target',
  'vendor',
  'docs',
  '.venv',
  'venv',
  '__pycache__',
])

/** A child counts as an embedded repository when its `.git` exists (directory or file). */
export function childRepos(dir) {
  const out = []
  for (const entry of listEntries(dir)) {
    if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue
    const child = join(dir, entry.name)
    const marker = join(child, '.git')
    if (!existsSync(marker)) continue
    out.push({ name: entry.name, dir: child, gitFile: !isDir(marker) })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

const MARKER_FILES = [
  'package.json',
  'package-lock.json',
  'pnpm-workspace.yaml',
  'yarn.lock',
  'pyproject.toml',
  'requirements.txt',
  'setup.py',
  'Pipfile',
  'go.mod',
  'Cargo.toml',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'composer.json',
  'Gemfile',
  'pubspec.yaml',
  'CMakeLists.txt',
  'Makefile',
  'makefile',
  'Dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
  'build.sh',
]

const MARKER_PATTERNS = [/\.csproj$/i, /\.sln$/i]

/**
 * Root README in any of its common spellings. Python, Ruby and JVM projects
 * commonly ship README.rst / README.adoc / README.txt instead of README.md,
 * and a missing README.md must not be reported (nor a second README created).
 */
export function rootReadme(root) {
  for (const entry of listEntries(root)) {
    if (entry.isFile() && /^readme(\.[a-z0-9]+)?$/i.test(entry.name)) return entry.name
  }
  return null
}

/** Build/tooling files that imply a real project rather than a scratch directory. */
export function detectProjectMarkers(root) {
  if (!isDir(root)) return []
  const found = []
  for (const entry of listEntries(root)) {
    if (!entry.isFile()) continue
    if (MARKER_FILES.includes(entry.name) || MARKER_PATTERNS.some((pattern) => pattern.test(entry.name))) {
      found.push(entry.name)
    }
  }
  return found.sort()
}

/**
 * Root kinds:
 *  - docs-repo:    has .git AND embeds other repositories (docs repo + ignored child repos)
 *  - repo:         has .git only
 *  - workspace:    no .git here but children are repositories (docs repo not created yet)
 *  - repo-pending: no .git yet, but the user said so (--new-repo) or the root carries project markers
 *  - scratch:      neither version control, embedded repos, nor project markers
 */
export function detectRoot(input, { intent = 'auto' } = {}) {
  const root = resolve(input)
  const hasGit = existsSync(join(root, '.git'))
  const embedded = childRepos(root)
  if (hasGit) {
    return {
      root,
      hasGit,
      embedded,
      type: embedded.length ? 'docs-repo' : 'repo',
      reason: embedded.length ? `文档仓，含 ${embedded.length} 个内嵌仓库` : '已建仓',
    }
  }
  if (embedded.length) {
    return { root, hasGit, embedded, type: 'workspace', reason: `尚未建文档仓，含 ${embedded.length} 个内嵌仓库` }
  }
  if (intent === 'repo') {
    return { root, hasGit, embedded, type: 'repo-pending', reason: '按 --new-repo 指定' }
  }
  if (intent === 'scratch') {
    return { root, hasGit, embedded, type: 'scratch', reason: '按 --scratch 指定' }
  }
  const markers = detectProjectMarkers(root)
  if (markers.length) {
    return {
      root,
      hasGit,
      embedded,
      type: 'repo-pending',
      reason: `发现项目标记：${markers.slice(0, 4).join('、')}`,
    }
  }
  return {
    root,
    hasGit,
    embedded,
    type: 'scratch',
    reason: '没有版本控制、没有内嵌仓库、没有项目标记',
  }
}

export function readGitignore(root) {
  const text = readText(join(root, '.gitignore'))
  if (text === undefined) return null
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
}

function normalizePattern(pattern) {
  let p = toPosix(pattern).trim()
  if (p.startsWith('/')) p = p.slice(1)
  if (p.endsWith('/')) p = p.slice(0, -1)
  if (p.endsWith('/**')) p = p.slice(0, -3)
  return p
}

/** Which embedded repos does .gitignore already cover? */
export function ignoreCoverage(root, repos) {
  const patterns = readGitignore(root) ?? []
  const normalized = patterns.map(normalizePattern)
  const covered = []
  const uncovered = []
  for (const repo of repos) {
    const hit = normalized.some((pattern) => {
      if (!pattern) return false
      if (pattern === repo.name) return true
      if (pattern.startsWith(repo.name + '/')) return true
      if (pattern === '**/' + repo.name) return true
      return false
    })
    ;(hit ? covered : uncovered).push(repo.name)
  }
  return { covered, uncovered, patterns }
}

/** Read-only git state. Returns null when git or the repository is unavailable. */
export function gitState(root) {
  if (!existsSync(join(root, '.git'))) return null
  const status = git(root, ['status', '--porcelain'])
  if (status === null) return null
  const branch = git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
  return { dirty: status.trim().length > 0, changes: status.trim().split('\n').filter(Boolean), branch: (branch || '').trim() || null }
}

/** Files tracked by git, as posix paths relative to the root. */
export function trackedFiles(root) {
  const output = git(root, ['ls-files'])
  if (output === null) return null
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

function stripQuotes(value) {
  return value.replace(/^['"]|['"]$/g, '')
}

const TRIGGER_KEYS = new Set([
  'push',
  'pull_request',
  'pull_request_target',
  'workflow_dispatch',
  'workflow_call',
  'workflow_run',
  'repository_dispatch',
  'release',
  'schedule',
])

/**
 * Minimal workflow parser: enough for trigger/paths checks, never a YAML
 * reimplementation. Only the `on:` block is inspected, so a job or step named
 * `push:` cannot be mistaken for a trigger.
 */
export function parseWorkflow(text) {
  const lines = text.split('\n')
  let name = null
  const triggers = new Set()
  const branches = []
  const paths = []
  let hasTags = false

  const readList = (from, indent) => {
    const items = []
    for (let j = from + 1; j < lines.length; j++) {
      const next = lines[j]
      if (!next.trim()) continue
      const nextIndent = next.length - next.trimStart().length
      if (nextIndent <= indent) break
      const item = /^\s*-\s*['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/.exec(next)
      if (item) items.push(item[1].trim())
    }
    return items
  }

  let onIndent = -1
  let onDone = false
  for (let i = 0; i < lines.length; i++) {
    const stripped = lines[i].replace(/\s+#.*$/, '')
    const nameMatch = /^name:\s*(.+)$/.exec(stripped)
    if (nameMatch && name === null) name = stripQuotes(nameMatch[1].trim())

    const indent = stripped.length - stripped.trimStart().length
    if (onDone) continue
    const onMatch = /^\s*["']?on["']?\s*:\s*(.*)$/.exec(stripped)
    if (onMatch) {
      onIndent = indent
      const rest = onMatch[1].trim()
      if (rest.startsWith('[')) {
        for (const item of rest.replace(/^\[|\].*$/g, '').split(',')) {
          const key = stripQuotes(item.trim())
          if (key) triggers.add(key.split(':')[0].trim())
        }
      } else if (rest) {
        triggers.add(rest.split(':')[0].trim())
      }
      continue
    }
    if (onIndent === -1) continue
    if (stripped.trim() && indent <= onIndent) {
      onDone = true // end of the `on:` block; keep scanning for `name:`
      continue
    }

    const keyMatch = /^\s+([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(stripped)
    if (!keyMatch) continue
    const key = keyMatch[1]
    const inline = keyMatch[2].trim()
    if (TRIGGER_KEYS.has(key)) {
      triggers.add(key)
      continue
    }
    if (key === 'tags') hasTags = true
    else if (key === 'branches') {
      if (inline.startsWith('[')) for (const item of inline.replace(/^\[|\].*$/g, '').split(',')) branches.push(stripQuotes(item.trim()))
      else branches.push(...readList(i, indent))
    } else if (key === 'paths') {
      if (inline.startsWith('[')) for (const item of inline.replace(/^\[|\].*$/g, '').split(',')) paths.push(stripQuotes(item.trim()))
      else paths.push(...readList(i, indent))
    }
  }

  return {
    name,
    triggers: [...triggers],
    hasPush: triggers.has('push'),
    hasWorkflowDispatch: triggers.has('workflow_dispatch'),
    hasRelease: triggers.has('release'),
    hasSchedule: triggers.has('schedule'),
    hasWorkflowCall: triggers.has('workflow_call'),
    hasRepositoryDispatch: triggers.has('repository_dispatch'),
    hasWorkflowRun: triggers.has('workflow_run'),
    hasTags,
    branches,
    paths,
  }
}

export function listWorkflows(dir) {
  const wfDir = join(dir, '.github', 'workflows')
  if (!isDir(wfDir)) return []
  return listFiles(wfDir)
    .filter((file) => /\.ya?ml$/i.test(file.name))
    .map((file) => {
      const parsed = parseWorkflow(readText(file.path) ?? '')
      return {
        ...parsed,
        file: file.path,
        rel: toPosix(relative(dir, file.path)),
        name: parsed.name ?? file.name.replace(/\.ya?ml$/i, ''),
      }
    })
}

/**
 * A deploy/publish workflow, not every workflow whose name contains "release":
 * release-please, branch creation, release notes and marketing jobs are release
 * automation, not deployments. Names that start with "Release" (release
 * candidate, release artifacts) still count.
 */
export function isDeployWorkflow(workflow) {
  const name = (workflow.name ?? '').trim()
  if (!name) return false
  if (/^(release|deploy|publish|ship|上线|发布)/i.test(name)) return true
  return /(^|[\s_\-/])(deploy|publish|ship)(s)?([\s_\-/]|$)/i.test(name)
}

/** Trees that are never the repository's own CI: vendored code, test fixtures, samples. */
const NESTED_WORKFLOW_SKIP = new Set([
  'vendor',
  'deps',
  'third_party',
  'third-party',
  'external',
  '_vendor',
  'bower_components',
  'test',
  'tests',
  '__tests__',
  'spec',
  'specs',
  'unit-tests',
  'unittests',
  'testdata',
  'fixtures',
  '__fixtures__',
  'examples',
  'samples',
  'demo',
  'demos',
  'docs',
  'node_modules',
])

/**
 * Every `.github/workflows` directory below the root that would never trigger,
 * skipping embedded repositories (each is its own root) and ignored trees.
 */
export function nestedWorkflowDirs(root, { skip = [], maxDepth = 3 } = {}) {
  const skipped = new Set(skip)
  const out = []
  const walk = (dir, depth) => {
    if (depth > maxDepth) return
    for (const entry of listEntries(dir)) {
      if (!entry.isDirectory()) continue
      if (entry.name === '.git' || NESTED_WORKFLOW_SKIP.has(entry.name)) continue
      if (depth === 0 && skipped.has(entry.name)) continue
      const child = join(dir, entry.name)
      if (entry.name === '.github') {
        // The root repository's own workflows are legal; only deeper ones are not.
        if (depth > 0 && isDir(join(child, 'workflows'))) out.push(child)
        continue
      }
      walk(child, depth + 1)
    }
  }
  walk(root, 0)
  return out
}

export function projectRootMarkers(root) {
  return {
    hasDocs: isDir(join(root, 'docs')),
    hasAgents: existsSync(join(root, 'AGENTS.md')),
    hasReadme: rootReadme(root) !== null,
    hasGitignore: existsSync(join(root, '.gitignore')),
  }
}

export function label(root) {
  return basename(resolve(root)) || relPosix(process.cwd(), root)
}

export { utf8, sep }
