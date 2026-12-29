// Port of fallback.go (pure helpers). The two Book-coupled recovery routines
// (deriveTocFromHeadings, fillMissingMetadata) live as methods on Book.
import { Archive } from './container'
import { parseOpf, type OpfData } from './opf'
import { UNDRAWN } from './strayTags'
import { walkHtml } from './tokenizer'
import { collapseWhitespace } from './xhtml'
import { canonicalEntryPath, mediaTypeFromHref, stableId } from './util'
import type { ManifestItem, PageInfo, SpineItem } from './types'

export function scoreOpf(data: OpfData | null): number {
  if (!data) return -1
  let score = data.spine.length * 1000
  score += data.manifest.size
  if (data.metadata.title) score += 10
  return score
}

/** A book has one package, or a few versions of it. */
const MAX_ROOTFILES = 20

/** Pick the OPF with the best score; returns the winner's recovery warnings. */
export function selectRootfile(
  archive: Archive,
  rootfiles: string[],
): { path: string; opf: OpfData | null; warnings: string[] } {
  let bestPath = ''
  let bestData: OpfData | null = null
  let bestWarnings: string[] = []
  let bestScore = -1
  for (const rf of [...new Set(rootfiles)].slice(0, MAX_ROOTFILES)) {
    const text = archive.text(rf)
    const warnings: string[] = []
    const data = text === undefined ? null : parseOpf(text, (_c, m) => warnings.push(m))
    const score = scoreOpf(data)
    if (score > bestScore) {
      bestScore = score
      bestPath = rf
      bestData = data
      bestWarnings = warnings
    }
  }
  return { path: bestPath, opf: bestData, warnings: bestWarnings }
}

export function isHtmlMedia(media: string): boolean {
  return media.toLowerCase().includes('html')
}

/** The document types of older books, beside XHTML. */
const OLD_DOCUMENTS = new Set(['application/x-dtbook+xml', 'text/x-oeb1-document'])

/**
 * How to read a file of the reading order. EPUB allows pages that are plain
 * pictures or of any other type, whose bytes are not text; but books also give
 * their documents a wrong type, so markup is recognized by its name or start.
 */
export function pageKind(
  path: string,
  item: ManifestItem | undefined,
  text: () => string | undefined,
): 'document' | 'image' | 'foreign' {
  const type = (item?.mediaType || mediaTypeFromHref(path)).toLowerCase()
  if (type === '' || isHtmlMedia(type) || type.startsWith('image/svg') || OLD_DOCUMENTS.has(type)) return 'document'
  if (/\.x?html?$/i.test(path)) return 'document'
  if (type.startsWith('image/')) return 'image'
  if (/^(?:audio|video)\//.test(type) || item?.fallbackId) return 'foreign'
  return /^text\/|[/+]xml$/.test(type) || /^\s*</.test(text() ?? '') ? 'document' : 'foreign'
}

/** Port of fallbackManifestFromArchive — infer a manifest from *.x?html files. */
export function fallbackManifestFromArchive(archive: Archive): Map<string, ManifestItem> {
  const items = new Map<string, ManifestItem>()
  const paths = archive.names
    .filter((n) => {
      const l = n.toLowerCase()
      return l.endsWith('.xhtml') || l.endsWith('.html') || l.endsWith('.htm')
    })
    .sort()
  for (const p of paths) {
    const clean = canonicalEntryPath(p)
    const id = 'item_' + stableId(clean)
    items.set(id, {
      id,
      href: clean,
      rawHref: clean,
      mediaType: 'application/xhtml+xml',
      properties: [],
    })
  }
  return items
}

/** Port of fallbackSpineFromManifest — build a spine from HTML manifest items. */
export function fallbackSpineFromManifest(manifest: Map<string, ManifestItem>): SpineItem[] {
  const items = [...manifest.values()]
    .filter((item) => isHtmlMedia(item.mediaType))
    .sort((a, b) => (a.href < b.href ? -1 : a.href > b.href ? 1 : 0))
  return items.map((item) => ({ idRef: item.id, href: item.href, linear: true, properties: [] }))
}

/** No `<body>` begins later than this. */
const LONGEST_HEAD = 200_000

/** What `<html>` and `<body>` say of all that is on the page. */
export function scanPageInfo(source: string): PageInfo {
  // most often all is said in the first few lines; `<body` may also stand in a comment, and then the rest is looked at
  const body = source.search(/<body[\s>/]/i)
  const isShort = body !== -1 && body < LONGEST_HEAD
  // of nearly all pages these two tags are all that is to be read
  const html = isShort ? plainTag(source, source.indexOf('<html')) : ''
  const own = html && plainTag(source, body)
  if (own && !/<!--|<!\[|<(?:script|style|title|textarea|template)\b[^<]*<(?!\/)|<body[\s>/]/i.test(source.slice(0, body))) return readPageInfo(html + own).info
  const { info, isWhole } = readPageInfo(source.slice(0, isShort ? body + LONGEST_TAG : LONGEST_HEAD))
  return isWhole || !isShort ? info : readPageInfo(source.slice(0, LONGEST_HEAD)).info
}

const LONGEST_TAG = 2000

/** A tag as it should be written; '' if there is none at this place, or one that only a parser can read. */
function plainTag(source: string, at: number): string {
  if (at === -1) return ''
  PLAIN_TAG.lastIndex = at
  return PLAIN_TAG.exec(source)?.[0] ?? ''
}
const PLAIN_TAG = /<[a-z]+(?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*\s*>/iy

function readPageInfo(source: string): { info: PageInfo; isWhole: boolean } {
  const info: PageInfo = {}
  const seen = new Set<string>()
  walkHtml(source, {
    onStart(tag, attrs) {
      if ((tag !== 'html' && tag !== 'body') || seen.has(tag) || seen.has('body')) return
      seen.add(tag)
      const language = (attrs['xml:lang'] || attrs['lang'] || '').trim()
      const dir = (attrs['dir'] ?? '').trim().toLowerCase()
      if (language) info.language = language
      if (dir === 'ltr' || dir === 'rtl' || dir === 'auto') info.dir = dir
    },
    onEnd() {},
    onText() {},
  })
  return { info, isWhole: seen.has('body') }
}

/** Streaming scan for the first <title>, first heading, and first picture. */
export function scanXhtmlForFallbacks(source: string): { title: string; heading: string; img: string } {
  let title = ''
  let heading = ''
  let img = ''
  let hidden = 0 // in parts of a drawing that others use
  let inTitle = false
  let headingDepth = 0
  let titleBuf = ''
  let headingBuf = ''
  const isHeading = (tag: string) => tag.length === 2 && tag[0] === 'h' && tag[1] >= '1' && tag[1] <= '6'
  walkHtml(source, {
    onStart(tag, attrs) {
      if (tag === 'title' && title === '') {
        inTitle = true
        titleBuf = ''
      } else if (isHeading(tag) && heading === '') {
        headingDepth++
      } else if ((tag === 'img' || tag === 'image') && img === '') {
        // covers are often framed in a drawing
        const src = (tag === 'img' ? attrs['src'] : hidden > 0 ? '' : (attrs['href'] ?? attrs['xlink:href'])) ?? ''
        img = tag === 'image' && /^(?:#|data:)/i.test(src.trim()) ? '' : src.trim()
      } else if (UNDRAWN.has(tag)) hidden++
    },
    onEnd(tag) {
      if (UNDRAWN.has(tag)) hidden = Math.max(0, hidden - 1)
      if (tag === 'title' && inTitle) {
        inTitle = false
        if (title === '') title = collapseWhitespace(titleBuf)
      } else if (isHeading(tag) && headingDepth > 0) {
        headingDepth--
        if (headingDepth === 0 && heading === '') heading = collapseWhitespace(headingBuf)
      }
    },
    onText(raw) {
      if (inTitle) titleBuf += raw
      if (headingDepth > 0) headingBuf += raw
    },
  })
  return { title, heading, img }
}
