# The API for 1.0

What a review of the public API in December 2026 proposed, by a developer who used only
the docs, and what became of it. Done in 0.20.0.

## Bugs in what is promised

- [x] Fields of a kept or complete page do nothing: `language`, `dir`, `documentTitle`,
      `cssHrefs`, `inlineStyles`, `viewport`, attributes, head metadata. Warn when they
      differ from what the page says.
- [x] `spec.toc` wins over chapters: `chapter.title = 'New'`, an added chapter, and a new
      order leave the contents as they were. Warn about a chapter that is in neither, and
      document how to rename, add, and remove.
- [x] Unknown option values are ignored: `target`, `mode`, `granularity`, `titleSource`,
      `lineBreaks`, `compressionLevel`, fractions in `maxChars` and `maxDepth`. Throw
      `invalid_input` or `invalid_spec`. Warn about a `modified` or `date` that is none.
- [x] Raw `TypeError`s: `content` of an unknown shape, `blocks(1.5)`.
- [x] `no_spine` and `no_rootfile` are thrown in other cases than documented.
- [x] `parse` keeps the caller's buffer; `book.warnings` grows while reading; cached arrays
      are shared. Say so, and mark them `readonly`.
- [x] `deterministic` does less than it says; `prettyPrint` is on by default; `fixedLayout`
      only sets a viewport.
- [x] Types: `CoverSpec` and `TextPart` accept what throws; `readonly` arrays and
      `T | undefined` are refused where they work.

## Changes

| Proposal | Outcome |
| --- | --- |
| Language defaults to `und`, not `en`, in `writeEpub` and text import | done |
| `writeEpub(spec, options)`; `target` belongs to the spec, callbacks do not | done |
| `ChapterPosition` → `Position`; `contentType` → `mediaType` everywhere; one spelling of TOC | done |
| `href` is always an archive path | done; `ManifestItem.rawHref` is what the package says |
| Drop `Segment`, `extractStylesheetHrefs`, `posix*`, `titleFromFilename`, `Book.warn` | done |
| `tokenize` and `walkHtml` outside the contract | done |
| `chunkIndexAt` for anything with a range; export `blockInlines`, `comparePositions` | done, as `indexAt` |
| Refinements as a list, so that `alternate-script` keeps its language | done |
| Read and write metadata share their simple fields (`date`, `rights`, `series`) | done |
| `preserveDocumentXhtml` with three states | done, as `documents: 'repair' \| 'rebuild' \| 'keep'` |
| Text import and Markdown | said clearly that it reads headings only; more can be added later |
| `ArrayBuffer` in `parse` | done |
| A table of the warning codes | done |
| One rule for absent values | documented; `?` fields are left out, all others are `''` or `[]` |
| `readonly` on cached arrays | documented instead: `readonly Block[]` could not be passed on as chapter content |
| `T \| undefined` for `exactOptionalPropertyTypes` | later; it breaks nothing |
| `line`, `rule`, `href` on warnings | later; it breaks nothing |
| Kept and built chapters as two types | no; `onWarning` names the fields without effect |
| Warn when `chapter.title` differs from the contents list | no; the documented way to rename would warn too |
