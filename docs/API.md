# API Reference

```ts
import { parse } from '@abfcode/spine'
const book = parse(epubBytes) // Uint8Array
```

## Environment

No DOM, no setup: parsing runs on an in-tree streaming tokenizer
(html5lib-conformance-tested), so the package works identically in Node,
browsers, Web Workers, Electron renderer/main, Bun, Deno, and edge runtimes.
The only runtime dependency is `fflate`.

Lower-level entry points are exported for advanced use: `tokenize(source,
sink)` / `walkHtml(source, events)` for raw token streams, and
`parseXhtmlBlocks(source)` to turn one (X)HTML document into blocks without
an EPUB around it.

## parse(bytes, config?)

Parses an EPUB and returns a `Book`. Throws a `SpineError` for unusable input;
degraded-but-parseable input succeeds with entries in `book.warnings`.

```ts
interface Config {
  chunking: ChunkingOptions          // default { mode: 'paragraph', maxChars: 4000 }
  rootfilePath?: string              // force a specific OPF
  fallbacks: FallbackPolicy          // all true by default
  blockAttributes?: boolean          // populate block.attrs (class/lang/dir); default false
}

interface FallbackPolicy {
  scanArchive: boolean     // no/broken container.xml: find *.opf / *.xhtml by scanning
  inferSpine: boolean      // empty spine: use HTML manifest items in path order
  generateTOC: boolean     // empty TOC: derive one from heading blocks
  generateMetadata: boolean // missing title/cover: pull from the first document
}
```

### Errors

All thrown errors are `SpineError` instances with a stable `code`:

| code | meaning |
| --- | --- |
| `empty_input` | zero-length input |
| `invalid_zip` | not a zip archive (original error in `cause`) |
| `missing_container` | no META-INF/container.xml (only thrown when `scanArchive` is off) |
| `malformed_container` | container.xml unparseable even after sanitization |
| `no_rootfile` | no OPF found anywhere |
| `no_spine` | nothing readable to build a spine from |
| `drm_encrypted` | spine documents are DRM-encrypted |

```ts
import { isSpineError } from '@abfcode/spine'
try { parse(bytes) } catch (e) {
  if (isSpineError(e, 'drm_encrypted')) { /* tell the user */ }
}
```

Malformed XML inside an otherwise-usable EPUB does not throw: the lenient
parser recovers whatever is present — raw ampersands, HTML-only entities,
control characters, unclosed or mismatched tags — and emits a warning
(code `container`/`opf`/`toc`). Only documents with no XML structure at all
degrade to the fallback scaffolding.

## Book

| member | description |
| --- | --- |
| `metadata` | title/titles, authors/creators, identifiers, language(s), publisher(s), dates, series (+ index, incl. calibre:series fallback), subjects, rights, descriptions, collections, `coverHref`, and `properties` — every unmapped OPF `<meta property>` (rendition:* fixed-layout, schema:accessibility*, ...) keyed by property |
| `spine` | reading order: `{ idRef, href, linear, properties }` |
| `manifest` | `Map<id, ManifestItem>` with archive-resolved `path` |
| `toc` / `landmarks` / `pageList` | normalized `TOCItem` trees |
| `warnings` | `{ code, message, path }` non-fatal issues |
| `blocks(spineIndex)` | structured `Block[]` for one document (cached) |
| `blocksByHref(href)` | same, by archive path |
| `chunks(opts?)` | flat `Chunk[]` across the book (cached per options) |
| `chapters(opts?)` / `iterChapters(opts?)` | chapter objects (see below) |
| `resolveAnchor(href)` | `AnchorRef` for `path#id`, `#id`, or `id` (computes default chunking on first use) |
| `cover()` | `{ href, contentType, bytes }` or undefined |
| `openResource(href)` | raw bytes for any archive path |
| `flattenToc(items)` (free function) | depth-first `FlatTOCItem[]` with `depth`/`parent` |

## Blocks and inlines

`blocks()` returns the structured content model:

```ts
type BlockKind = 'paragraph' | 'heading' | 'list_item' | 'blockquote'
              | 'pre' | 'hr' | 'table' | 'figure'

interface Block {
  kind: BlockKind
  level?: number          // headings (1-6), blockquote nesting, list depth
  ordered?: boolean       // list items
  listIndex?: number
  table?: Table           // rows -> cells: { inlines, header?, colspan?, rowspan?, tables? }
  figure?: Figure         // { images, caption }
  inlines?: Inline[]
  anchors?: string[]      // ids that resolve to this block
}

interface Inline {
  kind: 'text' | 'link' | 'image'  // structural only
  text?: string
  href?: string           // links; also set on images wrapped in a link
  src?: string; alt?: string // images
  emph?: boolean; strong?: boolean; code?: boolean // styling flags, combinable,
                                                   // set only when true
}
```

**Whitespace contract**: inline texts carry their own separator spaces —
render them by direct concatenation, never by joining with `' '`.
`what <em>are</em> you` parses to `["what ", em("are"), " you"]`;
`(<i>sic</i>)` stays fused. `<pre>` content is preserved verbatim; `<br>`
becomes a `'\n'` text inline.

**Resolved references**: when blocks come from a `Book`, image `src` and
internal link `href` values are already archive-relative
(`OEBPS/images/map.png`, `OEBPS/text/ch2.xhtml#s2`) — pass them straight to
`openResource()` / `resolveAnchor()`. External URLs pass through untouched.
(`parseXhtmlBlocks(source)` without a `baseHref` leaves references raw.)

**epub:type**: blocks carry the nearest enclosing `epub:type`
(`block.epubType === 'footnote'` for aside footnotes) and links carry their
own (`inline.epubType === 'noteref'`) — enough to build popup footnotes:
on a `noteref` link, look up its target with `resolveAnchor(link.href)` and
render that block inline.

**Reading direction**: `book.pageProgression` is `'rtl'` for right-to-left
books (manga, Arabic, Hebrew), `'ltr'` when declared, `'default'` otherwise.

**Cache invalidation**: the package exports `VERSION`; store it alongside
parsed output and re-parse when it changes.

Nested tables attach to the containing cell (`cell.tables`). `colspan` /
`rowspan` are set only when > 1.

**Element attributes (opt-in)**: with `parse(bytes, { blockAttributes: true })`,
each block carries `attrs` (`class`, `lang`/`xml:lang`, `dir`) from its
element — for publisher-styling heuristics, per-element TTS language, and
RTL runs. Off by default to keep payloads lean.

## Text extraction

```ts
interface TextOptions {
  preserveLineBreaks: boolean    // default true: keep <br> newlines
  includeHeadings: boolean       // default true
  headingMarkers: boolean        // default false: '## ' prefixes
  includeListMarkers: boolean    // default true: '- ' / 'N. '
  includeHorizontalRules: boolean // default true: '---'
}

blockToText(block, opts?)   // one block -> plain text
blocksToText(blocks, opts?) // many blocks, blank-line separated
```

`ChunkingOptions` and `ChapterOptions` both accept `text?: Partial<TextOptions>`.

## Chunks

```ts
book.chunks({ mode: 'size', maxChars: 2000 })        // pack blocks up to N bytes
book.chunks({ mode: 'paragraph', maxChars: 4000 })   // one chunk per non-empty block
```

Each `Chunk` carries `id` (stable), `text`, `href`, `spineIndex`,
`blockIndexFrom/To`, byte offsets, `anchors`, and its source `blocks`.
Chunking also populates the anchor maps used by `resolveAnchor` and TOC
`target`s.

## Chapters

```ts
for (const ch of book.iterChapters()) {
  ch.title  // 'CHAPTER I. Down the Rabbit-Hole'
  ch.text   // plain text of the chapter
  ch.start  // { spineIndex, blockIndex }
  ch.end    // exclusive
}
```

```ts
interface ChapterOptions {
  granularity?: 'toc' | 'spine'  // default 'toc'
  maxDepth?: number              // TOC depth that creates cut points (1 = top level)
  titleSource?: 'auto' | 'toc' | 'heading' | 'filename' | 'none'
  titleFallback?: string
  text?: Partial<TextOptions>
}
```

`'toc'` granularity cuts at TOC targets, so several chapters inside one file
and one chapter spanning several files both come out right (a Gutenberg
Moby-Dick yields 147 chapters from 28 spine files). Content before the first
TOC target becomes a leading chapter. When the TOC is missing or none of its
targets resolve, granularity degrades to `'spine'` (one chapter per spine
document) automatically.

Titles resolve TOC label → first heading → cleaned filename, overridable via
`titleSource`, with `titleFallback` as the last resort.
