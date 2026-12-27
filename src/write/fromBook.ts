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
import { asUtf8, declaredAsUtf8, extractDocumentMetadata, namesOldEncoding, withHtml5Doctype } from './documentMetadata'
import { isWellFormed } from './wellFormed'
import { repairDocument } from './repair'
import { XHTML_TYPE } from './model'
import { isArchivePath, pathProblem } from './paths'
import { blockInlines } from '../chunk'
import type { ManifestItem, MetaValue, Refinement, TocItem, Warning } from '../types'
import type {
  ChapterSpec,
  DocumentLinkSpec,
  DocumentMetaSpec,
  EpubSpec,
  TocEntrySpec,
  ResourceSpec,
  WritePerson,
  WriteTitle,
  WriteIdentifier,
  WriteMetaValue,
} from './model'

const copyOf = (refinements: Refinement[] | undefined): Refinement[] | undefined =>
  refinements?.length ? refinements.map((refinement) => (refinement.refinements ? { ...refinement, refinements: copyOf(refinement.refinements) } : { ...refinement })) : undefined

function metaValue(value: MetaValue): WriteMetaValue {
  return {
    value: value.value,
    language: value.language || undefined,
    fileAs: value.fileAs || undefined,
    role: value.role || undefined,
    otherRoles: value.otherRoles && [...value.otherRoles],
    type: value.type || undefined,
    displaySeq: value.displaySeq,
    refinements: copyOf(value.refinements),
  }
}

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

export function bookToSpec(book: Book, opts?: BookToSpecOptions): EpubSpec {
  const documents = opts?.documents ?? 'repair'
  renamed(opts, 'preserveDocumentXhtml', "documents: 'rebuild' (false) or 'keep' (true)")
  oneOf('documents', documents, ['repair', 'rebuild', 'keep'])
  const meta = book.metadata
  const includeResources = opts?.includeResources !== false
  const relationshipHref = (id: string | undefined): string | undefined =>
    id ? book.manifest.get(id)?.href || undefined : undefined
  const containerEntries = [] as { href: string; bytes: Uint8Array }[]
  for (const href of book.entryNames()) {
    const lower = href.toLowerCase()
    if (!lower.startsWith('meta-inf/') || lower === 'meta-inf/container.xml') continue
    if (lower === 'meta-inf/encryption.xml') continue
    // Repacking changes archive bytes and therefore invalidates both OCF
    // signatures and hash manifests. Never copy a stale authenticity claim.
    if (lower === 'meta-inf/signatures.xml' || lower === 'meta-inf/manifest.xml') {
      opts?.onWarning?.({
        code: 'resource',
        message: `${href} was not preserved because rewriting invalidates its signatures/hashes`,
        path: href,
      })
      continue
    }
    const bytes = book.openResource(href)
    if (bytes) containerEntries.push({ href, bytes })
  }

  const titles: WriteTitle[] = meta.titles.map((t) => ({
    value: t.value,
    type: t.type || undefined,
    language: t.language || undefined,
    fileAs: t.fileAs || undefined,
    displaySeq: t.displaySeq,
    refinements: copyOf(t.refinements),
  }))
  const people = (list: typeof meta.creators): WritePerson[] =>
    list.map((c) => ({
      name: c.value,
      fileAs: c.fileAs || undefined,
      role: c.role || undefined,
      otherRoles: c.otherRoles && [...c.otherRoles],
      language: c.language || undefined,
      displaySeq: c.displaySeq,
      refinements: copyOf(c.refinements),
    }))
  // The first identifier becomes the package's own. Keep it the source's:
  // it is the book's identity, and the key that obfuscated fonts depend on.
  const own = book.uniqueIdentifier
  const identifiers: WriteIdentifier[] = [
    ...meta.identifiers.filter((i) => i.value === own),
    ...meta.identifiers.filter((i) => i.value !== own),
  ].map((i) => ({ value: i.value, scheme: i.scheme || undefined, authority: i.authority }))

  const report = (code: Warning['code'], message: string, path: string) =>
    opts?.onWarning?.({ code, message, path })

  const otherPackages = book.entryNames().filter((name) => /\.opf$/i.test(name) && name !== book.rootfilePath)
  if (book.rootfilePath && otherPackages.length > 0) {
    report('container', `only the version of the book in ${book.rootfilePath} is kept; dropped ${otherPackages.join(', ')}`, book.rootfilePath)
  }

  // The writer accepts one entry per path; a repeated itemref reads twice.
  const packaged = new Set<string>()
  const spine = book.spine.filter(({ href }) => {
    if (!href) return false
    if (packaged.has(href)) report('spine', `${href} is listed twice in the reading order; kept once`, href)
    return !packaged.has(href) && packaged.add(href)
  })
  // Readers open pages at paths that the writer cannot make.
  const moved = new Map<string, string>()
  const names = spine.some(({ href }) => pathProblem(href)) ? new Set(book.entryNames()) : undefined
  for (const { href } of names ? spine : []) {
    const problem = pathProblem(href)
    if (!problem) continue
    const extension = /\.[a-z\d]{1,5}$/i.exec(href)?.[0] ?? '.xhtml'
    let name = `page-${moved.size + 1}${extension}`
    while (packaged.has(name) || names!.has(name)) name = `page-${name}`
    moved.set(href, name)
    packaged.delete(href)
    packaged.add(name)
    report('spine', `the path of ${href.slice(0, 80)} ${problem}; the page is now ${name}`, href)
  }
  if (moved.size > 0) report('content', documents === 'keep' ? 'kept pages still link to where the renamed ones were' : 'the pages are rebuilt from blocks, so that their links lead to the renamed ones', book.rootfilePath)
  /** Where a link leads now. */
  const follow = (href: string): string => {
    const [path] = href.split(/[?#]/u)
    return (moved.get(path) ?? path) + href.slice(path.length)
  }
  const followAll = (entries: TocEntrySpec[]): TocEntrySpec[] =>
    moved.size === 0 ? entries : entries.map((entry) => ({ ...entry, href: follow(entry.href), children: followAll(entry.children ?? []) }))

  // resources: everything in the manifest that is not a content document,
  // the nav/ncx (regenerated), or the OPF itself
  const resources: ResourceSpec[] = []
  const addResource = (path: string, item?: ManifestItem): boolean => {
    if (!includeResources) return false
    const lower = path.toLowerCase()
    if (lower === 'mimetype' || lower.startsWith('meta-inf/') || lower.endsWith('.opf')) return false
    const problem = pathProblem(path)
    if (problem) {
      if (!moved.has(path) && book.openResource(path)) report('resource', `the path of ${path.slice(0, 80)} ${problem}; left out`, path)
      return false
    }
    const bytes = book.openResource(path)
    if (!bytes) return false
    packaged.add(path)
    resources.push({
      href: path,
      bytes,
      mediaType: item?.mediaType || undefined,
      properties: item?.properties.filter((p) => p !== 'cover-image') ?? [],
      fallbackHref: relationshipHref(item?.fallbackId),
      mediaOverlayHref: relationshipHref(item?.mediaOverlayId),
      refinements: copyOf(item?.refinements),
    })
    return true
  }
  let navHref: string | undefined
  for (const item of book.manifest.values()) {
    if (!item.href || packaged.has(item.href)) continue
    if (isExternalHref(item.href)) {
      if (!includeResources || !item.mediaType) continue
      packaged.add(item.href)
      const { href, mediaType, properties, refinements } = item
      resources.push({ href, mediaType, properties: [...properties], refinements: copyOf(refinements), fallbackHref: relationshipHref(item.fallbackId) })
      continue
    }
    if (item.properties.includes('nav')) {
      // The nav is regenerated in place, so links to it keep working.
      if (isArchivePath(item.href) && /\.x?html?$/i.test(item.href)) navHref ??= item.href
      continue
    }
    const mediaType = (item.mediaType || mediaTypeFromHref(item.href)).toLowerCase()
    if (mediaType !== 'application/x-dtbncx+xml') addResource(item.href, item)
  }
  /** Is this file in the rewritten book? Real books reference files their
   *  manifest forgot; those are added rather than lost. */
  const included = (href: string, from: string): boolean => {
    const path = href.split(/[?#]/u)[0]
    if (path === '' || packaged.has(path) || path === navHref) return true
    if (!addResource(path)) return false
    report('resource', `${path} is used by ${from} but missing from the manifest; added`, path)
    return true
  }
  const relationship = (href: string | undefined, kind: string, from: string): string | undefined => {
    if (href === undefined || packaged.has(href) || (href === navHref && !epub2)) return href
    // omitting resources omits their relationships on purpose
    if (includeResources) report('resource', `${kind} ${href} of ${from} is not in the archive; dropped`, from)
    return undefined
  }

  // document <title>s: first TOC label pointing at each href, else a fallback
  const titleByHref = new Map<string, string>()
  const collectTitles = (items: TocItem[]) => {
    for (const item of items) {
      const base = item.href.split('#')[0]
      if (base && item.label && !titleByHref.has(base)) titleByHref.set(base, item.label)
      collectTitles(item.children)
    }
  }
  collectTitles(book.toc)

  const epub2 = book.packageVersion.startsWith('2')
  const hasLinear = spine.some(({ linear }) => linear)
  if (!hasLinear) report('spine', 'no page is part of the main reading order (linear="no"); all are now', book.rootfilePath)
  const chapters = spine.map((item, i): ChapterSpec => {
    const manifestItem = book.manifest.get(item.idRef)
    const common = {
      title: titleByHref.get(item.href) ?? `Section ${i + 1}`,
      href: moved.get(item.href) ?? item.href,
      spineProperties: [...item.properties],
      fallbackHref: relationshipHref(manifestItem?.fallbackId),
      mediaOverlayHref: relationshipHref(manifestItem?.mediaOverlayId),
      refinements: copyOf(manifestItem?.refinements),
      linear: item.linear || !hasLinear,
      excludeFromToc: true, // the real TOC is supplied explicitly below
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
    // In EPUB2 an XHTML 1 doctype also defines `&nbsp;` and the like.
    const isSource = original !== undefined && isWellFormed(original, epub2 && extractDocumentMetadata(original).legacyXhtml)
    const repaired = documents === 'repair' && original !== undefined && !isSource ? repairDocument(original, item.href, epub2) : undefined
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
      if (inline.href && moved.size > 0) inline.href = follow(inline.href)
      // a missing image is reported by writeEpub
      if (inline.kind === 'image' && inline.src && !isExternalHref(inline.src)) included(inline.src, item.href)
    }
    if (raw) for (const href of documentMetadata.mediaHrefs) if (!isExternalHref(href)) included(href, item.href)
    const droppedLinks = new Set<string>()
    const keepLink = (href: string): boolean => {
      if (isExternalHref(href) || href.startsWith('#') || included(href, item.href)) return true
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
      ...styleLinks(documentMetadata.headLinks.filter((link) => keepLink(link.href))),
      viewport: documentMetadata.viewport,
      inlineStyles: documentMetadata.inlineStyles,
      manifestProperties: preserveDocument
        ? [...new Set([...(properties ?? []), ...declared])]
        : properties?.filter((property) => !unmodeledProperties.has(property) && property !== 'remote-resources'),
    }
  })
  // Only now is the set of packaged files complete.
  const coverHref = resources.find((r) => r.href === meta.coverHref)?.href
  for (const item of [...chapters, ...resources]) {
    const from = item.href ?? ''
    item.fallbackHref = relationship(item.fallbackHref, 'fallback', from)
    item.mediaOverlayHref = relationship(item.mediaOverlayHref, 'media overlay', from)
  }

  const links = meta.links.flatMap(({ rel, href, mediaType, properties, refinements }) => {
    if (rel && isExternalHref(href)) return [{ rel, href, mediaType: mediaType || undefined, properties: [...properties], refinements: copyOf(refinements) }]
    report('metadata', `metadata link "${rel}" to ${href} is a file inside the book; dropped`, href)
    return []
  })
  // A contents list with no working entry is invalid, and useless to a reader.
  const works = (entry: TocEntrySpec): boolean =>
    packaged.has(entry.href.split(/[?#]/u)[0]) || (entry.children ?? []).some(works)
  let toc = followAll(tocEntries(book.toc))
  if (!toc.some(works)) toc = chapters.map((c) => ({ label: c.title, href: c.href ?? '' }))

  return {
    target: epub2 ? 'epub2' : undefined,
    metadata: {
      title: meta.title,
      titles: titles.length > 0 ? titles : undefined,
      authors: people(meta.creators),
      contributors: people(meta.contributors),
      language: meta.language || 'und', // the source does not say, and it need not be English
      languages: meta.languages.length > 0 ? [...meta.languages] : undefined,
      identifiers: identifiers.length > 0 ? identifiers : undefined,
      publisher: meta.publisher || undefined,
      publishers: meta.publishers.length > 0 ? meta.publishers.map(metaValue) : undefined,
      date: meta.date || undefined,
      // entry 0 of a refined array speaks for the simple field
      dates:
        meta.dates.length > 0
          ? [...meta.dates].sort((a, b) => Number(b.value === meta.date) - Number(a.value === meta.date)).map(metaValue)
          : undefined,
      modified: meta.modified || undefined,
      description: meta.description || undefined,
      descriptions: meta.descriptions.length > 0 ? meta.descriptions.map(metaValue) : undefined,
      subjects: meta.subjects.length > 0 ? meta.subjects.map(metaValue) : undefined,
      rights: meta.rights || undefined,
      rightsEntries: meta.rightsEntries.length > 0 ? meta.rightsEntries.map(metaValue) : undefined,
      series: meta.series && { name: meta.series.name, index: meta.series.index || undefined },
      collections: meta.collections.map((c) => ({
        name: c.name,
        type: c.type || undefined,
        position: c.position || undefined,
        refinements: copyOf(c.refinements),
      })),
      dublinCore:
        Object.keys(meta.dublinCore).length > 0
          ? Object.fromEntries(Object.entries(meta.dublinCore).map(([name, entries]) => [name, entries.map(metaValue)]))
          : undefined,
      links: links.length > 0 ? links : undefined,
      pageProgression: book.pageProgression === 'default' ? undefined : book.pageProgression,
      namedMeta: meta.namedMeta.length > 0 ? meta.namedMeta.map((m) => ({ ...m })) : undefined,
      properties: Object.keys(meta.properties).length > 0
        ? Object.fromEntries(Object.entries(meta.properties).map(([key, list]) => [key, [...list]]))
        : undefined,
      refinedProperties: meta.refinedProperties?.map((entry) => ({ ...entry, refinements: copyOf(entry.refinements)! })),
    },
    chapters,
    resources,
    cover: coverHref ? { href: coverHref } : undefined,
    coverHref: resources.some((r) => r.href === coverHref && r.bytes) ? coverHref : undefined,
    toc,
    // Landmarks are kept in the contents page. A landmark for that page itself,
    // as in the guide of Sigil's books, is an error unless it is also in the spine.
    landmarks: followAll(tocEntries(book.landmarks)).filter(({ href }) => {
      const path = href.split('#')[0]
      return path !== navHref || packaged.has(path)
    }),
    pageList: followAll(tocEntries(book.pageList)),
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
