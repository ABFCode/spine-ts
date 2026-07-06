# @abfcode/spine

A fast, dependency-light EPUB parser. Structured content blocks, a normalized
TOC, metadata, chunking, chapters, and anchor resolution — built to survive
the full range of real-world EPUBs, from pristine EPUB3 to broken OPF soup.

- **Runs anywhere, zero setup**: Node, browsers, Web Workers, Electron
  (renderer *and* main), Bun/Deno/edge. No DOM required — parsing runs on an
  in-tree streaming tokenizer that passes 2460/2460 applicable html5lib
  tokenizer conformance tests.
- **One runtime dependency** (`fflate` for zip). Everything else is in-tree.
- **Fast**: full text extraction of Moby-Dick in ~43ms; lazy zip
  decompression means metadata-only parses stay sub-millisecond and images
  are never inflated unless you ask for them.
- **Robust by default**: malformed XML is recovered (with warnings), missing
  containers/spines/TOCs fall back to archive scanning and heading derivation,
  DRM is detected and reported with a typed error instead of garbage output.
- **Typed errors** with stable codes, structured warnings for everything
  non-fatal.
- Validated against a golden corpus of real books on every test run, plus a
  differential test against a DOMParser reference.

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

### Performance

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
`pnpm bench` for the full suite.

## Documentation

- [API reference](docs/API.md)
- [Roadmap](ROADMAP.md)
- [Changelog](CHANGELOG.md)

## Development

- `pnpm test` — vitest suite: unit, golden corpus, html5lib tokenizer
  conformance, and a differential test against a jsdom DOMParser reference
- `UPDATE_GOLDEN=1 pnpm test` — regenerate golden snapshots after an
  intentional parser change (review the diff!)
- `pnpm bench` — corpus benchmarks
- `pnpm build` — emit `dist/` (ESM + `.d.ts`)

## Status

0.x: the API is still settling; breaking changes land at minor versions and
are called out in the CHANGELOG.

## License

Apache-2.0
