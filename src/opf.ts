// OPF (package document) parsing: metadata, manifest, spine, cover, EPUB3
// refinements/collections. Traverses the lenient in-tree XML model.
import { parseXmlLenient, attr as xattr, childByLocal, textOf, type XElement } from './minidom'
import { collapseWhitespace } from './xhtml'
import { isExternalHref, mediaTypeFromHref } from './util'
import type {
  Collection,
  Identifier,
  ManifestItem,
  Metadata,
  MetadataLink,
  MetaValue,
  Refinement,
  SpineItem,
  TocItem,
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
  guide: TocItem[]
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
    date: '',
    dates: [],
    subjects: [],
    rights: '',
    rightsEntries: [],
    description: '',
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

/** Metadata about metadata about metadata … */
const MAX_CHAIN = 8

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
    n = Math.min(n * 10 + (ch.charCodeAt(0) - 48), Number.MAX_SAFE_INTEGER)
  }
  return n
}

function mkMeta(id: string, value: string, lang = '', fileAs = '', role = ''): MetaValue {
  return { id, value, language: lang, type: '', fileAs, role, refinements: [] }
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
  const refinements = new Map<string, Refinement[]>()
  const metaTargets = new Map<string, MetaValue[]>()
  const identifierTargets = new Map<string, Identifier>()
  const collectionTargets = new Map<string, Collection>()
  const propertyTargets = new Map<string, { property: string; value: string }>()
  const linkTargets = new Map<string, MetadataLink>()
  /** By their own ids, for what is said about them in turn. */
  const chained = new Map<string, { refinement: Refinement; about: string }>()
  const refine = (target: string, id: string, refinement: Refinement) => {
    const about = target.replace(/^#/, '')
    const list = refinements.get(about)
    if (list) list.push(refinement)
    else refinements.set(about, [refinement])
    if (id && !chained.has(id)) chained.set(id, { refinement, about })
  }
  const track = (id: string, mv: MetaValue) => {
    if (!id) return
    const list = metaTargets.get(id) ?? []
    list.push(mv)
    metaTargets.set(id, list)
  }
  const addDate = (id: string, value: string, language: string, event = '') => {
    const mv = mkMeta(id, value, language)
    mv.type = event // EPUB2 opf:event: publication, modification, …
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
            const ident: Identifier = { id, value: text, scheme: attr(el, 'scheme') }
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
            meta.rightsEntries.push(mv)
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
          if (attr(el, 'href') && !attr(el, 'refines')) {
            const link: MetadataLink = {
              rel: attr(el, 'rel'),
              href: attr(el, 'href'),
              mediaType: attr(el, 'media-type'),
              properties: splitProps(attr(el, 'properties')),
            }
            meta.links.push(link)
            if (id && !linkTargets.has(id)) linkTargets.set(id, link)
          } else if (attr(el, 'rel') && isExternalHref(attr(el, 'href'))) {
            const refinement: Refinement = { property: attr(el, 'rel'), value: '', href: attr(el, 'href') }
            if (attr(el, 'media-type')) refinement.mediaType = attr(el, 'media-type')
            refine(attr(el, 'refines'), id, refinement)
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
              const refinement: Refinement = { property, value: text }
              if (lang) refinement.language = lang
              if (attr(el, 'scheme')) refinement.scheme = attr(el, 'scheme')
              refine(refines, idAttr, refinement)
            }
            break
          }
          // any other package-level property (rendition:*, schema:*, ...)
          if (property && text) {
            ;(meta.properties[property] ??= []).push(raw) // may be JSON or prose, as calibre's
            if (idAttr && !propertyTargets.has(idAttr)) propertyTargets.set(idAttr, { property, value: raw })
          }
          break
        }
      }
    }
  }

  for (const [id, { refinement, about }] of chained) {
    const own = refinements.get(id)
    // a file may chain them without end, or in a circle
    let above: string | undefined = about
    for (let i = 0; i < MAX_CHAIN && above !== undefined; i++) above = chained.get(above)?.about
    if (own && above === undefined) refinement.refinements = own
  }
  for (const [id, link] of linkTargets) if (refinements.has(id)) link.refinements = refinements.get(id)
  const refinedProperties = [...propertyTargets].flatMap(([id, entry]) => {
    const own = refinements.get(id)
    return own ? [{ ...entry, refinements: own }] : []
  })
  if (refinedProperties.length > 0) meta.refinedProperties = refinedProperties

  const uniqueId = attr(pkg, 'unique-identifier').trim()
  data.uniqueIdentifier = (uniqueId && identifierTargets.get(uniqueId)?.value) || ''

  // ---- manifest ----
  const manifestEl = childByLocal(pkg, 'manifest')
  if (manifestEl) {
    for (const el of manifestEl.children) {
      if (el.local !== 'item') continue
      const [rawHref, type] = [attr(el, 'href').trim(), attr(el, 'media-type')]
      const item: ManifestItem = {
        id: attr(el, 'id').trim(),
        href: '', // resolved by `parse`, which knows where the OPF is
        rawHref,
        // `media-type="cover"` is no type, and hides the picture from everyone
        mediaType: /^\s*[^/\s]+\s*$/.test(type) ? mediaTypeFromHref(rawHref) || type : type,
        properties: splitProps(attr(el, 'properties')),
      }
      const fallbackId = attr(el, 'fallback').trim()
      if (fallbackId) item.fallbackId = fallbackId
      const mediaOverlayId = attr(el, 'media-overlay').trim()
      if (mediaOverlayId) item.mediaOverlayId = mediaOverlayId
      if (item.id) manifest.set(item.id, item)
    }
    // once for each id, not for each element that claims it
    for (const item of manifest.values()) {
      const about = refinements.get(item.id)
      if (about) item.refinements = about.map((refinement) => ({ ...refinement }))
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

  applyRefinements(metaTargets, identifierTargets, collectionTargets, refinements, meta)
  // The MAIN dc:title is the book's title even when it isn't listed first —
  // title-type refinements only bind in applyRefinements, so pick here (the
  // simple/refined layers must agree on the primary or writer round-trips
  // through bookToSpec would mis-merge).
  const mainTitle = meta.titles.find((t) => t.type === 'main')
  if (mainTitle) meta.title = mainTitle.value
  // calibre series only when EPUB3 belongs-to-collection didn't provide one
  const series = meta.series?.name || calibreSeries
  if (series) meta.series = { name: series, index: meta.series?.index || calibreSeriesIndex }
  return data
}

function applyRefinements(
  metaTargets: Map<string, MetaValue[]>,
  identifierTargets: Map<string, Identifier>,
  collectionTargets: Map<string, Collection>,
  refinements: Map<string, Refinement[]>,
  meta: Metadata,
): void {
  const titles = new Set(meta.titles)
  const dates = new Set(meta.dates)
  for (const [id, props] of refinements) {
    const targets = metaTargets.get(id)
    if (targets) {
      applyMetaProps(targets.filter((mv) => titles.has(mv)), props, ['title-type'])
      applyMetaProps(targets.filter((mv) => dates.has(mv)), props, ['date-type', 'dcterms:type'])
      applyMetaProps(targets.filter((mv) => !titles.has(mv) && !dates.has(mv)), props, [])
    }
    const last = (property: string) => props.filter((p) => p.property === property && !p.href).at(-1)?.value
    const ident = identifierTargets.get(id)
    const kind = props.filter((p) => p.property === 'identifier-type' && !p.href).at(-1)
    if (ident && kind) {
      ident.scheme = kind.value
      if (kind.scheme) ident.authority = kind.scheme
    }
    const col = collectionTargets.get(id)
    if (col) {
      col.type = last('collection-type') ?? col.type
      col.position = last('group-position') ?? col.position
      const others = props.filter((p) => p.href || (p.property !== 'collection-type' && p.property !== 'group-position'))
      if (others.length > 0) col.refinements = others
    }
  }
  // series/seriesIndex come from ONE collection: the first series-typed
  // entry, else the first untyped one (bare belongs-to-collection is a de
  // facto series in the wild). Typed non-series collections ('set', ...)
  // never leak into the series fields.
  const seriesCol =
    meta.collections.find((c) => c.type === 'series') ?? meta.collections.find((c) => !c.type)
  if (seriesCol) meta.series = { name: seriesCol.name, index: seriesCol.position }
  if (!meta.title && meta.titles.length) meta.title = meta.titles[0].value
  if (!meta.language && meta.languages.length) meta.language = meta.languages[0]
  if (!meta.publisher && meta.publishers.length) meta.publisher = meta.publishers[0].value
  meta.description = meta.descriptions[0]?.value ?? ''
  meta.rights = meta.rightsEntries[0]?.value ?? ''
  // an unlabelled date is the publication date; a labelled other one is not,
  // unless it is all there is
  const date =
    meta.dates.find((d) => d.type === 'publication' || d.type === 'issued') ??
    meta.dates.find((d) => !d.type) ??
    meta.dates[0]
  if (date) meta.date = date.value
}

/** Refinements with a field of their own go there, the rest into the list. The
 *  entries are those with one id, so normally a single one. */
function applyMetaProps(entries: MetaValue[], props: Refinement[], typeNames: string[]): void {
  if (entries.length === 0) return
  const found: Partial<MetaValue> = {}
  const roles = new Set<string>()
  const refinements: Refinement[] = []
  let rank = typeNames.length
  for (const refinement of props) {
    const { property, value } = refinement
    if (refinement.href) refinements.push({ ...refinement })
    else if (property === 'file-as') found.fileAs = value
    else if (property === 'role') roles.add(value)
    else if (property === 'display-seq') found.displaySeq = atoiSafe(value)
    else if (typeNames.includes(property)) {
      if (typeNames.indexOf(property) <= rank) found.type = value
      rank = Math.min(rank, typeNames.indexOf(property))
    } else refinements.push({ ...refinement })
  }
  if (roles.size > 0) {
    found.role = roles.has('aut') ? 'aut' : [...roles][0]
    roles.delete(found.role)
    if (roles.size > 0) found.otherRoles = [...roles]
  }
  // what an EPUB2 `opf:event` says about a date stays
  Object.assign(entries[0], found, { refinements, type: entries[0].type || found.type || '' })
  // An id belongs to one entry. Where several have it, the others get only what
  // may be true of all, and is short: a small file could ask for gigabytes.
  const isShort = (text: string | undefined): text is string => text !== undefined && text.length <= 40
  for (const entry of entries.slice(1)) {
    if (isShort(found.role)) entry.role = found.role
    if (isShort(found.type)) entry.type ||= found.type
  }
}

/** Port of resolveCover — expects manifest items to have `href` resolved. */
export function resolveCover(manifest: Map<string, ManifestItem>, coverId: string): string {
  const isImage = (item: ManifestItem | undefined): item is ManifestItem =>
    item !== undefined && (item.mediaType || mediaTypeFromHref(item.href)).toLowerCase().startsWith('image/')
  const items = [...manifest.values()]
  // `<meta name="cover">` should name an item id; some books put the id of the
  // cover PAGE there, and some an href.
  const named = manifest.get(coverId)
  if (isImage(named)) return named.href
  const marked = items.find((item) => item.properties.includes('cover-image') && isImage(item))
  if (marked) return marked.href
  return items.find((item) => coverId !== '' && item.rawHref === coverId && isImage(item))?.href ?? ''
}
