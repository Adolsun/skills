#!/usr/bin/env node
/**
 * Regression harness for project-docs. No dependencies, no fixtures committed:
 * every case builds a throwaway repository under the OS temp directory and
 * removes it afterwards. Run: node scripts/selftest.mjs
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { classify, duplicateHeadings, findSection, mergeIndex, renderDocMap, resolveDocDirs } from './lib/docs.mjs'
import { isDeployWorkflow, parseWorkflow } from './lib/project.mjs'

const SCRIPTS = dirname(fileURLToPath(import.meta.url))
const CLI = join(SCRIPTS, 'project-docs.mjs')
const roots = []
const results = []

function test(name, fn) {
  try {
    fn()
    results.push(`PASS ${name}`)
  } catch (error) {
    results.push(`FAIL ${name}\n     ${error.message}`)
  }
}

function tempRepo(name) {
  const dir = mkdtempSync(join(tmpdir(), `pd-${name}-`))
  roots.push(dir)
  spawnSync('git', ['-C', dir, 'init', '-q'], { encoding: 'utf8' })
  return dir
}

function write(root, rel, content) {
  const file = join(root, rel)
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, content, 'utf8')
}

function read(root, rel) {
  return readFileSync(join(root, rel), 'utf8')
}

function run(command, root, ...flags) {
  return spawnSync(process.execPath, [CLI, command, root, ...flags], { encoding: 'utf8' })
}

function checkJson(root, ...flags) {
  const result = run('check', root, '--json', ...flags)
  return { result, report: JSON.parse(result.stdout) }
}

const codes = (report) => report.issues.map((issue) => issue.code)

// --- section matching -------------------------------------------------------

test('numbered heading is the doc map', () => {
  const found = findSection('# A\n\n## 1. 文档地图与按需取用\n\n手写\n\n## 规则\n\n- x\n')
  assert.equal(found.status, 'one')
  assert.equal(found.section.heading, '1. 文档地图与按需取用')
  assert.match(found.section.text, /手写/)
  assert.doesNotMatch(found.section.text, /规则/)
})

test('heading suffix is the doc map', () => {
  assert.equal(findSection('## 文档地图：怎么读\n\ntext\n').status, 'one')
  assert.equal(findSection('## 目录结构说明\n\ntext\n').status, 'one')
})

test('fenced code is not a heading', () => {
  assert.equal(findSection('## 规则\n\n```sh\n## 文档地图\n```\n').status, 'none')
})

test('duplicate H2 detected across numbering', () => {
  assert.deepEqual(duplicateHeadings('## 文档地图\n\na\n\n## 1. 文档地图\n\nb\n'), ['1. 文档地图'])
})

test('--section resolves an ambiguous doc map', () => {
  const root = tempRepo('section')
  write(root, 'AGENTS.md', '# A\n\n## 文档地图\n\n旧的\n\n## 目录结构\n\n另一节\n')
  const ambiguous = checkJson(root).report
  assert.ok(codes(ambiguous).includes('ambiguous-doc-map'))
  const pinned = checkJson(root, '--section', '目录结构').report
  assert.ok(!codes(pinned).includes('ambiguous-doc-map'))
  assert.ok(codes(pinned).includes('doc-map-drift'))
  const missing = checkJson(root, '--section', '不存在')
  assert.ok(codes(missing.report).includes('section-not-found'))
  const scaffold = run('scaffold', root, '--section', '不存在')
  assert.equal(scaffold.status, 2)
})

// --- scaffold + index ------------------------------------------------------

test('scaffold writes marked index and status dir', () => {
  const root = tempRepo('scaffold')
  const result = run('scaffold', root, '--apply')
  assert.equal(result.status, 0, result.stderr)
  const index = read(root, 'docs/README.md')
  assert.match(index, /project-docs:index:start/)
  assert.match(index, /project-docs:index:end/)
  assert.match(index, /## status/)
  assert.match(index, /## notes[\s\S]*?（暂无）\n\n- 时间线/)
  assert.ok(statSync(join(root, 'docs/status')).isDirectory())
  assert.ok(existsSync(join(root, 'docs/notes/timeline.md')))
  const { result: checked, report } = checkJson(root)
  assert.equal(checked.status, 0, JSON.stringify(report.issues))
  assert.deepEqual(codes(report), [])
})

test('index rewrites only the marked block', () => {
  const root = tempRepo('merge')
  run('scaffold', root, '--apply')
  const before = read(root, 'docs/README.md').replace('# docs\n\n', '# docs\n\n本仓特有说明：先读 guide。\n\n')
  writeFileSync(join(root, 'docs/README.md'), before, 'utf8')
  write(root, 'docs/guide/intro.md', '# 简介\n\n这是引导。\n')
  const result = run('index', root, '--apply')
  assert.equal(result.status, 0, result.stderr)
  const after = read(root, 'docs/README.md')
  assert.match(after, /本仓特有说明/)
  assert.match(after, /\[intro\]\(guide\/intro\.md\)/)
})

test('hand-written index is not overwritten', () => {
  const root = tempRepo('manual')
  run('scaffold', root, '--apply')
  writeFileSync(join(root, 'docs/README.md'), '# docs\n\n手写索引，别动我。\n', 'utf8')
  const skipped = run('index', root, '--apply')
  assert.equal(skipped.status, 0, skipped.stderr)
  assert.equal(read(root, 'docs/README.md'), '# docs\n\n手写索引，别动我。\n')
  const forced = run('index', root, '--apply', '--force-index')
  assert.equal(forced.status, 0, forced.stderr)
  assert.match(read(root, 'docs/README.md'), /project-docs:index:start/)
})

test('scaffold --force-index takes over a hand-written index', () => {
  const root = tempRepo('force-index')
  run('scaffold', root, '--apply')
  writeFileSync(join(root, 'docs/README.md'), '# docs\n\n手写。\n', 'utf8')
  const dry = run('scaffold', root)
  assert.match(dry.stdout, /skip\s+docs\/README\.md/)
  const forced = run('scaffold', root, '--apply', '--force-index')
  assert.equal(forced.status, 0, forced.stderr)
  assert.match(read(root, 'docs/README.md'), /project-docs:index:start/)
})

test('index uses purpose and read_when frontmatter', () => {
  const root = tempRepo('frontmatter')
  run('scaffold', root, '--apply')
  write(root, 'docs/guide/a.md', '---\npurpose: 第一次上手\nread_when: 环境没配好时\n---\n\n# A\n')
  const result = run('index', root, '--apply')
  assert.equal(result.status, 0, result.stderr)
  assert.match(read(root, 'docs/README.md'), /第一次上手（何时读：环境没配好时）/)
})

test('marked hand-written doc map skips exact comparison', () => {
  const root = tempRepo('doc-map')
  run('scaffold', root, '--apply')
  const map = (rows) =>
    `# A\n\n## 文档地图\n\n<!-- project-docs:doc-map -->\n\n| 目录 | 职责 |\n|---|---|\n${rows.map((row) => `| ${row} | x |`).join('\n')}\n`
  const all = ['status/', 'design/', 'deploy/', 'guide/', 'reference/', 'conventions/', 'notes/', 'archive/']
  write(root, 'AGENTS.md', map(all))
  const clean = checkJson(root).report
  assert.ok(!codes(clean).includes('doc-map-drift'))
  assert.ok(!codes(clean).includes('doc-map-missing-dir'))
  const scaffold = run('scaffold', root)
  assert.equal(scaffold.status, 0, scaffold.stderr)
  assert.match(scaffold.stdout, /带手写标记，跳过/)
  write(root, 'AGENTS.md', map(all.filter((row) => row !== 'archive/')))
  assert.ok(codes(checkJson(root).report).includes('doc-map-missing-dir'))
  write(root, 'AGENTS.md', `${map(all.filter((row) => row !== 'guide/'))}\nuser-guide/ 是另一份文档\n`)
  const lookalike = checkJson(root).report
  assert.ok(lookalike.issues.some((issue) => issue.code === 'doc-map-missing-dir' && issue.message.includes('guide')))
  write(root, 'AGENTS.md', '# A\n\n## 文档地图\n\n<!-- project-docs:doc-map -->\n\n其余说明见 notes 与 status\n')
  assert.ok(codes(checkJson(root).report).includes('doc-map-missing-dir'))
})

// --- layout ----------------------------------------------------------------

test('layout maps roles, skips dirs, adds extras', () => {
  const root = tempRepo('layout')
  run('scaffold', root, '--apply')
  write(root, 'docs/.docs-layout.json', JSON.stringify({
    version: 1,
    roles: { conventions: 'knowledge-base' },
    skip: ['deploy', 'reference'],
    extra: [{ dir: 'plans', title: '路线图', purpose: '当前进度与待办', not: '设计细节' }],
  }))
  mkdirSync(join(root, 'docs/knowledge-base'), { recursive: true })
  mkdirSync(join(root, 'docs/plans'), { recursive: true })
  const { report } = checkJson(root)
  const missing = report.issues.filter((issue) => issue.code === 'missing-doc-dir').map((issue) => issue.message)
  assert.ok(!missing.some((line) => line.includes('deploy')), missing.join('|'))
  assert.ok(!missing.some((line) => line.includes('reference')), missing.join('|'))
  assert.ok(!missing.some((line) => line.includes('conventions')), missing.join('|'))
  const map = renderDocMap(root)
  assert.match(map, /knowledge-base/)
  assert.match(map, /plans/)
  const { entries } = resolveDocDirs(root)
  assert.ok(entries.some((entry) => entry.name === 'plans' && entry.extra))
})

test('invalid layout is an error', () => {
  const root = tempRepo('layout-bad')
  run('scaffold', root, '--apply')
  write(root, 'docs/.docs-layout.json', JSON.stringify({ version: 1, roles: { notes: 'journal' } }))
  const { result, report } = checkJson(root)
  assert.equal(result.status, 1)
  assert.ok(codes(report).includes('layout-invalid'))
  assert.ok(!codes(report).includes('missing-doc-dir'))
  assert.ok(!codes(report).includes('doc-map-drift'))
  assert.equal(run('scaffold', root).status, 2)
  assert.equal(run('index', root).status, 2)
})

test('skipping notes also skips the timeline', () => {
  const root = tempRepo('skip-notes')
  write(root, 'README.md', '# x\n')
  write(root, 'docs/.docs-layout.json', JSON.stringify({ version: 1, skip: ['notes'] }))
  const scaffold = run('scaffold', root, '--apply')
  assert.equal(scaffold.status, 0, scaffold.stderr)
  assert.ok(!existsSync(join(root, 'docs/notes')))
  const index = run('index', root, '--apply')
  assert.equal(index.status, 0, index.stderr)
  assert.ok(!existsSync(join(root, 'docs/notes/timeline.md')))
  write(root, 'docs/notes/timeline.md', '# 时间线\n')
  assert.ok(codes(checkJson(root).report).includes('timeline-orphaned'))
  write(root, 'docs/notes/2026-01-01-old.md', '# old\n')
  write(root, 'docs/notes/README.md', '# notes\n')
  write(root, 'docs/notes/phases.md', '# phases\n')
  const present = checkJson(root).report
  const warning = present.issues.find((issue) => issue.code === 'notes-skipped-but-present')
  assert.ok(warning, JSON.stringify(present.issues))
  assert.match(warning.message, /1 篇/)
})

test('inventory/classify follows the layout mapping', () => {
  const root = tempRepo('classify-layout')
  write(root, 'docs/.docs-layout.json', JSON.stringify({
    version: 1,
    roles: { conventions: 'knowledge-base' },
    extra: [{ dir: 'history', title: '历史', purpose: '阶段快照', not: '当前内容' }],
  }))
  write(root, 'CONVENTIONS.md', '命名规范、提交规范、编码风格\n')
  const convention = classify(root, join(root, 'CONVENTIONS.md'))
  assert.equal(convention.target, 'docs/knowledge-base/CONVENTIONS.md')
  write(root, 'phase2-design.md', '阶段设计\n')
  const snapshot = classify(root, join(root, 'phase2-design.md'))
  assert.equal(snapshot.target, 'docs/history/phase2-design.md')
})

test('mergeIndex leaves a marked block alone when unchanged', () => {
  const root = tempRepo('merge-stable')
  run('scaffold', root, '--apply')
  const current = read(root, 'docs/README.md')
  assert.equal(mergeIndex(current, root).status, 'unchanged')
})

// --- links -----------------------------------------------------------------

test('broken relative links are reported and can be disabled', () => {
  const root = tempRepo('links')
  run('scaffold', root, '--apply')
  write(root, 'docs/guide/a.md', '# A\n\n[好](../design/none.md)\n\n[外链](https://example.com/x.md)\n\n`[代码](../nope.md)`\n')
  const { report } = checkJson(root)
  const broken = report.issues.filter((issue) => issue.code === 'broken-link')
  assert.equal(broken.length, 1, JSON.stringify(broken))
  assert.match(broken[0].message, /docs\/guide\/a\.md:3/)
  const disabled = checkJson(root, '--no-links')
  assert.equal(disabled.report.issues.filter((issue) => issue.code === 'broken-link').length, 0)
  const strict = run('check', root, '--strict', '--json')
  assert.equal(strict.status, 1)
})

test('link scope covers subdirectory READMEs and --links-all', () => {
  const root = tempRepo('links-scope')
  run('scaffold', root, '--apply')
  write(root, 'agent/README.md', '[x](missing.md)\n')
  write(root, 'packages/app/doc.md', '[x](missing.md)\n')
  write(root, 'node_modules/pkg/README.md', '[x](missing.md)\n')
  const byDefault = checkJson(root).report
  assert.ok(byDefault.issues.some((issue) => issue.code === 'broken-link' && issue.message.includes('agent/README.md')))
  assert.ok(!byDefault.issues.some((issue) => issue.code === 'broken-link' && issue.message.includes('packages/app/doc.md')))
  assert.ok(!byDefault.issues.some((issue) => issue.code === 'broken-link' && issue.message.includes('node_modules')))
  const all = checkJson(root, '--links-all').report
  assert.ok(all.issues.some((issue) => issue.code === 'broken-link' && issue.message.includes('packages/app/doc.md')))
  assert.ok(!all.issues.some((issue) => issue.code === 'broken-link' && issue.message.includes('node_modules')))
})

// --- apply -----------------------------------------------------------------

test('apply reports references and writes undo.sh', () => {
  const root = tempRepo('apply')
  run('scaffold', root, '--apply')
  write(root, 'old.md', '# 旧文档\n')
  write(root, 'README.md', '[旧文档](old.md)\n')
  write(root, 'docs/guide/ref.md', '[旧文档](../../old.md)\n')
  write(root, 'docs/.migration-plan.json', JSON.stringify([
    { from: 'old.md', to: 'docs/design/old.md', action: 'move', reason: '测试' },
  ]))
  const result = run('apply', root, '--apply', '--allow-dirty')
  assert.equal(result.status, 0, result.stderr)
  assert.match(read(root, 'docs/design/old.md'), /旧文档/)
  const refs = JSON.parse(read(root, 'docs/.migration-refs.json'))
  assert.equal(refs.references.length, 2)
  const guide = refs.references.find((reference) => reference.file === 'docs/guide/ref.md')
  assert.equal(guide.to, 'docs/design/old.md')
  assert.equal(guide.expected, '../design/old.md')
  assert.match(read(root, 'docs/.undo.sh'), /mv -f/)
})

test('apply follows links inside a moved file', () => {
  const root = tempRepo('apply-source')
  run('scaffold', root, '--apply')
  write(root, 'docs/index.md', '[old](old.md)\n')
  write(root, 'docs/old.md', '# old\n')
  write(root, 'docs/.migration-plan.json', JSON.stringify([
    { from: 'docs/index.md', to: 'docs/sub/index.md', action: 'move', reason: '源文件被搬' },
  ]))
  const result = run('apply', root, '--apply', '--allow-dirty')
  assert.equal(result.status, 0, result.stderr)
  const refs = JSON.parse(read(root, 'docs/.migration-refs.json'))
  assert.equal(refs.references.length, 1)
  assert.equal(refs.references[0].file, 'docs/sub/index.md')
  assert.equal(refs.references[0].expected, '../old.md')
})

test('apply stays quiet when a directory moves together', () => {
  const root = tempRepo('apply-together')
  run('scaffold', root, '--apply')
  write(root, 'docs/a.md', '[b](b.md)\n')
  write(root, 'docs/b.md', '# b\n')
  write(root, 'docs/.migration-plan.json', JSON.stringify([
    { from: 'docs/a.md', to: 'docs/sub/a.md', action: 'move', reason: '一起搬' },
    { from: 'docs/b.md', to: 'docs/sub/b.md', action: 'move', reason: '一起搬' },
  ]))
  const result = run('apply', root, '--apply', '--allow-dirty')
  assert.equal(result.status, 0, result.stderr)
  const refs = JSON.parse(read(root, 'docs/.migration-refs.json'))
  assert.deepEqual(refs.references, [])
})

test('apply rejects bad plans before touching anything', () => {
  const root = tempRepo('apply-bad-plan')
  run('scaffold', root, '--apply')
  mkdirSync(join(root, 'docs/folder'), { recursive: true })
  write(root, 'docs/folder/x.md', '# x\n')
  write(root, 'docs/a.md', '# a\n')

  write(root, 'docs/.migration-plan.json', JSON.stringify([{ from: 'docs/folder', to: 'docs/design/folder', action: 'move' }]))
  const directory = run('apply', root)
  assert.equal(directory.status, 1)
  assert.match(directory.stderr, /from 不是文件/)

  write(root, 'docs/.migration-plan.json', JSON.stringify([
    { from: 'docs/a.md', to: 'docs/design/a.md', action: 'move' },
    { from: 'docs/a.md', to: 'docs/guide/a.md', action: 'move' },
  ]))
  const duplicate = run('apply', root)
  assert.equal(duplicate.status, 1)
  assert.match(duplicate.stderr, /from 重复/)

  write(root, 'docs/.migration-plan.json', JSON.stringify([{ from: 'docs/a.md', action: 'copy' }]))
  const copy = run('apply', root)
  assert.equal(copy.status, 1)
  assert.match(copy.stderr, /copy 必须指定 to/)

  write(root, 'docs/.migration-plan.json', JSON.stringify([{ from: 'docs/a.md', action: 'move' }]))
  const move = run('apply', root)
  assert.equal(move.status, 1)
  assert.match(move.stderr, /move 必须指定 to/)

  write(root, 'docs/.migration-plan.json', JSON.stringify([{ from: 'docs/a.md', to: 'docs/design/a.md', action: 'archive' }]))
  const archive = run('apply', root)
  assert.equal(archive.status, 1)
  assert.match(archive.stderr, /archive 不能指定 to/)
  assert.ok(existsSync(join(root, 'docs/a.md')))
})

test('apply reports links inside a copied file', () => {
  const root = tempRepo('apply-copy')
  run('scaffold', root, '--apply')
  write(root, 'docs/index.md', '[b](b.md)\n')
  write(root, 'docs/b.md', '# b\n')
  write(root, 'docs/.migration-plan.json', JSON.stringify([
    { from: 'docs/index.md', to: 'docs/sub/index.md', action: 'copy', reason: '副本' },
  ]))
  const result = run('apply', root, '--apply', '--allow-dirty')
  assert.equal(result.status, 0, result.stderr)
  assert.ok(existsSync(join(root, 'docs/index.md')))
  const refs = JSON.parse(read(root, 'docs/.migration-refs.json'))
  assert.equal(refs.references.length, 1)
  assert.equal(refs.references[0].file, 'docs/sub/index.md')
  assert.equal(refs.references[0].expected, '../b.md')
})

test('apply angle-brackets spaced targets', () => {
  const root = tempRepo('apply-space')
  run('scaffold', root, '--apply')
  write(root, 'docs/a.md', '[x](<my file.md#sec>)\n')
  write(root, 'docs/my file.md', '# spaced\n')
  write(root, 'docs/.migration-plan.json', JSON.stringify([
    { from: 'docs/a.md', to: 'docs/new/a.md', action: 'move', reason: '空格' },
  ]))
  const result = run('apply', root, '--apply', '--allow-dirty')
  assert.equal(result.status, 0, result.stderr)
  const refs = JSON.parse(read(root, 'docs/.migration-refs.json'))
  assert.equal(refs.references[0].expected, '<../my file.md#sec>')
})

test('apply --json reports completion after execution', () => {
  const root = tempRepo('apply-json')
  run('scaffold', root, '--apply')
  write(root, 'old.md', '# old\n')
  write(root, 'docs/.migration-plan.json', JSON.stringify([{ from: 'old.md', to: 'docs/design/old.md', action: 'move' }]))
  const result = run('apply', root, '--apply', '--allow-dirty', '--json')
  assert.equal(result.status, 0, result.stderr)
  const report = JSON.parse(result.stdout)
  assert.equal(report.applied, true)
  assert.equal(report.completed, 1)
  assert.ok(existsSync(join(root, 'docs/design/old.md')))
})

test('extract suggestions follow the layout', () => {
  const root = tempRepo('extract-layout')
  write(root, 'README.md', '# x\n')
  write(root, 'docs/.docs-layout.json', JSON.stringify({ version: 1, roles: { conventions: 'knowledge-base' } }))
  write(root, '.workbuddy/memory/team.md', `命名规范、提交规范、编码风格、评审流程。${'补充说明。'.repeat(30)}\n`)
  const result = run('extract', root, '--apply')
  assert.equal(result.status, 0, result.stderr)
  assert.match(read(root, 'docs/.extract-todo.md'), /docs\/knowledge-base\//)
})

// --- real-world shapes (from a 100-repository dogfood run) ------------------

test('README.rst counts as a README and is not duplicated', () => {
  const root = tempRepo('readme-rst')
  write(root, 'README.rst', 'Django\n======\n')
  const { report } = checkJson(root)
  assert.ok(!codes(report).includes('missing-readme'), JSON.stringify(report.issues))
  const scaffold = run('scaffold', root, '--apply')
  assert.equal(scaffold.status, 0, scaffold.stderr)
  assert.ok(!existsSync(join(root, 'README.md')))
  assert.equal(read(root, 'README.rst'), 'Django\n======\n')
})

test('conventional root Markdown stays at the root', () => {
  const root = tempRepo('root-keep')
  run('scaffold', root, '--apply')
  for (const file of ['AUTHORS.md', 'COPYING.md', 'NEWS.md', 'INSTALL.md', 'CLAUDE.md', 'CODE-OF-CONDUCT.md', 'README-zh.md', 'SECURITY.md']) {
    write(root, file, '# x\n')
  }
  const { report } = checkJson(root)
  const flagged = report.issues.filter((issue) => issue.code === 'root-markdown').map((issue) => issue.message)
  assert.deepEqual(flagged, [])
  write(root, 'BENCHMARKS.md', '# 性能对比\n')
  const benched = checkJson(root).report.issues.find((issue) => issue.code === 'root-markdown' && issue.message.includes('BENCHMARKS'))
  assert.ok(benched, 'BENCHMARKS.md should still be reported')
  assert.match(benched.message, /docs\/reference\/BENCHMARKS\.md/)
})

test("a repo's own Documentation section is neither drift nor overwritten", () => {
  const root = tempRepo('foreign-doc-section')
  write(root, 'AGENTS.md', '# Guide\n\n## Testing\n\n- run tests\n\n## Documentation and examples\n\nSee the docs site.\n')
  const { result, report } = checkJson(root)
  assert.equal(result.status, 1) // still missing docs/ and doc index, but not drift
  assert.ok(!codes(report).includes('doc-map-drift'), JSON.stringify(report.issues))
  assert.ok(codes(report).includes('doc-map-handwritten'))
  const scaffold = run('scaffold', root, '--apply')
  assert.equal(scaffold.status, 0, scaffold.stderr)
  assert.ok(existsSync(join(root, 'docs/README.md')))
  assert.match(read(root, 'AGENTS.md'), /Documentation and examples\n\nSee the docs site\./)
  assert.doesNotMatch(read(root, 'AGENTS.md'), /project-docs:doc-map/)
  const after = checkJson(root).report
  assert.ok(!codes(after).includes('doc-map-drift'))
  assert.ok(!codes(after).includes('missing-doc-map'))
  const forced = run('scaffold', root, '--apply', '--force-section')
  assert.equal(forced.status, 0, forced.stderr)
  assert.match(read(root, 'AGENTS.md'), /目录 \| 放什么 \| 不该放/)
})

test('nested workflows: fixtures and vendored trees are ignored, packages aggregate', () => {
  const root = tempRepo('nested-wf')
  run('scaffold', root, '--apply')
  write(root, 'tests/fixtures/.github/workflows/ci.yml', 'on: [push]\n')
  write(root, 'vendor/lib/.github/workflows/ci.yml', 'on: [push]\n')
  write(root, 'packages/app/.github/workflows/close.yml', 'on: [push]\n')
  const warn = checkJson(root).report
  const nested = warn.issues.filter((issue) => issue.code === 'nested-workflow')
  assert.equal(nested.length, 1, JSON.stringify(warn.issues))
  assert.equal(nested[0].level, 'warning')
  assert.match(nested[0].message, /packages\/app/)
  const strict = checkJson(root, '--strict').report
  assert.equal(strict.issues.find((issue) => issue.code === 'nested-workflow').level, 'error')
})

test('deploy checks wait for an adopted docs/deploy', () => {
  const root = tempRepo('deploy-gate')
  write(root, '.github/workflows/deploy.yml', 'name: Deploy\non:\n  workflow_dispatch:\n')
  const before = checkJson(root).report
  assert.ok(!codes(before).some((code) => code.startsWith('deploy-')))
  run('scaffold', root, '--apply')
  const after = checkJson(root).report
  const manual = after.issues.find((issue) => issue.code === 'deploy-manual-trigger')
  assert.ok(manual, JSON.stringify(after.issues))
  assert.equal(manual.level, 'info')
})

test('deploy trigger parsing distinguishes branches, tags and manual runs', () => {
  assert.equal(parseWorkflow('name: X\non:\n  push:\n    branches: [main]\n').hasPush, true)
  assert.deepEqual(parseWorkflow('name: X\non:\n  push:\n    branches: [main]\n').branches, ['main'])
  assert.equal(parseWorkflow('name: X\non:\n  push:\n    tags: ["v*"]\n').hasTags, true)
  assert.equal(parseWorkflow('name: X\non:\n  workflow_dispatch:\n  release:\n    types: [published]\n').hasRelease, true)
  // A job or step named push is not a trigger.
  assert.equal(parseWorkflow('name: X\non:\n  workflow_dispatch:\njobs:\n  push:\n    steps: []\n').hasPush, false)
  // `paths` inside jobs must not leak into trigger paths.
  assert.deepEqual(parseWorkflow('name: X\non:\n  workflow_dispatch:\njobs:\n  build:\n    steps:\n      - with:\n          paths: [a]\n').paths, [])
  assert.equal(isDeployWorkflow({ name: 'Deploy to production' }), true)
  assert.equal(isDeployWorkflow({ name: 'Publish package' }), true)
  assert.equal(isDeployWorkflow({ name: 'Release' }), true)
  assert.equal(isDeployWorkflow({ name: 'Create Release Branch' }), false)
  assert.equal(isDeployWorkflow({ name: 'Post-Release Automation' }), false)
  assert.equal(isDeployWorkflow({ name: 'Update release notes' }), false)
  assert.equal(isDeployWorkflow({ name: 'Prune preview deploys' }), true)
})

test('deploy paths warning is skipped for tag-only pushes', () => {
  const root = tempRepo('deploy-tags')
  write(root, '.github/workflows/publish.yml', 'name: Publish\non:\n  push:\n    tags: ["v*"]\n')
  run('scaffold', root, '--apply')
  const { report } = checkJson(root)
  assert.ok(!codes(report).includes('deploy-no-paths'), JSON.stringify(report.issues))
  write(root, '.github/workflows/deploy.yml', 'name: Deploy\non:\n  push:\n    branches: [main]\n')
  assert.ok(codes(checkJson(root).report).includes('deploy-no-paths'))
})

test('link lint ignores placeholders, ellipses, bare hosts and rustdoc refs', () => {
  const root = tempRepo('link-noise')
  run('scaffold', root, '--apply')
  write(
    root,
    'docs/guide/placeholders.md',
    [
      '# x',
      '',
      '[english](ENGLISH_VERSION_URL)',
      '[more](...)',
      '[video](youtube.com/playlist?list=abc)',
      '[value-macro]: macro@crate::value',
      '[real](../design/missing.md)',
      '',
    ].join('\n'),
  )
  const broken = checkJson(root).report.issues.filter((issue) => issue.code === 'broken-link')
  assert.equal(broken.length, 1, JSON.stringify(broken))
  assert.match(broken[0].message, /missing\.md/)
})

test('vendored trees are not scanned for links', () => {
  const root = tempRepo('link-vendor')
  run('scaffold', root, '--apply')
  write(root, '_vendor/lib/README.md', '[x](missing.md)\n')
  write(root, 'deps/lib/README.md', '[x](missing.md)\n')
  write(root, 'packages/real/README.md', '[x](missing.md)\n')
  const broken = checkJson(root).report.issues.filter((issue) => issue.code === 'broken-link')
  assert.equal(broken.length, 1, JSON.stringify(broken))
  assert.match(broken[0].message, /packages\/real\/README\.md/)
})

test('apply resolves a --plan path relative to the project root', () => {
  const root = tempRepo('apply-plan-path')
  run('scaffold', root, '--apply')
  write(root, 'old.md', '# old\n')
  write(root, 'docs/.migration-plan.json', JSON.stringify([{ from: 'old.md', to: 'docs/design/old.md', action: 'move' }]))
  // The test process cwd is the skill directory, so only project-root resolution can find it.
  const dry = run('apply', root, '--plan', 'docs/.migration-plan.json')
  assert.equal(dry.status, 0, dry.stderr)
  assert.ok(existsSync(join(root, 'old.md')))
})

test('tracked leaks are aggregated for a docs repo', () => {
  const root = tempRepo('tracked-leak')
  run('scaffold', root, '--apply')
  for (let i = 0; i < 5; i++) write(root, `src/f${i}.js`, 'x\n')
  mkdirSync(join(root, 'child'), { recursive: true })
  writeFileSync(join(root, 'child', '.git'), 'gitdir: ../../.git/modules/child\n')
  write(root, '.gitignore', 'child/\n')
  spawnSync('git', ['-C', root, 'add', '-A'], { encoding: 'utf8' })
  const { report } = checkJson(root, '--tracked')
  assert.equal(report.type, 'docs-repo')
  const leaks = report.issues.filter((issue) => issue.code === 'tracked-leak')
  assert.equal(leaks.length, 1, JSON.stringify(leaks))
  assert.match(leaks[0].message, /5 个文件/)
})

// --- summary ---------------------------------------------------------------

for (const dir of roots) rmSync(dir, { recursive: true, force: true })

console.log(results.join('\n'))
const failed = results.filter((line) => line.startsWith('FAIL'))
console.log(`\n${results.length - failed.length}/${results.length} passed`)
process.exitCode = failed.length ? 1 : 0
