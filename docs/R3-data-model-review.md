# R3 — the data-model & API-shape review

Status: IMPLEMENTED (2026-07-10) — every decision below landed with tests in
the same change; api-surface goldens updated deliberately (the diff IS the
decision list). Every decision
below was made against ground truth: the H1 api-surface goldens (the complete
exported-type inventory), the source, and docs/R2-librium-findings.md. Each
records what a 1.0 would freeze. Findings become permanent tests.

## Decisions (the plan's eight, plus the R2-fed items)

### 1. ChapterPosition canonicalization → the tiling encoding

Ground truth: `chapters()` already universally emits `end === next chapter's
start`, with `{spineIndex: spine.length, blockIndex: 0}` as the terminal
sentinel (chapters.ts constructs both paths that way). The type just never
promised it, so `{lastFile, blockCount}` was equally legal on paper.

DECIDED: the half-open tiling form is canonical and contractual.

- Chapters partition `[{0,0}, {spine.length, 0})`; `chapters[c].end` is
  identical to `chapters[c+1].start`; positions order lexicographically
  (spineIndex, then blockIndex); `end.blockIndex` of a boundary chapter is
  `{nextFile, 0}`, never `{lastFile, blocks.length}`.
- Why this form: it's zero-cost (the other form forces parsing the last
  file's blocks just to state the end), it gives the tiling property law,
  and it's what all shipped output already is.
- Enforcement: documented on `ChapterPosition`/`Chapter`, plus a property
  test (tiling, ordering, bounds, terminal sentinel) over fixtures and the
  wild corpus.
- Companion API (R2 finding 3): `Book.blocksInRange(start, end)` — the
  private slicing loop inside chapters.ts, exported, so no consumer ever
  rewrites Librium's 130-line partitioner. `Chapter` additionally gains
  `depth`/`parent` (TOC hierarchy; `0`/`-1` at spine granularity), which
  with blocksInRange makes chapters() a complete replacement for
  hand-rolled TOC partitioning.

### 2. Warning codes → typed union, same contract as errors

Ground truth: errors have `SpineErrorCode` (14 literals); `Warning.code` is
bare `string`. Sixteen distinct codes are emitted today, in two internally
consistent families: parser warnings use subsystem categories (`container`,
`opf`, `spine`, `toc`, `metadata`, `content`, `resource`, `viewport`) with
detail in the message; text-ingestion warnings use specific snake_case events
(`boilerplate_stripped`, `chapter_break`, `no_chapter_breaks`, `empty_part`,
`title_defaulted`, `title_derived`, `truncated_utf16`, `weak_rule_skipped`).

DECIDED: `type WarningCode = <union of the 16>`; `Warning.code: WarningCode`;
`Book.warn` and the writer's warn helper take `WarningCode` so tsc enforces
the inventory at every emit site. Codes are contract (renames/removals are
major); additions are minor; consumers must tolerate unknown codes (same
tolerance rule as kinds, decision 3). The two naming families stay as they
are — the categories carry subsystem provenance, the events carry
machine-actionable meaning (Librium routes data-loss events to UI, R2
finding 9) — renaming either family now would churn message consumers for
aesthetics.

### 3. Union growth policy → documented tolerance, no escape-hatch type

DECIDED: `BlockKind`, `InlineKind`, and `WarningCode` grow in MINOR versions.
The contract, written into the type docs: consumers must default-handle
unknown members — unknown block kinds render/extract like paragraphs,
unknown inline kinds like text runs, unknown warning codes are advisory
strings. No `FutureBlockKind` phantom member: it poisons every narrowing for
a hypothetical, and the wild evidence (ReaderBlocks.tsx, R2 finding 7) is
that consumers already write the default branch naturally. Serialization
note, same doc: Block/Inline are JSON-safe plain data; the shape promise
applies to the serialized form too, and the blessed cross-version pattern
for persisted parses is VERSION-keyed invalidation (R2 finding 8), not
byte-stable output across versions.

### 4. Inline model gaps → add sub/sup; defer underline/strike

DECIDED: `sub?: boolean` / `sup?: boolean` join the orthogonal style flags
(`emph`/`strong`/`code`), round-tripped: parser maps `<sub>`/`<sup>`,
writer emits them, text extraction keeps plain concatenation ("x²" extracts
as "x2" — the standard plain-text projection, now documented). Rationale:
sub/sup are semantic content in books (footnote markers, formulas, chemical
names) and currently silently flatten — data loss. Underline/strike stay
out: presentational, rare in books, and additive later at zero cost;
recorded in decision 8's limitations list.

### 5. Book constructor → internal

Ground truth: `Book`'s constructor takes `Archive`, which is NOT exported —
consumers already cannot construct one. DECIDED: document the constructor
`@internal` (construction is `parse()` / `textToBook()`); the AZW3-era
Source seam may reshape it in a minor release without notice. `Archive`
stays unexported.

### 6. Metadata dual-layer → simple fields are authoritative for the primary entry

Ground truth: the writer prefers the refined array wherever non-empty
(opfWriter: titles, emitValues, collections), and `bookToSpec` fills both
layers — so overriding `title` alone is silently ignored (Librium finding
#1, worked around by hand in rewriteEpubCore.ts).

DECIDED: `resolveSpec` normalizes each dual-layer pair before the OPF writer
runs — when the simple field is set and disagrees with the refined layer's
PRIMARY entry, the simple value wins by overriding that entry's value;
non-primary entries (subtitles, extra descriptions) survive:

- `title` overrides the `type === 'main'` titles entry (else the first);
- `description`/`publisher`/`date`/`rights` override entry 0 of their array;
- `language` overrides `languages[0]`;
- `series` overrides the first `type === 'series'` collections entry
  (inserting one if absent), so the belongs-to-collection and calibre meta
  can no longer disagree.

Round-trip fidelity is untouched (bookToSpec's layers agree, so the merge is
a no-op). CLEARING still requires clearing both layers — with `exactOptional`
absent-vs-undefined indistinguishable at runtime in enough toolchains, a
"present but undefined clears refined" rule would be a trap; documented
instead.

### 7. Expansion-point dry-runs → the model hosts FB2/KF8/markdown additively

Paper mapping, no code:

- **FB2**: `epigraph`/`cite` → `blockquote` + `epubType`; `poem`/`stanza` →
  paragraphs with `<br>` inlines (`text: '\n'`) under `preserveLineBreaks`,
  or a future additive `verse` BlockKind (minor, per decision 3); `title`
  → heading. Nothing structural missing.
- **AZW3/KF8**: content documents are (X)HTML5 → the existing block parser
  is the spoke; the work is container/palmdoc, i.e. the deferred Source
  seam (decision 5 keeps the constructor free to change for it).
- **Markdown**: headings/lists/tables/code already model; task lists → a
  future additive `checked?: boolean` on list_item; footnotes → `link` +
  `epubType: 'noteref'` (already representable).
- **MathML / SVG / audio / video**: NOT modeled at 1.0 by policy. Defined
  behavior: inline text content of `<math>`/`<svg>` extracts as text where
  present; the structures themselves are dropped; embedded media elements
  are dropped. This is contract ("defined behavior, not a bug"), revisitable
  additively.

### 8. Known-limitations audit

- **Nested tables**: STALE — verified round-tripping (parser attaches
  `TableCell.tables`, xhtmlWriter serializes them). Covered by test.
- **Ruby**: promoted to contract — `<rt>`/`<rp>` annotations are dropped by
  design; base text survives.
- **Vertical writing**: `page-progression-direction` is modeled
  (`Book.pageProgression`, `WriteMetadata.pageProgression`); `writing-mode`
  is CSS-layer presentation and stays unmodeled. Documented non-goal.
- **Image intrinsic dimensions**: never populated (no image decoding in
  scope); consumers measure after load (Librium does). Documented non-goal.
- **Underline/strike**: dropped styling (decision 4). Documented.

### R2-fed additions

- **9. Cover replacement is a one-liner** (finding 2): when `cover.bytes`
  lands on an href occupied by a RESOURCE, the resource is dropped with a
  `resource` warning instead of `duplicate_href` — the cover is the
  authoritative claimant of its own path. Collisions with chapter hrefs
  still throw (that's a real authoring error).
- **10. Href canonical-form guarantees** (findings 4/5): documented on the
  types — `SpineItem.href`, `ManifestItem.href`, `TOCItem.href` (path part),
  `AnchorRef.href`, and inline `href`/`src` for internal targets are
  archive-root-relative canonical paths; external URLs pass through
  untouched; `isExternalHref(href)` is exported so consumers stop
  scheme-sniffing.
- **11. TextOptions.imagePlaceholder** (finding 6a): the `[image]` token for
  alt-less images becomes an option (default unchanged; `''` suppresses —
  the search-projection case).
- **12. `Uint8Array<ArrayBuffer>` on producer outputs** (finding 10): bytes
  spine HANDS OUT (`writeEpub`, `textToEpub`, `Book.openResource`,
  `Cover.bytes`, chunk/resource outputs) are pinned to
  `Uint8Array<ArrayBuffer>` — they're always freshly allocated — so
  consumers stop casting for `BlobPart`/transfer. Inputs stay permissive.
- **Block JSON re-admission** (finding 6b): documented as "Block is
  JSON-safe structural data; a consumer may reasonably treat parsed JSON as
  `Block`" — no validating narrower shipped (YAGNI until a second consumer
  asks).

## Phase review results (8 finder angles, verified)

The per-phase review ran against the full implementation; the streak holds —
it found real bugs, two of them one level BELOW the diff:

1. **CONFIRMED (angles A+C, independently): the parser took `meta.title`
   from the first `dc:title` regardless of title-type**, so on books whose
   main title isn't listed first, the merge's "simple wins" would have
   destroyed the real title on a pure round-trip. Fixed at the right depth:
   the parser now prefers the main-typed entry (the layers agree by
   construction), and the merge additionally never rewrites a title already
   present anywhere in `titles[]`.
2. **CONFIRMED (angle C): series cross-contamination in the parser** —
   `meta.series` was claimed by ANY `belongs-to-collection` before its type
   refinement was known, and `seriesIndex` by any collection's
   group-position. Now one post-refinement pick (series-typed, else
   untyped), name and index from the same collection.
3. **CONFIRMED (altitude): the tiling property test used `<=` where the
   boundary-encoding clause requires `<`** — the forbidden `{lastFile,
   blockCount}` encoding passed the very test that exists to freeze it.
4. **CONFIRMED (efficiency): `push(...spread)` overflows the call stack
   past ~100k blocks** — pre-existing, but newly public via `blocksInRange`;
   replaced with a loop + single-document fast path (tested at 200k).
5. **CONFIRMED (altitude/reuse): the dual-layer fallbacks lived in TWO
   layers** — `resolveSpec` now materializes every refined array (after
   identifier derivation, so identifiers are untouched) and the OPF writer
   reads exactly one layer, fallback-free. Also unified: the two remaining
   private copies of the external-href predicate; `metaValue` shared.
6. **Accepted refinements**: cover replacement restricted to image/*
   resources (non-image collisions still throw) and made order-preserving;
   series rename keeps a stored `position` unless the index is restated;
   duplicate TOC cut points keep the shallowest entry so `depth`/`parent`
   can't nest a top-level chapter; `imagePlaceholder` has a runtime
   `?? '[image]'` for stale untyped-caller option objects; `STYLE_FLAGS`
   is the single flag list the parser copy, run merge, and writer wrap all
   iterate (adding a flag can no longer silently skip one of them);
   `Warning`/`WarningCode` re-exported from `/write` and `/text`.
7. **Declined (recorded)**: refined-wins for deliberately disagreeing
   hand-authored layers (contradicts the decision; changelogged as
   breaking); scheme-based href widening (OCF forbids colons in container
   filenames; `tel:`/`urn:` links are real — changelogged); the three-case
   title branch (idiomatic allocation avoidance).

## Out of scope, reaffirmed

New format spokes, async/streaming parse, CI re-architecture (settled), and
any renaming-for-aesthetics of shipped codes.
