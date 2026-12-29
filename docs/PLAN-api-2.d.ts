// Two objects with methods, Book and Draft; all else is plain data: JSON, structuredClone, a worker. Nothing needs a DOM but `/dom`.
// Unknown names in options and new books throw `invalid_argument`; so does a place that is not of this book.
// Every optional member is `?: T | undefined`; what was read never has a member that is undefined, false, or empty where it may be absent.
declare module '@abfcode/spine' {
  // ── opening ─────────────────────────────────────────────────────────────
  /** Reads an EPUB. Throws a `SpineError` if there is no book to read, whatever else is wrong is in `check()`. Keeps `bytes`: do not change or transfer them. */
  export function openBook(bytes: Uint8Array | ArrayBuffer, options?: OpenOptions): Book
  /** What a file is by its bytes, whatever its name. */
  export function detectFormat(bytes: Uint8Array | ArrayBuffer): 'epub' | 'kindle' | 'unknown'
  export interface OpenOptions {
    /** Bytes that one file inside may unpack to; not the size of `bytes`. What is above it is missing, as if damaged. Default 256 MB. */
    maxUnpackedFileBytes?: number | undefined
    /** Characters that all text together may have; what comes after them is missing. Default 256 million. */
    maxTextLength?: number | undefined
  }
  /** Of this Spine. Store it with what you keep of a book, titles, metadata, content: a newer one may read them better. */
  export const VERSION: string

  // ── the book ────────────────────────────────────────────────────────────
  export interface Book {
    readonly format: 'epub' | 'kindle'
    readonly metadata: Metadata
    /** 'rtl': pages turn as in manga and Hebrew books. */
    readonly pageDirection: 'ltr' | 'rtl' | 'default'
    /** The whole book, from the first letter to the last. */
    readonly span: Span
    /** The contents list, all levels in one list, in order: parts, chapters, sections. Text that no entry leads to is in it too, with the title '': what stands
     *  before the first entry, and at the end files outside the reading order, such as notes. No book says which entry people call "Chapter 3": go by `title`, not by number.
     *  Reads the files that the contents list names: once, then kept. */
    readonly chapters: readonly Chapter[]

    /** The content of a block, a passage, `chapter.whole`, or any other span: as a tree, as on the page. A block that begins or ends outside is cut. */
    blocks(span: Span): readonly Block[]
    /** The content of a span without the lists, quotes, and tables around it: paragraphs, headings, figures, and the like in order, and every caption. */
    leafBlocks(span: Span): readonly LeafBlock[]
    /** The content of a span as plain text. */
    text(span: Span, options?: TextOptions): string
    /** The content of a span as HTML to put into a page. Safe: no scripts, no ids or styles of the book, and only web, mail, and book addresses.
     *  Each leaf block has its place in `data-place`; a link inside the book has its address in `data-href`, and `data-note` if it leads to a note. */
    html(span: Span, options?: HtmlOptions): string
    /** Pieces for search and AI. None has text of two chapters. */
    passages(options?: PassageOptions): readonly Passage[]
    /** Where these words stand one after another, whatever their case, accents, quotation marks, and white space. Within one leaf block. All, if `limit` does not say otherwise. None for ''. */
    search(words: string, options?: SearchOptions): readonly Match[]

    /** What a link of the book leads to: the block or blocks of the element with its `#id`; if that is part of a paragraph or shows nothing,
     *  the block it stands in, or the next that shows something. The whole file if there is no `#id`, or none such.
     *  Undefined: no such file, or a web address. */
    targetOf(href: string): Span | undefined
    /** The innermost one, out of `chapters`. Of several that begin at one place, the one with the text. */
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
  /** A place in the text, to the letter. A string to store, compare, and sort: `a < b` when a comes first (in a database, compare bytes: `COLLATE "C"`).
   *  It holds for these bytes, and for every Spine that counts places as this one does; one from another count throws `invalid_argument`.
   *  To find words in another edition, or whatever Spine comes, store a `Bookmark`.
   *  Letters are counted in one leaf block: the `text` of its inlines one after another, as in `string.length`; a caption is a block of its own.
   *  So a letter of a place, of `book.text(block)`, and of the page that `book.html` makes (`Range.toString()`) are the same. A picture has none.
   *  A block ends behind its last letter, a chapter where the next one starts. */
  export type Place = string & { readonly [placeBrand]: true }
  /** Whether this Spine can use it. False for a place from another count: seldom, and only with a new version. Passages are then cut anew too. */
  export function isPlace(value: unknown): value is Place
  /** Letters `from` up to `to` of a leaf block, as `book.text(block).slice(from, to)` has them: a sentence, a spoken word. */
  export function spanIn(block: TextBlock, from: number, to: number): Span
  /** How many letters of the block stand before a place: 0 at its start or before it, all of them at its end or behind it. */
  export function offsetIn(block: TextBlock, place: Place): number
  /** From `start` up to, but without, `end`. */
  export interface Span { readonly start: Place; readonly end: Place }
  export interface Bookmark { readonly text: string; /** Up to 40 letters each. */ readonly before: string; readonly after: string; readonly progress: number; /** Where it was, to choose among equal words. */ readonly hint?: string | undefined }

  /** An entry of the contents list. Which text do you want? For one chapter, to show or to send: `whole`. To go through the book, each letter once: `own`. */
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
  export type ChapterRole = 'cover' | 'title' | 'contents' | 'copyright' | 'dedication' | 'foreword' | 'preface' | 'introduction' | 'afterword' | 'appendix' | 'notes' | 'bibliography' | 'glossary' | 'index' | (string & {})
  /** Its key within a book is `start`. What is new in another edition: compare `overlapText + text`. */
  export interface Passage extends Span {
    /** `book.text(passage)`, without the overlap. */
    readonly text: string
    /** The end of the passage before in the same chapter, with what parts the two: give a model `overlapText + text`. Else ''. */
    readonly overlapText: string
    /** Of its chapter, from the top level down: `path.join(' › ')`. */
    readonly path: readonly string[]
  }
  export interface PassageOptions extends TextOptions {
    /** `measure(overlapText + text)` is never more. Without it, each leaf block with text is a passage.
     *  Throws `invalid_argument` if not above `overlap`, or if one letter measures more. */
    maxSize?: number | undefined
    /** The size of a text. Default its length; for tokens, a function that counts them. */
    measure?: ((text: string) => number) | undefined
    /** The most that `overlapText` measures; it is cut at a word. Default 0. */
    overlap?: number | undefined
    span?: Span | undefined
  }
  export interface SearchOptions { limit?: number | undefined; span?: Span | undefined; matchCase?: boolean | undefined }
  export interface Match extends Span { readonly text: string; readonly before: string; readonly after: string }
  export interface BookFile { readonly href: string; readonly mediaType: string; readonly bytes: Uint8Array<ArrayBuffer> }

  // ── problems and errors ─────────────────────────────────────────────────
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
  /** empty: no bytes. not_a_book: neither format. wrong_format: a Kindle file for `openBook`, an EPUB for `openKindle`, or a kind of either that
   *  Spine cannot read. damaged: a book, but nothing in it can be read. no_text: nothing in it to read. protected: by DRM. unsupported_encoding: from `decodeText`.
   *  Limits never throw: what is above them is missing, with the problem `too_large`. */
  export type ErrorCode = 'empty' | 'not_a_book' | 'wrong_format' | 'damaged' | 'no_text' | 'protected' | 'invalid_argument' | 'unsupported_encoding'
  /** A worker's `postMessage` loses `code`: send that by itself. */
  export interface SpineError extends Error { readonly code: ErrorCode | (string & {}) }
  export function isSpineError(error: unknown): error is SpineError
  export function isSpineError<C extends ErrorCode>(error: unknown, code: C): error is SpineError & { readonly code: C }

  // ── content: a tree, as on the page ─────────────────────────────────────
  /** No kind is added before 2.0. What Spine cannot show, such as a video, is `missing`, with the problem `cannot_show`. */
  export type Block = Paragraph | Heading | List | BlockQuote | Preformatted | Table | Figure | Rule | Missing
  export interface BlockBase extends Span {
    /** What links name. */
    readonly ids?: readonly string[] | undefined
    /** In a footnote or endnote, however deep, as far as the book marks them. */
    readonly isNote?: boolean | undefined
    /** Its own, or that of what it stands in, if it is not `metadata.language`. */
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
  export interface Figure extends BlockBase { readonly kind: 'figure'; readonly images: readonly ImageInline[]; /** One of the `leafBlocks` too, behind the figure. */ readonly caption?: Paragraph | undefined }
  export interface Rule extends BlockBase { readonly kind: 'rule' }
  /** Text is missing here: damaged, over a limit, or not in the file. */
  export interface Missing extends BlockBase { readonly kind: 'missing'; readonly problem: Problem }
  export type LeafBlock = TextBlock | Figure | Rule | Missing
  /** The blocks with letters: `if ('inlines' in block)`. */
  export type TextBlock = Paragraph | Heading | Preformatted

  export type Inline = TextInline | ImageInline
  export interface InlineBase { /** The link it is in: one for `book.targetOf`, or with `isWebLink` one for the browser. Never one that runs a script. */ readonly href?: string | undefined; readonly isWebLink?: boolean | undefined; /** The number of a note. */ readonly isNoteLink?: boolean | undefined; readonly language?: string | undefined; readonly em?: boolean | undefined; readonly strong?: boolean | undefined; readonly code?: boolean | undefined; readonly sub?: boolean | undefined; readonly sup?: boolean | undefined }
  export interface TextInline extends InlineBase { readonly kind: 'text'; readonly text: string }
  export interface ImageInline extends InlineBase { readonly kind: 'image'; readonly src: string; readonly alt: string }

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
  export interface HtmlOptions { /** Spans to put into `<mark>`: highlights, search hits. */ marks?: readonly Span[] | undefined; /** Gets the `src`, for `book.file`. Default: the picture itself, as a `data:` address. */ imageUrl?: ((src: string) => string | undefined) | undefined; /** An address for a link inside the book, such as `#/read/…`. Without it, only `data-href` says where it leads. */ linkUrl?: ((href: string) => string | undefined) | undefined }

  // ── metadata: the same names for reading, writing, and changing ─────────────────────────
  /** Texts that the book does not have are absent, except `title` and `language`, which are ''; lists are empty. */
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
  export interface Identifier { readonly value: string; /** 'isbn', 'uuid', or 'doi' where Spine knows it, however the book writes it; else as the book has it. */ readonly scheme?: string | undefined }

  // ── the layer below ─────────────────────────────────────────────────────
  export interface EpubPackage {
    readonly version: string
    /** Of the package file, such as `OEBPS/content.opf`. */
    readonly path: string
    /** The files with text: first those of the reading order, then the others. `book.blocks(document)`. */
    readonly documents: readonly EpubDocument[]
    readonly files: readonly EpubFile[]
    readonly toc: readonly TocEntry[]
    readonly landmarks: readonly TocEntry[]
    readonly printedPages: readonly TocEntry[]
    /** Every element of the package metadata, in order, as it stands there. */
    readonly metadataElements: readonly MetadataElement[]
    documentAt(place: Place): EpubDocument
    /** The source of a file, decoded. */
    source(href: string): string | undefined
    /** The source inside the element of a block, such as `A <span class="sc">Storm</span>`; if no element is this block alone, what Spine writes for it. */
    innerHtml(block: TextBlock): string
  }
  export interface EpubFile { readonly href: string; readonly mediaType: string; readonly id?: string | undefined; readonly properties: readonly string[]; readonly isRemote: boolean; readonly fallbackHref?: string | undefined; readonly mediaOverlayHref?: string | undefined }
  export interface EpubDocument extends EpubFile, Span { readonly isInReadingOrder: boolean; /** Not `linear="no"`. */ readonly isLinear: boolean; readonly language?: string | undefined; readonly dir?: 'ltr' | 'rtl' | 'auto' | undefined }
  export interface TocEntry { readonly label: string; readonly href: string; readonly epubType?: string | undefined; readonly children: readonly TocEntry[] }
  export interface MetadataElement { readonly name: string; readonly value: string; readonly attributes: Readonly<Record<string, string>>; readonly refinements: readonly MetadataElement[] }
}

declare module '@abfcode/spine/write' {
  import type { Block, Book, Chapter, ChapterRole, Identifier, Metadata, Person, Problem, Span, TableRow, TextBlock } from '@abfcode/spine'
  /** The one way to a file: a new book, or a changed one. The same input gives the same bytes. */
  export function writeEpub(book: NewBook | Draft): WrittenEpub
  export interface WrittenEpub { readonly bytes: Uint8Array<ArrayBuffer>; /** What could not be written as asked. */ readonly problems: readonly Problem[] }
  /** Changes to a book, which stays as it is. */
  export function editBook(book: Book, options?: EditOptions): Draft
  export interface EditOptions {
    /** 'plain' makes every page anew from its blocks: clean, but without the look of the book. Default 'keep'. */
    pages?: 'keep' | 'plain' | undefined
    /** Default that of the book. For another one every page is made anew: with `pages: 'keep'` that throws. */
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
    /** In the contents list, and as the heading above the content. '': in neither. */
    title: string
    /** May be `{ text: '' }`, of a part that only holds chapters. */
    content: Content
    /** 0 at the top, and at most one more than the chapter before. */
    depth?: number | undefined
    /** Whether the title stands above the content. Default true, unless the content begins with a heading that says the same. */
    showTitle?: boolean | undefined
    /** For links to it: `#storm`, from any chapter. */
    id?: string | undefined
    role?: ChapterRole | undefined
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
    /** What stands inside a page. `href="#id"` leads to that id in any new chapter, as it does in `blocks`; an address as `Inline.href` has it, into the book of a draft. */
    html: string
    blocks: readonly NewBlock[]
  }>
  /** A block without its place, as deep as it goes. Blocks that were read fit as they are; a missing one is left out, and reported.
   *  Pictures and links keep the addresses of the book they are from: into another book, take the files along with `files` or `setFile`. */
  export type NewBlock = WithoutPlaces<Block>
  type WithoutPlaces<T> = T extends readonly (infer U)[] ? readonly WithoutPlaces<U>[] : T extends { start: unknown; end: unknown } ? { [K in keyof Omit<T, 'start' | 'end'>]: WithoutPlaces<T[K & keyof T]> } & { start?: unknown; end?: unknown } : T extends TableRow ? { [K in keyof T]: WithoutPlaces<T[K]> } : T
  export interface NewImage { bytes: Uint8Array | ArrayBuffer; mediaType?: string | undefined }
  export interface NewFile { href: string; bytes: Uint8Array | ArrayBuffer; mediaType?: string | undefined }

  // ── a changed book ──
  /** The calls name chapters, spans, and blocks of `book` as it was read, whatever was changed before, wherever they have moved. A copy, from a worker, will do.
   *  They work in their order: a later one for the same or a wider span takes the place of the earlier; one inside what is gone, or half over an earlier one, throws `invalid_argument`.
   *  To remove what is already removed does nothing.
   *  What is not changed stays byte for byte, `metadata.modified` as well; only pages which readers refuse are put right.
   *  A picture or style that only removed chapters used goes with them. */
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

    /** Default: at the end of the book, at depth 0. Its depth comes from `where`. Of several added at one place, the later stands later. */
    addChapter(chapter: Omit<NewChapter, 'depth'>, where?: Where): AddedChapter
    /** In the contents list, and in its heading if that said the same when it was read. One that was not listed is then. */
    renameChapter(chapter: Chapter | AddedChapter, title: string): void
    /** With all below it. Throws if `where` is the chapter or one below it. */
    moveChapter(chapter: Chapter | AddedChapter, where: Where): void
    /** With all below it. It may still be named in `where`: that is where it stood. Links to it lose their target; the problems say which. */
    removeChapter(chapter: Chapter | AddedChapter): void

    /** `span` must begin and end where blocks do, as `chapter.own`, a block, and `targetOf` do: a search hit throws `invalid_argument`. For part of a block: `setInnerHtml`.
     *  A list, quote, or table goes once all of it is in. Ids that links lead to stay, on the first new block. Contents entries stay: `removeChapter` takes them away. */
    replace(span: Span, content: Content): void
    /** Beside a block, in the same item or cell. Of several at one place, the later stands later. */
    insert(content: Content, where: OneOf<{ before: Span; after: Span }>): void
    /** As `replace`, with nothing in its place. */
    remove(span: Span): void
    /** What stands inside the element of a block; the element stays, with its class and ids. If no element is this block alone, the block is replaced. */
    setInnerHtml(block: TextBlock, html: string): void
  }
  export type DraftMetadata = { -readonly [K in keyof Omit<Metadata, 'language' | 'other' | 'authors' | 'contributors' | 'subjects' | 'identifiers'>]: Metadata[K] } & {
    /** See `setLanguage`. */
    readonly language: string
    authors: Person[]; contributors: Person[]; subjects: string[]; identifiers: Identifier[]; other: Record<string, string[]>
  }
  /** `after`: behind it and all below it, at its depth. `under`: as the last below it. */
  export type Where = OneOf<{ after: Chapter | AddedChapter; before: Chapter | AddedChapter; under: Chapter | AddedChapter }>
  export interface AddedChapter { readonly addedId: number }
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
  export interface FoundChapter { title: string; line: number; textIndex: number; headingLines: number; depth: number; isChapter: boolean; /** The first words below the title. */ readonly excerpt: string }
  export interface FindOptions {
    /** Default 'auto': headings of any kind, a contents page, numbers that count up. */
    splitAt?: 'auto' | 'headings' | 'blank_lines' | 'texts' | 'nowhere' | RegExp | undefined
    /** A corrected list from before, as `findChapters` gave it: its corrections are kept, also where lines have moved, and chapters that came since are added.
     *  Keep a line that is no chapter with `isChapter: false`, or it is found again. */
    previous?: readonly TextChapter[] | undefined
  }
  export interface BookFromTextOptions {
    metadata?: Partial<NewMetadata> | undefined
    /** The chapters of the book: these, without those that say `isChapter: false`. Default `findChapters(text)`. */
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
  /** `getSelection().getRangeAt(0)`, in a page of `book.html`. */
  export function spanOfRange(range: globalThis.Range): Span | undefined
  /** The element to scroll to. */
  export function elementAt(root: Element, place: Place): HTMLElement | undefined
}
