// Book -> EpubSpec: the bridge that makes parse -> modify -> write work.
// Chapters keep their ORIGINAL archive hrefs, so every internal reference
// in the blocks (already archive-resolved by the parser) stays valid in
// the rebuilt archive. writeEpub(bookToSpec(parse(broken))) is the
// normalizer: a cleaned, valid EPUB with the same content.
import { contentTypeFromHref, isExternalHref } from '../util'
import type { Book } from '../book'
import { pageKind } from '../fallback'
import { parseXhtmlBlocks } from '../xhtml'
import { isLegacyEncoded } from '../container'
import { declaredAsUtf8, extractDocumentMetadata, withHtml5Doctype } from './documentMetadata'
import { isWellFormed } from './wellFormed'
import { isArchivePath, XHTML_TYPE } from './model'
import { blockInlines } from './xhtmlWriter'
import type { ManifestItem, MetaValue, SpineItem, TOCItem, Warning } from '../types'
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

function extra(refinements: Record<string, string>, mapped: string[]): Record<string, string> | undefined {
  const entries = Object.entries(refinements).filter(([key]) => !mapped.includes(key))
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function metaValue(value: MetaValue): WriteMetaValue {
  return {
    value: value.value,
    language: value.language || undefined,
    fileAs: value.fileAs || undefined,
    role: value.role || undefined,
    otherRoles: value.otherRoles,
    type: value.scheme || undefined,
    displaySeq: value.displaySeq || undefined,
    properties: extra(value.refinements, ['file-as', 'role', 'date-type', 'dcterms:type', 'display-seq']),
  }
}

/** A normalized document is written as UTF-8, whatever the source declared. */
function asUtf8(meta: DocumentMetaSpec): DocumentMetaSpec {
  if (meta.httpEquiv?.toLowerCase() === 'content-type') {
    return { ...meta, content: meta.content?.replace(/(charset\s?=\s?)(?!utf-8)[^;\s]+/i, '$1utf-8') }
  }
  if (meta.attributes?.charset && !/^utf-8$/i.test(meta.attributes.charset)) {
    return { ...meta, attributes: { ...meta.attributes, charset: 'utf-8' } }
  }
  return meta
}

/** Stylesheets in the one simple field, if that can hold them; their order counts. */
function styleLinks(links: DocumentLinkSpec[]): { headLinks: DocumentLinkSpec[]; cssHrefs: string[] } {
  const isStyle = (link: DocumentLinkSpec) => /(?:^|\s)stylesheet(?:\s|$)/i.test(link.rel ?? '')
  const styles = links.filter(isStyle)
  const plain = styles.every((link) => link.rel?.trim().toLowerCase() === 'stylesheet' && !link.media && !link.title && !link.attributes)
  if (!plain) return { headLinks: links, cssHrefs: [] }
  return { headLinks: links.filter((link) => !isStyle(link)), cssHrefs: [...new Set(styles.map((link) => link.href))] }
}

function tocEntries(items: TOCItem[]): TocEntrySpec[] {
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
   * Keep source documents instead of rebuilding them from blocks, which hold
   * the text and structure but not every wrapper, picture size, or inline
   * style. By default each sound document is kept, so the book looks the same
   * (an XHTML 1 doctype in an EPUB3 book is updated), and only broken markup is
   * rebuilt. True keeps broken documents too; false rebuilds all of them, for
   * editing `chapter.content` as blocks or changing the EPUB version.
   */
  preserveDocumentXhtml?: boolean
  /** Reports deliberate drops such as invalidated digital signatures. */
  onWarning?: (warning: Warning) => void
}

export function bookToSpec(book: Book, opts?: BookToSpecOptions): EpubSpec {
  const meta = book.metadata
  const includeResources = opts?.includeResources !== false
  const relationshipHref = (id: string | undefined): string | undefined =>
    id ? book.manifest.get(id)?.path || undefined : undefined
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
    type: t.scheme || undefined,
    language: t.language || undefined,
    fileAs: t.fileAs || undefined,
    displaySeq: t.displaySeq || undefined,
    properties: extra(t.refinements, ['title-type', 'file-as', 'display-seq']),
  }))
  const people = (list: typeof meta.creators): WritePerson[] =>
    list.map((c) => ({
      name: c.value,
      fileAs: c.fileAs || undefined,
      role: c.role || undefined,
      otherRoles: c.otherRoles,
      language: c.language || undefined,
      displaySeq: c.displaySeq || undefined,
      properties: extra(c.refinements, ['file-as', 'role', 'display-seq']),
    }))
  // The first identifier becomes the package's own. Keep it the source's:
  // it is the book's identity, and the key that obfuscated fonts depend on.
  const own = book.uniqueIdentifier
  const identifiers: WriteIdentifier[] = [
    ...meta.identifiers.filter((i) => i.value === own),
    ...meta.identifiers.filter((i) => i.value !== own),
  ].map((i) => ({ value: i.value, scheme: i.type || i.scheme || undefined }))

  const report = (code: Warning['code'], message: string, path: string) =>
    opts?.onWarning?.({ code, message, path })

  const otherPackages = book.entryNames().filter((name) => /\.opf$/i.test(name) && name !== book.rootfilePath)
  if (book.rootfilePath && otherPackages.length > 0) {
    report('container', `only the version of the book in ${book.rootfilePath} is kept; dropped ${otherPackages.join(', ')}`, book.rootfilePath)
  }

  // The writer accepts one entry per path; a repeated itemref reads twice.
  const spine: SpineItem[] = []
  const packaged = new Set<string>()
  for (const item of book.spine) {
    if (!item.href) continue
    if (packaged.has(item.href)) {
      report('spine', `${item.href} is listed twice in the reading order; kept once`, item.href)
      continue
    }
    packaged.add(item.href)
    spine.push(item)
  }

  // resources: everything in the manifest that is not a content document,
  // the nav/ncx (regenerated), or the OPF itself
  const resources: ResourceSpec[] = []
  const addResource = (path: string, item?: ManifestItem): boolean => {
    if (!includeResources || !isArchivePath(path)) return false
    const lower = path.toLowerCase()
    if (lower === 'mimetype' || lower.startsWith('meta-inf/') || lower.endsWith('.opf')) return false
    const bytes = book.openResource(path)
    if (!bytes) return false
    packaged.add(path)
    resources.push({
      href: path,
      bytes,
      mediaType: item?.mediaType || undefined,
      properties: item?.properties.filter((p) => p !== 'cover-image' && p !== 'nav') ?? [],
      fallbackHref: relationshipHref(item?.fallbackId),
      mediaOverlayHref: relationshipHref(item?.mediaOverlayId),
      refinements: item?.refinements,
    })
    return true
  }
  let navHref: string | undefined
  let coverHref: string | undefined
  for (const item of book.manifest.values()) {
    if (!item.path || packaged.has(item.path)) continue
    if (isExternalHref(item.path)) {
      if (!includeResources || !item.mediaType) continue
      packaged.add(item.path)
      const { path: href, mediaType, properties, refinements } = item
      resources.push({ href, mediaType, properties, refinements, fallbackHref: relationshipHref(item.fallbackId) })
      continue
    }
    if (item.properties.includes('nav')) {
      // The nav is regenerated in place, so links to it keep working.
      if (isArchivePath(item.path) && /\.x?html?$/i.test(item.path)) navHref ??= item.path
      continue
    }
    const mediaType = (item.mediaType || contentTypeFromHref(item.path)).toLowerCase()
    if (mediaType !== 'application/x-dtbncx+xml') addResource(item.path, item)
  }
  if (meta.coverHref && resources.some((r) => r.href === meta.coverHref)) {
    coverHref = meta.coverHref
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
  const collectTitles = (items: TOCItem[]) => {
    for (const item of items) {
      const base = item.href.split('#')[0]
      if (base && item.label && !titleByHref.has(base)) titleByHref.set(base, item.label)
      collectTitles(item.children)
    }
  }
  collectTitles(book.toc)

  const epub2 = book.packageVersion.startsWith('2')
  const chapters = spine.map((item, i): ChapterSpec => {
    const manifestItem = book.manifest.get(item.idRef)
    const common = {
      title: titleByHref.get(item.href) ?? `Section ${i + 1}`,
      href: item.href,
      spineProperties: item.properties,
      fallbackHref: relationshipHref(manifestItem?.fallbackId),
      mediaOverlayHref: relationshipHref(manifestItem?.mediaOverlayId),
      refinements: manifestItem?.refinements,
      linear: item.linear,
      excludeFromToc: true, // the real TOC is supplied explicitly below
    }
    // An image, SVG or foreign page is not a document the Block model could describe.
    const mediaType = (manifestItem?.mediaType || contentTypeFromHref(item.href)).toLowerCase()
    const isMedia = mediaType.startsWith('image/svg') || pageKind(item.href, manifestItem, () => book.openTextResource(item.href)) !== 'document'
    const mediaBytes = isMedia ? book.openResource(item.href) : undefined
    if (mediaBytes) {
      return {
        ...common,
        mediaType: mediaType || 'application/octet-stream',
        content: { xhtmlBytes: mediaBytes },
        manifestProperties: manifestItem?.properties,
      }
    }

    const document = book.openTextResource(item.href)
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
    // An XHTML 1 doctype is at home in EPUB2, where it also defines `&nbsp;`
    // and the like, but invalid in EPUB3.
    const legacy = documentMetadata.legacyXhtml
    const sound = document !== undefined && isWellFormed(document, legacy && epub2)
    // Without its resources a document is better rebuilt than left with links
    // to them, if blocks can hold it.
    const preserveDocument =
      opts?.preserveDocumentXhtml ?? (sound && (includeResources || uniqueUnmodeled.length > 0))
    // An encoding that could not be decoded is still right in the original bytes.
    const updated =
      preserveDocument && sound && legacy && !epub2 && !document.includes('\ufffd') &&
      opts?.preserveDocumentXhtml === undefined
    if (!preserveDocument && uniqueUnmodeled.length > 0) {
      const warning: Warning = {
        code: 'content',
        message: `semantic normalization drops unmodeled document features: ${uniqueUnmodeled.join(', ')}`,
        path: item.href,
      }
      book.warn(warning.code, warning.message, warning.path)
      opts?.onWarning?.(warning)
    }
    const raw = preserveDocument ? book.openResource(item.href) : undefined
    // EPUB allows only Unicode; nothing else about the page changes.
    const recoded =
      raw !== undefined && sound && opts?.preserveDocumentXhtml === undefined &&
      !document.includes('\ufffd') && isLegacyEncoded(raw)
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
      content: updated ? { xhtml: withHtml5Doctype(document) } : recoded ? { xhtml: declaredAsUtf8(document) } : raw ? { xhtmlBytes: raw } : blocks,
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
  for (const item of [...chapters, ...resources]) {
    const from = item.href ?? ''
    item.fallbackHref = relationship(item.fallbackHref, 'fallback', from)
    item.mediaOverlayHref = relationship(item.mediaOverlayHref, 'media overlay', from)
  }

  const links = meta.links.flatMap(({ rel, href, mediaType, properties }) => {
    if (rel && isExternalHref(href)) return [{ rel, href, mediaType: mediaType || undefined, properties }]
    report('metadata', `metadata link "${rel}" to ${href} is a file inside the book; dropped`, href)
    return []
  })
  // A contents list with no working entry is invalid, and useless to a reader.
  const works = (entry: TocEntrySpec): boolean =>
    packaged.has(entry.href.split(/[?#]/u)[0]) || (entry.children ?? []).some(works)
  let toc = tocEntries(book.toc)
  if (!toc.some(works)) toc = chapters.map((c) => ({ label: c.title, href: c.href ?? '' }))

  return {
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
      date: meta.pubDate || undefined,
      // entry 0 of a refined array speaks for the simple field
      dates:
        meta.dates.length > 0
          ? [...meta.dates].sort((a, b) => Number(b.value === meta.pubDate) - Number(a.value === meta.pubDate)).map(metaValue)
          : undefined,
      modified: meta.modified || undefined,
      description: meta.descriptions[0]?.value,
      descriptions: meta.descriptions.length > 0 ? meta.descriptions.map(metaValue) : undefined,
      subjects: meta.subjects.length > 0 ? meta.subjects.map(metaValue) : undefined,
      rights: meta.rights[0]?.value,
      rightsEntries: meta.rights.length > 0 ? meta.rights.map(metaValue) : undefined,
      series: meta.series ? { name: meta.series, index: meta.seriesIndex || undefined } : undefined,
      collections: meta.collections.map((c) => ({
        name: c.name,
        type: c.type || undefined,
        position: c.position || undefined,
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
    },
    chapters,
    resources,
    cover: coverHref ? { href: coverHref } : undefined,
    coverHref: resources.some((r) => r.href === coverHref && r.bytes) ? coverHref : undefined,
    toc,
    // Landmarks are kept in the contents page. A landmark for that page itself,
    // as in the guide of Sigil's books, is an error unless it is also in the spine.
    landmarks: tocEntries(book.landmarks).filter(({ href }) => {
      const path = href.split('#')[0]
      return path !== navHref || packaged.has(path)
    }),
    pageList: tocEntries(book.pageList),
    navHref,
    packagePrefix: book.packagePrefix || undefined,
    packageLanguage: book.packageLanguage || undefined,
    packageDir: book.packageDir || undefined,
    encryptionXml: includeResources
      ? book.openResource('META-INF/encryption.xml')
      : undefined,
    containerEntries: containerEntries.length > 0 ? containerEntries : undefined,
    options: epub2 ? { target: 'epub2' } : undefined,
  }
}
