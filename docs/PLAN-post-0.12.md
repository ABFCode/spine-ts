# Plan: post-0.12 product quality, performance, and 1.0 evidence

Status: PLANNED (2026-07-11). This is the active plan after 0.12.0. The
completed tooling and benchmark work remains recorded in
`docs/PLAN-review-improvements.md`; this document owns the unfinished work.

The objective is not to add features for their own sake. It is to preserve
spine's strongest properties while closing the remaining evidence and product
gaps:

1. keep the parser and writer fast, deterministic, portable, and boring;
2. make plain-text chapter reconstruction materially safer and more useful;
3. prove advertised format/reader behavior beyond Gutenberg-shaped books;
4. turn performance and release checks into repeatable policy;
5. gather enough consumer evidence for an informed 1.0 decision.

This plan does not authorize a 1.0 release. The owner makes that decision
after the final evidence review.

---

## 0. Core principles and constraints

These are acceptance constraints, not preferences to trade away quietly.

1. **Performance is the brand.** The in-tree streaming tokenizer, lazy zip
   inflation, low metadata latency, approximately linear scale behavior, and
   real Worker performance are product properties. Measure shipped `dist/`,
   not transformed source or a stand-in workload.
2. **Correctness beats apparent coverage.** A missed text chapter is visible
   and recoverable; destructive over-splitting silently damages a book. Default
   automation remains precision-biased. Ambiguous evidence belongs in preview.
3. **One runtime dependency remains the default.** Add another only when the
   problem is genuinely impractical to own and the measured size/runtime cost
   is justified. A spike does not authorize adoption.
4. **Runs anywhere means tested artifacts.** Node, browsers/module Workers,
   Electron, Bun, Deno, and minimal ES2022 runtimes remain supported. Parser-
   only consumers must not load writer, ingestion, corpus, or benchmark code.
5. **Public shapes are deliberate.** Review declaration goldens for every API
   change. Preserve warning/error contracts, deterministic identifiers,
   chapter-coordinate tiling, href canonicalization, and byte ownership.
6. **Evidence must be independent.** Production code cannot be its only
   oracle. Use specifications, paired editions, alternate production
   pipelines, invariants, real readers, or consumer applications.
7. **The fast loop stays fast.** `pnpm test` remains comfortably below 30
   seconds on the normal development machine. Heavy corpus, mutation, reader,
   and performance work stays in explicit `verify:*` or benchmark commands.
8. **Every confirmed review finding persists.** Land a regression test,
   fixture, invariant, or documented non-goal with the fix.
9. **Claims name their evidence.** Performance, format, and compatibility
   claims identify the command, fixture/hash, runtime, and relevant limits.
10. **Releases are manual and gated.** There is no automated npm publisher.
    The owner publishes only after the reviewed commit/tag and all required
    gates are green. No AI attribution or co-author trailers appear in project
    artifacts.

## 1. Current baseline and risk register

### Verified 0.12 baseline

- 2,841 tests pass with one expected no-`dist/` conditional skip.
- The tokenizer passes 2,460/2,460 applicable html5lib cases and the full
  corpus differential against DOMParser.
- The 64-book public-domain corpus has zero structural violations or drift.
- Fourteen generated EPUB2/EPUB3/text artifacts pass epubcheck 5.1.0 with
  warnings fatal.
- Packed `.`, `/write`, and `/text` imports work in Node 22/24, Bun, and Deno;
  the parser runs in a real Chrome 149 module Worker.
- Parser bundle, ReDoS, mutational fuzz, memory/leak, lazy-inflation, and scale
  envelopes are green.
- The canonical workload contains 3,000 chapters, 13,971,369 authored text
  characters, 2,902,552 EPUB bytes, and SHA-256
  `51bf67c72747e2c20e261cd220c0b28fdb17b7ac68a15220a063cd7666933699`.
- Current reference medians: Moby-Dick full extraction 40.1ms; canonical scale
  book 480.5ms in Node; Chrome Worker heavy extraction 1.03-1.57x Node.
- The graded text-splitter oracle is 53.0% precision / 38.6% recall over 53 of
  64 paired books. The values are noisy evidence, not parser accuracy.

### Remaining risks

| Risk | Impact | Current evidence | Required response |
| --- | --- | --- | --- |
| Default TXT splitting misses or invents structure | High for ingestion users | 53.0% precision / 38.6% recall; classified failures | Phases A-B |
| Ambiguous books cannot be safely auto-split | High if hidden | *Walden*, *Ulysses*, plays, title-case sections | Preview/edit artifact in Phase B |
| `.md` may still be interpreted as Markdown support | Medium trust risk | Literal text by design | Phase C terminology audit and decision |
| Corpus overrepresents Gutenberg conventions | Medium-high evidence risk | One dominant upstream pipeline | Phase D second pipeline and format matrix |
| Reader behavior exceeds what epubcheck proves | Medium product risk | Limited reader observations | Phase D real-reader matrix |
| Performance numbers can drift with tooling/hardware | High brand risk | Reproducible workload, no trend program | Phase E ratio-based tracking |
| Browser benchmark is informational | Medium portability/perf risk | Current real Worker run is green | Phase E blocking compatibility smoke |
| Heavy release checks are manual and easy to omit | Medium release risk | Documented commands, no aggregator | Phase F release verifier/checklist |
| New ingestion diagnostics could retain unbounded data | Medium memory risk | Not implemented | Phase B scale/memory acceptance |
| 1.0 confidence still depends on real consumers | High decision risk | Librium evidence exists but needs refresh | Phase G dogfood and freeze review |

The parser and writer have no known release-blocking defect. The plan protects
them against regression; it does not schedule a novelty rewrite.

---

## 2. Execution and review protocol

Execute phases in order unless a phase explicitly says it may run in parallel.
Each phase ends in a reviewable commit-sized state and records findings in this
document before it is called complete.

### Required review angles

1. Contract and semver surface.
2. Correctness, loss, ordering, and deterministic output.
3. False positives and false negatives on adversarial/real inputs.
4. Independent evidence quality and oracle limitations.
5. Time complexity, allocation, retained memory, lazy work, and bundle graph.
6. Node/Worker/Bun/Deno/minimal-runtime portability.
7. Packed-package consumer ergonomics.
8. Documentation and benchmark claim truth.

### Standard automated gate

```sh
pnpm build
pnpm typecheck
pnpm test
node scripts/check-parser-size.mjs
pnpm verify:redos
node scripts/smoke.mjs
pnpm conformance
pnpm verify:corpus
pnpm verify:splitter
pnpm verify:perf
pnpm verify:memory
pnpm verify:scale
pnpm bench
npm pack --dry-run
```

Also run the built smoke script under Bun and Deno, run
`pnpm bench:browser` in a real Chromium module Worker, and install the packed
tarball in a clean consumer. Output-affecting writer or ingestion changes must
be opened in a real reader/application; self-reparse and epubcheck are not
substitutes for reader behavior.

### Release rule

Do not tag from a dirty or prebuilt-only checkout. Verify the exact commit from
a clean checkout, confirm CI for that commit, create the tag/GitHub release,
then let the owner run `npm publish --provenance --access public`. Never move a
published npm version; use a patch release if a post-publication correction is
needed.

---

## Phase A — finish the splitter evidence foundation

Status: COMPLETE (2026-07-11). The classified oracle, real-book evidence
fixtures, Portuguese pair, rejection/delta reporting, and public `/text` rerun
are implemented. Production splitting behavior and public declarations are
unchanged.

**Goal:** make the oracle actionable enough that production rules are not
tuned against noise.

### Work

1. Add reduced public-domain fixtures preserving document-level context for:
   - `ACT` headings surrounded by speaker names;
   - French `CHAPITRE` plus the `part d'une` false positive;
   - French `LIVRE` / roman-dash sequences;
   - Spanish `Capítulo` plus ALL-CAPS front matter;
   - duplicated TOC and body chapter sequences;
   - unmarked title-case sections that must remain preview-only.
2. Extend `verify:splitter` to report:
   - per-book deltas;
   - per-rule fired/matched contribution;
   - candidate rejections and consistency-guard reasons;
   - graded, ungraded, edition-mismatch, and intrinsic-evidence categories.
3. Curate a classified ground-truth subset separate from the noisy aggregate.
   Record why every excluded or partially graded book is excluded.
4. Add at least one more non-English Latin-script pair and verify the existing
   CJK ordinal evidence without treating flat EPUBs as title ground truth.
5. Re-run the public `/text` before-state conversions and save concise chapter
   and warning summaries for Phase B comparison.

### Acceptance

- Every confirmed defect has a permanent realistic fixture.
- Every worst lead has one stable classification.
- Oracle changes themselves are directly tested.
- A contributor can select the next rule change from the report without
  manually reverse-engineering source books.
- Production splitting behavior is unchanged in this phase.

### Phase A review evidence

- 65 paired books: structural corpus green; classified metrics are 57.8%
  precision / 35.0% recall over 16 included books, while the noisy aggregate
  remains separately visible at 53.0% / 38.5%.
- 2,852 tests pass with one expected conditional skip; typecheck, bundle-size,
  ReDoS, conformance, corpus, splitter, performance, memory, scale, benchmark,
  and package-content gates pass.
- Built-package smoke passes in Node, Bun 1.3.14, Deno 2.9.2, and a real Chrome
  149 module Worker. A clean tarball consumer imports `.`, `/write`, and `/text`
  and completes parse/write/reparse in all three server runtimes.
- The review caught and fixed an evidence-harness hazard: exploratory excerpts
  are explicitly excluded from authored goldens, so known-bad behavior cannot
  be accepted merely because a snapshot did not yet exist.

---

## Phase B — document-level splitter selection and preview/edit flow

**Status: BUILT (2026-12-23).** Results are in `R5-splitter-oracle-findings.md`.
Two choices differ from the sketch below: the artifact is one flat list
(`findChapters`), passed back through the existing `chapters` option instead of a
separate `analyzeText`, and there are no confidence classes, because `rule` says
what was found and no class could be backed by a measurement.

**Goal:** materially improve safe automatic cuts while exposing ambiguous
structure for confirmation instead of pretending certainty.

### Architecture

Separate three layers:

1. **Candidate discovery:** existing and localized rules emit line, title,
   level, rule family, ordinal, and evidence.
2. **Document-level selection:** sequence consistency, resets, spacing,
   density, duplicate ranges, and language/genre context accept or reject
   candidates.
3. **Serializable analysis:** consumers inspect/edit accepted and rejected
   candidates, then write from that exact artifact without rerunning heuristics.

Regexes remain bounded candidate producers, not the complete algorithm.

### Experiments, in order

1. Duplicate TOC/body sequence suppression on *The Iliad*, *Beyond Good and
   Evil*, and *Pride and Prejudice*.
2. Strict localized packs for French and Spanish, opt-in first; compare
   explicit selection with conservative document inference.
3. Drama `ACT`/`SCENE` pack tested against abundant speaker labels.
4. Ordinal/sequence scoring for CJK and roman-dash structures.
5. Title-case discovery as preview-only evidence; it must never become a
   generic automatic rule without a separate precision proof.
6. Qualitative confidence classes (`high`, `medium`, `low`) derived from
   named evidence. Do not expose unstable numeric scores.

### Proposed public shape to review

```ts
interface TextAnalysis {
  title?: string
  chapters: Array<{
    title: string
    part: string
    line: number
    rule: string
    confidence: 'high' | 'medium' | 'low'
  }>
  rejected: Array<{ line: number; rule: string; reason: string }>
  warnings: Warning[]
}

analyzeText(input: TextInput, options?: TextIngestOptions): TextAnalysis
```

The experiment may change this surface before release. `analyzeText` and
`textToSpec` must share one internal result. Prefer an immutable serializable
artifact or explicit `EpubSpec`; do not add mutation callbacks.

### Quality acceptance

- Zero unreviewed authored-golden regressions.
- No new over-splitting on play, poetry, bare-number, and ALL-CAPS adversarial
  fixtures.
- Aggregate graded floor: at least 65% precision and 45% recall, or a reviewed
  equivalent on the corrected classified subset if oracle corrections change
  the denominator.
- High-confidence automatic candidates target at least 85% precision on the
  classified subset; report coverage rather than hiding abstentions.
- Preview candidates target at least 65% recall on the classified subset.
  Missing the target keeps the API experimental; it does not justify gaming
  the oracle.
- Every changed corpus book has an inspected per-book delta.

### Performance acceptance

- Parser output graph and parser bundle boundary are byte-for-byte unaffected.
- Establish ingestion-analysis time and retained-heap baselines before the
  implementation. A greater than 20% regression requires profiling evidence
  and explicit owner approval, not a threshold edit.
- The canonical 3,000-chapter analysis remains approximately linear through
  6,000 chapters.
- Rejected-candidate diagnostics are bounded or opt-in; default memory cannot
  grow with every rejected line in an arbitrarily large input.

### Actual use

Use the public packed package to analyze, edit, write, open, and navigate at
least one English novel, one duplicate-TOC case, one play, one French or
Spanish book, one CJK book, and one ambiguous preview-only book.

---

## Phase C — Markdown truth and explicit go/no-go

This phase may run after Phase A while Phase B is being designed.

1. Audit README, API, keywords, examples, roadmap, and npm-facing copy so
   `.md` unmistakably means literal plain text with heading cues—not Markdown
   rendering.
2. Add one public example proving emphasis, links, lists, fenced code, and raw
   HTML remain literal.
3. Write a decision record comparing:
   - no Markdown parser; callers provide `Block[]`/`EpubSpec`;
   - a separate subpath backed by a proven CommonMark implementation;
   - an in-tree parser gated by official CommonMark examples.
4. Measure dependency, bundle, runtime, source-position, sanitization, table,
   task-list, and footnote costs before choosing.

No partial regex renderer is allowed. If Markdown is approved, it receives a
separate plan and release.

Acceptance: npm/README readers cannot reasonably infer CommonMark support, and
the future decision is recorded with measured costs.

---

## Phase D — corpus diversity and real-reader matrix

**Status: MOSTLY BUILT (2026-12-24).** 366 books from eight sources joined the 65
from Gutenberg (`corpus/README.md`). Originals and rewrites were compared page by
page in Chromium, in calibre 9.21 (92 books: text and metadata), and in foliate-js,
the engine of Foliate (96 books: contents, metadata, direction, layout, text, two
pages each). Still open: Thorium and Apple Books by hand, commercial tools such as
InDesign, and legacy encodings.

**Goal:** validate claims Gutenberg and epubcheck cannot prove alone.

### Fixture matrix

- Arabic or Hebrew RTL reflowable content.
- Japanese vertical writing.
- Fixed-layout EPUB with viewport/orientation/spread behavior.
- Image-heavy books and multiple cover conventions.
- SVG, MathML, audio/video, and documented drop/warning behavior.
- IDPF and Adobe font-obfuscation metadata, even if deobfuscation stays out of
  scope.
- Deep navigation, landmarks, page lists, nonlinear spine items, and mixed
  reading direction.

Add a second upstream production pipeline such as Standard Ebooks or Aozora.
Fetched corpora remain uncommitted; commit manifests, hashes, compact results,
and legally safe reduced regressions.

### Reader matrix

For output-affecting behavior, record concise observations in at least two
available readers/applications across the phase, prioritizing Calibre and
Thorium plus Apple Books where accessible. Exercise open, cover, metadata,
TOC navigation, RTL progression, fixed layout, landmarks, and last-page
navigation. Screenshots are evidence only when they clarify behavior that a
text result cannot.

### Acceptance

- Every roadmap claim about these categories maps to a real fixture and an
  assertion.
- RTL, fixed-layout, vertical, and cover claims each have an actual-reader
  observation.
- Round-trip losses are enumerated by feature, not hidden behind one hash.
- The fast suite remains below budget; broad corpora stay in heavy lanes.

---

## Phase E — performance as a maintained contract

This phase may start after Phase A and must finish before Phase G.

1. Split browser validation into:
   - a small blocking Worker compatibility/correctness smoke;
   - an informational timing benchmark that still fails on missing fixtures,
     crashes, or omitted rows.
2. Store benchmark artifacts for manual/release runs with commit, runtime,
   fixture hash, medians, dispersion, and sample count.
3. Add trend comparison using within-run ratios and canonical workload hashes.
   Do not gate ordinary CI on absolute milliseconds from shared runners.
4. Preserve separate measurements for metadata, chapters, and full extraction;
   never substitute one for another in documentation.
5. Add a tokenizer/DOM-reference ratio check on a stable fixture set so the
   original performance advantage cannot erode unnoticed.
6. Keep hard deterministic gates for:
   - parser bundle graph;
   - approximately linear chapter scaling;
   - lazy-inflation retained memory;
   - leak loop;
   - fixture identity and benchmark-row completeness.
7. Profile any repeatable greater-than-20% regression before changing a
   baseline. Record cause, decision, and consumer impact.

Acceptance: every README performance number can be regenerated from one
command and artifact; compatibility failures block; noisy hardware timing does
not create flaky CI; a release reviewer can distinguish real regression from
runner variance.

---

## Phase F — resilience and release discipline

**Goal:** preserve existing hostile-input guarantees and make omission of a
release gate difficult without turning the project into a security product.

1. Add `pnpm verify:release` as an orchestrator for deterministic automated
   gates. It reports optional/manual gates separately and never installs tools.
2. Exercise the release verifier in a clean checkout with no prebuilt `dist/`.
3. Keep npm publishing manual; update one canonical checklist rather than
   duplicating workflow logic.
4. Re-audit new ingestion code for ReDoS, pathological candidate volume,
   decoding expansion, unbounded warnings, and malformed ordinal sequences.
5. Re-run existing zip-bomb, maximum-inflation, path, malformed XML/HTML,
   fuzz, and deterministic-output suites after relevant changes.
6. Document accepted residual risks and non-goals. Do not weaken a hostile-
   input limit merely to pass a fixture.

Acceptance: the release verifier fails on missing required tools/artifacts,
works from a clean checkout, and prints the exact manual reader/browser/npm
steps still owed. No automated workflow can publish to npm.

---

## Phase G — consumer dogfood and 1.0 decision package

1. Install the packed candidate in Librium or the current primary consumer.
2. Exercise parse, chunk/search, text import, preview/edit, rewrite, reopen,
   persistence invalidation through `VERSION`, and Worker paths.
3. Catalogue every workaround, version fence, duplicated project knowledge,
   or undocumented assumption. Fix or explicitly defer each finding.
4. Review public declaration goldens line by line across `.`, `/write`, and
   `/text`; confirm API documentation coverage and stability language.
5. Decide separately:
   - whether `/text` remains experimental;
   - whether preview analysis is stable or experimental;
   - whether true Markdown has a milestone;
   - whether known format losses are acceptable for 1.0;
   - whether outside-user bake time is sufficient.
6. Re-run the complete gate and actual-reader matrix from the exact candidate
   commit. Produce a concise go/no-go record.

1.0, if approved, is a deliberate owner action. It does not carry unrelated
feature work.

---

## Release sequencing

- Evidence-only and documentation work may land without changing runtime
  behavior, but still receives review and clean-checkout tests.
- Splitter behavior/API changes ship in a new 0.x minor with per-book deltas
  and migration notes. Do not combine them with Markdown or new formats.
- Corpus/reader fixes may be patches only when public behavior and contracts
  remain compatible.
- Any post-publication correction uses a new patch version; never rewrite an
  npm version.
- Manual npm publish occurs only after the owner sees the exact green commit,
  tag, GitHub release, package dry-run, and registry preflight.

## Explicit non-goals

- Rewriting the tokenizer, archive reader, writer, or Block model for novelty.
- Building AZW3/MOBI/FB2, CFI, media overlays, font deobfuscation, or streaming
  parsing without a consumer-driven plan.
- Adding a partial Markdown renderer.
- Raising bundle, memory, or timing thresholds to make an experiment pass.
- Treating Gutenberg TOCs as perfect truth or aggregate metrics as the only
  product measure.
- Claiming rendering correctness from epubcheck or parser self-round-trips.
- Expanding into unrelated security research.

## Definition of done

This program is complete when:

- splitter evidence is classified and fixture-backed;
- safe automatic and preview flows meet their stated precision/recall floors
  without known destructive regressions;
- ingestion diagnostics remain bounded and linear;
- Markdown positioning is unambiguous and has a measured go/no-go decision;
- thin format categories have independent fixtures and reader observations;
- performance claims are reproducible, trendable, and tied to shipped code;
- clean-checkout release verification is one command plus explicit manual
  reader/browser/npm steps;
- the primary consumer is green without undocumented workarounds;
- the owner has a written 1.0 go/no-go record.
