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

## Milestone 0 — DONE (landed in 0.2.0; 0.1.1 shipped without it)

- [x] Fix text-extraction space injection: `blockToText`/`inlinesToText`
      concatenate inline texts directly instead of appending a space after
      every inline (`(<i>sic</i>)` must extract as `(sic)`, not `( sic )`).
      Affects chunk text, table cells, figure captions, and heading-derived
      TOC labels. Golden tests alongside.
- [x] Publish 0.1.1.

## Milestone 1 — correctness & robustness (0.2.0) — DONE

- [x] Detect `parsererror` documents — sanitization retry (raw ampersands,
      HTML-only entities, control chars) for container/OPF/NCX with
      warnings; structurally broken files degrade to fallbacks.
- [x] Wrap zip-layer errors: `empty_input` / `invalid_zip` via typed
      `SpineError` with stable `code` + `isSpineError`.
- [x] Replace the 32-bit `stableId` FNV hash with 53-bit cyrb53.
      Breaking for persisted ids.
- [x] Fix `chunks(opts)` stale cache — cached per options.
- [x] UTF-16 LE/BE + UTF-8 BOM detection in `Archive.text`.
- [x] DRM detection: `drm_encrypted` for encrypted spine docs, warning for
      non-spine resources, font obfuscation recognized and ignored.

## Milestone 2 — test & release infrastructure — DONE

- [x] Golden fixture corpus: alice, frankenstein, leaves-of-grass,
      moby-dick with structural/text-hash snapshots diffed in CI
      (`UPDATE_GOLDEN=1 pnpm test` to regenerate). Grow with edge-case
      books over time.
- [x] Unit tests: OPF refinements/collections/series, NCX + EPUB3 nav
      (landmarks/page-list), fallback paths, path utilities, chunking
      modes, anchor resolution — 102 tests total.
- [x] CI (GitHub Actions): build + test on pull requests; the full matrix for releases. npm publishing is a
      manual repository-owner step after the release gates are green.
- [x] Housekeeping: LICENSE, CHANGELOG.md, package.json
      repository/keywords/bugs/homepage.

## Milestone 3 — general-purpose API surface (0.3.0) — DONE

- [x] Public `TextOptions` via `ChunkingOptions.text` / `ChapterOptions.text`;
      `blockToText`/`blocksToText`/`resolveTextOptions` exported.
- [x] Chapters API: `chapters()` + lazy `iterChapters()`, TOC-granularity
      cutting (multi-chapter files, file-spanning chapters) with automatic
      spine fallback; `maxDepth`, `titleSource`, `titleFallback` options.
- [x] Structured-content completeness: `colspan`/`rowspan`, nested tables
      attach to their cell (`cell.tables`), images in links keep the href.
- [x] Docs: `docs/API.md` reference + rewritten README with recipes.

## Milestone 4 — performance & environment independence (0.4.0) — DONE

- [x] Own streaming HTML/XML tokenizer replacing `DOMParser`: zero-setup
      Node, Web Workers, Electron main, Bun/Deno/edge. Safety plan
      executed: 2460/2460 applicable html5lib tokenizer tests pass (strict
      comparison incl. doctype quirks), differential test vs a DOMParser
      reference over the whole corpus, golden output byte-identical
      through the swap. Curated HTML4/EPUB entity set + numeric refs with
      C1 remap; lenient minidom for container/OPF/NCX/encryption.
- [x] Lazy zip decompression: central-directory index up front, inflate on
      first access. Metadata-only parses: 0.1–2.3ms on the corpus.
- [x] Benchmarks: `pnpm bench` over the corpus; 5–7.6× faster than the
      DOMParser engine in Node (Moby-Dick 224ms → 43ms full pipeline);
      numbers published in the README.

## Milestone 5 — reader-grade polish (0.5.0) — DONE

- [x] Resolve image srcs + internal link hrefs to archive-relative paths at
      parse time (`openResource(inline.src)` just works).
- [x] `VERSION` export for consumer cache invalidation.
- [x] Drop all `TextDecoder` usage (Hermes/React Native portability).
- [x] `book.pageProgression` from page-progression-direction.
- [x] `epub:type` passthrough on blocks and links (footnote/noteref).

## Testing doctrine

Eight harnesses, each with a defined blind spot the others cover: unit tests
(hand-picked cases), golden corpus (real books), html5lib conformance
(tokenizer spec), differential vs DOMParser (event-source equivalence),
deterministic fuzzing (termination on garbage), the model-based round-trip
generator (semantic correctness on 1,500 machine-generated shapes), web-novel
scale tests (3,000 documents), and external epubcheck conformance for generated
EPUB2/EPUB3 books. Every review finding becomes a permanent shape test; every
recovery path asserts its warning.

## Milestone 6 — metadata completeness + verified runtimes (0.6.0) — DONE

- [x] `metadata.properties` bag (rendition:* fixed-layout,
      schema:accessibility*, everything unmapped).
- [x] calibre:series / calibre:series_index fallback.
- [x] `blockAttributes` opt-in (class/lang/dir on blocks).
- [x] Bun + Deno + Node dist smoke tests in CI.

## Milestone 7 — pre-1.0 API regrets pass (0.7.0) — DONE

- [x] Inline model: structural `kind` + orthogonal styling flags
      (emph/strong/code) — nested styling composes.
- [x] resolveAnchor computes chunks on demand; anchors/TOC targets bind to
      the first computation (deterministic).
- [x] maxChars optional; createBlockParser unexported; dead error
      sentinels removed.

Remaining 1.0 gates (not code): Librium living on the current API, a
settling period with outside users, and one release cycle where no
breaking change is wanted.

## Milestone 8 — write/serialize module (`@abfcode/spine/write`) — DONE

- [x] `blocksToXhtml` serializer for the complete parser-canonical model.
- [x] Deterministic `writeEpub` orchestration and archive validation.
- [x] EPUB3 nav, NCX compatibility, and a conforming EPUB2 target.
- [x] Refined/repeated metadata, collections, accessibility, and fixed layout.
- [x] `bookToSpec` parse-modify-write normalizer with corpus round-trips.
- [x] Warning-free epubcheck CI plus Node/Bun/Deno writer smoke.
- [x] Writer-powered scale fixture, docs, consumer example, and 0.8.0 metadata.

Full execution record: [docs/PLAN-write-module.md](docs/PLAN-write-module.md).

## Milestone 9 — text ingestion (`@abfcode/spine/text`) — 0.9.0

- [x] `textToSpec`/`textToEpub`/`textToBook` subpath; parser bundle unchanged
      (metafile-backed CI boundary guard).
- [x] Input normalization: string/bytes/named parts; in-tree BOM + UTF-8 and
      UTF-16 (incl. explicit labels, no TextDecoder); legacy charsets via
      platform TextDecoder behind `encoding`, `decode` escape valve.
- [x] Ordered, frozen, caller-extensible heading ruleset with isolation and
      document-consistency guards; heuristic/headings/blank-runs/per-part/
      none/{match} modes; every decision observable via `onWarning`.
- [x] Break lines re-emitted as real heading blocks (md levels preserved)
      through a `textToParagraphBlocks` shared with the writer.
- [x] `lineBreaks: 'preserve'` (poetry), opt-in Project Gutenberg stripping,
      authored-H1 book-title derivation.
- [x] Two-layer golden corpus (spec decisions + end-to-end book) over an
      adversarial fixture set; text-ingested books in the epubcheck matrix;
      Node/Bun/Deno smoke.

Full execution record: [docs/PLAN-text-ingestion.md](docs/PLAN-text-ingestion.md).
Later input formats (AZW3/KF8 via the `Source` seam, MOBI as its byproduct,
FB2) stay pull-driven — see the plan's §7 for the architecture they must honor.

## Milestone 10 — reproducible performance and evidence (0.12.0) — DONE

- [x] Pin one pnpm toolchain and Node support floor; add a read-only doctor and
      CI typecheck covering validation tooling.
- [x] Unify every 3,000-chapter workload behind one versioned ~14MB fixture
      with an exact content hash.
- [x] Measure the shipped distribution in Node and a real Chrome module Worker;
      emit machine-readable samples and publish honest machine-scoped numbers.
- [x] Add a failing linear-scale regression gate while preserving parser bundle
      and memory/lazy-inflation envelopes.
- [x] Expand the wild corpus to 64 public-domain books and make splitter-oracle
      alignment/order/CJK evidence directly tested and reviewable.

Full execution record: [docs/PLAN-review-improvements.md](docs/PLAN-review-improvements.md).
Phases 1-2 and the first Phase 3 evidence pass. Production splitter quality and
preview ergonomics continue after this release.

## Milestone 11 — correctness review (0.16.0) — DONE

- [x] Whole-library review by area; every finding reproduced before fixing and
      kept as a test.
- [x] An independent text oracle: parsed text compared line by line with a DOM
      reading that shares no code with the parser.
- [x] Rewriting repairs sloppy sources instead of throwing; identity, landmarks,
      and page lists survive.
- [x] Inflation cap enforced while inflating; returned bytes owned by the caller.

## Milestone 12 — API cleanup and complete rewriting (0.17.0) — DONE

- [x] Chunks share chapter coordinates, have ids unique across books, and hold
      `maxChars` as a true limit in characters.
- [x] Links resolve on their own, without chunking the book first.
- [x] Every option optional; error codes and exports that could not be relied on
      removed.
- [x] Rewriting keeps the rest of Dublin Core, package links, read-aloud timings,
      remote media, EPUB2 guides, page lists, and dates, and nested lists.

## Milestone 13 — chapter detection in plain text (0.18.0) — DONE

- [x] Chapters found from the book's own contents page and from headings judged
      with the whole book in view, measured on random books kept aside.
- [x] `findChapters`: a chapter list to preview, edit, and pass back.

## Milestone 14 — books from other sources (0.19.0) — DONE

- [x] 435 test books beside Gutenberg's first 65, including comics, right-to-left,
      vertical, fixed-layout, InDesign, and scanned books; a sweep over 3,498 more.
- [x] Rewriting keeps every sound page as it is, checked by looks in Chromium and
      by content in calibre and Foliate's engine.

## Milestone 15 — an API to keep (0.20.0) — DONE

- [x] The API cleaned up for 1.0, by [plan](docs/PLAN-api-1.0.md): one name for each
      thing, options apart from the spec, no setting that silently does nothing.
- [x] About 100 bugs found by repeated reviews and fixed; hostile files bounded.
- [x] Chapters found in books whose contents list is of no use, and in serials.
- [x] Said clearly that text import is not a Markdown converter.

## Milestone 16 — chapters without the word "chapter" (0.21.0) — DONE

- [x] Titles that only the empty lines around them show, in any language, measured on
      random books kept aside.
- [x] Chapters in some forty more languages, believed only in a book that counts them.

## Milestone 17 — Kindle files (0.22.0) — DONE

- [x] Mobipocket and KF8 files read as the same `Book` as an EPUB, compared with calibre's
      reading of 230 real files.
- [x] 4,100 EPUBs that no test had used read and rewritten: no crash, no lost text.
- [x] More chapters found and named in text, scored on random books kept aside.
- [x] Bug hunts on the newest code, by the [plan after 0.21.0](docs/PLAN-2027-H1.md), until
      a review found only small faults.

## Milestone 18 — real reading apps, and a guide (0.23.0) — DONE

By the [plan after 0.22.0](docs/PLAN-2027-readers.md):

- [x] 2,078 books, before and after, in KOReader, foliate-js, and epub.js.
- [x] A guide with tested examples, from what four developers without the source ran into.
- [x] Text import as fast as in 0.21.0, and the longest functions of the writer in steps.

## Milestone 19 — fast again, and kept so (0.24.0) — DONE

- [x] Measured ten releases: since 0.12.0 opening had become 44% slower and reading 25%, a
      little with each release, and no check had noticed.
- [x] Every task compared with published releases, in turns, with a limit for each.
- [x] Reading in less than half the time of any release before, with identical results.

## Milestone 20 — what the tests did not notice (0.25.0) — DONE

- [x] 26,000 small mistakes in the source, and 360 real books read with each that no test noticed:
      922 changed a book. Each has a test, or a reason why not.
- [x] Some 28 small faults fixed that the new tests brought to light.

## Milestone 21 — rewriting in 38% of the time, and no dependencies (0.26.0) — DONE

- [x] Profiled 70 real books instead of the test books alone, which spend their time elsewhere.
- [x] Files that did not change go into the new book as they were packed.
- [x] An unzipper and a packer of its own, in place of the last dependency.
- [x] Three reviews by two reviewers. What is taken over from the source is unpacked and compared first.

## Milestone 22 — what newcomers ran into (0.27.0) — DONE

- [x] Twelve apps built from the docs alone, by developers new to Spine: what stopped them is fixed or explained.
- [x] A rewritten book says what the damaged one lost.
- [x] Text import in 84% of the time.

## Milestone 23 — the API for 1.0 (0.28.0) — DONE

- [x] A [new API](docs/PLAN-api-2.md): a book of chapters, places exact to the letter, bookmarks that last, HTML, search, passages, and drafts
      that change a book and keep its links right. The old one is out.
- [x] Tried by developers new to Spine in several rounds, reviewed five times, and run on 1,428 real books.
- [x] Tests on Node 24 and 26.

## Milestone 24 — what the first app ran into, and calls that repeat (0.29.0) — DONE

- [x] Details that a book says more than once can be seen and removed; books with missing parts say so when they are opened.
- [x] Every public call timed, first and again: moved bookmarks, repeated searches, links that jump about, and pictures take a small part of the time.

## Milestone 25 — faster reading and editing (0.30.0) — DONE

- [x] Repeated lookups on a rendered page, highlights across paragraphs, and searches within a span take less time.
- [x] Carrying chapter corrections to a revised text and editing books with many chapters or files are faster. See the [measurements](docs/PERFORMANCE.md).

## Milestone 26 — chapters that the contents list leaves out (0.31.0) — DONE

- [x] Long entries of a contents list, and books cut into files by size, are searched for titles that count. Compared on 6,400 books, and every one that changed looked at.

## Next (unscheduled, demand-driven)

- [ ] 1.0, once apps have used the API of 0.28 through 0.31 for a while without needing a break.
- [ ] Execute the [post-0.12 product quality, performance, and 1.0 evidence
      plan](docs/PLAN-post-0.12.md): release verification and consumer dogfood.
- [ ] Optional full HTML5 entity table as a separate opt-in module.
- [ ] Streaming/incremental parse API for very large single documents.
- [ ] Font deobfuscation (IDPF/Adobe), CFI locators, media overlays —
      when a consumer needs them.

## Known limitations (accepted for now)

- `linear="no"` spine items are kept in reading order with the flag set;
  consumers decide how to treat them.
