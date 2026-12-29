// What a book says of itself, in one shape: from the many lists of the package.
import type { Metadata as Package, MetaValue } from '../types'

/** Texts that the book does not have are absent, except `title` and `language`, which are ''; lists are empty. */
export interface Metadata {
  readonly title: string
  readonly authors: readonly Person[]
  /** BCP 47, such as `en` or `pt-BR`. */
  readonly language: string
  readonly subjects: readonly string[]
  /** The first is the one the book goes by. */
  readonly identifiers: readonly Identifier[]
  readonly subtitle?: string | undefined
  /** Translators, illustrators, and others, by `role`. */
  readonly contributors: readonly Person[]
  readonly publisher?: string | undefined
  /** ISO 8601, as is `modified`. */
  readonly published?: string | undefined
  readonly modified?: string | undefined
  /** As the book has it, often with HTML tags: text from a stranger, not safe HTML. */
  readonly description?: string | undefined
  readonly rights?: string | undefined
  readonly series?: { readonly name: string; readonly position?: string | undefined } | undefined
  /** All else by its EPUB 3 name, such as `schema:accessMode` or `dc:source`. What a book says more than once has the rest here: other titles in `dc:title`,
   *  and so `dc:description`, `dc:rights`, `dc:date`, `dc:publisher`, and `dc:language`; other series and sets in `belongs-to-collection`. */
  readonly other: Readonly<Record<string, readonly string[]>>
}

export interface Person {
  readonly name: string
  /** 'Melville, Herman' */
  readonly sortAs?: string | undefined
  /** MARC code: aut, edt, ill, trl. Of an author, only if it is another than aut. */
  readonly role?: string | undefined
}

export interface Identifier {
  /** Without the `urn:isbn:` and the like that a known scheme has in front. */
  readonly value: string
  /** 'isbn', 'uuid', or 'doi' where Spine knows it, however the book writes it; else as the book has it. */
  readonly scheme?: string | undefined
}

/** A note of Spine to itself: the contents list was made with the text in view, and is not to be doubted. */
export const SETTLED = 'spine:chapters'
/** Addresses of chapters without a title that stand behind others: no contents list can have them. */
export const UNTITLED = 'spine:untitled'

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const PREFIXES: readonly [scheme: string, prefix: RegExp][] = [
  ['isbn', /^(?:urn:)?isbn(?:-1[03])?[:\s]\s*/i],
  ['uuid', /^(?:urn:)?uuid:\s*/i],
  ['doi', /^(?:(?:urn:|info:)?doi[:/]\s*|https?:\/\/(?:dx\.)?doi\.org\/)/i],
]
const KNOWN = new Set(PREFIXES.map(([scheme]) => scheme))

function isIsbn(value: string): boolean {
  const digits = value.replace(/[-\s]/g, '')
  if (!/^(?:97[89]\d{10}|\d{9}[\dXx])$/.test(digits)) return false
  const sum = [...digits].reduce((all, digit, i) => all + (/x/i.test(digit) ? 10 : Number(digit)) * (digits.length === 13 ? (i % 2 === 0 ? 1 : 3) : 10 - i), 0)
  return sum % (digits.length === 13 ? 10 : 11) === 0
}

export function readIdentifier(value: string, scheme: string): Identifier {
  for (const [known, prefix] of PREFIXES) if (prefix.test(value)) return { value: value.replace(prefix, ''), scheme: known }
  const said = scheme.trim()
  // codes of the ONIX list 5: 02 and 15 are ISBNs, 06 is a DOI
  const name = /^(?:isbn.*|0?2|15)$/i.test(said) ? 'isbn' : /^uuid$/i.test(said) || UUID.test(value) ? 'uuid' : /^(?:doi|0?6)$/i.test(said) ? 'doi' : said === '' && isIsbn(value) ? 'isbn' : said
  return name === '' ? { value } : { value, scheme: name }
}

/** As it stands in a package: the known ones as URNs. */
export const writeIdentifier = ({ value, scheme }: Identifier): { value: string; scheme?: string } => {
  const known = scheme?.toLowerCase()
  if (known && KNOWN.has(known)) return { value: PREFIXES.some(([, prefix]) => prefix.test(value)) ? value : `urn:${known}:${value}` }
  return { value, ...(scheme && { scheme }) }
}

const personOf = ({ value, fileAs, role }: MetaValue, isAuthor: boolean): Person => ({
  name: value,
  ...(fileAs && { sortAs: fileAs }),
  ...(role && !(isAuthor && role === 'aut') && { role }),
})

/** Some books write `en_US` or `English`: the first can be put right, the second says nothing that a program can use. */
export function languageTag(language: string): string {
  const tag = language.trim().replace(/_/g, '-')
  if (/^und$/i.test(tag)) return ''
  return /^[a-z]{2,3}(?:-[a-z\d]{1,8})*$/i.test(tag) || /^(?:i|x)-[a-z\d-]+$/i.test(tag) ? tag : ''
}

/** Whoever the book calls its creator without saying that it means something else than writing. */
export const isAuthor = ({ role }: Pick<MetaValue, 'role'>): boolean => role === '' || role === 'aut' || role === 'cre'

/** The one that is `title`, the subtitle, and all others. */
export function partTitles<T extends { type?: string | undefined }>(titles: readonly T[]): { main: T | undefined; subtitle: T | undefined; others: T[] } {
  const main = titles.find(({ type }) => type === 'main') ?? titles[0]
  const subtitle = titles.find((one) => one !== main && one.type === 'subtitle')
  return { main, subtitle, others: titles.filter((one) => one !== main && one !== subtitle) }
}

/** The collection that is the series: one without a type is taken for it. */
export const seriesIn = <T extends { type?: string | undefined }>(collections: readonly T[]): T | undefined => collections.find(({ type }) => type === 'series') ?? collections.find(({ type }) => !type)

/** All but the first with this value. */
const without = (entries: readonly MetaValue[], value: string): string[] => {
  const at = entries.findIndex((entry) => entry.value === value)
  return entries.filter((_, i) => i !== at).map((entry) => entry.value)
}

export function readMetadata(from: Package, ownIdentifier: string, isUntitled: boolean): Metadata {
  const creators = from.creators.some(isAuthor) ? from.creators.filter(isAuthor) : from.creators
  const others = [...from.creators.filter((creator) => !creators.includes(creator)), ...from.contributors]
  const subtitle = partTitles(from.titles).subtitle?.value
  const identifiers = [...from.identifiers].sort((a, b) => Number(b.value === ownIdentifier) - Number(a.value === ownIdentifier))
  const other: Record<string, string[]> = {}
  const add = (name: string, values: readonly string[]) => {
    // names come from the file: `__proto__` must stay a name
    if (values.length > 0) Object.defineProperty(other, name, { value: [...(Object.hasOwn(other, name) ? other[name] : []), ...values], enumerable: true, configurable: true, writable: true })
  }
  for (const [name, values] of Object.entries(from.dublinCore)) add(`dc:${name}`, values.map(({ value }) => value))
  add('dc:title', partTitles(from.titles).others.map(({ value }) => value))
  add('dc:description', without(from.descriptions, from.description))
  add('dc:rights', without(from.rightsEntries, from.rights))
  add('dc:date', without(from.dates, from.date))
  add('belongs-to-collection', from.collections.filter((one) => one !== seriesIn(from.collections)).map(({ name }) => name))
  add('dc:language', from.languages.slice(1))
  add('dc:publisher', from.publishers.slice(1).map(({ value }) => value))
  for (const [name, values] of Object.entries(from.properties)) add(name, values)
  for (const { name, content } of from.namedMeta) if (name !== SETTLED && name !== UNTITLED) add(name, [content])
  return {
    title: isUntitled ? '' : from.title,
    ...(subtitle && { subtitle }),
    authors: creators.map((creator) => personOf(creator, true)),
    contributors: others.map((person) => personOf(person, false)),
    language: languageTag(from.language),
    subjects: from.subjects.map(({ value }) => value),
    identifiers: identifiers.map(({ value, scheme }) => readIdentifier(value, scheme)),
    ...(from.publisher && { publisher: from.publisher }),
    ...(from.date && { published: from.date }),
    ...(from.modified && { modified: from.modified }),
    ...(from.description && { description: from.description }),
    ...(from.rights && { rights: from.rights }),
    ...(from.series && { series: { name: from.series.name, ...(from.series.index && { position: from.series.index }) } }),
    other,
  }
}
