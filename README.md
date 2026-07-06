# @abfcode/spine

A fast, dependency-light EPUB parser. Structured content blocks, a normalized
TOC, metadata, chunking, chapters, and anchor resolution — built to survive
the full range of real-world EPUBs, from pristine EPUB3 to broken OPF soup.

- **One runtime dependency** (`fflate` for zip). Everything else is in-tree.
- **Robust by default**: malformed XML is sanitized and recovered, missing
  containers/spines/TOCs fall back to archive scanning and heading derivation,
  DRM is detected and reported with a typed error instead of garbage output.
- **Typed errors** with stable codes, structured warnings for everything
  non-fatal.
- Validated against a golden corpus of real books on every test run.

## Usage

```ts
import { parse } from '@abfcode/spine'

const book = parse(epubBytes) // Uint8Array

book.metadata.title           // 'Moby Dick; Or, The Whale'
book.toc                      // normalized table of contents
book.blocks(0)                // structured blocks for spine item 0
```

### Chapters (RAG / TTS / export)

```ts
for (const ch of book.iterChapters()) {
  console.log(ch.title) // 'CHAPTER 1. Loomings.' — cut at TOC targets,
  console.log(ch.text)  // so multi-chapter files and file-spanning
}                       // chapters both come out right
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

### Node

The parser currently uses the platform `DOMParser` (native in browsers and
Electron renderers). In Node, inject one first:

```ts
import { JSDOM } from 'jsdom'
globalThis.DOMParser = new JSDOM('').window.DOMParser
```

An in-tree streaming tokenizer that removes this requirement entirely (Node,
Web Workers, edge — zero setup) is on the roadmap.

## Documentation

- [API reference](docs/API.md)
- [Roadmap](ROADMAP.md)
- [Changelog](CHANGELOG.md)

## Development

- `pnpm test` — vitest suite (jsdom), including the golden corpus
- `UPDATE_GOLDEN=1 pnpm test` — regenerate golden snapshots after an
  intentional parser change (review the diff!)
- `pnpm build` — emit `dist/` (ESM + `.d.ts`)

## Status

0.x: the API is still settling; breaking changes land at minor versions and
are called out in the CHANGELOG.

## License

Apache-2.0
