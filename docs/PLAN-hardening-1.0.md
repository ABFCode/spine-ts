# Plan: the hardening milestone — every solo-buildable verification avenue, before 1.0

Status: ORIGINAL NINE PHASES COMPLETE; POST-MILESTONE FIDELITY ADDENDUM SHIPPED
IN 0.15.0.

The 2026-07-16 writer audit exposed an important blind spot in the original
definition of “round trip”: the archive could retain a CSS resource while the
rewritten XHTML lost the `<link rel="stylesheet">` that attached it. A
second-pass fixpoint, parse counts, text hashes, and EPUBCheck can all remain
green after that first lossy rewrite. The old suite was broad, but it did not
have an implementation-independent first-pass relationship oracle.

The addendum closed that class of failure with a raw-ZIP/XML fingerprint that
does not import Spine's parser/model; source-to-first and first-to-second
comparisons over 65 public-domain books; a committed feature inventory;
mutation-style controls that intentionally remove links, metadata, attributes,
IDs/fragment targets, manifest/spine relations, bytes, and encryption metadata; and real-Chrome
computed-style/pixel comparisons. The fast subset blocks pull requests; the
full corpus runs locally and in manually dispatched release CI with EPUBCheck
on both generated passes; and `pnpm verify:release` is the local release gate.
These checks remain dev-only so the runtime dependency and parser-performance
boundaries are unchanged.

Historical status: COMPLETE (all nine phases landed 2026-07-09, each with a review
workflow before commit). What it found and fixed in SHIPPED behavior, phase
by phase: a non-deterministic writer identifier (H2, key-order leaked into
bytes); a DEFLATE-bomb that could truncate data-descriptor books to empty
plus three ReDoS-vulnerable regexes on the text hot path (H3); the splitter
over-firing at 6.9% precision on play-heavy books, calibrated to 52% against
a txt-vs-epub oracle (H5); and a ruby-suppression stranding bug that silently
blanked documents after an unclosed <rt> (H6). Plus: an API-surface snapshot
(H1), seven property laws (H2), a 58-book wild corpus with diffable results
(H4), i18n/RTL/CJK/fixed-layout coverage (H6), a mutational fuzzer + Jazzer
decision record (H7), a StrykerJS mutation baseline at 74.79% with the weak
modules (fallback 44%, resolveSpec 53%) flagged for ratcheting (H8), and
perf-ratio + memory (leak/lazy-zip/envelope) regression lanes (H9). Suite
grew from ~2,746 to 2,789 tests; every heavy lane has its own `verify:*`
command and selected lanes have manually dispatched release CI. 1.0 is now a
separate go/no-go using H1's surface snapshot for the freeze audit.

Original plan preserved below as the execution record. This is the road to
1.0: spine is the core dependency of our other products, and this milestone
substitutes for the third-party usage 1.0 was waiting on — at scale,
adversarially, and across languages — without needing other people. Execute
phases in order; each phase ends green (tests + CI) and independently
committable, with a multi-angle review
workflow run at the end of every phase before its commit (the same
discipline as docs/PLAN-text-ingestion.md, whose findings-per-phase record
proved the workflow pays for itself).

Versioning: this work is almost entirely test/CI/infra — ship increments as
0.9.x patches or roll into 0.10.0 opportunistically; nothing here should
break the API. **1.0 itself is not part of this plan** — it becomes a
decision to take *after* the milestone, with the freeze-audit tooling this
plan builds (phase 1) making that decision cheap.

---

## 0. Project context (read first)

Read `docs/PLAN-write-module.md` §0 — all conventions apply verbatim
(dependency policy, runs-anywhere, no AI attribution, versioning, release
mechanics, control-byte sweep). Additional load-bearing rules for this plan:

- **Runtime dependencies: still exactly one.** Everything here is test/dev
  tooling. devDependencies are allowed but *justified individually* — the
  bar is "the problem is genuinely hard to replicate" (fast-check yes;
  a YAML parser no).
- **`pnpm test` stays under ~30s.** Nothing in this plan may bloat the
  inner loop. Every heavy harness gets its own command and its own CI
  lane: `verify:*` scripts, scheduled (cron) jobs, or manual dispatch.
  The taxonomy:
  - `pnpm test` — the fast suite (unit, goldens, property tests, hostile
    corpus with budgets). PR-blocking.
  - `pnpm verify:corpus` etc. — heavy, local or scheduled CI. Failures
    open issues, not block PRs.
- **The corpus is public domain or synthetic.** Project Gutenberg,
  Standard Ebooks, and Aozora Bunko are public domain; reduced failure
  fixtures may be committed. Anything else stays in the local cache,
  never in git.
- **Testing doctrine**: each harness exists to cover a *named blind spot*
  of the others. Every phase below opens by naming the blind spot it
  closes. Review findings become permanent tests, as always.

### The blind-spot map (what exists → what's missing)

Existing: unit; html5lib tokenizer conformance; deterministic generative
fuzz; golden corpus (7 books); text-ingestion two-layer goldens (12
fixtures); differential-vs-jsdom; 1,500 model round-trips; 3k-chapter scale
harness; epubcheck matrix; Node/Bun/Deno smoke; browser/worker bench.

Missing, closed by this plan:

| blind spot | phase |
| --- | --- |
| accidental public-API drift (types loosened, exports dropped) | 1 |
| invariants stated in comments but never tested as laws | 2 |
| malicious input: bombs, traversal, expansion, ReDoS | 3 |
| the real world: only 7 books ever parsed end-to-end | 4 |
| splitter accuracy has no ground truth | 5 |
| non-Latin scripts, RTL, vertical writing, fixed layout | 6 |
| inputs no generator dreams of (coverage-guided mutation) | 7 |
| test-suite strength itself unmeasured | 8 |
| perf/memory regressions land silently | 9 |

---

## 1. API-surface snapshot (cheap, protects every later phase)

**Blind spot:** a refactor can silently drop an export, widen a parameter,
or loosen a union — nothing diffs the public contract. Pre-1.0 this is the
single cheapest insurance to buy, and it *is* the infrastructure for the
eventual freeze audit.

- `scripts/api-surface.mjs`: after `pnpm build`, read `dist/index.d.ts`,
  `dist/write.d.ts`, `dist/text.d.ts` (and their chunk imports), normalize
  (strip comments/whitespace-only churn, stable ordering), and write
  `test/api-surface/{index,write,text}.d.ts.golden`.
- A fast test diffs current build output against the goldens;
  `UPDATE_API=1` regenerates (mirroring `UPDATE_GOLDEN`). Any API change
  becomes a reviewed diff in the PR.
- In-tree normalization only — no api-extractor dependency; our dts output
  is already tsup-bundled and small.
- CI: runs in the existing `test` job (build already happens there).

Done when: an intentional export addition shows up as a golden diff, and
deleting an export fails CI.

## 2. Property-based tests (fast-check)

**Blind spot:** the codebase states laws in comments — whitespace contract,
chapter partitioning, normalizer determinism — but tests only check
examples. Properties catch the counterexample nobody authored.

devDependency: `fast-check` (a real PBT engine is genuinely hard to
replicate; qualifies).

Properties to encode (each ~20 lines, `test/properties.test.ts`, seeded for
reproducibility, shrinking on):

1. **Normalizer fixpoint**: for arbitrary generated books (reuse the
   round-trip generator's arbitraries), let
   `y = writeEpub(bookToSpec(parse(x)))`; then
   `writeEpub(bookToSpec(parse(y))) === y` byte-identical.
2. **Chapters partition**: `book.chapters()` positions are strictly
   increasing, non-overlapping, and cover every block of every spine doc
   (no gap, no overlap).
3. **Chunks reassemble**: concatenated chunk texts (size mode, any
   maxChars) equal the full extracted text modulo the documented joiners.
4. **splitByRules reconstruction**: segments' texts + their break lines,
   re-joined in order, reproduce the input lines exactly (nothing lost,
   nothing invented) — for arbitrary text and arbitrary safe rule subsets.
5. **normalizeText idempotence** and BOM/CRLF laws.
6. **writeEpub determinism**: spec key-order and chapter-array identity
   permutations that are semantically equal produce identical bytes.
7. **Tokenizer termination + monotonic progress** on arbitrary strings
   (subsumes part of the fuzz suite as a fast law).

Budget: properties run in the fast suite at modest iteration counts
(e.g. 200 runs each), with a `PBT_RUNS` env knob for deep local runs.

Done when: all seven laws run green in `pnpm test` within budget, and each
has at least one historical bug or review finding it would have caught
noted in a comment (forcing honesty about why it exists).

## 3. Hostile-input suite + ReDoS audit

**Blind spot:** "Hard to break" is currently proven against *malformed*
input, not *malicious* input. spine parses untrusted bytes inside other
products; the threat model deserves its own corpus.

`test/hostile.test.ts` + `test/hostile/` (generators, not committed
binaries — every bomb is built deterministically in-test):

- **Zip layer**: high-ratio DEFLATE bombs (assert decompressed-bytes
  budget or lazy non-inflation holds); overlapping entries; entries
  claiming absurd uncompressed sizes; truncated central directory;
  zip-slip names (`../../x`, absolute paths, backslashes) — assert they
  are namespaced/ignored, never written anywhere by consumers of `names`;
  64k-entry directories (time budget).
- **XML layer (minidom)**: entity-expansion attempts (billion-laughs
  shapes — verify minidom's no-DTD stance holds and document it as a
  security property); megabyte attribute values; 100k-deep nesting
  (stack safety); pathological `<![CDATA[` and comment non-termination.
- **Structure layer**: TOC cycles (nav pointing at itself/ancestors),
  spine↔manifest reference loops, thousands of anchors on one element,
  fallback chains that recurse.
- **Ingestion layer**: multi-MB single lines, 10k rules via `opts.rules`,
  adversarial titles (`]]>`, nulls — control chars must not survive into
  XML), blank-run regex quantifier edge sizes.
- Every case asserts **time and allocation budgets** (wall-clock cap per
  input; where measurable, output-size caps), not just "doesn't crash".

**ReDoS audit** (`scripts/redos-audit.mjs`): extract every regex literal
in `src/` (AST-lite: grep + verification), run a checker (devDependency:
`recheck` — solving ReDoS statically is genuinely hard; qualifies) and
fail on exponential/high-polynomial findings. Wire into CI. Document the
policy for *caller-supplied* regexes (HeadingRule.match): caller's
responsibility, stated in API.md — we already neutralize `/g` state.

Done when: the suite runs in the fast lane within budget, each category has
at least one test that failed against a deliberately-weakened
implementation (mutation sanity), the ReDoS audit is green in CI, and
README's "Hard to break" bullet can cite the hostile suite.

## 4. The wild corpus (the big one)

**Blind spot:** seven books. The real world is the only oracle for the
lenient-parsing brand, and it's downloadable.

### 4a. Fetcher + cache (`scripts/corpus-fetch.mjs`)

- Tiered manifest, checked into git (`corpus/manifest/*.json`): book id,
  source URL, sha256, size, license note. The *books* live in a gitignored
  `corpus/cache/` (env `SPINE_CORPUS_DIR` override).
- **Tier 1 — Standard Ebooks** (~1,000 EPUB3, meticulously produced):
  polite bulk fetch (their releases are on GitHub), full tier is the
  default `verify:corpus` target. Clean books catch *regressions*.
- **Tier 2 — Project Gutenberg** (start ~5,000, grow toward 20k+):
  generated EPUBs, both epub and epub-noimages variants where available —
  messier, older tooling, catches *leniency* gaps. Use PG's sanctioned
  mirror/feed mechanisms, rate-limited, resumable, checksum-verified.
- **Tier 3 — Aozora Bunko** (Japanese, phase 5/6 fodder): text + XHTML.
- Fetcher is idempotent, resumable, and never runs in CI PR lanes.

### 4b. Invariant runner (`scripts/corpus-run.mjs`, `pnpm verify:corpus`)

For every cached book, in a worker pool, under a per-book time budget:

- `parse()` terminates; no throw except typed `SpineError`s (which are
  *recorded*, not failed — DRM'd or corrupt books legitimately error).
- Invariants: warnings ⊆ known-code taxonomy; TOC targets resolve or
  degrade with a warning; `chapters()` partitions cleanly (reuse phase-2
  law as a checker); `blocksToXhtml∘parse` round-trips structurally on a
  sampled spine doc; normalizer fixpoint holds on a sampled subset
  (budget: fixpoint is 3 full pipelines).
- Output: one deterministic line per book —
  `id, ok|error(code), warningCodes, chapterCount, tocDepth, ms, textSha1`
  — into `corpus/results/<tier>.txt`, **committed**. Version-to-version
  behavior change = git diff of a results file. That diff review is the
  closest thing to user bug reports we can synthesize.
- A summary reporter: totals, new-vs-baseline regressions, slowest books,
  warning-code histogram.
- Every crash/hang/invariant failure gets reduced (binary-search spine
  docs / zip entries) and committed as a fixture with a unit test.

### 4c. CI wiring

Weekly scheduled job: tier 1 full + tier 2 sample (e.g. 500 rotating),
cache restored from actions/cache, summary into the job summary, failures
open/annotate an issue. Full tier-2 runs stay local/manual.

Done when: tier 1 + first tier-2 batch run clean (or every finding is
reduced to a fixture + fix), results files are committed and diffable, and
at least one real bug found this way has its regression test (if the wild
corpus finds *nothing*, that is itself reportable — but experience says it
won't be nothing).

## 5. The splitter ground-truth oracle (txt vs EPUB differential)

**Blind spot:** the text-ingestion heuristic's precision/recall is
calibrated against 12 authored fixtures — no ground truth at scale.

PG publishes the *same book* as `.txt` and `.epub`. For each such pair:

- `textToBook(txt)` vs `parse(epub)`: compare chapter counts and
  fuzzy-matched titles (normalized: case, whitespace, roman/arabic
  numerals) to produce per-book precision/recall of the splitter, plus
  per-rule attribution (Segment.rule provenance from 0.9.0 exists for
  exactly this).
- `scripts/splitter-oracle.mjs` (`pnpm verify:splitter`): outputs a
  calibration report — rule hit rates, under-split rate (missed real
  chapters), over-split rate (invented ones), worst offenders with line
  context. Committed summary; per-book detail in the cache.
- **Calibration loop**: findings feed rule adjustments (a new pattern, a
  threshold change), each adjustment lands with (a) golden-corpus diffs
  reviewed, (b) an authored fixture pinning the new behavior, (c) a
  before/after oracle delta in the commit message. The oracle is the
  *evidence*; the goldens remain the *contract*.
- Guard against oracle noise: PG epub chaptering is itself generated and
  imperfect — treat systematic disagreement clusters as investigation
  leads, not automatic failures. The metric that matters is the *trend*
  across calibration changes.

Done when: the report runs over ≥1,000 pairs, baseline metrics are
committed, and at least one calibration cycle has landed end-to-end (or
the baseline is documented as already at ceiling).

## 6. Corpus growth: other languages, RTL, vertical, fixed layout

**Blind spot:** the README surfaces `rtl` reading direction and rendition
properties; nothing in CI ever parses an RTL, vertical-writing, or
fixed-layout book. The golden corpus is 100% English horizontal reflowable.

- **Acquire** (public domain): Hebrew/Arabic/Yiddish EPUBs from PG where
  available; Japanese from Aozora-derived EPUBs (vertical-rl is standard
  there); Chinese from PG's zh catalog (feeds the CJK splitter rules too).
- **Synthesize what can't be found** with our own writer: fixed-layout
  (`rendition:layout` pre-paginated + viewports), `page-progression-rtl`,
  `vertical-rl` writing-mode CSS, ruby annotations in content — then
  assert the *parser* surfaces each (pageProgression, properties map,
  ruby text extraction policy — decide and document what `blockToText`
  does with ruby, currently unspecified).
- Each becomes a golden fixture + targeted unit tests; text-ingestion
  gains RTL/CJK fixtures beyond the existing cjk.txt (Arabic chapter
  conventions, full-width numerals in CJK rules — `０１２` already in the
  cjk class; test it).
- Explicitly *decide and document* gaps found (e.g. if vertical-rl needs
  a surfaced property consumers can read, add it — small API addition,
  pre-1.0 is the time).

Done when: the golden corpus contains at least one real RTL, one vertical
Japanese, one Chinese, and one fixed-layout book, all green, with any
parser gaps found either fixed or documented as known limitations.

## 7. Fuzzing upgrade: mutational + coverage-guided

**Blind spot:** the deterministic fuzz suite generates from *our own
model* of what inputs look like — it cannot find inputs outside that
model. Mutation of real files can.

Two lanes, honestly scoped:

- **7a. In-tree mutational fuzzer** (`scripts/fuzz-mutate.mjs`,
  `pnpm verify:fuzz`, zero new deps): seed = fixture corpus + wild-corpus
  samples; mutations = byte flips, truncations, zip-field surgery
  (structure-aware: corrupt CRCs, lengths, offsets specifically), XML
  tag/entity splicing. Deterministic from a seed, N-thousand iterations,
  assertions: no non-SpineError throw, time budget per input, RSS budget
  for the process. Minimizer for any finding. Runs nightly in CI at a
  fixed iteration count; deep runs local.
- **7b. Coverage-guided lane (decision)**: Jazzer.js (libFuzzer for JS)
  as a devDependency, fuzzing the built dist entrypoints, scheduled
  weekly with corpus persistence via actions/cache. This is the only item
  on the plan with real toolchain risk (Jazzer's Node-version coupling);
  timebox the spike to one session — if it fights us, 7a plus the wild
  corpus already covers most of its value, and we document the decision
  and drop it without guilt.

Done when: 7a runs nightly green with a committed seed-and-budget config
and any findings reduced to fixtures; 7b has either a working weekly job
or a documented drop decision.

## 8. Mutation testing (grade the graders)

**Blind spot:** 2,746 tests measure the code; nothing measures the tests.

- StrykerJS (devDependency) over `src/`, vitest runner, incremental mode.
- Not a CI gate initially: a scheduled monthly job + local
  `pnpm verify:mutation`, producing the HTML report as an artifact.
- Process: first full run establishes the baseline score; every
  *surviving mutant* in core modules (zip, tokenizer, opf, toc, split,
  model) gets triaged — kill it with a test, or annotate why it's
  equivalent/acceptable. Track the score in the results dir; ratchet,
  don't gate (gates on mutation scores rot into suppression).
- Special attention: encoding paths, TOC fallback ladder, `resolveSpec`
  validation — the reviews kept finding real bugs near these; the
  mutation score will say whether the tests now hold them.

Done when: baseline committed, core-module surviving mutants triaged with
tests or annotations, and the monthly job is live.

## 9. Performance + memory regression tracking

**Blind spot:** the bench exists but nothing *fails* on regression; memory
behavior (lazy-zip cache, block caches) has never been tested at all.

- **Perf**: `bench/` emits JSON (per fixture × task medians). Commit a
  baseline per runner class. CI (nightly, not PR — runner noise) compares
  against baseline with generous relative thresholds (fail >30%,
  warn >15%), using ratios *between books* to normalize machine speed
  (alice as the unit). Local `pnpm bench --update-baseline` flow like the
  goldens. Browser bench joins once stable.
- **Memory** (`scripts/memory-harness.mjs`, `pnpm verify:memory`):
  - parse the full fixture corpus in one process 100×; with `--expose-gc`,
    assert heap returns to baseline (no cross-parse leak);
  - per-book peak-RSS envelope committed (bytes-per-input-byte ratio caps:
    catches an accidental eager-inflation regression instantly — the lazy
    zip is a headline claim);
  - one 3k-chapter book held live: assert the caches (blockCache,
    chunksCache) are bounded by what was actually accessed.

Done when: nightly perf job compares against a committed baseline; memory
harness green with committed envelopes; one deliberate regression
(eager-inflate one resource type locally) demonstrably trips each.

---

## Phase order and rationale

1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9.

Cheap insurance first (1), laws before corpus so the corpus runner can
*reuse* them as checkers (2), adversarial before wild because its budgets
harden the runner against bomb-shaped wild files (3), then the two big
oracles (4, 5) which feed fixtures to (6), then the lanes that mostly
consume what came before (7 seeds from 4; 8 grades everything; 9 pins the
whole system's cost). Review workflow after every phase, findings become
permanent tests, `pnpm test` never exceeds ~30s.

## Explicitly OUT of scope (decided; do not wander)

- 1.0 itself — separate decision after this milestone, using phase 1's
  surface snapshot for the freeze audit and the README/ROADMAP stability
  policy write-up.
- New formats (AZW3/MOBI/FB2) — pull-driven, unchanged (PLAN-text §7).
- Rendering/visual testing — that's the consuming apps' layer.
- Third-party head-to-head benchmarks — involves fairness questions best
  handled deliberately later; the wild corpus is higher-signal for us.
- CFI locators, media overlays, font deobfuscation — demand-driven.

## Definition of done (whole milestone)

- All nine phases landed, each with its review-workflow findings fixed and
  regression-tested.
- `pnpm test` < ~30s; heavy lanes have their own commands + scheduled CI.
- Committed, diffable artifacts: API surface goldens, corpus results
  files, splitter calibration baseline, mutation baseline, perf/memory
  baselines.
- README's verification bullet updated to the new harness count — every
  claim in it backed by a runnable command.
- ROADMAP milestone marked; a short retrospective note in this doc's
  status line recording what the wild corpus and oracle actually found.
