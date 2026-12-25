# Writer release checklist

Use this checklist for every minor release that changes `@abfcode/spine/write`.

## Automated

- [ ] `pnpm verify:release` completes without skipped or unexplained failures
- [ ] Independent fast fingerprint gate passes and its negative controls still
      fail for detached relationships (`pnpm verify:fidelity` + `pnpm test`)
- [ ] All 500 corpus books preserve the relationship graph on the first and
      second rewrite; EPUBCheck 5.4.0 passes both outputs with warnings fatal
- [ ] Real Chrome preserves computed styles and pixels, and detects the
      deliberately detached-stylesheet mutant (`pnpm verify:fidelity:render`)
- [ ] Performance, memory, and scale gates pass without loosening baselines
- [ ] Stryker's writer/parser report has been reviewed (focus changed ranges
      with `STRYKER_FILES` when a whole-module pass is impractical); new
      survivors are explained or converted into tests before release
- [ ] Manually dispatch `CI` on the exact release commit; Bun, Deno,
      EPUBCheck, real-Chrome, and browser-performance jobs are green
- [ ] Changed-file control-byte sweep reports zero bytes
- [ ] Packed-package TypeScript consumer and Node runtime smoke pass
- [ ] Manually dispatch `EPUB fidelity corpus` on the exact release commit and
      watch the complete two-pass/EPUBCheck job to a green conclusion
- [ ] No unexplained diff in `corpus/results/fidelity.json` or other baselines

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
