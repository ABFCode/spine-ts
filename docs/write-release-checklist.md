# Writer release checklist

Use this checklist for every minor release that changes `@abfcode/spine/write`.

## Automated

- [ ] `pnpm build`
- [ ] `pnpm test`
- [ ] `node scripts/check-parser-size.mjs`
- [ ] `pnpm conformance` (epubcheck 5.1.0, warnings fail)
- [ ] `node scripts/smoke.mjs`
- [ ] Bun and Deno smoke jobs green in CI
- [ ] Changed-file control-byte sweep reports zero bytes
- [ ] `npm pack --dry-run` contains both parser and writer declarations/bundles

## Manual reader smoke

Generate the conformance books with `pnpm conformance`, then open at least the
minimal, full-metadata, RTL/fixed-layout, EPUB2, and normalized-real-book cases.

- [ ] Apple Books: opens, TOC navigates, cover/metadata look correct
- [ ] Calibre: opens, TOC navigates, EPUB2 and EPUB3 metadata look correct
- [ ] Thorium: opens, landmarks/page list and RTL direction behave correctly
- [ ] Record any reader-specific exception before release

## Release

- [ ] `package.json` and `src/version.ts` versions match
- [ ] CHANGELOG and ROADMAP are current
- [ ] No AI-attribution or co-author trailers anywhere
- [ ] Commit, tag `vX.Y.Z`, push main and tag
- [ ] Create the GitHub release from reviewed notes
- [ ] Leave npm publishing to the repository owner
