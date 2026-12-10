import { dirname, relative, resolve } from 'node:path'
import { exists, readText, toPosix } from './common.mjs'

const SKIP_PROTOCOL = /^[a-z][a-z0-9+.-]*:/i
/** Bare host names in link targets (`youtube.com/...`) are external, not repo paths. */
const BARE_HOST =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.(?:com|org|net|io|dev|co|cn|app|ai|me|xyz|info|edu|gov|so|sh|ly|to|gg|tv|site|page)(?:[/?#]|$)/i
/** `ENGLISH_VERSION_URL` style template placeholders expanded by the docs build. */
const ENV_PLACEHOLDER = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/

/**
 * Relative Markdown links and images outside fenced/inline code. Anchors,
 * absolute paths and external URLs are returned as null targets and ignored.
 * This is a lint, not a Markdown parser: reference-style usages are skipped.
 */
export function markdownLinks(file, text) {
  const links = []
  const lines = text.split('\n')
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    line = line.replace(/`[^`]*`/g, (match) => ' '.repeat(match.length))

    const definition = /^\s{0,3}\[[^\]]+\]:\s*(<[^>]+>|\S+)/.exec(line)
    if (definition) {
      // Rustdoc intra-doc links (`[`T`]: crate::T`, `[x]: macro@crate::x`) are
      // reference definitions for rustdoc, not file paths.
      const rawTarget = unwrap(definition[1])
      const intraDoc = !rawTarget.includes('/') && (rawTarget.includes('::') || rawTarget.includes('@'))
      const path = intraDoc ? null : cleanTarget(definition[1])
      if (path) links.push({ line: i + 1, raw: rawTarget, path })
    }

    const inline = /!?\[[^\]]*\]\(\s*(<[^>\n]*>|[^)\s]+)(?:\s+["'][^"']*["'])?\s*\)/g
    let match
    while ((match = inline.exec(line))) {
      const path = cleanTarget(match[1])
      if (path) links.push({ line: i + 1, raw: unwrap(match[1]), path })
    }
  }
  return links
}

function unwrap(value) {
  const trimmed = value.trim()
  return trimmed.startsWith('<') && trimmed.endsWith('>') ? trimmed.slice(1, -1).trim() : trimmed
}

function cleanTarget(raw) {
  const value = unwrap(raw)
  if (!value) return null
  if (value.startsWith('#') || value.startsWith('//') || value.startsWith('/')) return null
  if (SKIP_PROTOCOL.test(value)) return null
  if (value.includes('{{') || value.includes('${') || value.includes('{')) return null
  if (/^\.{3,}$|^…+$/.test(value)) return null // an ellipsis used as "see the docs"
  if (ENV_PLACEHOLDER.test(value)) return null
  if (BARE_HOST.test(value)) return null
  const withoutQuery = value.split('#')[0].split('?')[0]
  if (!withoutQuery) return null
  try {
    return decodeURIComponent(withoutQuery)
  } catch {
    return withoutQuery
  }
}

/** Broken relative links for a list of `{ path, rel }` Markdown files. */
export function brokenLinks(files) {
  const broken = []
  for (const file of files) {
    const text = readText(file.path) ?? ''
    for (const link of markdownLinks(file.path, text)) {
      if (!exists(resolve(dirname(file.path), link.path))) broken.push({ file, ...link })
    }
  }
  return broken
}

/**
 * Links whose relative target changes because the containing file, the linked
 * file, or both move. `fileMoves` covers files that appear at a new path (move
 * and copy); `targetMoves` only the ones that disappear from the old path.
 * Only a genuinely different relative path is reported; `to: null` means archived.
 */
export function affectedReferences(files, { fileMoves = [], targetMoves = [] } = {}) {
  const filesByOld = new Map(fileMoves.filter((move) => move.to).map((move) => [resolve(move.from), move]))
  const targetsByOld = new Map(targetMoves.map((move) => [resolve(move.from), move]))
  const hits = []
  for (const file of files) {
    const fileMove = filesByOld.get(resolve(file.path))
    const text = readText(file.path) ?? ''
    for (const link of markdownLinks(file.path, text)) {
      const oldTarget = resolve(dirname(file.path), link.path)
      const targetMove = targetsByOld.get(oldTarget)
      if (!fileMove && !targetMove) continue
      const newFile = fileMove?.to ?? file.path
      const newTarget = targetMove ? targetMove.to : oldTarget
      const before = toPosix(relative(dirname(file.path), oldTarget))
      const after = newTarget ? toPosix(relative(dirname(newFile), newTarget)) : null
      if (before === after) continue
      const suffix = linkSuffix(link.raw)
      hits.push({
        file,
        line: link.line,
        target: link.raw,
        from: oldTarget,
        to: newTarget,
        // An angle-bracket destination contains the fragment/query too: <a b.md#sec>.
        expected: after === null ? null : needsAngle(after) ? `<${after}${suffix}>` : `${after}${suffix}`,
        archived: Boolean(targetMove && !targetMove.to),
      })
    }
  }
  return hits
}

function needsAngle(value) {
  return /[\s()<>]/.test(value)
}

function linkSuffix(raw) {
  const at = raw.search(/[?#]/)
  return at === -1 ? '' : raw.slice(at)
}
