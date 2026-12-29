// Book -> EpubSpec: the bridge that makes parse -> modify -> write work.
// Chapters keep their ORIGINAL archive hrefs, so every internal reference
// in the blocks (already archive-resolved by the parser) stays valid in
// the rebuilt archive. writeEpub(bookToSpec(parse(broken))) is the
// normalizer: a cleaned, valid EPUB with the same content.
import { mediaTypeFromHref, isExternalHref } from '../util'
import type { Book } from '../book'
import { oneOf, renamed } from '../errors'
import { pageKind } from '../fallback'
import { parseXhtmlBlocks } from '../xhtml'
import { isLegacyEncoded } from '../container'
import { copyOf, metadataOf } from './bookMetadata'
import { asUtf8, declaredAsUtf8, extractDocumentMetadata, hasLegacyXhtmlDoctype, namesOldEncoding, withHtml5Doctype } from './documentMetadata'
import { isWellFormed } from './wellFormed'
import { repairDocument } from './repair'
import { XHTML_TYPE } from './model'
import { isArchivePath, pathProblem } from './paths'
import { blockInlines } from '../chunk'
import type { ManifestItem, SpineItem, TocItem, Warning } from '../types'
import type { ChapterSpec, ContainerEntrySpec, DocumentLinkSpec, EpubSpec, ResolvedSpec, ResourceSpec, TocEntrySpec } from './model'

/** Stylesheets in the one simple field, if that can hold them; their order counts. */
function styleLinks(links: DocumentLinkSpec[]): { headLinks: DocumentLinkSpec[]; cssHrefs: string[] } {
  const isStyle = (link: DocumentLinkSpec) => /(?:^|\s)stylesheet(?:\s|$)/i.test(link.rel ?? '')
  const styles = links.filter(isStyle)
  const plain = styles.every((link) => link.rel?.trim().toLowerCase() === 'stylesheet' && !link.media && !link.title && !link.attributes)
  if (!plain) return { headLinks: links, cssHrefs: [] }
  return { headLinks: links.filter((link) => !isStyle(link)), cssHrefs: [...new Set(styles.map((link) => link.href))] }
}

function tocEntries(items: TocItem[]): TocEntrySpec[] {
  const out: TocEntrySpec[] = []
  for (const item of items) {
    const children = tocEntries(item.children)
    if (item.href || (item.label && children.length > 0)) {
      out.push({ label: item.label, href: item.href, epubType: item.epubType, children })
    } else for (const child of children) out.push(child)
  }
  return out
}

export interface BookToSpecOptions {
  /**
   * Copy non-spine manifest resources (images, fonts, CSS, auxiliary XHTML)
   * into the spec (default true). False deliberately removes internal
   * stylesheet relationships from normalized documents, manifest
   * relationships to omitted resources, and encryption metadata whose
   * targets were omitted. Raw source documents can still contain references
   * to removed resources; callers using both options must repair those.
   */
  includeResources?: boolean
  /**
   * What to do with the pages. Blocks hold the text and structure, but not every
   * wrapper, picture size, or inline style, so a rebuilt page may look different.
   *
   * - 'repair' (default): keep each sound page as it is, so the book looks the
   *   same. In a broken one put right what is wrong, such as tags left open, and
   *   keep the rest; only if it would then not read the same, rebuild it from
   *   blocks. An XHTML 1 doctype in an EPUB3 book and an old encoding are updated.
   * - 'rebuild': make every page from blocks, to edit `chapter.content` or to
   *   change the EPUB version.
   * - 'keep': every page as it is, broken ones too.
   */
  documents?: 'repair' | 'rebuild' | 'keep'
  /** Reports deliberate drops such as invalidated digital signatures. */
  onWarning?: (warning: Warning) => void
}

type Report = ResolvedSpec['warn']

/** What META-INF holds besides the files that are made anew. */
function containerEntriesOf(book: Book, report: Report): ContainerEntrySpec[] {
  const entries: ContainerEntrySpec[] = []
  for (const href of book.entryNames()) {
    const lower = href.toLowerCase()
    if (!lower.startsWith('meta-inf/') || lower === 'meta-inf/container.xml') continue
    if (lower === 'meta-inf/encryption.xml') continue
    // Repacking changes archive bytes and therefore invalidates both OCF
    // signatures and hash manifests. Never copy a stale authenticity claim.
    if (lower === 'meta-inf/signatures.xml' || lower === 'meta-inf/manifest.xml') {
      report('resource', `${href} was not preserved because rewriting invalidates its signatures/hashes`, href)
      continue
    }
    const bytes = book.openResource(href)
    if (bytes) entries.push({ href, bytes })
  }
  return entries
}

/** The files of the book that go into the new one, and under which names. */
class Files {
  readonly resources: ResourceSpec[] = []
  /** The pages of the reading order, each once. */
  readonly spine: SpineItem[]
  /** Pages at paths that cannot be written, and where they are now. */
  readonly moved = new Map<string, string>()
  /** The contents page, which is made anew in its place, so that links to it keep working. */
  navHref: string | undefined
  private packaged = new Set<string>()

  constructor(private book: Book, private includeResources: boolean, private report: Report) {
    // The writer accepts one entry per path; a repeated itemref reads twice.
    this.spine = book.spine.filter(({ href }) => {
      if (!href) return false
      if (this.packaged.has(href)) report('spine', `${href} is listed twice in the reading order; kept once`, href)
      return !this.packaged.has(href) && this.packaged.add(href)
    })
    this.movePages()
  }

  /** Takes the files that the manifest names. */
  addListed(): void {
    for (const item of this.book.manifest.values()) {
      if (!item.href || this.packaged.has(item.href)) continue
      if (isExternalHref(item.href)) this.addRemote(item)
      else if (item.properties.includes('nav')) {
        if (isArchivePath(item.href) && /\.x?html?$/i.test(item.href)) this.navHref ??= item.href
      } else if ((item.mediaType || mediaTypeFromHref(item.href)).toLowerCase() !== 'application/x-dtbncx+xml') this.add(item.href, item)
    }
  }

  has(path: string): boolean {
    return this.packaged.has(path)
  }

  /** The archive path of the item with this id. */
  itemHref(id: string | undefined): string | undefined {
    return id ? this.book.manifest.get(id)?.href || undefined : undefined
  }

  /** Is this file in the rewritten book? Real books reference files their
   *  manifest forgot; those are added rather than lost. */
  include(href: string, from: string): boolean {
    const path = href.split(/[?#]/u)[0]
    if (path === '' || this.packaged.has(path) || path === this.navHref) return true
    if (!this.add(path)) return false
    this.report('resource', `${path} is used by ${from} but missing from the manifest; added`, path)
    return true
  }

  /** Where a link leads now. */
  follow(href: string): string {
    const [path] = href.split(/[?#]/u)
    return (this.moved.get(path) ?? path) + href.slice(path.length)
  }

  followAll(entries: TocEntrySpec[]): TocEntrySpec[] {
    if (this.moved.size === 0) return entries
    return entries.map((entry) => ({ ...entry, href: this.follow(entry.href), children: this.followAll(entry.children ?? []) }))
  }

  /** Readers open pages at paths that the writer cannot make. */
  private movePages(): void {
    const names = this.spine.some(({ href }) => pathProblem(href)) ? new Set(this.book.entryNames()) : undefined
    for (const { href } of names ? this.spine : []) {
      const problem = pathProblem(href)
      if (!problem) continue
      const extension = /\.[a-z\d]{1,5}$/i.exec(href)?.[0] ?? '.xhtml'
      let name = `page-${this.moved.size + 1}${extension}`
      while (this.packaged.has(name) || names!.has(name)) name = `page-${name}`
      this.moved.set(href, name)
      this.packaged.delete(href)
      this.packaged.add(name)
      this.report('spine', `the path of ${href.slice(0, 80)} ${problem}; the page is now ${name}`, href)
    }
  }

  private addRemote({ href, mediaType, properties, refinements, fallbackId }: ManifestItem): void {
    if (!this.includeResources || !mediaType) return
    this.packaged.add(href)
    this.resources.push({ href, mediaType, properties: [...properties], refinements: copyOf(refinements), fallbackHref: this.itemHref(fallbackId) })
  }

  /** Everything that is not a page, made anew (contents, NCX), or the package itself. */
  private add(path: string, item?: ManifestItem): boolean {
    if (!this.includeResources) return false
    const lower = path.toLowerCase()
    if (lower === 'mimetype' || lower.startsWith('meta-inf/') || lower.endsWith('.opf')) return false
    const problem = pathProblem(path)
    if (problem) {
      if (!this.moved.has(path) && this.book.openResource(path)) this.report('resource', `the path of ${path.slice(0, 80)} ${problem}; left out`, path)
      return false
    }
    const bytes = this.book.openResource(path)
    if (!bytes) {
      if (item) this.report('resource', `${path} is damaged, over the size limit, or not in the archive; left out`, path)
      return false
    }
    this.packaged.add(path)
    this.resources.push({
      href: path,
      bytes,
      mediaType: item?.mediaType || undefined,
      properties: item?.properties.filter((p) => p !== 'cover-image') ?? [],
      fallbackHref: this.itemHref(item?.fallbackId),
      mediaOverlayHref: this.itemHref(item?.mediaOverlayId),
      refinements: copyOf(item?.refinements),
    })
    return true
  }
}

/** The first label of the contents list for each page. */
function labelsOf(toc: TocItem[], labels = new Map<string, string>()): Map<string, string> {
  for (const { href, label, children } of toc) {
    const path = href.split('#')[0]
    if (path && label && !labels.has(path)) labels.set(path, label)
    labelsOf(children, labels)
  }
  return labels
}

export function bookToSpec(book: Book, opts?: BookToSpecOptions): EpubSpec {
  const documents = opts?.documents ?? 'repair'
  renamed(opts, 'preserveDocumentXhtml', "documents: 'rebuild' (false) or 'keep' (true)")
  oneOf('documents', documents, ['repair', 'rebuild', 'keep'])
  const includeResources = opts?.includeResources !== false
  const epub2 = book.packageVersion.startsWith('2')
  const report: Report = (code, message, path = '') => opts?.onWarning?.({ code, message, path })

  const containerEntries = containerEntriesOf(book, report)
  const otherPackages = book.entryNames().filter((name) => /\.opf$/i.test(name) && name !== book.rootfilePath)
  if (book.rootfilePath && otherPackages.length > 0) {
    report('container', `only the version of the book in ${book.rootfilePath} is kept; dropped ${otherPackages.join(', ')}`, book.rootfilePath)
  }
  const files = new Files(book, includeResources, report)
  const { resources, spine, moved } = files
  if (moved.size > 0) report('content', documents === 'keep' ? 'kept pages still link to where the renamed ones were' : 'the pages are rebuilt from blocks, so that their links lead to the renamed ones', book.rootfilePath)
  files.addListed()
  const { navHref } = files

  const labels = labelsOf(book.toc)
  const hasLinear = spine.some(({ linear }) => linear)
  if (!hasLinear) report('spine', 'no page is part of the main reading order (linear="no"); all are now', book.rootfilePath)
  const mended: string[] = []
  const chapters = spine.map((item, i): ChapterSpec => {
    const manifestItem = book.manifest.get(item.idRef)
    const common = {
      title: labels.get(item.href) ?? `Section ${i + 1}`,
      href: moved.get(item.href) ?? item.href,
      spineProperties: [...item.properties],
      fallbackHref: files.itemHref(manifestItem?.fallbackId),
      mediaOverlayHref: files.itemHref(manifestItem?.mediaOverlayId),
      refinements: copyOf(manifestItem?.refinements),
      linear: item.linear || !hasLinear,
      excludeFromToc: !labels.has(item.href), // `toc` below decides, until the caller takes it out
    }
    // An image, SVG or foreign page is not a document the Block model could describe.
    const mediaType = (manifestItem?.mediaType || mediaTypeFromHref(item.href)).toLowerCase()
    const isMedia = mediaType.startsWith('image/svg') || pageKind(item.href, manifestItem, () => book.openTextResource(item.href)) !== 'document'
    const mediaBytes = isMedia ? book.openResource(item.href) : undefined
    if (mediaBytes) {
      return {
        ...common,
        mediaType: mediaType || 'application/octet-stream',
        content: { bytes: mediaBytes },
        manifestProperties: manifestItem && [...manifestItem.properties],
      }
    }

    const original = book.openTextResource(item.href)
    if (original === undefined) report('content', 'the page is damaged, over the size limit, or not in the archive; it is empty in the new book', item.href)
    // In EPUB2 an XHTML 1 doctype also defines `&nbsp;` and the like.
    const isSource = original !== undefined && isWellFormed(original, epub2 && hasLegacyXhtmlDoctype(original))
    const repaired = documents === 'repair' && original !== undefined && !isSource ? repairDocument(original, item.href, epub2, common.title) : undefined
    const document = repaired ?? original
    const documentMetadata = extractDocumentMetadata(document ?? '', item.href)
    const unmodeledProperties = new Set(['mathml', 'scripted', 'svg', 'switch'])
    // the generated nav document is the only one that may claim `nav`
    const properties = manifestItem?.properties.filter((property) => property !== 'nav')
    const unmodeled = [
      ...documentMetadata.unmodeledFeatures,
      ...(properties?.filter((property) => unmodeledProperties.has(property)) ?? []),
    ]
    const uniqueUnmodeled = [...new Set(unmodeled)]
    // EPUB3 requires these flags on documents kept as they are
    const declared = Object.entries({ svg: 'svg', math: 'mathml' })
      .filter(([tag]) => documentMetadata.unmodeledFeatures.includes(tag))
      .map(([, property]) => property)
    // An XHTML 1 doctype is at home in EPUB2, but invalid in EPUB3.
    const legacy = documentMetadata.legacyXhtml
    const sound = isSource || repaired !== undefined
    if (repaired !== undefined) mended.push(item.href)
    else if (documents === 'repair' && original !== undefined && !isSource) report('content', 'the page is no well-formed XML and could not be put right; rebuilt from its blocks', item.href)
    // Without its resources a document is better rebuilt than left with links
    // to them, if blocks can hold it.
    const preserveDocument =
      documents === 'keep' ? !moved.has(item.href) : (documents === 'repair' && moved.size === 0 && sound && (includeResources || uniqueUnmodeled.length > 0))
    // An encoding that could not be decoded is still right in the original bytes.
    const updated =
      preserveDocument && isSource && legacy && !epub2 && !original.includes('\ufffd') && documents === 'repair'
    if (!preserveDocument && uniqueUnmodeled.length > 0) {
      report('content', `rebuilding the page drops what blocks cannot hold: ${uniqueUnmodeled.join(', ')}`, item.href)
    }
    const raw = preserveDocument ? book.openResource(item.href) : undefined
    // EPUB allows only Unicode; nothing else about the page changes.
    const recoded =
      raw !== undefined && isSource && documents === 'repair' &&
      !original.includes('\ufffd') && (isLegacyEncoded(raw) || namesOldEncoding(original))
    const blocks =
      raw
        ? []
        : document !== undefined
          ? parseXhtmlBlocks(document, { baseHref: item.href, blockAttributes: true })
          : book.blocksByHref(item.href)
    // An id on <html> or <body> is written there; the parser also gave it to
    // the first block.
    const written = new Set([documentMetadata.htmlAttributes.id, documentMetadata.bodyAttributes.id])
    for (const block of blocks) block.anchors = block.anchors?.filter((id) => !written.has(id))
    for (const inline of blockInlines(blocks)) {
      if (inline.href && moved.size > 0) inline.href = files.follow(inline.href)
      // a missing image is reported by writeEpub
      if (inline.kind === 'image' && inline.src && !isExternalHref(inline.src)) files.include(inline.src, item.href)
    }
    if (raw) for (const href of documentMetadata.mediaHrefs) if (!isExternalHref(href)) files.include(href, item.href)
    const droppedLinks = new Set<string>()
    const keepLink = (href: string): boolean => {
      if (isExternalHref(href) || href.startsWith('#') || files.include(href, item.href)) return true
      if (includeResources && !droppedLinks.has(href)) {
        droppedLinks.add(href)
        report('resource', `${item.href} links ${href}, which is not in the archive${raw ? '' : '; dropped'}`, item.href)
      }
      return false
    }
    return {
      ...common,
      // states that an extension such as .xml is deliberate
      mediaType: /\.x?html?$/i.test(item.href) ? undefined : XHTML_TYPE,
      content: raw && repaired !== undefined ? { xhtml: declaredAsUtf8(repaired) } : updated ? { xhtml: withHtml5Doctype(original) } : recoded ? { xhtml: declaredAsUtf8(original) } : raw ? { bytes: raw } : blocks,
      language: documentMetadata.language,
      dir: documentMetadata.dir,
      epubPrefix: documentMetadata.epubPrefix,
      documentTitle: documentMetadata.documentTitle,
      htmlAttributes: documentMetadata.htmlAttributes,
      headAttributes: documentMetadata.headAttributes,
      bodyAttributes: documentMetadata.bodyAttributes,
      headMetadata: documentMetadata.headMetadata.map(asUtf8),
      ...styleLinks(documentMetadata.headLinks.map((link) => ({ ...link, href: files.follow(link.href) })).filter((link) => keepLink(link.href))),
      viewport: documentMetadata.viewport,
      inlineStyles: documentMetadata.inlineStyles,
      manifestProperties: preserveDocument
        ? [...new Set([...(properties ?? []), ...declared])]
        : properties?.filter((property) => !unmodeledProperties.has(property) && property !== 'remote-resources'),
    }
  })
  if (mended.length > 0) report('content', `${mended.length} page(s) were no well-formed XML and have been put right: ${mended.slice(0, 3).join(', ')}${mended.length > 3 ? ', …' : ''}`, mended.length === 1 ? mended[0] : '')
  // Only now is the set of packaged files complete.
  // a guess is for who shows the book, and is nothing to write into it
  const coverHref = book.isCoverGuessed ? undefined : resources.find((r) => r.href === book.metadata.coverHref)?.href
  const relationship = (href: string | undefined, kind: string, from: string): string | undefined => {
    if (href === undefined || files.has(href) || (href === navHref && !epub2)) return href
    // omitting resources omits their relationships on purpose
    if (includeResources) report('resource', `${kind} ${href} of ${from} is not in the archive; dropped`, from)
    return undefined
  }
  for (const item of [...chapters, ...resources]) {
    const from = item.href ?? ''
    item.fallbackHref = relationship(item.fallbackHref, 'fallback', from)
    item.mediaOverlayHref = relationship(item.mediaOverlayHref, 'media overlay', from)
  }

  const metadata = metadataOf(book, report)
  // A contents list with no working entry is invalid, and useless to a reader.
  const works = (entry: TocEntrySpec): boolean =>
    files.has(entry.href.split(/[?#]/u)[0]) || (entry.children ?? []).some(works)
  let toc = files.followAll(tocEntries(book.toc))
  if (!toc.some(works)) toc = chapters.map((c) => ({ label: c.title, href: c.href ?? '' }))

  return {
    target: epub2 ? 'epub2' : undefined,
    metadata,
    chapters,
    resources,
    cover: coverHref ? { href: coverHref } : undefined,
    coverHref: resources.some((r) => r.href === coverHref && r.bytes) ? coverHref : undefined,
    toc,
    // Landmarks are kept in the contents page. A landmark for that page itself,
    // as in the guide of Sigil's books, is an error unless it is also in the spine.
    landmarks: files.followAll(tocEntries(book.landmarks)).filter(({ href }) => {
      const path = href.split('#')[0]
      return path !== navHref || files.has(path)
    }),
    pageList: files.followAll(tocEntries(book.pageList)),
    navHref,
    packagePrefix: book.packagePrefix || undefined,
    packageLanguage: book.packageLanguage || undefined,
    packageDir: book.packageDir || undefined,
    encryptionXml: includeResources
      ? book.openResource('META-INF/encryption.xml')
      : undefined,
    containerEntries: containerEntries.length > 0 ? containerEntries : undefined,
  }
}
