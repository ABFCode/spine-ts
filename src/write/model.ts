// The spec of a book for writeEpub, and what it becomes (`ResolvedSpec`). All hrefs are
// archive-root-relative, the same convention the parser emits, so bookToSpec output plugs
// straight in.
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
export const DUBLIN_CORE = new Set<string>(['source', 'type', 'relation', 'coverage', 'format'] satisfies DublinCoreElement[])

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
  /** `sound`: made by Spine, so that it needs no look, with the pictures and links in it. */
  | { xhtml: string; sound?: { mediaHrefs: string[]; linkHrefs: string[] } }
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
  /** 0 (stored) to 9 (most effort). By default 6, but files of a parsed book that are
   *  still the same stay as they were packed. */
  compressionLevel?: number
  /** Problems that do not stop the writing, such as a missing picture. Some are
   *  only looked for when this is given. */
  onWarning?: (warning: Warning) => void
  /** Pages that are as they were in the book that was read: there is nothing to say of them. */
  isKnown?: (chapter: ChapterSpec) => boolean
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
  compressionLevel: number | undefined
  viewport?: { width: number; height: number }
  packagePrefix?: string
  packageLanguage?: string
  packageDir?: 'ltr' | 'rtl' | 'auto'
  encryptionXml?: Uint8Array
  containerEntries: ContainerEntrySpec[]
  warn: (code: WarningCode, message: string, path?: string) => void
}

export const XHTML_TYPE = 'application/xhtml+xml'

/** Is it a complete page, which is written as it is? */
export const isWhole = ({ content }: { content: ChapterContent }): boolean =>
  !Array.isArray(content) && ('bytes' in content || ('xhtml' in content && /<html[\s>]/i.test(content.xhtml)))

/** A `string | WriteMetaValue` entry as the latter. */
export function metaValue(raw: string | WriteMetaValue): WriteMetaValue {
  return typeof raw === 'string' ? { value: raw } : raw
}
