// The metadata of a parsed book as `writeEpub` takes it.
import type { Book } from '../book'
import type { MetaValue, Refinement } from '../types'
import { isExternalHref } from '../util'
import type { EpubSpec, ResolvedSpec, WriteIdentifier, WriteMetaValue, WritePerson, WriteTitle } from './model'

export const copyOf = (refinements: Refinement[] | undefined): Refinement[] | undefined =>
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

export function metadataOf(book: Book, report: ResolvedSpec['warn']): EpubSpec['metadata'] {
  const meta = book.metadata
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

  const links = meta.links.flatMap(({ rel, href, mediaType, properties, refinements }) => {
    if (rel && isExternalHref(href)) return [{ rel, href, mediaType: mediaType || undefined, properties: [...properties], refinements: copyOf(refinements) }]
    report('metadata', `metadata link "${rel}" to ${href} is a file inside the book; dropped`, href)
    return []
  })
  return {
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
  }
}
