// Input spec for writeEpub, plus normalization/validation into a resolved
// internal build plan. All hrefs are archive-root-relative (the same
// convention the parser emits), so bookToSpec output plugs straight in.
import { SpineError } from '../errors'
import { decodeText } from '../container'
import { checkSpec, checkWriteOptions } from './checkSpec'
import { extractDocumentMetadata } from './documentMetadata'
import { mediaTypeFromHref, isExternalHref, posixClean, stableId } from '../util'
import type { Block, RefinedProperty, Refinement, Warning, WarningCode } from '../types'

export interface WriteMetaValue {
  value: string
  language?: string
  fileAs?: string
  role?: string
  otherRoles?: string[]
  /** Which date it is, such as `modification`. For `dates` only. */
  type?: string
  displaySeq?: number
  /** Whatever else there is to say about it, such as `alternate-script`. */
  refinements?: Refinement[]
}

export interface WritePerson {
  name: string
  fileAs?: string
  /** MARC relator code, e.g. 'aut', 'edt', 'ill', 'trl' */
  role?: string
  /** Further roles of the same person (EPUB3 only). */
  otherRoles?: string[]
  language?: string
  displaySeq?: number
  refinements?: Refinement[]
}

export interface WriteTitle {
  value: string
  /** EPUB3 title-type refinement: main | subtitle | short | collection | edition | expanded */
  type?: string
  language?: string
  fileAs?: string
  displaySeq?: number
  refinements?: Refinement[]
}

export interface WriteIdentifier {
  value: string
  scheme?: string
  /** The list of codes that `scheme` is from, such as `onix:codelist5` for `15`. */
  authority?: string
}

/** Dublin Core elements without a field of their own. */
export type DublinCoreElement = 'source' | 'type' | 'relation' | 'coverage' | 'format'
const DUBLIN_CORE = new Set<string>(['source', 'type', 'relation', 'coverage', 'format'] satisfies DublinCoreElement[])

/** A package-level `<link>` to an external URL (EPUB3 only). */
export interface WriteLink {
  rel: string
  href: string
  mediaType?: string
  properties?: string[]
  refinements?: Refinement[]
}

export interface WriteCollection {
  name: string
  type?: string
  position?: string
  refinements?: Refinement[]
}

/**
 * Metadata comes in dual layers, named as in the `Metadata` of a book: a SIMPLE field (`title`, `description`,
 * `publisher`, `date`, `rights`, `language`, `series`) and a REFINED array
 * (`titles`, `descriptions`, …) for multi-entry fidelity. When both are set,
 * the simple field is authoritative for the primary entry (the `main` title,
 * entry 0 of the others, the `series`-typed collection) and the refined
 * array contributes the rest — so overriding `title` on a `bookToSpec` spec
 * just works, subtitles included. To CLEAR a field, clear both layers:
 * an absent simple field defers entirely to the refined array.
 */
export interface WriteMetadata {
  title: string
  titles?: WriteTitle[]
  authors?: (string | WritePerson)[]
  contributors?: (string | WritePerson)[]
  /** BCP 47 tag, such as `en` or `pt-BR`. Default 'und', undetermined: set it,
   *  since readers pick fonts, hyphenation, and voices by it. */
  language?: string
  languages?: string[]
  identifier?: WriteIdentifier
  identifiers?: WriteIdentifier[]
  publisher?: string
  publishers?: (string | WriteMetaValue)[]
  /** publication date, ISO 8601 */
  date?: string
  dates?: (string | WriteMetaValue)[]
  /** When the book was last changed, ISO 8601. Default 2000-01-01, so that the
   *  same spec always gives the same bytes; for the time of writing, pass
   *  `new Date().toISOString()`. */
  modified?: string
  description?: string
  descriptions?: (string | WriteMetaValue)[]
  subjects?: (string | WriteMetaValue)[]
  rights?: string
  rightsEntries?: (string | WriteMetaValue)[]
  /** Also written the way calibre and many readers look for it, unless
   *  `alsoCalibre` is false. EPUB2 knows no other way. */
  series?: { name: string; index?: string | number; alsoCalibre?: boolean }
  collections?: WriteCollection[]
  pageProgression?: 'ltr' | 'rtl' | 'default'
  dublinCore?: Partial<Record<DublinCoreElement, (string | WriteMetaValue)[]>>
  links?: WriteLink[]
  /** raw package-level meta properties: rendition:*, schema:*, anything */
  properties?: Record<string, string | string[]>
  /** Metadata about some of `properties`, found by name and value (EPUB3 only). */
  refinedProperties?: RefinedProperty[]
  /** `<meta name content>` entries, such as Kindle's `fixed-layout`. */
  namedMeta?: { name: string; content: string }[]
  /** Accessibility metadata, added to `properties` under its schema.org names. */
  accessibility?: {
    feature?: string[]
    mode?: string | string[]
    modeSufficient?: string | string[]
    hazard?: string[]
    summary?: string
  }
}

/**
 * What a chapter says: blocks, an XHTML page or fragment, or plain text with
 * blank lines between paragraphs. Bytes and a complete page are written as they
 * are, so the fields of `ChapterSpec` for the page and its `<head>` have no
 * effect on them; `onWarning` names those that say something else.
 */
export type ChapterContent =
  | Block[]
  | { xhtml: string }
  | { bytes: Uint8Array }
  | { text: string }

export interface InlineStyleSpec {
  css: string
  media?: string
  type?: string
  title?: string
  attributes?: Record<string, string>
}

export interface DocumentLinkSpec {
  href: string
  rel?: string
  media?: string
  type?: string
  title?: string
  attributes?: Record<string, string>
}

export interface DocumentMetaSpec {
  name?: string
  property?: string
  httpEquiv?: string
  content?: string
  refines?: string
  scheme?: string
  attributes?: Record<string, string>
}

export interface ChapterSpec {
  title: string
  content: ChapterContent
  /** archive path; default text/chNNNNN.xhtml */
  href?: string
  /** Manifest media type; default application/xhtml+xml. Anything else (an
   *  SVG page, a picture) needs its complete source as `{ bytes }`. */
  mediaType?: string
  language?: string
  dir?: 'ltr' | 'rtl' | 'auto'
  /** Raw XHTML `epub:prefix` declaration for epub:type vocabularies. */
  epubPrefix?: string
  /** Source document title; defaults to the TOC/chapter title. */
  documentTitle?: string
  /** Additional safe attributes retained on the html/head/body elements. */
  htmlAttributes?: Record<string, string>
  headAttributes?: Record<string, string>
  bodyAttributes?: Record<string, string>
  /** Non-viewport metadata retained from the source document head. */
  headMetadata?: DocumentMetaSpec[]
  /** Link relationships retained from the source document head. */
  headLinks?: DocumentLinkSpec[]
  /** stylesheet hrefs (archive-relative) linked from this document */
  cssHrefs?: string[]
  /** raw document viewport meta content */
  viewport?: string
  /** Inline CSS retained from this document's head. */
  inlineStyles?: InlineStyleSpec[]
  /** EPUB3 manifest properties for this content document. */
  manifestProperties?: string[]
  /** EPUB3 spine itemref properties (page-spread-*, rendition:* overrides). */
  spineProperties?: string[]
  /** Archive href of this manifest item's fallback target. */
  fallbackHref?: string
  /** Archive href of this chapter's media-overlay document. */
  mediaOverlayHref?: string
  /** EPUB3 metadata about this item, such as `media:duration`. */
  refinements?: Refinement[]
  /** Chapters listed below this one in the contents, and read after it. */
  tocChildren?: ChapterSpec[]
  /** Leave it out of the contents list. */
  excludeFromToc?: boolean
  /** spine linear="no" */
  linear?: boolean
}

export interface ResourceSpec {
  /** Archive path; or the URL of a remote resource, which has no `bytes`. */
  href: string
  bytes?: Uint8Array
  mediaType?: string
  /** extra manifest properties */
  properties?: string[]
  /** Archive href of this manifest item's fallback target. */
  fallbackHref?: string
  /** Archive href of this resource's media-overlay document. */
  mediaOverlayHref?: string
  /** EPUB3 metadata about this item, such as `media:duration`. */
  refinements?: Refinement[]
}

export type PackagedResource = ResourceSpec & { bytes: Uint8Array }

export interface ContainerEntrySpec {
  /** Full path, starting with `META-INF/`; container.xml/encryption.xml are managed separately. */
  href: string
  bytes: Uint8Array
}

/** A picture of its own, or the `href` of one in `resources`. A picture goes to
 *  its `href`, else to `coverHref` of the spec, else to `images/cover.<ext>`. */
export type CoverSpec =
  | { bytes: Uint8Array; mediaType?: string; href?: string }
  | { href: string; bytes?: undefined; mediaType?: undefined }

export interface TocEntrySpec {
  label: string
  /** archive href, optionally with #fragment; '' for a heading that only
   *  groups its children */
  href: string
  /** required semantics for landmarks entries (e.g. 'bodymatter', 'toc',
   *  'cover'); defaults to 'bodymatter' there. Ignored for the TOC nav. */
  epubType?: string
  children?: TocEntrySpec[]
}

/** The version of EPUB to write: `epub3+ncx` also has the contents list of EPUB2,
 *  for older readers. */
export type EpubTarget = 'epub3+ncx' | 'epub3' | 'epub2'

/** How to write a book. What is in it is up to the spec. */
export interface WriteOptions {
  /** Line breaks and indentation in the files written. Default true. */
  prettyPrint?: boolean
  /** 0 (stored) to 9 (smallest). Default 6. */
  compressionLevel?: number
  /** Problems that do not stop the writing, such as a missing picture. Some are
   *  only looked for when this is given. */
  onWarning?: (warning: Warning) => void
}

export interface EpubSpec {
  /** Default 'epub3+ncx'. `bookToSpec` keeps an EPUB2 book as 'epub2'. */
  target?: EpubTarget
  metadata: WriteMetadata
  /** In reading order. */
  chapters: ChapterSpec[]
  resources?: ResourceSpec[]
  cover?: CoverSpec
  /** Where a cover given as `bytes` goes. `bookToSpec` sets it to the place of
   *  the old one, which the pages of the book show. */
  coverHref?: string
  /** The contents list. Without one it is made from the chapters; with one,
   *  their `title`, order, and nesting have no effect on it. */
  toc?: TocEntrySpec[]
  landmarks?: TocEntrySpec[]
  pageList?: TocEntrySpec[]
  /** Archive path of the generated EPUB3 nav document; default nav.xhtml.
   *  `bookToSpec` keeps the source's path so links to it still work. The package
   *  document stands in the same folder if all files of the book are in it. */
  navHref?: string
  /** Raw EPUB3 package `prefix` declaration for custom property vocabularies. */
  packagePrefix?: string
  /** Inherited language on the OPF package element. */
  packageLanguage?: string
  /** Inherited direction on the OPF package element. */
  packageDir?: 'ltr' | 'rtl' | 'auto'
  /**
   * Raw `META-INF/encryption.xml` bytes. `bookToSpec` supplies this when the
   * source uses font obfuscation or encrypted non-content resources, keeping
   * those archive bytes attached to their encryption metadata.
   */
  encryptionXml?: Uint8Array
  /** Additional OCF container metadata retained below META-INF. */
  containerEntries?: ContainerEntrySpec[]
  /** Page size of a fixed-layout book, whose pages are laid out like print. Sets
   *  `rendition:layout`, and the viewport of each page made here. */
  fixedLayout?: { width: number; height: number }
}

// ── resolved build plan ──────────────────────────────────────────────────────

export interface ResolvedChapter {
  title: string
  href: string
  mediaType: string
  content: ChapterContent
  language?: string
  dir?: 'ltr' | 'rtl' | 'auto'
  epubPrefix?: string
  documentTitle?: string
  htmlAttributes: Record<string, string>
  headAttributes: Record<string, string>
  bodyAttributes: Record<string, string>
  headMetadata: DocumentMetaSpec[]
  headLinks: DocumentLinkSpec[]
  cssHrefs: string[]
  viewport?: string
  inlineStyles: InlineStyleSpec[]
  manifestProperties: string[]
  spineProperties: string[]
  fallbackHref?: string
  mediaOverlayHref?: string
  refinements?: Refinement[]
  linear: boolean
  /** As the author gave it. */
  source: ChapterSpec
  inToc: boolean
  tocChildren: ResolvedChapter[]
}

export interface ResolvedSpec {
  metadata: Required<Pick<WriteMetadata, 'title' | 'language' | 'modified'>> & WriteMetadata
  identifier: WriteIdentifier
  chapters: ResolvedChapter[]      // flat, spine order
  chapterTree: ResolvedChapter[]   // nested, for the TOC
  resources: PackagedResource[]
  /** Manifest entries for files that live outside the archive. */
  remoteResources: ResourceSpec[]
  coverHref?: string
  opfHref: string
  navHref: string
  ncxHref: string
  toc?: TocEntrySpec[]
  landmarks: TocEntrySpec[]
  pageList: TocEntrySpec[]
  target: EpubTarget
  prettyPrint: boolean
  compressionLevel: number
  viewport?: { width: number; height: number }
  packagePrefix?: string
  packageLanguage?: string
  packageDir?: 'ltr' | 'rtl' | 'auto'
  encryptionXml?: Uint8Array
  containerEntries: ContainerEntrySpec[]
  warn: (code: WarningCode, message: string, path?: string) => void
}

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

function invalid(message: string): never {
  throw new SpineError('invalid_spec', `invalid epub spec: ${message}`)
}

const XML_ATTRIBUTE = /^[A-Za-z_][A-Za-z0-9_.:-]*$/u

function validateDocumentAttributes(
  values: Record<string, string> | undefined,
  kind: string,
  owned: Set<string>,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(values ?? {})) {
    const lower = name.toLowerCase()
    if (
      !XML_ATTRIBUTE.test(name) ||
      lower === 'xmlns' ||
      lower.startsWith('xmlns:') ||
      (lower.includes(':') && lower !== 'xml:space')
    ) {
      invalid(`${kind} attribute name is not safe XML: ${name}`)
    }
    if (owned.has(lower)) invalid(`${kind} attribute ${name} is managed by writeEpub`)
    if (typeof value !== 'string') invalid(`${kind} attribute ${name} must be a string`)
    out[name] = value
  }
  return out
}

/** Key-order-insensitive stringify for identifier derivation: two specs
 *  carrying the same data must produce the same deterministic identifier
 *  regardless of object-literal insertion order (JSON.stringify is
 *  insertion-order sensitive; a property test pins this law). */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  // honor toJSON (Date et al.) like JSON.stringify does — a Date-valued
  // field must contribute its ISO string, not '{}'
  const toJson = (v as { toJSON?: () => unknown }).toJSON
  if (typeof toJson === 'function') return canonicalJson(toJson.call(v))
  if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']'
  const keys = Object.keys(v as Record<string, unknown>).sort()
  return (
    '{' +
    keys
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => JSON.stringify(k) + ':' + canonicalJson((v as Record<string, unknown>)[k]))
      .join(',') +
    '}'
  )
}

function bytesFingerprint(bytes: Uint8Array): string {
  let hash = 2166136261
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619)
  return (hash >>> 0).toString(16).padStart(8, '0') + ':' + bytes.length
}

function values(value: string | string[] | undefined): string[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

/** Normalize a `string | WriteMetaValue` entry (shared with the OPF writer;
 *  `withValue` below is its write-side counterpart for the merge). */
export function metaValue(raw: string | WriteMetaValue): WriteMetaValue {
  return typeof raw === 'string' ? { value: raw } : raw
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

/** A normalized relative path that can name a zip entry. */
export function isArchivePath(href: string): boolean {
  return (
    href !== '' &&
    !/[\\?#\u0000-\u001f\u007f]/u.test(href) &&
    !href.startsWith('/') &&
    href !== '..' &&
    !href.startsWith('../') &&
    posixClean(href) === href &&
    !isExternalHref(href)
  )
}

const WRITER_ENTRIES = new Set(['mimetype', 'META-INF/container.xml', 'content.opf'])

/** Why the writer cannot give a file this path. */
export function pathProblem(href: string, allowMetaInf = false): string | undefined {
  if (isExternalHref(href)) return 'must be inside the archive'
  if (!isArchivePath(href)) return 'must be a clean archive path'
  if (!allowMetaInf && openedPath(href).toLowerCase().startsWith('meta-inf/')) return 'cannot use the reserved META-INF directory'
  if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(href)) return 'must be a clean archive path'
  if (/%25[0-9a-f]{2}/i.test(href)) return 'is escaped twice'
  if (WRITER_ENTRIES.has(openedPath(href))) return 'is owned by writeEpub'
  // object keys to the zip library: a number would come before the mimetype
  if (/^\d+$/.test(href) || href === '__proto__') return 'needs a real file name'
  // a drive letter of Windows, folders without end, and what a zip can name
  if (/^[a-z]:/i.test(openedPath(href))) return 'must be inside the archive'
  if (href.length > MAX_PATH || href.split('/').length > MAX_FOLDERS) return 'is too long'
  return undefined
}

export const XHTML_TYPE = 'application/xhtml+xml'

/** Escapes that decode: whole, valid UTF-8 characters. Not the slash, which
 *  readers keep escaped. */
const ESCAPED = new RegExp(
  '(?:' +
    [
      '%(?!2f)[0-7][0-9a-f]',
      '%(?:c[2-9a-f]|d[0-9a-f])%[89ab][0-9a-f]',
      '%(?:e0%[ab]|e[1-9abcef]%[89ab]|ed%[89])[0-9a-f]%[89ab][0-9a-f]',
      '%(?:f0%[9ab]|f[1-3]%[89ab]|f4%8)[0-9a-f]%[89ab][0-9a-f]%[89ab][0-9a-f]',
    ].join('|') +
    ')+',
  'gi',
)

/** The one file an href can open, however it is escaped. Readers differ in how
 *  often they decode a name, so names that ever become equal are the same. */
/** Far above any real book: a page links others with one `../` per folder. */
const MAX_FOLDERS = 64
const MAX_PATH = 4096

function openedPath(href: string): string {
  let path = href
  for (let i = 0; i < 5 && path.includes('%'); i++) {
    const decoded = path.replace(ESCAPED, decodeURIComponent)
    if (decoded === path) break
    path = decoded
  }
  return path.replace(/%2f/g, '%2F')
}

/** What EPUB3 wants declared about a page that is given as XHTML. */
function propertiesOf({ content, manifestProperties, mediaType }: ChapterSpec): string[] {
  if (Array.isArray(content) || 'text' in content) return []
  // `bookToSpec` hands on what the source declares
  if ('bytes' in content && (manifestProperties || (mediaType && mediaType !== XHTML_TYPE))) return []
  const source = 'xhtml' in content ? content.xhtml : decodeText(content.bytes)
  const { unmodeledFeatures: features, mediaHrefs } = extractDocumentMetadata(source)
  const property = { svg: 'svg', math: 'mathml', script: 'scripted', form: 'scripted' }
  const used = Object.entries(property).flatMap(([tag, name]) => (features.includes(tag) ? [name] : []))
  return mediaHrefs.some((href) => /^(?:https?:)?\/\//i.test(href)) ? [...used, 'remote-resources'] : used
}

/** Is it a complete page, which is written as it is? */
const isWhole = ({ content }: { content: ChapterContent }): boolean =>
  !Array.isArray(content) && ('bytes' in content || ('xhtml' in content && /<html[\s>]/i.test(content.xhtml)))

/** The fields of a spec that EPUB2 has no place for. */
function lostInEpub2(spec: EpubSpec): string[] {
  const { metadata: m } = spec
  const entries = [m.titles, m.authors, m.contributors, m.publishers, m.dates, m.descriptions, m.subjects, m.rightsEntries, ...Object.values(m.dublinCore ?? {})]
    .flatMap((list): (string | WriteMetaValue | WriteTitle | WritePerson)[] => list ?? [])
    .filter((entry) => typeof entry === 'object')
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
    otherRoles: entries.some((entry) => 'otherRoles' in entry && entry.otherRoles?.length),
    displaySeq: entries.some((entry) => entry.displaySeq),
    refinements: [...entries, ...items, ...(m.refinedProperties ?? [])].some((entry) => entry.refinements?.length),
    mediaOverlayHref: items.some((item) => item.mediaOverlayHref),
    spineProperties: items.some((item) => 'spineProperties' in item && item.spineProperties?.length),
    // a page written as it is keeps its own
    epubPrefix: items.some((item) => 'epubPrefix' in item && item.epubPrefix && !isWhole(item)),
    packagePrefix: spec.packagePrefix,
    fixedLayout: spec.fixedLayout,
  }
  return Object.entries(fields).flatMap(([name, value]) => (value && (typeof value !== 'object' || Object.keys(value).length > 0) ? [name] : []))
}

const flatChapters = (chapters: ChapterSpec[]): ChapterSpec[] => chapters.flatMap((c) => [c, ...flatChapters(c.tocChildren ?? [])])

/** What kind of picture these bytes are, if they say so. */
function imageType(bytes: Uint8Array): string | undefined {
  const head = String.fromCharCode(...bytes.subarray(0, 400))
  if (head.startsWith('\x89PNG')) return 'image/png'
  if (head.startsWith('GIF8')) return 'image/gif'
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp'
  if (head.startsWith('\xff\xd8')) return 'image/jpeg'
  return /<svg[\s>]/i.test(head) ? 'image/svg+xml' : undefined
}

export function resolveSpec(input: EpubSpec, options: WriteOptions = {}): ResolvedSpec {
  checkWriteOptions(options)
  const spec = checkSpec(input)
  if (!spec.metadata || !spec.metadata.title || spec.metadata.title.trim() === '') {
    invalid('metadata.title is required')
  }
  if (!Array.isArray(spec.chapters) || spec.chapters.length === 0) {
    invalid('at least one chapter is required')
  }

  const { onWarning } = options
  const warn = (code: WarningCode, message: string, path = '') => {
    onWarning?.({ code, message, path })
  }

  const target = spec.target ?? 'epub3+ncx'
  const validateArchivePath = (href: string, kind: string, allowMetaInf = false) => {
    const problem = pathProblem(href, allowMetaInf)
    if (problem) invalid(`${kind} path ${problem}: ${href.length > MAX_PATH ? `${href.slice(0, 80)}…` : href}`)
  }

  // chapters: assign hrefs, flatten the tree into spine order
  const flat: ResolvedChapter[] = []
  // by the file a reader opens: "a b.xhtml" and "a%20b.xhtml" are one
  const seenPaths = new Set<string>()
  const claimPath = (href: string) => {
    const path = isExternalHref(href) ? href : openedPath(href)
    if (seenPaths.has(path)) throw new SpineError('duplicate_href', `duplicate archive path: ${href}`)
    seenPaths.add(path)
  }
  // names the author chose come first, wherever they stand
  const chosen = new Set<string>()
  const choose = (list: ChapterSpec[]) => {
    for (const c of list) {
      if (typeof c.href === 'string') chosen.add(openedPath(c.href))
      choose(c.tocChildren ?? [])
    }
  }
  choose(spec.chapters)
  for (const r of spec.resources ?? []) if (typeof r.href === 'string') chosen.add(openedPath(r.href))
  let auto = 0
  const autoHref = (): string => {
    for (; ; auto++) {
      const href = `text/ch${String(auto).padStart(5, '0')}.xhtml`
      if (!chosen.has(href)) return href
    }
  }
  const resolveChapter = (c: ChapterSpec): ResolvedChapter => {
    if (!c.title && c.title !== '') invalid('chapter.title is required')
    if (c.content === undefined || c.content === null) {
      invalid(`chapter "${c.title}" has no content`)
    }
    auto++
    const href = c.href ?? autoHref()
    // a stated media type vouches for an unusual extension
    if (!c.mediaType && !/\.x?html?$/i.test(href)) {
      invalid(`chapter href must end in .xhtml/.html/.htm: ${href}`)
    }
    const mediaType = c.mediaType ?? XHTML_TYPE
    if (mediaType !== XHTML_TYPE && (Array.isArray(c.content) || !('bytes' in c.content))) {
      invalid(`chapter ${href} of type ${mediaType} needs its source as bytes`)
    }
    validateArchivePath(href, 'chapter')
    claimPath(href)
    const resolved: ResolvedChapter = {
      title: c.title,
      href,
      mediaType,
      content: c.content,
      language: c.language,
      dir: c.dir,
      epubPrefix: c.epubPrefix,
      documentTitle: c.documentTitle,
      htmlAttributes: validateDocumentAttributes(
        c.htmlAttributes,
        'html',
        new Set(['lang', 'xml:lang', 'dir', 'epub:prefix']),
      ),
      headAttributes: validateDocumentAttributes(c.headAttributes, 'head', new Set()),
      bodyAttributes: validateDocumentAttributes(c.bodyAttributes, 'body', new Set()),
      headMetadata: (c.headMetadata ?? []).map((meta) => ({
        ...meta,
        attributes: validateDocumentAttributes(
          meta.attributes,
          'head meta',
          new Set(['name', 'property', 'http-equiv', 'content', 'refines', 'scheme']),
        ),
      })),
      headLinks: (c.headLinks ?? []).map((link) => ({
        ...link,
        attributes: validateDocumentAttributes(
          link.attributes,
          'head link',
          new Set(['href', 'rel', 'media', 'type', 'title']),
        ),
      })),
      cssHrefs: c.cssHrefs ?? [],
      viewport: c.viewport,
      inlineStyles: (c.inlineStyles ?? []).map((style) => ({
        ...style,
        attributes: validateDocumentAttributes(
          style.attributes,
          'head style',
          new Set(['media', 'type', 'title']),
        ),
      })),
      manifestProperties: [...new Set([...(c.manifestProperties ?? []), ...propertiesOf(c)])],
      spineProperties: c.spineProperties ?? [],
      fallbackHref: c.fallbackHref,
      mediaOverlayHref: c.mediaOverlayHref,
      refinements: c.refinements,
      linear: c.linear !== false,
      source: c,
      inToc: c.excludeFromToc !== true,
      tocChildren: [],
    }
    flat.push(resolved)
    resolved.tocChildren = (c.tocChildren ?? []).map(resolveChapter)
    return resolved
  }
  const chapterTree = spec.chapters.map(resolveChapter)

  // resources
  const resources: PackagedResource[] = []
  const remoteResources: ResourceSpec[] = []
  for (const r of spec.resources ?? []) {
    if (!r.href) invalid('resource.href is required')
    const remote = isExternalHref(r.href) && r.bytes === undefined
    if (!remote) validateArchivePath(r.href, 'resource')
    claimPath(r.href)
    const mediaType = r.mediaType || mediaTypeFromHref(r.href)
    if (r.bytes) resources.push({ ...r, bytes: r.bytes, mediaType })
    else if (!remote) invalid(`resource ${r.href} has no bytes`)
    else if (!mediaType) invalid(`remote resource ${r.href} needs a mediaType`)
    else remoteResources.push({ ...r, mediaType })
  }

  const containerEntries: ContainerEntrySpec[] = []
  const containerNames = new Set<string>()
  for (const item of spec.containerEntries ?? []) {
    const lower = item.href.toLowerCase()
    validateArchivePath(item.href, 'container entry', true)
    if (!lower.startsWith('meta-inf/') || lower === 'meta-inf/container.xml') {
      invalid(`container entry must be below META-INF and cannot replace container.xml: ${item.href}`)
    }
    if (lower === 'meta-inf/encryption.xml') {
      invalid('use encryptionXml for META-INF/encryption.xml')
    }
    if (lower === 'meta-inf/signatures.xml' || lower === 'meta-inf/manifest.xml') {
      invalid(`${item.href} cannot be authored because writeEpub does not create valid signatures/hashes`)
    }
    if (!item.bytes) invalid(`container entry ${item.href} has no bytes`)
    // never opened through an href, so only the exact name counts
    if (containerNames.has(item.href)) throw new SpineError('duplicate_href', `duplicate archive path: ${item.href}`)
    containerNames.add(item.href)
    containerEntries.push(item)
  }

  // Many file systems and readers do not tell `A.xhtml` from `a.xhtml`.
  const folded = new Map<string, string>()
  for (const path of seenPaths) {
    const same = path.normalize('NFC').toLowerCase()
    const other = folded.get(same)
    if (other !== undefined) warn('resource', `${other} and ${path} differ only in case or accents; some readers open the wrong one`, path)
    folded.set(same, path)
  }

  // cover
  let coverHref: string | undefined
  if (spec.cover) {
    if (spec.cover.bytes) {
      const known = spec.cover.mediaType ?? imageType(spec.cover.bytes)
      const mediaType = known ?? 'image/jpeg'
      if (!known) warn('resource', 'the cover is no kind of picture Spine knows; written as a JPEG. Give it a mediaType')
      const ext = { 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg' }[mediaType] ?? 'jpg'
      const isImage = (r: ResourceSpec) => (r.mediaType ?? '').toLowerCase().startsWith('image/')
      // The pages show the old cover by its path, so the new one goes there.
      const place = spec.coverHref === undefined ? undefined : openedPath(spec.coverHref)
      const there = place !== undefined && (!seenPaths.has(place) || resources.some((r) => openedPath(r.href) === place && isImage(r)))
      coverHref = spec.cover.href ?? (there ? spec.coverHref! : `images/cover.${ext}`)
      validateArchivePath(coverHref, 'cover')
      const coverPath = openedPath(coverHref)
      if (seenPaths.has(coverPath)) {
        // cover.bytes is the authoritative claimant of its own path: a
        // colliding IMAGE resource (e.g. the source cover surviving
        // bookToSpec on a rewrite round-trip) is replaced IN PLACE (order
        // preserved), so "swap the cover" needs no knowledge of the default
        // path. Anything else there — a chapter, a stylesheet — is a real
        // authoring error and still throws.
        const at = resources.findIndex(
          (r) => openedPath(r.href) === coverPath && isImage(r),
        )
        if (at === -1) {
          throw new SpineError('duplicate_href', `duplicate archive path: ${coverHref}`)
        }
        const named = mediaTypeFromHref(coverHref)
        const note = named !== '' && named !== mediaType ? `; the name says ${named}, the picture is ${mediaType}` : ''
        warn('resource', `cover replaces resource at ${coverHref}${note}`, coverHref)
        coverHref = resources[at].href // as other entries refer to it
        resources[at] = { href: coverHref, bytes: spec.cover.bytes, mediaType }
      } else {
        seenPaths.add(coverPath)
        resources.push({ href: coverHref, bytes: spec.cover.bytes, mediaType })
      }
    } else if (spec.cover.href) {
      coverHref = spec.cover.href
      validateArchivePath(coverHref, 'cover')
      if (!resources.some((r) => r.href === coverHref)) {
        throw new SpineError(
          'unresolved_reference',
          `cover.href ${coverHref} is not among resources`,
        )
      }
    } else {
      invalid('cover needs bytes or an href referencing a resource')
    }
  }

  // The generated navigation documents give way to the book's own files: a
  // contents page in the spine is a chapter like any other.
  const free = (href: string): string => {
    const dot = href.lastIndexOf('.')
    const stem = openedPath(href.slice(0, dot))
    const extension = openedPath(href.slice(dot))
    let suffix = ''
    for (let i = 1; seenPaths.has(stem + suffix + extension); i++) suffix = `-${i}`
    seenPaths.add(stem + suffix + extension)
    return href.slice(0, dot) + suffix + href.slice(dot)
  }
  if (spec.navHref !== undefined) {
    validateArchivePath(spec.navHref, 'nav')
    if (!/\.x?html?$/i.test(spec.navHref)) invalid(`navHref must end in .xhtml/.html/.htm: ${spec.navHref}`)
  }
  const navHref = target === 'epub2' ? '' : free(spec.navHref ?? 'nav.xhtml')
  // epub.js finds the page of a contents entry only if the package names it alike, so the
  // package stands beside the contents page, unless its paths would need `../` or escapes
  const beside = navHref.slice(0, navHref.lastIndexOf('/') + 1)
  const folder = !beside.includes('%') && [...flat, ...resources].every(({ href }) => href.startsWith(beside)) ? beside : ''
  const opfHref = folder ? free(`${folder}content.opf`) : 'content.opf'
  const ncxHref = target === 'epub3' ? '' : free(`${folder}toc.ncx`)

  // A navigation entry pointing at a file that is not in the book is an error
  // in every reader; one with children is still a useful heading.
  const linkable = new Set([...flat, ...resources].map((item) => item.href))
  if (navHref) linkable.add(navHref)
  const liveEntries = (entries: TocEntrySpec[], kind: string): TocEntrySpec[] =>
    entries.flatMap((entry) => {
      const children = liveEntries(entry.children ?? [], kind)
      const path = entry.href.split(/[?#]/u)[0]
      // the generated contents page is not in the reading order, where entries must lead
      const dead = isExternalHref(entry.href) || path === navHref ? entry.href !== '' : path !== '' && !linkable.has(path)
      if (dead) warn('toc', `${kind} entry "${entry.label}" points to ${path}, which is not in the ${path === navHref ? 'reading order' : 'book'}`, path)
      if (!dead && entry.href) return [{ ...entry, children }]
      if (children.length === 0) return []
      return entry.label && kind === 'contents' ? [{ ...entry, href: '', children }] : children
    })

  const toc = spec.toc && liveEntries(spec.toc, 'contents')
  if (toc && onWarning) {
    const labels = new Map<string, string[]>()
    const list = (entries: TocEntrySpec[]) => {
      for (const { href, label, children } of entries) {
        const path = href.split(/[?#]/u)[0]
        const known = labels.get(path)
        if (known) known.push(label.trim())
        else labels.set(path, [label.trim()])
        list(children ?? [])
      }
    }
    list(toc)
    const renamed: string[] = []
    for (const { title, href, inToc } of flat) {
      const known = labels.get(href)
      if (inToc && !known) warn('toc', `"${title}" is not in the contents list; add it to toc, or set excludeFromToc`, href)
      if (known?.[0] && !known.includes(title.trim())) renamed.push(`"${known[0]}" for "${title}"`)
    }
    if (renamed.length > 0) {
      warn('toc', `the contents list has names of its own for ${renamed.length} chapter(s): ${renamed.slice(0, 3).join(', ')}. To rename a chapter there, change the label in toc`)
    }
  }

  // css referenced by chapters must exist
  const styles = new Set(resources.map((r) => r.href))
  for (const ch of flat) {
    // A complete source document is copied verbatim; cssHrefs is descriptive
    // metadata in that mode and is not used to generate its <head>.
    const rawDocument =
      !Array.isArray(ch.content) &&
      ('bytes' in ch.content ||
        ('xhtml' in ch.content && /<html[\s>]/i.test(ch.content.xhtml)))
    if (rawDocument) continue
    for (const css of ch.cssHrefs) {
      const cssPath = css.split(/[?#]/u)[0]
      if (!isExternalHref(css) && !styles.has(cssPath)) {
        throw new SpineError(
          'unresolved_reference',
          `chapter "${ch.title}" links stylesheet ${css} which is not among resources`,
        )
      }
    }
    ch.headLinks = ch.headLinks.filter((link) => {
      if (!link.href) invalid(`chapter "${ch.title}" has a head link without href`)
      const linkPath = link.href.split(/[?#]/u)[0]
      if (!linkPath || isExternalHref(link.href) || linkable.has(linkPath)) return true
      const message = `chapter "${ch.title}" head link ${link.href} is not among chapters or resources`
      if (/\bstylesheet\b/i.test(link.rel ?? '')) throw new SpineError('unresolved_reference', message)
      // An icon or similar: replacing the cover of a parsed book strands one
      // in every document that pointed at the old image.
      warn('resource', `${message}; dropped`, ch.href)
      return false
    })
  }

  // OPF relationship attributes reference manifest IDs. The public model
  // uses hrefs so callers never depend on generated IDs; every target must
  // resolve to another chapter/resource that will actually be packaged.
  const manifestHrefs = new Set([...flat, ...resources, ...remoteResources].map((item) => item.href))
  // the source's contents page: generated here, and absent from EPUB2
  if (spec.navHref) manifestHrefs.add(spec.navHref)
  for (const item of [...flat, ...resources]) {
    for (const [kind, href] of [
      ['fallback', item.fallbackHref],
      ['media-overlay', item.mediaOverlayHref],
    ] as const) {
      if (href && !manifestHrefs.has(href)) {
        throw new SpineError(
          'unresolved_reference',
          `${kind} target ${href} is not among chapters or resources`,
        )
      }
    }
  }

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

  const identifier: WriteIdentifier =
    [metadata.identifier, ...(metadata.identifiers ?? [])].find((entry) => entry && entry.value.trim() !== '') ?? {
      // deterministic content-derived identifier — stable across rebuilds
      // and across object key-insertion order (canonicalJson)
      value:
        'urn:spine:' +
        stableId([
          canonicalJson(metadata),
          ...flat.map((c) =>
            c.href + ':' +
            (!Array.isArray(c.content) && 'bytes' in c.content
              ? bytesFingerprint(c.content.bytes)
              : canonicalJson(c.content)),
          ),
          ...resources.map((r) => r.href + ':' + (r.mediaType ?? '') + ':' + bytesFingerprint(r.bytes)),
        ].join('\0')).slice(3),
    }

  // fixed-layout books require a viewport in every content document
  const layoutValues = metadata.properties?.['rendition:layout']
  const isFixed = (Array.isArray(layoutValues) ? layoutValues : [layoutValues]).includes('pre-paginated')
  let viewport = spec.fixedLayout
  if (isFixed && !viewport) {
    viewport = { width: 1200, height: 1600 }
    if (!flat.every((c) => c.viewport || isWhole(c))) warn('viewport', 'pre-paginated layout without fixedLayout; the pages get a viewport of 1200x1600')
  }

  return {
    metadata: { ...materializeRefined(metadata, language), language, modified },
    identifier,
    viewport,
    packagePrefix: spec.packagePrefix,
    packageLanguage: spec.packageLanguage,
    packageDir: spec.packageDir,
    encryptionXml: spec.encryptionXml,
    containerEntries,
    chapters: flat,
    chapterTree,
    resources,
    remoteResources,
    coverHref,
    navHref,
    opfHref,
    ncxHref,
    toc,
    landmarks: liveEntries(spec.landmarks ?? [], 'landmark'),
    pageList: liveEntries(spec.pageList ?? [], 'page list'),
    target,
    prettyPrint: options.prettyPrint !== false,
    compressionLevel: options.compressionLevel ?? 6,
    warn,
  }
}
