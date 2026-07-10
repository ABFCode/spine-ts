# R2 — the Librium dogfood harvest

Status: COMPLETE (2026-07-10). Input to Phase R3 of docs/PLAN-pre-1.0.md.
Method: read every file where Librium (the first real consumer) touches
spine — epub.ts (ingest assembler), localBook.ts, rewriteEpubCore.ts +
exportEpub.ts + rewriteEpub.worker.ts (export write-back), textToEpubCore.ts
+ convertText.worker.ts, parseEpub.worker.ts, seedBook.ts, db.ts,
blockText.ts, readerLinks.ts, ReaderBlocks.tsx, ReaderExperience.tsx, and
their tests — and catalogue every workaround, duplicated-knowledge comment,
and version-fenced branch as a finding.

## Upgrade validation

Librium (on `^0.9.0`) was run against the packed 0.10.0 tarball swapped into
node_modules: full unit suite 52/52, all six spine-facing suites green, and
the production build clean, with **zero code changes**. The identifier-
derivation behavior change is confirmed invisible to it (Librium never
inspects `urn:spine:` values). The `^0.10.0` bump itself waits for the npm
publish. No breakage means no undocumented-contract findings from this half.

## Findings

Ordered by how much consumer code they would delete. R3.x tags mark the
agenda item each feeds.

1. **Metadata dual-layer double-override** (→ R3.6, the known #1).
   rewriteEpubCore.ts must set `title` AND `titles[]`, `description` AND
   `descriptions[]`, and clear `collections` alongside `series`, because
   `bookToSpec` fills the refined layers and the writer prefers them: "every
   override must replace both layers or the source wins." A consumer that
   sets only the simple field gets silently ignored edits. Decide per R3.6
   (leaning: explicitly-set simple fields are authoritative and clear stale
   refinements).

2. **Writer default-cover path is duplicated knowledge** (→ R3.6/R3.8-adjacent,
   new). To replace a cover, Librium must know the writer relocates covers to
   `images/cover.<ext>` and pre-filter `spec.resources` for both the source
   cover href and that default path — otherwise `writeEpub` throws
   `duplicate_href` on any re-export of its own output (they shipped that bug
   and carry a regression test for it). The spec should make "replace the
   cover" a one-liner: `spec.cover` wins over colliding resources (writer
   drops/relocates the loser, warning emitted), no internal-path knowledge
   required.

3. **TOC→content partitioning is ~130 lines of consumer algorithm** (→ R3.1).
   epub.ts's buildSections/buildSectionBlocks re-derives what every reader-
   shaped consumer needs: flatten the TOC, normalize hrefs, map them to spine
   indices, resolveAnchor each entry, sort targets, slice block ranges
   between consecutive anchors, handle books whose TOC doesn't cover the
   whole spine. This is the strongest argument that ChapterPosition/range
   canonicalization (R3.1) should ship WITH a consumer-facing partitioning
   API (e.g. `book.sections()` → title/depth/parent + canonical block
   range), not just a canonical encoding.

4. **Href shape guarantees are undocumented** (→ R3.8 / R4). spine ≥0.6
   pre-resolves inline hrefs/srcs to archive-relative paths, and Librium
   leans on that — but still re-implements normalization twice
   (normalizeHrefPath at ingest, readerLinks.normalizeHref at read time,
   fragment/query splitting included) because nothing STATES which strings
   are already canonical. Decide and document: TOCItem.href, SpineItem.href,
   link inline href — which are archive-relative-canonical, and what
   fragment handling the consumer still owns. Consider exporting the
   canonical href-normalize helper next to posixClean.

5. **External-vs-internal src sniffing** (→ R3.8 / R4). Internal srcs come
   pre-resolved, external URLs pass through — but the consumer tells them
   apart with a scheme-prefix list (http/https/data://). Either a flag on
   the image inline or an exported `isExternalHref` (plus the documented
   guarantee) removes the guesswork.

6. **Block→plain-text projection forked despite being exported** (→ R3,
   instructive). spine exports `blockToText`/`blocksToText`, yet Librium's
   blockText.ts re-implements the projection — partly divergent semantics
   (search wants `''` for alt-less images where spine emits `[image]`;
   space-joined table cells vs spine's tabs), but mostly a TYPE problem:
   Librium's blocks come back out of IndexedDB as loose JSON
   (`BlockPayload` with `kind: string`), and spine's helpers only accept the
   strict `Block`. Two R3 questions fall out: (a) should TextOptions grow an
   image-placeholder policy so the fork's semantic half disappears; (b) what
   is the blessed way to re-admit persisted/serialized JSON as `Block` —
   a validating narrower, or documented "Block is JSON-safe and structurally
   open" (ties directly into finding 7's JSON-shape contract).

7. **Persisted-Block JSON crosses versions on consumer devices** (→ R3.3 /
   R4). ReaderBlocks.tsx still renders pre-0.7 "emphasis"/"strong" inline
   kinds because old parses live in IndexedDB until re-parse. Two contract
   consequences: (a) unknown-kind tolerance is already real consumer
   behavior — ReaderBlocks defaults unknown blocks to paragraphs and unknown
   inlines to styled spans — so R3.3's policy should be written exactly
   that way; (b) the stability contract must speak about the JSON shape of
   Block/Inline (what serialized data means across versions), not only the
   TypeScript types.

8. **VERSION-as-cache-invalidator is a validated design** (→ R4). db.ts keys
   local parse invalidation on the exported VERSION ("spine ≥0.5 exports
   VERSION for exactly this") — every dependency bump auto-invalidates stale
   parses. Confirms the R1 call: VERSION is release metadata, not API shape;
   keep it exported, exclude it from surface goldens, say so in the contract.

9. **Error codes are load-bearing; warning codes would be** (→ R3.2 / R4).
   Librium's cover workaround exists because it learned `duplicate_href` by
   name — error codes are already contract (R4 covers this). On warnings:
   textToEpubCore forwards `onWarning` to console because there's nothing
   typed enough to route to UI ("a silently-dropped data-loss warning would
   defeat the point"). A typed warning union with codes would let a consumer
   surface data-loss warnings properly — concrete motivation for the typed
   side of R3.2.

10. **`Uint8Array<ArrayBuffer>` in public types** (→ R3, small). Librium
    casts spine-produced bytes to BlobPart (`bytes as BlobPart`) and guards
    worker transfers with `buffer instanceof ArrayBuffer`, because TS ≥5.7
    types plain `Uint8Array` as `Uint8Array<ArrayBufferLike>`. All bytes
    spine hands out are freshly allocated — pin the public byte types to
    `Uint8Array<ArrayBuffer>` and both the casts and the transfer guards
    disappear.

## Non-findings (validated as-is)

- **Chunks + anchors in production**: `book.chunks({mode:"size"})`,
  `resolveAnchor` returning both block and chunk coordinates — used heavily,
  no friction comments.
- **Image dimensions**: spine doesn't decode images to report width/height;
  Librium re-anchors after image load and is fine with that. Record as an
  explicit non-goal in the R3.8 limitations audit.
- **Author structure**: Librium stores one display string and round-trips it
  as a single creator by choice ("keep it as a single creator rather than
  guessing how to split it"). The simple/structured layering itself is fine;
  only the override ergonomics (finding 1) hurt.
- **Worker-friendliness**: parse, write, and text ingestion all run in module
  workers with zero shims (spine ≥0.4 has no DOM dependency) — the design
  goal holds in production.
- **Text ingestion end-to-end**: .txt/.md rips convert, ride the whole import
  pipeline, and the markdown-H1-as-book-title behavior is what their tests
  want.
