import { basename, join, relative } from 'node:path'
import { exists, isDir, listFiles, loadJson, readText, relPosix, toPosix } from './common.mjs'

export const DOC_DIRS = [
  { name: 'status', title: '状态', purpose: '现在到哪、还没做什么、有哪些待修缺陷', not: '设计理由、操作步骤、历史记录' },
  { name: 'design', title: '设计', purpose: '为什么这样设计、放弃了什么', not: '操作步骤、字段清单' },
  { name: 'deploy', title: '部署', purpose: '怎么发、怎么回滚、环境与参数', not: '选型理由、用法说明' },
  { name: 'guide', title: '使用', purpose: '怎么用，按顺序走一遍', not: '设计取舍、内部实现' },
  { name: 'reference', title: '参考', purpose: '字段、接口、配置、数据字典', not: '教程叙事、决策历史' },
  { name: 'conventions', title: '约定', purpose: '命名、编码、提交、提示词等团队约定', not: '一次性的具体方案' },
  { name: 'notes', title: '记录', purpose: '这次为什么这么改、踩了什么坑、复盘', not: '当前生效的契约' },
  { name: 'archive', title: '归档', purpose: '已被取代但仍需追溯的文档', not: '当前权威内容' },
]

export const DOC_DIR_NAMES = DOC_DIRS.map((d) => d.name)

export const LAYOUT_FILE = '.docs-layout.json'

/** Roles whose directory the scripts themselves traverse; rename them would desync checks. */
const MAPPABLE_ROLES = new Set(DOC_DIR_NAMES.filter((name) => !['deploy', 'notes', 'archive'].includes(name)))

/**
 * Optional per-repository layout: map a role onto an existing directory, declare a
 * role as N/A, or register extra directories. Missing file = the default skeleton,
 * so nothing changes for repositories that are happy with it.
 */
export function readLayout(root) {
  const candidates = [join(root, 'docs', LAYOUT_FILE), join(root, LAYOUT_FILE)]
  const file = candidates.find((candidate) => exists(candidate))
  if (!file) return { status: 'none', file: null, roles: {}, skip: [], extra: [], errors: [] }

  const rel = relPosix(root, file)
  const invalid = (errors) => ({ status: 'invalid', file, roles: {}, skip: [], extra: [], errors })
  let raw
  try {
    raw = loadJson(file, null)
  } catch (error) {
    return invalid([`${rel}：${error.message}`])
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid([`${rel}：顶层必须是对象`])

  const errors = []
  const known = new Set(DOC_DIR_NAMES)
  const roles = {}
  const skip = []
  const extra = []

  if (raw.version !== undefined && raw.version !== 1) errors.push(`${rel}：version 目前只支持 1`)

  if (raw.roles !== undefined) {
    if (!raw.roles || typeof raw.roles !== 'object' || Array.isArray(raw.roles)) {
      errors.push(`${rel}：roles 必须是 { 角色: 目录 } 对象`)
    } else {
      for (const [role, value] of Object.entries(raw.roles)) {
        const dir = normalizeLayoutDir(value)
        if (!known.has(role)) errors.push(`${rel}：roles 里的未知角色 “${role}”（可用：${DOC_DIR_NAMES.join('、')}）`)
        else if (!MAPPABLE_ROLES.has(role)) errors.push(`${rel}：角色 ${role} 由脚本按固定路径使用，不能改名；不需要请放进 skip`)
        else if (!dir) errors.push(`${rel}：角色 ${role} 的目录名无效`)
        else roles[role] = dir
      }
    }
  }

  if (raw.skip !== undefined) {
    if (!Array.isArray(raw.skip)) errors.push(`${rel}：skip 必须是角色名数组`)
    else {
      for (const role of raw.skip) {
        if (!known.has(role)) errors.push(`${rel}：skip 里的未知角色 “${role}”`)
        else if (!skip.includes(role)) skip.push(role)
      }
    }
  }

  if (raw.extra !== undefined) {
    if (!Array.isArray(raw.extra)) errors.push(`${rel}：extra 必须是数组`)
    else {
      for (const item of raw.extra) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          errors.push(`${rel}：extra 的条目必须是对象`)
          continue
        }
        const dir = normalizeLayoutDir(item.dir)
        if (!dir) {
          errors.push(`${rel}：extra 条目缺少有效的 dir`)
          continue
        }
        extra.push({
          name: dir,
          title: String(item.title ?? dir),
          purpose: String(item.purpose ?? '（未写职责）'),
          not: String(item.not ?? '—'),
        })
      }
    }
  }

  const effective = new Map()
  for (const dir of DOC_DIRS) {
    if (skip.includes(dir.name)) continue
    const name = roles[dir.name] ?? dir.name
    if (effective.has(name)) errors.push(`${rel}：目录 “${name}” 同时被 ${effective.get(name)} 和 ${dir.name} 使用`)
    else effective.set(name, dir.name)
  }
  for (const item of extra) {
    if (effective.has(item.name)) errors.push(`${rel}：extra 目录 “${item.name}” 与角色 ${effective.get(item.name)} 重名`)
  }

  return { status: errors.length ? 'invalid' : 'ok', file, roles, skip, extra, errors }
}

function normalizeLayoutDir(value) {
  if (typeof value !== 'string') return null
  const clean = toPosix(value.trim())
    .replace(/^\.?\/+/, '')
    .replace(/^docs\/+/, '')
    .replace(/\/+$/, '')
  if (!clean || clean.split('/').some((part) => part === '..' || part === '')) return null
  return clean
}

/** Built-in roles with layout overrides applied, then extras. Order drives doc map and index. */
export function resolveDocDirs(root) {
  const layout = readLayout(root)
  const entries = []
  const seen = new Set()
  for (const dir of DOC_DIRS) {
    if (layout.skip.includes(dir.name)) continue
    const name = layout.roles[dir.name] ?? dir.name
    if (seen.has(name)) continue
    seen.add(name)
    entries.push({ ...dir, name, role: dir.name, mapped: name !== dir.name, extra: false })
  }
  for (const item of layout.extra) {
    if (seen.has(item.name)) continue
    seen.add(item.name)
    entries.push({ name: item.name, role: null, title: item.title, purpose: item.purpose, not: item.not, mapped: false, extra: true })
  }
  return { layout, entries }
}

/** Files under docs/notes/ that are views or hand-written indexes rather than dated notes. */
export const NOTE_EXCLUDED = new Set(['timeline.md', 'phases.md', 'readme.md'])

export function timelinePath(root) {
  return join(root, 'docs', 'notes', 'timeline.md')
}

/** Split YAML frontmatter from body. Only flat `key: value` pairs are read. */
export function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/.exec(text)
  if (!match) return { data: {}, body: text, hasFrontmatter: false }
  const data = {}
  for (const line of match[1].split('\n')) {
    const pair = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim())
    if (pair) data[pair[1]] = pair[2].replace(/^['"]|['"]$/g, '').trim()
  }
  return { data, body: text.slice(match[0].length), hasFrontmatter: true }
}

export function stripFrontmatter(text) {
  return parseFrontmatter(text).body
}

/** Dated notes under docs/notes/, newest-first ordering is done by the caller. */
export function noteFiles(root) {
  const dir = join(root, 'docs', 'notes')
  if (!isDir(dir)) return []
  return listFiles(dir, { recursive: true, maxDepth: 2 })
    .filter((file) => file.name.endsWith('.md'))
    .filter((file) => !NOTE_EXCLUDED.has(file.name.toLowerCase()))
    .map((file) => {
      const text = readText(file.path) ?? ''
      const { data, body } = parseFrontmatter(text)
      return {
        file,
        rel: relPosix(join(root, 'docs'), file.path),
        date: (data.date ?? '').trim(),
        phase: (data.phase ?? '').trim(),
        title: firstHeading(body) ?? file.name.replace(/\.md$/, ''),
        summary: summarize(body),
      }
    })
}

function firstHeading(text) {
  for (const line of text.split('\n')) {
    const match = /^#\s+(.+?)\s*$/.exec(line)
    if (match) return match[1]
  }
  return null
}

/** Parse `YYYY-MM-DD` or `YYYY-MM-DD..YYYY-MM-DD`; anything else sorts last. */
function parseDateRange(value) {
  const single = /^(\d{4}-\d{2}-\d{2})$/.exec(value)
  if (single) return { start: single[1], end: single[1], label: single[1] }
  const range = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(value)
  if (range) return { start: range[1], end: range[2], label: `${range[1]} ~ ${range[2]}` }
  return null
}

/**
 * Timeline is a view derived from note frontmatter: facts stay in their notes,
 * this file is regenerated by `index` and never hand-edited.
 */
export function renderTimeline(root) {
  const notes = noteFiles(root)
  const lines = [
    '# 时间线',
    '',
    '由 `project-docs index` 从 `docs/notes/*.md` 的 frontmatter 生成，**不要手改**。',
    '事实写在各自的 note 里；这里只是按日期排出来的视图。',
    '',
  ]
  if (notes.length === 0) {
    lines.push('（暂无记录。新增 note 时在文件顶部写 `date: YYYY-MM-DD`。）', '')
    return lines.join('\n')
  }

  const dated = []
  const undated = []
  for (const note of notes) {
    const range = parseDateRange(note.date)
    if (range) dated.push({ ...note, ...range })
    else undated.push(note)
  }
  dated.sort((a, b) => (a.start === b.start ? a.rel.localeCompare(b.rel) : a.start < b.start ? 1 : -1))

  const byMonth = new Map()
  for (const note of dated) {
    const month = note.start.slice(0, 7)
    if (!byMonth.has(month)) byMonth.set(month, [])
    byMonth.get(month).push(note)
  }
  for (const [month, entries] of byMonth) {
    lines.push(`## ${month}`, '')
    for (const entry of entries) {
      const day = entry.start === entry.end ? entry.start.slice(5) : `${entry.start.slice(5)} ~ ${entry.end.slice(5)}`
      const phase = entry.phase ? ` · ${entry.phase}` : ''
      lines.push(`- **${day}**${phase} · [${entry.title}](${timelineLink(entry.rel)})${entry.summary ? ` — ${entry.summary}` : ''}`)
    }
    lines.push('')
  }
  if (undated.length) {
    lines.push('## 未标日期', '')
    for (const note of undated.sort((a, b) => a.rel.localeCompare(b.rel))) {
      const label = note.date === 'unknown' ? '（unknown）' : '（缺 date）'
      lines.push(`- ${label} · [${note.title}](${timelineLink(note.rel)})${note.summary ? ` — ${note.summary}` : ''}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

/** timeline.md sits inside docs/notes/, so links drop the notes/ prefix. */
function timelineLink(rel) {
  return rel.startsWith('notes/') ? rel.slice('notes/'.length) : rel
}

/**
 * Community/agent/meta Markdown that conventionally lives at the repository
 * root. These are not "extra docs to relocate": GitHub community-health files,
 * release and legal metadata, translated READMEs (`README-zh.md`, `README.zh-CN.md`)
 * and agent instruction files (`AGENTS.md`, `CLAUDE.md`).
 */
export const ROOT_KEEP_NAME =
  /^(agents?|readme|licen[cs]es?|copying|copyright|notice|authors?|contributors?|maintainers?|acknowledg(?:e)?ments?|cla|trademarks?|patents?|changelog|changes|news|history|releases?|contributing|code[-_]of[-_]conduct|security|support|governance|upgrading|install|faq|claude|gemini|copilot|pull[-_]request[-_]template|issue[-_]template)(?:[-_.].*)?$/i

export const ROOT_ALLOWED_MD = new Set([
  'agents.md',
  'readme.md',
  'contributing.md',
  'license.md',
  'changelog.md',
  'security.md',
  'code_of_conduct.md',
  'claude.md',
])

export const SECTION_NAMES = ['文档地图', '目录结构', '文档结构', '项目结构', 'documentation', 'docs', 'structure']

const SECTION_HEADING = '文档地图'

/**
 * Opt-out for mature repositories that hand-write a per-file map. With this
 * marker the map is checked for role coverage, not compared against the
 * generated table; `scaffold` leaves it alone unless --force-section is given.
 */
export const DOC_MAP_MARKER = '<!-- project-docs:doc-map -->'

/** The one table header `scaffold` writes; its presence marks a machine-managed map. */
export const DOC_MAP_TABLE_HEADER = '| 目录 | 放什么 | 不该放 |'

/**
 * A section is machine-managed when it carries the generated table header. A
 * repo's own "Documentation" section (Rails, tldraw have one in AGENTS.md) must
 * not be compared against the generated map or overwritten as drift.
 */
export function isGeneratedDocMapSection(sectionText) {
  return String(sectionText).includes(DOC_MAP_TABLE_HEADER)
}

/** Directory names from the resolved layout that the (hand-written) section never mentions. */
export function docMapMissingEntries(sectionText, root) {
  return resolveDocDirs(root)
    .entries.filter((entry) => !mentionsDir(sectionText, entry.name))
    .map((entry) => entry.name)
}

/**
 * A directory counts as mapped only in an explicit form: `notes/`, `docs/notes`
 * or `` `notes` ``. Bare prose ("notes 与 status") and look-alikes such as
 * `user-guide/` must not satisfy `guide/`.
 */
function mentionsDir(text, name) {
  const escaped = escapeRegExp(name)
  return (
    new RegExp(`(?:^|[^\\w-])${escaped}/`, 'm').test(text) ||
    new RegExp(`docs/${escaped}(?![\\w-])`, 'm').test(text) ||
    new RegExp(`\`${escaped}\``, 'm').test(text)
  )
}

const HEADING_NUMBER = /^\s*(?:\d{1,2}(?:[.．]\d{1,2})*[.．、)）]|[一二三四五六七八九十]+[、.．])\s*/

/** Heading text without its numbering or trailing punctuation, for comparison only. */
export function normalizeHeading(text) {
  return String(text)
    .trim()
    .replace(HEADING_NUMBER, '')
    .replace(/[\s：:。.、，,；;！!？?]+$/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * A heading matches when it equals a candidate, or extends it: "1. 文档地图与按需取用"
 * and "文档地图：怎么读" are the doc map, not a missing section. ASCII candidates
 * need a word boundary so "docs" does not match "docstring".
 */
function matchSectionHeading(heading, candidates) {
  const norm = normalizeHeading(heading)
  if (!norm) return null
  for (const candidate of candidates) {
    const want = normalizeHeading(candidate)
    if (!want) continue
    if (norm === want) return candidate
    if (/[^\x00-\x7f]/.test(want)) {
      if (norm.startsWith(want)) return candidate
    } else if (new RegExp(`^${escapeRegExp(want)}(?:[\\s:：\\-—–·/|、（(]).*$`).test(norm)) {
      return candidate
    }
  }
  return null
}

/** H2 headings outside fenced code, with byte offsets. */
function scanHeadings(text) {
  const lines = text.split('\n')
  const headings = []
  let inFence = false
  let offset = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence
    } else if (!inFence) {
      const match = /^##\s+(.+?)\s*$/.exec(line)
      if (match) headings.push({ index: i, start: offset, heading: match[1].trim() })
    }
    offset += line.length + 1
  }
  return headings
}

export function findSection(text, candidates = SECTION_NAMES) {
  const headings = scanHeadings(text)
  const hits = []
  for (const heading of headings) {
    if (matchSectionHeading(heading.heading, candidates)) hits.push(heading)
  }
  if (hits.length === 0) return { status: 'none', headings: [] }
  if (hits.length > 1) return { status: 'many', headings: hits.map((hit) => hit.heading) }

  return oneSection(text, headings, hits[0])
}

/** Pin a section by the heading the user actually saw, ignoring numbering/punctuation. */
export function findSectionByHeading(text, heading) {
  const wanted = normalizeHeading(heading)
  const headings = scanHeadings(text)
  const hits = headings.filter((item) => normalizeHeading(item.heading) === wanted)
  if (hits.length === 0) return { status: 'none', headings: [] }
  if (hits.length > 1) return { status: 'many', headings: hits.map((hit) => hit.heading) }
  return oneSection(text, headings, hits[0])
}

function oneSection(text, headings, hit) {
  const next = headings.find((heading) => heading.index > hit.index)
  const end = next ? next.start : text.length
  return { status: 'one', section: { ...hit, end, text: text.slice(hit.start, end) } }
}

/** Duplicate H2 titles, ignoring numbering, so a doubled doc map is visible. */
export function duplicateHeadings(text) {
  const seen = new Set()
  const duplicates = []
  for (const heading of scanHeadings(text)) {
    const key = normalizeHeading(heading.heading)
    if (!key) continue
    if (seen.has(key)) duplicates.push(heading.heading)
    else seen.add(key)
  }
  return duplicates
}

/** Replace a section's body in place, keeping every byte outside it. */
export function replaceSectionBody(text, section, body) {
  const before = text.slice(0, section.start)
  const after = text.slice(section.end)
  const rendered = `## ${section.heading}\n\n${body.trim()}\n`
  return before + rendered + (after.startsWith('\n') ? after : '\n' + after)
}

function insertAfterHeading(text, headingPattern) {
  const lines = text.split('\n')
  let offset = 0
  for (let i = 0; i < lines.length; i++) {
    if (headingPattern.test(lines[i])) {
      let end = text.length
      for (let j = i + 1; j < lines.length; j++) {
        if (/^##\s+/.test(lines[j])) {
          end = lines.slice(0, j).join('\n').length + 1
          break
        }
      }
      return { offset, end }
    }
    offset += lines[i].length + 1
  }
  return null
}

/** Insert a new section at the conventional place, or append at the end. */
export function insertSection(text, heading, body) {
  const rendered = `## ${heading}\n\n${body.trim()}\n`
  const prefer = insertAfterHeading(text, /^##\s+(项目简介|这是什么|怎么跑|快速开始|overview|quick ?start)/i)
  if (prefer) return text.slice(0, prefer.end) + '\n' + rendered + text.slice(prefer.end)
  const rules = insertAfterHeading(text, /^##\s+(规则|约定|rules|conventions)/i)
  if (rules) return text.slice(0, rules.offset) + rendered + '\n' + text.slice(rules.offset)
  const trimmed = text.replace(/\s*$/, '')
  return trimmed + '\n\n' + rendered
}

export function renderDocMap(root) {
  const rows = resolveDocDirs(root).entries.map((dir) => `| \`${dir.name}/\` | ${dir.purpose} | ${dir.not} |`)
  return [
    '`docs/` 按作用类型分区。新文档先在下表找到归属；找不到合适的目录时，先讨论是否真的需要新增，而不是随手建一个。',
    '',
    '| 目录 | 放什么 | 不该放 |',
    '|---|---|---|',
    ...rows,
    '',
    '完整清单见 [`docs/README.md`](docs/README.md)。根目录只放 `AGENTS.md`、`README.md`、`LICENSE`、`CONTRIBUTING*` 与构建/依赖清单，其余 Markdown 一律进 `docs/`。',
  ].join('\n')
}

export function renderSubprojects(embedded) {
  const rows = embedded.map((repo) => `| \`${repo.name}/\` | （一句话职责） | ${exists(join(repo.dir, 'AGENTS.md')) ? '有' : '无'} |`)
  return [
    '每个子目录都是独立仓库，各自提交、各自部署；本文件只写跨仓库的总则。',
    '',
    '| 目录 | 职责 | 自己的 AGENTS.md |',
    '|---|---|---|',
    ...rows,
    '',
    '在子仓库里开会话时，这里不会被加载——子仓库自己的 `AGENTS.md` 才是第一入口，可在那份文件头部指回本文件。',
  ].join('\n')
}

export function agentsTemplate({ name, type, embedded, root }) {
  const sections = [
    `# AGENTS.md`,
    '',
    `${name} 的站规与文档地图。在这里工作的 agent 与人都先看这一份。`,
    '',
    '## 这是什么',
    '',
    '（一句话说明：解决什么问题、给谁用。）',
    '',
    '## 怎么跑',
    '',
    '（构建、测试、启动的命令；没有代码就写“本目录只存放文档”。）',
    '',
    `## ${SECTION_HEADING}`,
    '',
    renderDocMap(root),
  ]
  if (type === 'docs-repo' || type === 'workspace') {
    sections.push('', '## 子项目', '', renderSubprojects(embedded))
  }
  sections.push(
    '',
    '## 规则',
    '',
    '- 改动入口、依赖、运行命令、环境变量时，同一次提交内更新 `README.md` 的对应小节。',
    '- 文档仓与代码仓分开时，跨仓改动两处都提交，并在提交信息里互相引用。',
    '- 部署一律走 `docs/deploy/` 的流程，不在会话里手工拼命令上线。',
    '- 不把凭据写进任何文档，只写变量名与位置。',
    '- 文档写当前状态；待办与缺陷进 `docs/status/`，历史留在 git 与 `docs/notes/`。',
    '',
    '## 环境与坑',
    '',
    '（只记会反复踩、且不写在文档里每次都要重查的问题：工具链、路径、沙箱、端口。）',
    '',
  )
  return sections.join('\n')
}

export function scratchTemplate({ name, root }) {
  return [
    '# AGENTS.md',
    '',
    `${name} 是素材/临时目录，不是代码仓库。`,
    '',
    `## ${SECTION_HEADING}`,
    '',
    renderDocMap(root),
    '',
    '## 规则',
    '',
    '- 这里的东西可能是过程产物，删改前先确认是否还需要。',
    '- 有长期价值的结论请挪进正式项目的 `docs/`，不要留在这里。',
    '',
  ].join('\n')
}

export function readmeTemplate({ name, type, embedded }) {
  const lines = [
    `# ${name}`,
    '',
    '（一句话：这是什么、给谁用。）',
    '',
    '## 怎么跑',
    '',
    '```sh',
    '# 安装 / 构建 / 启动',
    '```',
    '',
    '## 目录地图',
    '',
    '- `docs/` —— 设计与使用文档，入口是 [`docs/README.md`](docs/README.md)。',
  ]
  if (type === 'docs-repo' || type === 'workspace') {
    for (const repo of embedded) lines.push(`- \`${repo.name}/\` —— 独立仓库，见其自己的 \`AGENTS.md\`。`)
  }
  lines.push('', '## 许可', '', '（如有。）', '')
  return lines.join('\n')
}

function summarize(text) {
  const lines = text.split('\n').map((line) => line.trim())
  const quote = lines.find((line) => line.startsWith('>') && line.length > 2)
  if (quote) return quote.replace(/^>\s*/, '').slice(0, 80)
  const prose = lines.find((line) => line && !line.startsWith('#') && !line.startsWith('```') && !line.startsWith('|') && !line.startsWith('-'))
  if (prose) return prose.slice(0, 80)
  const heading = lines.find((line) => line.startsWith('# '))
  return heading ? heading.replace(/^#\s*/, '').slice(0, 80) : ''
}

export function renderIndex(root) {
  return [
    '# docs',
    '',
    '本目录按作用类型分区。下面标记块由 `project-docs index` 生成，块内不要手改；块外可以写本仓自己的说明。',
    '',
    INDEX_START,
    '',
    renderIndexBlock(root).trim(),
    '',
    INDEX_END,
    '',
  ].join('\n')
}

export const INDEX_START = '<!-- project-docs:index:start -->'
export const INDEX_END = '<!-- project-docs:index:end -->'

/** The generated part of docs/README.md, without the file's heading and hand-written prose. */
export function renderIndexBlock(root) {
  const lines = []
  for (const dir of resolveDocDirs(root).entries) {
    const dirPath = join(root, 'docs', dir.name)
    lines.push(`## ${dir.name} — ${dir.purpose}`, '')
    const files = isDir(dirPath)
      ? listFiles(dirPath, { recursive: true, maxDepth: 2 })
          .filter((file) => file.name.endsWith('.md'))
          // timeline.md is a generated view; the bullet below announces it, no need to list it as a note.
          .filter((file) => !(dir.role === 'notes' && file.name.toLowerCase() === 'timeline.md'))
      : []
    if (files.length === 0) {
      lines.push('（暂无）')
      // Keep the timeline bullet out of the paragraph above it.
      if (dir.role === 'notes') lines.push('')
    } else {
      for (const file of files) {
        const rel = relPosix(join(root, 'docs'), file.path)
        const summary = indexSummary(file.path)
        lines.push(`- [${file.name.replace(/\.md$/, '')}](${rel})${summary}`)
      }
    }
    if (dir.role === 'notes') {
      lines.push('- 时间线：`notes/timeline.md`（由 `index` 生成，按 note 的 `date` 排序）')
    }
    lines.push('')
  }
  return lines.join('\n')
}

/** `purpose` / `read_when` frontmatter beats a first-sentence guess. */
function indexSummary(file) {
  const { data, body } = parseFrontmatter(readText(file) ?? '')
  const purpose = (data.purpose ?? '').trim()
  const readWhen = (data.read_when ?? data['read-when'] ?? '').trim()
  const summary = purpose || summarize(body)
  const parts = []
  if (summary) parts.push(` — ${summary}`)
  if (readWhen) parts.push(`（何时读：${readWhen}）`)
  return parts.join('')
}

/**
 * Merge freshly generated content into docs/README.md:
 *  - markers present: rewrite only the block, keep hand-written prose;
 *  - exact match: no change;
 *  - legacy generated index: upgrade to the marked format;
 *  - anything else: `unmarked` — hand-maintained, the caller decides whether to overwrite.
 */
export function mergeIndex(current, root) {
  const full = renderIndex(root)
  if (current === undefined) return { status: 'create', content: full }
  if (current.includes(INDEX_START) && current.includes(INDEX_END)) {
    const start = current.indexOf(INDEX_START)
    const end = current.indexOf(INDEX_END, start)
    if (end !== -1) {
      const merged = `${current.slice(0, start + INDEX_START.length)}\n\n${renderIndexBlock(root).trim()}\n\n${current.slice(end)}`
      return { status: merged === current ? 'unchanged' : 'update', content: merged }
    }
  }
  if (current.trim() === full.trim()) return { status: 'unchanged', content: current }
  if (isLegacyIndex(current)) return { status: 'upgrade', content: full }
  return { status: 'unmarked', content: full }
}

function isLegacyIndex(text) {
  return /^#\s*docs\b/i.test(text.trimStart()) && text.includes('由 `project-docs index` 生成')
}

const KEYWORDS = {
  deploy: /部署|发布|上线|回滚|运维|环境清单|deploy|release|rollback|ops/i,
  design: /方案|设计|架构|选型|技术方案|汇报|报告|design|architecture|adr|草案/i,
  guide: /手册|指南|教程|上手|使用说明|操作流程|guide|manual|tutorial|how-?to/i,
  reference: /接口|字段|字典|配置项|参数|术语|公式|变量|定义|数据字典|api|schema|reference/i,
  conventions: /约定|规范|编码风格|提交规范|命名|convention|style ?guide|standard/i,
  notes: /复盘|分析|进展|日报|周报|决策记录|调查|记录|postmortem|memo|note|retro/i,
}

const LEAVE_EXT = /\.(xlsx|xls|csv|pdf|png|jpe?g|gif|svg|zip|7z|rar|docx?|pptx?|py|sh|ps1|bat|exe|dll|json|ya?ml)$/i
/** Phase/milestone snapshots and dated reports are records, not design docs. */
const SNAPSHOT_NAME = /^(?:phase|stage|milestone|sprint|迭代|阶段|里程碑)[\s._-]*\d+/i
const DATED_NAME = /(?:^|[\s._-])(?:19|20)\d{2}[-_.]?(?:0[1-9]|1[0-2])[-_.]?(?:0[1-9]|[12]\d|3[01])(?:[\s._-]|$)/

/**
 * File names are a stronger signal than prose keyword counts: a license text
 * mentions "GPL" not "design", and CHANGES.md reads like release notes. Name
 * hints run before content scoring so suggestions stay predictable.
 */
const NAME_HINTS = [
  [/(bench|benchmark|performance|metric)/i, 'reference'],
  [/(design|architecture|adr|rfc|proposal)/i, 'design'],
  [/(deploy|release|install|setup|build|upgrading)/i, 'deploy'],
  [/(guide|tutorial|how-?to|manual|usage|quick-?start|faq|handbook|onboarding)/i, 'guide'],
  [/(reference|api|schema|dictionary)/i, 'reference'],
  [/(convention|style|format|lint|commit|review|policy|governance)/i, 'conventions'],
  [/(note|todo|plan|status|progress|roadmap|backlog|retro)/i, 'notes'],
]

function nameHint(name) {
  const stem = name.replace(/\.md$/i, '')
  for (const [pattern, dir] of NAME_HINTS) if (pattern.test(stem)) return dir
  return null
}

/** Which docs/ directory best fits this text? Used for memory extraction hints. */
export function suggestDir(text) {
  const sample = String(text).slice(0, 4000)
  const scored = Object.entries(KEYWORDS)
    .map(([dir, regex]) => ({ dir, hits: (sample.match(new RegExp(regex.source, 'gi')) ?? []).length }))
    .sort((a, b) => b.hits - a.hits)
  return scored[0] && scored[0].hits > 0 ? scored[0].dir : 'notes'
}

/** Where a suggested role actually lives, or null when the layout skips it. */
export function suggestDocDir(root, text) {
  const role = suggestDir(text)
  const slot = resolveDocDirs(root).entries.find((entry) => entry.role === role || entry.name === role)
  return slot ? slot.name : null
}

/** Heuristic classification for one candidate path. The agent reviews the result. */
export function classify(root, absolutePath) {
  const rel = toPosix(relative(root, absolutePath))
  const name = basename(absolutePath)
  if (rel.startsWith('docs/')) return { action: 'leave', reason: '已在 docs/ 内' }
  if (rel.startsWith('.')) return { action: 'leave', reason: '隐藏文件/目录' }
  if (!isFileish(absolutePath)) return { action: 'leave', reason: '目录' }
  if (LEAVE_EXT.test(name)) return { action: 'leave', reason: '二进制/数据/脚本' }

  const inRoot = !rel.includes('/')
  if (inRoot && ROOT_KEEP_NAME.test(name)) return { action: 'keep-root', reason: '根目录准入文件（社区/元信息）' }
  if (!name.endsWith('.md')) return { action: 'leave', reason: '非 Markdown' }
  if (SNAPSHOT_NAME.test(name) || DATED_NAME.test(name)) {
    if (SNAPSHOT_NAME.test(name)) {
      const history = resolveDocDirs(root).entries.find(
        (entry) => entry.extra && /histor|milestone|阶段|历史/i.test(`${entry.name} ${entry.title}`),
      )
      if (history) {
        const target = `docs/${history.name}/${name}`
        return { action: `move:${target}`, target, reason: '阶段/里程碑快照，归入声明的历史目录', confidence: 0.6 }
      }
    }
    return {
      action: 'needs-review',
      reason: '文件名像阶段/日期快照，确认放 docs/notes/、docs/status/ 或 docs/archive/',
      confidence: 0.5,
    }
  }

  const text = readText(absolutePath) ?? ''
  const hint = nameHint(name)
  const dir = hint ?? suggestDir(`${name}\n${text}`)
  const sample = `${name}\n${text.slice(0, 4000)}`
  const regex = KEYWORDS[dir]
  const hits = regex ? (sample.match(new RegExp(regex.source, 'gi')) ?? []).length : 0
  if (hits === 0 && !hint) return { action: 'needs-review', reason: '没有命中任何类型关键词', confidence: 0.2 }
  const slot = resolveDocDirs(root).entries.find((entry) => entry.role === dir || entry.name === dir)
  if (!slot) return { action: 'needs-review', reason: `${dir} 在 .docs-layout.json 中被跳过`, confidence: 0.4 }
  const confidence = hint ? 0.7 : hits >= 2 ? 0.8 : 0.6
  const target = `docs/${slot.name}/${name}`
  const reason = hint ? `文件名指向 ${dir}` : `命中 ${hits} 个 ${dir} 关键词`
  return { action: `move:${target}`, target, reason, confidence }
}

function isFileish(file) {
  return /\.\w+$/.test(file)
}
