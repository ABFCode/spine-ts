// OPF (package document) parsing: metadata, manifest, spine, cover, EPUB3
// refinements/collections. Traverses the lenient in-tree XML model.
import { parseXmlLenient, attr as xattr, childByLocal, textOf, type XElement } from './minidom'
import { collapseWhitespace } from './xhtml'
import { contentTypeFromHref } from './util'
import type {
  Collection,
  Identifier,
  ManifestItem,
  Metadata,
  MetaValue,
  SpineItem,
  TOCItem,
  WarningCode,
} from './types'

export interface OpfData {
  metadata: Metadata
  manifest: Map<string, ManifestItem>
  spine: SpineItem[]
  spineToc: string
  coverId: string
  /** Value of the dc:identifier the package names as its unique-identifier. */
  uniqueIdentifier: string
  /** EPUB2 `<guide>` references, as landmarks (hrefs still relative). */
  guide: TOCItem[]
  version: string
  /** Raw EPUB3 package `prefix` declaration. */
  packagePrefix: string
  packageLanguage: string
  packageDir: 'ltr' | 'rtl' | 'auto' | ''
  /** Reading direction from the spine's page-progression-direction. */
  pageProgression: 'ltr' | 'rtl' | 'default'
}

export function emptyMetadata(): Metadata {
  return {
    title: '',
    titles: [],
    authors: [],
    creators: [],
    contributors: [],
    language: '',
    languages: [],
    identifiers: [],
    publisher: '',
    publishers: [],
    pubDate: '',
    dates: [],
    series: '',
    seriesIndex: '',
    subjects: [],
    rights: [],
    descriptions: [],
    modified: '',
    collections: [],
    coverHref: '',
    dublinCore: Object.create(null) as Record<string, MetaValue[]>,
    links: [],
    // keyed by names from the file, so `constructor` must not find anything
    properties: Object.create(null) as Record<string, string[]>,
    namedMeta: [],
  }
}

const attr = xattr

// EPUB2 guide types → EPUB3 landmark types, where the names differ.
const GUIDE_TYPES = new Map([
  ['text', 'bodymatter'],
  ['start', 'bodymatter'],
  ['title-page', 'titlepage'],
  ['acknowledgements', 'acknowledgments'],
])

function splitProps(s: string): string[] {
  const fields = s.split(/\s+/).filter(Boolean)
  return fields.length ? fields : []
}

function atoiSafe(v: string): number {
  let n = 0
  for (const ch of v.trim()) {
    if (ch < '0' || ch > '9') return n
    n = n * 10 + (ch.charCodeAt(0) - 48)
  }
  return n
}

function mkMeta(id: string, value: string, lang = '', fileAs = '', role = ''): MetaValue {
  return { id, value, language: lang, scheme: '', fileAs, role, displaySeq: 0, refinements: {} }
}

/**
 * Port of parseOPF. Returns null when the package document is unparseable
 * even after sanitization (caller decides how to degrade).
 */
export function parseOpf(
  xmlText: string,
  warn?: (code: WarningCode, message: string) => void,
): OpfData | null {
  const { root, errors } = parseXmlLenient(xmlText)
  if (!root) return null
  if (errors.length > 0) warn?.('opf', `malformed XML in OPF recovered: ${errors[0]}`)
  const pkg = root
  const meta = emptyMetadata()
  const manifest = new Map<string, ManifestItem>()
  const spine: SpineItem[] = []
  const data: OpfData = {
    metadata: meta,
    manifest,
    spine,
    spineToc: '',
    coverId: '',
    uniqueIdentifier: '',
    guide: [],
    version: '',
    packagePrefix: '',
    packageLanguage: '',
    packageDir: '',
    pageProgression: 'default',
  }

  data.version = (attr(pkg, 'version') || '').trim()
  data.packagePrefix = (attr(pkg, 'prefix') || '').trim()
  data.packageLanguage = (attr(pkg, 'lang') || '').trim()
  const packageDir = (attr(pkg, 'dir') || '').trim().toLowerCase()
  if (packageDir === 'ltr' || packageDir === 'rtl' || packageDir === 'auto') {
    data.packageDir = packageDir
  }

  let calibreSeries = ''
  let calibreSeriesIndex = ''
  const refinements = new Map<string, Record<string, string>>()
  /** The one refinement that commonly repeats. */
  const roles = new Map<string, string[]>()
  const metaTargets = new Map<string, MetaValue[]>()
  const identifierTargets = new Map<string, Identifier>()
  const collectionTargets = new Map<string, Collection>()
  const track = (id: string, mv: MetaValue) => {
    if (!id) return
    const list = metaTargets.get(id) ?? []
    list.push(mv)
    metaTargets.set(id, list)
  }
  const addDate = (id: string, value: string, language: string, event = '') => {
    const mv = mkMeta(id, value, language)
    mv.scheme = event // EPUB2 opf:event: publication, modification, …
    meta.dates.push(mv)
    track(id, mv)
  }

  // ---- metadata ----
  const metadataEl = childByLocal(pkg, 'metadata')
  if (metadataEl) {
    // OEB-era books wrap the entries once more
    const entries = metadataEl.children.flatMap((el) =>
      el.local === 'dc-metadata' || el.local === 'x-metadata' ? el.children : el,
    )
    for (const el of entries) {
      const name = el.local
      const id = attr(el, 'id')
      const lang = attr(el, 'lang')
      const fileAs = attr(el, 'file-as')
      const role = attr(el, 'role')
      const raw = textOf(el).trim()
      // names and labels are one line however the file is indented
      const text = name === 'description' || name === 'rights' ? raw : collapseWhitespace(raw)
      switch (name) {
        case 'title':
          if (text) {
            const mv = mkMeta(id, text, lang, fileAs, role)
            meta.titles.push(mv)
            track(id, mv)
            if (!meta.title) meta.title = text
          }
          break
        case 'creator':
          if (text) {
            const mv = mkMeta(id, text, lang, fileAs, role)
            meta.creators.push(mv)
            track(id, mv)
            meta.authors.push(text)
          }
          break
        case 'contributor':
          if (text) {
            const mv = mkMeta(id, text, lang, fileAs, role)
            meta.contributors.push(mv)
            track(id, mv)
          }
          break
        case 'subject':
          if (text) {
            const mv = mkMeta(id, text, lang)
            meta.subjects.push(mv)
            track(id, mv)
          }
          break
        case 'language':
          if (text) {
            if (!meta.language) meta.language = text
            meta.languages.push(text)
          }
          break
        case 'identifier':
          if (text) {
            const ident: Identifier = { id, scheme: attr(el, 'scheme'), value: text, type: '' }
            meta.identifiers.push(ident)
            if (id) identifierTargets.set(id, ident)
          }
          break
        case 'publisher':
          if (text) {
            const mv = mkMeta(id, text, lang)
            meta.publishers.push(mv)
            track(id, mv)
            if (!meta.publisher) meta.publisher = text
          }
          break
        case 'date':
          if (text) addDate(id, text, lang, attr(el, 'event'))
          break
        case 'description':
          if (text) {
            const mv = mkMeta(id, text, lang)
            meta.descriptions.push(mv)
            track(id, mv)
          }
          break
        case 'rights':
          if (text) {
            const mv = mkMeta(id, text, lang)
            meta.rights.push(mv)
            track(id, mv)
          }
          break
        case 'source':
        case 'type':
        case 'relation':
        case 'coverage':
        case 'format':
          if (text) {
            const mv = mkMeta(id, text, lang)
            ;(meta.dublinCore[name] ??= []).push(mv)
            track(id, mv)
          }
          break
        case 'link':
          // a refining link describes one entry by an id that does not survive
          if (attr(el, 'href') && !attr(el, 'refines')) {
            meta.links.push({
              rel: attr(el, 'rel'),
              href: attr(el, 'href'),
              mediaType: attr(el, 'media-type'),
              properties: splitProps(attr(el, 'properties')),
            })
          }
          break
        case 'meta': {
          const nameAttr = attr(el, 'name')
          const content = attr(el, 'content')
          const property = attr(el, 'property')
          const refines = attr(el, 'refines').replace(/^#/, '')
          const idAttr = attr(el, 'id')
          if (nameAttr && content) {
            if (nameAttr.toLowerCase() === 'cover') data.coverId = content
            // calibre's EPUB2-era series metadata (extremely common in the wild)
            else if (nameAttr === 'calibre:series') calibreSeries = content
            else if (nameAttr === 'calibre:series_index') calibreSeriesIndex = content
            else meta.namedMeta.push({ name: nameAttr, content })
          }
          if (property.endsWith('belongs-to-collection')) {
            if (text) {
              const col: Collection = { id: idAttr, name: text, type: '', position: '' }
              meta.collections.push(col)
              if (idAttr) collectionTargets.set(idAttr, col)
            }
            break
          }
          if (property.endsWith('modified')) {
            if (text) meta.modified = text
            break
          }
          if (property === 'dcterms:date' && text) {
            addDate(idAttr, text, attr(el, 'lang'))
            break
          }
          if (property && refines) {
            if (text) {
              const r = refinements.get(refines) ?? {}
              if (property === 'role') {
                const codes = roles.get(refines)
                if (codes) codes.push(text)
                else roles.set(refines, [text])
              }
              r[property] = text
              refinements.set(refines, r)
            }
            break
          }
          // any other package-level property (rendition:*, schema:*, ...)
          if (property && text) {
            ;(meta.properties[property] ??= []).push(raw) // may be JSON or prose, as calibre's
          }
          break
        }
      }
    }
  }

  const uniqueId = attr(pkg, 'unique-identifier').trim()
  data.uniqueIdentifier = (uniqueId && identifierTargets.get(uniqueId)?.value) || ''

  // ---- manifest ----
  const manifestEl = childByLocal(pkg, 'manifest')
  if (manifestEl) {
    for (const el of manifestEl.children) {
      if (el.local !== 'item') continue
      const item: ManifestItem = {
        id: attr(el, 'id').trim(),
        href: attr(el, 'href').trim(),
        mediaType: attr(el, 'media-type'),
        properties: splitProps(attr(el, 'properties')),
        fallbackId: attr(el, 'fallback').trim() || undefined,
        mediaOverlayId: attr(el, 'media-overlay').trim() || undefined,
        path: '',
      }
      const about = refinements.get(item.id)
      if (about) item.refinements = about
      if (item.id) manifest.set(item.id, item)
    }
  }

  // ---- spine ----
  const spineEl = childByLocal(pkg, 'spine')
  if (spineEl) {
    data.spineToc = attr(spineEl, 'toc').trim()
    const dir = attr(spineEl, 'page-progression-direction').toLowerCase()
    if (dir === 'ltr' || dir === 'rtl') data.pageProgression = dir
    for (const el of spineEl.children) {
      if (el.local !== 'itemref') continue
      const item: SpineItem = {
        idRef: attr(el, 'idref').trim(),
        href: '',
        linear: attr(el, 'linear').toLowerCase() !== 'no',
        properties: splitProps(attr(el, 'properties')),
      }
      if (item.idRef) spine.push(item)
    }
  }

  // ---- guide (EPUB2) ----
  for (const el of childByLocal(pkg, 'guide')?.children ?? []) {
    const type = attr(el, 'type').toLowerCase()
    const href = attr(el, 'href')
    if (el.local !== 'reference' || !href) continue
    data.guide.push({ id: '', label: attr(el, 'title') || type, href, epubType: GUIDE_TYPES.get(type) ?? type, children: [] })
  }

  for (const [id, codes] of roles) {
    if (codes.length < 2) continue
    const role = codes.includes('aut') ? 'aut' : codes[0]
    refinements.get(id)!.role = role
    const otherRoles = [...new Set(codes)].filter((code) => code !== role)
    for (const mv of metaTargets.get(id) ?? []) if (otherRoles.length > 0) mv.otherRoles = otherRoles
  }
  applyRefinements(metaTargets, identifierTargets, collectionTargets, refinements, meta)
  // The MAIN dc:title is the book's title even when it isn't listed first —
  // title-type refinements only bind in applyRefinements, so pick here (the
  // simple/refined layers must agree on the primary or writer round-trips
  // through bookToSpec would mis-merge).
  const mainTitle = meta.titles.find((t) => t.scheme === 'main')
  if (mainTitle) meta.title = mainTitle.value
  // calibre series only when EPUB3 belongs-to-collection didn't provide one
  if (!meta.series && calibreSeries) meta.series = calibreSeries
  if (!meta.seriesIndex && calibreSeriesIndex) meta.seriesIndex = calibreSeriesIndex
  return data
}

function applyRefinements(
  metaTargets: Map<string, MetaValue[]>,
  identifierTargets: Map<string, Identifier>,
  collectionTargets: Map<string, Collection>,
  refinements: Map<string, Record<string, string>>,
  meta: Metadata,
): void {
  for (const [id, props] of refinements) {
    const targets = metaTargets.get(id)
    if (targets) for (const mv of targets) applyMetaProps(mv, props)
    const ident = identifierTargets.get(id)
    if (ident && props['identifier-type']) ident.type = props['identifier-type']
    const col = collectionTargets.get(id)
    if (col) {
      if (props['collection-type']) col.type = props['collection-type']
      if (props['group-position']) col.position = props['group-position']
    }
  }
  // series/seriesIndex come from ONE collection: the first series-typed
  // entry, else the first untyped one (bare belongs-to-collection is a de
  // facto series in the wild). Typed non-series collections ('set', ...)
  // never leak into the series fields.
  const seriesCol =
    meta.collections.find((c) => c.type === 'series') ?? meta.collections.find((c) => !c.type)
  if (seriesCol) {
    if (!meta.series) meta.series = seriesCol.name
    if (!meta.seriesIndex && seriesCol.position) meta.seriesIndex = seriesCol.position
  }
  if (!meta.title && meta.titles.length) meta.title = meta.titles[0].value
  if (!meta.language && meta.languages.length) meta.language = meta.languages[0]
  if (!meta.publisher && meta.publishers.length) meta.publisher = meta.publishers[0].value
  // an unlabelled date is the publication date; a labelled other one is not,
  // unless it is all there is
  const pubDate =
    meta.dates.find((d) => d.scheme === 'publication' || d.scheme === 'issued') ??
    meta.dates.find((d) => !d.scheme) ??
    meta.dates[0]
  if (pubDate) meta.pubDate = pubDate.value
}

function applyMetaProps(mv: MetaValue, props: Record<string, string>): void {
  for (const [k, v] of Object.entries(props)) mv.refinements[k] = v
  if (props['file-as']) mv.fileAs = props['file-as']
  if (props['role']) mv.role = props['role']
  if (props['display-seq']) mv.displaySeq = atoiSafe(props['display-seq'])
  if (props['title-type'] && !mv.scheme) mv.scheme = props['title-type']
  const dateType = props['date-type'] || props['dcterms:type']
  if (dateType && !mv.scheme) mv.scheme = dateType
}

/** Port of resolveCover — expects manifest items to have `path` resolved. */
export function resolveCover(manifest: Map<string, ManifestItem>, coverId: string): string {
  const isImage = (item: ManifestItem | undefined): item is ManifestItem =>
    item !== undefined && (item.mediaType || contentTypeFromHref(item.path)).toLowerCase().startsWith('image/')
  const items = [...manifest.values()]
  // `<meta name="cover">` should name an item id; some books put the id of the
  // cover PAGE there, and some an href.
  const named = manifest.get(coverId)
  if (isImage(named)) return named.path
  const marked = items.find((item) => item.properties.includes('cover-image'))
  if (marked) return marked.path
  return items.find((item) => coverId !== '' && item.href === coverId && isImage(item))?.path ?? ''
}
