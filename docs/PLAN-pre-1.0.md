# Plan: the pre-1.0 review — is this the right shape to promise forever?

Status: IN PROGRESS — R1 shipped (v0.10.0, 2026-07-10); R2 complete
(docs/R2-librium-findings.md — Librium green on the 0.10.0 tarball with zero
changes, ten findings); R3 complete (docs/R3-data-model-review.md — all
eight decisions + R2-fed items implemented, phase review found and fixed two
parser-level bugs); R4 complete (the stability contract:
docs/API.md#stability-contract + README Status & stability); R5 audit run
2026-07-10: all five api-surface goldens read line-by-line (kept: the
Metadata.pubDate/WriteMetadata.date naming asymmetry — both documented,
renaming would churn consumers for aesthetics; confirmed: Archive stays
unexported, writer-internal metaValue did not leak), every public export now
named in docs/API.md (export index) and GATED by test/api-docs.test.ts, Book
member docs completed. 0.11.0 released and
npm-published (2026-07-10); CI + Publish green. REMAINING before the
owner's go/no-go (as of 0.11.0; Librium reached ^0.15.0 in 2026-08, and the
0.16.0 correctness review restarted the bake time): (1) Librium bumps to ^0.11.0 (validated twice against
the packed tarball — zero code changes needed; the upgrade also unlocks
deleting Librium's dual-layer metadata override in rewriteEpubCore.ts, its
cover-path pre-filtering, and its BlobPart casts / worker-transfer
guards), (2) bake time with no new findings, (3) the owner's tag-only
call. 1.0 changes no code. The hardening milestone (docs/PLAN-hardening-1.0.md) answered
"does it work?" — emphatically. This milestone answers the question 1.0
actually asks: "are these types, unions, and conventions the shape we commit
to for years?" That question has never been examined deliberately. The cost of
asking is a few focused sessions; the cost of not asking is 2.0.

Execute phases in order; review workflow before each phase's commit, findings
become permanent tests, `pnpm test` stays fast. 1.0 itself remains an owner
go/no-go at the end — this plan's job is to make that decision fully informed
and boring.

---

## 0. Context (read first)

All conventions from PLAN-write-module §0 apply (dependency policy, control-
byte sweep, no AI attribution, release mechanics). Additional facts:

- Backwards compatibility is NOT a constraint until 1.0 ships — this is the
  last window where shape fixes are free. Bias strongly toward fixing warts
  now over documenting them forever.
- **Librium already dogfoods the writer** (web/src/lib/rewriteEpubCore.ts:
  parse → merge edited identity incl. refined-field layers → writeEpub, in a
  worker, with tests, against spine ^0.9.0). Its code comments record real
  API friction — harvest, don't re-invent.
- Unreleased-on-main since 0.9.1: canonical identifier derivation (behavior
  change: same book, different bytes than 0.9.x), splitter maxMatches
  calibration, ruby base-text extraction, Config.maxInflatedBytes,
  textToParagraphBlocks export, the CI simplification. These must ship and
  bake before any freeze.

## Phase R1 — ship 0.10.0

Finalize the Unreleased changelog into 0.10.0 (call out the identifier and
splitter behavior changes prominently), bump version.ts + package.json, full
gates, tag, push, GitHub release; owner publishes to npm. Nothing else rides
along — this is purely "get the pile released and baking."

## Phase R2 — Librium dogfood harvest + upgrade

The original feedback's #1 item, adapted to reality (the integration exists):

- Read the whole spine surface Librium touches: rewriteEpubCore, exportEpub,
  rewriteEpub.worker, textToEpubCore, localBook, epub.ts, db.ts,
  ReaderExperience, seedBook, and their tests. Catalogue every friction
  point, workaround, or duplicated-knowledge comment as a numbered design
  finding (the refined-fields double-override is finding #1).
- Upgrade Librium to 0.10.0; run its build + test suites; fix what the
  release breaks (expected: identifier-derivation change is invisible to it;
  verify). Any breakage IS a finding about undocumented contract surface.
- Output: a findings list feeding R3. Do not redesign anything in this phase.

## Phase R3 — the data-model & API-shape review (the heart)

A written walkthrough of every exported type across `.`, `/write`, `/text`
(H1's api-surface goldens are the checklist). For each: is the shape right,
what grows, what's frozen. Known agenda, to be decided (not just discussed):

1. **ChapterPosition canonicalization** — two legal encodings of an exclusive
   end ({i, blocks(i).length} vs {i+1, 0}). Pick one, enforce it, test it.
2. **Warning codes** — bare `string` today vs errors' typed union. Decide:
   typed union (documented, semver-relevant) or explicitly-open string set
   (documented as non-contract). Asymmetry is the one wrong answer.
3. **Union growth policy** — adding a BlockKind/InlineKind breaks exhaustive
   consumers. Write the forward-compat contract into the type docs:
   unknown-kind tolerance required, additions are minor. Consider a
   `FutureBlockKind`-style escape hatch or documented `default:` requirement.
4. **Inline model gaps** — sub/sup (footnote markers, formulas — books need
   these; currently flattened), maybe underline/strike. Additive booleans in
   the existing flag style; decide which earn inclusion, add round-trip
   support (parser + writer + text-extraction policy) for those that do.
5. **Book constructor exposure** — the AZW3-era Source seam will reshape
   construction. Decide now: document as internal (constructor may change),
   or freeze it. Leaning internal.
6. **Metadata dual-layer ergonomics** — Librium finding #1: overriding
   title/author/description requires touching both the simple field AND the
   refined array or the source wins. Decide: writer treats explicitly-set
   simple fields as authoritative (clearing stale refinements), or ship a
   documented merge helper. The current silent-footgun is the wrong answer.
7. **Paper dry-runs of committed expansion points** — map FB2 (poem, stanza,
   epigraph, cite), AZW3/KF8, and markdown (task lists, footnotes, tables)
   onto Block/Inline on paper. Also write the policy for MathML/SVG/media
   content (currently undefined — likely "dropped with a warning" for 1.0,
   but say so). The model doesn't need to SUPPORT these at 1.0; it needs to
   be extensible to them without breaking.
8. **Known-limitations audit** — nested-table content loss, ruby-drop policy,
   vertical-writing non-modeling: each either gets fixed, or gets promoted to
   documented contract ("this is defined behavior, not a bug").

Implement the accepted decisions (each is small); golden/corpus diffs
reviewed; api-surface goldens updated deliberately.

## Phase R4 — the stability contract

Falls out of R3 mechanically. A section in README + API.md defining exactly
what semver covers: error codes yes / messages no; warning codes per R3.2;
block model with unknown-kind tolerance per R3.3; deterministic-output
byte-stability policy (identifier derivation is stable within a major);
which subpaths are stable vs experimental; Node/runtime support statement.

## Phase R5 — freeze audit → 1.0 go/no-go

- API.md-vs-reality pass (every documented item exists; everything exported
  is documented or explicitly internal).
- H1 api-surface goldens reviewed line-by-line one final time — that review
  IS the freeze audit.
- 0.10.x has baked in Librium with no new findings.
- Then the owner calls it. 1.0 changes no code, and all of the trust.

## Explicitly OUT of scope

- New formats (AZW3/MOBI/FB2/markdown) — R3 only proves the model can host
  them; building them stays pull-driven, post-1.0.
- Async/streaming parse APIs — additive later, not a freeze concern.
- Re-litigating the CI architecture (settled: core pull-request gate, manually
  dispatched release/compatibility/fuzz gates, and manual owner npm publish
  after release verification; heavy lanes are also local audit tools).

## Definition of done

R1 shipped; R2 findings list written and Librium green on 0.10.0; every R3
agenda item has a recorded decision and its implementation landed with tests;
R4 contract published; R5 checklist clean — leaving 1.0 as a tag-only owner
decision.
