# Plan: post-review product truth, text quality, and reproducible validation

Status: 0.12 EXECUTION RECORD — Phases 1-2 and the first Phase 3 evidence pass
shipped in 0.12.0. Remaining work is superseded by
`docs/PLAN-post-0.12.md`. This plan turns the adversarial project review
into executable work. It does not authorize a 1.0 release; the owner still
makes that call. Execute phases in order unless a phase explicitly says it
may run independently. Every large phase ends with the review workflow in
section 2, real use of the produced artifact, and a clean commit-sized state.

The review conclusion is directional: the EPUB parser and writer are already
the strongest parts of the package. The largest product opportunity is text
ingestion, followed by making public claims and local validation exactly
reproducible. Do not spend this milestone rewriting the parser for novelty.

---

## 0. Governing constraints

All conventions in `docs/PLAN-write-module.md` section 0 and
`docs/PLAN-pre-1.0.md` apply, especially:

- one runtime dependency unless a problem is genuinely impractical to own;
- Node, browsers, module Workers, Electron, Bun, Deno, edge, and minimal
  runtimes remain supported;
- parser-only consumers must not load writer, text-ingestion, benchmark, or
  format-specific code;
- performance is a product constraint, not an incidental benchmark: preserve
  the in-tree tokenizer advantage, lazy inflation, approximately linear scale
  behavior, bounded memory, and real Worker performance; measure the shipped
  distribution before publishing claims;
- public API changes are reviewed against the generated declaration goldens;
- every review finding becomes a permanent test or an explicit documented
  non-goal;
- no AI attribution or co-author trailers in commits, tags, pull requests,
  release notes, or generated artifacts;
- preserve the fast inner loop: `pnpm test` remains comfortably below 30
  seconds on the normal development machine; heavy work stays under
  `verify:*` commands.

This plan is intentionally not a security expansion. Existing hostile-input,
ReDoS, fuzz, and resource-envelope gates must remain green, but new threat-
model work is outside this milestone unless a normal product change exposes a
regression.

## 1. Verified baseline and review findings

The 2026-07-11 baseline was exercised locally, not inferred from CI:

- build and npm package dry-run passed;
- 2,831 tests passed, with one expected conditional suite skip;
- Node distribution smoke passed: real Moby-Dick parse, writer round-trip,
  and text ingestion;
- the same distribution smoke passed under Bun 1.3.14 and Deno 2.9.2;
- a real module Worker benchmark completed in Headless Chrome 149;
- all 14 generated EPUB2/EPUB3/text cases passed epubcheck 5.1.0 with warnings
  treated as failures;
- the 58-book wild corpus had zero structural violations or drift;
- parser-size, ReDoS, memory/leak, and lazy-inflation checks passed;
- a short mutational-fuzz run found no failure;
- the 750/1,500/3,000/6,000-chapter scale check remained approximately
  linear.

The issues this plan must close:

1. The default text splitter's own real-book oracle is only 52.4% precision
   and 38.0% recall over 51 graded Gutenberg pairs. Several books have total
   misses; others are badly over-split.
2. Public `.md -> EPUB` wording implies Markdown rendering, while the product
   deliberately ingests Markdown as literal plain text and only uses heading
   markers as structural cues.
3. README's 3,000-chapter / roughly 14 MB benchmark is not reproduced by the
   command it cites. The browser benchmark uses a different 0.9 MB / roughly
   137k-character conformance book.
4. Local tooling is under-specified: CI requests pnpm 9, the installed
   `node_modules` records pnpm 10.28.2, and `package.json` pins neither. An
   inherited Windows `TEMP`/`TMP` can also break Vitest/tsx in WSL unless
   `TMPDIR=/tmp` is set.
5. `ROADMAP.md` still claims nested tables lose content even though the R3
   review verified nested-table round-tripping.
6. The corpus is broad for ordinary Gutenberg EPUBs but thin for the formats
   named in the roadmap: RTL, vertical writing, fixed layout, image-heavy
   books, multilingual chapter conventions, and reader-specific behavior.

## 2. Mandatory review and real-use workflow

Run this workflow after every **large change**. A change is large when it
does any of the following: changes public types or behavior; touches more
than one core source module; changes a corpus/baseline/generator; changes
runtime packaging; or changes a performance or compatibility claim.

### 2.1 Review angles

Before committing the phase, inspect the complete diff from each angle:

1. **Contract:** public types, error/warning codes, serialized Block/Inline
   shapes, deterministic output, and subpath boundaries.
2. **Correctness:** empty/minimal/maximal inputs, multilingual text, false
   positives, false negatives, ordering, and round-trip loss.
3. **Independent evidence:** identify whether the test uses the production
   code as its own oracle. Add an external oracle, fixture, invariant, or
   reader check where self-validation would hide a defect.
4. **Performance and memory:** hot-loop allocations, repeated parsing,
   corpus ratios, scale behavior, lazy loading, and bundle boundaries.
5. **Runtime portability:** no accidental Node/DOM globals in `src/`; run the
   built distribution under Node, Bun, Deno, and a real browser Worker.
6. **Consumer ergonomics:** perform the task through public imports from a
   packed tarball or consumer-style script, not internal source imports.
7. **Documentation truth:** every changed claim must name the exact command
   and fixture that reproduces it; remove stale counts and limitations.

Record review findings in the phase's status section before the phase is
called complete. Confirmed findings receive tests in the same phase. Declined
findings receive a short rationale so they are not rediscovered endlessly.

### 2.2 Automated gate

Run the relevant subset while developing, then the complete gate at phase
end:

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

Additionally run the built `scripts/smoke.mjs` under Bun and Deno and run
`pnpm bench:browser` against a real Chromium module Worker. In this WSL
checkout, use `TMPDIR=/tmp` for Vitest/tsx if Windows `TEMP`/`TMP` leak into
the shell. Runtime discovery must check the Playwright browser cache before
declaring Chromium unavailable; portable Bun/Deno binaries in `/tmp` are an
acceptable local validation mechanism.

### 2.3 Actual-use gate

Tests alone do not complete a phase. Use what changed:

- Parser changes: parse at least one small fixture, Moby-Dick, Shakespeare,
  and the relevant wild-corpus lead through built public imports; inspect
  metadata, TOC, chapters, warnings, and selected text.
- Writer changes: generate EPUB2 and EPUB3 artifacts, reparse them, run
  epubcheck, and open representative outputs in at least one real reader.
- Text-ingestion changes: convert real `.txt` inputs through the public
  `/text` subpath, inspect the proposed chapter list before writing, then open
  the generated EPUB in a reader or the consuming library application.
- Browser/performance changes: run the actual built bundle in a module Worker;
  a Node-only benchmark is not evidence for browser claims.
- Packaging/tooling changes: install the packed tarball into a temporary
  consumer project and import `.`, `/write`, and `/text` without source paths.

For releases that change writer or ingestion output, complete the applicable
parts of `docs/write-release-checklist.md` in Apple Books, Calibre, or Thorium.
If none is locally available, stop the release step and arrange access rather
than silently substituting another unit test.

---

## Phase 1 — reproducible local and CI tooling

**Status: COMPLETE (2026-07-11).** Pinned pnpm 10.28.2 after a clean frozen-
lockfile install/build; GitHub workflows now read the same `packageManager`
field; Node `>=22` is backed by a portable Node 22.23.1 full-suite run and the
normal Node 24 run. `pnpm run doctor` reports required vs optional tooling,
temp writability, Java/epubcheck, Playwright-cache Chromium, Bun, and Deno.
Fresh pnpm 10 installs explicitly permit only esbuild's install scripts.

Phase review findings fixed before completion: `pnpm doctor` is a pnpm built-
in, so repository docs use `pnpm run doctor`; native Windows needs `.cmd`
discovery and shell execution for package-manager shims; WSL must not offer a
Windows Chrome executable to Linux Playwright; Java availability and the
epubcheck cache are distinct states. The stale nested-table limitation and
stale mutation/test-count prose were corrected.

Release-review follow-up: browser-cache discovery is now explicitly platform-
scoped and tested, including the WSL case where an executable Windows cache
entry must not be returned to Linux. Current Playwright macOS and Windows
headless-shell layouts are covered alongside the Linux cache used locally.

Actual-use evidence: a clean copied checkout installed and built without the
existing `node_modules`; the packed tarball was installed into a separate
consumer and `.`, `/write`, and `/text` completed parse/write/text-ingestion
flows under Node 22, Node 24, Bun 1.3.14, and Deno 2.9.2. Headless Chrome 149
completed the real module-Worker benchmark after runtime discovery was
refactored. Full tests (2,833 pass), parser-size, ReDoS, 14-file epubcheck
matrix, 58-book corpus, splitter baseline, perf, memory/leak, runtime smoke,
package dry-run, control-byte scan, and diff checks were green.

**Goal:** a clean checkout can run the documented commands without Corepack
guessing, shell-specific PATH knowledge, or CI/local package-manager drift.

### Work

1. Choose one exact pnpm version. Start from the locally verified 10.28.2,
   confirm `pnpm install --frozen-lockfile`, build, tests, Stryker integration,
   and publish dry-run, then either adopt it or document the concrete reason
   to remain on pnpm 9.
2. Add the exact `packageManager` field to `package.json`; align every
   `pnpm/action-setup` workflow with it rather than maintaining a second
   independent version.
3. Add an `engines.node` range that matches reality. Test its lower bound,
   current CI Node, and the current development Node before publishing it.
4. Add a short development-environment section explaining WSL temp-directory
   behavior and the supported `TMPDIR=/tmp` override. Do not hardcode one
   developer's NVM path into package scripts.
5. Add a small read-only preflight command, `pnpm run doctor`, that
   prints Node/pnpm versions, writable temp location, Java/epubcheck status,
   and discovered browser path. It must explain missing optional tools and
   never install software automatically.
6. Correct stale tool/test counts and the false nested-table limitation.

### Acceptance

- a fresh temporary checkout can execute install, build, test, conformance,
  browser benchmark, and package dry-run from the documented commands;
- local and CI pnpm versions are identical;
- Corepack performs no "latest version" discovery;
- `pnpm run doctor` correctly locates a Playwright-cache Chromium and explains
  Bun/Deno absence without treating it as a parser failure;
- the packed tarball imports successfully from a temporary consumer project;
- no runtime bundle or declaration surface changes.

### Review and actual use

Run the full section 2 workflow. Delete `node_modules` only in a disposable
checkout or temporary copy, never destructively in the user's working tree.
Use the packed tarball from the temporary consumer under Node, Bun, and Deno.

---

## Phase 2 — one canonical scale fixture and honest performance claims

**Status: COMPLETE (2026-07-11).** One runtime-neutral generator now feeds
the correctness test, scale curve, epubcheck matrix, Node benchmark, and real
Chromium module-Worker benchmark. The generated manifest records generator
version, 3,000 chapters, eight paragraphs per chapter, 13,971,369 authored
text characters, 2,902,552 EPUB bytes, and SHA-256
`51bf67c72747e2c20e261cd220c0b28fdb17b7ac68a15220a063cd7666933699`.
Node and browser benchmarks emit hash-linked JSON under `.bench-fixtures/`,
and both benchmark commands fail rather than silently omitting the scale row.

Phase review findings fixed before completion: the former "~14 MB" test
actually generated 20,935,257 authored characters; the epubcheck/browser
stand-in had only about 137k characters; README's cited `pnpm bench` never
included a scale file; the published point timings and 0.85-1.3x Worker range
were narrower than repeated measurements supported. The canonical workload
was corrected to an actual ~14 MB of text, all consumers were unified, and
README now labels its WSL2/Node version and reports a reproducible reference
run rather than machine-independent-looking constants.

Release-review follow-up: `pnpm bench` now imports the built `dist/` parser
instead of Vitest-transformed source, and the Chrome Worker bundles that same
published entry. Slow Node cases collect at least 15 samples. `verify:scale`
now takes median samples and fails above a tested 3.25x doubling threshold,
rather than printing a curve that could not block a quadratic regression.

Actual-use evidence: the canonical bytes passed epubcheck, parsed to 3,000
chapters, chunked fully in Node, ran approximately linearly from 750 through
6,000 chapters, and rendered in a real Chrome 149 module Worker. An independent
EPUB.js reader loaded the same file, built 3,000 TOC and spine entries,
rendered Chapter 1, navigated to Chapter 3000, and rendered its visible text.
The `.bench-fixtures` and `.conformance` EPUB hashes were byte-identical.
Full tests (2,833 pass), parser-size, ReDoS, 58-book corpus, splitter baseline,
perf ratios, memory/leak, Node/Bun/Deno smoke, package, and diff checks remained
green.

**Goal:** every published performance number maps to one versioned workload
and one command that actually runs it in Node and a browser Worker.

### Work

1. Extract the synthetic webnovel definition into one shared test-support
   module. Tests, scale checks, conformance generation, Node benchmarks, and
   browser benchmarks must call the same generator rather than carrying two
   different "3,000 chapter" books.
2. Give the fixture a machine-readable manifest containing generator version,
   chapter count, uncompressed text characters/bytes, EPUB bytes, paragraphs
   per chapter, and content hash. Assert the expected envelope so a future
   simplification cannot silently replace the 14 MB workload with 137k text.
3. Make `pnpm bench` generate/include the canonical scale case. Make
   `pnpm bench:browser` use that exact artifact.
4. Separate three measurements explicitly:
   - metadata/TOC parse;
   - parse plus chapters;
   - parse plus all blocks and fixed-size chunks.
   Do not compare or label one as another.
5. Emit JSON alongside human-readable tables. Include runtime version,
   fixture hash, warmup count, iterations, median, and memory where available.
6. Replace README numbers only after a quiet isolated run. State machine and
   runtime context; keep regression gates ratio-based rather than freezing
   absolute milliseconds across hardware.
7. Decide whether the browser job remains informational. If README claims are
   release-critical, a missing browser or failed benchmark must at least fail
   a release verification workflow even if it does not block every PR.

### Acceptance

- README's scale row is produced by a documented command with the same
  fixture hash used in Node and browser runs;
- the fixture contains 3,000 chapters and approximately 14 MB of actual text;
- the 750/1,500/3,000/6,000 scale experiment remains approximately linear,
  with any super-linear component investigated and recorded;
- `pnpm bench` and `pnpm bench:browser` cannot silently omit the scale row;
- parser bundle-size and memory envelopes remain green.

### Review and actual use

Run the canonical file through built `parse`, `chapters`, and `chunks`; inspect
first, middle, and last chapters. Run the same bytes through the real browser
Worker. Open the generated EPUB in a reader to ensure the benchmark is still a
real usable book rather than benchmark-only malformed data.

---

## Phase 3 — splitter evidence before splitter changes

**Status: IN PROGRESS (2026-07-11).** The oracle now uses tested order-
preserving title alignment and excludes ungraded flat EPUBs from its printed
precision leads. The first ten leads are classified in
`docs/R5-splitter-oracle-findings.md`; one false credit was removed from PG
3207. Six new official French, Spanish, and Chinese TXT/EPUB pairs grow the
corpus to 64; the graded baseline is now 53.0% precision / 38.6% recall, while
an intrinsic ordinal check validates complete consecutive CJK sequences in
three flat-EPUB books. Reduced multilingual/genre fixtures remain before this
phase is complete. Six representative failures now have a public-`/text`
before-state recorded in `docs/R5-splitter-oracle-findings.md`; a second
upstream production pipeline belongs to Phase 6.

**Goal:** turn the current aggregate oracle into actionable, trustworthy
failure cases before changing heuristics.

### Work

1. Freeze the current 52.4% precision / 38.0% recall report as the starting
   point, but do not treat its absolute values as perfect ground truth.
2. Triage at least the five worst recall and five worst precision leads.
   Classify each mismatch as:
   - real splitter miss;
   - real splitter false positive;
   - EPUB/TXT edition mismatch;
   - bad or flat EPUB ground truth;
   - title-matching/oracle defect.
3. Add reduced, public-domain fixtures for confirmed splitter defects. Keep
   enough surrounding text to preserve the document-level convention; do not
   reduce a failure into an unrealistic three-line regex example.
4. Improve the oracle from greedy unordered title matching to order-aware
   alignment where practical. Report both aggregate metrics and per-book
   deltas, and keep ungraded books out of "worst precision" lists.
5. Report per-rule precision/recall contribution, rejected candidates, and
   why a consistency guard removed them.
6. Add paired multilingual sources. At minimum validate the currently claimed
   English and CJK conventions; prefer additional public-domain French and
   Spanish/Portuguese examples before adding localized built-ins.

### Acceptance

- every named worst lead has a written classification;
- confirmed defects have permanent fixtures;
- oracle-only defects are fixed before production rules are tuned to them;
- CJK is no longer merely "exercised but unvalidated";
- running `pnpm verify:splitter` produces enough detail to select the next
  rule change without manually reverse-engineering the corpus.

### Review and actual use

Convert representative worst-lead TXT files with the unchanged production
splitter, inspect the chapter list and warnings through public `/text` APIs,
and open the resulting EPUBs. This provides a before-state recording for the
same files used after Phase 4.

---

## Phase 4 — splitter quality and preview ergonomics

**Goal:** materially improve real-book chapter detection without trading the
current under-splitting bias for destructive shredding.

### Design direction

Do not solve this by adding an ever-growing flat list of regexes. Keep regex
rules as candidate producers, then evaluate candidates at document scope.
Useful signals include:

- ordinal progression and reset behavior;
- repeated lexical form (`CHAPTER`, `CHAPITRE`, `ACT`, `BOOK`, roman plus
  separator, CJK markers);
- isolation/blank-line consistency;
- typical distance and text volume between candidates;
- heading length/style consistency;
- implausible density indicating dialogue speakers, page numbers, or poetry;
- language/genre rule packs selected explicitly or inferred conservatively.

### Work

1. Introduce an internal candidate representation containing line, proposed
   title/level, rule, score/evidence, and rejection reason. Preserve the
   existing `HeadingRule` extension seam.
2. Split candidate discovery from document-level selection. First-match wins
   may remain a tie-breaker, but it must no longer hide all weaker evidence.
3. Add opt-in localized/genre rule packs rather than enabling risky play,
   roman-only, or translated keywords globally. Start only with packs proven
   by Phase 3 fixtures.
4. Add a public preview API only if the consumer workflow benefits from it.
   Proposed shape:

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

   Review the exact surface before implementation; do not freeze numeric
   confidence scores unless they have stable semantics. `textToSpec` and
   `analyzeText` must share one analysis result, never duplicate the splitter.
5. Allow a consumer to accept/edit proposed cuts and then write without
   rerunning a potentially different heuristic. Prefer a serializable analysis
   artifact or explicit chapter spec over mutable callbacks.
6. Keep every decision observable. Existing warning codes remain compatible;
   additive analysis fields may carry richer explanations.

### Quantitative acceptance

The first calibration release must satisfy all of these:

- zero regressions in authored text-ingestion goldens unless individually
  reviewed and accepted;
- no confirmed over-split regression on the play, poetry, bare-number, or
  ALL-CAPS adversarial fixtures;
- every changed corpus book has a reviewed per-book delta;
- aggregate precision improves from 52.4% to at least 65% and recall from
  38.0% to at least 45%, **or** the phase documents why oracle corrections
  changed the baseline and demonstrates an equivalent improvement on the
  classified ground-truth subset;
- the 3,000-chapter ingestion/analysis path stays linear and does not emit or
  retain an unbounded diagnostic payload by default;
- parser bundle size remains unchanged; new ingestion logic stays in `/text`.

These are milestone floors, not claims of solved chapter detection. Prefer a
smaller honest improvement to metrics gamed against Gutenberg formatting.

### Review and actual use

Repeat Phase 3's real TXT conversions and compare chapter lists side by side.
Use the preview/edit/write flow in a consumer-style script or the actual
library application, then open generated books in a reader and navigate the
TOC. Test at least one English novel, one play/poetry false-positive case, one
French or other localized case, one CJK case, and the 3,000-chapter scale
input.

---

## Phase 5 — tell the truth about Markdown, then decide whether to build it

**Goal:** eliminate ambiguous `.md -> EPUB` positioning immediately and make
true Markdown support a deliberate product decision rather than regex creep.

### Phase 5A: documentation truth (required)

1. Rename public headings to "plain-text ingestion" and state prominently
   that `.md` input remains literal text; `#` headings are structural cues,
   not Markdown rendering.
2. Add an example showing that `*emphasis*`, links, lists, and fenced code are
   not interpreted.
3. Reassess the `markdown` package keyword. Keep it only if the adjacent text
   makes the limited support unmistakable.
4. Ensure README, API, changelog, roadmap, and package description use the
   same terminology.

Acceptance: a reader who sees only README cannot reasonably infer CommonMark
rendering support.

### Phase 5B: conformant Markdown spike (decision, not automatic scope)

Before implementation, produce a short decision record comparing:

- a dedicated `@abfcode/spine/markdown` subpath backed by a proven parser;
- an in-tree CommonMark parser with the official spec examples as its gate;
- leaving Markdown out and accepting `Block[]`/`EpubSpec` from callers that
  already own Markdown parsing.

Evaluate runtime size, dependency policy, source-position needs, tables,
task lists, footnotes, raw HTML, URL sanitization, and conversion into the
existing Block model. Reject any proposal described as "basic Markdown" that
uses a handful of regexes without conformance evidence.

If implementation is approved, it receives its own plan and release. It is
not smuggled into the splitter-quality phase.

### Review and actual use

For Phase 5A, ingest the documented example and inspect the actual literal
output so the docs match behavior. For any later Markdown implementation,
convert a representative CommonMark document, inspect blocks, write/reparse
the EPUB, run epubcheck, and open it in a reader/application.

---

## Phase 6 — corpus and reader coverage where the roadmap is thin

**Goal:** validate the formats and reading behaviors the project names but
the current Gutenberg-heavy corpus does not represent well.

### Work

1. Add or source public/reduced fixtures for:
   - RTL Arabic or Hebrew reflowable text;
   - vertical-writing Japanese content;
   - fixed-layout pages;
   - image-heavy content and multiple cover conventions;
   - SVG/MathML/media documents exercising the documented drop policy;
   - font obfuscation metadata, even if deobfuscation remains unsupported;
   - deep/nested navigation, landmarks, and page lists.
2. For each fixture, state the supported behavior and known loss. A fixture
   without an assertion is only test weight.
3. Add Standard Ebooks/Aozora or similarly curated public-domain sources to
   reduce dependence on Gutenberg's generator conventions.
4. Extend the manual reader matrix with screenshots or concise result notes
   for behavior that epubcheck cannot establish: page progression, cover
   selection, fixed-layout viewport, landmarks, and navigation.
5. Keep fetched corpora out of git; commit only manifests, hashes/results, and
   minimal legally safe regressions.

### Acceptance

- every roadmap claim about RTL/fixed-layout/vertical/image behavior has at
  least one real fixture and one actual-reader observation;
- the wild corpus contains more than one upstream production pipeline;
- parser/writer round-trip losses are enumerated rather than hidden by a
  summary hash;
- no fixture expansion pushes the fast suite over budget.

### Review and actual use

Open each representative output in at least one real reader and exercise TOC,
cover, page direction, and layout. Run the parser in the browser Worker and
inspect the same book in the consuming application where available.

---

## Phase 7 — close the loop and make the next decision

After Phases 1-6:

1. Re-run the complete section 2 gate from a clean build.
2. Review all public declaration goldens line by line.
3. Re-run Librium or the current real consumer against the packed tarball;
   import text, inspect/edit proposed chapters, write, reopen, and read.
4. Update README performance and feature claims only from recorded outputs.
5. Update ROADMAP, CHANGELOG, and this plan's status with phase review results.
6. Decide separately:
   - whether text ingestion remains experimental;
   - whether the preview API is stable enough for 1.0;
   - whether true Markdown warrants its own milestone;
   - whether the overall package is ready for the owner's 1.0 tag-only call.

## Definition of done

This plan is complete when:

- setup and runtime validation are reproducible from a fresh checkout;
- every benchmark claim is tied to the same named fixture and runnable in
  Node and a real browser Worker;
- splitter failures are classified, permanent fixtures cover real defects,
  and the calibrated splitter clears the quantitative floor without known
  false-positive regressions;
- public Markdown wording matches actual behavior and a separate go/no-go
  decision exists for true Markdown;
- roadmap limitations are current;
- thin corpus categories have real fixtures and reader observations;
- every large phase has recorded review results and actual-use evidence;
- the full build/test/conformance/corpus/perf/memory/runtime/package gates are
  green with no unrelated user changes disturbed.

## Explicitly out of scope

- shipping 1.0 automatically;
- building AZW3/MOBI/FB2, CFI, media overlays, or font deobfuscation;
- a streaming parser rewrite;
- replacing the existing Block model without a new consumer-proven need;
- relaxing dependency or bundle boundaries to accelerate a prototype;
- adding a partial regex-based Markdown renderer;
- new security research unrelated to regressions introduced by this work.
