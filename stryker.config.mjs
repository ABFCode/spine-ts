// Mutation testing (docs/PLAN-hardening-1.0.md §8): 2,800+ tests measure the
// code; Stryker measures the tests. It rewrites src/ with small mutations
// (flip a condition, drop a call, change a boundary) and reports which the
// suite fails to catch — the surviving mutants are the blind spots.
//
// Heavy lane: `pnpm verify:mutation`, run locally/on demand. NOT a gate —
// mutation-score gates rot into suppression; the process is to triage
// surviving mutants in core modules (kill with a test or annotate why
// equivalent) and ratchet the committed baseline (corpus/mutation-baseline.json).
//
// Core-first: the default mutate set targets the modules the phase reviews
// kept finding real bugs near — zip, tokenizer, opf/toc fallbacks, the
// splitter, and resolveSpec validation. Widen with STRYKER_ALL=1.
const requested = process.env.STRYKER_FILES?.split(',').map((file) => file.trim()).filter(Boolean)
const core = requested?.length
  ? requested
  : process.env.STRYKER_ALL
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
      'src/xhtml.ts',
      'src/write/documentMetadata.ts',
      'src/write/fromBook.ts',
      'src/write/model.ts',
      'src/write/xhtmlWriter.ts',
    ]

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  packageManager: 'pnpm',
  // explicit under pnpm's strict node_modules (plugin auto-discovery misses it)
  plugins: ['@stryker-mutator/vitest-runner'],
  testRunner: 'vitest',
  vitest: { configFile: 'stryker.vitest.config.ts' },
  // Stryker 9's sandbox preprocessor imports the removed TypeScript 5/6
  // compiler API. There are no project references or external tsconfig paths
  // to rewrite here, so point that optional preprocessing step at a deliberate
  // non-file; Vitest still loads the real root tsconfig inside the sandbox.
  tsconfigFile: 'stryker-no-tsconfig.json',
  reporters: ['clear-text', 'html', 'json'],
  mutate: [...core, '!src/**/*.test.ts'],
  // heavy suites (roundtrip generator, wild-corpus-free) run per mutant; keep
  // the runner lean and let Stryker parallelize across cores. This is a
  // LOCAL/on-demand audit (~30 min on a many-core box), not a CI lane, so it
  // runs the full mutant set; STRYKER_FAST=1 skips static mutants for a quick
  // look (won't match the committed baseline, which is full).
  concurrency: Number(process.env.STRYKER_CONCURRENCY) ||
    Math.max(1, (await import('node:os')).cpus().length - 1),
  ignoreStatic: process.env.STRYKER_FAST === '1',
  // the sandbox is a copy of the project; tests need none of these
  ignorePatterns: ['corpus/cache', '.conformance', '.epubcheck', '.fidelity-results', '.bench-fixtures'],
  incremental: true,
  incrementalFile: '.stryker-tmp/incremental.json',
  htmlReporter: { fileName: 'corpus/mutation/report.html' },
  jsonReporter: { fileName: 'corpus/mutation/report.json' },
  // A surviving mutant is a lead, not a build break — thresholds inform, the
  // ratcheted baseline is the real signal.
  thresholds: { high: 90, low: 70, break: null },
  timeoutMS: 20000,
  // some mutants never stop allocating; let the runner die, not the machine
  testRunnerNodeArgs: ['--max-old-space-size=1500'],
  maxTestRunnerReuse: 60,
}
