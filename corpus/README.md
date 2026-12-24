# Wild corpus

Real-world books, parsed end-to-end to catch what seven hand-picked fixtures
can't (docs/PLAN-hardening-1.0.md §4).

## Layout

- `manifest.json` — public-domain book IDs to fetch. Committed. Grow it freely.
- `cache/` — the downloaded books. **Gitignored** (public domain, but large).
- `results/<source>.txt` — one deterministic line per book, **committed and
  diffable**. A spine change that alters any book's output shows up here as a
  git diff — the closest thing to a synthetic bug report.
- `results/fidelity.json` — source hashes plus a feature census and first-/
  second-pass writer relationship results for all 65 books. Committed and
  diffable.

## Use

The parser baseline is local/on-demand. The writer-fidelity audit has a fast
six-book pull-request gate and a complete manually dispatched CI lane; run the
full gate locally and in CI for writer changes and releases. Always review
committed baseline diffs rather than accepting them mechanically.

```sh
node scripts/corpus-fetch.mjs        # copy the manifest's books from a Project Gutenberg mirror (needs rsync; resumable)
pnpm verify:corpus                   # parse all, check invariants, compare to baseline
UPDATE_CORPUS=1 pnpm verify:corpus   # regenerate the baseline after a reviewed change
pnpm verify:fidelity                 # fast six-book, two-pass relationship audit
pnpm verify:fidelity:corpus          # all 65 books, compare to fidelity baseline
pnpm verify:fidelity:corpus -- --epubcheck # validate both passes externally
pnpm verify:fidelity:render          # computed-style + pixel parity in real Chrome
pnpm verify:fidelity:corpus -- --update    # reviewed fidelity-baseline update
```

An empty cache fails loudly (exit non-zero), never a vacuous pass.

`verify:corpus` fails on an invariant **violation** (crash, hang past the time
budget, chapter-partition break, or total round-trip loss) and on a **diff**
vs the committed baseline. Typed `SpineError`s (DRM, genuinely broken
archives) are *recorded* in the results, not failed — an unparseable book is
data, not a regression.

Reading a baseline diff: if only `textSha1` moved, the upstream file changed
(re-fetch/re-baseline). If `status`/`ch=`/`spine=`/`toc=` moved, that is a
spine behavior change to review.

## On corpus composition (honest note)

Project Gutenberg's `cache/epub` endpoint serves **modern, regenerated
EPUB3** — clean, warning-free. So the current corpus is a strong *regression*
net (it pins exactly what spine does today across 65 real books) but a weak
*leniency* net: it rarely exercises the malformed-XML / missing-container /
broken-OPF recovery paths, because these books aren't broken. Growing toward
messier sources (older third-party EPUBs, `.epub.noimages` variants, and the
RTL/vertical/fixed-layout books of §6) is how the leniency coverage grows.
The invariant runner is source-agnostic; only the manifest needs to change.

## Splitter oracle (§5)

`pnpm verify:splitter` compares the heuristic text-splitter against each
book's EPUB chapters as ground truth (`node scripts/corpus-fetch.mjs --text`
fetches the `.txt` editions first). Report: `corpus/oracle/<source>.txt` —
overall precision/recall plus per-rule hit and match rates, committed and
diffable. It is EVIDENCE for calibration, not a contract: the authored
fixtures remain the pinned behavior; the oracle guides rule changes, and the
committed baseline makes each change a reviewable delta. PG EPUB TOCs include
front-matter that inflates the recall denominator, so read precision (are
detected breaks real?) and per-rule match rates over the absolute recall.

## Mutation testing (§8)

`pnpm verify:mutation` runs StrykerJS over the core modules (zip, container,
opf, toc, fallback, the splitter, parser, document metadata, and writer
normalization/serialization) — it rewrites `src/` with small
mutations and reports which the test suite fails to catch. Surviving mutants
are test blind spots. `node scripts/mutation-baseline.mjs` distills the large
report into a committed, diffable `corpus/mutation-baseline.json` (per-file
score + survivor counts). It ratchets, it does not gate: a score DROP (a
mutant that newly survives) is a reviewable regression; `UPDATE_MUTATION=1`
accepts improvements. Widen beyond core with `STRYKER_ALL=1`; `STRYKER_FAST=1`
skips static mutants for a quick look. Local/on-demand (~30 min on a many-core
box) — the committed baseline is the reference. Use
`STRYKER_FILES=src/xhtml.ts,src/write/fromBook.ts` to focus a review and
`STRYKER_CONCURRENCY=4` to bound workers on constrained machines.

## Perf + memory (§9)

`pnpm verify:perf` measures parse / extract / chapters (median-of-N) and
compares to `corpus/perf-baseline.json` as **ratios** between books — machine
speed mostly cancels. extract/chapters fail at >1.5x a book's baseline ratio;
the sub-millisecond `metadata` task warns only. `pnpm verify:memory` (needs
`--expose-gc`, wired into the script) asserts: no cross-parse heap leak (parse
the corpus, steady-state heap stays flat — hard fail), the lazy-zip claim (a
metadata-only parse retains <50% of a full extraction's heap — hard fail), and
per-book retained-heap envelopes for books >=1MB (warn — heap-per-byte drifts
across V8 versions). Local/on-demand; baselines are a same-machine reference
(`UPDATE_PERF=1` / `UPDATE_MEMORY=1` to re-baseline).
