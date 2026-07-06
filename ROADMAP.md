# Roadmap

`@abfcode/spine` aims to be a one-stop, high-performance EPUB parser for any
JavaScript environment and any use case — readers, RAG pipelines, TTS, text
export, indexing. It started as a TypeScript port of [Spine](https://github.com/ABFCode/Spine)
(Go) but is now fully decoupled: the Go implementation is historical reference
only, and improvements land here first without parity constraints.

Versioning: we stay 0.x deliberately until real third-party usage has shaped
the API. Breaking changes are allowed at minor bumps and called out in the
CHANGELOG.

Dependency policy: performance is the brand (the original was written in Go
for exactly this reason). We add a dependency only when the problem is
extremely complex and difficult to replicate — `fflate` (DEFLATE) qualifies;
nothing else currently does. Everything else, including the HTML/XML
tokenizer, is owned in-tree.

## Milestone 0 — fold into 0.1.1 (unpublished)

- [ ] Fix text-extraction space injection: `blockToText`/`inlinesToText`
      concatenate inline texts directly instead of appending a space after
      every inline (`(<i>sic</i>)` must extract as `(sic)`, not `( sic )`).
      Inline texts have carried their own separator spaces since the 0.1.1
      whitespace fix; the space injection is now both wrong and redundant.
      Affects chunk text, table cells, figure captions, and heading-derived
      TOC labels. Golden tests alongside.
- [ ] Publish 0.1.1 (requires interactive `npm login`).

## Milestone 1 — correctness & robustness (0.2.0)

- [ ] Detect `parsererror` documents in `parseXml` — DOMParser never throws,
      so malformed OPF/NCX currently yields silently-empty results with no
      warning. Detect, warn, retry leniently via HTML parsing, and make
      `ErrMalformedOPF` reachable.
- [ ] Wrap zip-layer errors: garbage input throws `ErrInvalidZip` /
      `ErrEmptyInput` instead of a raw fflate exception. Consider typed
      error subclasses (`instanceof SpineError`).
- [ ] Replace the 32-bit `stableId` FNV hash with a 53-bit+ hash (e.g.
      cyrb53). Collisions are a ~1%-per-large-book event today and silently
      break anchor/chunk identity. Breaking for persisted ids.
- [ ] Fix `chunks(opts)` returning the cached result regardless of options —
      key the cache on options or split the API.
- [ ] UTF-16/BOM detection in `Archive.text` (currently UTF-8 only).
- [ ] DRM detection: spot `META-INF/encryption.xml` and fail with a clear
      typed error/warning instead of producing garbage.

## Milestone 2 — test & release infrastructure

- [ ] Build our own golden fixture corpus: diverse real books (EPUB2/NCX,
      EPUB3/nav, image-heavy, pre/poetry, malformed OPF, no-container,
      multi-rootfile) with expected-output snapshots checked into the repo
      and diffed in CI.
- [ ] Unit tests for the untested surface: OPF refinements/collections/
      series, NCX parsing, nav landmarks/page-list, all four fallback paths,
      path utilities, both chunking modes, anchor resolution.
- [ ] CI (GitHub Actions): build + test on push/PR; publish-on-tag with
      `--provenance`.
- [ ] Housekeeping: LICENSE file (Apache-2.0 requires shipping the text),
      CHANGELOG.md, `repository`/`keywords`/`bugs`/`homepage` in
      package.json.

## Milestone 3 — general-purpose API surface (0.3.0)

- [ ] Expose `TextOptions` publicly (`preserveLineBreaks`, `headingMarkers`,
      `includeListMarkers`, ...) — currently hard-coded to one consumer's
      defaults in chunk.ts.
- [ ] Add a Chapters API (`chapters()` / `forEachChapter()` with title
      resolution from TOC label → first heading → filename) — the natural
      entry point for RAG/TTS/export consumers who don't want blocks.
- [ ] Structured-content completeness: `colspan`/`rowspan` on table cells,
      nested-table support, image inlines inside links keeping their href.
- [ ] Docs: API reference plus recipes (browser, Node, workers, RAG
      chunking, text export).

## Milestone 4 — performance & environment independence

- [ ] Own streaming HTML/XML tokenizer replacing `DOMParser` — decision
      final: no adapter detour, no tokenizer dependency. Unlocks zero-setup
      Node, Web Workers, Electron main, Bun/Deno/edge, and React Native,
      and lets browser consumers parse off the main thread. The xhtml/toc
      state machines already consume start/text/end events, so only the
      event source changes.
      Safety plan (what makes this as safe as adopting a library):
      - Pass the html5lib-tests tokenizer conformance suite (the shared
        corpus browsers and parser libraries test against).
      - Differential-test against DOMParser output across the full fixture
        corpus before the release that switches over.
      - XML mode (namespaces, CDATA, PIs) for container/OPF/NCX.
      - Named-entity table as a curated data module (full HTML set is
        ~2,200 entries; ship the ebook-relevant subset, fall back to
        numeric references).
- [ ] Lazy zip decompression: stop eagerly inflating every entry (including
      all images) at parse time; decompress on first access.
- [ ] Benchmarks: parse/chunk throughput and peak memory on the fixture
      corpus, tracked in CI, published in the README.

## Known limitations (accepted for now)

- Nested tables lose inner content (single `currentTable`); fix scheduled
  with Milestone 3 structured-content work.
- `linear="no"` spine items are kept in reading order with the flag set;
  consumers decide how to treat them.
