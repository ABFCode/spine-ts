// The metadata of a new or a changed book, as the package has it. What did not change
// stays as detailed as it was: only the fields that say something else are written anew.
import type { Book as Package } from '../../book'
import type { WriteMetadata, WriteMetaValue, WritePerson } from '../../write/model'
import { invalidArgument } from '../errors'
import { isAuthor, partTitles, seriesIn, writeIdentifier, type Identifier, type Metadata, type Person } from '../metadata'
import { checkNames } from '../spans'
import type { NewMetadata } from './newTypes'

const FIELDS = ['title', 'subtitle', 'authors', 'contributors', 'language', 'subjects', 'identifiers', 'publisher', 'published', 'modified', 'description', 'rights', 'series', 'other']
const TEXTS = ['subtitle', 'publisher', 'published', 'modified', 'description', 'rights', 'language'] as const

/** As `book.metadata`, to change. */
export type DraftMetadata = { -readonly [K in keyof Omit<Metadata, 'language' | 'other' | 'authors' | 'contributors' | 'subjects' | 'identifiers'>]: Metadata[K] } & {
  /** See `setLanguage`. */
  readonly language: string
  authors: Person[]
  contributors: Person[]
  subjects: string[]
  identifiers: Identifier[]
  other: Record<string, string[]>
}

/** '' says that it is not known. */
export function checkLanguage(language: string | undefined, what: string): void {
  if (language !== undefined && language !== '' && (typeof language !== 'string' || !/^[A-Za-z]{2,8}(?:-[A-Za-z\d]{1,8})*$/.test(language))) invalidArgument(`${what} must be a tag such as en or pt-BR, got ${JSON.stringify(language)}`)
}

export function checkMetadata(given: NewMetadata | DraftMetadata | undefined): void {
  if (typeof given !== 'object' || given === null) invalidArgument('a book needs metadata, with a title')
  checkNames('the metadata', given, FIELDS)
  if (typeof given.title !== 'string') invalidArgument('metadata.title must be a text')
  for (const name of TEXTS) if (given[name] !== undefined && typeof given[name] !== 'string') invalidArgument(`metadata.${name} must be a text`)
  for (const name of ['authors', 'contributors', 'subjects', 'identifiers'] as const) if (given[name] !== undefined && !Array.isArray(given[name])) invalidArgument(`metadata.${name} must be a list`)
  for (const person of [...(given.authors ?? []), ...(given.contributors ?? [])]) {
    if (typeof person === 'string' ? person.trim() === '' : typeof person !== 'object' || person === null) invalidArgument('a person needs a name')
    if (typeof person === 'string') continue
    checkNames('a person', person, ['name', 'sortAs', 'role'])
    if (typeof person.name !== 'string' || person.name.trim() === '') invalidArgument('a person needs a name')
    for (const name of ['sortAs', 'role'] as const) if (person[name] !== undefined && typeof person[name] !== 'string') invalidArgument(`${name} of a person must be a text`)
  }
  for (const subject of given.subjects ?? []) if (typeof subject !== 'string') invalidArgument('subjects are texts')
  for (const identifier of given.identifiers ?? []) {
    checkNames('an identifier', identifier, ['value', 'scheme'])
    if (typeof identifier.value !== 'string' || identifier.value.trim() === '') invalidArgument('an identifier needs a value')
    if (identifier.scheme !== undefined && typeof identifier.scheme !== 'string') invalidArgument('the scheme of an identifier must be a text')
  }
  if (given.series !== undefined) {
    checkNames('metadata.series', given.series, ['name', 'position'])
    const { name, position } = given.series
    if (typeof name !== 'string' || (position !== undefined && typeof position !== 'string')) invalidArgument('metadata.series must be { name, position }, both texts')
  }
  checkLanguage(given.language, 'metadata.language')
  if (given.other !== undefined && (typeof given.other !== 'object' || given.other === null)) invalidArgument('metadata.other must be an object of lists')
  for (const [name, values] of Object.entries(given.other ?? {})) if (!Array.isArray(values) || values.some((value) => typeof value !== 'string')) invalidArgument(`metadata.other['${name}'] must be a list of texts`)
}

const personOf = (person: string | Person, role?: string): WritePerson => {
  const { name, sortAs, role: own } = typeof person === 'string' ? { name: person } : person as Person
  // who stands with the authors is one, whatever else they were before
  const as = role === 'aut' && !isAuthor({ role: own ?? '' }) ? role : (own ?? role)
  return { name, ...(sortAs && { fileAs: sortAs }), ...(as && { role: as }) }
}

/** Of a new book. */
export function newMetadata(given: NewMetadata): WriteMetadata {
  const { title, subtitle, authors = [], contributors = [], language, subjects, identifiers, publisher, published, modified, description, rights, series, other = {} } = given
  const metadata: WriteMetadata = {
    title,
    ...(subtitle && { titles: [{ value: title, type: 'main' }, { value: subtitle, type: 'subtitle' }] }),
    authors: authors.map((author) => personOf(author, 'aut')),
    contributors: contributors.map((person) => personOf(person)),
    ...(language && { language }),
    ...(subjects && { subjects: [...subjects] }),
    ...(identifiers?.length && { identifiers: identifiers.map(writeIdentifier) }),
    ...(publisher && { publisher }),
    ...(published && { date: published }),
    ...(modified && { modified }),
    ...(description && { description }),
    ...(rights && { rights }),
    ...(series && { series: { name: series.name, ...(series.position && { index: series.position }) } }),
  }
  for (const [name, values] of Object.entries(other)) setOther(metadata, name, values, '')
  return metadata
}

/** EPUB 2 has only names and texts, which hold what EPUB 3 calls properties as well. */
export function metadataOf2(metadata: WriteMetadata): WriteMetadata {
  const { properties = {}, ...rest } = metadata
  const isLayout = ([name]: [string, unknown]) => name.startsWith('rendition:')
  const named = Object.entries(properties).filter((entry) => !isLayout(entry)).flatMap(([name, value]) => [value ?? []].flat().map((content) => ({ name, content })))
  if (named.length === 0) return metadata
  return { ...rest, properties: Object.fromEntries(Object.entries(properties).filter(isLayout)), namedMeta: [...(metadata.namedMeta ?? []), ...named] }
}

const DUBLIN_CORE = ['source', 'type', 'relation', 'coverage', 'format'] as const

/** Of EPUB itself, or of a vocabulary whose prefix needs no telling. */
const PROPERTY = /^(?:(?:a11y|dcterms|ibooks|marc|media|onix|rendition|schema|xsd):[\w-]+|source-of|pageBreakSource)$/

/** The prefixes of a package, with that of Apple, which has to be told, if something has it. */
export function prefixesOf(prefixes: string | undefined, { properties = {} }: WriteMetadata): string | undefined {
  const isMissing = Object.keys(properties).some((name) => name.startsWith('ibooks:')) && !/(?:^|\s)ibooks:\s/.test(prefixes ?? '')
  return isMissing ? `${prefixes ? `${prefixes} ` : ''}ibooks: http://vocabulary.itunes.apple.com/rdf/ibooks/vocabulary-extensions-1.0/` : prefixes
}

function setOther(metadata: WriteMetadata, name: string, values: readonly string[] | undefined, prefixes: string): void {
  const list = values?.length ? [...values] : undefined
  const element = /^dc:(.+)$/.exec(name)?.[1]
  const lists = { 'dc:description': ['description', 'descriptions'], 'dc:rights': ['rights', 'rightsEntries'], 'dc:date': ['date', 'dates'] } as const
  const valueOf = (entry: string | WriteMetaValue) => (typeof entry === 'string' ? entry : entry.value)
  if (name === 'dc:title') {
    const { main = { value: metadata.title, type: 'main' }, subtitle, others } = partTitles(metadata.titles ?? [])
    metadata.titles = [main, ...(subtitle ? [subtitle] : []), ...(list ?? []).map((value) => others.find((one) => one.value === value) ?? { value })]
  } else if (Object.hasOwn(lists, name)) {
    const [simple, many] = lists[name as keyof typeof lists]
    const [first, ...others] = metadata[many] ?? []
    const main = metadata[simple] === undefined ? [] : [first ?? metadata[simple]]
    metadata[many] = [...main, ...(list ?? []).map((value) => others.find((one) => valueOf(one) === value) ?? value)]
  } else if (name === 'belongs-to-collection') {
    const all = metadata.collections ?? []
    const series = metadata.series && (seriesIn(all) ?? { name: metadata.series.name, type: 'series', ...(metadata.series.index !== undefined && { position: String(metadata.series.index) }) })
    // without a type it would be taken for the series
    metadata.collections = [...(series ? [series] : []), ...(list ?? []).map((value) => all.find((one) => one !== series && one.name === value) ?? { name: value, type: 'set' })]
  } else if (element === 'language') metadata.languages = [metadata.language ?? 'und', ...(list ?? [])]
  else if (element === 'publisher') metadata.publishers = [...(metadata.publisher ? [metadata.publisher] : []), ...(list ?? [])]
  else if (element) {
    const known = DUBLIN_CORE.find((one) => one === element) ?? invalidArgument(`metadata.other cannot have ${name}: only dc:${[...DUBLIN_CORE, 'title', 'description', 'rights', 'date', 'language', 'publisher'].join(', dc:')}`)
    metadata.dublinCore = { ...metadata.dublinCore, [known]: list }
    if (!list) delete metadata.dublinCore[known]
  } else {
    if (name === 'dcterms:modified') invalidArgument('metadata.other cannot have dcterms:modified: set metadata.modified')
    // what is no property that every reader knows is written by its name alone, as the book had it that it came from
    const named = metadata.namedMeta?.some((meta) => meta.name === name) || !(PROPERTY.test(name) || (/^[\w-]+:[\w-]+$/.test(name) && ` ${prefixes}`.includes(` ${name.slice(0, name.indexOf(':'))}: `)) || Object.hasOwn(metadata.properties ?? {}, name))
    if (named) metadata.namedMeta = [...(metadata.namedMeta ?? []).filter((meta) => meta.name !== name), ...(list ?? []).map((content) => ({ name, content }))]
    else {
      metadata.properties = { ...metadata.properties }
      if (list) metadata.properties[name] = list
      else delete metadata.properties[name]
      if (metadata.refinedProperties) metadata.refinedProperties = metadata.refinedProperties.filter(({ property, value }) => property !== name || list?.includes(value))
    }
  }
}

const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** `was`: as the app got it; `now`: as it has it. `from`: how `was` stands in the package. */
export function changedMetadata(from: WriteMetadata, source: Package['metadata'], was: Metadata, now: DraftMetadata, prefixes = ''): WriteMetadata {
  const to: WriteMetadata = { ...from }
  if (now.title !== was.title) to.title = now.title
  if (now.subtitle !== was.subtitle) {
    const titles = (to.titles ?? [{ value: to.title, type: 'main' }]).filter(({ type }) => type !== 'subtitle')
    to.titles = now.subtitle ? [...titles.slice(0, 1).map((title) => ({ ...title, type: title.type ?? 'main' })), { value: now.subtitle, type: 'subtitle' }, ...titles.slice(1)] : titles
  }
  if (!isSame(now.authors, was.authors) || !isSame(now.contributors, was.contributors)) {
    // whoever stays keeps what else the book says of them
    const left = [...((from.authors ?? []) as WritePerson[]), ...((from.contributors ?? []) as WritePerson[])]
    const known = [...was.authors, ...was.contributors]
    const person = (one: Person, role?: string): WritePerson => {
      const at = left.findIndex(({ name }) => name === one.name)
      if (at === -1) return personOf(one, role)
      const [detailed] = left.splice(at, 1)
      return known.some((other) => isSame(other, one)) ? detailed : { ...detailed, ...personOf(one, role), ...(one.sortAs === undefined && { fileAs: undefined }) }
    }
    to.authors = now.authors.map((one) => person(one, 'aut')).map((one) => (isAuthor({ role: one.role ?? '' }) ? one : { ...one, role: 'aut' }))
    to.contributors = now.contributors.map((one) => person(one))
  }
  if (now.language !== was.language) {
    to.language = now.language || 'und'
    to.languages = [to.language, ...source.languages.slice(1)]
  }
  if (!isSame(now.subjects, was.subjects)) {
    const known = new Map((from.subjects ?? []).map((subject) => [(subject as WriteMetaValue).value, subject]))
    to.subjects = now.subjects.map((subject) => known.get(subject) ?? subject)
  }
  if (!isSame(now.identifiers, was.identifiers)) {
    // the same identifiers as in the book: they are the key of its fonts, too
    const known = new Map(was.identifiers.map((one, i) => [JSON.stringify(one), from.identifiers?.[i]]))
    to.identifiers = now.identifiers.map((one) => known.get(JSON.stringify(one)) ?? writeIdentifier(one))
    delete to.identifier
  }
  for (const [field, simple, list] of [['publisher', 'publisher', 'publishers'], ['published', 'date', 'dates'], ['description', 'description', 'descriptions'], ['rights', 'rights', 'rightsEntries']] as const) {
    if (now[field] === was[field]) continue
    to[simple] = now[field]
    if (!now[field]) Object.assign(to, { [list]: [] })
  }
  if (now.modified !== was.modified) to.modified = now.modified
  if (!isSame(now.series, was.series)) {
    to.series = now.series && { name: now.series.name, ...(now.series.position && { index: now.series.position }) }
    const isSeries = ({ type }: { type?: string }) => !type || type === 'series'
    // of what the book says twice no other copy is left; without a series there is none at all
    const others = (from.collections ?? []).filter((one) => !isSeries(one) || (now.series && one.name !== was.series?.name && one.name !== now.series.name))
    to.collections = now.series ? [{ name: now.series.name, type: 'series', position: now.series.position }, ...others] : others
  }
  for (const name of new Set([...Object.keys(was.other), ...Object.keys(now.other)])) if (!isSame(was.other[name], now.other[name])) setOther(to, name, now.other[name], prefixes)
  return to
}
