// Book -> EpubSpec: the bridge that makes parse -> modify -> write work.
// Chapters keep their ORIGINAL archive hrefs, so every internal reference
// in the blocks (already archive-resolved by the parser) stays valid in
// the rebuilt archive. writeEpub(bookToSpec(parse(broken))) is the
// normalizer: a cleaned, valid EPUB with the same content.
import { contentTypeFromHref, isExternalHref } from '../util'
import type { Book } from '../book'
import { parseXhtmlBlocks } from '../xhtml'
import { extractDocumentMetadata } from './documentMetadata'
import type { MetaValue, TOCItem, Warning } from '../types'
import type {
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
    type: value.scheme || undefined,
    displaySeq: value.displaySeq || undefined,
    properties: extra(value.refinements, ['file-as', 'role', 'date-type', 'display-seq']),
  }
}

function tocEntries(items: TOCItem[]): TocEntrySpec[] {
  const out: TocEntrySpec[] = []
  for (const item of items) {
    const children = tocEntries(item.children)
    if (item.href) out.push({ label: item.label, href: item.href, children })
    else out.push(...children)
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
   * Keep each complete source XHTML/HTML document instead of normalizing it
   * through the Block model. Use this for surgical EPUB transforms that must
   * retain markup Spine does not model (MathML, inline SVG, media, scripts,
   * publisher-specific head metadata). True preserves every document; false
   * normalizes every document. By default Spine preserves EPUB3-compatible
   * documents with unmodeled features and normalizes documents the Block
   * model can retain. Legacy XHTML is normalized so it remains valid in the
   * generated EPUB3 package.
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
      language: c.language || undefined,
      displaySeq: c.displaySeq || undefined,
      properties: extra(c.refinements, ['file-as', 'role', 'display-seq']),
    }))
  const identifiers: WriteIdentifier[] = meta.identifiers.map((i) => ({
    value: i.value,
    scheme: i.type || i.scheme || undefined,
  }))

  // resources: everything in the manifest that is not a content document,
  // the nav/ncx (regenerated), or the OPF itself
  const resources: ResourceSpec[] = []
  const spinePaths = new Set(book.spine.map((item) => item.href).filter(Boolean))
  const includedRelationshipHref = (id: string | undefined): string | undefined => {
    const href = relationshipHref(id)
    return includeResources || (href !== undefined && spinePaths.has(href)) ? href : undefined
  }
  let coverHref: string | undefined
  if (includeResources) {
    for (const item of book.manifest.values()) {
      const path = item.path
      if (!path) continue
      const mediaType = (item.mediaType || contentTypeFromHref(path)).toLowerCase()
      if (spinePaths.has(path)) continue
      if (item.properties.includes('nav')) continue
      if (mediaType === 'application/x-dtbncx+xml') continue
      if (path.toLowerCase().endsWith('.opf')) continue
      const bytes = book.openResource(path)
      if (!bytes) continue
      const properties = item.properties.filter((p) => p !== 'cover-image' && p !== 'nav')
      resources.push({
        href: path,
        bytes,
        mediaType: item.mediaType || undefined,
        properties,
        fallbackHref: relationshipHref(item.fallbackId),
        mediaOverlayHref: relationshipHref(item.mediaOverlayId),
      })
    }
    if (meta.coverHref && resources.some((r) => r.href === meta.coverHref)) {
      coverHref = meta.coverHref
    }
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

  const chapters = book.spine
    .filter((item) => item.href)
    .map((item, i) => {
      const document = book.openTextResource(item.href)
      const documentBytes = book.openResource(item.href)
      const documentMetadata = extractDocumentMetadata(document ?? '', item.href)
      const manifestItem = book.manifest.get(item.idRef)
      const unmodeledProperties = new Set(['mathml', 'scripted', 'svg'])
      const unmodeled = [
        ...documentMetadata.unmodeledFeatures,
        ...(manifestItem?.properties.filter((property) => unmodeledProperties.has(property)) ?? []),
      ]
      const uniqueUnmodeled = [...new Set(unmodeled)]
      const preserveDocument =
        opts?.preserveDocumentXhtml === true ||
        (opts?.preserveDocumentXhtml === undefined &&
          uniqueUnmodeled.length > 0 &&
          !documentMetadata.legacyXhtml)
      if (!preserveDocument && uniqueUnmodeled.length > 0) {
        const warning: Warning = {
          code: 'content',
          message: `semantic normalization drops unmodeled document features: ${uniqueUnmodeled.join(', ')}`,
          path: item.href,
        }
        book.warn(warning.code, warning.message, warning.path)
        opts?.onWarning?.(warning)
      }
      return {
        title: titleByHref.get(item.href) ?? `Section ${i + 1}`,
        content:
          preserveDocument && documentBytes !== undefined
            ? { xhtmlBytes: documentBytes }
            : document !== undefined
              ? parseXhtmlBlocks(document, { baseHref: item.href, blockAttributes: true })
              : book.blocksByHref(item.href),
        href: item.href,
        language: documentMetadata.language,
        dir: documentMetadata.dir,
        epubPrefix: documentMetadata.epubPrefix,
        documentTitle: documentMetadata.documentTitle,
        htmlAttributes: documentMetadata.htmlAttributes,
        headAttributes: documentMetadata.headAttributes,
        bodyAttributes: documentMetadata.bodyAttributes,
        headMetadata: documentMetadata.headMetadata,
        headLinks: documentMetadata.headLinks.filter((link) => {
          if (includeResources || isExternalHref(link.href) || link.href.startsWith('#')) return true
          const path = link.href.split(/[?#]/u)[0]
          return spinePaths.has(path)
        }),
        cssHrefs: documentMetadata.stylesheetHrefs.filter(
          (href) => includeResources || isExternalHref(href),
        ),
        viewport: documentMetadata.viewport,
        inlineStyles: documentMetadata.inlineStyles,
        manifestProperties: preserveDocument
          ? manifestItem?.properties
          : manifestItem?.properties.filter((property) => !unmodeledProperties.has(property)),
        spineProperties: item.properties,
        fallbackHref: includedRelationshipHref(manifestItem?.fallbackId),
        mediaOverlayHref: includedRelationshipHref(manifestItem?.mediaOverlayId),
        linear: item.linear,
        excludeFromToc: true, // the real TOC is supplied explicitly below
      }
    })

  return {
    metadata: {
      title: meta.title,
      titles: titles.length > 0 ? titles : undefined,
      authors: people(meta.creators),
      contributors: people(meta.contributors),
      language: meta.language || undefined,
      languages: meta.languages.length > 0 ? meta.languages : undefined,
      identifiers: identifiers.length > 0 ? identifiers : undefined,
      publisher: meta.publisher || undefined,
      publishers: meta.publishers.length > 0 ? meta.publishers.map(metaValue) : undefined,
      date: meta.pubDate || undefined,
      dates: meta.dates.length > 0 ? meta.dates.map(metaValue) : undefined,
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
      pageProgression: book.pageProgression === 'default' ? undefined : book.pageProgression,
      properties: Object.keys(meta.properties).length > 0 ? meta.properties : undefined,
    },
    chapters,
    resources,
    cover: coverHref ? { href: coverHref } : undefined,
    toc: tocEntries(book.toc),
    landmarks: tocEntries(book.landmarks),
    pageList: tocEntries(book.pageList),
    packagePrefix: book.packagePrefix || undefined,
    packageLanguage: book.packageLanguage || undefined,
    packageDir: book.packageDir || undefined,
    encryptionXml: includeResources
      ? book.openResource('META-INF/encryption.xml')
      : undefined,
    containerEntries: containerEntries.length > 0 ? containerEntries : undefined,
    options: book.packageVersion.startsWith('2') ? { target: 'epub2' } : undefined,
  }
}
