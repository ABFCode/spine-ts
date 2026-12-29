// From a Kindle or Mobipocket file to the spec of a book, which the writer turns
// into an EPUB. Two formats share the container: the older holds one long HTML
// text, the newer (KF8) real pages. A file may hold both; the newer is better.
import { encodeUtf8 } from '../../utf8'
import { decodeEntities } from '../../entities'
import { invalidInput, shown, SpineError } from '../../errors'
import type { Warning, WarningCode } from '../../types'
import { escapeAttr, escapeText } from '../../write/escape'
import type { ChapterSpec, EpubSpec, ResourceSpec, TocEntrySpec } from '../../write/model'
import { isWellFormed } from '../../write/wellFormed'
import { parseXhtmlBlocks } from '../../xhtml'
import { readText } from './compression'
import { finishPage, MISSING } from './finishPage'
import { readHeader, type KindleHeader } from './header'
import { readIndex, type KindleIndex } from './indx'
import { base32, LINK, readKf8, type Kf8Text } from './kf8'
import { numberIn, readMetadata } from './metadata'
import { idOf, splitPages } from './pages'
import { ascii, NONE, PalmDatabase } from './palm'
import { readResource, type KindleResource } from './resources'
import { canDecode, decode, latin1, startOfCharacter, tagFinder, type Charset } from './text'

export interface KindleOptions {
  /** Limit of the text of the book after decompression, and of its fonts, in bytes.
   *  Default 64 MiB, many times the longest book. */
  maxInflatedBytes?: number
  /** Text above the limit is missing, with a warning, where else the file is refused. */
  isCutAtLimit?: boolean
  /** Decodes the text of older files in other encodings, such as `windows-1251`, where
   *  the platform does not know them. */
  decode?: (bytes: Uint8Array, encoding: string) => string
  /** Told what is missing or damaged, and how it was read anyway. */
  onWarning?: (warning: Warning) => void
}

const MAX_BYTES = 64 * 1024 * 1024
/** Bytes of a book in which the reader looks for chapters. */
const LONG_BOOK = 150_000
/** Not `<bob@example.org>`, or the signs of a formula. */
const HAS_TAGS = /<\/?(?:html|body|p|div|br|hr|h[1-6]|b|i|u|em|strong|font|center|a|img|ul|ol|li|table|blockquote)(?:\s+[a-z]+\s*=[^<>]*|\s*\/?)>/i

type Warn = (code: WarningCode, message: string, path?: string) => void

/** The pictures and fonts that the text uses, by their number. */
class Resources {
  readonly specs = new Map<number, ResourceSpec>()
  private missing = new Set<number>()
  /** `left`: how many bytes the fonts may still take. */
  constructor(private db: PalmDatabase, private first: number, private left: number, private warn: Warn) {}

  path(index: number): string | undefined {
    const known = this.specs.get(index)
    if (known) return known.href
    if (this.missing.has(index)) return undefined
    const found: KindleResource | undefined = Number.isInteger(index) ? readResource(this.db, this.first, index, this.left, (bytes) => (this.left -= bytes)) : undefined
    if (!found) {
      this.missing.add(index)
      this.warn('resource', `picture or font ${index} is missing or damaged`)
      return undefined
    }
    const { bytes, mediaType, extension } = found
    const href = `${mediaType.startsWith('font/') ? 'fonts' : 'images'}/${String(index).padStart(5, '0')}.${extension}`
    this.specs.set(index, { href, bytes, mediaType })
    return href
  }
}

/** Real lists have up to five levels. What is deeper goes on the last one. */
const MAX_LEVELS = 20

/** Entries of the contents list with the entries below them. */
function nest(index: KindleIndex | undefined, charset: Charset, headingAt: (path: string) => string, hrefOf: (entry: KindleIndex['entries'][number]) => string | undefined): TocEntrySpec[] {
  const entries = index?.entries ?? []
  const nodes = entries.map((entry): Required<Pick<TocEntrySpec, 'label' | 'href' | 'children'>> => ({
    label: decodeEntities(decode(index!.string(entry.tags.get(3)?.[0] ?? -1) ?? new Uint8Array(), charset)).replace(/\s+/g, ' ').trim(),
    href: hrefOf(entry) ?? '',
    children: [],
  }))
  const top: TocEntrySpec[] = []
  const lists: TocEntrySpec[][] = [] // that each entry is in
  const levels: number[] = []
  entries.forEach((entry, i) => {
    // an entry names the one above it, which comes earlier
    const parent = entry.tags.get(21)?.[0]
    const isBelow = parent !== undefined && parent < i
    const isDeeper = isBelow && levels[parent] < MAX_LEVELS
    levels[i] = !isBelow ? 1 : isDeeper ? levels[parent] + 1 : levels[parent]
    lists[i] = !isBelow ? top : isDeeper ? nodes[parent].children : lists[parent]
    // one that says nothing is left out, and those below it take its place
    if (nodes[i].label === '' && nodes[i].href === '') nodes[i].children = lists[i]
    else lists[i].push(nodes[i])
    nodes[i].label ||= headingAt(nodes[i].href.split('#')[0])
  })
  return top
}

/** Without a contents list, the page that shows one serves: its links, in order. */
function contentsOf(html: string, resolve: (href: string) => string | undefined): TocEntrySpec[] {
  const entries: TocEntrySpec[] = []
  for (const block of parseXhtmlBlocks(html)) {
    for (const inline of block.inlines ?? []) {
      const label = (inline.text ?? '').replace(/\s+/g, ' ').trim()
      if (inline.kind !== 'link' || !inline.href || label === '') continue
      const last = entries[entries.length - 1]
      const href = resolve(inline.href)
      if (href === undefined) continue
      if (last?.href === href) last.label += ` ${label}`
      else entries.push({ label, href })
    }
  }
  return entries.length >= 2 ? entries : []
}

/** Names of pages in the guide, by what EPUB calls them. */
const LANDMARKS: Record<string, string> = { text: 'bodymatter', start: 'bodymatter', 'title-page': 'titlepage', acknowledgements: 'acknowledgments' }

const pathOf = (page: number): string => `text/part${String(page + 1).padStart(4, '0')}.xhtml`
const pageAt = (path: string): number => Number(/part(\d+)/.exec(path)?.[1] ?? 1) - 1

interface Content {
  chapters: ChapterSpec[]
  resources: ResourceSpec[]
  toc: TocEntrySpec[]
  landmarks: TocEntrySpec[]
  /** Of the pages, without stylesheets. */
  length: number
}

/** Read a Kindle or Mobipocket file into the spec of a book, for `writeEpub`. */
export function kindleToSpec(bytes: Uint8Array | ArrayBuffer, options?: KindleOptions): EpubSpec {
  const tag = Object.prototype.toString.call(bytes)
  const data = tag === '[object ArrayBuffer]' ? new Uint8Array(bytes) : (bytes as Uint8Array)
  if (!ArrayBuffer.isView(data) || data.BYTES_PER_ELEMENT !== 1) invalidInput('a Kindle file is read from its bytes, as a Uint8Array or ArrayBuffer')
  const limit = options?.maxInflatedBytes ?? MAX_BYTES
  if (typeof limit !== 'number' || !(limit >= 1)) invalidInput(`maxInflatedBytes must be a number from 1, got ${shown(limit)}`)
  if (options?.onWarning != null && typeof options.onWarning !== 'function') invalidInput('onWarning must be a function')
  if (options?.decode != null && typeof options.decode !== 'function') invalidInput('decode must be a function')
  const warn: Warn = (code, message, path = '') => options?.onWarning?.({ code, message, path })

  const db = new PalmDatabase(data)
  const outer = readHeader(db, 0)
  let header = outer
  const boundary = numberIn(outer, 121)
  if (outer.version !== 8 && boundary !== undefined && ascii(db.record(boundary), 16, 20) === 'MOBI') {
    const second = readHeader(db, boundary)
    if (second.version === 8) header = second
  }

  for (const { charset } of [outer, header]) charset.decode = options?.decode
  let isCut = false
  const text = readText(db, header, limit, options?.isCutAtLimit ? () => (isCut = true) : undefined)
  const noText = () => new SpineError(db.isCutOff ? 'malformed_container' : 'no_spine', db.isCutOff ? 'this Kindle file is cut off before its text' : 'this Kindle file has no text')
  if (text.length === 0 && !isCut) throw noText()
  if (isCut) warn('content', `the text is larger than the limit of ${limit} bytes; the rest is missing`)
  else if (text.length < header.textLength) warn('content', `the text has ${text.length} bytes, and should have ${header.textLength}: parts of the file are damaged or missing`)
  else if (db.isCutOff) warn('resource', 'the end of the file is missing, and pictures with it')
  if (!canDecode(header.charset)) warn('lossy_decoding', `this platform cannot decode the code page ${header.codepage} of the text; read as Windows-1252 (see the decode option)`)
  const { metadata, isFixedLayout, size } = readMetadata(header)
  if (db.type === 'TEXtREAd') metadata.title = decode(db.name, header.charset).trim() || metadata.title
  const resources = new Resources(db, outer.firstImage, limit, warn)
  const content = header.version === 8 ? readNewer(db, header, text, resources, metadata.title, isFixedLayout ? size : undefined) : readOlder(db, header, text, resources)
  if (content.chapters.length === 0 && isCut) content.chapters.push({ title: metadata.title, content: { text: '' } })
  if (content.chapters.length === 0) throw noText()

  // Long books without a list and without headings were cut by size, often within a
  // chapter. With one entry the reader looks for the chapters in the text.
  if (content.length > LONG_BOOK && content.toc.length === 0 && content.chapters.every(({ title }, i) => title === `Section ${i + 1}`)) {
    content.toc = [{ label: metadata.title, href: content.chapters[0].href! }]
    for (const chapter of content.chapters) chapter.excludeFromToc = true
    content.chapters[0].title = metadata.title
  }

  const cover = numberIn(header, 201) ?? numberIn(outer, 201)
  const coverHref = cover !== undefined && cover < NONE ? resources.path(cover + 1) : undefined
  if (isFixedLayout) metadata.properties = { 'rendition:layout': 'pre-paginated' }
  const spec: EpubSpec = { metadata, chapters: content.chapters, resources: [...resources.specs.values(), ...content.resources] }
  if (content.toc.length > 0) spec.toc = content.toc
  if (content.landmarks.length > 0) spec.landmarks = content.landmarks
  if (coverHref?.startsWith('images/')) spec.cover = { href: coverHref }
  if (isFixedLayout && size) spec.fixedLayout = size
  return spec
}

/** The names of the contents list, or headings, from which a list is made. */
function titled(chapters: readonly { href: string; content: ChapterSpec['content']; heading: string }[], toc: readonly TocEntrySpec[]): ChapterSpec[] {
  const labels = new Map<string, string>()
  const collect = (entries: readonly TocEntrySpec[]) => {
    for (const { label, href, children } of entries) {
      const path = href.split('#')[0]
      if (label !== '' && !labels.has(path)) labels.set(path, label)
      collect(children ?? [])
    }
  }
  collect(toc)
  const hasHeadings = chapters.some(({ heading }) => heading !== '')
  return chapters.map(({ href, content, heading }, i) => ({
    title: labels.get(href) ?? (heading || `Section ${i + 1}`),
    href,
    content,
    ...((toc.length > 0 ? !labels.has(href) : hasHeadings && heading === '') ? { excludeFromToc: true } : {}),
  }))
}

// ── the older format ─────────────────────────────────────────────────────────

/** `filepos=0000012345` in links and the guide */
const FILEPOS = /\sfilepos\s*=\s*["']?0*(\d{1,10})/gi

function readOlder(db: PalmDatabase, header: KindleHeader, bytes: Uint8Array, resources: Resources): Content {
  let source = latin1(bytes)
  // plain text, from before the format had tags: each line is a paragraph
  if (db.type === 'TEXtREAd' && !HAS_TAGS.test(source)) source = source.split(/\r\n?|\n/).map((line) => `<p>${escapeText(line)}</p>`).join('')
  const ncx = header.ncx >= NONE ? undefined : readIndex(db, header.base + header.ncx)
  const places = new Set<number>()
  for (const [, place] of source.matchAll(FILEPOS)) places.add(Number(place))
  for (const { tags } of ncx?.entries ?? []) places.add(tags.get(1)?.[0] ?? 0)

  const guide: { type: string; title: string; place: number }[] = []
  for (const [reference] of source.slice(0, 65536).matchAll(/<reference\s[^<>]*>/gi)) {
    const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(reference)?.slice(1).find((value) => value !== undefined)
    const place = attr('filepos')
    if (place && /^\d+$/.test(place)) guide.push({ type: (attr('type') ?? '').toLowerCase(), title: decodeEntities(decode(attr('title') ?? '', header.charset)), place: Number(place) })
  }

  // mark the places in the text
  const pieces: string[] = []
  let done = 0
  const tagAt = tagFinder(source)
  for (const place of [...places].filter((place) => place < source.length).sort((a, b) => a - b)) {
    // a place in a tag, or in a character of several bytes, belongs before it
    const tag = tagAt(place)
    const at = Math.max(done, tag >= 0 ? tag : startOfCharacter(source, place, header.codepage))
    pieces.push(source.slice(done, at), `<a data-place="${place}"></a>`)
    done = at
  }
  pieces.push(source.slice(done))
  const pages = splitPages(decode(pieces.join(''), header.charset), (index) => {
    const path = resources.path(index)
    return path && `../${path}` // pages are in a folder of their own
  })

  const pageOf = new Map<number, number>()
  const pageOfName = new Map<string, number>()
  pages.forEach(({ targets, names }, i) => {
    for (const place of targets) pageOf.set(place, i)
    for (const name of names) if (!pageOfName.has(name)) pageOfName.set(name, i)
  })
  const hrefOf = (place: number): string | undefined => {
    const page = pageOf.get(place)
    return page === undefined ? undefined : `${pathOf(page)}#place${place}`
  }
  /** The page that holds an id, as seen from page `from`. */
  const names = pages.map((page) => new Set(page.names))
  const pageWith = (id: string, from: number): number | undefined => {
    const place = /^place(\d+)$/.exec(id)?.[1]
    return place ? pageOf.get(Number(place)) : names[from].has(id) ? from : pageOfName.get(id)
  }

  const headingAt = (path: string) => pages[pageAt(path)]?.heading || `Section ${pageAt(path) + 1}`
  let toc = nest(ncx, header.charset, headingAt, ({ tags }) => hrefOf(tags.get(1)?.[0] ?? 0))
  const listed = guide.find(({ type }) => type === 'toc')
  const listPage = listed && pageOf.get(listed.place)
  if (toc.length === 0 && listPage !== undefined) toc = contentsOf(pages[listPage].html, (href) => {
    const page = href.startsWith('#') ? pageWith(href.slice(1), listPage) : undefined
    return page === undefined ? undefined : pathOf(page) + href
  })

  const chapters = pages.map(({ html, heading }, i) => {
    // a link starts so, and no text can: its `<` is escaped
    const body = html.replace(/<a href="#([^"]*)"/g, (link, id: string) => {
      const page = pageWith(decodeEntities(id), i)
      if (page === undefined) return '<a'
      return page === i ? link : `<a href="${pathOf(page).slice(5)}#${id}"`
    })
    return { href: pathOf(i), content: { xhtml: body }, heading }
  })
  return {
    chapters: titled(chapters, toc),
    length: source.length,
    resources: [],
    toc,
    landmarks: guide.flatMap(({ type, title, place }) => {
      const href = hrefOf(place)
      return href && /^[a-z][a-z-]*$/.test(type) && type !== 'toc' ? [{ label: title || type, href, epubType: LANDMARKS[type] ?? type }] : []
    }),
  }
}

// ── the newer format ─────────────────────────────────────────────────────────

const FLOW = /kindle:flow:([0-9A-V]{1,8})(\?mime=[\w/+.-]+)?/g
const EMBED = /kindle:embed:([0-9A-V]{1,8})(\?mime=[\w/+.-]+)?/g

function readNewer(db: PalmDatabase, header: KindleHeader, bytes: Uint8Array, resources: Resources, title: string, size?: { width: number; height: number }): Content {
  const book = readKf8(db, header, bytes)
  const at = (index: number) => (index >= NONE ? undefined : readIndex(db, header.base + index))
  const [ncx, guide] = [at(header.ncx), at(header.guide)]
  const placeOf = ({ tags }: KindleIndex['entries'][number]) => {
    const [fragment, offset] = tags.get(6) ?? []
    return fragment === undefined ? undefined : book.resolve(fragment, offset ?? 0)
  }

  // every place that something leads to gets an id, unless it has one
  const wanted = book.pages.map(() => new Set<number>())
  const want = (place: ReturnType<Kf8Text['resolve']>) => place && wanted[place.page]?.add(place.offset)
  for (const { source } of book.pages) for (const [, fragment, offset] of source.matchAll(LINK)) want(book.resolve(base32(fragment), base32(offset)))
  for (const entry of [...(ncx?.entries ?? []), ...(guide?.entries ?? [])]) want(placeOf(entry))
  const marked = book.pages.map(({ source }, i) => markPlaces(source, wanted[i], header.codepage))
  const hrefOf = (place: ReturnType<Kf8Text['resolve']>): string | undefined => {
    if (!place || !marked[place.page]) return undefined
    const id = marked[place.page].ids.get(place.offset)
    return pathOf(place.page) + (id ? `#${idOf(decodeEntities(decode(id, header.charset)))}` : '')
  }

  const flows = new Map<number, ResourceSpec>()
  const unread: [spec: ResourceSpec, flow: string][] = []
  const flowPath = (index: number): string | undefined => {
    const known = flows.get(index)
    if (known) return known.href
    const flow = book.flows[index]
    if (index < 1 || flow === undefined) return undefined
    const isDrawing = /^\s*(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(flow)
    const href = isDrawing ? `images/drawing${index}.svg` : `styles/style${index}.css`
    const spec: ResourceSpec = { href, mediaType: isDrawing ? 'image/svg+xml' : 'text/css', bytes: new Uint8Array() }
    flows.set(index, spec)
    unread.push([spec, flow])
    return href
  }
  /** Files are one folder deep, as the pages are. */
  const links = (text: string): string =>
    text
      .replace(FLOW, (_, index: string) => {
        const path = flowPath(base32(index))
        return path ? `../${path}` : MISSING
      })
      .replace(EMBED, (_, index: string) => {
        const path = resources.path(base32(index))
        return path ? `../${path}` : MISSING
      })

  const chapters = marked.map(({ source }, i) => {
    const text = decode(source, header.charset).replace(LINK, (_, fragment: string, offset: string) => {
      const href = hrefOf(book.resolve(base32(fragment), base32(offset)))
      return href === undefined ? MISSING : escapeAttr(href.replace(/^text\//, ''))
    })
    const page = finishPage(links(text), title, size)
    const blocks = isWellFormed(page, false) ? undefined : parseXhtmlBlocks(page, { baseHref: pathOf(i), blockAttributes: true })
    const heading = /<h[1-3][\s>]/i.test(page) ? headingOf(page) : ''
    return { href: pathOf(i), content: blocks ?? { xhtml: page }, heading }
  })
  // stylesheets and drawings may use others, which then wait here as well
  for (const [spec, flow] of unread) spec.bytes = encodeUtf8(links(decode(flow, header.charset)))

  const headingAt = (path: string) => chapters[pageAt(path)]?.heading || `Section ${pageAt(path) + 1}`
  let toc = nest(ncx, header.charset, headingAt, (entry) => hrefOf(placeOf(entry)))
  const guideEntries = (guide?.entries ?? []).map((entry) => ({ type: decode(entry.label, header.charset).toLowerCase(), place: placeOf(entry), title: decodeEntities(decode(guide!.string(entry.tags.get(1)?.[0] ?? -1) ?? new Uint8Array(), header.charset)) }))
  const listed = guideEntries.find(({ type }) => type === 'toc')?.place
  if (toc.length === 0 && listed) {
    const { content } = chapters[listed.page]
    const base = pathOf(listed.page)
    if ('xhtml' in content) toc = contentsOf(content.xhtml, (href) => (href.startsWith('#') ? base + href : /^part\d+\.xhtml/.test(href) ? `text/${href}` : undefined))
  }
  return {
    chapters: titled(chapters, toc),
    length: book.pages.reduce((sum, { source }) => sum + source.length, 0),
    resources: [...flows.values()],
    toc,
    landmarks: guideEntries.flatMap(({ type, title, place }) => {
      const href = hrefOf(place)
      return href && /^[a-z][a-z-]*$/.test(type) && type !== 'toc' ? [{ label: title || type, href, epubType: LANDMARKS[type] ?? type }] : []
    }),
  }
}

/** The words of the first heading. */
export function headingOf(page: string): string {
  // Most stand at the top of a page, and what is below does not change them.
  const tags = /<(\/?)h[1-6][\s>]/gi
  const [first, next] = [tags.exec(page), tags.exec(page)]
  if (first && next && first[1] === '' && next[1] !== '' && next.index < page.length / 2) {
    const words = firstHeading(page.slice(0, page.indexOf('>', next.index) + 1))
    if (words) return words
  }
  return firstHeading(page)
}

function firstHeading(page: string): string {
  // the first may be a picture
  for (const { kind, level, inlines = [] } of parseXhtmlBlocks(page)) {
    const words = kind === 'heading' && level !== undefined && level <= 3 && inlines.map(({ text }) => text ?? '').join('').replace(/\s+/g, ' ').trim()
    if (words) return words
  }
  return ''
}

/** Longer ids would be repeated in every link to them. */
const MAX_ID = 200
const OWN_ID = /\sid\s*=\s*(?:"([^"<>]+)"|'([^'<>]+)')/i

/** Give each place an id, and say which: '' where it is the start of the page. */
function markPlaces(source: string, places: ReadonlySet<number>, codepage: number): { source: string; ids: Map<number, string> } {
  const ids = new Map<number, string>()
  if (places.size === 0) return { source, ids }
  const body = /<body\b[^<>]*>/i.exec(source)
  // up to the first text or picture, a place is the start of the page
  const space = /\s*(?:<(?!img|svg|image)[^<>]*>)?/iy
  let content = body ? body.index + body[0].length : 0
  for (let next = -1; next !== content; ) {
    next = space.lastIndex = content
    space.exec(source)
    content = space.lastIndex
  }

  // an id counts where it is first
  const firsts = new Map<string, number>()
  for (const { 1: name, 2: value, index } of source.matchAll(/<([a-z][\w:-]*)([^<>]*)/gi)) {
    const id = name && OWN_ID.exec(value)
    if (id && !firsts.has(id[1] ?? id[2])) firsts.set(id[1] ?? id[2], index)
  }
  const tagAt = tagFinder(source)
  const pieces: string[] = []
  let done = 0
  let last: { tag: number; id: string } | undefined
  for (const place of [...places].sort((a, b) => a - b)) {
    const from = Math.min(place, source.length)
    // the tag it is in, or the one after a space
    const open = tagAt(from)
    const start = open >= 0 ? open : startOfCharacter(source, from, codepage)
    const tag = open >= 0 || start < from ? start : from + /^\s*/.exec(source.slice(from, from + 200))![0].length
    if (tag <= content) {
      ids.set(place, '')
      continue
    }
    if (last?.tag !== tag) {
      const name = /^<([a-z][\w:-]*)([^>]*)/i.exec(source.slice(tag, tag + 4096))
      const own = name && OWN_ID.exec(name[2])
      const id = own?.[1] ?? own?.[2]
      let given = `place${tag}`
      if (firsts.has(given)) given += 'x'
      last = { tag, id: id !== undefined && id.length <= MAX_ID && firsts.get(id) === tag ? id : given }
      if (own && last.id !== id) {
        // the same id was on another element before
        const at = tag + 1 + name[1].length + own.index
        pieces.push(source.slice(done, at), ` id="${last.id}"`)
        done = at + own[0].length
      } else if (!own) {
        const at = Math.max(done, name ? tag + 1 + name[1].length : tag)
        pieces.push(source.slice(done, at), name ? ` id="${last.id}"` : `<a id="${last.id}"></a>`)
        done = at
      }
    }
    ids.set(place, last.id)
  }
  return { source: pieces.join('') + source.slice(done), ids }
}
