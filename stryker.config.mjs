// Mutation testing (docs/PLAN-hardening-1.0.md §8): 2,786 tests measure the
// code; Stryker measures the tests. It rewrites src/ with small mutations
// (flip a condition, drop a call, change a boundary) and reports which the
// suite fails to catch — the surviving mutants are the blind spots.
//
// Heavy lane: `pnpm verify:mutation`, and a monthly CI job. NOT a gate —
// mutation-score gates rot into suppression; the process is to triage
// surviving mutants in core modules (kill with a test or annotate why
// equivalent) and ratchet the committed baseline (corpus/mutation-baseline.json).
//
// Core-first: the default mutate set targets the modules the phase reviews
// kept finding real bugs near — zip, tokenizer, opf/toc fallbacks, the
// splitter, and resolveSpec validation. Widen with STRYKER_ALL=1.
const core = process.env.STRYKER_ALL
  ? ['src/**/*.ts']
  : [
      'src/zip.ts',
      'src/container.ts',
      'src/opf.ts',
      'src/toc.ts',
      'src/fallback.ts',
      'src/read/text/split.ts',
      'src/read/text/rules.ts',
      'src/read/text/input.ts',
      'src/write/model.ts',
    ]

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  packageManager: 'pnpm',
  // explicit under pnpm's strict node_modules (plugin auto-discovery misses it)
  plugins: ['@stryker-mutator/vitest-runner'],
  testRunner: 'vitest',
  reporters: ['clear-text', 'html', 'json'],
  mutate: [...core, '!src/**/*.test.ts'],
  // heavy suites (roundtrip generator, wild-corpus-free) run per mutant; keep
  // the runner lean and let Stryker parallelize across cores
  concurrency: Math.max(1, (await import('node:os')).cpus().length - 1),
  // Skip STATIC mutants (module-level constants — regex/table literals). They
  // are ~53% of mutants but 92% of the runtime (each forces a full test run,
  // un-isolatable), and they're the lowest-signal kind. Dropping them lets the
  // lane FINISH on a 2-4 core CI runner (the full run needs 15 cores / ~30min,
  // blowing the 60-min CI budget). Run the full set locally with
  // STRYKER_STATIC=1 when you want the deep regex/constant analysis.
  ignoreStatic: process.env.STRYKER_STATIC !== '1',
  incremental: true,
  incrementalFile: '.stryker-tmp/incremental.json',
  htmlReporter: { fileName: 'corpus/mutation/report.html' },
  jsonReporter: { fileName: 'corpus/mutation/report.json' },
  // A surviving mutant is a lead, not a build break — thresholds inform, the
  // ratcheted baseline is the real signal.
  thresholds: { high: 90, low: 70, break: null },
  timeoutMS: 20000,
}
