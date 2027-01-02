# API reference

What an editor shows for each call, in one page: made from the types by `scripts/api-reference.mjs`.
The [guide](GUIDE.md) shows how the parts work together.

| import from | what |
| --- | --- |
| [`@abfcode/spine`](#abfcodespine) | `openBook`, `detectFormat`, `isSpineError`, places |
| [`@abfcode/spine/write`](#abfcodespinewrite) | `writeEpub`, `editBook`, `takeChapters` |
| [`@abfcode/spine/text`](#abfcodespinetext) | `decodeText`, `findChapters`, `bookFromText` |
| [`@abfcode/spine/kindle`](#abfcodespinekindle) | `openKindle` |
| [`@abfcode/spine/dom`](#abfcodespinedom) | `spanOfRange`, `rangeOfSpan`, `placeOfPoint`, `elementAt`: the only part that needs a DOM |

**Where it runs.** Node 24 and later, browsers, workers, Electron, Bun, Deno, and edge runtimes. ES modules only, ES2022.
No dependencies. Nothing is asynchronous: for large books in a browser, use a [worker](GUIDE.md#in-a-worker).

**What is what.** Three objects have methods: a `Book`, which never changes, and so neither does what it gives you (`structuredClone(block)` is yours to change), its `epub`, and a `Draft` of changes to a book. All else is plain
data for JSON, `structuredClone`, and `postMessage`. Of what you pass in, unknown names and wrong values throw
`invalid_argument` at once.

**What stays.** Within a major version nothing listed here goes or changes its meaning. These may grow: the roles of chapters, the codes of
problems and errors, and the fields of objects. Kinds of blocks and inlines do not grow. Texts of messages may change. How
a damaged or unusual book is read may get better in any version, so that its text or chapters are not the same as before: what is stored for long is best a
[`Bookmark`](#places). The same input always gives the same bytes from one version.

## `@abfcode/spine`

### Opening

```ts
/** Reads an EPUB. Throws a `SpineError` if there is no book to read, whatever else is wrong is in `check()`. Keeps `bytes`: do not change or transfer them. */
function openBook(bytes: Uint8Array | ArrayBuffer, options?: OpenOptions): Book

interface OpenOptions {
  /** Bytes that one file inside may unpack to; not the size of `bytes`. What is above it is missing, as if damaged. Default 256 MB. */
  maxUnpackedFileBytes?: number | undefined
  /** Bytes of text to unpack for one book. A page that is asked for when so much was read is missing: which ones depends on what was read first. Default 256 MB. */
  maxTextBytes?: number | undefined
}

/** What a file is by its bytes, whatever its name. */
function detectFormat(bytes: Uint8Array | ArrayBuffer): 'epub' | 'kindle' | 'unknown'

/** Of this package. Anything made from a book, such as passages in a database, may come out different with another: store it with them. */
const VERSION: string
```

### Book

```ts
interface Book {
  readonly format: 'epub' | 'kindle'
  readonly metadata: Metadata
  /** 'rtl': pages turn as in manga and Hebrew books. */
  readonly pageDirection: 'ltr' | 'rtl' | 'default'
  /** The whole book, from the first letter to the last. */
  readonly span: Span
  /** The contents list, all levels in one list, in order: parts, chapters, sections. Text that no entry leads to is in it too, with the title '': what stands
   *  before the first entry, and at the end files outside the reading order, such as notes. No book says which entry people call "Chapter 3": go by `title`, not by number.
   *  A book without a contents list has the headings in its pages instead, and one with neither has a chapter for each file, with the title ''.
   *  Chapters that the list leaves out, as those of a novel in a collection, stand below its entry if their titles count: “Chapter 1”, “II.”. To find them, very long entries are read.
   *  Made without reading the other pages: `whole`, `own`, and `role` of a chapter read what they need when they are asked for. */
  readonly chapters: readonly Chapter[]
  /** The content of a block, a passage, `chapter.whole`, or any other span: as a tree, as on the page. A block that begins or ends outside is cut. */
  blocks(span: Span): readonly Block[]
  /** The content of a span without the lists, quotes, and tables around it: paragraphs, headings, figures, and the like in order, and every caption. */
  leafBlocks(span: Span): readonly LeafBlock[]
  /** The content of a span as plain text. */
  text(span: Span, options?: TextOptions): string
  /** The content of a span as HTML to show on a screen; for a new book use `blocks`. Safe: no scripts, no ids or styles of the book, and only web, mail, and book addresses.
   *  Each leaf block has its place in `data-place`, and `data-note` if it is of a note. A link inside the book has its address in `data-href`, and `data-note-link` if it is the number of a note. */
  html(span: Span, options?: HtmlOptions): string
  /** Pieces for search and AI. None has text of two chapters. */
  passages(options?: PassageOptions): readonly Passage[]
  /** Where these words stand one after another, whatever their case, accents, quotation marks, and white space. Within one leaf block. All, if `limit` does not say otherwise. None for ''. */
  search(words: string, options?: SearchOptions): readonly Match[]
  /** What a link of the book leads to: the block or blocks of the element with its `#id`; if that is part of a paragraph or shows nothing,
   *  the block it stands in, or the next that shows something. Without an `#id` it is the whole file. If the file
   *  has no such id, it is a span with nothing in it, at the start of the file.
   *  Undefined: no such file, or a web address. */
  targetOf(href: string): Span | undefined
  /** The whole leaf block that a place is in: the paragraph around a search hit. Undefined behind the last one of a file. */
  blockAt(place: Place): LeafBlock | undefined
  /** The innermost one, out of `chapters`. Of several that begin at one place, the one with the text. */
  chapterAt(place: Place): Chapter
  /** The page of the printed book that a place is on, such as '12' or 'xiv', if the EPUB knows; of a span over several, '12–13'. */
  printedPageAt(at: Place | Span): string | undefined
  /** From 0 to 1. */
  progressAt(place: Place): number
  placeAt(progress: number): Place
  /** The words of a place or span, to store and find again: as exact as a place in the same file, and also in another edition or by a later Spine. Of a word or two,
   *  what stands around them has to be there too. */
  bookmark(at: Place | Span): Bookmark
  /** Undefined if its words are not there, or are among other words: `book.placeAt(bookmark.progress)` is near. */
  locate(bookmark: Bookmark): Span | undefined
  /** A picture, style, or font: a new copy each time. */
  file(href: string): BookFile | undefined
  cover(): BookFile | undefined
  /** False: a part of the file is missing, as after a download that stopped, or pages that the book lists are not in it. Known at once, without reading the book.
   *  True does not say that nothing is damaged: for that, and for what is missing, see `check()`. */
  readonly isComplete: boolean
  /** Reads the whole book, once, and gives all that is wrong with it. `[]`: nothing. */
  check(): readonly Problem[]
  /** The EPUB itself. Of a Kindle book, the one that Spine made of it. */
  readonly epub: EpubPackage
}
```

### Chapters

```ts
interface Chapter {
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

type ChapterRole = 'cover' | 'title' | 'contents' | 'copyright' | 'dedication' | 'foreword' | 'preface' | 'introduction' | 'prologue' | 'epilogue' | 'conclusion' | 'afterword' | 'acknowledgments' | 'appendix' | 'notes' | 'bibliography' | 'glossary' | 'index' | (string & {})
```

### Places

```ts
/** A place in the text, to the letter. A string to store, compare, and sort: `a < b` when a comes first (in a database, compare bytes: `COLLATE "C"`).
 *  It holds for these bytes, and for every Spine that counts places as this one does; one from another count throws `invalid_argument`.
 *  To find words in another edition, or whatever Spine comes, store a `Bookmark`.
 *  Letters are counted in one leaf block: the `text` of its inlines one after another, as in `string.length`; a caption is a block of its own.
 *  So a letter of a place, of `book.text(block)`, and of the page that `book.html` makes (`Range.toString()`) are the same. A picture has none.
 *  A block ends behind its last letter, a chapter where the next one starts. */
type Place = string & {
  readonly [placeBrand]: true
}

/** From `start` up to, but without, `end`. */
interface Span {
  readonly start: Place
  readonly end: Place
}

/** Whether this Spine can use it. False for a place from another count: seldom, and only with a new version. Passages are then cut anew too. */
function isPlace(value: unknown): value is Place

/** Letters `from` up to `to` of a leaf block, as `book.text(block).slice(from, to)` has them: a sentence, a spoken word. */
function spanIn(block: TextBlock, from: number, to: number): Span

/** How many letters of the block stand before a place: 0 at its start or before it, all of them at its end or behind it. */
function offsetIn(block: TextBlock, place: Place): number

interface Bookmark {
  /** Its letters, with a line for each block. A picture or rule that is a block of its own is the sign U+FFFC. */
  readonly text: string
  /** Up to 40 letters each. */
  readonly before: string
  readonly after: string
  readonly progress: number
  /** Where it was, to choose among equal words. */
  readonly hint?: string | undefined
}
```

### Content

```ts
/** No kind is added before 2.0. What Spine cannot show, such as a video, is left out: `book.check()` says so, with `cannot_show`. */
type Block = Paragraph | Heading | List | BlockQuote | Preformatted | Table | Figure | Rule | Missing

type LeafBlock = TextBlock | Figure | Rule | Missing

/** The blocks with letters: `if ('inlines' in block)`. */
type TextBlock = Paragraph | Heading | Preformatted

interface BlockBase extends Span {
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

interface Paragraph extends BlockBase {
  readonly kind: 'paragraph'
  readonly inlines: readonly Inline[]
}

interface Heading extends BlockBase {
  readonly kind: 'heading'
  readonly level: 1 | 2 | 3 | 4 | 5 | 6
  readonly inlines: readonly Inline[]
}

interface List extends BlockBase {
  readonly kind: 'list'
  readonly isOrdered: boolean
  readonly items: readonly ListItem[]
}

interface ListItem extends BlockBase {
  /** What it shows in an ordered list. */
  readonly number?: number | undefined
  /** The book has no item here, only text or a list right in the list: Spine put one around it. */
  readonly isImplied?: boolean | undefined
  readonly blocks: readonly Block[]
}

interface BlockQuote extends BlockBase {
  readonly kind: 'quote'
  readonly blocks: readonly Block[]
}

interface Preformatted extends BlockBase {
  readonly kind: 'pre'
  readonly inlines: readonly Inline[]
}

interface Table extends BlockBase {
  readonly kind: 'table'
  readonly caption?: Paragraph | undefined
  readonly rows: readonly TableRow[]
}

interface TableRow {
  readonly cells: readonly TableCell[]
}

interface TableCell extends BlockBase {
  readonly blocks: readonly Block[]
  readonly isHeader?: boolean | undefined
  readonly colspan?: number | undefined
  readonly rowspan?: number | undefined
}

interface Figure extends BlockBase {
  readonly kind: 'figure'
  readonly images: readonly ImageInline[]
  /** One of the `leafBlocks` too, behind the figure. */
  readonly caption?: Paragraph | undefined
}

interface Rule extends BlockBase {
  readonly kind: 'rule'
}

/** Text is missing here: damaged, over a limit, or not in the file. */
interface Missing extends BlockBase {
  readonly kind: 'missing'
  readonly problem: Problem
}
```

```ts
type Inline = TextInline | ImageInline

interface InlineBase {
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

interface TextInline extends InlineBase {
  readonly kind: 'text'
  /** '\n' is a line break, as in verse. */
  readonly text: string
}

interface ImageInline extends InlineBase {
  readonly kind: 'image'
  readonly src: string
  readonly alt: string
}
```

### Text, HTML, passages, search

```ts
interface TextOptions {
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

interface HtmlOptions {
  /** Spans to put into `<mark>`: highlights, search hits. Each says in `data-mark` which ones of the list it is of, such as `0` or `0 2`. */
  marks?: readonly Span[] | undefined
  /** Gets the `src`, for `book.file`. Default: the picture itself, as a `data:` address, up to 64 million letters of them in one call. Undefined: an `<img>` without one, which shows what `alt` says. */
  imageUrl?: ((src: string) => string | undefined) | undefined
  /** An address for a link inside the book, such as `#/read/…`. Without it, only `data-href` says where it leads. */
  linkUrl?: ((href: string) => string | undefined) | undefined
}

interface PassageOptions extends TextOptions {
  /** No passage measures more, with its overlap: `measure(overlapText + text) <= maxSize`. Without it, each leaf block with text is a passage.
   *  Throws `invalid_argument` if not above `overlap`, or if one letter measures more. */
  maxSize?: number | undefined
  /** The size of a text. Default its length; for tokens, a function that counts them. */
  measure?: ((text: string) => number) | undefined
  /** The most that `overlapText` measures; it is cut at a word. Default 0. */
  overlap?: number | undefined
  span?: Span | undefined
}

/** Its key within a book is `start`. What is new in another edition: compare `overlapText + text`. */
interface Passage extends Span {
  /** `book.text(passage)`, without the overlap. */
  readonly text: string
  /** The end of the passage before in the same chapter, with what parts the two: give a model `overlapText + text`. Else ''. */
  readonly overlapText: string
  /** Of its chapter, from the top level down: `path.join(' › ')`. */
  readonly path: readonly string[]
}

interface SearchOptions {
  limit?: number | undefined
  span?: Span | undefined
  matchCase?: boolean | undefined
  /** Not inside longer words: "hat" is not found in "what". Default false. */
  wholeWords?: boolean | undefined
}

interface Match extends Span {
  readonly text: string
  readonly before: string
  readonly after: string
}

interface BookFile {
  readonly href: string
  readonly mediaType: string
  readonly bytes: Uint8Array<ArrayBuffer>
}
```

### Metadata

```ts
/** Texts that the book does not have are absent, except `title` and `language`, which are ''; lists are empty. */
interface Metadata {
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
  /** As the book has it, often with HTML tags: text from a stranger, not safe HTML. */
  readonly description?: string | undefined
  readonly rights?: string | undefined
  readonly series?: {
    readonly name: string
    readonly position?: string | undefined
  } | undefined
  /** All else by its EPUB 3 name, such as `schema:accessMode` or `dc:source`. What a book says more than once has the rest here: other titles in `dc:title`,
   *  and so `dc:description`, `dc:rights`, `dc:date`, `dc:publisher`, and `dc:language`; other series and sets in `belongs-to-collection`. */
  readonly other: Readonly<Record<string, readonly string[]>>
}

interface Person {
  readonly name: string
  /** 'Melville, Herman' */
  readonly sortAs?: string | undefined
  /** MARC code: aut, edt, ill, trl. Of an author, only if it is another than aut. */
  readonly role?: string | undefined
}

interface Identifier {
  /** Without the `urn:isbn:` and the like that a known scheme has in front. */
  readonly value: string
  /** 'isbn', 'uuid', or 'doi' where Spine knows it, however the book writes it; else as the book has it. */
  readonly scheme?: string | undefined
}
```

### Problems and errors

A book that has something wrong with it is read as well as it can be, and `book.check()` tells what is wrong. Only a file with no book to read throws.

```ts
interface Problem {
  readonly code: ProblemCode
  /** 'lost': text or a picture that the book should have is not there. A video, which Spine never shows, is 'info'. */
  readonly severity: 'lost' | 'repaired' | 'info'
  readonly message: string
  readonly href?: string | undefined
  readonly at?: Place | undefined
}

/** Both grow in minor versions. */
type ProblemCode = 'text_lost' | 'file_lost' | 'too_large' | 'cannot_show' | 'protected' | 'decoding' | 'markup' | 'package' | 'contents' | 'metadata' | (string & {})

function isSpineError(error: unknown): error is SpineError
function isSpineError<C extends ErrorCode>(error: unknown, code: C): error is SpineError & {
  readonly code: C
}

/** A worker's `postMessage` loses `code`: send that by itself. */
interface SpineError extends Error {
  readonly code: ErrorCode | (string & {})
}

/** empty: no bytes. not_a_book: neither format. wrong_format: a Kindle file for `openBook`, an EPUB for `openKindle`, or a kind of either that
 *  Spine cannot read. damaged: a book that ends too early or is broken, so that no page can be read. no_text: a book without a page. protected: by DRM. unsupported_encoding: from `decodeText`.
 *  Limits never throw: what is above them is missing, with the problem `too_large`. */
type ErrorCode = 'empty' | 'not_a_book' | 'wrong_format' | 'damaged' | 'no_text' | 'protected' | 'invalid_argument' | 'unsupported_encoding'
```

### The EPUB itself

For what chapters hide: files, the lists as they stand in the book, and the source.

```ts
interface EpubPackage {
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

interface EpubDocument extends EpubFile, Span {
  readonly isInReadingOrder: boolean
  /** Not `linear="no"`. */
  readonly isLinear: boolean
  readonly language?: string | undefined
  readonly dir?: 'ltr' | 'rtl' | 'auto' | undefined
}

interface EpubFile {
  readonly href: string
  readonly mediaType: string
  readonly id?: string | undefined
  readonly properties: readonly string[]
  readonly isRemote: boolean
  readonly fallbackHref?: string | undefined
  readonly mediaOverlayHref?: string | undefined
}

interface TocEntry {
  readonly label: string
  readonly href: string
  readonly epubType?: string | undefined
  readonly children: readonly TocEntry[]
}

interface MetadataElement {
  readonly name: string
  readonly value: string
  readonly attributes: Readonly<Record<string, string>>
  readonly refinements: readonly MetadataElement[]
}
```

## `@abfcode/spine/write`

```ts
/** The one way to a file: a new book, or a changed one. The same input gives the same bytes. */
function writeEpub(book: NewBook | Draft): WrittenEpub

interface WrittenEpub {
  readonly bytes: Uint8Array<ArrayBuffer>
  /** What could not be written as asked. */
  readonly problems: readonly Problem[]
}
```

### A new book

```ts
interface NewBook {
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
  fixedLayout?: {
    width: number
    height: number
  } | undefined
  version?: '2' | '3' | undefined
}

interface NewMetadata {
  title: string
  authors?: readonly (string | Person)[] | undefined
  contributors?: readonly Person[] | undefined
  language?: string | undefined
  subjects?: readonly string[] | undefined
  /** Without one, the book gets one made of what is in it, which any correction changes. */
  identifiers?: readonly Identifier[] | undefined
  subtitle?: string | undefined
  publisher?: string | undefined
  published?: string | undefined
  description?: string | undefined
  rights?: string | undefined
  /** Default 2000-01-01, so that the same book gives the same bytes. */
  modified?: string | undefined
  series?: Metadata['series']
  other?: Metadata['other'] | undefined
}

interface NewChapter {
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

type Content = OneOf<{
  /** An empty line between paragraphs. */
  text: string
  /** What stands inside a page, as sloppy as on the web. `href="#storm"` leads to what has that id, in any new chapter or in the book that is changed
   *  other addresses count from the top of the book, such as `images/map.png`. A link to nothing becomes plain text, and a problem says so. */
  html: string
  blocks: readonly NewBlock[]
}>

type OneOf<T> = { [K in keyof T]: { [P in K]: T[P]; } & { [P in Exclude<keyof T, K>]?: never; }; }[keyof T]

/** A block without its place, as deep as it goes. Blocks that were read fit as they are; a missing one is left out, and reported.
 *  Pictures and links keep the addresses of the book they are from: into another book, take the files along with `files` or `setFile`. */
type NewBlock = WithoutPlaces<Block>

interface NewImage {
  bytes: Uint8Array | ArrayBuffer
  mediaType?: string | undefined
}

interface NewFile {
  href: string
  bytes: Uint8Array | ArrayBuffer
  mediaType?: string | undefined
}
```

`OneOf` asks for exactly one of the names. `WithoutPlaces` takes `start` and `end` away, as deep as it goes.

### Chapters of other books

```ts
/** The chapters of a book, for a new book or for `draft.addChapter`, with the pictures in them: to join books, or to make a selection.
 *  Links from one of them to another lead there, and all others are plain text. The look of the book stays behind.
 *  `chapters`: with those below each, in the order of the book; default all that have a title or text. Sort what comes out as you like. */
function takeChapters(book: Book, chapters?: readonly Chapter[]): {
  chapters: NewChapter[]
  files: NewFile[]
}
```

### A changed book

```ts
/** Changes to a book, which stays as it is. */
function editBook(book: Book, options?: EditOptions): Draft

interface EditOptions {
  /** 'plain' makes every page anew from its blocks, without the styles of the book: for a look of your own. Default 'keep'. */
  pages?: 'keep' | 'plain' | undefined
  /** Default that of the book. For another one every page is made anew from its blocks, with the styles of the book. */
  version?: '2' | '3' | undefined
  /** The text of a stylesheet, for every page: after those of the book, or with 'plain' the only one. */
  css?: string | undefined
}

/** The calls name chapters, spans, and blocks of `book` as it was read, whatever was changed before, wherever they have moved. A copy, from a worker, will do.
 *  They work in their order: a later one for the same or a wider span takes the place of the earlier; one inside what is gone, or half over an earlier one, throws `invalid_argument`.
 *  To remove what is already removed does nothing.
 *  What is not changed stays byte for byte, `metadata.modified` as well; only pages which readers refuse are put right.
 *  A picture or style that only removed chapters used goes with them. Recordings that read the book aloud follow the text. */
interface Draft {
  readonly book: Book
  /** As in the book, to change. The first of `identifiers` is the one it goes by: give a new book made of parts of this one its own. `draft.metadata.contributors.push(…)`, `draft.metadata.title = …`, `delete draft.metadata.series`. To take one away takes all of its kind; other copies stand in `metadata.other`. */
  readonly metadata: DraftMetadata
  /** Of the book, and of every page and element that says the old one. With `dir`, pages also turn that way. */
  setLanguage(language: string, dir?: 'ltr' | 'rtl'): void
  /** Undefined takes it away. */
  setCover(image: NewImage | undefined): void
  /** Adds a picture, style, or font, or takes the place of the one with this `href`. */
  setFile(file: NewFile): void
  /** Default: at the end of the book, at its `depth`. With `where` it has the depth of that place. Of several added at one place, the later stands later. */
  addChapter(chapter: NewChapter, where?: Where): AddedChapter
  /** In the contents list, and in its heading if that said the same when it was read. One that was not listed is then.
   *  With '' the entry goes away and the text stays, as a part of the chapter before: so two chapters are joined. */
  renameChapter(chapter: Chapter | AddedChapter, title: string): void
  /** With all below it. Throws if `where` is the chapter or one below it. */
  moveChapter(chapter: Chapter | AddedChapter, where: Where): void
  /** With all below it. It may still be named in `where`: that is where it stood. Links to it lose their target; the problems say which. */
  removeChapter(chapter: Chapter | AddedChapter): void
  /** `span` must begin and end where blocks do, as `chapter.own`, a block, and `targetOf` do: a search hit throws `invalid_argument`. For part of a block: `setInnerHtml`.
   *  A list, quote, or table goes once all of it is in. Ids that links lead to stay, on the first new block. Contents entries stay: `removeChapter` takes them away. */
  replace(span: Span, content: Content): void
  /** Beside a block, in the same item or cell; beside a caption of a picture, beside the figure. Of several at one place, the later stands later. */
  insert(content: Content, where: OneOf<{
    before: Span
    after: Span
  }>): void
  /** As `replace`, with nothing in its place. */
  remove(span: Span): void
  /** What stands inside the element of a block; the element stays, with its class and ids. If no element is this block alone, the block is replaced.
   *  Addresses in it are as in the page, as `book.epub.innerHtml(block)` gives them. */
  setInnerHtml(block: TextBlock, html: string): void
}

/** As `book.metadata`, to change. */
type DraftMetadata = { -readonly [K in keyof Omit<Metadata, 'language' | 'other' | 'authors' | 'contributors' | 'subjects' | 'identifiers'>]: Metadata[K]; } & {
  /** See `setLanguage`. */
  readonly language: string
  authors: Person[]
  contributors: Person[]
  subjects: string[]
  identifiers: Identifier[]
  other: Record<string, string[]>
}

/** `after`: behind it and all below it, at its depth. `under`: as the last below it. */
type Where = OneOf<{
  after: Chapter | AddedChapter
  before: Chapter | AddedChapter
  under: Chapter | AddedChapter
}>

/** For the draft that gave it. */
interface AddedChapter {
  readonly addedId: number
}
```

## `@abfcode/spine/text`

Chapters are found by headings in some fifty languages, a contents page, Markdown, numbers that count up, and titles between
empty lines. A text without any of them is one chapter. Markdown is read for its headings only.

```ts
/** Bytes to text. `problems` says how much could not be decoded. */
function decodeText(bytes: Uint8Array | ArrayBuffer, options?: {
  encoding?: string | undefined
}): {
  readonly text: string
  readonly problems: readonly Problem[]
}

/** The chapters of a text. Show them, let a person correct them, and pass them to `bookFromText`. */
function findChapters(text: TextSource, options?: FindOptions): readonly FoundChapter[]

/** Several texts of one book, such as a file for each chapter, or all in one. */
type TextSource = string | readonly {
  readonly name: string
  readonly text: string
}[]

interface FindOptions {
  /** Default 'auto': headings of any kind, a contents page, numbers that count up. 'markdown': only at `#`. 'texts': each text is one, by its name. A pattern: each line that it fits. */
  splitAt?: 'auto' | 'markdown' | 'blank_lines' | 'texts' | 'nowhere' | RegExp | undefined
  /** A corrected list from before, as `findChapters` gave it: its corrections are kept, also where lines have moved, and chapters that came since are added.
   *  Keep a line that is no chapter with `isChapter: false`, or it is found again. */
  previous?: readonly TextChapter[] | undefined
}

interface FoundChapter {
  title: string
  line: number
  textIndex: number
  headingLines: number
  depth: number
  isChapter: boolean
  /** The first words below the title. */
  readonly excerpt: string
}

interface TextChapter {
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

/** A new book, to complete and write. Give it an identifier in `metadata`, so that it stays the same book when the text grows. */
function bookFromText(text: TextSource, options?: BookFromTextOptions): NewBook

interface BookFromTextOptions {
  metadata?: Partial<NewMetadata> | undefined
  /** The chapters of the book: these, without those that say `isChapter: false`. Default `findChapters(text)`.
   *  A line such as `# My Book` with all others below it is the title of the book instead, if `metadata` has none. */
  chapters?: readonly TextChapter[] | undefined
  /** 'join' puts wrapped lines together, 'keep' is for verse. Default 'join'. */
  lineBreaks?: 'join' | 'keep' | undefined
  /** Take away what Project Gutenberg puts before and behind a book. Default false. */
  removeGutenbergNotes?: boolean | undefined
}
```

## `@abfcode/spine/kindle`

Mobipocket (`.mobi`, `.prc`) and KF8 (`.azw3`, `.azw`) files without DRM, with text, structure, links, pictures, cover, contents list, and
metadata, and of KF8 styles and fonts too. KFX is not supported.

```ts
/** Reads a Kindle or Mobipocket file. Throws a `SpineError` if there is no book to read, whatever else is wrong is in `check()`. */
function openKindle(bytes: Uint8Array | ArrayBuffer, options?: OpenOptions): Book
```

`editBook` and `writeEpub` turn it into an EPUB: `writeEpub(editBook(openKindle(bytes)))`.

## `@abfcode/spine/dom`

```ts
/** `getSelection().getRangeAt(0)`, in a page of `book.html`. Undefined if nothing of the book is in it. */
function spanOfRange(range: Range): Span | undefined

/** The part of the page that a span is: to select it, to scroll to a letter, or for the CSS Custom Highlight API. Undefined if nothing of it is on this page. */
function rangeOfSpan(root: Element, { start, end }: Span): Range | undefined

/** The place at a point of the page, such as that of `document.caretPositionFromPoint(x, y)`: where a click is, or the top of the window. */
function placeOfPoint(node: Node, offset: number): Place | undefined

/** The element to scroll to: the block that the place is in, or the next one. Undefined if the place is not on this page. */
function elementAt(root: Element, place: Place): HTMLElement | undefined
```
