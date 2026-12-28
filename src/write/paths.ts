// Names of files in the archive: which are possible, and which are taken.
import { SpineError } from '../errors'
import { isExternalHref, posixClean } from '../util'
import type { ResolvedSpec } from './model'

export function invalid(message: string): never {
  throw new SpineError('invalid_spec', `invalid epub spec: ${message}`)
}

/** A normalized relative path that can name a zip entry. */
export function isArchivePath(href: string): boolean {
  return (
    href !== '' &&
    !/[\\?#\u0000-\u001f\u007f]/u.test(href) &&
    !href.startsWith('/') &&
    href !== '..' &&
    !href.startsWith('../') &&
    posixClean(href) === href &&
    !isExternalHref(href)
  )
}

const WRITER_ENTRIES = new Set(['mimetype', 'META-INF/container.xml', 'content.opf'])

/** Why the writer cannot give a file this path. */
export function pathProblem(href: string, allowMetaInf = false): string | undefined {
  if (isExternalHref(href)) return 'must be inside the archive'
  if (!isArchivePath(href)) return 'must be a clean archive path'
  if (!allowMetaInf && openedPath(href).toLowerCase().startsWith('meta-inf/')) return 'cannot use the reserved META-INF directory'
  if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(href)) return 'must be a clean archive path'
  if (/%25[0-9a-f]{2}/i.test(href)) return 'is escaped twice'
  if (/\p{Surrogate}/u.test(href)) return 'has half a character'
  if (WRITER_ENTRIES.has(openedPath(href))) return 'is owned by writeEpub'
  // object keys to the zip library: a number would come before the mimetype
  if (/^\d+$/.test(href) || href === '__proto__') return 'needs a real file name'
  // a drive letter of Windows, folders without end, and what a zip can name
  if (/^[a-z]:/i.test(openedPath(href))) return 'must be inside the archive'
  if (href.length > MAX_PATH || href.split('/').length > MAX_FOLDERS) return 'is too long'
  return undefined
}

/** Escapes that decode: whole, valid UTF-8 characters. Not the slash, which
 *  readers keep escaped. */
const ESCAPED = new RegExp(
  '(?:' +
    [
      '%(?!2f)[0-7][0-9a-f]',
      '%(?:c[2-9a-f]|d[0-9a-f])%[89ab][0-9a-f]',
      '%(?:e0%[ab]|e[1-9abcef]%[89ab]|ed%[89])[0-9a-f]%[89ab][0-9a-f]',
      '%(?:f0%[9ab]|f[1-3]%[89ab]|f4%8)[0-9a-f]%[89ab][0-9a-f]%[89ab][0-9a-f]',
    ].join('|') +
    ')+',
  'gi',
)

/** Far above any real book: a page links others with one `../` per folder. */
const MAX_FOLDERS = 64
const MAX_PATH = 4096

/** The one file an href can open, however it is escaped. Readers differ in how
 *  often they decode a name, so names that ever become equal are the same. */
export function openedPath(href: string): string {
  let path = href
  for (let i = 0; i < 5 && path.includes('%'); i++) {
    const decoded = path.replace(ESCAPED, decodeURIComponent)
    if (decoded === path) break
    path = decoded
  }
  return path.replace(/%2f/g, '%2F')
}

/** The files of a book. A name counts as a reader opens it: "a b.xhtml" and
 *  "a%20b.xhtml" are one. */
export class Paths {
  private taken = new Set<string>()

  check(href: string, kind: string, allowMetaInf = false): void {
    const problem = pathProblem(href, allowMetaInf)
    if (problem) invalid(`${kind} path ${problem}: ${href.length > MAX_PATH ? `${href.slice(0, 80)}…` : href}`)
  }

  has(href: string): boolean {
    return this.taken.has(isExternalHref(href) ? href : openedPath(href))
  }

  claim(href: string): void {
    if (this.has(href)) throw new SpineError('duplicate_href', `duplicate archive path: ${href}`)
    this.taken.add(isExternalHref(href) ? href : openedPath(href))
  }

  /** Takes this name, or the same with a number. What Spine makes gives way to the
   *  book's own files: a contents page in the reading order is a chapter like any other. */
  free(href: string): string {
    const dot = href.lastIndexOf('.')
    const stem = openedPath(href.slice(0, dot))
    const extension = openedPath(href.slice(dot))
    const taken = new Set([...this.taken].map((path) => path.toLowerCase())) // as many file systems see them
    let suffix = ''
    for (let i = 1; taken.has((stem + suffix + extension).toLowerCase()); i++) suffix = `-${i}`
    this.taken.add(stem + suffix + extension)
    return href.slice(0, dot) + suffix + href.slice(dot)
  }

  /** Many file systems and readers do not tell `A.xhtml` from `a.xhtml`, and some have no `*`. */
  warnOfNames(warn: ResolvedSpec['warn']): void {
    const folded = new Map<string, string>()
    for (const path of this.taken) {
      if (!isExternalHref(path) && /["*:<>?|]|\.$/.test(path)) warn('resource', `EPUB does not allow the name ${path}; some readers cannot open the file`, path)
      const same = path.normalize('NFC').toLowerCase()
      const other = folded.get(same)
      if (other !== undefined) warn('resource', `${other} and ${path} differ only in case or accents; some readers open the wrong one`, path)
      folded.set(same, path)
    }
  }
}
