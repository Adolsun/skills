#!/usr/bin/env node
import { copyFileSync, renameSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'
import {
  assertInside,
  exists,
  ensureDir,
  isDir,
  iso,
  listFiles,
  loadJson,
  normalizeMarkdown,
  parseArgs,
  readText,
  redact,
  relPosix,
  renderTable,
  saveJson,
  sha256,
  stamp,
  toPosix,
  writeText,
} from './lib/common.mjs'
import {
  agentsTemplate,
  classify,
  DOC_DIR_NAMES,
  DOC_DIRS,
  findSection,
  insertSection,
  noteFiles,
  parseFrontmatter,
  readmeTemplate,
  renderDocMap,
  renderIndex,
  renderSubprojects,
  renderTimeline,
  replaceSectionBody,
  scratchTemplate,
  SECTION_NAMES,
  suggestDir,
  timelinePath,
} from './lib/docs.mjs'
import {
  detectRoot,
  gitState,
  ignoreCoverage,
  isDeployWorkflow,
  listWorkflows,
  nestedWorkflowDirs,
  projectRootMarkers,
  readGitignore,
  trackedFiles,
} from './lib/project.mjs'

const SECTION_MARKER = '| 目录 | 放什么 | 不该放 |'

const BOOLEAN_FLAGS = [
  'apply',
  'no-docs',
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

  node scripts/project-docs.mjs check <dir> [--strict] [--tracked] [--new-repo|--scratch] [--json]
  node scripts/project-docs.mjs scaffold <dir> [--apply] [--no-docs] [--force-section] [--new-repo|--scratch] [--json]
  node scripts/project-docs.mjs inventory <dir> [--new-repo|--scratch] [--json]
  node scripts/project-docs.mjs apply <dir> --plan <file> [--apply] [--allow-dirty] [--json]
  node scripts/project-docs.mjs extract <dir> [--from-children] [--apply] [--min N] [--json]
  node scripts/project-docs.mjs index <dir> [--apply] [--json]

根类型：repo / docs-repo / workspace / repo-pending（无 .git 但属在建项目）/ scratch（素材目录）
会话里用户刚说要新建仓库时传 --new-repo；素材目录被误判时传 --scratch。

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

// ---------------------------------------------------------------------------
// check
// ---------------------------------------------------------------------------

function checkCommand(project, args) {
  const issues = []
  const push = (level, code, message) => issues.push({ level, code, message })
  const markers = projectRootMarkers(project.root)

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
    for (const dir of DOC_DIRS) {
      if (!isDir(join(project.root, 'docs', dir.name))) push('warning', 'missing-doc-dir', `缺少 docs/${dir.name}/`)
    }
    if (!exists(join(project.root, 'docs', 'README.md'))) push('warning', 'missing-doc-index', '缺少 docs/README.md，运行 index --apply')
  }

  const rootMarkdown = listFiles(project.root).filter((file) => file.name.endsWith('.md'))
  for (const file of rootMarkdown) {
    const result = classify(project.root, file.path)
    if (result.action !== 'keep-root') push('warning', 'root-markdown', `根目录多余 Markdown：${file.name}（建议 ${result.action}）`)
  }

  if (markers.hasAgents) {
    const text = readText(join(project.root, 'AGENTS.md')) ?? ''
    const found = findSection(text, SECTION_NAMES)
    if (found.status === 'none') {
      push(args.strict ? 'error' : 'warning', 'missing-doc-map', 'AGENTS.md 没有“文档地图”一节')
    } else if (found.status === 'many') {
      push('error', 'ambiguous-doc-map', `AGENTS.md 有多节候选：${found.headings.join('、')}，用 --section 指定`)
    } else {
      const expected = renderDocMap(project.root)
      if (!sectionEqual(found.section.text, `## ${found.section.heading}\n\n${expected}`)) {
        push(args.strict ? 'error' : 'warning', 'doc-map-drift', 'AGENTS.md 的文档地图与 docs/ 实际结构不一致')
      }
    }
    if (!/^##\s+(子项目|subprojects?)/im.test(text) && (project.type === 'docs-repo' || project.type === 'workspace')) {
      push('warning', 'missing-subprojects', '含内嵌仓库但 AGENTS.md 没有“子项目”一节')
    }
  }

  checkTimeline(project, args, push)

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
        for (const file of tracked) {
          if (!isTrackedAllowed(file)) push('error', 'tracked-leak', `文档仓不应跟踪：${file}`)
        }
      }
    }
  }

  for (const dir of nestedWorkflowDirs(project.root, { skip: project.embedded.map((repo) => repo.name) })) {
    push('error', 'nested-workflow', `非根目录的 workflow 永不触发：${relPosix(project.root, dir)}`)
  }

  checkWorkflows(project, push)
  checkDeployDocs(project, push)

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

function checkWorkflows(project, push) {
  const workspaces = []
  if (isDir(join(project.root, '.github', 'workflows'))) workspaces.push({ label: '根仓库', dir: project.root })
  for (const repo of project.embedded) workspaces.push({ label: repo.name, dir: repo.dir })

  for (const workspace of workspaces) {
    for (const workflow of listWorkflows(workspace.dir)) {
      if (!isDeployWorkflow(workflow)) continue
      if (!workflow.hasPush) {
        push('warning', 'deploy-no-push', `${workspace.label}/${workflow.rel} 没有 push 触发`)
        continue
      }
      if (workflow.paths.length === 0) {
        push('warning', 'deploy-no-paths', `${workspace.label}/${workflow.rel} 没有 on.push.paths：任何改动都会触发部署`)
        continue
      }
      for (const pattern of workflow.paths) {
        if (/^!/.test(pattern) || pattern.includes('*')) continue
        const probe = pattern.replace(/\/+$/, '')
        if (!probe) continue
        if (!exists(join(workspace.dir, probe))) {
          push('error', 'deploy-path-missing', `${workspace.label}/${workflow.rel} 的 paths 指向不存在的路径：${pattern}`)
        }
      }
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
  if (isDir(join(project.root, '.github', 'workflows'))) {
    for (const workflow of listWorkflows(project.root)) {
      if (isDeployWorkflow(workflow)) targets.push({ label: '根仓库', name: workflow.name.replace(/\.ya?ml$/i, ''), dir: project.root })
    }
  }
  for (const repo of project.embedded) {
    for (const workflow of listWorkflows(repo.dir)) {
      if (isDeployWorkflow(workflow)) targets.push({ label: repo.name, name: workflow.name.replace(/\.ya?ml$/i, ''), dir: repo.dir })
    }
  }

  for (const target of targets) {
    const byRepo = docStems.includes(target.label.toLowerCase())
    const byWorkflow = docStems.includes(target.name.toLowerCase())
    const mentioned = docText.includes(target.label.toLowerCase())
    if (!byRepo && !byWorkflow && !mentioned) {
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
  const actions = []
  const withDocs = !args['no-docs']
  const target = project.type

  if (withDocs) {
    for (const dir of DOC_DIRS) {
      const path = join(project.root, 'docs', dir.name)
      if (!isDir(path)) actions.push({ kind: 'mkdir', path, detail: `docs/${dir.name}/` })
    }
    const indexPath = join(project.root, 'docs', 'README.md')
    const rendered = renderIndex(project.root)
    if (!exists(indexPath)) actions.push({ kind: 'write', path: indexPath, content: rendered, detail: 'docs/README.md（索引）' })
    else if ((readText(indexPath) ?? '') !== rendered) actions.push({ kind: 'write', path: indexPath, content: rendered, detail: 'docs/README.md（刷新索引）' })

    const tlPath = timelinePath(project.root)
    const tlRendered = renderTimeline(project.root)
    if (!exists(tlPath)) actions.push({ kind: 'write', path: tlPath, content: tlRendered, detail: 'docs/notes/timeline.md（时间线视图）' })
    else if ((readText(tlPath) ?? '') !== tlRendered) actions.push({ kind: 'write', path: tlPath, content: tlRendered, detail: 'docs/notes/timeline.md（刷新时间线）' })
  }

  const agentsPath = join(project.root, 'AGENTS.md')
  const agentsText = readText(agentsPath)
  const templateArgs = { name: basename(project.root), type: target, embedded: project.embedded }
  if (agentsText === undefined) {
    const template = target === 'scratch' ? scratchTemplate(templateArgs) : agentsTemplate(templateArgs)
    actions.push({ kind: 'write', path: agentsPath, content: template, detail: 'AGENTS.md（新建）' })
  } else {
    const expected = renderDocMap(project.root)
    const found = findSection(agentsText, SECTION_NAMES)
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
      const ours = found.section.text.includes(SECTION_MARKER)
      const identical = sectionEqual(found.section.text, `## ${found.section.heading}\n\n${expected}`)
      if (!identical && !ours && !args['force-section']) {
        fail(`拒绝执行：AGENTS.md 的“${found.section.heading}”一节不是本技能生成的格式。确认要覆盖请加 --force-section。`)
        return 2
      }
      if (!identical) {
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
  if ((target === 'repo' || target === 'docs-repo' || target === 'repo-pending') && !exists(readmePath)) {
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
  if (!args.apply) {
    out('\n这是 dry-run。确认后加 --apply。')
    return 0
  }
  for (const action of actions) {
    if (action.kind === 'mkdir') ensureDir(action.path)
    else writeText(action.path, action.content)
  }
  out('\n已写入。下一步：node scripts/project-docs.mjs check <dir>')

  if (target === 'workspace') printDocsRepoHint(project)
  else if (target === 'repo-pending') printNewRepoHint(project)
  return 0
}

function printNewRepoHint(project) {
  const staged = ['AGENTS.md']
  if (exists(join(project.root, 'README.md'))) staged.push('README.md')
  if (exists(join(project.root, '.gitignore'))) staged.push('.gitignore')
  out('\n这是待建仓的新项目。建仓由你执行（技能不跑 git 写命令）：')
  out(`  cd ${project.root}`)
  out('  git init')
  out(`  git add ${staged.join(' ')} docs`)
  out('  git commit -m "chore: 初始化项目文档骨架"')
  out('  # 需要远端时再：git remote add origin <URL> && git push -u origin main')
}

function printDocsRepoHint(project) {
  const hasReadme = exists(join(project.root, 'README.md'))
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
  const planPath = args.plan ? resolve(String(args.plan)) : join(project.root, 'docs', '.migration-plan.json')
  if (!exists(planPath)) {
    fail(`找不到计划文件：${planPath}`)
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
  const normalized = plan.map((item, index) => {
    const from = assertInsideSafe(project.root, item.from, errors, index, 'from')
    const to = item.to ? assertInsideSafe(project.root, item.to, errors, index, 'to') : null
    if (!from || !exists(from)) errors.push(`#${index} from 不存在：${item.from}`)
    if (to && exists(to)) errors.push(`#${index} to 已存在：${item.to}`)
    if (to) {
      if (targets.has(to)) errors.push(`#${index} 目标重复：${item.to}`)
      targets.add(to)
    }
    if (!['move', 'copy', 'archive'].includes(item.action)) errors.push(`#${index} 未知动作：${item.action}`)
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

  if (args.json) {
    emit(JSON.stringify({ command: 'apply', root: project.root, type: project.type, reason: project.reason, applied: Boolean(args.apply), plan: normalized.map((item) => ({ action: item.action, from: relPosix(project.root, item.from), to: item.to ? relPosix(project.root, item.to) : null })) }, null, 2))
    if (!args.apply) return 0
  } else {
    out(`\n${project.root}  迁移 ${normalized.length} 项${args.apply ? '（--apply）' : '（dry-run）'}\n`)
    out(renderTable(['动作', '从', '到'], normalized.map((item) => [item.action, relPosix(project.root, item.from), item.to ? relPosix(project.root, item.to) : '（归档）'])))
  }

  if (!args.apply) {
    out('\n这是 dry-run。确认后加 --apply。')
    return 0
  }

  const migrationStamp = stamp()
  const archiveDir = join(project.root, 'docs', 'archive', `.migrated-${migrationStamp}`)
  const logPath = join(project.root, 'docs', '.migration-log.jsonl')
  const undo = ['# 由 project-docs 生成：逆序还原本次迁移', '$ErrorActionPreference = "Stop"', '']
  const done = []

  for (const item of normalized) {
    const sourceRel = relPosix(project.root, item.from)
    let archivedTo = null
    if (item.to) {
      ensureDir(dirname(item.to))
      copyFileSync(item.from, item.to)
      const sameBytes = sha256(readText(item.from) ?? '') === sha256(readText(item.to) ?? '')
      if (!sameBytes) {
        fail(`复制校验失败，已停止：${sourceRel}`)
        return 1
      }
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
  out(`\n完成 ${done.length} 项。日志：docs/.migration-log.jsonl，回滚：docs/.undo.ps1（先看一眼再执行）。`)
  return 0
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
      const hint = suggestDir(record.text)
      const dateMatch = /(\d{4}-\d{2}-\d{2})/.exec(record.origin)
      lines.push(
        `- [ ] \`${record.target}\`（来自 ${record.origin}${dateMatch ? `，date=${dateMatch[1]}` : ''}）→ 建议 \`docs/${hint}/\``,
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
  const planFiles = () =>
    [
      { path: join(project.root, 'docs', 'README.md'), rel: 'docs/README.md', content: renderIndex(project.root) },
      { path: timelinePath(project.root), rel: 'docs/notes/timeline.md', content: renderTimeline(project.root) },
    ].map((file) => {
      const current = readText(file.path)
      return { ...file, exists: current !== undefined, changed: current !== file.content }
    })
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
          files: files.map((file) => ({ path: file.rel, exists: file.exists, changed: file.changed })),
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
  if (pending.length === 0) {
    if (args.json) emitJson(files, false, 'up-to-date')
    else out('\n索引与时间线都已是最新。')
    return 0
  }
  if (args.json) {
    emitJson(files, Boolean(args.apply))
  } else {
    out(`\n${project.root}  待更新 ${pending.length} 个生成文件${args.apply ? '（--apply）' : '（dry-run）'}\n`)
    out(renderTable(['文件', '状态'], pending.map((file) => [file.rel, file.exists ? '需要刷新' : '缺失'])))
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
