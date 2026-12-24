# R5 splitter-oracle lead review

Status: FIRST TRIAGE COMPLETE (2026-07-11). This is the evidence pass required
by `PLAN-review-improvements.md` Phase 3. It changes the oracle, not production
splitting rules. Every source is a paired public-domain Project Gutenberg TXT
and EPUB from the local corpus cache.

## Oracle corrections made first

1. Title matching is now a maximum order-preserving alignment. The former
   unordered greedy matcher could credit a detected title against a similar
   chapter anywhere in the EPUB. On the current corpus this removes one false
   match from Gutenberg 3207; rounded aggregate precision/recall remain
   52.4%/38.0%.
2. The printed "worst precision" list now contains only graded books. It had
   listed five CJK books whose two-section flat EPUBs were explicitly excluded
   from the metrics, making them unactionable and misleading as precision
   leads.
3. The alignment/roman/title-prefix helpers are pure and directly tested,
   including reversed order, duplicate titles, canonical roman numerals, and
   `chapter 1` versus `chapter 10`.
4. Six additional official Gutenberg TXT/EPUB pairs expand the corpus to 64:
   French 14038, Spanish 27100, and Chinese 7455/23838/26904/27104. The two
   graded Latin-script books move the evidence baseline to 53.0% precision /
   38.6% recall. Gutenberg's Chinese EPUBs are flat, so they remain excluded
   from EPUB-title metrics; a secondary intrinsic ordinal check independently
   confirms complete consecutive `第一回...` sequences of 40 chapters in 26904
   and 12 chapters in 27104. Existing 7337 also validates 81 consecutive
   headings; nonconsecutive 23962/24264 remain investigation leads.

## Eleven lead classifications

| PG id | book | observed pair | classification | next action |
| --- | --- | --- | --- | --- |
| 1080 | *A Modest Proposal* | EPUB's five entries are Gutenberg wrapper, title/subtitle/year, and license; TXT is correctly unsplit | **Oracle ground-truth limitation**, not a splitter miss | Keep as a documented noisy edge. Improve future grading with semantic/wrapper awareness rather than teaching the splitter to invent essay chapters. |
| 2542 | *A Doll's House* | EPUB has `ACT I`/`II`/`III`; TXT produces zero breaks because abundant speaker names disable the global ALL-CAPS rule | **Real genre-specific miss** | Add an opt-in drama rule pack for `ACT`/`SCENE`; prove speaker names remain body text. Do not enable generic ALL-CAPS splitting. |
| 4300 | *Ulysses* | EPUB uses part markers, bracketed episode numbers, and many newspaper-style ALL-CAPS subheads; TXT produces zero breaks after density guards | **Real but structurally ambiguous miss** | Treat as a preview/consumer-confirmation case. A Ulysses-specific shape is unsafe as a global heuristic; evaluate ordered bracket-number/part evidence at document scope. |
| 5423 | *L'homme Qui Rit* | French `LIVRE`, roman-number-plus-`--` headings, and more than 60 ALL-CAPS headings; zero breaks | **Real localized/structural miss** | French rule pack plus sequence evidence. Preserve the density guard for unrelated ALL-CAPS prose. |
| 13951 | *Les trois mousquetaires* | EPUB has 70+ `CHAPITRE` headings; TXT detects only prose beginning `part d'une...` because `d` is accepted as a roman numeral | **Real localized miss plus confirmed false positive** | French `CHAPITRE` pack; tighten `part-word` roman validation so ordinary French prose cannot claim a break. |
| 6130 | *The Iliad* | EPUB has 37 sections; TXT detects 108, including front matter/TOC and the real `BOOK` sequence | **Real duplicate-sequence/boilerplate over-split** | Discover candidate sequences first, then prefer the later complete body sequence over an earlier TOC duplicate; handle introduction/preface once. |
| 4363 | *Beyond Good and Evil* | TXT contains a table-of-contents chapter sequence and the body sequence; 43 detections versus 17 EPUB sections | **Real duplicate-sequence over-split** | Same ordered duplicate-sequence suppression as 6130; add a reduced fixture retaining both sequences. |
| 2000 | *Don Quijote* | EPUB has 140+ Spanish `Capítulo` sections; TXT detects 33 mostly ALL-CAPS front-matter lines and no real chapters | **Real localized miss and false-positive front matter** | Spanish rule pack with `Capítulo`/ordinal evidence; front-matter candidates must not substitute for a missing body convention. |
| 1342 | *Pride and Prejudice* | TXT detects chapter sequences plus title-page/TOC/caption ALL-CAPS lines; 78 versus 64 EPUB sections | **Real duplicate/noise over-split** | Suppress duplicated early sequence and low-consistency illustration/title-page candidates; preserve the real chapter sequence. |
| 205 | *Walden* | EPUB sections are unmarked title-case headings such as `Economy`, `Reading`, and `Sounds`; TXT's eight detections are repeated book-level ALL-CAPS lines | **Real miss, unsafe for automatic generic inference** | Preview/custom-rule case. Explore a consistent title-case rule pack only with strong spacing/length/sequence evidence and explicit consumer confirmation. |
| 3333 | *Os Lusíadas* | EPUB has 14 navigation entries; TXT has ten Portuguese `Canto` headings but produces zero breaks | **Real localized/structural miss** | Add Portuguese paired evidence now; evaluate a strict localized `Canto` producer in Phase B without broadening generic title-case matching. |

## Product implications

- Aggregate precision/recall alone cannot select rules. Several "precision"
  failures are actually total localized misses whose remaining detections are
  front matter; several "recall" failures are intentionally conservative
  choices or noisy EPUB ground truth.
- Language and genre packs should be opt-in candidate producers. The default
  selector may use document-level evidence, but it must not globally enable
  drama speakers, roman-only lines, or title-case fragments.
- Duplicate TOC/body sequences are the highest-leverage cross-book pattern:
  fixing them can improve precision without sacrificing recall.
- A preview/edit/write artifact is necessary for books such as *Ulysses* and
  *Walden*, where the source contains real structure but no globally safe
  automatic convention.

## Public-API before-state

The built `dist/text.js` entry was exercised directly against seven cached TXT
books with `stripBoilerplate: true` on 2026-07-11, recording the chapter list
and warnings before production splitter changes:

| PG id | public `textToSpec` result | observed evidence |
| --- | --- | --- |
| 2542 | 1 chapter | `ACT` headings rejected with `weak_rule_skipped`; no cuts |
| 13951 | 2 chapters | one false `part d’une...` cut; all `CHAPITRE` headings missed |
| 5423 | 1 chapter | all French book/roman-dash structure missed |
| 2000 | 34 chapters | front-matter ALL-CAPS cuts dominate; `Capítulo` headings missed |
| 4363 | 44 chapters | TOC sequence and body sequence both retained |
| 205 | 8 chapters | repeated book-level ALL-CAPS cuts; title-case sections missed |
| 3333 | 1 chapter | all ten Portuguese `Canto` headings missed; numeric stanza density rejects the generic numbered rule |

All seven runs completed through the public distribution without crashes. This
is the real-use before-state for Phase 4 comparison, not an acceptance of the
chapter lists as correct.

## Phase A evidence fixtures

Reduce and commit public-domain excerpts preserving document-level context for:

1. `ACT` headings surrounded by abundant speaker names (2542);
2. French `CHAPITRE` plus the `part d'une` false positive (13951);
3. French `LIVRE` / roman-dash sequence (5423);
4. Spanish `Capítulo` plus ALL-CAPS front matter (2000);
5. duplicated TOC and body chapter sequences (4363 or 6130);
6. unmarked title-case sections as preview-only candidates (205).

The six reduced public-domain fixtures now live under
`test/fixtures-text/evidence/` with a provenance manifest. Phase A tests only
their source integrity and preserved context; Phase B will add desired-behavior
assertions alongside selector/rule changes, never snapshot the known-bad
baseline as correct behavior.

## Document-level detection (2026-12-23)

Rules alone cannot tell a contents list from chapters or a signature from a
heading, so `refine.ts` looks at the whole book after the rules have run, and
`contents.ts` reads its contents page. Precision / recall against the EPUB
edition, books with five or more EPUB chapters:

| set | books | 0.17.0 | now |
| --- | --- | --- | --- |
| project corpus | 54 | 53.0 / 38.5 | 97.3 / 69.8 |
| random novels, used to tune | 91 | 68.2 / 62.4 | 91.4 / 63.5 |
| random novels, blind | 101 | 60.5 / 67.1 | 88.5 / 67.4 |
| random other books, blind | 153 | 49.6 / 30.4 | 72.3 / 36.1 |

The random books are 600 ids drawn with Python's `random.seed(20261223)`; the
second half stayed unseen until the design was finished. The project corpus is
mostly famous, tidy books and overstates quality: judge changes on a random set.
Recall has a ceiling, because EPUB editions list title pages, license text, and
picture captions as chapters.

Gutenberg texts all have blank lines between paragraphs, so they cannot show what
happens to web-novel files. The first version found 12% of the chapters in files
without blank lines, where 0.17.0 found them all; an independent review caught it
before release. `test/text-chapters.test.ts` ("web-novel files") now covers the
layouts: no blank lines, tabs and CRLF, dividers, prose right under the heading, and
a chapter list in front. Check both kinds of text when changing detection.

Numbered chapters count as a list only when nothing stands between them. Allowing a
little text would gain one point of precision on random novels, but real chapters of
a few lines would vanish, which is worse for a reader than one cut too many.

Tried and rejected: a rewrite that scored every kind of evidence at once (worse
everywhere), looking for contents lists without a heading (no gain, seven times
slower), and using bare numerals only when no chapter heading exists (worse).
