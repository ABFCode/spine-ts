# @abfcode/spine

An in-browser EPUB parser — a TypeScript port of [Spine](https://github.com/ABFCode/Spine) (Go).

Runs on `fflate` + the platform `DOMParser` (native in browsers; provide one via
`globalThis.DOMParser` in Node, e.g. from `jsdom`). Produces structured content
blocks, a normalized TOC, metadata, chunks, and anchor resolution — validated
exact/near-exact against the Go implementation on a corpus of real books.

## Usage

```ts
import { parse } from '@abfcode/spine'

const book = parse(epubBytes) // epubBytes: Uint8Array
book.metadata.title
book.toc            // normalized table of contents
book.blocks(0)      // structured blocks for spine item 0
book.chunks({ mode: 'size', maxChars: 2000 })
book.resolveAnchor('OEBPS/ch1.xhtml#frag')
```

In Node, set a DOMParser first:

```ts
import { JSDOM } from 'jsdom'
globalThis.DOMParser = new JSDOM('').window.DOMParser
```

## Scripts

- `npm run build` — emit `dist/` (JS + `.d.ts`)
- `npm test` — run the vitest suite (jsdom)

## Status

Extracted from the Librium reader. API may still change before 1.0.

## License

Apache-2.0
