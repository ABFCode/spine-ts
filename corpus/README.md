# Wild corpus

Real-world books, parsed end-to-end to catch what seven hand-picked fixtures
can't (docs/PLAN-hardening-1.0.md §4).

## Layout

- `manifest.json` — public-domain book IDs to fetch. Committed. Grow it freely.
- `cache/` — the downloaded books. **Gitignored** (public domain, but large).
- `results/<source>.txt` — one deterministic line per book, **committed and
  diffable**. A spine change that alters any book's output shows up here as a
  git diff — the closest thing to a synthetic bug report.

## Use

```sh
node scripts/corpus-fetch.mjs        # download the manifest from Project Gutenberg (polite, resumable)
node scripts/corpus-fetch.mjs --snapshot <url>   # or the pinned tarball (what CI uses; PG blocks datacenter IPs)
pnpm verify:corpus                   # parse all, check invariants, compare to baseline
UPDATE_CORPUS=1 pnpm verify:corpus   # regenerate the baseline after a reviewed change
```

CI can't reach Project Gutenberg (it blocks datacenter/Azure IPs), so the
corpus lane downloads a **pinned snapshot** tarball published as the
`corpus-snapshot` GitHub release — also deterministic (no upstream re-render
drift), so committed results match run to run. Rebuild it after growing the
manifest: `tar czf corpus-snapshot.tar.gz --sort=name -C corpus/cache
gutenberg lock.json` then `gh release upload corpus-snapshot
corpus-snapshot.tar.gz --clobber`. An empty cache now fails loudly (exit
non-zero), never a vacuous pass.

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
net (it pins exactly what spine does today across 52 real books) but a weak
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
opf, toc, fallback, the splitter, resolveSpec) — it rewrites `src/` with small
mutations and reports which the 2,786-test suite fails to catch. Surviving
mutants are test blind spots. `node scripts/mutation-baseline.mjs` distills the
large report into a committed, diffable `corpus/mutation-baseline.json`
(per-file score + survivor counts). It ratchets, it does not gate: a score
DROP (a mutant that newly survives) is a reviewable regression;
`UPDATE_MUTATION=1` accepts improvements. Widen beyond core with
`STRYKER_ALL=1`. Monthly CI, HTML report as an artifact.

## Perf + memory tracking (§9)

`pnpm verify:perf` measures the fixture corpus (median-of-N: metadata /
extract / chapters) and compares against `corpus/perf-baseline.json` as
RATIOS between books — machine speed cancels; only spine's own relative
behavior is compared. Fail > +30%, warn > +15%; `UPDATE_PERF=1` re-baselines
after a reviewed change. `pnpm verify:memory` (needs --

## Perf + memory regression tracking (§9)

`pnpm verify:perf` measures parse / extract / chapters (median-of-N) and
compares to `corpus/perf-baseline.json` as **ratios** between books (machine
speed cancels, so the same baseline ports across runners). extract/chapters
fail at >1.5x a book's baseline ratio; the sub-millisecond `metadata` task
warns only. `pnpm verify:memory` asserts three properties: no cross-parse
heap leak (parse the corpus 26x, heap must return to baseline — a hard fail),
the lazy-zip claim (a metadata-only parse retains <50% of a full extraction's
heap — a hard fail), and per-book retained-heap envelopes for books >=1MB (a
warn, since heap-per-byte drifts across V8 versions). Baselines are a local
reference; regenerate from a CI run with `UPDATE_PERF=1` / `UPDATE_MEMORY=1`
if the nightly lane drifts on a new environment. Nightly CI.
