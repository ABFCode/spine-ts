// Port of util.go + Go's `path` package helpers (POSIX, slash-separated).

/** Is there nothing to clean: no slash at an end, no empty part, no `.` or `..`? */
function isClean(p: string): boolean {
  let from = 0
  let dots = 0
  for (let i = 0; i <= p.length; i++) {
    const c = i === p.length ? 47 : p.charCodeAt(i)
    if (c === 46) dots++
    else if (c === 47) {
      if (i - from === dots && dots <= 2) return false
      from = i + 1
      dots = 0
    }
  }
  return true
}

/** Go path.Clean — lexical cleanup of a slash path. */
export function posixClean(p: string): string {
  if (p === '') return '.'
  if (isClean(p)) return p
  const rooted = p[0] === '/'
  const out: string[] = []
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (out.length && out[out.length - 1] !== '..') out.pop()
      else if (!rooted) out.push('..')
    } else {
      out.push(seg)
    }
  }
  const res = (rooted ? '/' : '') + out.join('/')
  return res === '' ? '.' : res
}

/** Go path.Join — join non-empty parts then Clean. */
export function posixJoin(...parts: string[]): string {
  const joined = parts.filter((p) => p !== '').join('/')
  return joined === '' ? '' : posixClean(joined)
}

/** Go path.Dir. */
export function posixDir(p: string): string {
  const i = p.lastIndexOf('/')
  const dir = i < 0 ? '' : p.slice(0, i)
  return posixClean(dir === '' ? (i < 0 ? '.' : '/') : dir)
}

/** Go path.Ext. */
export function posixExt(p: string): string {
  for (let i = p.length - 1; i >= 0 && p[i] !== '/'; i--) {
    if (p[i] === '.') return p.slice(i)
  }
  return ''
}

/**
 * True for hrefs that leave the archive: any URI with a scheme ('https:',
 * 'data:', 'mailto:', 'tel:', …) or a protocol-relative '//' URL. Internal
 * hrefs/srcs in parsed blocks, TOC, and spine are archive-root-relative
 * canonical paths — this predicate is the supported way to tell them apart.
 */
const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
export function isExternalHref(href: string): boolean {
  return hasScheme(withoutHidden(href))
}

function hasScheme(href: string): boolean {
  // ':'-free hrefs (the overwhelming majority) skip the regex — this sits on
  // the per-href resolution hot path.
  if (!href.includes(':')) return href.startsWith('//')
  return SCHEME_RE.test(href)
}

/** What a browser skips in an address: `java&#10;script:` runs a script as well. */
const withoutHidden = (href: string): string =>
  href.charCodeAt(0) <= 32 || /[\t\n\r]/.test(href) ? href.replace(/[\t\n\r]/g, '').replace(/^[\0-\x20]+/, '') : href

/**
 * Percent-decode the path of an internal href, so `my%20pic.png` names the
 * archive entry `my pic.png`. Escaped `#`, `?`, `:` and `/` stay escaped:
 * decoding them would change how the resulting href string itself parses
 * (`%23` would start a fragment, `javascript%3A` would become a scheme).
 * Invalid escapes leave the path as written.
 */
export function decodeHrefPath(path: string): string {
  if (!path.includes('%')) return path
  try {
    return path
      .split(/(%23|%3f|%3a|%2f)/i)
      .map((part, i) => (i % 2 === 1 ? part.toUpperCase() : decodeURIComponent(part)))
      .join('')
  } catch {
    return path
  }
}

/** The canonical (href-form) path of an archive entry name; see decodeHrefPath. */
export function canonicalEntryPath(name: string): string {
  const escaped = name.replace(/[#?:]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
  return posixClean(decodeHrefPath(escaped.replace(/^\//, '')))
}

/** Fragment as an element id: hrefs escape it, `id` attributes do not. */
export function decodeFragment(fragment: string): string {
  if (!fragment.includes('%')) return fragment
  try {
    return decodeURIComponent(fragment)
  } catch {
    return fragment
  }
}

/** The archive path an href leads to from a file in folder `base`: decodes its
 *  path, and keeps any #fragment. */
export function resolvePath(base: string, href: string): string {
  href = withoutHidden(href).trim() // as in a URL
  if (href === '') return ''
  if (hasScheme(href)) return href
  const hashIdx = href.indexOf('#')
  // a backslash is a slash in a URL, and in the paths that Windows tools write
  const path = hashIdx === -1 ? href : href.slice(0, hashIdx)
  const ref = decodeHrefPath(path.replace(/\\/g, '/'))
  const frag = hashIdx === -1 ? '' : href.slice(hashIdx)
  const plain = base === '.' ? ref : `${base}/${ref}`
  if (isClean(plain)) return plain + frag
  // As in a URL, `/` is the root of the book and `..` cannot climb above it.
  return posixClean(ref.startsWith('/') ? ref : `/${base}/${ref}`).slice(1) + frag
}

/** Splits "path#id" -> [path, id]. */
export function splitHrefAnchor(href: string): [string, string] {
  const i = href.indexOf('#')
  return i === -1 ? [href, ''] : [href.slice(0, i), href.slice(i + 1)]
}

export function anchorKey(href: string, id: string): string {
  return href === '' ? '#' + id : href + '#' + id
}

// Non-crypto stable id (cyrb53). Chunk/TOC ids are opaque but must not
// collide within a book: at 32 bits a ~10k-chunk book had a ~1% collision
// chance; at 53 bits it is negligible. Parts are NUL-joined so ('ab','c')
// and ('a','bc') hash differently.
export function stableId(...parts: string[]): string {
  return 'id_' + hash53(parts.join(String.fromCharCode(0)))
}

/** An id that must stay unique across many books: 106 bits, not 53. */
export function globalId(...parts: string[]): string {
  const str = parts.join(String.fromCharCode(0))
  // two of the above with different seeds, in one pass: this is the whole text
  let [a1, a2, b1, b2] = [SEED_1, SEED_2, SEED_1 ^ 1, SEED_2 ^ 1]
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    a1 = Math.imul(a1 ^ ch, 2654435761)
    a2 = Math.imul(a2 ^ ch, 1597334677)
    b1 = Math.imul(b1 ^ ch, 2654435761)
    b2 = Math.imul(b2 ^ ch, 1597334677)
  }
  return finish53(a1, a2) + finish53(b1, b2)
}

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'))
const SEED_1 = 0xdeadbeef | 0
const SEED_2 = 0x41c6ce57

function hash53(str: string): string {
  let h1 = SEED_1
  let h2 = SEED_2
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  return finish53(h1, h2)
}

function finish53(h1: number, h2: number): string {
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507)
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507)
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  // 21 bits and 32
  return HEX[(h2 >>> 16) & 31] + HEX[(h2 >>> 8) & 255] + HEX[h2 & 255] + HEX[h1 >>> 24] + HEX[(h1 >>> 16) & 255] + HEX[(h1 >>> 8) & 255] + HEX[h1 & 255]
}

const EXT_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.xhtml': 'application/xhtml+xml',
  '.html': 'text/html',
  '.htm': 'text/html',
  '.css': 'text/css',
  '.ncx': 'application/x-dtbncx+xml',
  '.opf': 'application/oebps-package+xml',
}

export function mediaTypeFromHref(href: string): string {
  return EXT_TYPES[posixExt(href).toLowerCase()] ?? ''
}

// Linear text-trimming helpers — ReDoS-safe replacements for `$`-anchored and
// around-newline whitespace regexes that backtrack polynomially on long
// runs of attacker-controlled whitespace (a book paragraph of 1M spaces is a
// valid EPUB). Also faster than the regex on the text-extraction hot path.

/** Drop trailing characters that appear in `set`. Replaces `/[set]+$/`. */
export function trimTrailing(s: string, set: string): string {
  let end = s.length
  while (end > 0 && set.indexOf(s[end - 1]) !== -1) end--
  return end === s.length ? s : s.slice(0, end)
}

// Collapse literal spaces adjacent to a newline down to the newline itself —
// the linear equivalent of the ` *\n *` global replace (a block comment can't
// hold that pattern: its slash-star closes the comment).
export function collapseSpacesAroundNewlines(s: string): string {
  if (!s.includes('\n') || (!s.includes(' \n') && !s.includes('\n '))) return s // one letter is found much faster
  const lines = s.split('\n')
  return lines
    .map((line, i) => {
      let from = 0
      if (i > 0) while (line.charCodeAt(from) === 32) from++
      const rest = from === 0 ? line : line.slice(from)
      return i < lines.length - 1 ? trimTrailing(rest, ' ') : rest
    })
    .join('\n')
}

/** What the `epub:type` attribute may be called: `<html>` can bind other prefixes. */
export function epubTypeNames(attrs: Record<string, string>): string[] {
  const names = new Set(['epub:type'])
  for (const name in attrs) {
    if (attrs[name] === 'http://www.idpf.org/2007/ops' && name.startsWith('xmlns:')) names.add(`${name.slice(6)}:type`)
  }
  return [...names]
}

export function epubTypeOf(attrs: Record<string, string>, names: readonly string[]): string | undefined {
  for (const name of names) if (attrs[name]) return attrs[name]
  return undefined
}

/** 'text/ch1.xhtml' viewing 'images/x.png' -> '../images/x.png'. */
export function relativizeHref(target: string, baseHref: string): string {
  if (target === '' || isExternalHref(target)) {
    return target // external scheme or empty
  }
  const hash = target.indexOf('#')
  const path = hash === -1 ? target : target.slice(0, hash)
  const frag = hash === -1 ? '' : target.slice(hash)
  if (path === '') return target // pure fragment
  if (path === baseHref) return frag || path.slice(path.lastIndexOf('/') + 1) // same document
  const baseParts = baseHref.split('/')
  baseParts.pop() // drop filename
  const targetParts = path.split('/')
  let common = 0
  while (
    common < baseParts.length &&
    common < targetParts.length - 1 &&
    baseParts[common] === targetParts[common]
  ) {
    common++
  }
  const ups = baseParts.length - common
  const rel = '../'.repeat(ups) + targetParts.slice(common).join('/')
  return rel + frag
}
