// Book -> EpubSpec: the bridge that makes parse -> modify -> write work.
// Chapters keep their ORIGINAL archive hrefs, so every internal reference
// in the blocks (already archive-resolved by the parser) stays valid in
// the rebuilt archive. writeEpub(bookToSpec(parse(broken))) is the
// normalizer: a cleaned, valid EPUB with the same content.
import { contentTypeFromHref } from '../util'
import type { Book } from '../book'
import type { MetaValue, TOCItem } from '../types'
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
  /** copy non-content resources (images, fonts, css) into the spec (default true) */
  includeResources?: boolean
}

export function bookToSpec(book: Book, opts?: BookToSpecOptions): EpubSpec {
  const meta = book.metadata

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
  let coverHref: string | undefined
  if (opts?.includeResources !== false) {
    for (const item of book.manifest.values()) {
      const path = item.path
      if (!path) continue
      const mediaType = (item.mediaType || contentTypeFromHref(path)).toLowerCase()
      if (mediaType.includes('xhtml') || mediaType.includes('html')) continue
      if (mediaType === 'application/x-dtbncx+xml') continue
      if (path.toLowerCase().endsWith('.opf')) continue
      const bytes = book.openResource(path)
      if (!bytes) continue
      const properties = item.properties.filter((p) => p !== 'cover-image' && p !== 'nav')
      resources.push({ href: path, bytes, mediaType: item.mediaType || undefined, properties })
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
    .map((item, i) => ({
      title: titleByHref.get(item.href) ?? `Section ${i + 1}`,
      content: book.blocksByHref(item.href),
      href: item.href,
      linear: item.linear,
      excludeFromToc: true, // the real TOC is supplied explicitly below
    }))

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
  }
}
