// Two objects with methods, Book and Draft; all else is plain data: JSON, structuredClone, a worker. Nothing needs a DOM but `/dom`.
// Unknown names in options and new books throw `invalid_argument`; so does a place that is not of this book.
// Every optional member is `?: T | undefined`; what was read never has a member that is undefined, false, or empty where it may be absent.
declare module '@abfcode/spine' {
  // ── opening ─────────────────────────────────────────────────────────────
  /** Reads an EPUB. Throws a `SpineError` only when there is no book to read. Keeps `bytes`: do not change or transfer them. */
  export function openBook(bytes: Uint8Array | ArrayBuffer, options?: OpenOptions): Book
  /** What a file is by its bytes, whatever its name. */
  export function detectFormat(bytes: Uint8Array | ArrayBuffer): 'epub' | 'kindle' | 'unknown'
  export interface OpenOptions {
    /** Bytes that one file inside may unpack to; not the size of `bytes`. What is above it is missing, as if damaged. Default 256 MB. */
    maxUnpackedFileBytes?: number | undefined
    /** Characters that all text together may have; what comes after them is missing. Default 256 million. */
    maxTextLength?: number | undefined
    /** Fill what is missing or broken by looking at the files. Default true. */
    repair?: boolean | undefined
    /** The package file to open, in an EPUB with several. */
    packagePath?: string | undefined
  }
  export const VERSION: string
  /** Rises only when a new Spine may count places or cut passages in another way. Store it with either.
   *  For titles, metadata, and content that you keep, store `VERSION`: a newer one may read them better. */
  export const PLACES_VERSION: number

  // ── the book ────────────────────────────────────────────────────────────
  export interface Book {
    readonly format: 'epub' | 'kindle'
    readonly metadata: Metadata
    /** 'rtl': pages turn as in manga and Hebrew books. */
    readonly pageDirection: 'ltr' | 'rtl' | 'default'
    /** The whole book, from the first letter to the last. */
    readonly span: Span
    /** The entries of the contents list, each with the text up to the next one. So that together they are the whole book, there are
     *  two more kinds: what stands before the first entry (title ''), and at the end files outside the reading order, such as notes
     *  (`isOutsideReadingOrder`). So `chapters()[2]` is seldom "Chapter 3". Two entries at one place are two chapters, the first of them empty.
     *  Reads the files that the contents list names: once, then kept. */
    chapters(): readonly Chapter[]

    /** The content of a chapter, a passage, or any other span. A block that begins or ends outside is cut. */
    read(span: Span): readonly Block[]
    /** The same as plain text. */
    text(span: Span, options?: TextOptions): string
    /** Pieces for search and AI. None has text of two chapters. */
    passages(options?: PassageOptions): readonly Passage[]
    /** Where these words stand one after another, whatever their case, accents, quotation marks, and white space. Within one leaf block. None for ''. */
    search(words: string, options?: SearchOptions): readonly Match[]

    /** What a link of the book leads to: the block or blocks of the element with its `#id`; if that is part of a paragraph or shows nothing,
     *  the block it stands in, or the next that shows something. An empty span at the start of the file if there is no `#id`, or none such.
     *  Undefined: no such file, or a web address. */
    targetOf(href: string): Span | undefined
    chapterAt(place: Place): Chapter
    /** Of the printed book, if the EPUB knows. */
    printedPageAt(place: Place): string | undefined
    /** From 0 to 1. */
    progressAt(place: Place): number
    placeAt(progress: number): Place

    /** The words of a place or span, to store and find again: as exact as a place in the same file, and also in another edition or by a later Spine. */
    bookmark(at: Place | Span): Bookmark
    /** Undefined if its words are not there: `book.placeAt(bookmark.progress)` is near. */
    locate(bookmark: Bookmark): Span | undefined

    /** A picture, style, or font: a new copy each time. */
    file(href: string): BookFile | undefined
    cover(): BookFile | undefined

    /** Reads the whole book, once, and gives all that is wrong with it. */
    check(): readonly Problem[]
    /** The EPUB itself. Of a Kindle book, the one that Spine made of it. */
    readonly epub: EpubPackage
  }

  const placeBrand: unique symbol
  /** A place in the text, to the letter. A string to store, compare, and sort: `a < b` when a comes first.
   *  It holds for these bytes and this `PLACES_VERSION`: for anything else, store a `Bookmark`.
   *  Letters are counted in one leaf block: the `text` of its inlines one after another, as in `string.length`; a caption is a block of its own.
   *  So a letter of a place, of `toText(block)`, and of the page that `toHtml` makes (`Range.toString()`) are the same. A picture has none.
   *  A block ends behind its last letter, a chapter where the next one starts. */
  export type Place = string & { readonly [placeBrand]: true }
  export function isPlace(value: unknown): value is Place
  /** So many letters on, or back, in the same leaf block. Needs no book. A place past the end of its block is taken for its end. */
  export function movePlace(place: Place, letters: number): Place
  /** Letters from `start` to `end`. Throws `invalid_argument` if they are not in one leaf block. */
  export function lettersBetween(start: Place, end: Place): number
  /** From `start` up to, but without, `end`. */
  export interface Span { readonly start: Place; readonly end: Place }
  export interface Bookmark { readonly text: string; /** Up to 40 letters each. */ readonly before: string; readonly after: string; readonly progress: number; /** Where it was, to choose among equal words. */ readonly hint?: string | undefined }

  /** An entry of the contents list with its own text: that of the entries below it is theirs. For both, read `withSubchapters`. */
  export interface Chapter extends Span {
    readonly index: number
    /** From the contents list, else its first heading, else ''. */
    readonly title: string
    /** 0 at the top. */
    readonly depth: number
    readonly parentIndex?: number | undefined
    /** From its own first letter to the last of all chapters below it. */
    readonly withSubchapters: Span
    /** Notes, answers, and the like: opened by links, not read in turn. */
    readonly isOutsideReadingOrder?: true | undefined
    /** False for text that no entry of the contents list leads to. */
    readonly isListed: boolean
    /** In Spine's own words, whatever the book calls it. Grows in minor versions. */
    readonly role?: ChapterRole | undefined
  }
  export type ChapterRole = 'cover' | 'title' | 'contents' | 'copyright' | 'dedication' | 'foreword' | 'preface' | 'introduction' | 'afterword' | 'appendix' | 'notes' | 'bibliography' | 'glossary' | 'index' | (string & {})
  /** Its key within a book is `start`. What is new in another edition: compare `overlapText + text`. */
  export interface Passage extends Span {
    /** `book.text(passage, textOptions)`, without the overlap. */
    readonly text: string
    /** The end of the passage before in the same chapter, with what parts the two: give a model `overlapText + text`. Else ''. */
    readonly overlapText: string
    readonly chapterIndex: number
  }
  export interface PassageOptions {
    /** `measure(overlapText + text)` is never more. Without it, each leaf block with text is a passage.
     *  Throws `invalid_argument` if not above `overlap`, or if one letter measures more. */
    maxSize?: number | undefined
    /** The size of a text. Default its length; for tokens, a function that counts them. */
    measure?: ((text: string) => number) | undefined
    /** The most that `overlapText` measures; it is cut at a word. Default 0. */
    overlap?: number | undefined
    span?: Span | undefined
    textOptions?: TextOptions | undefined
  }
  export interface SearchOptions { limit?: number | undefined; span?: Span | undefined; matchCase?: boolean | undefined }
  export interface Match extends Span { readonly text: string; readonly before: string; readonly after: string; readonly chapterIndex: number }
  export interface BookFile { readonly href: string; readonly mediaType: string; readonly bytes: Uint8Array<ArrayBuffer> }

  // ── problems and errors ─────────────────────────────────────────────────
  export interface Problem {
    readonly code: ProblemCode
    /** 'lost': the reader misses something. */
    readonly severity: 'lost' | 'repaired' | 'note'
    readonly message: string
    readonly href?: string | undefined
    readonly at?: Place | undefined
    /** How much of the text of the whole book this problem alone takes away, from 0 to 1, by the size of the files. Absent if that is not known. */
    readonly lostShare?: number | undefined
  }
  /** Grows in minor versions, as `ErrorCode` does. */
  export type ProblemCode = 'text_lost' | 'file_lost' | 'too_large' | 'cannot_show' | 'protected' | 'decoding' | 'markup' | 'package' | 'contents' | 'metadata' | (string & {})
  /** empty: no bytes. not_a_book: neither format. wrong_format: a Kindle file for `openBook`, an EPUB for `openKindle`, or a kind of either that
   *  Spine cannot read. damaged: a book, but nothing in it can be read. no_text: nothing in it to read. protected: by DRM.
   *  Limits never throw: what is above them is missing, with the problem `too_large`. */
  export type ErrorCode = 'empty' | 'not_a_book' | 'wrong_format' | 'damaged' | 'no_text' | 'protected' | 'invalid_argument' | 'unsupported_encoding' | (string & {})
  /** A worker's `postMessage` loses `code`: send that by itself. */
  export class SpineError extends Error { readonly code: ErrorCode }
  export function isSpineError(error: unknown): error is SpineError
  export function isSpineError<C extends ErrorCode>(error: unknown, code: C): error is SpineError & { readonly code: C }

  // ── content: a tree, as on the page ─────────────────────────────────────
  /** Grows in minor versions: for a kind you do not know, show `toText(block)`. */
  export type Block = Paragraph | Heading | List | BlockQuote | Preformatted | Table | Figure | Rule | Missing
  export interface BlockBase extends Span {
    /** What links name. */
    readonly ids?: readonly string[] | undefined
    /** In a footnote or endnote, however deep, as far as the book marks them. */
    readonly isNote?: true | undefined
    /** As the book has it. */
    readonly epubType?: string | undefined
    /** Its own, or that of what it stands in. */
    readonly language?: string | undefined
    readonly dir?: 'ltr' | 'rtl' | 'auto' | undefined
    readonly className?: string | undefined
    readonly style?: string | undefined
  }
  export interface Paragraph extends BlockBase { readonly kind: 'paragraph'; readonly inlines: readonly Inline[] }
  export interface Heading extends BlockBase { readonly kind: 'heading'; readonly level: 1 | 2 | 3 | 4 | 5 | 6; readonly inlines: readonly Inline[] }
  export interface List extends BlockBase { readonly kind: 'list'; readonly isOrdered: boolean; readonly items: readonly ListItem[] }
  export interface ListItem extends BlockBase { /** What it shows in an ordered list. */ readonly number?: number | undefined; readonly blocks: readonly Block[] }
  export interface BlockQuote extends BlockBase { readonly kind: 'quote'; readonly blocks: readonly Block[] }
  export interface Preformatted extends BlockBase { readonly kind: 'pre'; readonly inlines: readonly Inline[] }
  export interface Table extends BlockBase { readonly kind: 'table'; readonly caption?: Paragraph | undefined; readonly rows: readonly TableRow[] }
  export interface TableRow { readonly cells: readonly TableCell[] }
  export interface TableCell extends BlockBase { readonly blocks: readonly Block[]; readonly isHeader?: boolean | undefined; readonly colspan?: number | undefined; readonly rowspan?: number | undefined }
  export interface Figure extends BlockBase { readonly kind: 'figure'; readonly images: readonly ImageInline[]; /** Also one of the `leafBlocks`. */ readonly caption?: Paragraph | undefined }
  export interface Rule extends BlockBase { readonly kind: 'rule' }
  /** Text is missing here: damaged, over a limit, or not in the file. */
  export interface Missing extends BlockBase { readonly kind: 'missing'; readonly problem: Problem }
  export type LeafBlock = Paragraph | Heading | Preformatted | Figure | Rule | Missing

  export type Inline = TextInline | ImageInline
  export interface InlineBase { /** The link it is in: a web address, or one for `book.targetOf`. */ readonly href?: string | undefined; /** The number of a note. */ readonly isNoteLink?: true | undefined; readonly epubType?: string | undefined; readonly language?: string | undefined; readonly em?: boolean | undefined; readonly strong?: boolean | undefined; readonly code?: boolean | undefined; readonly sub?: boolean | undefined; readonly sup?: boolean | undefined }
  export interface TextInline extends InlineBase { readonly kind: 'text'; readonly text: string }
  export interface ImageInline extends InlineBase { readonly kind: 'image'; readonly src: string; readonly alt: string }

  /** Paragraphs, headings, and the like in order, out of their lists, quotes, and tables, with the captions of tables and figures, each with places of its own. */
  export function leafBlocks(blocks: readonly Block[]): readonly LeafBlock[]
  export function toText(blocks: Block | readonly Block[], options?: TextOptions): string
  /** Safe to put into a page: no scripts, no ids or styles of the book, and only web, mail, and book addresses.
   *  Each leaf block has its place in `data-place`; a link inside the book has its address in `data-href`, and `data-note` if it leads to a note. */
  export function toHtml(blocks: Block | readonly Block[], options?: HtmlOptions): string
  export function isExternalHref(href: string): boolean
  export interface TextOptions {
    /** '- ' and '3. '. Default false. */
    listMarkers?: boolean | undefined
    /** '## '. Default false. */
    headingMarkers?: boolean | undefined
    /** What to say for a picture, such as `(image) => image.alt`. Default nothing. */
    imageText?: ((image: ImageInline) => string) | undefined
    /** For a line between paragraphs. Default ''. */
    ruleText?: string | undefined
  }
  export interface HtmlOptions { /** Spans to put into `<mark>`: highlights, search hits. */ marks?: readonly Span[] | undefined; /** Gets the `src`, for `book.file`. Without it, a picture is an empty `<img alt>`. */ imageUrl?: ((src: string) => string | undefined) | undefined; /** An address for a link inside the book, such as `#/read/…`. Without it, only `data-href` says where it leads. */ linkUrl?: ((href: string) => string | undefined) | undefined }

  // ── metadata: one shape for reading and writing ─────────────────────────
  /** Texts that the book does not have are absent, but `title` and `language`, which are ''; lists are empty. */
  export interface Metadata {
    readonly title: string
    readonly authors: readonly Person[]
    /** BCP 47, such as `en` or `pt-BR`. */
    readonly language: string
    readonly subjects: readonly string[]
    /** The first is the one the book goes by. */
    readonly identifiers: readonly Identifier[]
    readonly subtitle?: string | undefined
    /** Translators, illustrators, and others, by `role`. */
    readonly contributors: readonly Person[]
    readonly publisher?: string | undefined
    /** ISO 8601, as is `modified`. */
    readonly published?: string | undefined
    readonly modified?: string | undefined
    readonly description?: string | undefined
    readonly rights?: string | undefined
    readonly series?: { readonly name: string; readonly position?: string | undefined } | undefined
    /** All else by its EPUB 3 name, such as `schema:accessMode` or `dc:source`. */
    readonly other: Readonly<Record<string, readonly string[]>>
  }
  export interface Person { readonly name: string; /** 'Melville, Herman' */ readonly sortAs?: string | undefined; /** MARC code: aut, edt, ill, trl. */ readonly role?: string | undefined }
  export interface Identifier { readonly value: string; readonly scheme?: string | undefined }

  // ── the layer below ─────────────────────────────────────────────────────
  export interface EpubPackage {
    readonly version: string
    readonly path: string
    /** The files with text: first those of the reading order, then the others. `book.read(document)`. */
    readonly documents: readonly EpubDocument[]
    readonly files: readonly EpubFile[]
    readonly toc: readonly TocEntry[]
    readonly landmarks: readonly TocEntry[]
    readonly printedPages: readonly TocEntry[]
    /** Every element of the package metadata, in order, as it stands there. */
    readonly metadata: readonly MetadataElement[]
    documentAt(place: Place): EpubDocument
    /** The source of a file, decoded. */
    source(href: string): string | undefined
    /** The source inside the element of a block, such as `A <span class="sc">Storm</span>`. Undefined if no element is this block alone. */
    innerHtml(block: LeafBlock): string | undefined
  }
  export interface EpubFile { readonly href: string; readonly mediaType: string; readonly id?: string | undefined; readonly properties: readonly string[]; readonly isRemote: boolean; readonly fallbackHref?: string | undefined; readonly mediaOverlayHref?: string | undefined }
  export interface EpubDocument extends EpubFile, Span { readonly isInReadingOrder: boolean; /** Not `linear="no"`. */ readonly isLinear: boolean; readonly language?: string | undefined; readonly dir?: 'ltr' | 'rtl' | 'auto' | undefined }
  export interface TocEntry { readonly label: string; readonly href: string; readonly epubType?: string | undefined; readonly children: readonly TocEntry[] }
  export interface MetadataElement { readonly name: string; readonly value: string; readonly attributes: Readonly<Record<string, string>>; readonly refinements: readonly MetadataElement[] }
}

declare module '@abfcode/spine/write' {
  import type { Block, BlockBase, Book, Chapter, Identifier, Missing, InlineBase, LeafBlock, Metadata, Person, Problem, Span, TableRow } from '@abfcode/spine'
  /** The one way to a file: a new book, or a changed one. The same input gives the same bytes. */
  export function writeEpub(book: NewBook | Draft, options?: WriteOptions): WrittenEpub
  export interface WrittenEpub { readonly bytes: Uint8Array<ArrayBuffer>; /** What could not be written as asked. */ readonly problems: readonly Problem[] }
  /** Changes to a book, which stays as it is. */
  export function editBook(book: Book, options?: EditOptions): Draft
  export interface WriteOptions { compressionLevel?: number | undefined }
  export interface EditOptions {
    /** 'plain' makes every page anew from its blocks: clean, but without the look of the book. Default 'keep'. */
    pages?: 'keep' | 'plain' | undefined
    /** Default that of the book. Another one means 'plain'. */
    version?: '2' | '3' | undefined
  }

  // ── a new book ──
  export interface NewBook {
    metadata: NewMetadata
    /** In reading order. */
    chapters: readonly NewChapter[]
    cover?: NewImage | undefined
    /** The text of a stylesheet, for every chapter. */
    css?: string | undefined
    /** Pictures, styles, fonts. Content and styles name them by `href`. */
    files?: readonly NewFile[] | undefined
    pageDirection?: 'ltr' | 'rtl' | undefined
    /** Pages laid out like print, all of this size. */
    fixedLayout?: { width: number; height: number } | undefined
    version?: '2' | '3' | undefined
  }
  export interface NewMetadata {
    title: string
    authors?: readonly (string | Person)[] | undefined
    contributors?: readonly Person[] | undefined
    language?: string | undefined
    subjects?: readonly string[] | undefined
    /** Without one, the book gets one made of what is in it, which any correction changes. */
    identifiers?: readonly Identifier[] | undefined
    subtitle?: string | undefined; publisher?: string | undefined; published?: string | undefined; description?: string | undefined; rights?: string | undefined
    /** Default 2000-01-01, so that the same book gives the same bytes. */
    modified?: string | undefined
    series?: Metadata['series']
    other?: Metadata['other'] | undefined
  }
  export interface NewChapter {
    /** In the contents list, and as the heading above the content. */
    title: string
    /** May be `{ text: '' }`, of a part that only holds chapters. */
    content: Content
    /** 0 at the top, and at most one more than the chapter before. */
    depth?: number | undefined
    /** False where the content has a heading of its own. Default true. */
    showTitle?: boolean | undefined
    /** False: not in the contents list. Default true. */
    isListed?: boolean | undefined
    /** For links to it: `#storm`, from any chapter. */
    id?: string | undefined
    role?: string | undefined
    language?: string | undefined
    dir?: 'ltr' | 'rtl' | undefined
    /** By `href`, besides `css`. */
    stylesheets?: readonly string[] | undefined
    pageSide?: 'left' | 'right' | 'center' | undefined
  }
  type OneOf<T> = { [K in keyof T]: { [P in K]: T[P] } & { [P in Exclude<keyof T, K>]?: never } }[keyof T]
  export type Content = OneOf<{
    /** An empty line between paragraphs. */
    text: string
    /** What stands inside a page. `href="#id"` leads to that id in any new chapter; an address as `Inline.href` has it, into the book of a draft. */
    html: string
    blocks: readonly NewBlock[]
  }>
  /** A block without its place, as deep as it goes. Blocks that were read fit as they are, but those of another book lose their pictures and links; a missing one is left out, and reported. */
  export type NewBlock = WithoutPlaces<Block>
  type WithoutPlaces<T> = T extends readonly (infer U)[] ? readonly WithoutPlaces<U>[] : T extends { start: unknown; end: unknown } ? { [K in keyof Omit<T, 'start' | 'end'>]: WithoutPlaces<T[K & keyof T]> } & { start?: unknown; end?: unknown } : T extends TableRow ? { [K in keyof T]: WithoutPlaces<T[K]> } : T
  export interface NewImage { bytes: Uint8Array | ArrayBuffer; mediaType?: string | undefined }
  export interface NewFile extends NewImage { href: string }

  // ── a changed book ──
  /** What is not changed stays byte for byte, `modified` too, but that all pages which readers refuse are put right.
   *  Every chapter, span, and block given here is one of `book` as it was read, whatever was changed before: it names what stood there, wherever that has moved.
   *  Changes are made in the order of the calls. One of the same or a wider span takes the place of an earlier one;
   *  one inside what was replaced or removed, and a span that overlaps an earlier one in part, throw `invalid_argument`.
   *  A bad call throws at once; what the book does not allow is a problem of `writeEpub`. */
  export interface Draft {
    readonly book: Book
    /** As in the book, to change. The first of `identifiers` is the one it goes by: give a new book made of parts of this one its own. `draft.metadata.contributors.push(…)`, `draft.metadata.title = …`, `delete draft.metadata.series`. */
    readonly metadata: DraftMetadata
    /** Of the book, and of every page and element that says the old one. With `dir`, pages also turn that way. */
    setLanguage(language: string, dir?: 'ltr' | 'rtl'): void
    /** Undefined takes it away. */
    setCover(image: NewImage | undefined): void
    /** Adds it, or takes the place of the one with this `href`. */
    setFile(file: NewFile): void

    /** Default: the last of the book, at the top. Its depth comes from `where`. Of several added at one place, the later stands later. */
    addChapter(chapter: Omit<NewChapter, 'depth'>, where?: Where): AddedChapter
    /** In the contents list if it is there, and in its heading if that says the same. */
    renameChapter(chapter: Chapter | AddedChapter, title: string): void
    /** With all below it. Throws if `where` is the chapter or one below it. */
    moveChapter(chapter: Chapter | AddedChapter, where: Where): void
    /** With all below it. Links to it lose their target; the problems say which. */
    removeChapter(chapter: Chapter | AddedChapter): void

    /** Whole leaf blocks: every one that has a letter in the span, with a list, quote, or table once all of it is in.
     *  An empty span: `insert` before it. Ids that links lead to stay, on the first new block. Contents entries stay, and lead to what stands there. */
    replace(span: Span, content: Content): void
    /** Beside the first or last of those blocks, in the same item or cell. Of several at one place, the later stands later. */
    insert(content: Content, where: { before: Span; after?: never } | { after: Span; before?: never }): void
    remove(span: Span): void
    /** What stands inside the element of a block; the element stays, with its class and ids. Where `book.epub.innerHtml` gives none, the block is replaced. */
    setInnerHtml(block: LeafBlock, html: string): void
  }
  export type DraftMetadata = { -readonly [K in keyof Omit<Metadata, 'language' | 'other' | 'authors' | 'contributors' | 'subjects' | 'identifiers'>]: Metadata[K] } & {
    /** See `setLanguage`. */
    readonly language: string
    authors: Person[]; contributors: Person[]; subjects: string[]; identifiers: Identifier[]; other: Record<string, string[]>
  }
  /** `after`: behind it and all below it, at its depth. `under`: as the last below it. */
  export type Where = OneOf<{ after: Chapter | AddedChapter; before: Chapter | AddedChapter; under: Chapter | AddedChapter }>
  export interface AddedChapter { readonly added: number; readonly title: string }
  export type { BlockBase, InlineBase, Missing }
}

declare module '@abfcode/spine/text' {
  import type { Problem } from '@abfcode/spine'
  import type { NewBook, NewMetadata } from '@abfcode/spine/write'
  /** Bytes to text. `problems` says how much could not be decoded. */
  export function decodeText(bytes: Uint8Array | ArrayBuffer, options?: { encoding?: string | undefined }): { readonly text: string; readonly problems: readonly Problem[] }
  /** The chapters of a text. Show them, let a person correct them, and pass them to `bookFromText`. */
  export function findChapters(text: TextSource, options?: FindOptions): readonly FoundChapter[]
  /** A new book, to complete and write. Give it an identifier in `metadata`, so that it stays the same book when the text grows. */
  export function bookFromText(text: TextSource, options?: BookFromTextOptions): NewBook
  export type TextSource = string | readonly { readonly name: string; readonly text: string }[]
  export interface TextChapter {
    title: string
    /** The line it begins at, from 1. */
    line: number
    /** Of several texts, from 0. */
    textIndex?: number | undefined
    /** Lines from `line` on that the title stands for. Default: that line, if it says the same as `title`, else none. So nothing is lost or doubled. */
    headingLines?: number | undefined
    depth?: number | undefined
    /** False: looks like a chapter, but is none. Default true. */
    isChapter?: boolean | undefined
  }
  export interface FoundChapter { title: string; line: number; textIndex: number; headingLines: number; depth: number; isChapter: boolean; /** The first words below the title. */ readonly excerpt: string; readonly foundBy: string }
  export interface FindOptions {
    /** Default 'auto': headings of any kind, a contents page, numbers that count up. */
    splitAt?: 'auto' | 'headings' | 'blank_lines' | 'texts' | 'nowhere' | RegExp | undefined
    /** A corrected list from before, as `findChapters` gave it: its corrections are kept, also where lines have moved, and chapters that came since are added.
     *  Keep a line that is no chapter with `isChapter: false`, or it is found again. */
    previous?: readonly TextChapter[] | undefined
  }
  export interface BookFromTextOptions {
    metadata?: Partial<NewMetadata> | undefined
    /** Exactly these, but those with `isChapter: false`. Default `findChapters(text)`. */
    chapters?: readonly TextChapter[] | undefined
    /** 'join' puts wrapped lines together, 'keep' is for verse. Default 'join'. */
    lineBreaks?: 'join' | 'keep' | undefined
    /** Default false. */
    removeGutenbergNotes?: boolean | undefined
  }
}
declare module '@abfcode/spine/kindle' {
  import type { Book, OpenOptions } from '@abfcode/spine'
  export function openKindle(bytes: Uint8Array | ArrayBuffer, options?: OpenOptions): Book
}
declare module '@abfcode/spine/dom' {
  import type { Place, Span } from '@abfcode/spine'
  /** What a person selected in a page of `toHtml`. */
  export function spanOfSelection(range: globalThis.Range): Span | undefined
  /** The element to scroll to. */
  export function elementAt(root: Element, place: Place): HTMLElement | undefined
}
