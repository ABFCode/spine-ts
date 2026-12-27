# Wild corpus

Real-world books, parsed end-to-end to catch what seven hand-picked fixtures
can't (docs/PLAN-hardening-1.0.md §4).

## Layout

- `manifest.json` — the books to fetch, by source. Committed. Grow it freely.
- `cache/` — the downloaded books. **Gitignored**.
- `results/<source>.txt` — one deterministic line per book, **committed and
  diffable**. A spine change that alters any book's output shows up here as a
  git diff — the closest thing to a synthetic bug report.
- `results/fidelity.json` — source hashes plus a feature census and first-/
  second-pass writer relationship results for every book. Committed and
  diffable.

## Use

The parser baseline is local/on-demand. The writer-fidelity audit has a fast
six-book pull-request gate and a complete manually dispatched CI lane; run the
full gate locally and in CI for writer changes and releases. Always review
committed baseline diffs rather than accepting them mechanically.

```sh
node scripts/corpus-fetch.mjs        # fetch the manifest's books, about 700 MB (needs rsync and git; resumable)
pnpm verify:corpus                   # parse all, check invariants, compare to baseline
UPDATE_CORPUS=1 pnpm verify:corpus   # regenerate the baseline after a reviewed change
pnpm verify:fidelity                 # fast six-book, two-pass relationship audit
pnpm verify:fidelity:corpus          # every book, compare to fidelity baseline
pnpm verify:fidelity:corpus -- --epubcheck # and: a valid book stays valid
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

## Where the books come from

| source | books | what it is for |
| --- | --- | --- |
| `gutenberg` | 65 | long public-domain books; regressions |
| `w3c-samples` | 45 | right-to-left, vertical, fixed layout, comics, maths, audio |
| `w3c-tests` | 209 | one EPUB feature each, some invalid on purpose |
| `standard-ebooks` | 16 | careful modern EPUB 3 with rich metadata |
| `readium-css` | 29 | Sigil books in thirty scripts and directions |
| `koreader` | 43 | EPUB 2 with every XHTML 1.1 element |
| `pro-git` | 11 | one technical book in eleven languages (Asciidoctor) |
| `calibre` | 6 | calibre's own output |
| `gutenberg-epub3` | 29 | Gutenberg's newer files, one per language, and tables inside tables |
| `wolne-lektury` | 25 | Polish novels, plays, and poems |
| `nasa` | 10 | large illustrated books from InDesign and calibre |
| `anu-press` | 5 | academic books from InDesign, one of fixed layout |
| `archive-org` | 7 | scanned books: no title, missing pages, garbled markup |

The first 65 were all there was until December 2026. They come from one tool and
look alike, and passing them hid real faults: picture pages read as text, and
styled pages that changed their looks when rewritten.

A new source must allow programs to download from it. Checked and left out:
Standard Ebooks' website (its GitHub repositories are used instead), Wikisource's
exporter, and OAPEN. Pin a version or commit where the source has one.

`accepted` in the manifest gives the reason a rewrite of that book is meant to
differ from its source. How much it differs is in the baseline, and must not change.

In December 2026 a one-off sweep read and rewrote 3,498 full-size books (1,849 from
Gutenberg in 24 languages, 749 Wolne Lektury, 600 Standard Ebooks, 261 from GitHub
projects, 32 NASA, 7 ANU Press): no crash, no lost chapter, no valid book made
invalid. The books here from those sources are the ones that showed something.

Heavy runs share the machine: cap them, for example with
`systemd-run --user --scope -p MemoryMax=8G`.

Not covered yet: text in an encoding other than Unicode.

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

`pnpm verify:perf` times this build against published releases, both in one
process and in turns, so that a busy or slow computer slows both. It fails when a
task takes a larger part of the old time than `corpus/perf-reference.json` allows:
opening, one page, all pages, chapters, chunks, rewriting, writing, text import, and
Kindle files. `pnpm bench:compare --against 0.12.0` does the same with any version. `pnpm verify:memory` (needs
`--expose-gc`, wired into the script) asserts: no cross-parse heap leak (parse
the corpus, steady-state heap stays flat — hard fail), the lazy-zip claim (a
metadata-only parse retains <50% of a full extraction's heap — hard fail), and
per-book retained-heap envelopes for books >=1MB (warn — heap-per-byte drifts
across V8 versions). Local/on-demand; baselines are a same-machine reference
(`UPDATE_MEMORY=1` to re-baseline).
