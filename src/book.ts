// Port of book.go + content.go + parse.go orchestration, including fallback recovery.
import { Archive, parseContainer, findOpfs } from './container'
import { parseOpf, resolveCover, emptyMetadata, type OpfData } from './opf'
import { resolveTocPath, parseToc, assignTocIds } from './toc'
import {
  chunkBlocks,
  resolveTocAnchors,
  blockToText,
  resolveTextOptions,
  DEFAULT_TEXT_OPTIONS,
} from './chunk'
import { iterChaptersOf, blocksInRangeOf } from './chapters'
import { parseXhtmlBlocks } from './xhtml'
import { findUnknownEntities } from './entities'
import {
  posixClean,
  posixDir,
  resolvePath,
  contentTypeFromHref,
  splitHrefAnchor,
  anchorKey,
  decodeFragment,
} from './util'
import {
  selectRootfile,
  fallbackManifestFromArchive,
  fallbackSpineFromManifest,
  scanXhtmlForFallbacks,
} from './fallback'
import { ErrMalformedOPF, ErrNoRootfile, ErrNoSpine, SpineError } from './errors'
import { ENCRYPTION_PATH, nonFontEncrypted, parseEncryption } from './encryption'
import type {
  AnchorRef,
  Block,
  Chapter,
  ChapterOptions,
  ChapterPosition,
  Chunk,
  ChunkingOptions,
  Cover,
  ManifestItem,
  Metadata,
  SpineItem,
  TOCItem,
  Warning,
  WarningCode,
} from './types'

export interface FallbackPolicy {
  scanArchive: boolean
  inferSpine: boolean
  generateTOC: boolean
  generateMetadata: boolean
}

export interface Config {
  chunking: ChunkingOptions
  rootfilePath?: string
  fallbacks: FallbackPolicy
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

const DEFAULT_FALLBACKS: FallbackPolicy = {
  scanArchive: true,
  inferSpine: true,
  generateTOC: true,
  generateMetadata: true,
}

const DEFAULT_CONFIG: Config = {
  chunking: { mode: 'paragraph', maxChars: 4000 },
  fallbacks: DEFAULT_FALLBACKS,
}

export class Book {
  metadata: Metadata = emptyMetadata()
  toc: TOCItem[] = []
  landmarks: TOCItem[] = []
  pageList: TOCItem[] = []
  manifest: Map<string, ManifestItem> = new Map()
  spine: SpineItem[] = []
  /** Reading direction ('rtl' for e.g. manga/Arabic books). */
  pageProgression: 'ltr' | 'rtl' | 'default' = 'default'
  warnings: Warning[] = []
  anchors = new Map<string, AnchorRef>()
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
  private anchorsById = new Map<string, AnchorRef>()
  private anchorsResolved = false
  private archive: Archive
  private cfg: Config
  private chunksCache = new Map<string, Chunk[]>()
  private blockCache = new Map<string, Block[]>()

  /** @internal Construct via `parse()` (or `textToBook()`) — this signature
   *  may change in a minor release (the planned Source seam). */
  constructor(archive: Archive, cfg: Config) {
    this.archive = archive
    this.cfg = cfg
  }

  warn(code: WarningCode, message: string, path = ''): void {
    this.warnings.push({ code, message, path })
  }

  private cleanHref(href: string): string {
    return splitHrefAnchor(href)[0]
  }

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
  blocksInRange(start: ChapterPosition, end: ChapterPosition): Block[] {
    return blocksInRangeOf({ spine: this.spine, blocks: (i) => this.blocks(i) }, start, end)
  }

  blocks(spineIndex: number): Block[] {
    if (spineIndex < 0 || spineIndex >= this.spine.length) return []
    return this.blocksByHref(this.spine[spineIndex].href)
  }

  blocksByHref(href: string): Block[] {
    const clean = this.cleanHref(href)
    if (!clean) return []
    const cached = this.blockCache.get(clean)
    if (cached) return cached
    const text = this.archive.text(clean)
    if (text === undefined) {
      this.warn('content', 'spine document not found', clean)
      return []
    }
    const unknown = findUnknownEntities(text)
    if (unknown.length > 0) {
      this.warn(
        'entity',
        `unknown named entities left literal: ${unknown.slice(0, 5).map((n) => '&' + n + ';').join(' ')}` +
          (unknown.length > 5 ? ` (+${unknown.length - 5} more)` : ''),
        clean,
      )
    }
    const blocks = parseXhtmlBlocks(text, {
      baseHref: clean,
      blockAttributes: this.cfg.blockAttributes,
    })
    this.blockCache.set(clean, blocks)
    return blocks
  }

  cover(): Cover | undefined {
    const href = this.metadata.coverHref
    if (!href) return undefined
    const bytes = this.openResource(href)
    if (!bytes) return undefined
    const item = this.manifestItemByPath(href)
    const contentType = item?.mediaType || contentTypeFromHref(href)
    return { href, contentType, bytes }
  }

  private manifestItemByPath(href: string): ManifestItem | undefined {
    for (const item of this.manifest.values()) {
      if (item.path === href || item.href === href) return item
    }
    return undefined
  }

  chunks(opts?: ChunkingOptions): Chunk[] {
    const chunkOpts = opts ?? this.cfg.chunking
    const textOpts = resolveTextOptions(chunkOpts.text)
    // all text options, present and future
    const cacheKey = `${chunkOpts.mode}:${chunkOpts.maxChars ?? 4000}:${JSON.stringify(textOpts)}`
    const cached = this.chunksCache.get(cacheKey)
    if (cached) return cached
    const out: Chunk[] = []
    const anchorMap = new Map<string, AnchorRef>()
    const anchorById = new Map<string, AnchorRef>()
    let chunkIndex = 0
    for (let spineIndex = 0; spineIndex < this.spine.length; spineIndex++) {
      const item = this.spine[spineIndex]
      if (!item.href) {
        this.warn('spine', 'missing href for spine item')
        continue
      }
      const blocks = this.blocksByHref(item.href)
      chunkIndex = chunkBlocks(
        blocks,
        item.href,
        spineIndex,
        chunkIndex,
        chunkOpts,
        textOpts,
        anchorMap,
        anchorById,
        (c) => out.push(c),
      )
    }
    // Anchor maps and TOC targets bind to the FIRST chunk computation
    // (deterministic), not the most recent one.
    if (!this.anchorsResolved) {
      this.anchors = anchorMap
      this.anchorsById = anchorById
      resolveTocAnchors(this.toc, anchorMap, anchorById)
      resolveTocAnchors(this.landmarks, anchorMap, anchorById)
      resolveTocAnchors(this.pageList, anchorMap, anchorById)
      this.anchorsResolved = true
    }
    this.chunksCache.set(cacheKey, out)
    return out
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
      { spine: this.spine, toc: this.toc, blocks: (i) => this.blocks(i) },
      opts,
    )
  }

  /**
   * Resolve `path#id`, `#id`, or a bare `id` to its location. Computes the
   * default chunking on first use if chunks() has not been called yet.
   */
  resolveAnchor(href: string): AnchorRef | undefined {
    if (!this.anchorsResolved) this.chunks()
    if (href.includes('#')) {
      const [path, frag] = splitHrefAnchor(href)
      const id = decodeFragment(frag)
      return (
        this.anchors.get(href) ??
        this.anchors.get(anchorKey(path, id)) ??
        this.anchorsById.get(frag) ??
        this.anchorsById.get(id)
      )
    }
    return this.anchors.get(href) ?? this.anchorsById.get(href)
  }

  /** Port of deriveTOCFromHeadings — build a TOC from heading blocks. */
  deriveTocFromHeadings(): TOCItem[] {
    const toc: TOCItem[] = []
    const stack: { level: number; items: TOCItem[] }[] = [{ level: 0, items: toc }]
    for (const item of this.spine) {
      if (!item.href) continue
      const blocks = this.blocksByHref(item.href)
      for (const block of blocks) {
        if (block.kind !== 'heading') continue
        let label = blockToText(block, DEFAULT_TEXT_OPTIONS)
        if (!label) label = 'Untitled'
        let level = block.level ?? 0
        if (level <= 0) level = 1
        while (stack.length > 0 && stack[stack.length - 1].level >= level) stack.pop()
        const parent = stack[stack.length - 1].items
        let href = item.href
        if (block.anchors && block.anchors.length > 0) href = anchorKey(item.href, block.anchors[0])
        const newItem: TOCItem = { id: '', label, href, children: [] }
        parent.push(newItem)
        stack.push({ level, items: newItem.children })
      }
    }
    assignTocIds(toc, [])
    return toc
  }

  /** Port of fillMissingMetadata. */
  fillMissingMetadata(): void {
    if (this.metadata.title && this.metadata.coverHref) return
    if (this.spine.length === 0 || !this.spine[0].href) return
    const text = this.archive.text(this.cleanHref(this.spine[0].href))
    if (text === undefined) return
    const { title, heading, img } = scanXhtmlForFallbacks(text)
    if (!this.metadata.title) {
      if (title) this.metadata.title = title
      else if (heading) this.metadata.title = heading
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
        scheme: '',
        fileAs: '',
        role: '',
        displaySeq: 0,
        refinements: {},
      })
    }
    if (!this.metadata.coverHref && img) {
      this.metadata.coverHref = resolvePath(posixDir(this.spine[0].href), img)
    }
  }
}

/**
 * DRM check: encrypted spine documents make a book unreadable — fail loudly
 * instead of producing garbage. Non-spine encrypted resources (typically
 * images) degrade to a warning; font obfuscation is ignored entirely.
 */
function checkEncryption(archive: Archive, book: Book): void {
  const encrypted = nonFontEncrypted(parseEncryption(archive))
  if (encrypted.length === 0) return
  const paths = new Set(encrypted.map((e) => e.uri))
  const spineEncrypted = book.spine.some((s) => s.href && paths.has(posixClean(s.href)))
  if (spineEncrypted) {
    throw new SpineError('drm_encrypted', 'EPUB content documents are DRM-protected')
  }
  book.warn(
    'drm',
    `${encrypted.length} encrypted resource(s) will be unreadable`,
    ENCRYPTION_PATH,
  )
}

function mergeConfig(opts?: Partial<Config>): Config {
  return {
    chunking: opts?.chunking ?? DEFAULT_CONFIG.chunking,
    rootfilePath: opts?.rootfilePath,
    fallbacks: { ...DEFAULT_FALLBACKS, ...opts?.fallbacks },
    blockAttributes: opts?.blockAttributes === true,
    maxInflatedBytes: opts?.maxInflatedBytes,
  }
}

/** Port of parse.go's openWithConfig — parse an EPUB from bytes into a Book. */
export function parse(bytes: Uint8Array, opts?: Partial<Config>): Book {
  const cfg = mergeConfig(opts)
  const archive = new Archive(bytes, cfg.maxInflatedBytes)
  const book = new Book(archive, cfg)

  let rootfiles: string[] = []
  try {
    rootfiles = parseContainer(archive, (c, m, p) => book.warn(c, m, p))
  } catch (e) {
    book.warn('container', String(e), 'META-INF/container.xml')
    if (cfg.fallbacks.scanArchive) rootfiles = findOpfs(archive)
    else throw e
  }

  // A container can name an OPF that is not there (a wrong case or slash).
  if (!cfg.rootfilePath && cfg.fallbacks.scanArchive && !rootfiles.some((p) => archive.has(p))) {
    for (const p of rootfiles) book.warn('container', `rootfile not found: ${p}; scanning archive`, p)
    rootfiles = findOpfs(archive)
  }
  if (cfg.rootfilePath && !archive.has(cfg.rootfilePath)) {
    throw new SpineError('no_rootfile', `rootfilePath is not in the archive: ${cfg.rootfilePath}`)
  }

  let rootfilePath = cfg.rootfilePath || ''
  let opf: OpfData | null = null
  if (!rootfilePath && rootfiles.length > 0) {
    if (rootfiles.length > 1) {
      const sel = selectRootfile(archive, rootfiles)
      rootfilePath = sel.path || rootfiles[0]
      opf = sel.opf
      for (const w of sel.warnings) book.warn('opf', w, rootfilePath)
    } else {
      rootfilePath = rootfiles[0]
    }
  }
  if (rootfilePath && !opf) {
    const text = archive.text(rootfilePath)
    opf = text === undefined ? null : parseOpf(text, (c, m) => book.warn(c, m, rootfilePath))
    if (text !== undefined && !opf) book.warn('opf', ErrMalformedOPF.message, rootfilePath)
  }

  // No rootfile at all: scan-archive fallback.
  if (!rootfilePath && rootfiles.length === 0) {
    if (!cfg.fallbacks.scanArchive) throw ErrNoRootfile
    book.warn('container', 'no rootfile found; scanning archive', '')
    book.manifest = fallbackManifestFromArchive(archive)
    if (cfg.fallbacks.inferSpine) book.spine = fallbackSpineFromManifest(book.manifest)
    if (book.spine.length === 0) throw ErrNoSpine
    checkEncryption(archive, book)
    if (cfg.fallbacks.generateMetadata) book.fillMissingMetadata()
    if (cfg.fallbacks.generateTOC) book.toc = book.deriveTocFromHeadings()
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

  for (const [id, item] of book.manifest) {
    if (!item.path) item.path = resolvePath(book.basePath, item.href)
    book.manifest.set(id, item)
  }
  for (const s of book.spine) {
    if (!s.href && s.idRef) s.href = book.manifest.get(s.idRef)?.path ?? ''
  }

  if (book.manifest.size === 0 && cfg.fallbacks.scanArchive) {
    book.manifest = fallbackManifestFromArchive(archive)
  }
  if (!book.spine.some((s) => s.href) && cfg.fallbacks.inferSpine) {
    book.spine = fallbackSpineFromManifest(book.manifest)
    if (book.spine.length === 0) throw ErrNoSpine
    book.warn('spine', 'no usable reading order; using HTML files in path order', rootfilePath)
  }

  checkEncryption(archive, book)

  const cover = resolveCover(book.manifest, opf.coverId)
  if (cover) book.metadata.coverHref = cover
  if (cfg.fallbacks.generateMetadata) book.fillMissingMetadata()

  const tocPath = resolveTocPath(book.manifest, opf.spineToc)
  if (tocPath) {
    try {
      const nav = parseToc(archive, tocPath, (c, m, p) => book.warn(c, m, p))
      book.toc = nav.toc
      book.landmarks = nav.landmarks
      book.pageList = nav.pageList
    } catch (e) {
      book.warn('toc', String(e), tocPath)
    }
  }
  // An NCX holds no landmarks or page list; the EPUB3 nav beside it may, and
  // also stands in for an NCX that is missing or empty.
  const navPath = [...book.manifest.values()].find((i) => i.properties.includes('nav'))?.path
  if (navPath && navPath !== tocPath) {
    try {
      const nav = parseToc(archive, navPath, (c, m, p) => book.warn(c, m, p))
      if (book.toc.length === 0) book.toc = nav.toc
      book.landmarks = nav.landmarks
      book.pageList = nav.pageList
    } catch (e) {
      book.warn('toc', String(e), navPath)
    }
  }
  if (book.toc.length === 0 && cfg.fallbacks.generateTOC) {
    book.toc = book.deriveTocFromHeadings()
  }

  return book
}
