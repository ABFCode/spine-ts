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

<!-- openBook OpenOptions detectFormat VERSION -->

### Book

<!-- Book -->

### Chapters

<!-- Chapter ChapterRole -->

### Places

<!-- Place Span isPlace spanIn offsetIn Bookmark -->

### Content

<!-- Block LeafBlock TextBlock BlockBase Paragraph Heading List ListItem BlockQuote Preformatted Table TableRow TableCell Figure Rule Missing -->

<!-- Inline InlineBase TextInline ImageInline -->

### Text, HTML, passages, search

<!-- TextOptions HtmlOptions PassageOptions Passage SearchOptions Match BookFile -->

### Metadata

<!-- Metadata Person Identifier -->

### Problems and errors

A book that has something wrong with it is read as well as it can be, and `book.check()` tells what is wrong. Only a file with no book to read throws.

<!-- Problem ProblemCode isSpineError SpineError ErrorCode -->

### The EPUB itself

For what chapters hide: files, the lists as they stand in the book, and the source.

<!-- EpubPackage EpubDocument EpubFile TocEntry MetadataElement -->

## `@abfcode/spine/write`

<!-- writeEpub WrittenEpub -->

### A new book

<!-- NewBook NewMetadata NewChapter Content OneOf NewBlock NewImage NewFile -->

`OneOf` asks for exactly one of the names. `WithoutPlaces` takes `start` and `end` away, as deep as it goes.

### Chapters of other books

<!-- takeChapters -->

### A changed book

<!-- editBook EditOptions Draft DraftMetadata Where AddedChapter -->

## `@abfcode/spine/text`

Chapters are found by headings in some fifty languages, a contents page, Markdown, numbers that count up, and titles between
empty lines. A text without any of them is one chapter. Markdown is read for its headings only.

<!-- decodeText findChapters TextSource FindOptions FoundChapter TextChapter bookFromText BookFromTextOptions -->

## `@abfcode/spine/kindle`

Mobipocket (`.mobi`, `.prc`) and KF8 (`.azw3`, `.azw`) files without DRM, with text, structure, links, pictures, cover, contents list, and
metadata, and of KF8 styles and fonts too. KFX is not supported.

<!-- openKindle -->

`editBook` and `writeEpub` turn it into an EPUB: `writeEpub(editBook(openKindle(bytes)))`.

## `@abfcode/spine/dom`

<!-- spanOfRange rangeOfSpan placeOfPoint elementAt -->
