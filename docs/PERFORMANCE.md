# Performance of reading and editing workflows

The largest savings came from narrowing repeated operations to the requested
part of a book. They depend on the number of chapters, blocks, marks and
files. Opening a book or reading it once does not get the same speedup.

## Measurements

Both builds ran in one process on Node 24.18.0 in Linux under WSL. The
baseline was the unmodified 0.29.0 build at 52b80c3. Each row compares the
median of seven runs of each build, alternating which ran first. Figures
are for the entire batch. The script compares results before timing,
including output bytes and reported problems for writes.

| Workload | Before (ms) | After (ms) | Speedup |
| --- | ---: | ---: | ---: |
| 100 searches for “the” within individual paragraphs | 1,482.34 | 1.17 | 1,271× |
| Refresh 3,000 chapter positions after adding a preface | 13,189.34 | 30.79 | 428× |
| 100 element lookups in jsdom | 86.73 | 0.25 | 346× |
| 100 DOM range lookups in jsdom | 138.12 | 0.95 | 145× |
| Look up printed pages for 3,000 chapters without page labels | 161.82 | 1.46 | 110.5× |
| Cut passages for 100 individual chapters | 24.34 | 0.81 | 30× |
| Extract 1,500 illustrated chapters with repeated names | 307.35 | 19.99 | 15.4× |
| Render a novel with 1,000 multi-block highlights | 257.99 | 20.80 | 12.4× |
| Open and list 3,000 mostly untitled pages | 32.04 | 13.15 | 2.4× |
| Write an EPUB with 5,000 small resources | 182.95 | 81.98 | 2.2× |
| Move a chapter and write a 3,000-chapter EPUB | 150.51 | 76.73 | 2.0× |

Except for the untitled-page test, books and DOM trees were prepared
before timing. Search and lookups reuse
warm indexes. The paragraph test puts the text of *War and Peace* in one
XHTML file, where ignoring the span was particularly expensive. The HTML
test uses the original fixture. The DOM tests use its first 1,000 text
blocks. The remaining cases use generated inputs. Chapter openings share
a 30-character prefix. The illustrated chapters have different pictures
named map.png and reuse the same local id. The file tests use tiny payloads
to isolate work per file. Large image compression or disk I/O can dominate
a real conversion.

A separate check of the same 100 DOM lookups in headless Linux Chromium
161 took 27.3 → 0.2 ms for elements and 48.8 → 0.3 ms for ranges (median
of nine). Replacing the markup and modifying place attributes also returned
the expected results before and after mutation observer delivery.

The standard benchmark covered 84 combinations of task and book. Across
the 13 tasks, geometric means of paired time ratios ranged from 0.96 to
1.03. Opening was 0.97, full-book block extraction 0.96, whole-book
search 1.01, rewriting 1.00, text import 0.97 and Kindle import 0.98.
Treat differences of a few percent as noise. The standard run preceded
the last two refinements for untitled chapters and books without printed
page labels. Both page workloads were retimed on the final build.

## What changed

- Scoped search bounds the substring scan by the folded offsets of the
  requested leaves. It still uses the original text for match context.
  Passage cutting starts at the containing chapter. Spans ending at a
  document boundary no longer read the following document or spend its
  share of the text budget.
- HTML rendering sorts multi-block marks once and tracks those currently
  open. Printed page lookup skips documents with no page entries.
  A backward pass assigns depths to untitled entries.
- DOM lookups share a per-root index of elements and places. A mutation
  observer invalidates it when blocks or place attributes change, including
  changes made in the current turn. Text stays live. Unordered elements
  use a linear fallback. The index uses memory proportional to the number
  of placed elements on each queried root.
- Revised text lookup groups headings by title and line and tests the
  closest candidate excerpts first. If many openings share a prefix and
  none match, the lookup can still inspect every candidate.
- Editing groups pieces and cuts by file. Writing and chapter extraction
  track allocated names to avoid scanning previous files and retrying
  suffixes from the beginning.

The standard writing benchmark also prepares each input book once. It
previously parsed the EPUB again for every spine entry during setup.
This setup change is outside the reported write timings.

When comparing several releases, the standard benchmark starts a fresh
Node process for each pair. Reusing one candidate across suites made
opening books look 21% slower against 0.28.0 even when the candidate
was the published 0.29.0 package. Within a pair, both builds still run
in the same process and alternate which goes first.

## Reproduction

Save the original build before applying changes, then run the comparisons
from the repository root. The last command covers the standard fixtures,
including whole-book reads, text import and Kindle conversion. Its ratios
use the median of paired times per book. The smaller the ratio, the better.

```sh
pnpm build
mkdir -p .bench-fixtures/baseline
cp -R dist .bench-fixtures/baseline/
# Apply the changes, then rebuild.
pnpm build
node scripts/bench-workflows.mjs .bench-fixtures/baseline
node scripts/bench.mjs --against .bench-fixtures/baseline --ms 180
```

Omit the directory argument to time just the current build. A second
argument after the directory filters workflow names by substring, such as
`page` for the two page workloads. On Ubuntu WSL,
use the local `wsl-job` memory limiter for builds and benchmarks if installed.
