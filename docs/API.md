# API Reference

```ts
import { parse } from '@abfcode/spine'
const book = parse(epubBytes) // Uint8Array or ArrayBuffer
```

The [guide](GUIDE.md) shows how to build a reader, bookmarks, search, and an editor with it.

## Environment

No DOM, no setup: parsing runs on an in-tree streaming tokenizer
(html5lib-conformance-tested), so the package works identically in Node,
browsers, Web Workers, Electron renderer/main, Bun, Deno, and edge runtimes.
It has no dependencies.

Lower-level entry points are exported for advanced use: `parseXhtmlBlocks(source)`
turns one (X)HTML document into blocks without an EPUB around it,
`extractDocumentMetadata(source, baseHref?)` of the writer subpath reads its
`<head>` and what it links to, and `tokenize(source, sink)` /
`walkHtml(source, events)` give raw token streams.

## Stability contract

What semver covers, exactly. During 0.x, breaking changes land at MINOR
versions and are called out in the CHANGELOG; from 1.0 on, this section is
the compatibility promise for all four subpaths (`.`, `/write`, `/text`, `/kindle`).

**Contract (breaking changes are major):**

- **Error codes.** `SpineErrorCode` values and which conditions throw. New codes, for
  new conditions, are MINOR. Error *messages* are human-readable prose, not contract.
- **Warning codes.** `WarningCode` values. New codes are MINOR — handle
  unknown codes as advisory strings. Warning messages are not contract.
- **The block model, including its JSON shape.** `Block`/`Inline` are
  JSON-safe plain data; persisting parses and reading them back as `Block`
  is supported. `BlockKind`/`InlineKind` (and the style flags in
  `STYLE_FLAGS`) grow at MINOR versions — exhaustive switches need a
  `default:` (unknown blocks render/extract like paragraphs, unknown
  inlines like text runs).
- **The shape of all other plain data**: `Metadata`, `TocItem`, `Chapter`, `Chunk`, `Warning`,
  and the rest hold no functions, and can be kept as JSON or sent to a worker as well. What is
  *in* them belongs to one version, see below. A `Book` itself cannot.
- **Chapter coordinates.** The `Position` tiling encoding
  (`chapters[c].end === chapters[c+1].start`, terminal sentinel
  `{spine.length, 0}`) and `blocksInRange` semantics.
- **Href canonical form.** Internal hrefs/srcs in parsed output are
  archive-root-relative canonical paths usable with `openResource` /
  `resolveAnchor`; external URLs pass through; `isExternalHref` is the
  discriminator.
- **Deterministic output.** For a given package version, identical input
  produces byte-identical `writeEpub`/`textToEpub` output: nothing is taken from
  the clock or at random. For a rewritten book, the way its source was packed is
  part of the input: a copy of its spec, such as one by `structuredClone`, gives the
  same files in a zip that can differ, unless a `compressionLevel` is set. Auto-derived
  `urn:spine:` identifiers are stable within a MAJOR version: they are made from all that is
  in the spec, so the same spec gives the same one, and any correction another.
- **Absent values.** What `parse` returns has `''` or `[]` where the book says
  nothing. Fields marked `?` may be left out, or be there with `''`, `[]`, or `false`
  (`anchors: []`, `header: false`): both mean the same. None is there as `undefined` or `null`.
- **Byte ownership.** Bytes spine hands out are freshly allocated
  `Uint8Array<ArrayBuffer>` — safe as `BlobPart` and to transfer to a
  worker.

**Explicitly NOT contract:**

- Parse *output* across versions: extraction quality improves at minors
  (better splitting, new inline flags, recovered content), so persisted
  parses must be keyed to the exported `VERSION` and re-parsed on mismatch
  — that is the supported invalidation pattern. That goes for `Position`, `textRange`,
  `Chunk.id`, and `TocItem.id` too: they are stable only within a version. So is the text that
  `blocksToText` and `blockToText` make, also of blocks you stored. The guide has a
  [table of what lasts how long](GUIDE.md#keeping-what-you-read).
- Written bytes across versions (normalization improves; identifiers hold
  per the identifier rule above).
- Error/warning message text, and the exact XHTML serialization style of
  written documents.
- `Book`'s constructor (`@internal` — construct via `parse()` /
  `textToBook()`; the signature may change in a minor release).
- `tokenize`, `walkHtml`, `TokenSink`, and `TokenizeOptions`: the parser's own
  machinery, exported because it is useful, and changed when the parser needs it.

**Runtimes:** ESM-only. Targets ES2022 with no DOM or Node-API dependency;
CI runs the suite on current Node; every release also smoke-tests Bun and Deno,
and the browser benchmark exercises Web Workers in headless Chromium. Named legacy
text encodings need a platform `TextDecoder` (everything else, including
UTF-16 EPUBs, decodes in-tree).

## parse(bytes, options?)

Parses an EPUB and returns a `Book`. Throws a `SpineError` for unusable input;
degraded-but-parseable input succeeds with entries in `book.warnings`.

The book keeps the bytes you pass, not a copy, and reads each page from them when it
is first asked for. Do not change them or transfer them to a worker while the book is
in use. For the same reason `book.warnings` grows as pages are read.

```ts
interface ParseOptions {
  rootfilePath?: string              // force a specific OPF; throws no_rootfile if absent
  fallbacks?: Partial<FallbackPolicy> // all true by default
  blockAttributes?: boolean          // populate block.attrs (class/lang/dir/style); default false
  maxInflatedBytes?: number          // the most one file may unpack to; default 256 MiB.
                                     // Enforced while inflating: lower it for untrusted uploads.
                                     // A page above it comes out empty, with a `content` warning.
                                     // So do pages after 268 million characters in all, or this
                                     // many if that is more
}

interface FallbackPolicy {
  scanArchive: boolean     // no/broken container.xml, or it names a missing OPF: scan for *.opf / *.xhtml
  inferSpine: boolean      // no usable spine: use HTML manifest items in path order
  generateToc: boolean     // empty TOC: derive one from heading blocks
  generateMetadata: boolean // missing title/cover: pull from the first document, with a warning.
                            // When off, `cover()` gives only a cover that the book declares
}
```

### Errors

What is wrong with a file, a spec, or an option throws a `SpineError` with a stable `code`.
Only a call that TypeScript would refuse, such as `resolveAnchor(undefined)` or
`flattenToc(null)`, can end in a plain `TypeError`:

| code | meaning |
| --- | --- |
| `empty_input` | zero-length input |
| `invalid_zip` | not a zip archive |
| `missing_container` | no META-INF/container.xml (only thrown when `scanArchive` is off) |
| `malformed_container` | container.xml unparseable even after sanitization (only thrown when `scanArchive` is off). Kindle: a table that the text needs is missing, or the file repeats itself without end |
| `no_rootfile` | `rootfilePath` is not in the archive; or container.xml names no OPF, or one that is not there, and `scanArchive` is off |
| `no_spine` | nothing readable: no reading order and no HTML documents to infer one from. With `inferSpine` off, a package without a reading order gives a book with an empty `spine`; an archive without a package still throws. Kindle: no text |
| `drm_encrypted` | spine documents are DRM-encrypted; Kindle files with DRM |
| `invalid_spec` | writer: the `EpubSpec` is malformed (missing title, no chapters, a value of the wrong kind); the message names the field |
| `duplicate_href` | writer: two spec entries claim the same archive path |
| `unresolved_reference` | writer: the `href` of a cover, stylesheet, fallback, or media overlay is not in the spec |
| `invalid_input` | an argument or option of any other function has a value it cannot use; the message names it. Kindle: also a text larger than `maxInflatedBytes` |
| `unsupported_encoding` | text ingestion: `options.encoding` not decodable on this runtime |
| `unsupported_format` | a file of another kind: `parse` got a Kindle file, or the Kindle functions got something else, such as an EPUB, KFX, or Topaz file; the message says which. Also a compression that is not known |

```ts
import { isSpineError } from '@abfcode/spine'
try { parse(bytes) } catch (e) {
  if (isSpineError(e, 'drm_encrypted')) { /* tell the user */ }
}
```

### Warnings

A warning is `{ code, message, path }`: `path` is the file it is about, or `''`.
`book.warnings` holds those of reading, and grows while pages are read: right after `parse` it
does not know yet which pages are damaged. `writeEpub`, `bookToSpec`, and the text and
Kindle functions hand theirs to `onWarning`.

| code | what it is about |
| --- | --- |
| `container`, `opf` | the files that describe the package: missing, damaged, or several |
| `spine` | the reading order: entries without a file, repeats, or none at all. Known as soon as `parse` returns |
| `toc` | the contents list, landmarks, and page list; when writing, entries that lead nowhere and chapters that are not listed |
| `metadata` | a missing title or cover, and what was taken for it; when writing, dates that are none, and what the EPUB version has no place for |
| `content` | a page: missing, damaged, over the size limit, wrongly encoded, put right, rebuilt, or linking to a file that is not there; and fields of a chapter that have no effect |
| `entity` | names such as `&foo;` that nobody defines, left in the text |
| `resource` | pictures, stylesheets, and other files: missing, added, replaced, or left out |
| `drm` | encrypted files that cannot be read |
| `viewport` | a fixed layout without a page size |
| `chapter_break`, `no_chapter_breaks` | text: where a chapter starts, and by which rule; or that none was found |
| `weak_rule_skipped`, `headings_skipped` | text: lines that look like headings but were passed over |
| `title_derived`, `title_defaulted` | text: where the book title came from |
| `boilerplate_stripped`, `empty_part` | text: what was left out |
| `lossy_decoding`, `truncated_utf16` | text: characters lost in decoding |

Malformed XML inside an otherwise-usable EPUB does not throw: the lenient
parser recovers whatever is present — raw ampersands, HTML-only entities,
control characters, unclosed or mismatched tags — and emits a warning
(code `container`/`opf`/`toc`). Only documents with no XML structure at all
degrade to the fallback scaffolding.

## Book

| member | description |
| --- | --- |
| `metadata` | see [Metadata](#metadata) |
| `spine` | reading order: `{ idRef, href, linear, properties }` |
| `manifest` | `Map<id, ManifestItem>`; `href` is the archive path as everywhere, `rawHref` what the package file says |
| `toc` / `landmarks` / `pageList` | normalized `TocItem` trees, each `id` once in its tree; `href` is `''` for a heading that only groups its children, `epubType` names what a landmark is |
| `uniqueIdentifier` | the identifier the package declares as its own (`metadata.identifiers` may also hold ISBNs and the like) |
| `warnings` | non-fatal issues, see [Warnings](#warnings) |
| `blocks(spineIndex)` | structured `Block[]` for one document. Kept, and shared by every caller: copy the array before changing it |
| `blocksByHref(href)` | same, by archive path |
| `pageInfo(spineIndex)` | `{ language?, dir? }`, what the page says of all its text in `<html>` and `<body>`; blocks do not repeat it |
| `chunks(opts?)` | flat `Chunk[]` across the book, kept and shared per set of options |
| `chapters(opts?)` / `iterChapters(opts?)` | chapter objects (see below): all in a new list each time, or one by one |
| `resolveAnchor(href)` | where an internal href leads: `{ href, spineIndex, blockIndex, id? }` for `path#id`, `path`, or `#id` (searched for in reading order): the first block from there that shows something, since many books put the id on an empty line above a heading, even at the end of the page before. No `id` on the result means the document has no such id, and the position is its start. Undefined for a page that is not in `spine`, as some keep their notes: `blocksByHref` reads those |
| `cover()` | `{ href, mediaType, bytes }` or undefined |
| `openResource(href)` | raw bytes for any archive path, a new copy each time |
| `openTextResource(href)` | decoded text for any archive path (EPUB BOM handling included); of a page, its HTML as it is in the book |
| `entryNames()` | archive entry paths, for relationship/container audits |
| `blocksInRange(start, end)` | all blocks in `[start, end)` chapter coordinates — the canonical chapter slicer. They do not say where they stand; the [guide](GUIDE.md#a-reader) shows a chapter with positions |
| `rootfilePath` / `basePath` | where the OPF lives (informational) |
| `pageProgression` | `'ltr' \| 'rtl' \| 'default'` reading direction |
| `packageVersion` | version of EPUB as the package states it, such as `2.0` or `3.0` |
| `packagePrefix` / `packageLanguage` / `packageDir` | attributes of the package element, `''` when absent |
| `deriveTocFromHeadings()` / `fillMissingMetadata()` | the TOC/metadata fallback steps, callable directly when the corresponding `FallbackPolicy` flag is off |
| `flattenToc(items)` (free function) | depth-first `FlatTocItem[]` with `depth`/`parent` |

## Metadata

`book.metadata` and the `metadata` of a spec use the same names, except for the authors
with their details: `creators` when reading, `authors` when writing, where a name is
`name`, not `value`. `bookToSpec` turns one into the other. A simple field holds the
main value, a list holds every entry with what the book says about it:

| simple | list |
| --- | --- |
| `title` | `titles` |
| `authors` (names) | `creators`; `contributors` |
| `language` | `languages` |
| `publisher`, `description`, `rights`, `date` | `publishers`, `descriptions`, `rightsEntries`, `dates` |
| `series` (`{ name, index }`, also from calibre) | `collections` |
| | `identifiers`, `subjects` |

An entry of a list (`MetaValue`) has `value`, `language`, `fileAs` (how to sort it),
`role` and `otherRoles` (an author who also illustrated), `type` (`subtitle`,
`publication`), and `displaySeq`. An identifier has a `value` and a `scheme`, such as
`ISBN` or, in many EPUB3 books, `15`, which is the ONIX code for it; `authority` then says
so (`onix:codelist5`). Anything else is in `refinements`:

```ts
creator.refinements
// [{ property: 'alternate-script', value: '村上春樹', language: 'ja' },
//  { property: 'schema:sameAs', value: '', href: 'https://…' }]   a <link>
```

The rest: `modified`; `coverHref`; `dublinCore` (source, type, relation, coverage,
format); `links`; `properties`, every other `<meta property>` of the package by name
(`rendition:*`, `schema:accessibility*`); and `namedMeta`, the older
`<meta name content>` entries that calibre and Kindle tools write.

Metadata about one of the `properties` is in `refinedProperties`, which is absent when
there is none. In accessible books it says who certified them:

```ts
book.metadata.refinedProperties
// [{ property: 'dcterms:conformsTo', value: 'EPUB Accessibility 1.1 - WCAG 2.1 Level AA',
//    refinements: [{ property: 'a11y:certifiedBy', value: 'Ann Certifier' }] }]
```

When writing, an entry belongs to the one of `properties` with the same name and value.

## Blocks and inlines

`blocks()` returns the structured content model:

```ts
type BlockKind = 'paragraph' | 'heading' | 'list_item' | 'blockquote'
              | 'pre' | 'hr' | 'table' | 'figure'

interface Block {
  kind: BlockKind
  level?: number          // headings (1-6); nesting depth of quotes and list items (1-100)
  ordered?: boolean       // list items
  listIndex?: number
  table?: Table           // rows -> cells: { inlines, header?, colspan?, rowspan?, tables?, tablesAt? }
  figure?: Figure         // { images, caption }
  inlines?: Inline[]
  anchors?: string[]      // ids that resolve to this block
  epubType?: string       // such as 'footnote', see below
  attrs?: { class?: string; lang?: string; dir?: string; style?: string } // opt-in, see below
}

interface Inline {
  kind: 'text' | 'link' | 'image'  // structural only
  text?: string
  href?: string           // links; also set on images wrapped in a link
  src?: string; alt?: string // images
  emph?: boolean; strong?: boolean; code?: boolean // styling flags, combinable,
  sub?: boolean; sup?: boolean                     // set only when true
  epubType?: string       // of a link, such as 'noteref'
}
```

`BlockKind`/`InlineKind` grow in **minor** versions — exhaustive switches
need a `default:` (treat unknown blocks like paragraphs, unknown inlines
like text runs). Blocks are JSON-safe plain data; persisting parses and
reading them back as `Block` is supported (key them to `VERSION`, below).

`blockInlines(blocks)` goes through every inline wherever it sits, in cells, captions,
and figures too, for example to collect the links or pictures of a page.

**Whitespace contract**: inline texts carry their own separator spaces —
render them by direct concatenation, never by joining with `' '`.
`what <em>are</em> you` parses to `["what ", em("are"), " you"]`;
`(<i>sic</i>)` stays fused. `<pre>` content is preserved verbatim; `<br>`
becomes a `'\n'` text inline.

**Resolved references**: when blocks come from a `Book`, image `src` and
internal link `href` values are already archive-relative
(`OEBPS/images/map.png`, `OEBPS/text/ch2.xhtml#s2`) — pass them straight to
`openResource()` / `resolveAnchor()`. Paths are percent-decoded: a source
`my%20pic.png` reads as `my pic.png`, the archive entry's name (only `#`, `?`,
`:` and `/` stay escaped), and the writer escapes them again. External URLs pass through untouched;
`isExternalHref(href)` is the supported way to tell the two apart. It skips what a browser skips,
so `java&#10;script:` is external too. `resolvePath(folder, href)` makes a path of your own `href`; note that it
starts from a folder (`OEBPS/text`), while a `baseHref` anywhere is the page itself.
(`parseXhtmlBlocks(source)` without a `baseHref` leaves references raw.)

**Links and pictures are untrusted**: an external `href` or `src` is whatever the book says,
including `javascript:`. Allow only the schemes you mean to support (`https:`, `http:`,
`mailto:`) before putting a link in a page. A picture from the web tells its owner who
reads the book; `isExternalHref(src)` finds those.

**One link, several inlines**: `<a href="x">l <em>e</em> m</a>` is three inlines with the
same `href`. Put neighbours with one `href` into one element.

**Lists and quotations are flat**: each item, and each paragraph of a quotation, is a block
with a `level`. The [guide](GUIDE.md#a-reader) has the code that nests them again.

**Unmodeled content (defined behavior)**: MathML, SVG, and audio/video are
not modeled — their text content (math identifiers/operators, SVG labels,
media fallback prose) extracts as plain text runs and the structures are
dropped. A picture inside an SVG drawing is an image inline like an `<img>`; the
`<title>`, `<desc>`, and `aria-label` of the drawing are its `alt`. Ruby `<rt>`/`<rp>` annotations are dropped by design (base text
survives). Underline/strike styling is dropped. A `<q>` gets no quotation marks: the books
that use it mostly hide them in their stylesheet. A mark for a printed page is an anchor of
the block it is in, not a place in its text. `writing-mode` (vertical
text) is CSS-layer and unmodeled; `book.pageProgression` is modeled.

**epub:type**: blocks carry the nearest enclosing `epub:type`
(`block.epubType === 'footnote'` for aside footnotes) and links carry their
own (`inline.epubType === 'noteref'`) — enough to build popup footnotes:
on a `noteref` link, look up its target with `resolveAnchor(link.href)`, check
that the result has an `id`, and render that block inline. A note of several
paragraphs is several blocks: if the first has an `epubType`, go on with those after it that
have the same one and no `anchors`, since an anchor starts the next note. (So a note with an id
in its middle seems to end there.)

**Reading direction**: `book.pageProgression` says which way pages turn: `'rtl'` or `'ltr'` where
the book says so, as manga and many Arabic and Hebrew books do, else `'default'`. The direction
of the text is in `book.pageInfo(i).dir`, and in `attrs.dir` of single blocks; many books say it
only in their stylesheet.

**Cache invalidation**: the package exports `VERSION`; store it alongside
parsed output and re-parse when it changes.

**Block boundaries**: every block-level element (`div`, `dt`, `dd`, `section`,
…) ends the text before it, so text in adjacent containers is never joined.
Where the model holds a single run — a cell, caption, heading, or `<pre>` —
the boundary becomes a `'\n'` text inline, like `<br>`. The first paragraph of
`<li><p>…</p></li>` is the list item itself; later ones are paragraphs.

A table's `<caption>` is the table block's `inlines`, and leads its extracted
text. Nested tables attach to the containing cell (`cell.tables`); when text
follows one, `cell.tablesAt` says where it sits, and `cellParts(cell)` gives text
and tables in the order they are shown. `colspan` /
`rowspan` are set only when > 1.

**Element attributes (opt-in)**: with `parse(bytes, { blockAttributes: true })`,
each block carries `attrs` (`class`, `lang`/`xml:lang`, `dir`, `style`) from its
element — for publisher-styling heuristics, per-element TTS language, and
RTL runs. `lang` and `dir` also come from an element around the block, but not from
`<html>` and `<body>`: those are in `pageInfo`. Off by default to keep payloads lean.

## Text extraction

```ts
interface TextOptions {
  preserveLineBreaks?: boolean    // default true: keep <br> newlines
  includeHeadings?: boolean       // default true
  headingMarkers?: boolean        // default false: '## ' prefixes
  includeListMarkers?: boolean    // default true: '- ' / 'N. '
  includeHorizontalRules?: boolean // default true: '---'
  imagePlaceholder?: string       // default '[image]' for alt-less images;
                                 // '' drops them (search-index projection)
}

blockToText(block, opts?)   // one block -> plain text
blocksToText(blocks, opts?) // many blocks, blank-line separated
```

White space at the start and end of a block is left out, so letters counted in this text can
differ from those in its `inlines`.

Every field is optional. `ChunkingOptions` and `ChapterOptions` take the same
options as `text`.

## Chunks

```ts
book.chunks()                                  // one chunk per block with text
book.chunks({ mode: 'size', maxChars: 2000, splitAtChapters: true }) // whole blocks, up to 2,000 characters
```

The first is for the whole text piece by piece: a heading, a paragraph, or a table is one chunk each.
The second fills each chunk with as many blocks as fit. Without `mode: 'size'`, `maxChars` only cuts
long paragraphs, and `splitAtChapters` changes nothing.

Like a chapter, a chunk has `index`, `text`, `href`, `start`, and `end`; it also has an
`id` and the `anchors` (element ids) inside it. It starts at the first block with text: empty
ones above it, whose ids are among its `anchors`, may still be in the chapter before. Get its content back with
`book.blocksInRange(chunk.start, chunk.end)`.

`maxChars` is a true limit in either mode, counted in characters
(`string.length`), blank lines between blocks included. A paragraph longer than
that is split after a sentence, else a comma or the like, else a word, but never within a character of two units (😀); its chunks share one range,
and `textRange` (`{ blockIndex, start, end }`) says which block of the document each is from,
and which part of `blockToText(block, options.text)`. Chunks
never span two documents, but may hold the end of one chapter and the start of the next in a
document with several; `splitAtChapters: true` cuts them there.

An id is made from the title and identifier of the book, the page, the place on it, and the text.
Chunking the same book the same way with the same package version gives the same
ids, and books with another title or identifier have others, so chunks from many books can
share one index. Two editions of a book under one title and identifier share the ids of what is
the same in both: put a key of your own for the file before them. After an edit, all chunks behind
it on the page may have new ids, and a new title changes them all; to know which *texts*
are new, compare a hash of the text.

```ts
import { indexAt } from '@abfcode/spine'

const at = book.resolveAnchor(link.href)
if (at) chunks[indexAt(chunks, at)] // the chunk a link leads to
```

`indexAt` does the same for chapters, or any sorted list with an `end`, and
`comparePositions(a, b)` says which of two positions comes first.

## Chapters

Chapters are the entries of the contents list, in the order of the text. So a title page, a preface,
or a license that is listed there is one too, and the third chapter in this list is seldom
"Chapter III". Where entries are nested, each has its own text up to the next: a part or a chapter
with sections may have only its title. `maxDepth: 1` joins them to what they belong to.

```ts
for (const ch of book.iterChapters()) {
  ch.title  // 'CHAPTER I. Down the Rabbit-Hole'
  ch.text   // plain text of the chapter
  ch.start  // { spineIndex, blockIndex }
  ch.end    // exclusive
  ch.depth  // how deep in the contents list, from 0 (always 0 at 'spine' granularity)
  ch.parent // index of the nearest chapter it stands under, or -1. A heading of the list
            // without a link is no chapter, so below one, `depth` is 1 and `parent` can be -1
  ch.href   // where its entry leads; a few books have two for one place, so `index` is the key
}
```

**Position contract**: chapters tile the book — `chapters[c].end` is
identical to `chapters[c+1].start`, the last chapter ends at the terminal
sentinel `{ spineIndex: spine.length, blockIndex: 0 }`, and positions order
lexicographically. Slice a chapter's content with
`book.blocksInRange(ch.start, ch.end)`.

```ts
interface ChapterOptions {
  granularity?: 'toc' | 'spine'  // default 'toc'
  maxDepth?: number              // levels of the TOC that start a chapter (1 = top level); default all
  titleSource?: 'auto' | 'toc' | 'heading' | 'filename' | 'none'
  titleFallback?: string
  text?: TextOptions
}
```

`'toc'` granularity cuts at TOC targets, so several chapters inside one file
and one chapter spanning several files both come out right (a Gutenberg
Moby-Dick yields 147 chapters from 28 spine files). Content before the first
TOC target becomes a leading chapter. Pages that are not part of the main text
(`linear: false` in `book.spine`), such as notes, belong to the chapter they stand in or after. When the TOC is missing or none of its
targets resolve, granularity degrades to `'spine'` (one chapter per spine
document) automatically.

Many converted books have a contents list of no use: a single entry ("Start"),
or entries that all lead to the first page. When one chapter would hold at least
80% of a book of 100,000 characters or more, `'toc'` looks for the chapters in the book
itself: the links of a contents page inside it, the list's own titles, headings,
lines such as "Chapter 12", "Part Two" or "Seven", and files that are clearly
chapters. They have depth 0, and working entries of the list are kept. If nothing
splits the book well, the list is used as it is: some converters cut a book by size and
leave no title in it. A `toc` warning in `book.warnings` says which of the two happened,
once `chapters()` has run, so an app can take `granularity: 'spine'` for the pieces.
`book.toc` never changes, and `'spine'` ignores all this.

Titles resolve TOC label → first heading → cleaned filename, overridable via
`titleSource`, with `titleFallback` as the last resort.

## Writing EPUBs

The writer is a separate subpath, so parser-only consumers do not load it:

```ts
import { writeEpub } from '@abfcode/spine/write'

const bytes = writeEpub({
  metadata: {
    title: 'My Book',
    language: 'en',
    authors: [{ name: 'A. Writer', role: 'aut' }],
  },
  chapters: [
    { title: 'Chapter 1', content: { text: 'First paragraph.\n\nSecond paragraph.' } },
  ],
})
```

`writeEpub(spec, options?)` is synchronous and returns a `Uint8Array<ArrayBuffer>`
(freshly allocated — safe as `BlobPart` and to transfer to a worker). The spec says
what is in the book, the options how to write it:

```ts
interface WriteOptions {
  prettyPrint?: boolean       // line breaks and indentation; default true
  compressionLevel?: number   // 0 (stored) to 9 (most effort); by default 6, and unchanged files stay as they were packed
  onWarning?: (warning: Warning) => void
}
```

Files of up to 8 MB that came out of `parse` packed, not larger for it, and still the same go in as they were packed in
the source: packing them again was most of the time of a rewrite. Spine unpacks them to see
that they are the same, so bytes changed in place are written as they are now. So two specs
with equal data give books with equal files, but the zip around them can differ if only one
of them holds the bytes that `parse` gave. With a `compressionLevel` everything is packed
anew, and equal data gives equal bytes. Without one, larger pictures, sound, and fonts are
stored where a sample shows that packing would save next to nothing. A file of more than
1 GB is always stored.

Pass `onWarning`, at least while developing: what has no effect or
leads nowhere is reported there, such as a stylesheet that no page uses, and some of it is only
looked for when you do. The names of options and fields are not checked: TypeScript does that.

Nothing is taken from the clock. So `metadata.modified` is 2000-01-01 unless you
set it; `new Date().toISOString()` will do. `metadata.language` is `'und'`,
undetermined, unless you set it, and readers choose fonts, hyphenation, and voices by it.

Chapter content accepts canonical `Block[]`, an XHTML document or fragment via
`{ xhtml }` or `{ bytes }`, or blank-line-separated plain text via `{ text }`. XHTML is written as
it is, a fragment inside a page made from the chapter's fields; a fragment that is
not well-formed XML (`<br>` for `<br/>`), or that has what EPUB2 does not know when that is the
`target`, is rebuilt from its blocks, with a warning that says why. Inside XHTML, `src` and `href`
start from the page, as in any HTML. On a complete document
those fields have no effect, and a warning names those that differ from it. Hrefs in
the spec use the parser's archive-root-relative convention. Stylesheets and
images are supplied as resources:

```ts
const bytes = writeEpub({
  metadata: { title: 'Illustrated' },
  chapters: [{
    title: 'Map',
    content: blocks,
    cssHrefs: ['styles/book.css'],
  }],
  resources: [
    { href: 'styles/book.css', bytes: cssBytes, mediaType: 'text/css' },
    { href: 'images/map.png', bytes: pngBytes, mediaType: 'image/png' },
  ],
  cover: { href: 'images/map.png' },
})
```

`spec.target` is the version of EPUB: `'epub3+ncx'` (default, for the most readers; also for
an EPUB3 book from `bookToSpec` that had no NCX), `'epub3'` (nav only), or `'epub2'` (OPF 2.0, NCX,
XHTML 1.1; `navHref` has no effect there). `spec.fixedLayout`
(`{ width, height }`) makes a book whose pages are laid out like print, and
`metadata.accessibility` fills in the schema.org properties. Characters XML cannot
contain (U+0000, U+001A, …) are removed from everything the writer generates.

A `title` is not written on the page: begin the content with a heading if it should be seen there.
The contents list is made from the chapters: their titles, their order, and
`tocChildren` for nesting; `excludeFromToc` leaves one out. With `spec.toc` you give the
list yourself, and the chapters have no effect on it.

### Block serialization

```ts
import { blocksToXhtml } from '@abfcode/spine/write'

const xhtml = blocksToXhtml(blocks, {
  title: 'Chapter 1',
  baseHref: 'text/chapter-1.xhtml',
  language: 'en',
})
```

`blocksToXhtml` preserves the block model's whitespace contract and
relativizes archive-root references when `baseHref` is supplied.

### Parse, modify, write

```ts
import { parse } from '@abfcode/spine'
import { bookToSpec, writeEpub } from '@abfcode/spine/write'

const book = parse(inputBytes)
const spec = bookToSpec(book)
spec.metadata.title = 'Normalized title'
const normalizedBytes = writeEpub(spec)
```

`bookToSpec` retains spine documents, resources, cover, TOC/landmarks/page
list, reading direction, and refined metadata. The result is a clean,
deterministic normalizer for malformed-but-readable books.

It repairs rather than throws, and reports each repair to
`BookToSpecOptions.onWarning`: files the manifest forgot are added, links and
relationships to missing files are dropped, repeated manifest or spine
entries are collapsed, and pages that are no XML are put right. It also names each page and file that is
damaged or over the size limit: such a page is empty in the new book. Specs written by hand get no such leniency; `writeEpub`
throws on a dangling stylesheet or duplicate path.

The generated contents document takes the source's path (`spec.navHref`), so
links to it keep working. The package file stands in the same folder, where epub.js needs it, if
all files of the book are in that folder.
Both are made anew: ids in the package change, and labels in the contents become plain text. If a chapter occupies that path, as when a visible
contents page is part of the reading order, the generated one is renamed.

Such a spec has its own `toc`, taken from the book, which decides the contents list:

- To rename a chapter, change its `title` and the `label` of its entry. The list shows
  the label; `writeEpub` warns when the two differ. The heading on the page is content.
- To add a chapter, also add an entry. `writeEpub` warns when one is missing.
- To change the order, move the entries too: nothing warns about their order.
- To have the list made from the chapters instead, `delete spec.toc`, and give the
  chapters to list their `title`. Those that the book does not list have `excludeFromToc: true`.

After removing a chapter or changing its `href`, `writeEpub` drops contents, landmark, and
page-list entries for files no longer in the book and warns about links in the
text that still point to them. Links inside a kept page are not rewritten, so
moving one to another folder breaks them; rebuild every document (below) to move
chapters around.

The source's unique identifier stays first in `metadata.identifiers`. Replacing
it gives the book a new identity and breaks embedded fonts obfuscated with it.

To change the language, set `spec.metadata.language`, and the `language` of each chapter,
which `bookToSpec` takes from the page. A kept page keeps its own, so pages have to be
rebuilt (below) for that.

EPUB2 books keep their guide, as `landmarks`, and page list. A resource whose
`href` is an external URL and has no `bytes` is listed in the manifest as remote.

A spine item that is not a document (a picture, SVG, or other type) is kept as
`{ bytes }` with its `mediaType`.

The option `documents` says what happens to the pages. With `'repair'`, the default,
every sound document is kept byte for byte, so the book looks the
same after a metadata or cover change. Documents that readers would refuse
(not well-formed XML) are put right: tags left open are closed, end tags without a start
dropped, loose signs escaped, and all else kept. One that would then not read exactly the
same is rebuilt from blocks. Two edits are made to a sound
document: an XHTML 1 doctype in an EPUB3 book becomes `<!DOCTYPE html>`, and a
page in an older encoding becomes UTF-8, as EPUB requires.
With `includeResources: false`, documents are rebuilt where blocks can hold them,
without links to stylesheets and scripts left out on purpose. Images stay in the
blocks, for you to supply or remove; `writeEpub` warns about each that is missing.

A kept chapter has `content: { bytes }`, and that page decides everything
about itself: `language`, `documentTitle`, `cssHrefs`, `inlineStyles`, and the
other document fields describe it, and changing them has no effect but a warning. To edit a book's text as blocks, or
to turn an EPUB2 book into EPUB3 (older pages use a doctype and entities EPUB3
does not allow), rebuild every document:

```ts
const spec = bookToSpec(book, { documents: 'rebuild' })
```

Rebuilding keeps the text, headings, lists, tables, pictures, links, ids, and
each block's class, language, direction, and style; the document title;
html/head/body attributes; head metadata and links (`DocumentMetaSpec`,
`DocumentLinkSpec`); linked and inline CSS; and the viewport. Blocks have no
place for wrapper elements, inline `class`es, or picture sizes, so styled books
look different, and a `content` warning names features such as MathML, inline SVG,
media, or scripts that were dropped.

`{ documents: 'keep' }` keeps broken and XHTML 1 documents exactly as
they are as well; validate the result.

**Metadata layering**: each simple field (`title`, `description`,
`publisher`, `date`, `rights`, `language`, `series`) is authoritative for
the PRIMARY entry of its refined array (`titles[]`, `descriptions[]`, …,
`collections[]`); the rest of the refined entries (subtitles, extra
descriptions) survive. So the override above just works even though
`bookToSpec` filled `titles[]`. The other way round, a change to entry 0 of a list has no
effect while the simple field says something else. To clear a field entirely, clear both
layers. An `identifier` of your own takes the place of the first of `identifiers`, unless
it is one of them. `series` is also written as calibre does it, unless
`alsoCalibre` is false; in EPUB2 there is no other way.

**Cover replacement**: `spec.cover = { bytes, mediaType }` on a spec from
`bookToSpec` replaces the old picture in its place, so the cover page inside the
book shows the new one too. The file keeps its name, even if that says `.png` and
the new picture is a JPEG: readers go by the type in the manifest, though
EPUBCheck gives a warning. A `resource` warning reports the replacement. With an `href` of your own the old picture stays
in the book. The place is `spec.coverHref`; without one, a cover goes to
`images/cover.<ext>`, in the folder of the contents page if all of the book is there, and
replaces a picture there.

For a complete file-based example, see
[`scripts/text-dir-to-epub.mjs`](https://github.com/ABFCode/spine-ts/blob/main/scripts/text-dir-to-epub.mjs).
Releases are checked with EPUBCheck.

## Text ingestion

Plain-text ingestion is its own subpath: `.txt` webnovel rips in,
shelf-ready EPUBs (or parsed `Book`s) out. `textToSpec` is the primary
artifact — it produces the same `EpubSpec` the writer consumes, so a cover, metadata,
or another `target` can be added before writing; `textToEpub`, which also takes the
options of `writeEpub`, and `textToBook` are one-line derivations.

**This is not a Markdown converter.** Of Markdown, only headings (`#` to `###`) mean
something, and code fences, so that a `#` comment is not a chapter. Emphasis, links,
lists, and pictures stay in the text as typed: `**bold**` reads as `**bold**`, and each
`- item` of a list is a paragraph of its own that begins with a dash. To turn
Markdown into a book, convert it to HTML with a Markdown library and give each chapter
to `writeEpub` as `{ xhtml }`; the library must write XML (`<br/>`; in markdown-it, `xhtmlOut`).

```ts
import { textToSpec, textToEpub, textToBook } from '@abfcode/spine/text'

const book = textToBook(txtBytes)             // parse-ready Book
const bytes = textToEpub(txtBytes, {          // or the EPUB itself
  metadata: { title: 'My Rip', language: 'en', authors: ['Unknown'] },
})
```

Input is a string, a `Uint8Array`, or an ordered array of named parts
(`{ name, text | bytes }`) for multi-file rips. Bytes decode in-tree for
BOM'd UTF-8/UTF-16 and explicit `utf-16le`/`utf-16be` labels — no
`TextDecoder` required; named legacy charsets (`gb18030`, `shift-jis`,
`windows-1251`, ...) go through the platform `TextDecoder` via
`options.encoding`, with `options.decode` as the escape valve for runtimes
without one. A byte-order mark in the file wins over the label. There is
deliberately no charset guessing: when bytes do not decode cleanly, a
`lossy_decoding` warning says so and how many characters were lost.

### Chapter detection

`options.chapters` selects the splitting mode:

- `'heuristic'` (default) — finds heading-like lines, then decides which of
  them start a chapter with the whole book in view.
  - It looks for markdown `#`/`##`/`###`; `Chapter 1` / `CHAPTER IV` / `Ch. 3` /
    `Chapter Twenty-Two`, `Part`/`Book`/`Volume`, `Act`/`Scene`, and
    `Prologue`/`Epilogue`-style front and back matter, also in French, Spanish,
    Italian, Portuguese, Catalan, German, and Dutch; CJK `第一章`/`第十二回`/`第三卷`/`卷三`;
    isolated numbers and roman numerals; and consistent ALL-CAPS lines.
  - Where all that finds next to nothing, chapter words of some forty other languages, and
    words with other uses, in a book that counts with them: `Глава 1`, `Rozdział drugi`,
    `제3장`, `第五則`.
  - Serials put the number anywhere in the title (`Title-342화(342/684)`,
    `Title - Chapter 569`, `134：X`). Lines of one shape whose numbers count up
    through the book are chapters (rule `serial`) when that finds more than the
    other patterns and the contents page do.
  - When the book has a contents page, the titles listed there are found in the
    text, in order. That also works for unmarked titles such as `Economy`.
  - Titles that only the empty lines around them show are found (rule `spacing`) where
    gaps of one width nearly always have a title below them, and not a sentence. They are
    added in a book cut nowhere else, to chapters that have the same look, and in a book
    of which one chapter still holds a third. They take the place of ALL-CAPS lines and
    bare numbers where there are more of them, but for those below as wide a gap, and not
    in a book that those cut well into chapters with many sections; and they name the stories of a collection whose parts are
    counted from I in each.
  - The title of up to three lines below a chapter's number belongs to it, if seven in ten
    numbers of the book have one: `CHAPTER I` and `The Mill` give `CHAPTER I: The Mill`.
  - A chapter needs text: a list of chapters, or the second copy of a heading, is
    not one. ALL-CAPS lines count only in a book without chapter headings.
  - The bias is under-splitting: a marker-less wall stays one chapter, never
    invented structure. With several parts, a pattern is too common to be a
    heading (page numbers, a play's speakers) if it is so across all of them, and
    common enough if it recurs within a part or opens several.
- `'headings'` — markdown headings (plus your `rules`) only.
- `'blank-runs'` — split on runs of `blankRunSize`+ blank lines.
- `'per-part'` — one chapter per input part.
- `'none'` — a single chapter spanning the whole input.
- `{ match: RegExp }` — your own break detector.
- a chapter list from `findChapters` — see [below](#previewing-chapters).

Every decision — each cut (with rule name and line index), consistency
filtering, fallbacks, boilerplate removal, title defaulting — emits a
structured warning through `options.onWarning`, so ingestion is fully
auditable. The break line, with the name below its number, becomes the chapter title and
a real heading block (markdown `##` keeps its level). Marks around a title that show bold
or italics (`_The Mill_`, `**The Mill**`) are left out, and so is a bar behind it (`Chapter 5 =====`), but not from
Markdown headings and the lines of your own rules; custom rules are supplied via
`options.rules` and run ahead of the built-ins (exported as
`BUILTIN_RULES`). Markdown headings and your own rules are always used; only the
built-in rules are second-guessed, also when you pass one in `rules`. A line passed
over stays ordinary text.

On 300 random Gutenberg books in many languages, looked at by nobody beforehand, 84% of the
cuts are entries of the EPUB edition's contents list, and 48% of its entries are found; of
the entries at its top level with 1,500 characters of text or more, 82% (many of the rest
are title pages, sections, and license text). Reference works,
magazines, and poetry do worse than novels, so let people check the result when it
matters.

### Previewing chapters

`findChapters` lists what `textToSpec` would cut, plus the lines it passed over,
so an app can show the list before making the book. The list is plain JSON. Edit
it and pass it back as `chapters`; unedited, it gives the same book.

```ts
import { findChapters, textToEpub } from '@abfcode/spine/text'

const chapters = findChapters(txtBytes)
// [{ title: 'Chapter 1', include: true, excerpt: 'It was a cold morning…',
//    heading: 'Chapter 1', part: 0, line: 12, lines: 1, level: 1, rule: 'chapter-word' }, …]

chapters[0].title = 'The Boy'   // rename
chapters[3].include = false     // not a chapter: its line stays in the text
const bytes = textToEpub(txtBytes, { metadata: { title: 'My Rip' }, chapters })
```

- A stored list does not know chapters that the text has got since; the
  [guide](GUIDE.md#from-txt-files-to-a-book) adds them.
- Use the same input and the same `encoding`, `decode`, and `stripBoilerplate`:
  `line` counts in the resulting text. A list that does not fit the text is
  refused with `invalid_input`, checked against `heading`.
- To add a chapter, `title`, `line`, and `lines: 0` are enough (and `part` for several
  inputs): it starts before that line. Without `lines` the title takes the place of the
  line, whose words are then no longer in the text. Leave `heading` out when you move an
  entry to another line.
- `line` counts from 1. `\n`, `\r\n`, `\r`, a vertical tab, U+0085, U+2028, and U+2029 each
  end a line, and a form feed within a line ends two. To show people the lines, decode the text yourself,
  make them all `\n`, and pass the string.
- Text above the first chapter becomes a page of its own at the start, which the list does
  not show. It has the title of the book.
- Pass `metadata.title`, or a markdown `# My Book` at the top becomes the book
  title instead of the chapter the list shows. A heading you renamed stays a chapter.
- It works for the modes that look for headings (`'heuristic'`, `'headings'`,
  `{ match }`).

### Titles, paragraphs, boilerplate

The book title resolves explicit `metadata.title` → an authored markdown
`#` H1 that names the book (which then never re-surfaces as a duplicate
chapter heading) → the sole part's filename → `'Untitled'`, warning on
derivation or defaulting. A heading that announces a chapter (`# Chapter 1`,
`# Prologue`) is never the title.

`options.lineBreaks` controls paragraphs: `'space'` (default) rejoins
hard-wrapped lines, but keeps one paragraph per line in text that is written so,
where nearly every line ends like a sentence; `'preserve'` keeps line breaks as
`<br/>` and how far a line is set in, as no-break spaces: for poetry and verse. `options.stripBoilerplate` removes Project Gutenberg
START/END sentinel boilerplate (opt-in, warned per removed span, once per book
in a file that joins several, and it refuses to classify a whole body as
license text).

The metadata of an ingested book has the mark `spine:chapters` in `namedMeta`. It tells
`chapters()` that these are its chapters, and not to look for others; keep it when you
replace the metadata.

Ingested books pass epubcheck warning-free and are covered by a dedicated
two-layer golden corpus (`test/fixtures-text/`). For a complete file-based example, see
[`scripts/text-dir-to-epub.mjs`](https://github.com/ABFCode/spine-ts/blob/main/scripts/text-dir-to-epub.mjs).

## Kindle files

The older Mobipocket format (`.mobi`, `.prc`, `.azw`) and the newer KF8 (`.azw3`, and
the better half of a `.mobi` that holds both) are read by their own subpath. As with
text, everything goes through the spec and the writer, so the `Book` is the same as the
one the EPUB would give.

```ts
import { kindleToBook, kindleToEpub, kindleToSpec } from '@abfcode/spine/kindle'

const book = kindleToBook(bytes)   // a Book like any other
const epub = kindleToEpub(bytes)   // or the EPUB; also takes the options of writeEpub

const spec = kindleToSpec(bytes)   // or change something on the way
spec.metadata.title = 'Better Title'
const edited = writeEpub(spec)
```

What comes over: the text with its structure and emphasis, links and notes, pictures,
the cover, tables, the contents list with its levels, the metadata, and of the newer
format also stylesheets and fonts. The older format is one long HTML text of its own
kind; its pages are cut at its page breaks and written as well-formed XHTML, with the old
attributes as CSS.

`spec.chapters` are these pages. The chapters of the book are the entries of `spec.toc`, which
lead to places in them; see [changing a book](GUIDE.md#changing-a-book). Leave `target` at
EPUB3: the pages of neither format are valid in EPUB2. Of 350 files, all but 23 give an EPUB without any
EPUBCheck message; the others have markup that was wrong in the file already.
`bookToSpec(kindleToBook(bytes), { documents: 'rebuild' })` gives clean pages for either version
of EPUB, without the look of the book.

```ts
interface KindleOptions {
  maxInflatedBytes?: number              // limit of the text after decompression, and of the fonts;
                                         // default 64 MiB. Lower it for untrusted uploads: a book
                                         // takes many times its text in memory while it is made
  decode?: (bytes: Uint8Array, encoding: string) => string // for older files in encodings like
                                         // `windows-1251`, where the platform has no `TextDecoder`
  onWarning?: (warning: Warning) => void // what is missing or damaged
}
```

- Files with DRM throw `drm_encrypted`. KFX and Topaz, other formats of the same shop,
  throw `unsupported_format`.
- `parse()` does not take Kindle files, which keeps the parser small; it throws
  `unsupported_format` and names this subpath. To tell the two apart yourself: the bytes
  60 to 68 of a Kindle file read `BOOKMOBI` (or `TEXtREAd`, in files older than Kindle).
- Some files have no contents list. The page that shows one serves then, or the
  headings; without either, a book of 150 KB or more is searched for its chapters by
  [`chapters()`](#chapters), and the pages of a shorter one are its chapters.
- Scripts, `on…` attributes, and `javascript:` addresses are left out, but the pages are not
  made safe beyond that: show them as you show those of any EPUB.
- The positions in a book hold for one version of Spine, as with text: a later version
  may cut the pages of a file in other places. Keep the EPUB if they must last.

## Export index

Every public name, by entry point — the freeze-audit inventory (a test
fails if an export is missing from this file).

### `@abfcode/spine`

| export | what it is |
| --- | --- |
| `parse`, `Book`, `ParseOptions`, `FallbackPolicy` | the parser entry and its knobs |
| `VERSION` | package version — key persisted parses to it |
| `PageInfo` | language and direction of a page, from `book.pageInfo()` |
| `Metadata`, `MetaValue`, `Refinement`, `RefinedProperty`, `Identifier`, `Collection`, `MetadataLink`, `NamedMeta`, `Cover`, `CoverInfo` | metadata model (simple fields + refined arrays) |
| `ManifestItem`, `SpineItem`, `TocItem`, `FlatTocItem`, `AnchorRef` | package structure; `flattenToc(items)` flattens with depth/parent |
| `Warning`, `WarningCode` | non-fatal issues; typed code union |
| `Block`, `BlockKind`, `Inline`, `InlineKind`, `Table`, `TableRow`, `TableCell`, `Figure` | the content model |
| `STYLE_FLAGS`, `StyleFlag` | the inline style-flag list (emph/strong/code/sub/sup) — iterate it when rendering |
| `TextOptions` | text-extraction knobs |
| `blockToText`, `blocksToText`, `blockInlines`, `cellParts` | block → plain-text projection; every inline; a table cell in order |
| `Chunk`, `ChunkingOptions`, `ChunkingMode` | chunking |
| `Chapter`, `ChapterOptions`, `ChapterTitleSource` | chapters |
| `Position`, `comparePositions`, `indexAt` | the tiling coordinates, and finding the chapter or chunk at one |
| `parseXhtmlBlocks`, `BlockParserOptions` | one (X)HTML document → blocks, no EPUB needed |
| `tokenize`, `walkHtml`, `TokenSink`, `TokenizeOptions` | the raw streaming tokenizer (not part of the contract) |
| `resolvePath`, `isExternalHref`, `mediaTypeFromHref` | href/path utilities (archive-path convention) |
| `SpineError`, `SpineErrorCode`, `isSpineError` | typed errors |

### `@abfcode/spine/write`

| export | what it is |
| --- | --- |
| `writeEpub`, `EpubSpec`, `EpubTarget`, `WriteOptions` | spec → EPUB bytes |
| `WriteMetadata`, `WriteTitle`, `WritePerson`, `WriteMetaValue`, `WriteIdentifier`, `WriteCollection`, `WriteLink`, `DublinCoreElement` | the writable metadata layers |
| `ChapterSpec`, `ChapterContent`, `ResourceSpec`, `CoverSpec`, `TocEntrySpec`, `InlineStyleSpec`, `DocumentLinkSpec`, `DocumentMetaSpec`, `ContainerEntrySpec` | the rest of the spec, including document-head relationships and safe `META-INF`/container attachments |
| `extractDocumentMetadata`, `DocumentMetadata` | writer-only document attachment/feature scan |
| `bookToSpec`, `BookToSpecOptions` | parsed Book → spec (parse-modify-write) |
| `blocksToXhtml`, `XhtmlWriterOptions` | blocks → XHTML document/fragment |
| `textToParagraphBlocks` | plain text → paragraph blocks (the `{ text }` chapter interpretation) |
| `relativizeHref` | archive-root href → document-relative href |
| `Refinement`, `RefinedProperty`, `Warning`, `WarningCode` | re-exported from the main entry |

### `@abfcode/spine/text`

| export | what it is |
| --- | --- |
| `textToSpec`, `textToEpub`, `textToBook` | the ingestion pipeline (spec is the primary artifact) |
| `TextIngestOptions`, `ChapterMode`, `TextInput`, `TextPart` | ingestion options and inputs |
| `findChapters`, `FoundChapter`, `ChapterChoice` | the chapter list to preview, edit, and pass back |
| `HeadingRule`, `BUILTIN_RULES`, `MD_HEADING_RULE` | the chapter-detection ruleset |
| `Warning`, `WarningCode` | re-exported from the main entry |

### `@abfcode/spine/kindle`

| export | what it is |
| --- | --- |
| `kindleToSpec`, `kindleToEpub`, `kindleToBook` | a Kindle or Mobipocket file → spec, EPUB bytes, or `Book` |
| `KindleOptions` | the limit and the warnings |
| `Warning`, `WarningCode` | re-exported from the main entry |
