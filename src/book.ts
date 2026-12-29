// Parsing an EPUB into a Book, including fallback recovery.
import { resolveSubset } from './doctype'
import { Archive, parseContainer, findOpfs } from './container'
import { parseOpf, resolveCover, emptyMetadata, type OpfData } from './opf'
import { resolveNavPath, resolveNcxPath, parseToc, assignTocIds, resolveTocHrefs, isNcx } from './toc'
import { blockInlines, blockToText, chunkBook } from './chunk'
import { iterChaptersOf, blocksInRangeOf, spineIndexByHref } from './chapters'
import { collapseWhitespace, parseXhtmlBlocks, traceXhtmlBlocks } from './xhtml'
import type { BlockPlace } from './trace'
import { findUnknownEntities } from './entities'
import { isExternalHref,
  posixClean,
  posixDir,
  resolvePath,
  mediaTypeFromHref,
  splitHrefAnchor,
  anchorKey,
  decodeFragment,
} from './util'
import {
  pageKind,
  selectRootfile,
  fallbackManifestFromArchive,
  fallbackSpineFromManifest,
  scanPageInfo,
  scanXhtmlForFallbacks,
} from './fallback'
import { invalidInput, shown, renamed, SpineError } from './errors'
import { ENCRYPTION_PATH, nonFontEncrypted, parseEncryption } from './encryption'
import type {
  AnchorRef,
  Block,
  Chapter,
  ChapterOptions,
  Chunk,
  ChunkingOptions,
  Cover,
  ManifestItem,
  Metadata,
  PageInfo,
  Position,
  SpineItem,
  TocItem,
  Warning,
  WarningCode,
} from './types'

/** What `parse` may do about a damaged book. */
export interface FallbackPolicy {
  /** container.xml is missing, broken, or names a missing OPF: scan for one. */
  scanArchive: boolean
  /** No usable reading order: use the HTML documents in path order. */
  inferSpine: boolean
  /** No contents list: derive one from headings. */
  generateToc: boolean
  /** No title or cover: take them from the first document. */
  generateMetadata: boolean
}

export interface ParseOptions {
  /** Use this OPF instead of the one container.xml names. */
  rootfilePath?: string
  /** All on by default. */
  fallbacks?: Partial<FallbackPolicy>
  /** Populate `block.attrs` (class/lang/dir/style) from content elements. */
  blockAttributes?: boolean
  /**
   * Hard ceiling, in bytes, on the inflated size of any single zip entry.
   * An entry that decompresses past this is treated as corrupt (a DEFLATE
   * bomb) and skipped — the cap is enforced on the ACTUAL output stream, not
   * the untrustworthy declared size. Default 256 MiB. Lower it on
   * memory-constrained runtimes (serverless, edge, mobile); raise it only if
   * you genuinely handle single documents/images larger than 256 MiB.
   */
  maxInflatedBytes?: number
}

/** Where the blocks of a page stand, for books that are read with `isTraced`. */
export const placesOf = new WeakMap<readonly Block[], BlockPlace[]>()

export class Book {
  metadata: Metadata = emptyMetadata()
  toc: TocItem[] = []
  landmarks: TocItem[] = []
  pageList: TocItem[] = []
  manifest: Map<string, ManifestItem> = new Map()
  spine: SpineItem[] = []
  /** Reading direction ('rtl' for e.g. manga/Arabic books). */
  pageProgression: 'ltr' | 'rtl' | 'default' = 'default'
  /** What was wrong and how it was read anyway. Grows as pages are read. */
  warnings: Warning[] = []
  rootfilePath = ''
  basePath = ''
  /** The identifier the package declares as its own ('' when it names none);
   *  other entries of `metadata.identifiers` may be ISBNs and the like. */
  uniqueIdentifier = ''
  /** Raw OPF package version, such as `2.0` or `3.0`. */
  packageVersion = ''
  /** Raw EPUB3 package `prefix` declaration. */
  packagePrefix = ''
  packageLanguage = ''
  packageDir: 'ltr' | 'rtl' | 'auto' | '' = ''
  private archive: Archive
  private blockAttributes: boolean
  private spineIndex?: Map<string, number>
  /** Per document: element id → block index. */
  private idCache = new Map<number, Map<string, number>>()
  private chunksCache = new Map<string, Chunk[]>()
  private blockCache = new Map<string, Block[]>()
  /** Foreign pages and the page shown in their place; '' if there is none. */
  private fallbackPaths = new Map<string, string>()
  private itemsByPath?: Map<string, ManifestItem>

  /** @internal Construct via `parse()` (or `textToBook()`) — this signature
   *  may change in a minor release. */
  constructor(archive: Archive, opts: Pick<ParseOptions, 'blockAttributes'> = {}, private isTraced = false) {
    this.archive = archive
    this.blockAttributes = opts.blockAttributes === true
  }

  private warn(code: WarningCode, message: string, path = ''): void {
    this.warnings.push({ code, message, path })
  }

  private cleanHref(href: string): string {
    return splitHrefAnchor(href)[0]
  }

  /** The bytes of any file in the archive, each time a new copy. */
  openResource(href: string): Uint8Array<ArrayBuffer> | undefined {
    if (!href) return undefined
    return this.archive.bytes(this.cleanHref(href))
  }

  /** Decode any text resource with EPUB BOM handling (UTF-8/UTF-16). */
  openTextResource(href: string): string | undefined {
    if (!href) return undefined
    return this.archive.text(this.cleanHref(href))
  }

  /** Archive entry names as stored in the source EPUB (read-only snapshot). */
  entryNames(): string[] {
    return [...this.archive.names]
  }

  /**
   * All blocks in `[start, end)` (chapter coordinates, end exclusive) —
   * the canonical way to get a chapter's content:
   * `book.blocksInRange(ch.start, ch.end)`.
   */
  blocksInRange(start: Position, end: Position): Block[] {
    return blocksInRangeOf({ spine: this.spine, blocks: (i) => this.blocks(i) }, start, end)
  }

  /** The content of one document of the reading order; [] past the end. The
   *  array is kept and shared: copy it before changing anything in it. */
  blocks(spineIndex: number): Block[] {
    const item = this.spine[spineIndex] as SpineItem | undefined
    return item ? this.blocksByHref(item.href) : []
  }

  /** The language and direction of a page as a whole, which its blocks do not repeat.
   *  The book has `metadata.language` and `pageProgression`. */
  pageInfo(spineIndex: number): PageInfo {
    const item = this.spine[spineIndex] as SpineItem | undefined
    const path = item && this.cleanHref(item.href)
    return path && this.archive.has(path) && this.pageKind(path) === 'document' ? scanPageInfo(this.archive.text(path) ?? '') : {}
  }

  /** The same by archive path, also for documents outside the reading order. */
  blocksByHref(href: string): Block[] {
    const clean = this.cleanHref(href)
    if (!clean) return []
    const cached = this.blockCache.get(clean)
    if (cached) return cached
    const kind = this.archive.has(clean) ? this.pageKind(clean) : 'document'
    if (kind !== 'document') {
      const blocks = kind === 'image' ? imagePage(clean) : this.fallbackBlocks(clean)
      this.blockCache.set(clean, blocks)
      return blocks
    }
    const text = this.archive.text(clean)
    if (text === undefined) {
      this.warn('content', this.archive.has(clean) ? 'page is damaged, or over the size limit' : 'spine document not found', clean)
      this.blockCache.set(clean, []) // warn once
      return []
    }
    if (text.includes('\ufffd')) this.warn('content', 'some letters could not be decoded, here or by an earlier conversion', clean)
    const unknown = findUnknownEntities(resolveSubset(text))
    if (unknown.length > 0) {
      this.warn(
        'entity',
        `unknown named entities left literal: ${unknown.slice(0, 5).map((n) => '&' + n + ';').join(' ')}` +
          (unknown.length > 5 ? ` (+${unknown.length - 5} more)` : ''),
        clean,
      )
    }
    const options = { baseHref: clean, blockAttributes: this.blockAttributes }
    let blocks: Block[]
    if (this.isTraced) {
      const read = traceXhtmlBlocks(text, options)
      blocks = read.blocks
      placesOf.set(blocks, read.trace.places)
    } else blocks = parseXhtmlBlocks(text, options)
    this.archive.release(clean)
    this.blockCache.set(clean, blocks)
    return blocks
  }

  private pageKind(path: string): 'document' | 'image' | 'foreign' {
    return pageKind(path, this.itemAt(path), () => this.archive.text(path))
  }

  private itemAt(path: string): ManifestItem | undefined {
    this.itemsByPath ??= new Map([...this.manifest.values()].map((item) => [item.href, item]))
    return this.itemsByPath.get(path)
  }

  /** A page of a type nobody can read is shown as the fallback it names. */
  private fallbackBlocks(path: string): Block[] {
    // Every page of a chain has the same answer, so each is followed only once.
    const seen = new Set<string>()
    let readable: string | undefined
    for (let at: string | undefined = path; at !== undefined && !seen.has(at); ) {
      readable = this.fallbackPaths.get(at)
      if (readable !== undefined) break
      if (at !== path && this.archive.has(at) && this.pageKind(at) !== 'foreign') {
        readable = at
        break
      }
      seen.add(at)
      at = this.manifest.get(this.itemAt(at)?.fallbackId ?? '')?.href
    }
    for (const at of seen) this.fallbackPaths.set(at, readable ?? '')
    if (readable) return this.blocksByHref(readable)
    this.warn('content', `page is ${this.itemAt(path)?.mediaType}, not a document, and has no readable fallback`, path)
    return []
  }

  cover(): Cover | undefined {
    const href = this.metadata.coverHref
    if (!href) return undefined
    const bytes = this.openResource(href)
    if (!bytes) return undefined
    const item = [...this.manifest.values()].find((item) => item.href === href)
    return { href, mediaType: item?.mediaType || mediaTypeFromHref(href), bytes }
  }

  /** The book's text in pieces, for search and retrieval. The array is kept for
   *  each set of options and shared: copy it before changing it. */
  chunks(options?: ChunkingOptions): Chunk[] {
    const opts = options ?? {}
    const cacheKey = `${opts.mode}:${opts.maxChars}:${JSON.stringify(opts.text ?? {})}:${opts.splitAtChapters}`
    let chunks = this.chunksCache.get(cacheKey)
    if (!chunks) {
      const identity = [this.uniqueIdentifier || this.metadata.identifiers[0]?.value, this.metadata.title].join('\n')
      chunks = chunkBook({ identity, spine: this.spine, blocks: (i) => this.blocks(i), chapterStarts: () => this.chapters().map(({ start }) => start) }, opts)
      this.chunksCache.set(cacheKey, chunks)
    }
    return chunks
  }

  /** All chapters, eagerly. See iterChapters for options. */
  chapters(opts?: ChapterOptions): Chapter[] {
    return [...this.iterChapters(opts)]
  }

  /**
   * Lazily yield chapters. Default granularity 'toc' cuts at TOC targets
   * (several chapters per file and file-spanning chapters both work) and
   * degrades to one-chapter-per-spine-document when the TOC is unusable.
   */
  iterChapters(opts?: ChapterOptions): Generator<Chapter, void, undefined> {
    return iterChaptersOf(
      {
        spine: this.spine,
        toc: this.toc,
        blocks: (i) => this.blocks(i),
        resolveAnchor: (href) => this.placeOf(href),
        size: (i) => this.archive.compressedSize(this.spine[i].href),
        isSettled: this.metadata.namedMeta.some(({ name, content }) => name === 'spine:chapters' && content === 'settled'),
        warn: (message) => {
          if (!this.warnings.some((w) => w.message === message)) this.warn('toc', message)
        },
      },
      opts,
    )
  }

  /** Every id of the book and the first page that has it. */
  private allIds: Map<string, number> | undefined

  private idsIn(spineIndex: number): Map<string, number> {
    let ids = this.idCache.get(spineIndex)
    if (!ids) {
      ids = new Map()
      const blocks = this.blocks(spineIndex)
      for (let i = 0; i < blocks.length; i++) {
        for (const id of blocks[i].anchors ?? []) if (!ids.has(id)) ids.set(id, i)
      }
      this.idCache.set(spineIndex, ids)
    }
    return ids
  }

  /**
   * Where an internal href leads: `path#id`, `path`, or an `#id` anywhere in
   * the book. An id the document does not have resolves to the document's
   * start, as in a browser, and leaves `id` unset on the result. Undefined
   * when no document in the reading order matches.
   *
   * Many books put the id on an empty line above a heading, even at the end of
   * the page before. The result is the first block from there that shows something.
   */
  resolveAnchor(href: string): AnchorRef | undefined {
    const at = this.placeOf(href)
    if (!at) return undefined
    let { spineIndex, blockIndex } = at
    // but a link to a page, not to a place on it, stays there
    const last = at.id === undefined ? spineIndex : this.spine.length - 1
    for (; spineIndex <= last; spineIndex++, blockIndex = 0) {
      const blocks = this.blocks(spineIndex)
      for (; blockIndex < blocks.length; blockIndex++) {
        if (showsSomething(blocks[blockIndex])) return { ...at, href: this.spine[spineIndex].href, spineIndex, blockIndex }
      }
    }
    return at
  }

  /** The very block that has the id, or the start of the page. */
  private placeOf(href: string): AnchorRef | undefined {
    const [path, fragment] = splitHrefAnchor(href)
    // hrefs escape an id, `id` attributes do not; some books escape both
    const candidates = fragment === '' ? [] : [fragment, decodeFragment(fragment)]
    const locate = (spineIndex: number): AnchorRef | undefined => {
      for (const id of candidates) {
        const blockIndex = this.idsIn(spineIndex).get(id)
        if (blockIndex !== undefined) return { href: this.spine[spineIndex].href, spineIndex, blockIndex, id }
      }
      return undefined
    }
    if (path === '') {
      if (candidates.length === 0) return undefined
      if (!this.allIds) {
        this.allIds = new Map()
        for (let i = 0; i < this.spine.length; i++) {
          for (const id of this.idsIn(i).keys()) if (!this.allIds.has(id)) this.allIds.set(id, i)
        }
      }
      const found = candidates.flatMap((id) => this.allIds!.get(id) ?? [])
      return found.length > 0 ? locate(Math.min(...found)) : undefined
    }
    this.spineIndex ??= spineIndexByHref(this.spine)
    const spineIndex = this.spineIndex.get(posixClean(path.replace(/^\//, '')))
    if (spineIndex === undefined) return undefined
    return locate(spineIndex) ?? { href: this.spine[spineIndex].href, spineIndex, blockIndex: 0 }
  }

  /** A contents list made from the headings of the pages. `toc` stays as it is. */
  deriveTocFromHeadings(): TocItem[] {
    const toc: TocItem[] = []
    const stack: { level: number; items: TocItem[] }[] = [{ level: 0, items: toc }]
    for (const item of this.spine) {
      if (!item.href) continue
      const blocks = this.blocksByHref(item.href)
      for (const block of blocks) {
        if (block.kind !== 'heading') continue
        const label = collapseWhitespace(blockToText(block, { imagePlaceholder: '' })) || 'Untitled'
        let level = block.level ?? 0
        if (level <= 0) level = 1
        while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop()
        const parent = stack[stack.length - 1].items
        let href = item.href
        if (block.anchors && block.anchors.length > 0) href = anchorKey(item.href, block.anchors[0])
        const newItem: TocItem = { id: '', label, href, children: [] }
        parent.push(newItem)
        stack.push({ level, items: newItem.children })
      }
    }
    assignTocIds(toc, [])
    return toc
  }

  /** Take a missing title and cover from the first page. */
  fillMissingMetadata(): void {
    if (this.metadata.title && this.metadata.coverHref) return
    if (this.spine.length === 0) return
    const first = this.cleanHref(this.spine[0].href)
    // a reading order may start with a page that is not there
    const kind = this.archive.has(first) ? this.pageKind(first) : 'foreign'
    const text = kind === 'document' ? (this.archive.text(first) ?? '') : ''
    const { title, heading, img } = scanXhtmlForFallbacks(text)
    const foundCover = (path: string) => {
      this.metadata.coverHref = path
      // older books name the page of the cover, or its picture, in the guide
      const isNamed = this.landmarks.some(({ epubType, href }) => /\bcover\b/i.test(epubType ?? '') && [path, first].includes(this.cleanHref(href)))
      if (!isNamed) this.warn('metadata', 'the book names no cover; took the first picture of its first page', path)
    }
    if (!this.metadata.coverHref && kind === 'image') foundCover(first)
    if (!this.metadata.title) {
      this.metadata.title = title || heading
      if (this.metadata.title) this.warn('metadata', 'missing title; took that of the first page', this.spine[0].href)
      else {
        this.metadata.title = 'Unknown'
        this.warn('metadata', 'missing title', this.spine[0].href)
      }
    }
    if (this.metadata.title && this.metadata.titles.length === 0) {
      this.metadata.titles.push({
        id: '',
        value: this.metadata.title,
        language: '',
        type: '',
        fileAs: '',
        role: '',
        refinements: [],
      })
    }
    if (!this.metadata.coverHref && img) {
      const path = resolvePath(posixDir(this.spine[0].href), img.replace(/[?#].*/s, ''))
      if (!isExternalHref(path) && this.archive.has(path)) foundCover(path)
    }
  }
}

/** Has it text, a picture, or a line of its own? */
function showsSomething(block: Block): boolean {
  if (block.kind === 'hr' || block.table) return true
  for (const { kind, text } of blockInlines([block])) if (kind === 'image' || (text && text.trim() !== '')) return true
  return false
}

const imagePage = (src: string): Block[] => [
  { kind: 'figure', inlines: [], anchors: [], figure: { images: [{ kind: 'image', src, alt: '' }], caption: [] } },
]

/**
 * DRM check: encrypted spine documents make a book unreadable — fail loudly
 * instead of producing garbage. Non-spine encrypted resources (typically
 * images) degrade to a warning; font obfuscation is ignored entirely.
 */
function checkEncryption(archive: Archive, book: Book, warn: Warn): void {
  const encrypted = nonFontEncrypted(parseEncryption(archive))
  if (encrypted.length === 0) return
  const paths = new Set(encrypted.map((e) => e.uri))
  const spineEncrypted = book.spine.some((s) => s.href && paths.has(posixClean(s.href)))
  if (spineEncrypted) {
    throw new SpineError('drm_encrypted', 'EPUB content documents are DRM-protected')
  }
  warn(
    'drm',
    `${encrypted.length} encrypted resource(s) will be unreadable`,
    ENCRYPTION_PATH,
  )
}

type Warn = (code: WarningCode, message: string, path?: string) => void

/** More pages shown again than this are no design. */
const MAX_REPEATS = 20

/** Without the keys that hold nothing, which would hide a default. */
const given = <T extends object>(options: T | undefined): Partial<T> =>
  Object.fromEntries(Object.entries(options ?? {}).filter(([, value]) => value != null)) as Partial<T>

/**
 * Read an EPUB. The book keeps the bytes, not a copy, and reads its pages from
 * them when asked, so do not change them. Throws a `SpineError` for a file that
 * is no readable book; whatever else is wrong is in `book.warnings`.
 */
export function parse(input: Uint8Array | ArrayBuffer, options?: ParseOptions): Book {
  return readBook(input, options, false)
}

/** @internal `isTraced`: `placesOf` knows the blocks of its pages. */
export function readBook(input: Uint8Array | ArrayBuffer, options: ParseOptions | undefined, isTraced: boolean, maxText?: number): Book {
  const opts = options ?? {}
  // by tag: from another realm (an iframe, a worker) it is no instance of ours
  const tag = Object.prototype.toString.call(input)
  const bytes = tag === '[object ArrayBuffer]' ? new Uint8Array(input) : (input as Uint8Array)
  if (!ArrayBuffer.isView(bytes) || bytes.BYTES_PER_ELEMENT !== 1) invalidInput('parse needs the bytes of a file, as a Uint8Array or ArrayBuffer')
  if (typeof (opts.fallbacks ?? {}) !== 'object') invalidInput('fallbacks must be an object')
  renamed(opts.fallbacks, 'generateTOC', 'generateToc')
  if (opts.rootfilePath != null && typeof opts.rootfilePath !== 'string') invalidInput('rootfilePath must be a path in the archive')
  const { maxInflatedBytes: limit } = opts
  if (limit != null && !(typeof limit === 'number' && limit >= 1)) invalidInput(`maxInflatedBytes must be a number from 1, got ${shown(limit)}`)
  const fallbacks: FallbackPolicy = {
    scanArchive: true,
    inferSpine: true,
    generateToc: true,
    generateMetadata: true,
    ...given(opts.fallbacks),
  }
  const archive = new Archive(bytes, limit ?? undefined, maxText)
  const book = new Book(archive, opts, isTraced)
  const warn: Warn = (code, message, path = '') => {
    book.warnings.push({ code, message, path })
  }

  let rootfiles: string[] = []
  try {
    rootfiles = parseContainer(archive, warn)
  } catch (e) {
    warn('container', String(e), 'META-INF/container.xml')
    if (fallbacks.scanArchive) rootfiles = findOpfs(archive)
    else throw e
  }

  // A container can name an OPF that is not there (a wrong case or slash).
  if (!opts.rootfilePath && fallbacks.scanArchive && !rootfiles.some((p) => archive.has(p))) {
    for (const p of rootfiles) warn('container', `rootfile not found: ${p}; scanning archive`, p)
    rootfiles = findOpfs(archive)
  }
  if (opts.rootfilePath && !archive.has(opts.rootfilePath)) {
    throw new SpineError('no_rootfile', `rootfilePath is not in the archive: ${opts.rootfilePath}`)
  }

  let rootfilePath = opts.rootfilePath || ''
  let opf: OpfData | null = null
  if (!rootfilePath && rootfiles.length > 0) {
    if (rootfiles.length > 1) {
      const sel = selectRootfile(archive, rootfiles)
      rootfilePath = sel.path || rootfiles.find((p) => archive.has(p)) || rootfiles[0]
      opf = sel.opf
      for (const w of sel.warnings) warn('opf', w, rootfilePath)
      const others = [...new Set(rootfiles)].filter((p) => p !== rootfilePath)
      if (others.length > 0) warn('container', `the file holds several versions of the book; read ${rootfilePath}, not ${others.slice(0, 5).join(', ')} (see rootfilePath)`, rootfilePath)
    } else {
      rootfilePath = rootfiles[0]
    }
  }
  if (rootfilePath && !archive.has(rootfilePath)) throw new SpineError('no_rootfile', `container.xml names a file that is not there: ${rootfilePath}`)
  if (rootfilePath && !opf) {
    const text = archive.text(rootfilePath)
    opf = text === undefined ? null : parseOpf(text, (c, m) => warn(c, m, rootfilePath))
    if (!opf) warn('opf', text === undefined ? 'the package file cannot be read, or is over the size limit' : 'malformed opf', rootfilePath)
  }

  // No rootfile at all: scan-archive fallback.
  if (!rootfilePath && rootfiles.length === 0) {
    if (!fallbacks.scanArchive) throw new SpineError('no_rootfile', 'no rootfile found')
    warn('container', 'no rootfile found; scanning archive', '')
    book.manifest = fallbackManifestFromArchive(archive)
    if (fallbacks.inferSpine) book.spine = fallbackSpineFromManifest(book.manifest)
    if (book.spine.length === 0) throw new SpineError('no_spine', 'no spine content found')
    checkEncryption(archive, book, warn)
    if (fallbacks.generateMetadata) book.fillMissingMetadata()
    if (fallbacks.generateToc) book.toc = book.deriveTocFromHeadings()
    return book
  }

  if (!opf) {
    opf = {
      metadata: emptyMetadata(),
      manifest: new Map(),
      spine: [],
      spineToc: '',
      coverId: '',
      uniqueIdentifier: '',
      guide: [],
      version: '',
      packagePrefix: '',
      packageLanguage: '',
      packageDir: '',
      pageProgression: 'default',
    }
  }

  book.rootfilePath = rootfilePath
  book.basePath = posixDir(rootfilePath)
  book.metadata = opf.metadata
  book.manifest = opf.manifest
  book.spine = opf.spine
  book.uniqueIdentifier = opf.uniqueIdentifier
  book.packageVersion = opf.version
  book.packagePrefix = opf.packagePrefix
  book.packageLanguage = opf.packageLanguage
  book.packageDir = opf.packageDir
  book.pageProgression = opf.pageProgression

  for (const item of book.manifest.values()) {
    item.href = resolvePath(book.basePath, item.rawHref)
    // a file is named without a place in it, but `#` may be part of a name
    if (item.href.includes('#') && !isExternalHref(item.href) && !archive.has(item.href)) item.href = item.href.slice(0, item.href.indexOf('#'))
  }
  for (const s of book.spine) {
    if (!s.href && s.idRef) s.href = book.manifest.get(s.idRef)?.href ?? ''
  }
  const lost = book.spine.filter((s) => !s.href)
  if (lost.length > 0) {
    warn('spine', `reading order names ${lost.length} item(s) the manifest does not have: ${lost.slice(0, 5).map((s) => s.idRef).join(', ')}`, rootfilePath)
    book.spine = book.spine.filter((s) => s.href)
  }
  // A book may show a page again. Thousands of copies cost a file nothing, though.
  const page = (s: SpineItem) => archive.identity(splitHrefAnchor(s.href)[0])
  const pages = new Set(book.spine.map(page))
  const gone = [...pages].filter((path): path is string => typeof path === 'string' && !isExternalHref(path))
  if (gone.length > 0) warn('spine', `${gone.length} page(s) of the reading order are not in the file: ${gone.slice(0, 5).join(', ')}`, rootfilePath)
  if (book.spine.length - pages.size > MAX_REPEATS) {
    warn('spine', `reading order repeats ${book.spine.length - pages.size} page(s); each is read once`, rootfilePath)
    book.spine = book.spine.filter((s) => pages.delete(page(s)))
  }

  if (book.manifest.size === 0 && fallbacks.scanArchive) {
    book.manifest = fallbackManifestFromArchive(archive)
  }
  if (!book.spine.some((s) => s.href) && fallbacks.inferSpine) {
    book.spine = fallbackSpineFromManifest(book.manifest)
    if (book.spine.length === 0) throw new SpineError('no_spine', 'no spine content found')
    warn('spine', 'no usable reading order; using HTML files in path order', rootfilePath)
  }

  checkEncryption(archive, book, warn)

  for (const link of book.metadata.links) link.href = resolvePath(book.basePath, link.href)

  const cover = resolveCover(book.manifest, opf.coverId)
  if (cover) book.metadata.coverHref = cover

  // An NCX stands in for a nav that is missing or empty, and for its page list.
  for (const path of [resolveNavPath(book.manifest), resolveNcxPath(book.manifest, opf.spineToc)]) {
    if (!path || (book.toc.length > 0 && book.pageList.length > 0)) continue
    // most of these have no page list, and are read for nothing
    const text = book.toc.length > 0 ? archive.text(path) : undefined
    if (text !== undefined && isNcx(path, text) && !text.includes('pageList')) continue
    try {
      const { toc, landmarks, pageList } = parseToc(archive, path, warn)
      if (book.toc.length === 0) book.toc = toc
      if (landmarks.length > 0) book.landmarks = landmarks
      if (pageList.length > 0) book.pageList = pageList
    } catch (e) {
      warn('toc', String(e), path)
    }
  }
  // EPUB2's landmarks are its guide.
  if (book.landmarks.length === 0 && opf.guide.length > 0) {
    assignTocIds(opf.guide, [])
    resolveTocHrefs(opf.guide, rootfilePath)
    book.landmarks = opf.guide
  }
  if (fallbacks.generateMetadata) book.fillMissingMetadata()
  if (book.toc.length === 0 && fallbacks.generateToc) {
    book.toc = book.deriveTocFromHeadings()
  }

  return book
}
