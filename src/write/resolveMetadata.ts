// The metadata of a spec: simple fields and lists made one, dates, and accessibility.
import { DUBLIN_CORE, isWhole, metaValue } from './model'
import { invalid } from './paths'
import { isExternalHref } from '../util'
import type { ChapterSpec, EpubSpec, EpubTarget, ResolvedSpec, WriteMetadata, WriteMetaValue, WritePerson, WriteTitle } from './model'

const DEFAULT_MODIFIED = '2000-01-01T00:00:00Z'
const DATE = /^\d{4}(?:-\d\d(?:-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)?)?)?)?$/

/** A date in the one form `dcterms:modified` allows; undefined if it is none. */
function utcSeconds(date: string): string | undefined {
  if (!DATE.test(date)) return undefined
  // a time without a zone would be read as local, and differ by computer
  const isLocal = /T[\d:.]+$/.test(date)
  const at = new Date(isLocal ? `${date}Z` : date)
  // not 30 February, which would count as 1 March
  const day = new Date(date.slice(0, 10))
  if (Number.isNaN(at.getTime()) || Number.isNaN(day.getTime()) || !day.toISOString().startsWith(date.slice(0, 10))) return undefined
  const utc = at.toISOString().replace(/\.\d+Z$/, 'Z')
  return /^(?!0000)\d{4}-/.test(utc) ? utc : undefined // a zone may lead out of the calendar
}

function values(value: string | string[] | undefined): string[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

const withValue = <T extends string | WriteMetaValue>(e: T, v: string): T =>
  (typeof e === 'string' ? v : { ...(e as WriteMetaValue), value: v }) as T

/**
 * A set simple field is
 * authoritative for the PRIMARY entry of its refined array; the rest of the
 * array survives. The parser keeps the layers' primaries in agreement
 * (meta.title prefers the main-typed dc:title), so bookToSpec round-trips
 * are no-ops — this only bites when a consumer overrides one layer, which
 * previously lost silently to the other.
 */
function applySimpleOverrides(m: WriteMetadata): WriteMetadata {
  const out = { ...m }
  // primary title: the 'main'-typed entry, else the first untyped one. A
  // title already present ANYWHERE in the array is represented — never
  // rewrite or duplicate it (all-typed non-main arrays stay untouched).
  if (out.titles && out.titles.length > 0 && !out.titles.some((t) => t.value === out.title)) {
    let at = out.titles.findIndex((t) => t.type === 'main')
    if (at === -1) at = out.titles.findIndex((t) => !t.type)
    if (at === -1) {
      out.titles = [{ value: out.title, type: 'main' }, ...out.titles]
    } else {
      // the sort key belonged to the title being replaced
      out.titles = out.titles.map((t, i) => (i === at ? { ...t, value: out.title, fileAs: undefined } : t))
    }
  }
  const overrideFirst = <T extends string | WriteMetaValue>(
    simple: string | undefined,
    entries?: T[],
  ): T[] | undefined => {
    if (!simple || !entries || entries.length === 0) return entries
    if (metaValue(entries[0]).value === simple) return entries
    return [withValue(entries[0], simple), ...entries.slice(1)]
  }
  out.descriptions = overrideFirst(out.description, out.descriptions)
  out.publishers = overrideFirst(out.publisher, out.publishers)
  out.dates = overrideFirst(out.date, out.dates)
  out.rightsEntries = overrideFirst(out.rights, out.rightsEntries)
  out.languages = overrideFirst(out.language, out.languages)
  // Among other collections the series needs an entry of its own type; without a
  // type, readers take it for a series already. `position` survives a rename
  // unless the override restates the index.
  if (out.series && out.collections && out.collections.length > 0) {
    const at = out.collections.findIndex((c) => c.type === 'series')
    if (at !== -1) {
      const cur = out.collections[at]
      const next = {
        ...cur,
        name: out.series.name,
        ...(out.series.index !== undefined ? { position: String(out.series.index) } : {}),
      }
      if (next.name !== cur.name || next.position !== cur.position) {
        out.collections = out.collections.map((c, i) => (i === at ? next : c))
      }
    } else if (!out.collections.some((c) => !c.type && c.name === out.series!.name)) {
      out.collections = [...out.collections, { name: out.series.name, type: 'series', position: out.series.index?.toString() }]
    }
  }
  // a new identifier takes the place of the first, one of the list comes first
  const { identifier: own, identifiers } = out
  const same = identifiers?.find((i) => i.value === own?.value)
  if (own && same) out.identifier = { ...own, scheme: own.scheme ?? same.scheme }
  else if (own && identifiers?.length) out.identifiers = [own, ...identifiers.slice(1)]
  return out
}

/**
 * After the identifier is derived (identifiers are stable across this),
 * materialize each dual-layer pair into its refined array so the OPF writer
 * reads exactly ONE layer — the fallback rules live here and nowhere else.
 */
function materializeRefined(m: WriteMetadata, language: string): WriteMetadata {
  const out = { ...m }
  if (!out.titles || out.titles.length === 0) out.titles = [{ value: out.title, type: 'main' }]
  if (!out.languages || out.languages.length === 0) out.languages = [language]
  const lift = (entries: (string | WriteMetaValue)[] | undefined, simple: string | undefined) =>
    entries && entries.length > 0 ? entries : simple ? [simple] : []
  out.descriptions = lift(out.descriptions, out.description)
  out.publishers = lift(out.publishers, out.publisher)
  out.dates = lift(out.dates, out.date)
  out.rightsEntries = lift(out.rightsEntries, out.rights)
  if ((!out.collections || out.collections.length === 0) && out.series) {
    out.collections = [{ name: out.series.name, type: 'series', position: out.series.index?.toString() }]
  }
  return out
}

/** The fields of a spec that EPUB2 has no place for. */
function lostInEpub2(spec: EpubSpec): string[] {
  const { metadata: m } = spec
  const entries = [m.titles, m.authors, m.contributors, m.publishers, m.dates, m.descriptions, m.subjects, m.rightsEntries, ...Object.values(m.dublinCore ?? {})]
    .flatMap((list): (string | WriteMetaValue | WriteTitle | WritePerson)[] => list ?? [])
    .filter((entry) => typeof entry === 'object')
  const named = new Set<unknown>([...(m.authors ?? []), ...(m.contributors ?? [])])
  const items = [...flatChapters(spec.chapters), ...(spec.resources ?? [])]
  const fields: Record<string, unknown> = {
    'metadata.modified': m.modified,
    'metadata.links': m.links,
    // calibre's own entries hold the series
    'metadata.series': m.series?.alsoCalibre === false,
    'metadata.collections': m.collections?.some((c) => c.name !== m.series?.name),
    'metadata.pageProgression': m.pageProgression !== 'default' && m.pageProgression,
    'metadata.properties': Object.values(m.properties ?? {}).some((value) => value !== undefined),
    'metadata.accessibility': m.accessibility,
    'titles.type': m.titles?.some((t) => t.type && t.type !== 'main'),
    'fileAs of other than people': entries.some((entry) => entry.fileAs && !named.has(entry)),
    'role of other than people': entries.some((entry) => 'role' in entry && entry.role && !named.has(entry)),
    otherRoles: entries.some((entry) => 'otherRoles' in entry && entry.otherRoles?.length),
    displaySeq: entries.some((entry) => entry.displaySeq),
    refinements: [...entries, ...items, ...(m.refinedProperties ?? [])].some((entry) => entry.refinements?.length),
    mediaOverlayHref: items.some((item) => item.mediaOverlayHref),
    spineProperties: items.some((item) => 'spineProperties' in item && item.spineProperties?.length),
    // a page written as it is keeps its own
    epubPrefix: items.some((item) => 'epubPrefix' in item && item.epubPrefix && !isWhole(item)),
    packagePrefix: spec.packagePrefix,
    packageLanguage: spec.packageLanguage !== (m.language || m.languages?.[0]) && spec.packageLanguage,
    packageDir: spec.packageDir,
    fixedLayout: spec.fixedLayout,
  }
  return Object.entries(fields).flatMap(([name, value]) => (value && (typeof value !== 'object' || Object.keys(value).length > 0) ? [name] : []))
}

const flatChapters = (chapters: ChapterSpec[]): ChapterSpec[] => chapters.flatMap((c) => [c, ...flatChapters(c.tocChildren ?? [])])

/** The metadata before the lists are filled from the simple fields: identifiers are made
 *  from it, and stay the same. `finish` fills them. */
export function resolveMetadata(spec: EpubSpec, target: EpubTarget, warn: ResolvedSpec['warn']): { metadata: WriteMetadata; finish: () => ResolvedSpec['metadata'] } {
  const metadata = applySimpleOverrides(spec.metadata)
  for (const name of Object.keys(metadata.dublinCore ?? {})) {
    if (!DUBLIN_CORE.has(name)) invalid(`metadata.dublinCore has no element "${name}"`)
  }
  for (const link of metadata.links ?? []) {
    if (!link.rel || !isExternalHref(link.href)) invalid(`metadata link needs a rel and an external href: ${link.href}`)
  }
  const properties = { ...(metadata.properties ?? {}) }
  const { accessibility } = metadata
  metadata.accessibility = undefined
  const addAccessibility = (property: string, value: string | string[] | undefined) => {
    const additions = values(value)
    if (additions.length === 0) return
    const existing = values(properties[property])
    properties[property] = [...existing, ...additions]
  }
  if (accessibility) {
    addAccessibility('schema:accessibilityFeature', accessibility.feature)
    addAccessibility('schema:accessMode', accessibility.mode)
    addAccessibility('schema:accessModeSufficient', accessibility.modeSufficient)
    addAccessibility('schema:accessibilityHazard', accessibility.hazard)
    addAccessibility('schema:accessibilitySummary', accessibility.summary)
  }
  if (spec.fixedLayout) properties['rendition:layout'] = 'pre-paginated'
  if (Object.keys(properties).length > 0) metadata.properties = properties

  const language = metadata.language || metadata.languages?.[0] || 'und'
  const modified = utcSeconds(metadata.modified || DEFAULT_MODIFIED) ?? DEFAULT_MODIFIED
  if (target !== 'epub2' && metadata.modified && !utcSeconds(metadata.modified)) {
    warn('metadata', `modified is not a date: "${metadata.modified}"; wrote ${modified}`)
  }
  for (const date of new Set([metadata.date, ...(metadata.dates ?? []).map((entry) => metaValue(entry).value)])) {
    if (date && !DATE.test(date)) warn('metadata', `date is not in the form 2026, 2026-12, or 2026-12-24: "${date}"`)
  }
  if (target === 'epub2') {
    const lost = lostInEpub2(spec)
    if (lost.length > 0) warn('metadata', `EPUB2 has no place for ${lost.join(', ')}; left out`)
  }
  return { metadata, finish: () => ({ ...materializeRefined(metadata, language), language, modified }) }
}
