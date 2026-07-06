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
  bytes: Uint8Array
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
  href: string
  mediaType: string
  properties: string[]
  path: string
}

export interface SpineItem {
  idRef: string
  href: string
  linear: boolean
  properties: string[]
}

export interface TOCItem {
  id: string
  label: string
  href: string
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

export interface Warning {
  code: string
  message: string
  path: string
}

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
 * Structural inline kinds. Styling (emphasis/strong/code) is orthogonal and
 * carried by the `emph`/`strong`/`code` booleans so nested styling composes
 * (`<strong><em>x</em></strong>` sets both flags).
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
  /** class/lang/dir of the block's element — only with `blockAttributes: true`. */
  attrs?: { class?: string; lang?: string; dir?: string }
}

export interface Inline {
  kind: InlineKind
  text?: string
  href?: string
  src?: string
  alt?: string
  /** Styling flags — set only when true, and freely combinable. */
  emph?: boolean
  strong?: boolean
  code?: boolean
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

/** A block position; `end` positions are exclusive. */
export interface ChapterPosition {
  spineIndex: number
  blockIndex: number
}

export interface Chapter {
  index: number
  title: string
  /** Href of the chapter start (may carry a #fragment for TOC-cut chapters). */
  href: string
  start: ChapterPosition
  /** Exclusive end: the first position NOT part of this chapter. */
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
