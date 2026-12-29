// The types of what is read: plain data, as docs/PLAN-api-2.md has them.
import type { Place, Span } from './place'

export interface Chapter {
  /** As in the contents list; '' for text that no entry leads to. */
  readonly title: string
  /** The titles from the top level down to its own, without those that are ''. */
  readonly path: readonly string[]
  /** 0 at the top. */
  readonly depth: number
  /** All of it, with the chapters below it: up to where the next one of the same or a higher level begins. */
  readonly whole: Span
  /** Without them: up to the next one of any level. Of a part, often only its heading; of two that begin at one place, the second has the text. The `own` of all chapters, one after another, are the whole book. */
  readonly own: Span
  /** In Spine's own words, whatever the book calls it. What stands below notes, an appendix, and the like has the same role. Grows in minor versions. */
  readonly role?: ChapterRole | undefined
}

export type ChapterRole = 'cover' | 'title' | 'contents' | 'copyright' | 'dedication' | 'foreword' | 'preface' | 'introduction' | 'prologue' | 'epilogue' | 'conclusion' | 'afterword' | 'acknowledgments' | 'appendix' | 'notes' | 'bibliography' | 'glossary' | 'index' | (string & {})

export interface Problem {
  readonly code: ProblemCode
  /** 'lost': text or a picture that the book should have is not there. A video, which Spine never shows, is 'info'. */
  readonly severity: 'lost' | 'repaired' | 'info'
  readonly message: string
  readonly href?: string | undefined
  readonly at?: Place | undefined
}
/** Both grow in minor versions. */
export type ProblemCode = 'text_lost' | 'file_lost' | 'too_large' | 'cannot_show' | 'protected' | 'decoding' | 'markup' | 'package' | 'contents' | 'metadata' | (string & {})

// ── content: a tree, as on the page ─────────────────────────────────────
/** No kind is added before 2.0. What Spine cannot show, such as a video, is left out: `book.check()` says so, with `cannot_show`. */
export type Block = Paragraph | Heading | List | BlockQuote | Preformatted | Table | Figure | Rule | Missing
export interface BlockBase extends Span {
  /** What links name. */
  readonly ids?: readonly string[] | undefined
  /** In a footnote or endnote, however deep, as far as the book marks them. */
  readonly isNote?: boolean | undefined
  /** Its own, or that of what it stands in, if it is not `metadata.language`. Words in it may have another: see `Inline`. */
  readonly language?: string | undefined
  readonly dir?: 'ltr' | 'rtl' | 'auto' | undefined
  readonly className?: string | undefined
  readonly style?: string | undefined
}
export interface Paragraph extends BlockBase {
  readonly kind: 'paragraph'
  readonly inlines: readonly Inline[]
}
export interface Heading extends BlockBase {
  readonly kind: 'heading'
  readonly level: 1 | 2 | 3 | 4 | 5 | 6
  readonly inlines: readonly Inline[]
}
export interface List extends BlockBase {
  readonly kind: 'list'
  readonly isOrdered: boolean
  readonly items: readonly ListItem[]
}
export interface ListItem extends BlockBase {
  /** What it shows in an ordered list. */
  readonly number?: number | undefined
  /** The book has no item here, only text or a list right in the list: Spine put one around it. */
  readonly isImplied?: boolean | undefined
  readonly blocks: readonly Block[]
}
export interface BlockQuote extends BlockBase {
  readonly kind: 'quote'
  readonly blocks: readonly Block[]
}
export interface Preformatted extends BlockBase {
  readonly kind: 'pre'
  readonly inlines: readonly Inline[]
}
export interface Table extends BlockBase {
  readonly kind: 'table'
  readonly caption?: Paragraph | undefined
  readonly rows: readonly TableRow[]
}
export interface TableRow {
  readonly cells: readonly TableCell[]
}
export interface TableCell extends BlockBase {
  readonly blocks: readonly Block[]
  readonly isHeader?: boolean | undefined
  readonly colspan?: number | undefined
  readonly rowspan?: number | undefined
}
export interface Figure extends BlockBase {
  readonly kind: 'figure'
  readonly images: readonly ImageInline[]
  /** One of the `leafBlocks` too, behind the figure. */
  readonly caption?: Paragraph | undefined
}
export interface Rule extends BlockBase {
  readonly kind: 'rule'
}
/** Text is missing here: damaged, over a limit, or not in the file. */
export interface Missing extends BlockBase {
  readonly kind: 'missing'
  readonly problem: Problem
}
export type LeafBlock = TextBlock | Figure | Rule | Missing
/** The blocks with letters: `if ('inlines' in block)`. */
export type TextBlock = Paragraph | Heading | Preformatted

export type Inline = TextInline | ImageInline
export interface InlineBase {
  /** The link it is in: one for `book.targetOf`, or with `isWebLink` one for the browser. Never one that runs a script. */
  readonly href?: string | undefined
  readonly isWebLink?: boolean | undefined
  /** The number of a note. */
  readonly isNoteLink?: boolean | undefined
  readonly language?: string | undefined
  readonly em?: boolean | undefined
  readonly strong?: boolean | undefined
  readonly code?: boolean | undefined
  readonly sub?: boolean | undefined
  readonly sup?: boolean | undefined
}
export interface TextInline extends InlineBase {
  readonly kind: 'text'
  /** '\n' is a line break, as in verse. */
  readonly text: string
}
export interface ImageInline extends InlineBase {
  readonly kind: 'image'
  readonly src: string
  readonly alt: string
}

export interface TextOptions {
  /** '- ' and '3. '. Default false. */
  listMarkers?: boolean | undefined
  /** '## '. Default false. */
  headingMarkers?: boolean | undefined
  /** The numbers that lead to notes. Default true. Without them the letters are no longer those that places count. */
  noteNumbers?: boolean | undefined
  /** What to say for a picture, such as `(image) => image.alt`. Default nothing. */
  imageText?: ((image: ImageInline) => string) | undefined
  /** For a line between paragraphs. Default ''. */
  ruleText?: string | undefined
}
export interface HtmlOptions {
  /** Spans to put into `<mark>`: highlights, search hits. Each says in `data-mark` which ones of the list it is of, such as `0` or `0 2`. */
  marks?: readonly Span[] | undefined
  /** Gets the `src`, for `book.file`. Default: the picture itself, as a `data:` address, up to 64 million letters of them in one call. Undefined: an `<img>` without one, which shows what `alt` says. */
  imageUrl?: ((src: string) => string | undefined) | undefined
  /** An address for a link inside the book, such as `#/read/…`. Without it, only `data-href` says where it leads. */
  linkUrl?: ((href: string) => string | undefined) | undefined
}

export interface BookFile {
  readonly href: string
  readonly mediaType: string
  readonly bytes: Uint8Array<ArrayBuffer>
}
