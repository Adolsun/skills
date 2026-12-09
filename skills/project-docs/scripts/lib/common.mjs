import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export const utf8 = 'utf8'

export function readText(file) {
  try {
    const buf = readFileSync(file)
    // Normalize newlines so CRLF files parse and compare the same as LF ones.
    return buf.toString(utf8).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  } catch {
    return undefined
  }
}

export function readBytes(file) {
  try {
    return readFileSync(file)
  } catch {
    return undefined
  }
}

/** Byte-for-byte equality, used after copying a file. Never decode first. */
export function sameBytes(a, b) {
  const left = readBytes(a)
  const right = readBytes(b)
  return Boolean(left && right && left.equals(right))
}

export function writeText(file, text) {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text, utf8)
}

export function exists(file) {
  return existsSync(file)
}

export function isDir(file) {
  try {
    return statSync(file).isDirectory()
  } catch {
    return false
  }
}

export function isFile(file) {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

export function sizeOf(file) {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
}

export function removeFile(file) {
  try {
    unlinkSync(file)
    return true
  } catch {
    return false
  }
}

export function listEntries(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
}

export function listFiles(dir, { recursive = false, maxDepth = 2 } = {}) {
  const out = []
  const walk = (current, depth) => {
    for (const entry of listEntries(current)) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        if (recursive && depth < maxDepth) walk(full, depth + 1)
        continue
      }
      out.push({ name: entry.name, path: full, size: sizeOf(full) })
    }
  }
  walk(dir, 0)
  return out.sort((a, b) => a.path.localeCompare(b.path))
}

export function sha256(text) {
  return createHash('sha256').update(text, utf8).digest('hex')
}

export function toPosix(value) {
  return value.split(sep).join('/')
}

export function relPosix(root, file) {
  return toPosix(relative(root, file)) || '.'
}

export function assertInside(root, target) {
  const r = resolve(root)
  const t = resolve(target)
  if (t === r) return t
  if (!t.startsWith(r + sep)) throw new Error(`路径越界：${target} 不在 ${root} 内`)
  return t
}

export function loadJson(file, fallback) {
  const text = readText(file)
  if (text === undefined) return fallback
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`${relPosix(process.cwd(), file)} 不是合法 JSON：${error.message}`)
  }
}

export function saveJson(file, value) {
  writeText(file, JSON.stringify(value, null, 2) + '\n')
}

const SECRET_PATTERNS = [
  [/sk-[A-Za-z0-9_-]{16,}/g, 'sk-«redacted»'],
  [/gh[pousr]_[A-Za-z0-9]{20,}/g, 'gh«redacted»'],
  [/xox[baprs]-[A-Za-z0-9-]{10,}/g, 'xox«redacted»'],
  [/AKIA[0-9A-Z]{16}/g, 'AKIA«redacted»'],
  [/(Bearer\s+)[A-Za-z0-9._~+/-]{20,}=*/g, '$1«redacted»'],
  [/((?:api[_-]?key|token|secret|password|passwd|authToken|cookie)["'\s:=]{1,6})[A-Za-z0-9._~+/=-]{16,}/gi, '$1«redacted»'],
]

export function redact(text) {
  let out = text
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement)
  return out
}

/** Strip CRLF, WorkBuddy's RAW_JSON tail, and trailing whitespace runs. */
export function normalizeMarkdown(text) {
  let out = text.replace(/\r\n/g, '\n')
  const raw = out.indexOf('<!-- RAW_JSON_START')
  if (raw !== -1) out = out.slice(0, raw)
  return out.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim()
}

export function git(root, args) {
  try {
    const result = spawnSync('git', ['-C', root, ...args], {
      encoding: utf8,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    })
    if (result.error || result.status !== 0) return null
    return result.stdout
  } catch {
    return null
  }
}

/**
 * Parse `--flag value` / `--flag=value` / `--flag`.
 * `booleans` lists flags that never consume the next token, so `check --apply D:\x`
 * cannot swallow the directory as the flag's value.
 */
export function parseArgs(argv, booleans = []) {
  const booleanSet = new Set(booleans)
  const args = { _: [] }
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token.startsWith('--')) {
      const body = token.slice(2)
      const eq = body.indexOf('=')
      if (eq !== -1) {
        args[body.slice(0, eq)] = body.slice(eq + 1)
        continue
      }
      if (booleanSet.has(body)) {
        args[body] = true
        continue
      }
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
        args[body] = next
        i++
      } else {
        args[body] = true
      }
    } else {
      args._.push(token)
    }
  }
  return args
}

export function stamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  )
}

export function iso(date = new Date()) {
  return date.toISOString()
}

/** Render aligned columns; wide CJK text is padded by display width, not length. */
export function renderTable(headers, rows) {
  if (!rows.length) return '  （空）'
  const width = (value) => {
    let w = 0
    for (const ch of String(value)) {
      const code = ch.codePointAt(0)
      w += code >= 0x1100 && (code <= 0x115f || (code >= 0x2e80 && code <= 0xa4cf) || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xfe30 && code <= 0xfe6f) || (code >= 0xff00 && code <= 0xff60) || (code >= 0xffe0 && code <= 0xffe6)) ? 2 : 1
    }
    return w
  }
  const pad = (value, target) => String(value) + ' '.repeat(Math.max(0, target - width(value)))
  const widths = headers.map((h, i) => Math.max(width(h), ...rows.map((r) => width(r[i] ?? ''))))
  const line = (cells) => '  ' + cells.map((cell, i) => pad(cell ?? '', widths[i])).join('  ')
  return [line(headers), '  ' + widths.map((w) => '-'.repeat(w)).join('  '), ...rows.map(line)].join('\n')
}

export function isAbsolutePath(value) {
  return isAbsolute(value)
}

export { join, resolve, dirname, relative, sep }
