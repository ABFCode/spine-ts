// The data model. Kinds are string unions, matching the JSON wire contract.

/**
 * What the book says about itself. A simple field (`title`, `publisher`, …) is
 * the main entry of its list (`titles`, `publishers`, …). `''` and `[]` mean that
 * the book does not say. The names are those of `WriteMetadata`.
 */
export interface Metadata {
  title: string
  titles: MetaValue[]
  authors: string[]
  creators: MetaValue[]
  contributors: MetaValue[]
  language: string
  languages: string[]
  identifiers: Identifier[]
  publisher: string
  publishers: MetaValue[]
  date: string
  dates: MetaValue[]
  /** From an EPUB3 collection or calibre. Absent when there is none. */
  series?: { name: string; index: string }
  subjects: MetaValue[]
  rights: string
  rightsEntries: MetaValue[]
  description: string
  descriptions: MetaValue[]
  modified: string
  collections: Collection[]
  coverHref: string
  /** The Dublin Core elements without a field of their own, keyed by element
   *  name: source, type, relation, coverage, format. */
  dublinCore: Record<string, MetaValue[]>
  /** Package-level `<link>`s: accessibility conformance, metadata records. */
  links: MetadataLink[]
  /**
   * All OPF `<meta property="...">` values not mapped to a dedicated field,
   * keyed by property (values repeat, e.g. schema:accessibilityFeature).
   * Includes rendition:* (fixed-layout) and schema:accessibility* metadata.
   */
  properties: Record<string, string[]>
  /** Those of `properties` with metadata of their own. Absent when there are none. */
  refinedProperties?: RefinedProperty[]
  /** The older `<meta name="..." content="...">` entries, in order: what calibre
   *  and Kindle tools record. The cover and series have fields of their own. */
  namedMeta: NamedMeta[]
}

export interface NamedMeta {
  name: string
  content: string
}

export interface MetadataLink {
  rel: string
  /** Archive path, or an external URL. */
  href: string
  mediaType: string
  properties: string[]
  refinements?: Refinement[]
}

/** What a page says of its whole text; fields it does not say are left out. */
export interface PageInfo {
  language?: string
  dir?: 'ltr' | 'rtl' | 'auto'
}

export interface CoverInfo {
  href: string
  mediaType: string
}

export interface Identifier {
  id: string
  value: string
  /** What kind it is, such as `ISBN` or `UUID`, if the book says. EPUB3 books often
   *  use a code of the ONIX list 5 instead: `15` is an ISBN-13. */
  scheme: string
  /** The list of codes that `scheme` is from, such as `onix:codelist5`. */
  authority?: string
}

/** EPUB3 metadata about another entry: `<meta refines property>`. */
export interface Refinement {
  property: string
  value: string
  language?: string
  scheme?: string
  /** Of a `<link refines rel href>`: `property` is its `rel`, and `value` is empty. */
  href?: string
  mediaType?: string
  /** What is said about this one, such as the credential of a certifier. */
  refinements?: Refinement[]
}

/** One of the `properties` that other metadata is about, such as who certified the
 *  `dcterms:conformsTo` of an accessible book. */
export interface RefinedProperty {
  property: string
  value: string
  refinements: Refinement[]
}

export interface MetaValue {
  id: string
  value: string
  language: string
  /** Which title or date it is: `subtitle`, `publication`, … */
  type: string
  fileAs: string
  /** MARC relator code. `aut` when it is one of several. */
  role: string
  /** The rest, when the source gives several: an author who is also `ill`. */
  otherRoles?: string[]
  displaySeq?: number
  /** Whatever else the book says about it, such as `alternate-script`. A
   *  property may repeat, once per language. */
  refinements: Refinement[]
}

export interface Collection {
  id: string
  name: string
  type: string
  position: string
  refinements?: Refinement[]
}

export interface ManifestItem {
  id: string
  /** Archive-root-relative canonical path (what `Book.openResource` takes), or
   *  the URL of a remote resource. */
  href: string
  /** As written in the OPF (relative to the OPF's own directory). */
  rawHref: string
  mediaType: string
  properties: string[]
  /** Manifest item id referenced by the OPF `fallback` attribute. */
  fallbackId?: string
  /** Manifest item id referenced by the EPUB3 `media-overlay` attribute. */
  mediaOverlayId?: string
  /** EPUB3 metadata about this item, such as `media:duration`. */
  refinements?: Refinement[]
}

export interface SpineItem {
  idRef: string
  /** Archive-root-relative canonical path (no leading './', no fragment). */
  href: string
  linear: boolean
  properties: string[]
}

export interface TocItem {
  id: string
  label: string
  /** Archive-root-relative canonical path; may carry a #fragment. Empty for
   *  a heading that only groups its children. */
  href: string
  /** `epub:type` of the entry's link; names what a landmark is ('cover', …). */
  epubType?: string
  children: TocItem[]
}

export interface FlatTocItem {
  id: string
  label: string
  href: string
  depth: number
  parent: number
}

/** Where an internal href leads (see `Book.resolveAnchor`). */
export interface AnchorRef extends Position {
  /** Archive path of the document at this position. */
  href: string
  /** The element id that led here. Absent when the href names no id, or one
   *  the document does not have: the position is then the document's start. */
  id?: string
}

/**
 * Every warning code spine emits, in two families: EPUB-parser warnings carry
 * the SUBSYSTEM that degraded (detail is in the message); text-ingestion and
 * writer warnings name the specific EVENT (machine-actionable — route
 * data-loss events like `boilerplate_stripped` to UI, log the rest).
 *
 * Codes are contract: renames/removals are semver-major, additions are
 * minor. Handle codes you don't know as advisory strings.
 */
export type WarningCode =
  // parser subsystems
  | 'container'
  | 'opf'
  | 'spine'
  | 'toc'
  | 'metadata'
  | 'content'
  | 'entity'
  | 'resource'
  | 'drm'
  | 'viewport'
  // ingestion / writer events
  | 'boilerplate_stripped'
  | 'chapter_break'
  | 'no_chapter_breaks'
  | 'empty_part'
  | 'title_defaulted'
  | 'title_derived'
  | 'truncated_utf16'
  | 'lossy_decoding'
  | 'headings_skipped'
  | 'weak_rule_skipped'

export interface Warning {
  code: WarningCode
  message: string
  path: string
}

/**
 * This union GROWS in minor versions. Consumers must default-handle unknown
 * kinds — treat an unknown block like a paragraph (render/extract its
 * `inlines`). Exhaustive switches need a `default:` branch.
 *
 * Blocks are JSON-safe plain data: the shape promise covers the serialized
 * form, so persisting parsed blocks and reading them back as `Block` is
 * supported. Parse OUTPUT may improve between versions — key persisted
 * parses to the exported `VERSION` and re-parse on mismatch.
 */
export type BlockKind =
  | 'paragraph'
  | 'heading'
  | 'list_item'
  | 'blockquote'
  | 'pre'
  | 'hr'
  | 'table'
  | 'figure'

/**
 * Structural inline kinds. Styling (emphasis/strong/code/sub/sup) is
 * orthogonal and carried by the boolean flags so nested styling composes
 * (`<strong><em>x</em></strong>` sets both flags).
 *
 * Grows in minor versions like BlockKind: treat an unknown inline like a
 * text run (render/extract its `text`).
 */
export type InlineKind = 'text' | 'link' | 'image'

export interface Block {
  kind: BlockKind
  level?: number
  ordered?: boolean
  listIndex?: number
  table?: Table
  figure?: Figure
  inlines?: Inline[]
  anchors?: string[]
  /** Nearest enclosing epub:type value (e.g. 'footnote', 'endnote'). */
  epubType?: string
  /** class/lang/dir/style of the block's element — only with `blockAttributes: true`. */
  attrs?: { class?: string; lang?: string; dir?: string; style?: string }
}

/**
 * The orthogonal inline style flags, listed once: the parser's flag copy,
 * inline-run merging, and the writer's serialization all iterate this list,
 * so a future flag cannot be silently forgotten by one of them (the two
 * failure modes are silent data loss — merged-away flags or non-round-
 * tripping tags).
 */
export const STYLE_FLAGS = ['emph', 'strong', 'code', 'sub', 'sup'] as const
export type StyleFlag = (typeof STYLE_FLAGS)[number]

export interface Inline {
  kind: InlineKind
  text?: string
  /**
   * Link target. Internal targets are archive-root-relative canonical paths
   * (fragment preserved) — directly usable with `Book.resolveAnchor`;
   * external URLs pass through untouched (`isExternalHref` tells them apart).
   */
  href?: string
  /** Image source, same canonical-path guarantee as `href`. */
  src?: string
  alt?: string
  /** Styling flags — set only when true, and freely combinable. */
  emph?: boolean
  strong?: boolean
  code?: boolean
  /** Subscript/superscript (footnote markers, formulas). Plain-text
   *  extraction concatenates them unchanged: `x<sup>2</sup>` → "x2". */
  sub?: boolean
  sup?: boolean
  /** epub:type of the enclosing link (e.g. 'noteref'). */
  epubType?: string
}

export interface Table {
  rows: TableRow[]
}

export interface TableRow {
  cells: TableCell[]
}

export interface TableCell {
  inlines: Inline[]
  header?: boolean
  /** Set when the cell spans more than one column/row. */
  colspan?: number
  rowspan?: number
  /** Tables nested inside this cell. */
  tables?: Table[]
  /** For each of `tables`, how many `inlines` come before it. Absent when they
   *  all come after the text. See `cellParts`. */
  tablesAt?: number[]
}

export interface Figure {
  images: Inline[]
  caption: Inline[]
}

/** Knobs for block → plain-text extraction (chunks, chapters, blockToText). */
export interface TextOptions {
  /** Keep <br>-derived newlines ('\n') instead of converting them to spaces.
   *  Default true. */
  preserveLineBreaks?: boolean
  /** Include heading block text. Default true. */
  includeHeadings?: boolean
  /** Prefix headings with markdown-style '#' markers. Default false. */
  headingMarkers?: boolean
  /** Prefix list items with '- ' / 'N. ' markers. Default true. */
  includeListMarkers?: boolean
  /** Render <hr> blocks as '---'. Default true. */
  includeHorizontalRules?: boolean
  /** Stand-in for images without alt text (default '[image]'; '' drops them —
   *  the search-index projection). Images WITH alt always yield the alt. */
  imagePlaceholder?: string
}

// ── Chapters ─────────────────────────────────────────────────────────────────

/** A block, by its page and its number on that page. */
export interface Position {
  spineIndex: number
  blockIndex: number
}

