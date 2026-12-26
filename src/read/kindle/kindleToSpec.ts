// From a Kindle or Mobipocket file to the spec of a book, which the writer turns
// into an EPUB. Two formats share the container: the older holds one long HTML
// text, the newer (KF8) real pages. A file may hold both; the newer is better.
import { decodeEntities } from '../../entities'
import { invalidInput, SpineError } from '../../errors'
import type { Warning, WarningCode } from '../../types'
import { escapeAttr } from '../../write/escape'
import type { ChapterSpec, EpubSpec, ResourceSpec, TocEntrySpec } from '../../write/model'
import { withHtml5Doctype } from '../../write/documentMetadata'
import { isWellFormed } from '../../write/wellFormed'
import { parseXhtmlBlocks } from '../../xhtml'
import { MAX_INFLATED_BYTES } from '../../zip'
import { readText } from './compression'
import { readHeader, type KindleHeader } from './header'
import { readIndex, type KindleIndex } from './indx'
import { base32, LINK, readKf8, type Kf8Text } from './kf8'
import { numberIn, readMetadata } from './metadata'
import { isWebHref, splitPages } from './pages'
import { NONE, PalmDatabase } from './palm'
import { readResource, type KindleResource } from './resources'
import { decode, latin1 } from './text'

export interface KindleOptions {
  /** Limit of the text of the book after decompression, in bytes. Default 256 MiB. */
  maxInflatedBytes?: number
  /** Told what is missing or damaged, and how it was read anyway. */
  onWarning?: (warning: Warning) => void
}

type Warn = (code: WarningCode, message: string, path?: string) => void

/** The pictures and fonts that the text uses, by their number. */
class Resources {
  readonly specs = new Map<number, ResourceSpec>()
  private missing = new Set<number>()
  constructor(private db: PalmDatabase, private first: number, private warn: Warn) {}

  path(index: number): string | undefined {
    const known = this.specs.get(index)
    if (known) return known.href
    if (this.missing.has(index)) return undefined
    const found: KindleResource | undefined = Number.isInteger(index) ? readResource(this.db, this.first, index) : undefined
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

/** Entries of the contents list with the entries below them. */
function nest(index: KindleIndex | undefined, codepage: number, hrefOf: (entry: KindleIndex['entries'][number]) => string | undefined): TocEntrySpec[] {
  const entries = index?.entries ?? []
  const nodes = entries.map((entry): Required<Pick<TocEntrySpec, 'label' | 'href' | 'children'>> => ({
    label: decodeEntities(decode(index!.string(entry.tags.get(3)?.[0] ?? -1) ?? new Uint8Array(), codepage)).replace(/\s+/g, ' ').trim(),
    href: hrefOf(entry) ?? '',
    children: [],
  }))
  const top: TocEntrySpec[] = []
  entries.forEach((entry, i) => {
    // an entry names the one above it, which comes earlier
    const parent = entry.tags.get(21)?.[0]
    const siblings = parent !== undefined && parent < i ? nodes[parent].children : top
    if (nodes[i].label !== '' || nodes[i].href !== '') siblings.push(nodes[i])
  })
  return top
}

/** Without a contents list, the page that shows one serves: its links, in order. */
function contentsOf(html: string, resolve: (href: string) => string): TocEntrySpec[] {
  const entries: TocEntrySpec[] = []
  for (const block of parseXhtmlBlocks(html)) {
    for (const inline of block.inlines ?? []) {
      const label = (inline.text ?? '').replace(/\s+/g, ' ').trim()
      if (inline.kind !== 'link' || !inline.href || label === '') continue
      const last = entries[entries.length - 1]
      const href = resolve(inline.href)
      if (last?.href === href) last.label += ` ${label}`
      else entries.push({ label, href })
    }
  }
  return entries.length >= 2 ? entries : []
}

/** Names of pages in the guide, by what EPUB calls them. */
const LANDMARKS: Record<string, string> = { text: 'bodymatter', start: 'bodymatter', 'title-page': 'titlepage', acknowledgements: 'acknowledgments' }

const pathOf = (page: number): string => `text/part${String(page + 1).padStart(4, '0')}.xhtml`

interface Content {
  chapters: ChapterSpec[]
  resources: ResourceSpec[]
  toc: TocEntrySpec[]
  landmarks: TocEntrySpec[]
}

/** Read a Kindle or Mobipocket file into the spec of a book, for `writeEpub`. */
export function kindleToSpec(bytes: Uint8Array | ArrayBuffer, options: KindleOptions = {}): EpubSpec {
  const tag = Object.prototype.toString.call(bytes)
  const data = tag === '[object ArrayBuffer]' ? new Uint8Array(bytes) : (bytes as Uint8Array)
  if (!ArrayBuffer.isView(data) || data.BYTES_PER_ELEMENT !== 1) invalidInput('a Kindle file is read from its bytes, as a Uint8Array or ArrayBuffer')
  const limit = options.maxInflatedBytes ?? MAX_INFLATED_BYTES
  if (typeof limit !== 'number' || !(limit >= 1)) invalidInput(`maxInflatedBytes must be a number from 1, got ${String(limit)}`)
  const warn: Warn = (code, message, path = '') => options.onWarning?.({ code, message, path })

  const db = new PalmDatabase(data)
  const outer = readHeader(db, 0)
  let header = outer
  const boundary = numberIn(outer, 121)
  if (outer.version !== 8 && boundary !== undefined && boundary < db.count) {
    const second = readHeader(db, boundary)
    if (second.version === 8) header = second
  }

  const text = readText(db, header, limit)
  if (text.length === 0) throw new SpineError('no_spine', 'this Kindle file has no text')
  const { metadata, isFixedLayout, size } = readMetadata(header)
  const resources = new Resources(db, outer.firstImage, warn)
  const content = header.version === 8 ? readNewer(db, header, text, resources, metadata.title, isFixedLayout ? size : undefined) : readOlder(db, header, text, resources)
  if (content.chapters.length === 0) throw new SpineError('no_spine', 'this Kindle file has no text')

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
    ...(toc.length > 0 || (hasHeadings && heading === '') ? { excludeFromToc: true } : {}),
  }))
}

// ── the older format ─────────────────────────────────────────────────────────

/** `filepos=0000012345` in links and the guide */
const FILEPOS = /\sfilepos\s*=\s*["']?0*(\d{1,10})/gi

function readOlder(db: PalmDatabase, header: KindleHeader, bytes: Uint8Array, resources: Resources): Content {
  const source = latin1(bytes)
  const ncx = header.ncx >= NONE ? undefined : readIndex(db, header.base + header.ncx)
  const places = new Set<number>()
  for (const [, place] of source.matchAll(FILEPOS)) places.add(Number(place))
  for (const { tags } of ncx?.entries ?? []) places.add(tags.get(1)?.[0] ?? 0)

  const guide: { type: string; title: string; place: number }[] = []
  for (const [reference] of source.slice(0, 65536).matchAll(/<reference\s[^>]*>/gi)) {
    const attr = (name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(reference)?.slice(1).find((value) => value !== undefined)
    const place = attr('filepos')
    if (place && /^\d+$/.test(place)) guide.push({ type: (attr('type') ?? '').toLowerCase(), title: decodeEntities(decode(attr('title') ?? '', header.codepage)), place: Number(place) })
  }

  // mark the places in the text, last first so that the others stay where they are
  const pieces: string[] = []
  let end = source.length
  for (const place of [...places].filter((place) => place < source.length).sort((a, b) => b - a)) {
    const at = beforeTag(source, place, header.codepage)
    pieces.push(source.slice(Math.min(at, end), end), `<a data-place="${place}"></a>`)
    end = Math.min(at, end)
  }
  pieces.push(source.slice(0, end))
  const pages = splitPages(decode(pieces.reverse().join(''), header.codepage), (index) => {
    const path = resources.path(index)
    return path && `../${path}` // pages are in a folder of their own
  })

  const pageOf = new Map<number, number>()
  pages.forEach(({ targets }, i) => targets.forEach((place) => pageOf.set(place, i)))
  const hrefOf = (place: number): string | undefined => {
    const page = pageOf.get(place)
    return page === undefined ? undefined : `${pathOf(page)}#place${place}`
  }
  const resolve = (href: string): string => hrefOf(Number(/^#place(\d+)$/.exec(href)?.[1] ?? NaN)) ?? href

  let toc = nest(ncx, header.codepage, ({ tags }) => hrefOf(tags.get(1)?.[0] ?? 0))
  const listed = guide.find(({ type }) => type === 'toc')
  const listPage = listed && pageOf.get(listed.place)
  if (toc.length === 0 && listPage !== undefined) toc = contentsOf(pages[listPage].html, resolve)

  const chapters = pages.map(({ html, heading }, i) => {
    const body = html.replace(/ href="#place(\d+)"/g, (link, place: string) => {
      const page = pageOf.get(Number(place))
      if (page === undefined) return ''
      return page === i ? link : ` href="${pathOf(page).slice(5)}#place${place}"`
    })
    return { href: pathOf(i), content: { xhtml: body }, heading }
  })
  return {
    chapters: titled(chapters, toc),
    resources: [],
    toc,
    landmarks: guide.flatMap(({ type, title, place }) => {
      const href = hrefOf(place)
      return href && /^[a-z][a-z-]*$/.test(type) && type !== 'toc' ? [{ label: title || type, href, epubType: LANDMARKS[type] ?? type }] : []
    }),
  }
}

/** A place in a tag or in a character of several bytes belongs before it. */
function beforeTag(source: string, place: number, codepage: number): number {
  const open = source.lastIndexOf('<', place - 1)
  if (open >= 0 && source.indexOf('>', open) >= place) return open
  let at = place
  while (codepage === 65001 && at > 0 && (source.charCodeAt(at) & 0xc0) === 0x80) at--
  return at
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
  const marked = book.pages.map(({ source }, i) => markPlaces(source, wanted[i]))
  const hrefOf = (place: ReturnType<Kf8Text['resolve']>): string | undefined => {
    if (!place || !marked[place.page]) return undefined
    const id = marked[place.page].ids.get(place.offset)
    return pathOf(place.page) + (id ? `#${decode(id, header.codepage)}` : '')
  }

  const flows = new Map<number, ResourceSpec>()
  const flowPath = (index: number): string | undefined => {
    const known = flows.get(index)
    if (known) return known.href
    const flow = book.flows[index]
    if (index < 1 || flow === undefined) return undefined
    const isDrawing = /^\s*(?:<\?xml[^>]*>\s*)?(?:<!DOCTYPE[^>]*>\s*)?<svg[\s>]/i.test(flow)
    const href = isDrawing ? `images/drawing${index}.svg` : `styles/style${index}.css`
    const spec: ResourceSpec = { href, mediaType: isDrawing ? 'image/svg+xml' : 'text/css', bytes: new Uint8Array() }
    flows.set(index, spec) // before its own links are followed: they may lead back
    spec.bytes = new TextEncoder().encode(links(decode(flow, header.codepage)))
    return href
  }
  /** Files are one folder deep, as the pages are. */
  const links = (text: string): string =>
    text
      .replace(FLOW, (_, index: string) => `../${flowPath(base32(index)) ?? 'missing'}`)
      .replace(EMBED, (_, index: string) => `../${resources.path(base32(index)) ?? 'missing'}`)

  const chapters = marked.map(({ source }, i) => {
    const text = decode(source, header.codepage)
      .replace(LINK, (_, fragment: string, offset: string) => {
        const href = hrefOf(book.resolve(base32(fragment), base32(offset)))
        return href === undefined ? '#' : escapeAttr(href.replace(/^text\//, ''))
      })
      .replace(/\s(?:aid|data-Amzn[\w-]*)="[^"]*"/gi, '')
    const page = finishPage(links(text), title, size)
    const blocks = isWellFormed(page, false) ? undefined : parseXhtmlBlocks(page, { baseHref: pathOf(i), blockAttributes: true })
    const heading = /<h[1-3][\s>]/i.test(page) ? headingOf(page) : ''
    return { href: pathOf(i), content: blocks ?? { xhtml: page }, heading }
  })

  let toc = nest(ncx, header.codepage, (entry) => hrefOf(placeOf(entry)))
  const guideEntries = (guide?.entries ?? []).map((entry) => ({ type: decode(entry.label, header.codepage).toLowerCase(), place: placeOf(entry), title: decodeEntities(decode(guide!.string(entry.tags.get(1)?.[0] ?? -1) ?? new Uint8Array(), header.codepage)) }))
  const listed = guideEntries.find(({ type }) => type === 'toc')?.place
  if (toc.length === 0 && listed) {
    const { content } = chapters[listed.page]
    const base = pathOf(listed.page)
    if ('xhtml' in content) toc = contentsOf(content.xhtml, (href) => (href.startsWith('#') ? base + href : `text/${href}`))
  }
  return {
    chapters: titled(chapters, toc),
    resources: [...flows.values()],
    toc,
    landmarks: guideEntries.flatMap(({ type, title, place }) => {
      const href = hrefOf(place)
      return href && /^[a-z][a-z-]*$/.test(type) && type !== 'toc' ? [{ label: title || type, href, epubType: LANDMARKS[type] ?? type }] : []
    }),
  }
}

const headingOf = (page: string): string => {
  const heading = parseXhtmlBlocks(page).find(({ kind }) => kind === 'heading')
  return (heading?.inlines ?? []).map(({ text }) => text ?? '').join('').replace(/\s+/g, ' ').trim()
}

/** Give each place an id, and say which: '' where it is the start of the page. */
function markPlaces(source: string, places: ReadonlySet<number>): { source: string; ids: Map<number, string> } {
  const ids = new Map<number, string>()
  if (places.size === 0) return { source, ids }
  const body = /<body\b[^>]*>/i.exec(source)
  // up to the first text or picture, a place is the start of the page
  const start = /(?:\s|<(?!img|svg|image)[^>]*>)*/iy
  start.lastIndex = body ? body.index + body[0].length : 0
  start.exec(source)
  const content = start.lastIndex

  const pieces: string[] = []
  let done = 0
  let last: { tag: number; id: string } | undefined
  for (const place of [...places].sort((a, b) => a - b)) {
    const from = Math.min(place, source.length)
    // the tag it is in, or the one after a space
    const open = source.lastIndexOf('<', from)
    const tag = open >= 0 && (open === from || source.indexOf('>', open) >= from) ? open : from + /^\s*/.exec(source.slice(from, from + 200))![0].length
    if (tag <= content) {
      ids.set(place, '')
      continue
    }
    if (last?.tag !== tag) {
      const name = /^<([a-z][\w:-]*)([^>]*)/i.exec(source.slice(tag, tag + 4096))
      const own = name && /\sid\s*=\s*(?:"([^"<>]+)"|'([^'<>]+)')/i.exec(name[2])
      last = { tag, id: own ? (own[1] ?? own[2]) : `place${tag}` }
      if (!own) {
        const at = Math.max(done, name ? tag + 1 + name[1].length : tag)
        pieces.push(source.slice(done, at), name ? ` id="${last.id}"` : `<a id="${last.id}"></a>`)
        done = at
      }
    }
    ids.set(place, last.id)
  }
  return { source: pieces.join('') + source.slice(done), ids }
}

/** What an EPUB page needs and these pages may lack. */
function finishPage(source: string, title: string, size?: { width: number; height: number }): string {
  let page = withHtml5Doctype(source)
  // the files a book was made from are gone, and links to them lead nowhere
  page = page.replace(/(<a\b[^>]*?)\shref="([^"]*)"/gi, (link, start: string, href: string) => (href.startsWith('#') || /^part\d+\.xhtml(?:#|$)/.test(href) || isWebHref(href) ? link : start))
  page = page.replace(/<link\b[^>]*>(?:\s*<\/link>)?/gi, (link) => (/\shref="(?:\.\.\/styles\/style\d+\.css|https?:)/i.test(link) ? link : ''))
  page = page.replace(/<image\b[^>]*\sxlink:href="(?!\.\.\/images\/|https?:|data:)[^"]*"[^>]*(?:\/>|>\s*<\/image>)/gi, '')
  // HTML5 knows few of these, and one spelling of the usual one
  page = page.replace(/<meta\b[^>]*\shttp-equiv="([^"]*)"[^>]*>/gi, (meta, name: string) =>
    /^content-type$/i.test(name) ? '<meta charset="utf-8"/>' : /^(?:default-style|refresh|x-ua-compatible|content-security-policy)$/i.test(name) ? meta : '')
  page = page.replace(/<img\b[^>]*\ssrc="(?!\.\.\/images\/|https?:|data:)[^"]*"[^>]*>/gi, (image) => /\salt="([^"]*)"/i.exec(image)?.[1] ?? '')
  page = page.replace(/&([A-Za-z][A-Za-z0-9]*);/g, (entity, name: string) => (/^(?:amp|lt|gt|quot|apos)$/.test(name) ? entity : decodeEntities(entity)))
  page = page.replace(/<html\b([^>]*)>/i, (tag, attrs: string) => {
    const xmlns = /\sxmlns\s*=/.test(attrs) ? '' : ' xmlns="http://www.w3.org/1999/xhtml"'
    const epub = /\sepub:[\w-]+\s*=/.test(page) && !/\sxmlns:epub\s*=/.test(attrs) ? ' xmlns:epub="http://www.idpf.org/2007/ops"' : ''
    return xmlns || epub ? `<html${xmlns}${epub}${attrs}>` : tag
  })
  const head = (/<title[\s>]/i.test(page) ? '' : `<title>${escapeAttr(title)}</title>`) + (size && !/<meta\b[^>]*\bviewport\b/i.test(page) ? `<meta name="viewport" content="width=${size.width}, height=${size.height}"/>` : '')
  return head === '' ? page : page.replace(/<head\b[^>]*>/i, (tag) => (tag.endsWith('/>') ? `<head>${head}</head>` : tag + head))
}
