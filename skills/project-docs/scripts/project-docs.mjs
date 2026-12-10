#!/usr/bin/env node
import { copyFileSync, renameSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import {
  assertInside,
  exists,
  ensureDir,
  isDir,
  isFile,
  iso,
  isAbsolutePath,
  listEntries,
  listFiles,
  loadJson,
  normalizeMarkdown,
  parseArgs,
  readText,
  redact,
  relPosix,
  renderTable,
  sameBytes,
  saveJson,
  sha256,
  stamp,
  toPosix,
  writeText,
} from './lib/common.mjs'
import {
  agentsTemplate,
  classify,
  docMapMissingEntries,
  DOC_MAP_MARKER,
  duplicateHeadings,
  findSection,
  findSectionByHeading,
  insertSection,
  isGeneratedDocMapSection,
  mergeIndex,
  NOTE_EXCLUDED,
  noteFiles,
  readLayout,
  readmeTemplate,
  renderDocMap,
  renderSubprojects,
  renderTimeline,
  replaceSectionBody,
  resolveDocDirs,
  scratchTemplate,
  SECTION_NAMES,
  suggestDocDir,
  timelinePath,
} from './lib/docs.mjs'
import { affectedReferences, brokenLinks } from './lib/links.mjs'
import {
  detectRoot,
  gitState,
  ignoreCoverage,
  isDeployWorkflow,
  listWorkflows,
  nestedWorkflowDirs,
  projectRootMarkers,
  readGitignore,
  rootReadme,
  trackedFiles,
} from './lib/project.mjs'

const BOOLEAN_FLAGS = [
  'apply',
  'no-docs',
  'no-links',
  'links-all',
  'force-index',
  'force-section',
  'strict',
  'tracked',
  'from-children',
  'json',
  'allow-dirty',
  'new-repo',
  'scratch',
  'help',
]

function usage() {
  return `project-docs — 项目文档骨架

  node scripts/project-docs.mjs check <dir> [--strict] [--tracked] [--no-links] [--links-all] [--section "<标题>"] [--new-repo|--scratch] [--json]
  node scripts/project-docs.mjs scaffold <dir> [--apply] [--no-docs] [--section "<标题>"] [--force-section] [--force-index] [--new-repo|--scratch] [--json]
  node scripts/project-docs.mjs inventory <dir> [--new-repo|--scratch] [--json]
  node scripts/project-docs.mjs apply <dir> --plan <file> [--apply] [--allow-dirty] [--json]
  node scripts/project-docs.mjs extract <dir> [--from-children] [--apply] [--min N] [--json]
  node scripts/project-docs.mjs index <dir> [--apply] [--force-index] [--json]

根类型：repo / docs-repo / workspace / repo-pending（无 .git 但属在建项目）/ scratch（素材目录）
会话里用户刚说要新建仓库时传 --new-repo；素材目录被误判时传 --scratch。
布局偏差写 docs/.docs-layout.json（roles / skip / extra），缺失时按默认骨架。
check 默认校验相对链接；--no-links 跳过。docs/README.md 只在 project-docs:index 标记块内生成。

所有写操作默认 dry-run；技能从不执行任何 git 写命令。`
}

let JSON_MODE = false

/** Human-readable output: silenced under --json so stdout stays parseable. */
function out(line = '') {
  if (JSON_MODE) return
  process.stdout.write(line + '\n')
}

/** Machine-readable output: always printed. */
function emit(text) {
  process.stdout.write(text + '\n')
}

/** Fatal usage/refusal messages go to stderr and never pollute --json stdout. */
function fail(line) {
  process.stderr.write(line + '\n')
}

function sectionEqual(current, expected) {
  const normalize = (text) => text.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim()
  return normalize(current) === normalize(expected)
}

function locateSection(text, args) {
  return args.section ? findSectionByHeading(text, String(args.section)) : findSection(text, SECTION_NAMES)
}

// ---------------------------------------------------------------------------
// check
// ---------------------------------------------------------------------------

function checkCommand(project, args) {
  const issues = []
  const push = (level, code, message) => issues.push({ level, code, message })
  const markers = projectRootMarkers(project.root)
  const layout = readLayout(project.root)
  const layoutInvalid = layout.status === 'invalid'
  for (const error of layout.errors) push('error', 'layout-invalid', error)

  if (project.type === 'scratch') {
    push('info', 'scratch-root', `按素材/临时目录处理（${project.reason}）；若这是要建仓的新项目，加 --new-repo`)
  }
  if (project.type === 'repo-pending') {
    push('info', 'repo-pending', `按待建仓项目处理（${project.reason}）；尚未 git init 是预期状态`)
  }
  if (!markers.hasAgents) push('error', 'missing-agents-md', '缺少根 AGENTS.md')
  if (!markers.hasDocs) push('error', 'missing-docs', '缺少 docs/ 目录')
  if (
    (project.type === 'repo' || project.type === 'docs-repo' || project.type === 'repo-pending') &&
    !markers.hasReadme
  ) {
    push('warning', 'missing-readme', '缺少 README.md')
  }

  if (markers.hasDocs) {
    if (!layoutInvalid) {
      const missingDirs = resolveDocDirs(project.root).entries.filter((dir) => !isDir(join(project.root, 'docs', dir.name)))
      for (const dir of missingDirs) push('warning', 'missing-doc-dir', `缺少 docs/${dir.name}/`)
      if (layout.status === 'none' && missingDirs.length >= 2) {
        push('info', 'layout-hint', '目录名与默认骨架不同？写 docs/.docs-layout.json 声明 roles / skip / extra，可消除这类缺目录提示。')
      }
      if (!exists(join(project.root, 'docs', 'README.md'))) push('warning', 'missing-doc-index', '缺少 docs/README.md，运行 index --apply')
    }
  }

  const rootMarkdown = listFiles(project.root).filter((file) => file.name.endsWith('.md'))
  for (const file of rootMarkdown) {
    const result = classify(project.root, file.path)
    if (result.action !== 'keep-root') push('warning', 'root-markdown', `根目录多余 Markdown：${file.name}（建议 ${result.action}）`)
  }

  if (markers.hasAgents) {
    const text = readText(join(project.root, 'AGENTS.md')) ?? ''
    if (!layoutInvalid) {
      const found = locateSection(text, args)
      if (found.status === 'none') {
        if (args.section) push('error', 'section-not-found', `AGENTS.md 没有标题为“${args.section}”的一节`)
        else push(args.strict ? 'error' : 'warning', 'missing-doc-map', 'AGENTS.md 没有“文档地图”一节')
      } else if (found.status === 'many') {
        push('error', 'ambiguous-doc-map', `AGENTS.md 有多节候选：${found.headings.join('、')}，用 --section 指定`)
      } else {
        const expected = renderDocMap(project.root)
        if (found.section.text.includes(DOC_MAP_MARKER)) {
          const missing = docMapMissingEntries(found.section.text, project.root)
          if (missing.length) {
            push(args.strict ? 'error' : 'warning', 'doc-map-missing-dir', `手写文档地图未列出目录：${missing.join('、')}`)
          }
        } else if (!sectionEqual(found.section.text, `## ${found.section.heading}\n\n${expected}`)) {
          if (isGeneratedDocMapSection(found.section.text) || args.section) {
            push(args.strict ? 'error' : 'warning', 'doc-map-drift', 'AGENTS.md 的文档地图与 docs/ 实际结构不一致')
          } else {
            push(
              'info',
              'doc-map-handwritten',
              `AGENTS.md 的“${found.section.heading}”一节看起来是手写的文档说明，不做逐字比对；要纳入管理就在该节放 ${DOC_MAP_MARKER}`,
            )
          }
        }
      }
    }
    if (!/^##\s+(子项目|subprojects?)/im.test(text) && (project.type === 'docs-repo' || project.type === 'workspace')) {
      push('warning', 'missing-subprojects', '含内嵌仓库但 AGENTS.md 没有“子项目”一节')
    }
    const duplicates = duplicateHeadings(text)
    if (duplicates.length) {
      push(args.strict ? 'error' : 'warning', 'duplicate-heading', `AGENTS.md 有重复的二级标题：${duplicates.join('、')}`)
    }
  }

  if (!layout.skip.includes('notes')) {
    checkTimeline(project, args, push)
  } else {
    const level = args.strict ? 'error' : 'warning'
    if (exists(timelinePath(project.root))) {
      push(level, 'timeline-orphaned', '布局声明跳过了 notes，但 docs/notes/timeline.md 仍存在；删掉它或去掉 skip')
    }
    const notesDir = join(project.root, 'docs', 'notes')
    if (isDir(notesDir)) {
      const stray = listFiles(notesDir, { recursive: true, maxDepth: 2 }).filter(
        (file) => file.name.endsWith('.md') && !NOTE_EXCLUDED.has(file.name.toLowerCase()),
      )
      if (stray.length) push(level, 'notes-skipped-but-present', `布局跳过 notes，但 docs/notes/ 里还有 ${stray.length} 篇 Markdown；删掉或去掉 skip`)
    }
  }
  if (!args['no-links']) checkLinks(project, args, push)

  if (project.type === 'docs-repo' || project.type === 'workspace') {
    const coverage = ignoreCoverage(project.root, project.embedded)
    for (const name of coverage.uncovered) push('error', 'gitignore-uncovered', `.gitignore 未覆盖内嵌仓库：${name}/`)
    if (!markers.hasGitignore) push('error', 'missing-gitignore', '含内嵌仓库但缺少 .gitignore')
  }

  if (args.tracked) {
    if (project.type !== 'docs-repo') {
      push('info', 'tracked-skip', '--tracked 只用于文档仓（根目录只应跟踪文档）；当前根类型不是 docs-repo，跳过')
    } else {
      const tracked = trackedFiles(project.root)
      if (tracked === null) {
        push('info', 'no-git', '不是 git 仓库或 git 不可用，跳过 --tracked 检查')
      } else {
        const leaks = tracked.filter((file) => !isTrackedAllowed(file))
        if (leaks.length > 3) {
          push(
            'error',
            'tracked-leak',
            `文档仓不应跟踪 ${leaks.length} 个文件（例如 ${leaks.slice(0, 3).join('、')} …）；文档仓只跟踪 docs/ 与准入根文件`,
          )
        } else {
          for (const file of leaks) push('error', 'tracked-leak', `文档仓不应跟踪：${file}`)
        }
      }
    }
  }

  const nestedWorkflows = nestedWorkflowDirs(project.root, { skip: project.embedded.map((repo) => repo.name) })
  if (nestedWorkflows.length) {
    const shown = nestedWorkflows.slice(0, 3).map((dir) => relPosix(project.root, dir)).join('、')
    const suffix =
      nestedWorkflows.length > 3
        ? ` 等 ${nestedWorkflows.length} 处（测试夹具与拆分包源里很常见；拆分包在被 git split 出去后才会成为根 workflow）`
        : ''
    push(args.strict ? 'error' : 'warning', 'nested-workflow', `非根目录的 workflow 永不触发：${shown}${suffix}`)
  }

  // Deploy checks are part of the adopted docs contract: they only make sense
  // once docs/deploy/ exists (after scaffold) or for a docs repo with children.
  const deployDocsPresent = isDir(join(project.root, 'docs', 'deploy'))
  const deployChecks = project.type === 'docs-repo' || project.type === 'workspace' || deployDocsPresent
  if (deployChecks) {
    checkWorkflows(project, push)
    if (!layout.skip.includes('deploy')) checkDeployDocs(project, push)
  }

  const todo = join(project.root, 'docs', '.extract-todo.md')
  if (exists(todo)) {
    const body = (readText(todo) ?? '').split('\n').filter((line) => line.startsWith('- ')).length
    if (body > 0) push('warning', 'pending-extract', `docs/.extract-todo.md 还有 ${body} 条待蒸馏`)
  }

  return finishCheck(project, issues, args)
}

function isTrackedAllowed(file) {
  const posix = toPosix(file)
  if (/^(AGENTS\.md|README\.md|LICENSE|CONTRIBUTING[^/]*|CHANGELOG[^/]*|\.gitignore|\.gitattributes)$/i.test(posix)) return true
  if (posix.startsWith('docs/')) return true
  if (posix.startsWith('.github/')) return true
  return false
}

/**
 * The timeline is a view over docs/notes/ frontmatter: every note needs a usable
 * `date`, and timeline.md must match what those notes currently say.
 */
function checkTimeline(project, args, push) {
  const notesDir = join(project.root, 'docs', 'notes')
  if (!isDir(notesDir)) return
  const notes = noteFiles(project.root)
  const level = args.strict ? 'error' : 'warning'

  for (const note of notes) {
    if (!note.date) {
      push(level, 'note-missing-date', `note 缺 date frontmatter：docs/${note.rel}`)
      continue
    }
    if (note.date !== 'unknown' && !/^\d{4}-\d{2}-\d{2}(\.\.\d{4}-\d{2}-\d{2})?$/.test(note.date)) {
      push(level, 'note-bad-date', `note 的 date 格式不对（要 YYYY-MM-DD 或 YYYY-MM-DD..YYYY-MM-DD）：docs/${note.rel}`)
    }
  }

  if (notes.length === 0) return
  const tlPath = timelinePath(project.root)
  if (!exists(tlPath)) {
    push('warning', 'missing-timeline', '缺少 docs/notes/timeline.md，运行 index --apply')
    return
  }
  if ((readText(tlPath) ?? '') !== renderTimeline(project.root)) {
    push(level, 'timeline-drift', '时间线与 note 的 date 不一致，运行 index --apply')
  }
}

const LINK_SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'build',
  'target',
  'vendor',
  '_vendor',
  'deps',
  'third_party',
  'third-party',
  'external',
  'bower_components',
  'coverage',
  'out',
  'bin',
  'obj',
  '.venv',
  'venv',
  '__pycache__',
])

/**
 * Root Markdown, docs/ (minus archive), and every subdirectory README — the
 * places that commonly link back into docs. `all` widens it to every Markdown
 * file. Hidden trees, build output and embedded repositories are never scanned.
 */
function markdownFilesForLinks(root, { all = false, embedded = [] } = {}) {
  const files = []
  const seen = new Set()
  const add = (path) => {
    const rel = relPosix(root, path)
    if (rel.split('/').some((part) => part.startsWith('.'))) return
    if (rel.startsWith('docs/archive/')) return
    if (seen.has(rel)) return
    seen.add(rel)
    files.push({ path, rel })
  }
  for (const file of listFiles(root)) if (file.name.endsWith('.md')) add(file.path)
  const docsDir = join(root, 'docs')
  if (isDir(docsDir)) {
    for (const file of listFiles(docsDir, { recursive: true, maxDepth: 5 })) {
      if (file.name.endsWith('.md')) add(file.path)
    }
  }
  const walk = (dir, depth) => {
    for (const entry of listEntries(dir)) {
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.') || LINK_SKIP_DIRS.has(entry.name)) continue
        if (depth === 0 && embedded.includes(entry.name)) continue
        if (depth === 0 && entry.name === 'docs' && !all) continue
        walk(join(dir, entry.name), depth + 1)
      } else if (entry.name.endsWith('.md')) {
        if (all || entry.name.toLowerCase() === 'readme.md') add(join(dir, entry.name))
      }
    }
  }
  walk(root, 0)
  return files
}

/** Relative links are exactly what a docs reorganization breaks, so lint them by default. */
function checkLinks(project, args, push) {
  const files = markdownFilesForLinks(project.root, {
    all: Boolean(args['links-all']),
    embedded: project.embedded.map((repo) => repo.name),
  })
  for (const link of brokenLinks(files)) {
    push(args.strict ? 'error' : 'warning', 'broken-link', `${link.file.rel}:${link.line} 相对链接不存在：${link.raw}`)
  }
}

function checkWorkflows(project, push) {
  const workspaces = []
  if (isDir(join(project.root, '.github', 'workflows'))) workspaces.push({ label: basename(project.root), dir: project.root })
  for (const repo of project.embedded) workspaces.push({ label: repo.name, dir: repo.dir })
  const manualRuns = []

  for (const workspace of workspaces) {
    for (const workflow of listWorkflows(workspace.dir)) {
      if (!isDeployWorkflow(workflow)) continue
      const at = workspace.dir === project.root ? workflow.rel : `${workspace.label}/${workflow.rel}`
      const otherTriggers = workflow.triggers.filter((trigger) => trigger !== 'push')
      if (!workflow.hasPush && otherTriggers.length === 0) {
        push('warning', 'deploy-no-trigger', `${at} 看不出触发方式（没有 push / workflow_dispatch / release / schedule），检查 on: 是否写对`)
        continue
      }
      if (!workflow.hasPush) {
        // Manual / scheduled / release-triggered deploys are a valid strategy.
        manualRuns.push({ at, triggers: otherTriggers.join('/') })
        continue
      }
      // `paths` only filters branch pushes; a tag-only push ignores it.
      if (workflow.hasTags && workflow.branches.length === 0) continue
      if (workflow.paths.length === 0) {
        push('warning', 'deploy-no-paths', `${at} 没有 on.push.paths：任何改动都会触发部署`)
        continue
      }
      for (const pattern of workflow.paths) {
        if (/^!/.test(pattern) || pattern.includes('*')) continue
        const probe = pattern.replace(/\/+$/, '')
        if (!probe) continue
        if (!exists(join(workspace.dir, probe))) {
          push('error', 'deploy-path-missing', `${at} 的 paths 指向不存在的路径：${pattern}`)
        }
      }
    }
  }

  if (manualRuns.length > 3) {
    const examples = manualRuns.slice(0, 3).map((run) => run.at).join('、')
    push(
      'info',
      'deploy-manual-trigger',
      `${manualRuns.length} 个部署类 workflow 由手动/定时/release 触发，不随 push 自动部署（例如 ${examples} …）；确认是预期即可`,
    )
  } else {
    for (const run of manualRuns) {
      push('info', 'deploy-manual-trigger', `${run.at} 由 ${run.triggers} 触发，不随 push 自动部署；确认是预期即可`)
    }
  }
}

function checkDeployDocs(project, push) {
  const deployDir = join(project.root, 'docs', 'deploy')
  const docs = isDir(deployDir) ? listFiles(deployDir).filter((file) => file.name.endsWith('.md')) : []
  const docStems = docs.map((file) => file.name.replace(/\.md$/, '').toLowerCase())
  const docText = docs.map((file) => (readText(file.path) ?? '').toLowerCase()).join('\n')

  for (const doc of docs) {
    const text = readText(doc.path) ?? ''
    if (!/触发|trigger|on\.push|on push|paths:/i.test(text)) {
      push('warning', 'deploy-doc-no-trigger', `docs/deploy/${doc.name} 没有写触发条件`)
    }
  }

  const targets = []
  for (const workflow of listWorkflows(project.root)) {
    if (isDeployWorkflow(workflow)) targets.push({ label: basename(project.root), name: workflow.name.replace(/\.ya?ml$/i, ''), dir: project.root })
  }
  for (const repo of project.embedded) {
    for (const workflow of listWorkflows(repo.dir)) {
      if (isDeployWorkflow(workflow)) targets.push({ label: repo.name, name: workflow.name.replace(/\.ya?ml$/i, ''), dir: repo.dir })
    }
  }

  const missing = []
  for (const target of targets) {
    const byRepo = docStems.includes(target.label.toLowerCase())
    const byWorkflow = docStems.includes(target.name.toLowerCase())
    const mentioned = docText.includes(target.label.toLowerCase())
    if (!byRepo && !byWorkflow && !mentioned) missing.push(target)
  }
  if (missing.length > 3) {
    // Monorepos with dozens of deploy workflows should get one actionable item,
    // not thirty near-identical warnings.
    const examples = missing.slice(0, 3).map((target) => target.name).join('、')
    push(
      'warning',
      'deploy-doc-missing',
      `${missing.length} 个部署类 workflow 在 docs/deploy/ 没有对应文档（例如 ${examples} …）；逐个补 docs/deploy/<目标>.md，或在 .docs-layout.json 里 skip deploy`,
    )
  } else {
    for (const target of missing) {
      push('warning', 'deploy-doc-missing', `${target.label} 有部署 workflow（${target.name}）但 docs/deploy/ 无对应文档`)
    }
  }
}

function finishCheck(project, issues, args) {
  const errors = issues.filter((issue) => issue.level === 'error')
  const warnings = issues.filter((issue) => issue.level === 'warning')
  if (args.json) {
    emit(
      JSON.stringify(
        { root: project.root, type: project.type, reason: project.reason, embedded: project.embedded.map((r) => r.name), issues },
        null,
        2,
      ),
    )
  } else {
    out(`\n${project.root}  [${project.type}]${project.embedded.length ? `  内嵌仓库 ${project.embedded.length} 个` : ''}\n`)
    out(`  判定：${project.reason}\n`)
    if (issues.length === 0) {
      out('  结构完整，没有发现问题。')
    } else {
      const rows = issues.map((issue) => [issue.level.toUpperCase(), issue.code, issue.message])
      out(renderTable(['级别', '代码', '说明'], rows))
    }
    out(`\n合计：error ${errors.length}，warning ${warnings.length}`)
  }
  return errors.length > 0 ? 1 : 0
}

// ---------------------------------------------------------------------------
// scaffold
// ---------------------------------------------------------------------------

function scaffoldCommand(project, args) {
  const layout = readLayout(project.root)
  if (layout.status === 'invalid') {
    fail('拒绝执行：布局声明无效，未做任何改动。')
    for (const error of layout.errors) fail(`  - ${error}`)
    fail('先修 docs/.docs-layout.json，或删掉它回到默认骨架。')
    return 2
  }
  const actions = []
  const withDocs = !args['no-docs']
  const target = project.type

  if (withDocs) {
    for (const dir of resolveDocDirs(project.root).entries) {
      const path = join(project.root, 'docs', dir.name)
      if (!isDir(path)) actions.push({ kind: 'mkdir', path, detail: `docs/${dir.name}/` })
    }
    const indexPath = join(project.root, 'docs', 'README.md')
    const index = mergeIndex(readText(indexPath), project.root)
    if (index.status === 'create') {
      actions.push({ kind: 'write', path: indexPath, content: index.content, detail: 'docs/README.md（索引）' })
    } else if (index.status === 'update' || index.status === 'upgrade') {
      const detail = index.status === 'upgrade' ? 'docs/README.md（升级为标记块索引）' : 'docs/README.md（刷新索引块）'
      actions.push({ kind: 'write', path: indexPath, content: index.content, detail })
    } else if (index.status === 'unmarked') {
      if (args['force-index']) {
        actions.push({ kind: 'write', path: indexPath, content: index.content, detail: 'docs/README.md（--force-index 覆盖）' })
      } else {
        actions.push({ kind: 'skip', path: indexPath, detail: 'docs/README.md 是手写的，跳过（加 --force-index 接管）' })
      }
    }

    if (!layout.skip.includes('notes')) {
      const tlPath = timelinePath(project.root)
      const tlRendered = renderTimeline(project.root)
      if (!exists(tlPath)) actions.push({ kind: 'write', path: tlPath, content: tlRendered, detail: 'docs/notes/timeline.md（时间线视图）' })
      else if ((readText(tlPath) ?? '') !== tlRendered) actions.push({ kind: 'write', path: tlPath, content: tlRendered, detail: 'docs/notes/timeline.md（刷新时间线）' })
    }
  }

  const agentsPath = join(project.root, 'AGENTS.md')
  const agentsText = readText(agentsPath)
  const templateArgs = { name: basename(project.root), type: target, embedded: project.embedded, root: project.root }
  if (agentsText === undefined) {
    const template = target === 'scratch' ? scratchTemplate(templateArgs) : agentsTemplate(templateArgs)
    actions.push({ kind: 'write', path: agentsPath, content: template, detail: 'AGENTS.md（新建）' })
  } else {
    const expected = renderDocMap(project.root)
    const found = locateSection(agentsText, args)
    if (args.section && found.status === 'none') {
      fail(`拒绝执行：AGENTS.md 找不到标题为“${args.section}”的一节。`)
      return 2
    }
    if (found.status === 'many') {
      fail(`拒绝执行：AGENTS.md 有多个候选节（${found.headings.join('、')}），请用 --section "<标题>" 指定。`)
      return 2
    }
    let next = agentsText
    const notes = []
    if (found.status === 'none') {
      next = insertSection(next, '文档地图', expected)
      notes.push('插入文档地图一节')
    } else {
      const ours = isGeneratedDocMapSection(found.section.text)
      const marked = found.section.text.includes(DOC_MAP_MARKER)
      const identical = sectionEqual(found.section.text, `## ${found.section.heading}\n\n${expected}`)
      if (!identical && !ours && !marked && !args['force-section']) {
        // A repo's own "Documentation" section is not ours to rewrite: leave
        // AGENTS.md alone, still scaffold docs/, and let the user opt in.
        if (args.section) {
          fail(`拒绝执行：AGENTS.md 的“${found.section.heading}”一节不是本技能生成的格式。确认要覆盖请加 --force-section。`)
          return 2
        }
        actions.push({
          kind: 'skip',
          path: agentsPath,
          detail: `AGENTS.md 的“${found.section.heading}”一节是手写文档说明，跳过（要接管加 --force-section）`,
        })
      } else if (!identical && marked && !args['force-section']) {
        actions.push({ kind: 'skip', path: agentsPath, detail: `AGENTS.md 的“${found.section.heading}”带手写标记，跳过（--force-section 才覆盖）` })
      } else if (!identical) {
        next = replaceSectionBody(next, found.section, expected)
        notes.push(`重写“${found.section.heading}”一节`)
      }
    }
    if ((target === 'docs-repo' || target === 'workspace') && !/^##\s+(子项目|subprojects?)/im.test(next)) {
      next = insertSection(next, '子项目', renderSubprojects(project.embedded))
      notes.push('插入子项目一节')
    }
    if (next !== agentsText) {
      actions.push({ kind: 'write', path: agentsPath, content: next, detail: `AGENTS.md（${notes.join('；')}）` })
    }
  }

  const readmePath = join(project.root, 'README.md')
  if ((target === 'repo' || target === 'docs-repo' || target === 'repo-pending') && !exists(readmePath) && !rootReadme(project.root)) {
    actions.push({ kind: 'write', path: readmePath, content: readmeTemplate(templateArgs), detail: 'README.md（骨架）' })
  }

  const wantedIgnores = []
  let ignoreReason = ''
  if (target === 'docs-repo' || target === 'workspace') {
    wantedIgnores.push(...project.embedded.map((repo) => `${repo.name}/`), 'node_modules/', 'dist/', 'build/', '.workbuddy/', '.dsh/')
    ignoreReason = '内嵌仓库与产物不进文档仓'
  } else if (target === 'repo-pending') {
    wantedIgnores.push('node_modules/', 'dist/', 'build/', 'tmp/', '.workbuddy/', '.dsh/')
    ignoreReason = '构建产物与私有目录'
  }
  if (wantedIgnores.length) {
    const lines = readGitignore(project.root) ?? []
    const missing = wantedIgnores.filter((pattern) => !lines.includes(pattern) && !lines.includes(pattern.replace(/\/$/, '')))
    if (missing.length) {
      const current = readText(join(project.root, '.gitignore')) ?? ''
      const next = `${current.replace(/\s*$/, '')}${current.trim() ? '\n\n' : ''}# project-docs：${ignoreReason}\n${missing.join('\n')}\n`
      actions.push({ kind: 'write', path: join(project.root, '.gitignore'), content: next, detail: `.gitignore（补 ${missing.length} 条）` })
    }
  }

  reportActions(project, actions, args, 'scaffold')
  if (actions.length === 0) return 0
  const pending = actions.filter((action) => action.kind !== 'skip')
  if (pending.length === 0) {
    if (args.apply) out('\n没有需要写入的改动（跳过项见上表）。')
    return 0
  }
  if (!args.apply) {
    out('\n这是 dry-run。确认后加 --apply。')
    return 0
  }
  for (const action of pending) {
    if (action.kind === 'mkdir') ensureDir(action.path)
    else if (action.kind === 'write') writeText(action.path, action.content)
  }
  out('\n已写入。下一步：node scripts/project-docs.mjs check <dir>')

  if (target === 'workspace') printDocsRepoHint(project)
  else if (target === 'repo-pending') printNewRepoHint(project)
  return 0
}

function printNewRepoHint(project) {
  const staged = ['AGENTS.md']
  const readme = rootReadme(project.root)
  if (readme) staged.push(readme)
  if (exists(join(project.root, '.gitignore'))) staged.push('.gitignore')
  out('\n这是待建仓的新项目。建仓由你执行（技能不跑 git 写命令）：')
  out(`  cd ${project.root}`)
  out('  git init')
  out(`  git add ${staged.join(' ')} docs`)
  out('  git commit -m "chore: 初始化项目文档骨架"')
  out('  # 需要远端时再：git remote add origin <URL> && git push -u origin main')
}

function printDocsRepoHint(project) {
  const hasReadme = rootReadme(project.root)
  out('\n把这里变成文档仓（由你执行，技能不跑 git 写命令）：')
  out(`  cd ${project.root}`)
  out('  git init')
  out(`  git add AGENTS.md${hasReadme ? ' README.md' : ''} .gitignore docs`)
  out('  git commit -m "docs: 建立项目文档骨架"')
  out('  git remote add origin <你的文档仓 URL>')
  out('  git push -u origin main')
  out('（子仓库目录已在 .gitignore 中，不会进入文档仓。）')
}

function reportActions(project, actions, args, name) {
  if (args.json) {
    emit(
      JSON.stringify(
        {
          command: name,
          root: project.root,
          type: project.type,
          reason: project.reason,
          applied: Boolean(args.apply),
          actions: actions.map((a) => ({ kind: a.kind, path: relPosix(project.root, a.path), detail: a.detail })),
        },
        null,
        2,
      ),
    )
    return
  }
  out(`\n${project.root}  [${project.type}]  待执行 ${actions.length} 项${args.apply ? '（--apply）' : '（dry-run）'}\n`)
  out(`  判定：${project.reason}${project.type === 'repo-pending' ? '（若这是素材目录，加 --scratch 纠正）' : ''}\n`)
  if (actions.length === 0) {
    out('  已经是目标状态，无需改动。')
    return
  }
  out(renderTable(['动作', '路径', '说明'], actions.map((a) => [a.kind, relPosix(project.root, a.path), a.detail])))
}

// ---------------------------------------------------------------------------
// inventory
// ---------------------------------------------------------------------------

function inventoryCommand(project, args) {
  const rows = []
  const seen = new Set()
  const consider = (file) => {
    const rel = relPosix(project.root, file)
    if (seen.has(rel)) return
    seen.add(rel)
    const result = classify(project.root, file)
    rows.push({ path: rel, ...result })
  }

  for (const file of listFiles(project.root)) consider(file.path)
  const embeddedPrefixes = project.embedded.map((repo) => `${repo.name}/`)
  for (const file of listFiles(project.root, { recursive: true, maxDepth: 3 })) {
    if (!file.name.endsWith('.md')) continue
    if (file.path.includes(`${join(project.root, 'docs')}`)) continue
    if (file.path.includes(`${join(project.root, '.workbuddy')}`) || file.path.includes(`${join(project.root, '.dsh')}`)) continue
    const rel = relPosix(project.root, file.path)
    if (rel.split('/').some((part) => part === 'node_modules' || part === '.git')) continue
    // Embedded repositories are separate projects: only their private memory is in scope.
    if (embeddedPrefixes.some((prefix) => rel.startsWith(prefix))) continue
    consider(file.path)
  }

  const memory = collectMemorySources(project, { fromChildren: true })
  for (const source of memory) {
    const rel = relPosix(project.root, source.path)
    if (seen.has(rel)) continue
    seen.add(rel)
    rows.push({ path: rel, action: 'extract', reason: source.scope === 'root' ? '根目录私有记忆' : `${source.scope} 的私有记忆` })
  }

  for (const repo of project.embedded) {
    for (const workflow of listWorkflows(repo.dir)) {
      const rel = relPosix(project.root, workflow.file)
      if (seen.has(rel)) continue
      seen.add(rel)
      rows.push({ path: rel, action: 'leave', reason: `部署 workflow（${workflow.name}）` })
    }
  }

  if (args.json) {
    emit(
      JSON.stringify(
        { root: project.root, type: project.type, reason: project.reason, embedded: project.embedded.map((r) => r.name), candidates: rows },
        null,
        2,
      ),
    )
    return 0
  }

  out(`\n${project.root}  [${project.type}]  候选 ${rows.length} 项\n`)
  out(`  判定：${project.reason}\n`)
  const table = rows
    .slice()
    .sort((a, b) => a.path.localeCompare(b.path))
    .map((row) => [row.action, row.confidence ? row.confidence.toFixed(1) : '', row.path, row.reason ?? ''])
  out(renderTable(['建议', '置信', '路径', '依据'], table))
  out('\n把这些结论写进 docs/.migration-plan.json，再跑 apply。判断不了的一律标 needs-review，不要猜。')
  return 0
}

// ---------------------------------------------------------------------------
// apply
// ---------------------------------------------------------------------------

function applyCommand(project, args) {
  // `--plan docs/.migration-plan.json` is naturally read as "inside the project",
  // but a path relative to the current directory must keep working too: try both.
  let planCandidates
  if (args.plan) {
    const given = String(args.plan)
    planCandidates = isAbsolutePath(given) ? [resolve(given)] : [resolve(given), resolve(project.root, given)]
  } else {
    planCandidates = [join(project.root, 'docs', '.migration-plan.json')]
  }
  const planPath = planCandidates.find((candidate) => exists(candidate)) ?? planCandidates[0]
  if (!exists(planPath)) {
    fail(`找不到计划文件：${planPath}`)
    if (planCandidates.length > 1) for (const candidate of planCandidates.slice(1)) fail(`  也尝试过：${candidate}`)
    fail('先跑 inventory，把结论写成 plan 再执行。')
    return 2
  }
  const plan = loadJson(planPath, [])
  if (!Array.isArray(plan) || plan.length === 0) {
    fail('计划为空。')
    return 2
  }

  const errors = []
  const targets = new Set()
  const sources = new Set()
  const normalized = plan.map((item, index) => {
    const from = assertInsideSafe(project.root, item.from, errors, index, 'from')
    const to = item.to ? assertInsideSafe(project.root, item.to, errors, index, 'to') : null
    if (!from || !exists(from)) errors.push(`#${index} from 不存在：${item.from}`)
    else if (!isFile(from)) errors.push(`#${index} from 不是文件：${item.from}`)
    if (from) {
      if (sources.has(from)) errors.push(`#${index} from 重复：${item.from}`)
      sources.add(from)
    }
    if (to && exists(to)) errors.push(`#${index} to 已存在：${item.to}`)
    if (to) {
      if (targets.has(to)) errors.push(`#${index} 目标重复：${item.to}`)
      targets.add(to)
    }
    if (!['move', 'copy', 'archive'].includes(item.action)) errors.push(`#${index} 未知动作：${item.action}`)
    if (item.action === 'move' && !to) errors.push(`#${index} move 必须指定 to`)
    if (item.action === 'copy' && !to) errors.push(`#${index} copy 必须指定 to`)
    if (item.action === 'archive' && to) errors.push(`#${index} archive 不能指定 to（源文件进 docs/archive/）`)
    return { index, action: item.action, from, to, reason: item.reason ?? '' }
  })

  if (errors.length) {
    fail('计划有问题，未执行：')
    for (const error of errors) fail(`  - ${error}`)
    return 1
  }

  const git = gitState(project.root)
  if (args.apply) {
    if (git && git.dirty && !args['allow-dirty']) {
      fail('仓库有未提交改动，先提交或加 --allow-dirty。')
      for (const change of git.changes.slice(0, 10)) fail(`  ${change}`)
      return 1
    }
    if (!git && !args['allow-dirty']) {
      fail('这里没有 git（无法回退），确认后加 --allow-dirty。')
      return 1
    }
  }

  // Links are the first thing a reorganization breaks. Report them (never rewrite):
  // the migration plan is allowed to be wrong about prose, not to silently rot it.
  const remap = new Map(normalized.filter((item) => item.to).map((item) => [item.from, item.to]))
  const fileMoves = normalized.filter((item) => item.to)
  const targetMoves = normalized.filter((item) => item.action !== 'copy')
  const linkFiles = markdownFilesForLinks(project.root, { all: true, embedded: project.embedded.map((repo) => repo.name) })
  const references = affectedReferences(linkFiles, { fileMoves, targetMoves })
    .map((reference) => ({
      file: relPosix(project.root, remap.get(reference.file.path) ?? reference.file.path),
      line: reference.line,
      target: reference.target,
      from: relPosix(project.root, reference.from),
      to: reference.to ? relPosix(project.root, reference.to) : null,
      expected: reference.expected,
      archived: reference.archived,
    }))
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
  const gitHints = git
    ? targetMoves.filter((item) => item.to).map((item) => `git mv -- "${relPosix(project.root, item.from)}" "${relPosix(project.root, item.to)}"`)
    : []

  const planRows = normalized.map((item) => ({ action: item.action, from: relPosix(project.root, item.from), to: item.to ? relPosix(project.root, item.to) : null }))
  const emitJson = (applied, completed, extra = {}) =>
    emit(
      JSON.stringify(
        { command: 'apply', root: project.root, type: project.type, reason: project.reason, applied, completed, plan: planRows, gitMoveHints: gitHints, references, ...extra },
        null,
        2,
      ),
    )

  out(`\n${project.root}  迁移 ${normalized.length} 项${args.apply ? '（--apply）' : '（dry-run）'}\n`)
  out(renderTable(['动作', '从', '到'], normalized.map((item) => [item.action, relPosix(project.root, item.from), item.to ? relPosix(project.root, item.to) : '（归档）'])))
  if (references.length) {
    out('\n引用待改（apply 只报告，不改链接）：')
    out(
      renderTable(
        ['位置', '引用', '应改为'],
        references.map((reference) => [`${reference.file}:${reference.line}`, reference.target, reference.expected ?? '（已归档，人工处理）']),
      ),
    )
  }
  if (gitHints.length) {
    out('\n如需保留 git 历史，别用 apply 搬这些文件，改手工执行（二者择一）：')
    for (const hint of gitHints) out(`  ${hint}`)
  }

  if (!args.apply) {
    out('\n这是 dry-run。确认后加 --apply。')
    if (args.json) emitJson(false, 0)
    return 0
  }

  const migrationStamp = stamp()
  const archiveDir = join(project.root, 'docs', 'archive', `.migrated-${migrationStamp}`)
  const logPath = join(project.root, 'docs', '.migration-log.jsonl')
  const undo = ['# 由 project-docs 生成：逆序还原本次迁移', '$ErrorActionPreference = "Stop"', '']
  const done = []

  try {
    for (const item of normalized) {
      const sourceRel = relPosix(project.root, item.from)
      let archivedTo = null
      if (item.to) {
        ensureDir(dirname(item.to))
        copyFileSync(item.from, item.to)
        if (!sameBytes(item.from, item.to)) throw new Error(`复制校验失败：${sourceRel}`)
      }
      if (item.action !== 'copy') {
        archivedTo = join(archiveDir, sourceRel)
        ensureDir(dirname(archivedTo))
        renameSync(item.from, archivedTo)
      }
      done.push({ ...item, archivedTo, sourceRel })
      const record = { at: iso(), action: item.action, from: sourceRel, to: item.to ? relPosix(project.root, item.to) : null, archivedTo: archivedTo ? relPosix(project.root, archivedTo) : null, reason: item.reason }
      writeText(logPath, (readText(logPath) ?? '') + JSON.stringify(record) + '\n')
    }
    for (const item of done.slice().reverse()) {
      if (item.to) undo.push(`Remove-Item -LiteralPath '${toPosix(item.to)}' -Force -ErrorAction SilentlyContinue`)
      if (item.archivedTo) undo.push(`New-Item -ItemType Directory -Force -Path '${toPosix(dirname(item.from))}' | Out-Null; Move-Item -LiteralPath '${toPosix(item.archivedTo)}' -Destination '${toPosix(item.from)}' -Force`)
      undo.push('')
    }
    writeText(join(project.root, 'docs', '.undo.ps1'), undo.join('\n'))
    writeText(join(project.root, 'docs', '.undo.sh'), renderUndoShell(done))
    saveJson(join(project.root, 'docs', '.migration-refs.json'), {
      version: 1,
      at: iso(),
      moves: planRows,
      references,
    })
  } catch (error) {
    fail(`迁移中断：${error.message}（已完成 ${done.length} 项，未自动回滚）`)
    if (args.json) emitJson(false, done.length, { error: error.message })
    return 1
  }
  out(`\n完成 ${done.length} 项。日志：docs/.migration-log.jsonl，回滚：docs/.undo.ps1 或 docs/.undo.sh。`)
  if (references.length) {
    out(`有 ${references.length} 处相对链接要跟着改，清单：docs/.migration-refs.json`)
    out('改完跑一次 check（默认含链接校验）确认。')
  }
  if (args.json) emitJson(true, done.length)
  return 0
}

function renderUndoShell(done) {
  const quote = (value) => `'${value.replace(/'/g, `'\\''`)}'`
  const lines = ['#!/bin/sh', '# 由 project-docs 生成：逆序还原本次迁移', 'set -eu', '']
  for (const item of done.slice().reverse()) {
    if (item.to) lines.push(`rm -f -- ${quote(toPosix(item.to))}`)
    if (item.archivedTo) {
      lines.push(`mkdir -p -- ${quote(toPosix(dirname(item.from)))}`)
      lines.push(`mv -f -- ${quote(toPosix(item.archivedTo))} ${quote(toPosix(item.from))}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

function assertInsideSafe(root, value, errors, index, field) {
  if (typeof value !== 'string' || !value) {
    errors.push(`#${index} ${field} 缺失`)
    return null
  }
  try {
    return assertInside(root, join(root, value))
  } catch (error) {
    errors.push(`#${index} ${field} 越界：${value}`)
    return null
  }
}

// ---------------------------------------------------------------------------
// extract
// ---------------------------------------------------------------------------

function collectMemorySources(project, { fromChildren }) {
  const sources = []
  const scopes = [{ scope: 'root', dir: project.root }]
  if (fromChildren) for (const repo of project.embedded) scopes.push({ scope: repo.name, dir: repo.dir })
  for (const item of scopes) {
    const memDir = join(item.dir, '.workbuddy', 'memory')
    if (isDir(memDir)) {
      for (const file of listFiles(memDir)) {
        if (file.name.endsWith('.md')) sources.push({ scope: item.scope, path: file.path })
      }
    }
    const single = join(item.dir, '.workbuddy', 'MEMORY.md')
    if (exists(single)) sources.push({ scope: item.scope, path: single })
  }
  return sources
}

function extractCommand(project, args) {
  const min = Number(args.min ?? 80)
  const sources = collectMemorySources(project, { fromChildren: Boolean(args['from-children']) })
  if (sources.length === 0) {
    out('\n没有找到 .workbuddy/memory 内容。若私有记忆在子仓库里，加 --from-children。')
    return 0
  }

  const archiveRoot = join(project.root, 'docs', 'archive', 'workbuddy')
  const statePath = join(project.root, 'docs', '.extract-state.json')
  const state = loadJson(statePath, { version: 1, imported: {} })
  const todoPath = join(project.root, 'docs', '.extract-todo.md')

  const records = []
  for (const source of sources) {
    const raw = readText(source.path) ?? ''
    const text = redact(normalizeMarkdown(raw))
    const hash = sha256(text)
    const rel = relPosix(project.root, source.path)
    if (text.length < min) {
      records.push({ action: 'SKIP', scope: source.scope, origin: rel, note: `小于 ${min} 字符` })
      continue
    }
    if (state.imported[hash]) {
      records.push({ action: 'UNCHANGED', scope: source.scope, origin: rel })
      continue
    }
    const target = join(archiveRoot, source.scope, basename(source.path))
    records.push({ action: 'NEW', scope: source.scope, origin: rel, target: relPosix(project.root, target), hash, text })
    if (!args.apply) continue
    writeText(
      target,
      [
        '<!-- project-docs:extract',
        `origin: ${rel}`,
        `scope: ${source.scope}`,
        `captured: ${iso()}`,
        `sha256: ${hash}`,
        '-->',
        '',
        text,
        '',
      ].join('\n'),
    )
    state.imported[hash] = { origin: rel, scope: source.scope, file: relPosix(project.root, target), at: iso() }
  }

  const fresh = records.filter((record) => record.action === 'NEW')
  if (args.apply && fresh.length) {
    saveJson(statePath, state)
    ensureDir(dirname(todoPath))
    const lines = [
      '# 待蒸馏',
      '',
      '读下面的原文，按 `references/taxonomy.md` 归属后写进 `docs/`，再把对应行删掉。原文已归档，不要改归档文件。',
      '目标文件顶部要写 `date:`（建议值已给出；放进 `docs/notes/` 时是必填），有阶段就补 `phase:`。',
      '',
    ]
    for (const record of fresh) {
      const hint = suggestDocDir(project.root, record.text)
      const dateMatch = /(\d{4}-\d{2}-\d{2})/.exec(record.origin)
      lines.push(
        `- [ ] \`${record.target}\`（来自 ${record.origin}${dateMatch ? `，date=${dateMatch[1]}` : ''}）→ ${
          hint ? `建议 \`docs/${hint}/\`` : '布局已跳过对应目录，人工确认'
        }`,
      )
    }
    const existing = exists(todoPath) ? (readText(todoPath) ?? '').split('\n').filter((line) => line.startsWith('- ')) : []
    writeText(todoPath, lines.join('\n') + (existing.length ? '\n' + existing.join('\n') + '\n' : '\n'))
  }

  if (args.json) {
    emit(JSON.stringify({ command: 'extract', root: project.root, type: project.type, reason: project.reason, applied: Boolean(args.apply), records: records.map(({ text, ...rest }) => rest) }, null, 2))
    return 0
  }

  out(`\n${project.root}  记忆来源 ${sources.length} 个${args.apply ? '（--apply）' : '（dry-run）'}\n`)
  out(renderTable(['动作', '范围', '来源', '目标'], records.map((record) => [record.action, record.scope, record.origin, record.target ?? ''])))
  if (!args.apply && fresh.length) out('\n这是 dry-run。确认后加 --apply；原文会归档到 docs/archive/workbuddy/。')
  if (args.apply && fresh.length) out('\n新增待蒸馏清单：docs/.extract-todo.md。整理完记得删掉对应行。')
  if (!fresh.length) out('没有新内容。')
  return 0
}

// ---------------------------------------------------------------------------
// index
// ---------------------------------------------------------------------------

function indexCommand(project, args) {
  const layout = readLayout(project.root)
  if (layout.status === 'invalid') {
    fail('拒绝执行：布局声明无效，未更新索引。')
    for (const error of layout.errors) fail(`  - ${error}`)
    fail('先修 docs/.docs-layout.json，或删掉它回到默认骨架。')
    return 2
  }
  const skipNotes = layout.skip.includes('notes')
  const planFiles = () => {
    const indexPath = join(project.root, 'docs', 'README.md')
    const index = mergeIndex(readText(indexPath), project.root)
    const force = Boolean(args['force-index'])
    const indexFile = {
      path: indexPath,
      rel: 'docs/README.md',
      exists: exists(indexPath),
      status: index.status,
      content: index.content,
      changed: index.status !== 'unchanged' && (index.status !== 'unmarked' || force),
      skipped: index.status === 'unmarked' && !force,
    }
    const tlPath = timelinePath(project.root)
    const tlContent = renderTimeline(project.root)
    const tlCurrent = readText(tlPath)
    const tlFile = {
      path: tlPath,
      rel: 'docs/notes/timeline.md',
      exists: tlCurrent !== undefined,
      status: tlCurrent === undefined ? 'create' : tlCurrent === tlContent ? 'unchanged' : 'update',
      content: tlContent,
      changed: tlCurrent !== tlContent,
      skipped: false,
    }
    return skipNotes ? [indexFile] : [indexFile, tlFile]
  }
  const emitJson = (files, applied, note) =>
    emit(
      JSON.stringify(
        {
          command: 'index',
          root: project.root,
          type: project.type,
          reason: project.reason,
          changed: files.some((file) => file.changed),
          applied,
          files: files.map((file) => ({ path: file.rel, status: file.status, exists: file.exists, changed: file.changed, skipped: file.skipped })),
          ...(note ? { note } : {}),
        },
        null,
        2,
      ),
    )

  if (!isDir(join(project.root, 'docs'))) {
    if (args.json) emitJson([], false, 'no-docs')
    fail('还没有 docs/ 目录，先跑 scaffold。')
    return 1
  }

  const files = planFiles()
  const pending = files.filter((file) => file.changed)
  const skipped = files.filter((file) => file.skipped)
  const skipNote = skipped.length
    ? 'docs/README.md 没有 project-docs:index 标记块（看起来是手工维护的），已跳过；要接管加 --force-index。'
    : null
  if (pending.length === 0) {
    if (args.json) emitJson(files, false, skipNote ? 'index-skipped' : 'up-to-date')
    else out(`\n${skipNote ?? (skipNotes ? '索引已是最新（布局跳过了 notes，不生成时间线）。' : '索引与时间线都已是最新。')}`)
    return 0
  }
  if (args.json) {
    emitJson(files, Boolean(args.apply), skipNote ? 'index-skipped' : undefined)
  } else {
    out(`\n${project.root}  待更新 ${pending.length} 个生成文件${args.apply ? '（--apply）' : '（dry-run）'}\n`)
    out(renderTable(['文件', '状态'], pending.map((file) => [file.rel, file.exists ? '需要刷新' : '缺失'])))
    if (skipNote) out(`\n${skipNote}`)
  }
  if (!args.apply) {
    out('确认后加 --apply。')
    return 0
  }
  for (const file of pending) writeText(file.path, file.content)
  out(`\n已更新 ${pending.length} 个文件。`)
  return 0
}

// ---------------------------------------------------------------------------

function main() {
  const args = parseArgs(process.argv.slice(2), BOOLEAN_FLAGS)
  JSON_MODE = Boolean(args.json)
  const command = args._[0]
  const target = args._[1] ?? '.'
  if (!command || command === 'help' || args.help) {
    out(usage())
    return 0
  }
  if (args['new-repo'] && args.scratch) {
    fail('--new-repo 与 --scratch 不能同时使用。')
    return 2
  }
  const root = resolve(target)
  if (!exists(root) || !isDir(root)) {
    fail(`目录不存在：${root}`)
    return 2
  }
  const intent = args['new-repo'] ? 'repo' : args.scratch ? 'scratch' : 'auto'
  const project = detectRoot(target, { intent })
  switch (command) {
    case 'check':
      return checkCommand(project, args)
    case 'scaffold':
      return scaffoldCommand(project, args)
    case 'inventory':
      return inventoryCommand(project, args)
    case 'apply':
      return applyCommand(project, args)
    case 'extract':
      return extractCommand(project, args)
    case 'index':
      return indexCommand(project, args)
    default:
      fail(`未知命令：${command}`)
      fail(usage())
      return 2
  }
}

try {
  process.exitCode = main()
} catch (error) {
  process.stderr.write(`project-docs 失败：${error.message}\n`)
  if (process.env.PROJECT_DOCS_DEBUG) process.stderr.write(`${error.stack}\n`)
  process.exitCode = 1
}
