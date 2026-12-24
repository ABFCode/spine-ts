// Port of Spine's data model (types.go). Kinds are string unions here (matching
// the JSON wire contract) rather than Go's int enums.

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
  pubDate: string
  dates: MetaValue[]
  series: string
  seriesIndex: string
  subjects: MetaValue[]
  rights: MetaValue[]
  descriptions: MetaValue[]
  modified: string
  collections: Collection[]
  coverHref: string
  /**
   * All OPF `<meta property="...">` values not mapped to a dedicated field,
   * keyed by property (values repeat, e.g. schema:accessibilityFeature).
   * Includes rendition:* (fixed-layout) and schema:accessibility* metadata.
   */
  properties: Record<string, string[]>
}

export interface CoverInfo {
  href: string
  contentType: string
}

export interface Cover extends CoverInfo {
  /** Freshly allocated — safe as BlobPart and to transfer to a worker. */
  bytes: Uint8Array<ArrayBuffer>
}

export interface Identifier {
  id: string
  scheme: string
  value: string
  type: string
}

export interface MetaValue {
  id: string
  value: string
  language: string
  scheme: string
  fileAs: string
  role: string
  displaySeq: number
  refinements: Record<string, string>
}

export interface Collection {
  id: string
  name: string
  type: string
  position: string
}

export interface ManifestItem {
  id: string
  /** As written in the OPF (relative to the OPF's own directory). */
  href: string
  mediaType: string
  properties: string[]
  /** Manifest item id referenced by the OPF `fallback` attribute. */
  fallbackId?: string
  /** Manifest item id referenced by the EPUB3 `media-overlay` attribute. */
  mediaOverlayId?: string
  /** Archive-root-relative canonical path (what `Book.openResource` takes). */
  path: string
}

export interface SpineItem {
  idRef: string
  /** Archive-root-relative canonical path (no leading './', no fragment). */
  href: string
  linear: boolean
  properties: string[]
}

export interface TOCItem {
  id: string
  label: string
  /** Archive-root-relative canonical path; may carry a #fragment. Empty for
   *  a heading that only groups its children. */
  href: string
  /** `epub:type` of the entry's link; names what a landmark is ('cover', …). */
  epubType?: string
  children: TOCItem[]
  target?: AnchorRef
}

export interface FlatTOCItem {
  id: string
  label: string
  href: string
  depth: number
  parent: number
  target?: AnchorRef
}

export interface AnchorRef {
  spineIndex: number
  blockIndex: number
  chunkId: string
  offset: number
  href: string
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
}

export interface Figure {
  images: Inline[]
  caption: Inline[]
}

/** Knobs for block → plain-text extraction (chunks, chapters, blockToText). */
export interface TextOptions {
  /** Keep <br>-derived newlines ('\n') instead of converting them to spaces. */
  preserveLineBreaks: boolean
  /** Include heading block text. */
  includeHeadings: boolean
  /** Prefix headings with markdown-style '#' markers. */
  headingMarkers: boolean
  /** Prefix list items with '- ' / 'N. ' markers. */
  includeListMarkers: boolean
  /** Render <hr> blocks as '---'. */
  includeHorizontalRules: boolean
  /** Stand-in for images without alt text (default '[image]'; '' drops them —
   *  the search-index projection). Images WITH alt always yield the alt. */
  imagePlaceholder: string
}

export type ChunkingMode = 'paragraph' | 'size'

export interface ChunkingOptions {
  mode: ChunkingMode
  /** Byte budget per chunk in 'size' mode (default 4000); unused by 'paragraph'. */
  maxChars?: number
  /** Overrides for text extraction; unset fields use the defaults. */
  text?: Partial<TextOptions>
}

// ── Chapters ─────────────────────────────────────────────────────────────────

export type ChapterTitleSource = 'auto' | 'toc' | 'heading' | 'filename' | 'none'

export interface ChapterOptions {
  /**
   * 'toc' (default): cut chapters at TOC targets — multiple chapters per
   * file and chapters spanning files both work; degrades to 'spine'
   * automatically when the TOC is missing or unusable.
   * 'spine': one chapter per spine document.
   */
  granularity?: 'toc' | 'spine'
  /** Only TOC entries at depth < maxDepth become cut points (1 = top level only). */
  maxDepth?: number
  titleSource?: ChapterTitleSource
  /** Used when title resolution comes up empty. */
  titleFallback?: string
  text?: Partial<TextOptions>
}

/**
 * A block position, ordered lexicographically (spineIndex, then blockIndex).
 *
 * Canonical encoding (contract): chapters TILE the book — `chapters[c].end`
 * is identical to `chapters[c+1].start`, the last chapter ends at the
 * terminal sentinel `{spineIndex: spine.length, blockIndex: 0}`, and a
 * chapter ending at a file boundary encodes it as `{nextFile, 0}`, never
 * `{lastFile, blockCount}`. Slice content with `Book.blocksInRange`.
 */
export interface ChapterPosition {
  spineIndex: number
  blockIndex: number
}

export interface Chapter {
  index: number
  title: string
  /** Href of the chapter start (may carry a #fragment for TOC-cut chapters). */
  href: string
  /** TOC nesting depth (0 = top level; always 0 at 'spine' granularity). */
  depth: number
  /** Index of the parent chapter in this list (-1 = top level). */
  parent: number
  start: ChapterPosition
  /** Exclusive end: the first position NOT in this chapter (see ChapterPosition). */
  end: ChapterPosition
  text: string
}

export interface Chunk {
  id: string
  text: string
  href: string
  spineIndex: number
  blockIndexFrom: number
  blockIndexTo: number
  startOffset: number
  endOffset: number
  anchors: string[]
  blocks: Block[]
}
