# The API for 1.0

What a review of the public API in December 2026 proposed, by a developer who used only
the docs. Anything may change before 1.0 and nothing after it, so this is the list to
decide on. Yes means worth breaking for now.

## Bugs in what is promised

- [ ] Fields of a kept or complete page do nothing: `language`, `dir`, `documentTitle`,
      `cssHrefs`, `inlineStyles`, `viewport`, attributes, head metadata. Warn when they
      differ from what the page says.
- [ ] `spec.toc` wins over chapters: `chapter.title = 'New'`, an added chapter, and a new
      order leave the contents as they were. Warn about a chapter that is in neither, and
      document how to rename, add, and remove.
- [ ] Unknown option values are ignored: `target`, `mode`, `granularity`, `titleSource`,
      `lineBreaks`, `compressionLevel`, fractions in `maxChars` and `maxDepth`. Throw
      `invalid_input` or `invalid_spec`. Warn about a `modified` or `date` that is none.
- [ ] Raw `TypeError`s: `content` of an unknown shape, `blocks(1.5)`.
- [ ] `no_spine` and `no_rootfile` are thrown in other cases than documented.
- [ ] `parse` keeps the caller's buffer; `book.warnings` grows while reading; cached arrays
      are shared. Say so, and mark them `readonly`.
- [ ] `deterministic` does less than it says; `prettyPrint` is on by default; `fixedLayout`
      only sets a viewport.
- [ ] Types: `CoverSpec` and `TextPart` accept what throws; `readonly` arrays and
      `T | undefined` are refused where they work.

## Changes

| Proposal | Before 1.0 |
| --- | --- |
| Language defaults to `und`, not `en`, in `writeEpub` and text import | yes |
| `writeEpub(spec, options)`; `target` belongs to the spec, callbacks do not | leaning yes |
| `ChapterPosition` → `Position`; `contentType` → `mediaType` everywhere; one spelling of TOC | yes |
| `ManifestItem.href` is the only `href` that is not an archive path | yes |
| Drop `Segment`, `extractStylesheetHrefs`, `posix*`, `titleFromFilename`, `Book.warn` | yes |
| `tokenize` and `walkHtml` outside the contract | yes |
| `chunkIndexAt` for anything with a range; export `blockInlines`, `comparePositions` | yes |
| Refinements as a list, so that `alternate-script` keeps its language | yes |
| Read and write metadata share their simple fields (`date`, `rights`, `series`) | maybe |
| One rule for absent values: `''` and `[]` when reading, no key when writing | maybe |
| `line`, `rule`, `href` on warnings, and a table of the codes | maybe |
| Kept and built chapters as two types | maybe |
| `ArrayBuffer` in `parse` | later |
