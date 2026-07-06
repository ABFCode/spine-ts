# Changelog

## 0.3.0 — 2026-07-05

General-purpose API surface.

### Added

- **Chapters API**: `book.chapters(opts?)` and lazy `book.iterChapters(opts?)`.
  Default `'toc'` granularity cuts at TOC targets — several chapters inside
  one file and chapters spanning several files both come out right — and
  degrades automatically to `'spine'` (one chapter per document) when the TOC
  is unusable. Options: `granularity`, `maxDepth`, `titleSource`
  (`auto`/`toc`/`heading`/`filename`/`none`), `titleFallback`, `text`.
  Each chapter carries `title`, `text`, `href`, and `start`/`end` block
  positions.
- **Public `TextOptions`**: `preserveLineBreaks`, `includeHeadings`,
  `headingMarkers`, `includeListMarkers`, `includeHorizontalRules` — accepted
  via `ChunkingOptions.text` and `ChapterOptions.text`; `blockToText`,
  `blocksToText`, `resolveTextOptions`, and `DEFAULT_TEXT_OPTIONS` are
  exported.
- **Table completeness**: `colspan`/`rowspan` on cells (when > 1); nested
  tables attach to their containing cell (`cell.tables`) instead of
  corrupting the outer table's rows.
- Images wrapped in a link now carry the link's `href`.
- `docs/API.md` reference and a rewritten README.

## 0.2.0 — 2026-07-05

Correctness & robustness release. Breaking notes are marked.

### Fixed

- Text extraction (`blockToText`, chunk text, table cells, figure captions,
  heading-derived TOC labels) no longer injects a space after every inline
  run: `(<i>sic</i>)` now extracts as `(sic)` instead of `( sic )`. Inline
  texts have carried their own separator spaces since 0.1.1. **Breaking**
  for consumers comparing extracted text against stored copies.
- `Book.chunks(opts)` no longer returns a stale cache when called again with
  different chunking options; results are cached per options.
- `stableId` upgraded from a 32-bit to a 53-bit hash (cyrb53). At 32 bits a
  ~10k-chunk book had a ~1% chance of two chunks sharing an id. **Breaking**:
  all generated chunk/TOC ids change.

### Added

- Typed errors: `SpineError` with a stable `code`
  (`empty_input`, `invalid_zip`, `malformed_container`, `malformed_opf`,
  `malformed_toc`, `drm_encrypted`, ...), plus `isSpineError(e, code?)`.
  All error exports now reachable from the package root.
- Malformed-XML recovery: DOMParser's silent `<parsererror>` documents are
  now detected for container.xml, OPF, and NCX. A sanitization pass repairs
  the common real-world malformations (raw ampersands, HTML-only named
  entities, illegal control characters) and emits a warning; structurally
  broken files degrade to the existing fallback scaffolding instead of
  silently producing empty books.
- Input validation: empty input throws `empty_input`; non-zip bytes throw
  `invalid_zip` (with `cause`) instead of a raw fflate exception.
- Text decoding: UTF-16 LE/BE documents (BOM-detected) and UTF-8 BOMs are
  now decoded correctly.
- DRM detection: encrypted spine documents throw `drm_encrypted`; encrypted
  non-spine resources emit a `drm` warning; font obfuscation
  (IDPF/Adobe algorithms) is recognized and ignored.

## 0.1.1 — 2026-07-05

- Fixed: inline text runs no longer lose the whitespace separating them from
  adjacent inline elements (`what <em>are</em> you` was parsed as
  `whatareyou`). Boundary spaces are preserved in inline texts; formatting
  whitespace between blocks is still dropped, and `<pre>` whitespace is
  preserved verbatim.

## 0.1.0

- Initial release: EPUB parsing (container/OPF/NCX/nav), structured blocks,
  chunking, anchors, fallback recovery. TypeScript port of Spine (Go).
