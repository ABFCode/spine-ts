# @abfcode/spine

[![npm](https://img.shields.io/npm/v/%40abfcode%2Fspine)](https://www.npmjs.com/package/@abfcode/spine)
[![CI](https://github.com/ABFCode/spine-ts/actions/workflows/ci.yml/badge.svg)](https://github.com/ABFCode/spine-ts/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/%40abfcode%2Fspine)](LICENSE)

A fast EPUB toolkit for everything: parsing, writing, normalization, readers,
RAG pipelines, TTS, search indexing, and text export. One `parse()` call turns EPUB bytes into structured
content blocks, real chapters, a normalized TOC, metadata, text chunks, and
resolved anchors — and it's built to survive the full range of real-world
files, from pristine EPUB3 to broken OPF soup.

```sh
npm install @abfcode/spine
```

## Why this one

- **Runs anywhere, zero setup.** Node, browsers, Web Workers, Electron
  (renderer *and* main), Bun, Deno, edge runtimes. No DOM required — parsing
  runs on an in-tree streaming tokenizer that passes **2460/2460** applicable
  html5lib tokenizer conformance tests.
- **Fast, and it stays fast at scale.** Moby-Dick fully extracted in ~43ms;
  a 3,000-chapter / 14MB web novel in ~450ms, scaling linearly. Lazy zip
  decompression keeps metadata-only parses in the 0.1–4ms range and never
  inflates images you don't ask for. The numbers hold in the primary
  deployment environment, not just Node: `pnpm bench:browser` runs the same
  protocol in a module Worker in real headless Chromium, where heavy
  extraction lands at parity with Node (~0.85–1.3×, and chapter extraction
  is often *faster* in the browser — same V8, no DOM in the pipeline).
  Moby-Dick chapters: ~43ms in both.
- **One runtime dependency** (`fflate`, for DEFLATE). Everything else —
  tokenizer, entity decoding, zip directory, XML handling — is in-tree and
  purpose-built for ebooks.
- **Hard to break.** Malformed XML is recovered (with warnings), missing
  containers/spines/TOCs fall back to archive scanning and heading
  derivation, DRM is detected and reported as a typed error instead of
  garbage output, and a fuzz suite guarantees any input terminates cleanly.
- **Real chapters, not just files.** Chapter extraction cuts at TOC targets,
  so several chapters packed into one file and one chapter spanning several
  files both come out right — with resolved titles.
- **Reader-grade details.** Chapter/footnote semantics via `epub:type`
  (`noteref` links, `footnote` blocks for popup notes), `rtl` reading
  direction surfaced, image srcs and internal links pre-resolved to archive
  paths so `openResource()` just works.
- **Safe to render by construction.** The block model cannot smuggle
  `<script>`, `<style>`, or `<iframe>` into your renderer — there is no
  innerHTML anywhere in the pipeline.
- **Typed end to end.** TypeScript-first API, typed errors with stable
  `code`s, structured warnings for everything non-fatal, and a `VERSION`
  export for cache invalidation.
- **Verified eight ways.** 2,600+ tests: unit, html5lib conformance,
  deterministic fuzzing, a golden corpus of real books, differential testing
  against a browser-grade parser, 1,500 generated model round-trips, a
  3,000-chapter scale harness, and warning-free external epubcheck validation.

## Usage

```ts
import { parse } from '@abfcode/spine'

const book = parse(epubBytes) // Uint8Array

book.metadata.title           // 'Moby Dick; Or, The Whale'
book.toc                      // normalized table of contents
book.blocks(0)                // structured blocks for spine item 0
```

### Writing and normalizing EPUBs

The experimental writer lives at a separate subpath, keeping parser-only
bundles unchanged:

```ts
import { parse } from '@abfcode/spine'
import { writeEpub, bookToSpec } from '@abfcode/spine/write'

const bytes = writeEpub({
  metadata: { title: 'My Book', authors: ['A. Writer'] },
  chapters: [
    { title: 'One', content: { text: 'First paragraph.\n\nSecond paragraph.' } },
  ],
})

// Clean and rewrite an existing book:
const normalized = writeEpub(bookToSpec(parse(existingBytes)))
```

Output is deterministic by default. EPUB3+NCX, nav-only EPUB3, and EPUB2 are
supported; the generated conformance matrix passes epubcheck with warnings
treated as failures. The writer API remains experimental until 1.0. See
[the API reference](docs/API.md#writing-epubs-experimental-until-10).

### Text ingestion (.txt / .md → EPUB)

Huge amounts of webnovel content circulate as giant `.txt` rips. The `/text`
subpath turns them into shelf-ready books — for a library app's import flow,
that means raw rips go straight onto the shelf:

```ts
import { textToEpub, textToBook } from '@abfcode/spine/text'

const epub = textToEpub(txtBytes, { metadata: { title: 'My Rip' } })
const book = textToBook(txtBytes) // or parse it in one step
```

Chapters are detected by an ordered heuristic ruleset — `Chapter 1`,
`CHAPTER IV`, `Ch. 3`, `Chapter Twenty-Two`, markdown headings, CJK
`第一章`/`第十二回`, `Part`/`Prologue`/`Epilogue`, isolated numbers,
consistent ALL-CAPS lines — with isolation and consistency guards biased
toward under-splitting: a marker-less wall stays one chapter. Every cut is
observable through `onWarning` (rule name + line index), and an adversarial
golden corpus pins the decisions. BOM'd UTF-8/UTF-16 decodes in-tree; legacy
charsets (`gb18030`, `shift-jis`, ...) via `options.encoding`. Opt-in
Project Gutenberg boilerplate stripping, hard-break preservation for poetry,
multi-file rips as ordered parts. Ingested books pass epubcheck warning-free.
See [the API reference](docs/API.md#text-ingestion-experimental-until-10).

### Chapters (RAG / TTS / export)

```ts
for (const ch of book.iterChapters()) {
  ch.title // 'CHAPTER 1. Loomings.' — cut at TOC targets, so multi-chapter
  ch.text  // files and file-spanning chapters both come out right
  ch.start // { spineIndex, blockIndex } — map text back to structure
}
```

### Chunks (fixed-size text windows)

```ts
const chunks = book.chunks({ mode: 'size', maxChars: 2000 })
// each chunk: stable id, text, spineIndex, block range, anchors
```

### Reader rendering

```ts
const blocks = book.blocks(spineIndex)
// Inline texts carry their own separator spaces: concatenate directly.
// See docs/API.md for the full Block/Inline model and whitespace contract.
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
  console.warn(book.warnings) // non-fatal recoveries, if any
} catch (e) {
  if (isSpineError(e, 'drm_encrypted')) {
    // tell the user the book is DRM-protected
  }
}
```

## Performance

Full pipeline (parse + every block + fixed-size chunks), Node 24:

| book | size | time |
| --- | --- | --- |
| Alice in Wonderland | 135 KB | ~8 ms |
| Frankenstein | 349 KB | ~15 ms |
| Moby-Dick | 711 KB | ~43 ms |
| Leaves of Grass (379 spine files) | 680 KB | ~66 ms |
| War and Peace | 1.8 MB | ~135 ms |
| Complete Works of Shakespeare | 2.8 MB | ~313 ms |
| Synthetic web novel (3,000 chapters, ~14 MB text) | 3.1 MB | ~450 ms |

Metadata + TOC only: 0.1–4 ms even on the largest books. Scaling is linear
in book size — a 6,000-chapter novel takes ~2× the 3,000-chapter one. Run
`pnpm bench` to reproduce.

## Documentation

- [API reference](docs/API.md)
- [Roadmap](ROADMAP.md)
- [Changelog](CHANGELOG.md)

## Development

- `pnpm test` — vitest suite: unit, golden corpus, html5lib tokenizer
  conformance, fuzzing, and a differential test against a jsdom reference
- `UPDATE_GOLDEN=1 pnpm test` — regenerate golden snapshots after an
  intentional parser change (review the diff!)
- `pnpm bench` — corpus benchmarks
- `pnpm build` — emit `dist/` (ESM + `.d.ts`)

## Status

0.x: the API is still settling; breaking changes land at minor versions and
are called out in the [CHANGELOG](CHANGELOG.md).

ESM-only, by design — every supported runtime speaks ESM natively. Type
declarations ship with the package.

## License

Apache-2.0
