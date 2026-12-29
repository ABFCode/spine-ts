# @abfcode/spine

[![npm](https://img.shields.io/npm/v/%40abfcode%2Fspine)](https://www.npmjs.com/package/@abfcode/spine)
[![CI](https://github.com/ABFCode/spine-ts/actions/workflows/ci.yml/badge.svg)](https://github.com/ABFCode/spine-ts/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/%40abfcode%2Fspine)](LICENSE)

A fast EPUB toolkit: parse, write, and normalize ebooks anywhere, and turn plain
text and Kindle files into them.
One `parse()` call turns EPUB bytes into structured content blocks, real
chapters, a normalized TOC, metadata, text chunks, and resolved anchors —
built for readers, RAG pipelines, TTS, and search indexing, and built to
survive everything from pristine EPUB3 to broken OPF soup.

```sh
npm install @abfcode/spine
```

## Why this one

- **Runs anywhere — including where DOM parsers can't.** Node, browsers,
  Web Workers, Electron (renderer *and* main), Bun, Deno, edge runtimes. Parsing
  runs on an in-tree streaming tokenizer (2460/2460 html5lib conformance),
  so there's no DOM anywhere. That's not a portability nicety: DOM-backed
  parsing needs jsdom in Node (**5–7× slower** — measured against spine's
  own earlier jsdom pipeline) and can't run in a Web Worker at all, because
  `DOMParser` doesn't exist there.
- **Fast at every scale.** Metadata remains millisecond-scale (lazy zip —
  images you don't ask for are never inflated); Moby-Dick fully extracts in
  about 15ms on the current reference run; a 3,000-chapter / ~14MB-text web
  novel in about 110ms, scaling approximately linearly. Verified in-browser,
  not just in Node — see [Performance](#performance).
- **No dependencies.** Tokenizer, entities, XML, and zip: all in-tree, purpose-built
  for ebooks.
- **Hard to break.** Malformed XML recovers with warnings, missing
  containers/spines/TOCs fall back to archive scanning, DRM surfaces as a
  typed error instead of garbage, and a fuzz suite guarantees termination.
- **Built for real readers.** Chapters cut at TOC targets (multi-chapter
  files and file-spanning chapters both come out right), footnote/`epub:type`
  semantics, RTL direction, pre-resolved links and image paths — and the
  block model needs no innerHTML, so a hostile EPUB can't smuggle `<script>`
  into your UI. (Links keep the book's own URLs: allow only the schemes you
  support before rendering them.)
- **Typed and verified, deeply.** TypeScript-first, stable error `code`s,
  structured warnings, and 4,900 tests across a dozen harnesses — unit,
  html5lib conformance, property-based laws, generative + mutational fuzzing,
  a hostile-input suite (zip bombs, ReDoS, entity expansion), golden corpora,
  differential-vs-jsdom, generated round-trips, warning-free epubcheck, a
  3,000-chapter scale harness, and a **corpus of 500 books from many sources** parsed
  end-to-end with committed diffable results. Mutation-tested (StrykerJS) and
  perf/memory-regression-tracked. See [Verification](#verification).

## Usage

A whole program, in plain JavaScript for Node:

```js
import { readFileSync, writeFileSync } from 'node:fs'
import { isSpineError, parse } from '@abfcode/spine'

try {
  const book = parse(readFileSync('book.epub')) // the bytes, not a path

  console.log(book.metadata.title, 'by', book.metadata.authors.join(', '))
  for (const chapter of book.chapters()) {
    console.log(chapter.title, chapter.text.length) // the entries of its contents list
  }

  const cover = book.cover() // { href, mediaType, bytes }, or undefined
  if (cover) writeFileSync('cover' + cover.href.slice(cover.href.lastIndexOf('.')), cover.bytes)

  for (const { message, path } of book.warnings) console.warn(path, message) // what was damaged
} catch (error) {
  if (!isSpineError(error)) throw error
  console.error(`This is no EPUB that can be read: ${error.message}`) // error.code says why
}
```

In a browser the bytes come from `await file.arrayBuffer()`. Besides chapters, `book.toc` is the contents list,
and `book.blocks(i)` the paragraphs, headings, and pictures of page `i` of `book.spine`.

### Writing and normalizing EPUBs

The writer lives at a separate subpath, keeping parser-only bundles small:

```ts
import { parse } from '@abfcode/spine'
import { writeEpub, bookToSpec } from '@abfcode/spine/write'

const bytes = writeEpub({
  metadata: { title: 'My Book', language: 'en', authors: ['A. Writer'] },
  chapters: [
    { title: 'One', content: { text: 'First paragraph.\n\nSecond paragraph.' } },
  ],
})

// Change an existing book; its pages stay as they are, broken ones are repaired:
const spec = bookToSpec(parse(existingBytes))
spec.metadata.title = 'Better Title'
const edited = writeEpub(spec)
```

Output is deterministic by default. EPUB3+NCX, nav-only EPUB3, and EPUB2 are
supported; the generated conformance matrix passes epubcheck with warnings
treated as failures. See [the API reference](docs/API.md#writing-epubs).

### Text ingestion (.txt → EPUB)

Huge amounts of webnovel content circulate as giant `.txt` rips. The `/text`
subpath turns them into shelf-ready books — for a library app's import flow,
that means raw rips go straight onto the shelf:

```ts
import { textToEpub, textToBook } from '@abfcode/spine/text'

const epub = textToEpub(txtBytes, { metadata: { title: 'My Rip' } })
const book = textToBook(txtBytes) // or parse it in one step
```

Chapters are found from the book's own contents page and from headings
(`Chapter 1` / `CAPÍTULO IV` / `Глава 1` / CJK `第一章` / Markdown `#` / ALL-CAPS
conventions, titles between empty lines...), with a bias toward under-splitting: a
marker-less wall stays one chapter. Show the list first with `findChapters`, let people
fix it, and pass it back. Handles legacy encodings
(`gb18030`, `shift-jis`, ...), multi-file rips, Gutenberg boilerplate, and
poetry; output passes epubcheck warning-free. It is not a Markdown converter:
beyond headings, Markdown stays in the text as typed. Full options in
[the API reference](docs/API.md#text-ingestion).

### Kindle files (.mobi, .azw3 → EPUB)

```ts
import { kindleToBook, kindleToEpub } from '@abfcode/spine/kindle'

const book = kindleToBook(azw3Bytes) // the same Book that parse() gives
const epub = kindleToEpub(azw3Bytes)
```

Both formats of Kindle files without DRM: the older Mobipocket one and the newer KF8,
with text, structure, links, pictures, cover, contents list, metadata, and for KF8
stylesheets and fonts. Checked on 230 real files against calibre: every word it finds is
there. KFX is not supported. See
[the API reference](docs/API.md#kindle-files).

### Chapters (RAG / TTS / export)

```ts
for (const ch of book.iterChapters()) {
  ch.title // 'CHAPTER 1. Loomings.' — cut at TOC targets, so multi-chapter
  ch.text  // files and file-spanning chapters both come out right
  ch.start // { spineIndex, blockIndex } — map text back to structure
}
```

A chapter is an entry of the contents list, so a listed title page is one as well. Where entries are nested,
`{ maxDepth: 1 }` joins sections to their chapter.

### Chunks (for search and retrieval)

```ts
const chunks = book.chunks({ mode: 'size', maxChars: 2000, splitAtChapters: true })
// up to 2,000 characters each, with an id that no other book has, and start/end
// positions to get back to the content: book.blocksInRange(chunk.start, chunk.end)
```

### Reader rendering

```ts
const blocks = book.blocks(spineIndex)
// Inline texts carry their own separator spaces: concatenate directly.
// examples/render.ts turns blocks into elements; see the guide.
```

### Off the main thread

Blocks, chunks, and chapters are plain structured-clone-able objects, so
worker parsing is just:

```ts
// worker.ts
import { parse } from '@abfcode/spine'
onmessage = (e) => {
  const book = parse(e.data)
  postMessage({ toc: book.toc, chapters: book.chapters() })
}
```

### Error handling

```ts
import { isSpineError } from '@abfcode/spine'

try {
  const book = parse(bytes)
  const chapters = book.chapters()
  console.warn(book.warnings) // what was damaged; complete once all pages are read
} catch (e) {
  if (isSpineError(e, 'drm_encrypted')) console.error('This book is protected.')
  else throw e
}
```

The guide has [words for each code](docs/GUIDE.md#errors-in-plain-words).

## Performance

The fastest of many runs on one development machine (WSL2, Node 24.18), the release
of July 2026 and this one taking turns. Machine measurements, not guarantees:

| book | size | open: metadata and contents | read it all, in chunks | the same in 0.12.0 |
| --- | --- | --- | --- | --- |
| Alice in Wonderland | 135 KB | 0.08 ms | 3.1 ms | 6.6 ms |
| Frankenstein | 349 KB | 0.13 ms | 5.4 ms | 14.3 ms |
| Moby-Dick | 711 KB | 0.27 ms | 15.3 ms | 39.1 ms |
| Leaves of Grass (379 spine files) | 680 KB | 1.3 ms | 34.5 ms | 87.5 ms |
| War and Peace | 1.8 MB | 1.2 ms | 52.5 ms | 133 ms |
| Complete Works of Shakespeare | 2.8 MB | 2.5 ms | 197 ms | 387 ms |
| Synthetic web novel (3,000 chapters, 13,971,369 text chars) | 2.8 MB | 6.3 ms | 108 ms | 561 ms |

- `pnpm bench` times all of what an app does: also chapters, one page, writing,
  rewriting, text import, and Kindle files. The first run of a program is slower, until
  the engine has compiled the code.
- `pnpm bench:compare --against 0.27.0` compares with any published version, in turns, so
  that a busy computer does not matter. `pnpm verify:perf` fails when a task takes longer than
  [its limit](corpus/perf-reference.json), and `pnpm verify:scale` when twice the chapters take
  much more than twice the time.
- `pnpm bench:browser` runs in a module Worker inside real headless Chromium. Reading
  takes 1 to 1.4 times as long as in Node, which unpacks files with its own unzipper.
- `pnpm bench:others` runs four other EPUB libraries for Node on the same books. Spine opens a
  book three times as fast as the quickest of them, or more. Reading all pages takes about as long as
  the quickest on short books and half as long on a long one; the others give HTML, not blocks.

## Documentation

- [Guide](docs/GUIDE.md): a reader, bookmarks, search, changing a book, text files, and what to store,
  with code to copy
- [API reference](docs/API.md)
- [Roadmap](https://github.com/ABFCode/spine-ts/blob/main/ROADMAP.md)
- [Changelog](https://github.com/ABFCode/spine-ts/blob/main/CHANGELOG.md)

## Development

- Prerequisites: Node 24.15 or newer and the exact pnpm version pinned in
  `package.json`. Corepack and GitHub Actions both read that pin; run
  `pnpm run doctor` to verify Node, pnpm, the temporary directory, Java,
  Chromium, Bun, and Deno without installing anything.
- In WSL, Windows may leak `TEMP`/`TMP` paths into Node subprocesses. If
  Vitest or tsx cannot create a temporary directory or IPC socket, run with
  `TMPDIR=/tmp` (for example, `TMPDIR=/tmp pnpm test`).
- `pnpm test` — the fast suite (PR-blocking, < ~30s): unit, property laws,
  golden corpora, html5lib conformance, generative fuzz, hostile-input suite,
  API-surface snapshot, differential-vs-jsdom, i18n
- `pnpm typecheck` — type-check source, tests, and validation tooling; runs in
  CI alongside the build and fast suite.
- `UPDATE_GOLDEN=1 pnpm test` — regenerate golden snapshots after an
  intentional change (review the diff!)
- `pnpm bench` / `bench:compare` / `bench:browser` / `bench:others` — benchmarks (Node, against
  published versions, in a worker, against other libraries)
- `pnpm build` — emit `dist/` (ESM + `.d.ts`)

## Verification

Pull requests run the fast suite, independent six-book EPUB relationship
oracle, ReDoS audit, Node smoke, and packed-package consumer. Cross-runtime,
EPUBCheck, real-Chrome rendering, browser performance, and the complete
writer-fidelity corpus are manually dispatched for releases or relevant
changes. Every lane remains available locally, and heavier lanes have a
committed baseline:

| lane | command | what it guards |
| --- | --- | --- |
| Wild corpus | `pnpm verify:corpus` | 500 books parsed end-to-end; committed diffable per-book results |
| Writer fidelity | `pnpm verify:fidelity`, `pnpm verify:fidelity:corpus -- --epubcheck`, `pnpm verify:fidelity:render` | independent raw relationship graph, first- and second-pass preservation, external EPUBCheck, computed-style and pixel parity, and controls that must fail when a stylesheet is detached |
| Splitter oracle | `pnpm verify:splitter` | text-splitter precision/recall vs the same books' EPUB chapters |
| Chapter recovery | `pnpm verify:chapters` | chapters found in corpus books when their good contents list is hidden |
| Mutational fuzz | `pnpm verify:fuzz` | mutated EPUB bytes (zip surgery) must only ever throw typed errors (manual CI for releases or parser/zip changes) |
| ReDoS audit | `pnpm verify:redos` | every source regex checked for catastrophic backtracking (in CI) |
| Mutation testing | `pnpm verify:mutation` | StrykerJS grades the tests themselves; a ratcheted baseline |
| Performance / memory | `pnpm bench`, `pnpm bench:browser`, `pnpm verify:scale`, `pnpm verify:perf`, `pnpm verify:memory` | shipped-dist Node/Worker timings, linear scaling, book-ratio perf, no-leak / lazy-zip / heap envelopes |

Baselines for the corpus, splitter, mutation score, and perf/memory are
committed under `corpus/`, so a regression shows up as a reviewable diff.
`pnpm verify:release` runs the complete local release matrix; see the
[writer release checklist](https://github.com/ABFCode/spine-ts/blob/main/docs/write-release-checklist.md).

## Status & stability

0.x: breaking changes land at minor versions and are called out in the
[CHANGELOG](https://github.com/ABFCode/spine-ts/blob/main/CHANGELOG.md). The compatibility promise itself is written down
in the [stability contract](docs/API.md#stability-contract) — in short:
error codes, warning codes, the block model (including its JSON shape,
with unknown-kind tolerance for union growth), chapter coordinates, href
canonical form, and deterministic output are contract; message text and
cross-version parse output are not (key persisted parses to the exported
`VERSION`).

ESM-only, by design — every supported runtime speaks ESM natively. Type
declarations ship with the package.

## License

Apache-2.0
