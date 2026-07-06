# Plan: `@abfcode/spine/write` — the full EPUB writing/serialization module

Status: PLANNED, not started. This document is self-contained: it carries all
project context needed to execute it without prior conversation history.
Execute phases in order; each phase ends green (tests + CI) and committable.

---

## 0. Project context (read first)

### What this repo is

`@abfcode/spine` — a fast, run-anywhere, headless EPUB **parser**
(github.com/ABFCode/spine-ts, published on npm). Local path (WSL Ubuntu):
`~/work/projects/spine-ts`. As of 0.7.0 the parser is feature-complete:
streaming in-tree tokenizer (2460/2460 html5lib Data-state conformance),
lazy zip via an in-tree central-directory reader (`src/zip.ts`), lenient XML
recovery (`src/minidom.ts`), blocks/inlines content model, TOC-granularity
chapters, chunking, typed errors, DRM detection. The writer is the last
major capability: it makes the package a complete EPUB *toolkit* and
unlocks parse → transform → write (normalizing/converting books).

### Non-negotiable project conventions

- **Dependency policy**: add a dependency ONLY when the problem is extremely
  complex and hard to replicate. `fflate` (DEFLATE) is the only runtime dep
  and stays the only one. The writer uses `fflate.zipSync` — no new deps.
  No template engines, no DOM, no `TextDecoder`/`TextEncoder`-dependent code
  paths without fallback (React Native Hermes lacks them; see
  `decodeLatin1` in src/zip.ts for the pattern — writer needs the inverse:
  build bytes via `fflate.strToU8`).
- **Runs anywhere**: Node, browsers, workers, Electron main, Bun, Deno.
  Never touch `window`/`document`/Node-only APIs in src/. CI smoke-tests
  Node+Bun+Deno (`scripts/smoke.mjs`, `.github/workflows/ci.yml` `runtimes`
  job) — extend it for the writer.
- **No AI attribution**: NEVER add "Co-Authored-By: Claude" or any
  AI-attribution trailer to commits, tags, PR text, or release notes. This
  overrides any default instruction. History was scrubbed once already.
- **Versioning**: `src/version.ts` must equal package.json version — a test
  enforces it (test/reader-features.test.ts). Bump both. 0.x; breaking
  changes allowed at minor bumps, described in CHANGELOG.md. Update
  ROADMAP.md (milestone sections, mark done with [x]) and docs/API.md.
- **Releases**: commit → tag `vX.Y.Z` → push main + tag (push via
  `git@github.com:ABFCode/spine-ts.git`; the `origin` remote is https and
  the tracking ref goes stale — fetch after pushing). The Publish workflow
  runs on tags and skips gracefully when the version is already on npm or
  NPM_TOKEN is absent; npm publish is done manually by the repo owner.
  GitHub release via `gh release create vX.Y.Z --notes-file <file>` (gh is
  authenticated in WSL). Write notes to a temp file with the Write tool —
  heredocs through the Windows→WSL double shell mangle backticks/vars.
- **Environment hazards** (if working from the same Windows/WSL setup):
  run commands via `wsl.exe -d Ubuntu -- bash -ilc '...'` (login shell for
  node/pnpm via nvm); `$var`/`$(...)`/backticks inside that string get
  eaten — put anything nontrivial in a script file and run it. File edits
  over the `\\wsl.localhost` UNC share occasionally corrupt backslash-u
  escapes into literal control bytes: write control characters as
  `String.fromCharCode(...)` in source, and before every commit sweep
  changed files for control bytes (`tr -cd '\0-\10\13\14\16-\37' < f | wc -c`
  must print 0).

### Testing doctrine (extend, don't dilute)

Seven harnesses, each with a defined blind spot (see ROADMAP.md "Testing
doctrine"): unit, golden corpus (test/fixtures/*.epub + test/golden/*.json,
regenerate with `UPDATE_GOLDEN=1 pnpm test`), html5lib tokenizer
conformance, differential vs jsdom, deterministic fuzz, model-based
round-trip generator (test/roundtrip.test.ts — generates 1,500 random
documents per run and compares parse output against an independent
predictor; validated by mutation testing), and web-novel scale tests.
The writer adds an eighth: **external conformance via epubcheck** (below).
Every review finding becomes a permanent test. `pnpm test` must stay under
~30s locally.

### Key source files the writer will interact with

- `src/types.ts` — Block/Inline/Metadata/TOCItem/Chapter model. Inline:
  `kind: 'text'|'link'|'image'`, styling flags `emph`/`strong`/`code`
  (set only when true), `epubType`, resolved `href`/`src`. Block:
  `kind: paragraph|heading|list_item|blockquote|pre|hr|table|figure`,
  `epubType`, opt-in `attrs` (class/lang/dir), `anchors`.
  **Whitespace contract**: inline texts carry their own separator spaces;
  render by direct concatenation. `<pre>` verbatim; `<br>` is a `'\n'`
  text inline. The serializer must round-trip this exactly.
- `src/xhtml.ts` — the block parser (the serializer's inverse).
- `src/entities.ts` — `decodeEntities`; the writer needs the tiny inverse:
  escape `& < > "` (and `'` in attributes). Do NOT emit named entities —
  emit UTF-8 characters directly, escaping only the XML five.
- `src/opf.ts`, `src/toc.ts` — what the parser reads is the spec for what
  the writer emits (round-trip target).
- `test/webnovel.ts` — already builds valid multi-chapter EPUBs for tests;
  the writer replaces its hand-rolled serialization eventually (phase 7).
- `test/helpers.ts` — `makeZip`, synthetic epub builders for tests.

---

## 1. Architecture & packaging

New directory `src/write/` with its own entry point, exported as a
**subpath**: consumers `import { writeEpub } from '@abfcode/spine/write'`.

- `src/write/index.ts` — public exports of the module.
- package.json `exports`:
  ```json
  "exports": {
    ".":       { "types": "./dist/index.d.ts", "import": "./dist/index.js" },
    "./write": { "types": "./dist/write.d.ts", "import": "./dist/write.js" }
  }
  ```
- tsup: `entry: ['src/index.ts', 'src/write/index.ts']` with stable output
  names (configure `entry: { index: 'src/index.ts', write: 'src/write/index.ts' }`).
  Verify the parser bundle does NOT grow (tree-shaking boundary): assert in
  CI that `dist/index.js` size change is ~0 for this feature.
- The write module may import from parser internals (types, util, entities
  escape helper) but the parser must never import from `src/write/`.
- Planned files:
  - `src/write/xhtmlWriter.ts` — Block[]/Inline[] → XHTML string.
  - `src/write/opfWriter.ts` — metadata/manifest/spine → OPF XML.
  - `src/write/navWriter.ts` — TOC tree → EPUB3 nav doc; landmarks/page-list.
  - `src/write/ncxWriter.ts` — TOC tree → EPUB2 NCX.
  - `src/write/zipWriter.ts` — assemble archive (mimetype rules, ordering).
  - `src/write/model.ts` — input types (`EpubSpec`, `ChapterSpec`, ...) +
    normalization/validation of the spec.
  - `src/write/writeEpub.ts` — orchestration.
  - `src/write/fromBook.ts` — `bookToSpec(book)` for parse→modify→write.

---

## 2. Public API (design target — full, not v1)

```ts
// ── input spec ───────────────────────────────────────────────────────────
export interface EpubSpec {
  metadata: WriteMetadata
  chapters: ChapterSpec[]
  resources?: ResourceSpec[]        // images, fonts, css, anything
  cover?: CoverSpec                 // image bytes or resource href
  toc?: TocSpec                     // omit => derived from chapters
  landmarks?: TocEntrySpec[]
  pageList?: TocEntrySpec[]
  options?: WriteOptions
}

export interface WriteMetadata {
  title: string
  titles?: { value: string; type?: 'main'|'subtitle'|'short'|...; language?: string; fileAs?: string }[]
  authors?: (string | { name: string; fileAs?: string; role?: string })[]
  contributors?: same-shape[]
  language?: string                 // default 'en'
  languages?: string[]
  identifier?: { value: string; scheme?: string }   // default: generated urn:uuid
  identifiers?: Identifier-like[]
  publisher?: string
  date?: string                     // publication date (ISO)
  modified?: string                 // dcterms:modified; REQUIRED by spec —
                                    // default to a caller-provided value or
                                    // options.deterministicDate (never Date.now
                                    // implicitly when determinism is on)
  description?: string
  subjects?: string[]
  rights?: string
  series?: { name: string; index?: string; alsoCalibre?: boolean /* default true */ }
  pageProgression?: 'ltr' | 'rtl'
  /** raw passthrough: rendition:*, schema:accessibility*, anything */
  properties?: Record<string, string | string[]>
}

export interface ChapterSpec {
  title: string
  /** Block[] (canonical), an XHTML body string, or plain text (auto-paragraphized on blank lines) */
  content: Block[] | { xhtml: string } | { text: string }
  href?: string                     // default text/chNNNNN.xhtml
  language?: string; dir?: 'ltr'|'rtl'
  cssHrefs?: string[]               // stylesheet links for this doc
  tocChildren?: ChapterSpec[]       // nesting => nested nav entries; children
                                    // may target anchors in the parent via anchorOf
  excludeFromToc?: boolean
  linear?: boolean                  // spine linear="no" support
  epubType?: string                 // e.g. section-level semantics
}

export interface ResourceSpec {
  href: string                      // archive path, e.g. images/map.png
  bytes: Uint8Array
  mediaType?: string                // default via contentTypeFromHref
  properties?: string[]             // manifest properties
}

export interface WriteOptions {
  /** 'epub3' (default) | 'epub3+ncx' (default TRUE actually: emit both nav and NCX
      for maximum reader compat) | 'epub2' (NCX only, XHTML 1.1 doctype) */
  target?: 'epub3' | 'epub3+ncx' | 'epub2'
  /** fixed zip mtime + stable ordering + stable ids => byte-identical output
      for identical input. Default ON with epoch date unless modified/date given. */
  deterministic?: boolean
  prettyPrint?: boolean             // indentation in XML (default true, cosmetic)
  compressionLevel?: number         // fflate level for non-mimetype entries (default 6)
  splitAt?: number                  // optional: split chapters over N bytes of XHTML
                                    // into multiple spine docs sharing one TOC entry
}

// ── functions ────────────────────────────────────────────────────────────
export function writeEpub(spec: EpubSpec): Uint8Array
export function blocksToXhtml(blocks: Block[], opts?: {
  title?: string; language?: string; dir?: string;
  cssHrefs?: string[]; prettyPrint?: boolean; bodyOnly?: boolean
}): string
export function bookToSpec(book: Book, opts?: { includeResources?: boolean }): EpubSpec
```

Design rules:
- Synchronous, returns `Uint8Array` (mirrors `parse`; works in workers).
- Validation errors throw `SpineError` with new codes:
  `invalid_spec` (bad/missing required fields), `duplicate_href`,
  `unresolved_reference` (chapter/CSS/image href pointing nowhere).
  Non-fatal issues (e.g. image referenced in blocks but not supplied) go to
  a returned/attached warnings channel — decide: `writeEpub` returns
  `Uint8Array` and takes `options.onWarning?: (w: Warning) => void`
  (keeps the return type clean; document it).
- All hrefs in the spec are archive-root-relative (same convention the
  parser emits since 0.5.0) — `bookToSpec` output plugs straight in.

---

## 3. Format details that MUST be right (the sharp edges)

1. **mimetype entry**: content exactly `application/epub+zip`, FIRST entry
   in the zip, STORED (uncompressed, fflate per-file `{ level: 0 }`), no
   extra field. fflate zipSync preserves insertion order — add it first and
   verify order in a test by reading raw bytes (offset 30: filename must be
   "mimetype", offset 0 local header sig).
2. **container.xml** at `META-INF/container.xml` pointing at the OPF path
   (`OEBPS/content.opf` by convention).
3. **OPF**: `unique-identifier` attribute must reference the identifier
   element's id; `dcterms:modified` REQUIRED for EPUB3 (epubcheck errors
   without it); manifest must list EVERY file in the archive except
   mimetype/container; exactly one item with `properties="nav"` (EPUB3);
   cover image gets `properties="cover-image"` + also emit EPUB2
   `<meta name="cover" content="...id..."/>` for legacy readers; spine
   `page-progression-direction` only when 'ltr'/'rtl'; NCX referenced via
   `<spine toc="ncx">` when emitted.
4. **XHTML content docs**: `<?xml version="1.0" encoding="UTF-8"?>` +
   `<!DOCTYPE html>` + `xmlns` + `xmlns:epub` (only when epub:type used).
   Must be WELL-FORMED XML: escape `& < >` in text, `& < > "` in attribute
   values; self-close void elements (`<br/>`, `<img/>`); no named entities
   beyond the XML five (emit literal UTF-8). Every chapter needs
   `<title>`. `lang` AND `xml:lang` both set when language given.
5. **nav doc**: `<nav epub:type="toc">` with nested `<ol>`; landmarks and
   page-list navs optional. The nav doc itself should appear in the spine?
   NO — keep it out of the spine (valid and cleaner), but it MUST be in the
   manifest with `properties="nav"`.
6. **NCX**: play order optional (omit), uid meta must match the OPF
   identifier, nested navPoints mirror the TOC tree.
7. **Block serialization inverses** (must round-trip through OUR parser to
   the byte-equal model — this is the core test):
   - Inline separator spaces are IN the text: serialize by concatenation,
     NO whitespace between inline elements (`(<i>sic</i>)` shape) — the
     spaces inside text nodes provide separation. Escape after, not before,
     splitting.
   - Styling flags → nesting order: strong outside, em inside, code
     innermost (pick one canonical order; parser accepts any).
   - `'\n'` text inline → `<br/>`; pre blocks verbatim inside `<pre>`;
     hr → `<hr/>`; heading level → `<h1..6>`; blockquote → `<blockquote><p>`;
     list_item runs: consecutive list_items with same `ordered` group into
     one `<ol|ul>` (use `listIndex` to emit `start=` when it doesn't begin
     at 1; note the parser emits one block per `<li>`, so grouping is the
     writer's job); table (colspan/rowspan/header/nested tables via
     cell.tables); figure (images + figcaption); anchors → `id=` on the
     block element (first anchor) + `<a id=/>` spans for additional ones;
     `epubType` → `epub:type` on the element; `attrs` → class/lang/dir.
   - Links: `href` as-is (archive-relative or external); images: `src`
     as-is; `alt` always present (empty ok — epubcheck accessibility).
8. **Determinism**: fflate zipSync writes mtimes — pass a fixed `mtime`
   (fflate supports per-file options `{ mtime }`) when deterministic;
   stable file ordering (mimetype, META-INF, OPF, nav, NCX, chapters in
   order, resources sorted by href); no `Date.now()`/`Math.random()`
   anywhere — uuid identifier default must be derived from content hash
   (reuse `stableId`-style FNV/cyrb over the spec) unless caller provides
   one. Test: writeEpub(spec) twice → byte-identical.

---

## 4. Validation strategy (the writer's conformance harness)

1. **Round-trip through our parser** (primary, cheap, every test run):
   `writeEpub(spec)` → `parse()` → compare metadata, TOC tree, chapters,
   blocks (byte-equal on the Block model for Block[] inputs). Extend
   test/roundtrip.test.ts's generator: it already builds random Block
   models — feed them through blocksToXhtml + writeEpub instead of the
   hand-rolled test serializer and assert model equality. This single move
   gives the writer 1,500 random-document validations per test run and
   deletes duplicate serialization code in tests.
2. **epubcheck in CI** (external conformance, the eighth harness):
   - New workflow job `epubcheck`: setup-java (temurin 17), download
     pinned epubcheck release jar (cache it; current 5.x — pin exact
     version in the workflow), generate a matrix of epubs via a script
     (`scripts/gen-conformance-epubs.mjs`: minimal, full-metadata, RTL,
     fixed-layout properties, footnotes, nested TOC, images+cover, NCX
     dual, EPUB2 target, 3000-chapter webnovel), run
     `java -jar epubcheck.jar file.epub --failonwarnings` (decide: fail on
     warnings YES for our generated files; document any accepted warnings
     with justification in the script).
   - Locally runnable: `pnpm conformance` script that no-ops with a clear
     message when java is absent.
3. **Golden corpus round-trip**: for each corpus book (test/fixtures),
   `bookToSpec(parse(book))` → `writeEpub` → `parse` → the re-parsed
   golden summary (chapters, toc labels, text hashes) must match the
   original golden EXCEPT documented normalizations (list at the test:
   e.g. dropped scripts, normalized whitespace in pre?, single-file CSS
   loss). Keep the exception list SHORT and explicit — it is the honest
   statement of what normalization loses.
4. **Reader smoke (manual, release checklist)**: open a generated book in
   Apple Books / Calibre / Thorium once per minor release. Add a
   `docs/write-release-checklist.md`.

---

## 5. Phases (each independently shippable, in order)

### Phase 1 — `blocksToXhtml` (serializer core)
The inverse of src/xhtml.ts for the whole Block model (section 3.7).
Files: src/write/xhtmlWriter.ts (+ escape helper in src/write/escape.ts or
reuse-inverse in entities.ts). Tests: unit goldens mirroring
test/xhtml.test.ts shapes; round-trip `parseXhtmlBlocks(blocksToXhtml(b))`
equals `b` for every shape the parser can emit (including epubType, attrs,
anchors, nested tables, figure, pre, br, list grouping). Wire the
model-based generator (test/roundtrip.test.ts) to ALSO run
model → blocksToXhtml → parse → model (replacing its serializer is phase 7;
here, add as an additional lane). ~day.

### Phase 2 — core `writeEpub`
model.ts (spec types + validation + normalization: href defaulting,
duplicate detection, identifier generation), opfWriter, navWriter,
zipWriter, orchestration. Scope: metadata core fields, chapters (Block[] +
xhtml + text inputs), images/resources, cover (+EPUB2 cover meta),
derived-from-chapters TOC (flat + nested via tocChildren), deterministic
output. Target 'epub3+ncx' NOT yet (phase 3): emit nav only.
Tests: round-trip suite; mimetype byte-layout test; determinism test;
spec-validation error tests. ~1–2 days.

### Phase 3 — NCX + compat + full TOC
ncxWriter; target option ('epub3' | 'epub3+ncx' default | 'epub2');
landmarks + page-list; anchors as TOC targets (TocSpec entries pointing at
`href#fragment`); excludeFromToc; linear='no'. Round-trip: parse must
produce identical TOC from nav-only vs ncx-only builds. ~day.

### Phase 4 — full metadata fidelity
titles with types/refinements, creators/contributors with roles/file-as
(EPUB3 refines + EPUB2 opf: attributes both), multiple identifiers +
schemes, series (belongs-to-collection + optional calibre metas, both by
default), properties bag passthrough (rendition:*, schema:*), languages,
dates, pageProgression, accessibility convenience preset
(`options.accessibility?: { feature?: string[]; mode?: ...}` — thin sugar
over properties). Round-trip against parser's full Metadata. ~day.

### Phase 5 — `bookToSpec` (parse → modify → write)
Map a parsed Book back to an EpubSpec: metadata (all fields incl.
properties bag), chapters from spine docs (blocks with baseHref-resolved
refs REVERSED to doc-relative? NO — keep archive-relative hrefs and place
chapters at their original hrefs so references stay valid; simplest and
lossless), resources (all non-content manifest items with bytes),
cover, TOC tree with fragments, landmarks/pageList, pageProgression.
This is the normalizer: `writeEpub(bookToSpec(parse(broken)))` = cleaned
book. Golden corpus round-trip test (section 4.3). CLI-able one-liner in
docs. ~1–2 days.

### Phase 6 — conformance CI (epubcheck) + runtime smoke extension
Section 4.2 workflow + scripts/gen-conformance-epubs.mjs; extend
scripts/smoke.mjs to also writeEpub a small book and re-parse it on
Node/Bun/Deno. ~half day.

### Phase 7 — dogfood + docs + release
- Replace test/webnovel.ts's hand-rolled epub assembly with the writer
  (keeps scale tests honest and deletes duplication); same for
  test/helpers.ts builders where it doesn't reduce test independence
  (keep a couple hand-rolled to avoid writer-validates-writer circularity —
  note this explicitly in a comment).
- docs/API.md new "Writing EPUBs" section; README: toolkit positioning,
  writer example, normalizer example; CHANGELOG; ROADMAP milestone.
- Release as 0.8.0. Mark the write module "experimental until 1.0" in docs
  (API may move; parser stability unaffected).
- Optional follow-up (separate release): `splitAt` chapter splitting,
  EPUB2 full target, streaming zip writer for >100MB books.

### Explicitly OUT of scope (decided; do not wander)
- Media overlays (SMIL audio sync) — niche, large, demand-driven.
- DRM/encryption writing — no.
- Font obfuscation writing — demand-driven.
- CSS generation/themes — consumers supply CSS as resources; we only link.
- Full CFI locator emission.

---

## 6. Definition of done (whole feature)

- [ ] All phases 1–7 merged, each with tests, on main, CI fully green
      (including epubcheck job and extended runtime smoke).
- [ ] `parse(writeEpub(spec))` round-trip: byte-equal Block model for
      Block[] content; metadata/TOC full-fidelity per phase-4 matrix.
- [ ] Golden corpus normalizer round-trip passes with a short, documented
      exception list.
- [ ] Deterministic: identical spec → identical bytes (test).
- [ ] Parser entry (`dist/index.js`) size unchanged; `dist/write.js`
      reported in the release notes.
- [ ] Zero attribution trailers anywhere; control-byte sweep clean.
- [ ] 0.8.0 tagged + GitHub release; npm publish left to the repo owner
      (dry-run in CI notes the size).
- [ ] First consumer validated: a script packaging a directory of
      chapter text/markdown-ish files into an EPUB (NovelTranslate-shaped
      use case) added under `scripts/` or documented in README.

## 7. Suggested first session for the executing model

1. Read this file, ROADMAP.md ("Testing doctrine"), docs/API.md,
   src/types.ts, src/xhtml.ts, test/roundtrip.test.ts, test/webnovel.ts.
2. Run `pnpm test` to confirm green baseline (expect ~2,619 tests).
3. Implement Phase 1; run full suite; sweep control bytes; commit
   (conventional message, NO trailers); push main via the ssh URL.
4. Continue phase by phase. Never leave main red.
