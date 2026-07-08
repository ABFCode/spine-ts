# Plan: text ingestion (`@abfcode/spine/text`) — and the input-format architecture behind it

Status: IN PROGRESS (targets 0.9.0). Architecture decisions (round-trip for
reconstructive inputs; `Source`/`ArchiveLike` seam deferred to AZW3) were
confirmed by the owner 2026-07-07. This document specifies the first *input*
format beyond EPUB, and establishes the hub-and-spoke architecture that AZW3,
MOBI, and FB2 will later slot into. Execute phases in order; each phase ends
green (tests + CI) and is independently committable, with a review workflow
(/code-review) run at the end of every phase before commit.

---

## 0. Project context (read first)

Read `docs/PLAN-write-module.md` §0 first — every convention there
(dependency policy, runs-anywhere, no-AI-attribution, versioning, release
mechanics, WSL/UNC environment hazards, control-byte sweep) applies verbatim
here and is **not** repeated. The load-bearing ones for this work:

- **One dependency, forever.** `fflate` is the only runtime dep. Text
  ingestion is string processing — it must add **zero** dependencies. No
  markdown-AST library, no NLP library, no encoding library beyond what
  `src/zip.ts` already provides in-tree.
- **Runs anywhere.** No `window`/`document`/Node-only APIs in `src/`. Input
  is a `string` or `Uint8Array` the caller supplies; we never read files
  ourselves (that's the script/consumer's job, as in
  `scripts/text-dir-to-epub.mjs`).
- **Versioning.** `src/version.ts` must equal `package.json` version (a test
  enforces it). Ship this as **0.9.0**; update ROADMAP.md, CHANGELOG.md,
  docs/API.md.
- **Testing doctrine.** Every harness has a defined blind spot; every review
  finding becomes a permanent test; `pnpm test` stays under ~30s. This
  feature adds adversarial text fixtures to the golden corpus (§4).

### Why this format, and why first

Webnovel content circulates overwhelmingly as giant `.txt` rips. spine 0.8
already ships `scripts/text-dir-to-epub.mjs` as an *example*; this promotes
`text → Book`/`text → EPUB` to a **first-class, tested API** so Librium can
import raw txt directly onto the shelf. It is also the lowest-risk new format
(no binary container, no new decompressor) and the one whose value most
directly maps onto the actual use case. Per the roadmap ranking it is #1 of
the pull-driven items.

---

## 1. Architecture — the hub-and-spoke, and the two kinds of input

spine's leverage is the **block model as a hub**. Every *input* format is a
spoke that ultimately produces content in the `Block[]`/`Metadata`/`TOC`
model; every *output* format (today only `/write`) consumes it. Get a new
format to feed the hub and `chapters()`, `chunks()`, `blockToText`, TOC
normalization, and the writer all work for free.

There are two structurally different kinds of input, and they route
differently. **This distinction is the core architectural decision of this
plan.**

### Reconstructive inputs (text, and later FB2)

Formats with little or no inherent EPUB structure. We *invent* structure
(chapters, paragraphs, metadata) from flat content. The natural primary
artifact is therefore an **`EpubSpec`** — the exact input type `/write`
already consumes — because the whole point is to produce a shelf-ready EPUB.

```
text ──textToSpec──▶ EpubSpec ──writeEpub──▶ EPUB bytes ──parse──▶ Book
```

A `Book` is obtained by the writer→parser round-trip. **Decision record**
(2026-07, confirmed by the owner): this was weighed against constructing a
`Book` directly in memory — which is *cheap* (`Book` only uses
`archive.bytes/text/has`, `src/book.ts:108/121/274`; an `ArchiveLike`
interface extraction is ~20 minutes) — and the round-trip won on merits, not
on refactor avoidance:

- **Single source of truth.** The `EpubSpec` must be built regardless (the
  EPUB is the deliverable — Librium shelves the file). Direct construction
  would add a *second* derivation of the same structure for display, and the
  two can silently drift. Deriving the `Book` from the exact bytes we write
  makes display and stored file provably identical.
- **The round-trip is already the most-tested path in the repo** (model-based
  round-trip generator, epubcheck conformance, golden corpus). Ingestion
  inherits that fidelity for free.
- **Text has nothing to lose in the round-trip** — no pre-existing structure
  that serialization could damage. This is what makes the trade safe for
  reconstructive inputs and *wrong* for structural ones (below).

The serialize-then-reparse cost is paid once, at import time, on content the
user is explicitly ingesting — never on a hot path. Acceptable.

### Structural inputs (AZW3, MOBI — later, NOT this plan)

Formats that already carry EPUB-adjacent structure: real HTML content, a
spine, a TOC, and metadata inside a binary container (PalmDB). Flattening
these to text and re-emitting through the writer would **destroy** structure
the file already has. They want to parse their HTML directly into `Block[]`
and construct a `Book` from the recovered parts — which is exactly the
`Book`-from-parts seam we are deliberately *not* building yet.

**Decision: do not build the `Source`/`Book.fromParts` abstraction now.**
Name the seam, defer it until AZW3 forces it. Building it speculatively for a
format (text) that doesn't need it is over-engineering. When AZW3 lands, the
work is: introduce a `Source` interface abstracting what `Book` reads from
the archive, make the zip `Archive` its first implementation (pure refactor,
golden corpus proves no behavior change), then add a PalmDB-backed `Source`.
That refactor is a prerequisite line item in the eventual AZW3 plan, not
here. See §7.

### Packaging: per-format subpaths, not a mega `/read`

Each format is its own subpath export, mirroring how `/write` is isolated
from the parser:

- `@abfcode/spine/text` — this feature.
- `@abfcode/spine/azw3`, `@abfcode/spine/fb2` — later.
- EPUB stays the root `parse()` — it is the reference format, not a plugin.

Rationale: tree-shaking boundaries. Someone importing `/text` must not pull
AZW3's PalmDB reader, and vice versa. A single `/read` barrel would defeat
that. `/text` is tiny and dependency-free, so its bundle cost is near zero
for anyone who imports it, and exactly zero for anyone who doesn't.

- `src/read/text/` holds the implementation; `src/read/text/index.ts` is the
  entry. (Grouping under `src/read/` leaves room for `src/read/azw3/` etc.
  without a second top-level convention.)
- package.json `exports`: add
  `"./text": { "types": "./dist/text.d.ts", "import": "./dist/text.js" }`.
- tsup: add `text: 'src/read/text/index.ts'` to the `entry` map.
- `src/read/text/` may import parser/writer internals (types, `/write`
  model, util). The **parser must never import from `src/read/`**, and CI
  must assert `dist/index.js` size is unchanged by this feature (same
  tree-shaking guard the writer added).

### Planned files

- `src/read/text/index.ts` — public exports: `textToSpec`, `textToEpub`,
  `textToBook`, and the option/input types.
- `src/read/text/split.ts` — the chapter-splitting engine (the risky core;
  §3). Pure: `(lines) → segments`, fully unit-testable in isolation.
- `src/read/text/rules.ts` — the ordered, named heading-pattern ruleset and
  the built-in presets. Data, not logic.
- `src/read/text/paragraphs.ts` — body text → paragraph structure.
- `src/read/text/textToSpec.ts` — orchestration: input → `EpubSpec`.

---

## 2. Public API (design target)

```ts
import { textToSpec, textToEpub, textToBook } from '@abfcode/spine/text'
import type { EpubSpec } from '@abfcode/spine/write'
import type { Book } from '@abfcode/spine'

// One document, or an ordered list of named parts (the multi-file/dir case).
// Bytes are accepted directly — decoding webnovel rips IS the hard part and
// belongs in the library, not pushed onto every caller (§3.5).
type TextInput =
  | string | Uint8Array
  | { name: string; text?: string; bytes?: Uint8Array }[]

textToSpec(input: TextInput, opts?: TextIngestOptions): EpubSpec
textToEpub(input: TextInput, opts?: TextIngestOptions): Uint8Array // = writeEpub(textToSpec(…))
textToBook(input: TextInput, opts?: TextIngestOptions): Book        // = parse(textToEpub(…))

interface TextIngestOptions {
  /** Passed straight through to the resulting EpubSpec.metadata. title
   *  defaults to a derived value (first heading, or the sole part name). */
  metadata?: Partial<import('@abfcode/spine/write').WriteMetadata>

  /** How to cut chapters. Default: 'heuristic'. */
  chapters?:
    | 'heuristic'   // ordered ruleset over heading-like lines (§3)
    | 'headings'    // only explicit markers (markdown #, or a supplied regex)
    | 'blank-runs'  // split on runs of >= blankRunSize blank lines
    | 'per-part'    // one chapter per input part (multi-file mode)
    | 'none'        // single chapter, whole input
    | { match: RegExp } // caller-supplied break detector; match line → break

  /** For 'blank-runs'. Default 4. */
  blankRunSize?: number

  /** Override/extend the built-in heading ruleset (§3). */
  rules?: HeadingRule[]

  /** Strip Project Gutenberg / common boilerplate front/back matter.
   *  Default false — opt in, and it warns per removed span. */
  stripBoilerplate?: boolean

  /** Within a paragraph, single newlines become spaces (default) or <br>. */
  lineBreaks?: 'space' | 'preserve'

  /** Decode label for Uint8Array input. In-tree handles BOM + UTF-8/UTF-16
   *  with no option needed; name a legacy encoding here (e.g. 'gb18030',
   *  'shift-jis', 'windows-1251') to decode the CJK/Cyrillic long tail via
   *  the platform TextDecoder. */
  encoding?: string

  /** Escape valve: platforms without a TextDecoder for `encoding` (Hermes,
   *  some edge runtimes) or exotic charsets — caller supplies the decode.
   *  We ship NO code-point tables and NO charset guesser in the bundle. */
  decode?: (bytes: Uint8Array, encoding?: string) => string

  /** Observe every heuristic decision (chapter cut, boilerplate strip,
   *  fallback). Mirrors the writer's onWarning. */
  onWarning?: (warning: import('@abfcode/spine').Warning) => void

  /** Forwarded to writeEpub (target, deterministic, compressionLevel, …). */
  write?: import('@abfcode/spine/write').WriteOptions
}

interface HeadingRule {
  name: string      // e.g. 'chapter-arabic', 'cjk-chapter' — appears in warnings
  match: RegExp     // tested against a trimmed single line
  /** Extract the chapter title from the matched line. Default: the whole line. */
  title?: (line: string, m: RegExpMatchArray) => string
}
```

Design notes:

- **`textToSpec` is the primary artifact**; `textToEpub` and `textToBook` are
  one-liners over it (`writeEpub(spec)` and `parse(textToEpub(...))`). Exposing
  the spec lets a consumer edit metadata/covers before writing — exactly the
  Librium flow (merge server-side title/author/cover, then write).
- Chapter output maps onto `ChapterSpec`: the matched break line → `title`,
  the following body → `content: { text }` (or `{ xhtml }` if we ever need
  in-chapter headings; not v1). The writer already turns `\n\n` into
  paragraphs, so paragraph handling is mostly the writer's existing job —
  `paragraphs.ts` only normalizes newlines per `lineBreaks` before handing
  off.
- **Markdown is plain text — we do not half-parse it.** A correct markdown
  reader is a CommonMark-conformance-tested in-tree parser — its own format
  spoke (`@abfcode/spine/markdown`, the way html5lib backs the HTML
  tokenizer), not a flag on text ingestion. Shipping regex-markdown would be
  a *lying* parser, the opposite of the goal. So `.md` ingests as plain text;
  the only concession is that `#` lines may act as chapter-break **signals**
  in `'headings'`/ruleset mode — a structural heading cue, not markdown
  rendering. Real markdown is a future first-class format, done right or not
  at all.

---

## 3. The chapter-splitting heuristic (the sharp edge)

This is where the feature lives or dies, and where golden snapshots earn
their keep — heuristics drift silently. Make it an **explicit, ordered,
observable contract**, never magic.

### The contract

1. The input is normalized to lines (handle `\r\n`/`\r`/`\n`; strip a UTF-8
   BOM; do **not** trim content lines yet).
2. A line is a **chapter break** if, trimmed, it matches the first applicable
   rule in the ordered ruleset. First match wins; the rule's name is recorded.
3. Each break opens a new segment; the break line becomes the chapter title
   (via the rule's `title` fn, default = the line). Text before the first
   break is front-matter → its own untitled leading chapter (or dropped if
   `stripBoilerplate` classifies it).
4. **Every** break, fallback, and boilerplate removal emits a `Warning` via
   `onWarning`, with the rule name and line index. Ingestion is thus fully
   auditable and testable by asserting on warning streams.

### Built-in ruleset (ordered; all case-insensitive, tested against trimmed lines)

| name              | pattern (intent)                                             |
|-------------------|--------------------------------------------------------------|
| `md-heading`      | `^#{1,3}\s+\S` (markdown H1–H3)                               |
| `chapter-word`    | `^(chapter\|ch\.?)\s+(\d+\|[ivxlcdm]+)\b`                     |
| `part-word`       | `^(part\|book\|volume)\s+(\d+\|[ivxlcdm]+\|[a-z]+)\b`         |
| `front-back`      | `^(prologue\|epilogue\|introduction\|foreword\|afterword)\b` |
| `cjk-chapter`     | `^第[\d一二三四五六七八九十百千零]+[章回节節]`                |
| `numbered-only`   | `^\d{1,4}\.?$` (a bare number on its own line)               |
| `allcaps-short`   | line is ALL CAPS, ≤ 60 chars, ≥ 1 letter (weak; see below)   |

- `allcaps-short` is the **weakest** rule and the biggest false-positive risk
  (dedications, epigraphs, emphasis). Guard it: only fire when it is
  *consistent* across the document (e.g. ≥ 3 matches) or gate it behind an
  opt-in, and warn loudly. Prefer under-splitting to over-splitting — a
  reader tolerates a long chapter far better than a shredded one.
- Callers extend or replace the ruleset via `opts.rules`; `{ match }` mode
  bypasses it entirely.

### Fallbacks (each warns)

- **Zero breaks found** → single chapter spanning the whole input. Do **not**
  invent structure. (A 40k-line wall with no markers is one chapter.)
- **`per-part` / multi-file** → one chapter per part by default; still run
  the ruleset *within* a part if `chapters: 'heuristic'`, so a part that
  itself contains "Chapter 1..5" splits further.
- Scene breaks (`* * *`, `⁂`, `---`) are **not** chapter breaks — they stay
  inline (optionally an `hr` block later; not v1).

### Paragraphs

Blank-line runs separate paragraphs (delegated to the writer's `{ text }`
handling). Within a paragraph, `lineBreaks: 'space'` (default) joins wrapped
lines with a space; `'preserve'` keeps hard breaks. `<pre>`-style verbatim
blocks are out of scope for v1 (text has no reliable signal for them).

### 3.5 Encoding — decoding IS the hard part, so we own it

A webnovel-focused ingester that only speaks UTF-8 is not the golden god of
anything: the single largest `.txt` ecosystem is Chinese (GB18030/GBK),
followed by Japanese (Shift-JIS/EUC-JP), Korean (EUC-KR), and Russian
(Windows-1251). Pushing "decode the bytes first" onto every caller means we
punt the actual hard part. So `TextInput` accepts `Uint8Array`, and:

- **In-tree, everywhere, no option:** BOM sniffing + UTF-8 and UTF-16 LE/BE,
  reusing the decoders the parser already owns (`Archive.text` does exactly
  this today; `src/zip.ts` has the `decodeLatin1` fallback pattern). This is
  the runs-anywhere core and never depends on `TextDecoder`.
- **Legacy encodings via the platform, opt-in:** `opts.encoding: 'gb18030'`
  (etc.) decodes through the platform `TextDecoder`, which Node/Deno/Bun/
  browsers/workers all ship with ICU. We do **not** bundle CJK code-point
  tables in-tree — that would bloat the universal bundle by megabytes and is
  the one place "in-tree everything" is genuinely unreasonable.
- **Escape valve:** `opts.decode` lets a caller inject their own decoder for a
  platform whose `TextDecoder` lacks the encoding (Hermes) or a charset we
  don't name. Where a requested `encoding` can't be honored, throw a typed
  `SpineError` — never silently mojibake.
- **No charset guessing** (chardet-style byte sniffing) in the bundle. If a
  caller has no label and no BOM, that's a detection problem; it can live in
  an optional future helper, not the core ingester. Guessing is the kind of
  magic that fails silently — out of scope on purpose.

---

## 4. Golden corpus strategy (the real work is the fixtures)

The existing `test/golden.test.ts` is EPUB-shaped end to end: it globs
`test/fixtures/*.epub`, runs `parse(bytes)`, and snapshots a structural
summary. Text ingestion doesn't enter through `parse(epubBytes)`, so it needs
coverage that the current harness can't give as-is.

### Plumbing — lift `summarize()` to take a `Book`

`summarize(bytes)` calls `parse(bytes)` on its first line
(`test/golden.test.ts`). Refactor it to `summarize(book: Book)` and let each
caller supply the book. Then:

- EPUB golden (unchanged behavior): `summarize(parse(readFileSync(fixture)))`.
- **Text golden** (`test/text-golden.test.ts`): for each
  `test/fixtures-text/*.txt`, snapshot to `test/golden-text/<name>.json`,
  same `UPDATE_GOLDEN=1` flow.

**Two snapshot layers per text fixture** — because `textToBook` round-trips
through the writer *by design*, a book-level-only golden could not tell an
ingestion bug from a writer bug. So each golden JSON carries both:

1. **Spec layer** (pure ingestion, writer not involved): a summary of the
   `textToSpec` output — chapter count, titles, per-chapter text SHA1s, and
   the **warning stream** (rule names + line indices), pinning the splitting
   *decisions* themselves.
2. **Book layer** (end-to-end): `summarize(textToBook(bytes))` — the same
   structural summary the EPUB golden uses (TOC, block kinds, text hashes),
   proving the full ingest→write→parse pipeline.

A diff in layer 1 is an ingestion regression; a diff in layer 2 *only* is a
writer/parser regression surfaced through ingestion. Either way the corpus
localizes the fault. A `text → writeEpub` epubcheck pass in the conformance
job additionally proves ingested books are valid EPUBs.

### Fixtures — the adversary (this is the week of work, not the afternoon)

A clean `chapter-01.txt … chapter-99.txt` proves nothing. Collect/author
genuinely nasty fixtures, one per failure mode, each with a short README note
on what it exercises:

- `Chapter 1` vs `CHAPTER I` (roman) vs `Ch. 1` vs bare `1.`
- CJK `第一章` / `第十二回`
- Project Gutenberg header + license footer around the real text
  (`stripBoilerplate` on and off)
- A 40k-line single-wall novel with **no** chapter markers (must → 1 chapter)
- ALL-CAPS dedication/epigraph that must **not** trigger `allcaps-short`
- Mixed line endings (`\r\n` + `\r`), a leading BOM
- Multi-file/dir input where filenames sort naturally but content also has
  in-file `Chapter` markers
- A `.md` with `#`/`##` headings (headings mode) and inline `*emphasis*`
  (which stays literal in v1)
- Wrapped-at-72-columns prose (paragraph rejoining) vs one-line-per-paragraph

Warning-stream assertions accompany the structural snapshot for the
heuristic-sensitive fixtures, so the *decisions* are pinned, not just the
output.

---

## 5. Phases (each independently shippable, in order)

### Phase 1 — module skeleton + input normalization + trivial path
`src/read/text/` with `textToSpec` handling only `chapters: 'none'` and
`'per-part'` (no heuristic yet): input → `ChapterSpec[]` → `EpubSpec`.
Includes input normalization: `Uint8Array` → string via in-tree BOM +
UTF-8/UTF-16 decoding and the `encoding`/`decode` path (§3.5), and line
normalization (`\r\n`/`\r`, BOM strip). Wire the `/text` subpath export, tsup
entry, and the CI bundle-size guard on `dist/index.js`. `textToEpub`/`textToBook` one-liners. Green with a couple of
unit tests.

### Phase 2 — the splitting engine
`split.ts` + `rules.ts`: the ordered ruleset, `chapters: 'heuristic'`,
`'headings'`, `'blank-runs'` (+ `blankRunSize`), and `{ match }`, title
extraction, per-decision warnings. Unit
tests per rule, including the `allcaps-short` guard and the false-positive
fixtures at the unit level. This is the bulk of the logic and the review
surface.

### Phase 3 — paragraphs, multi-file, boilerplate
`paragraphs.ts` (`lineBreaks`), in-part re-splitting for multi-file input,
and opt-in `stripBoilerplate` (Gutenberg header/footer detection), each
warning. Fold the real API back into `scripts/text-dir-to-epub.mjs` so the
example calls `textToEpub` instead of hand-building the spec — the script
becomes a thin CLI over the library (and a runtime smoke).

### Phase 4 — golden corpus
Lift `summarize()` to take a `Book`; add `test/text-golden.test.ts`,
`test/fixtures-text/`, `test/golden-text/`, and the adversarial fixture set
(§4). Add a `text → writeEpub → epubcheck` case to the conformance job. This
phase is fixture-collection-heavy; budget for it.

### Phase 5 — runtimes + docs + release
Extend `scripts/smoke.mjs` to exercise `/text` under Node+Bun+Deno. Write the
docs/API.md `/text` section and a README subsection (Librium import framed as
the motivating example). CHANGELOG, bump `src/version.ts` + package.json to
**0.9.0**, update ROADMAP.md (mark the text-ingestion item, move it out of
"do later"). Tag per the release convention in the write plan §0.

### Explicitly OUT of scope (decided; do not wander)
- Markdown AST / inline rendering (`*em*`, links) — literal in v1; real
  markdown is its own future conformance-tested format, not a flag here.
- In-tree code-point tables for legacy encodings and charset *guessing*
  (chardet-style). We decode BOM + UTF-8/UTF-16 in-tree and delegate named
  legacy charsets to the platform `TextDecoder` via `opts.encoding` (§3.5);
  we ship no encoding tables and no auto-detector in the universal bundle.
- `<pre>`/verbatim detection, poetry/verse layout.
- Auto-covers, auto-TOC beyond chapter titles.
- The `Book`-from-parts / `Source` refactor — that's AZW3's prerequisite, §7.

---

## 6. Definition of done
- `textToSpec` / `textToEpub` / `textToBook` exported from `/text`; parser
  bundle unchanged (CI-asserted); zero new dependencies.
- Heuristic ruleset ordered, documented, caller-extensible; every decision
  observable via `onWarning`.
- Text golden corpus green, adversarial fixtures covering each §4 failure
  mode; ingested books pass epubcheck.
- Node+Bun+Deno smoke covers `/text`; `pnpm test` still < ~30s.
- docs/API.md, README, CHANGELOG, ROADMAP, version all updated; shipped 0.9.0.

---

## 7. The later formats (plan-level only — pull-driven, in rank order)

Not scheduled; captured so the architecture above is honored when they land.

- **AZW3 (KF8)** — the next real target. EPUB-adjacent (HTML5/CSS in a PalmDB
  container), so the block pipeline reuses. **Structural** input → must build
  the `Book`-from-parts seam: introduce a `Source` interface abstracting what
  `Book` reads from the archive (`src/book.ts` currently hard-depends on
  `Archive`), make the zip `Archive` its first implementation (pure refactor;
  the EPUB golden corpus proves zero behavior change), then add a
  PalmDB/KF8-backed `Source`. Subpath `@abfcode/spine/azw3`. The container/
  index layer is the work; the content pipeline is reuse.
- **Classic MOBI** — older Mobipocket HTML subset, more quirks, shrinking
  relevance. Do it only as a byproduct of the AZW3 PalmDB container work,
  same subpath family.
- **FB2** — single semantic XML, no zip, maps almost 1:1 onto the block
  model. **Reconstructive-ish** but structured: likely its own direct
  XML→blocks path emitting a `Book` via the same `Source` seam AZW3
  introduces. Genuinely small once that seam exists; lowest demand outside
  Russian-language circles. An afternoon, if ever pulled.

---

## 8. Parallel small track (independent of the above): browser benchmark

Not part of text ingestion, but the one "do now" item worth landing on the
road to 1.0. The README leads with "runs anywhere / workers" yet every
performance number is Node-derived (Moby-Dick ~43ms, 3k-chapter ~450ms). Add
a small **in-browser/worker** bench (parse a fixture in a headless-Chromium
worker; report parse + metadata-only timings) so the headline perf claims
match the primary deployment environment. Keep it out of the ~30s unit budget
(separate `pnpm bench:browser`); wire it as an optional CI job. Low effort,
protects a trust-critical claim. The `package.json` exports paper cut
(`"./package.json": "./package.json"`) is already fixed.
