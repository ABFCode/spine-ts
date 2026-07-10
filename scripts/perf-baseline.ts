// Perf regression tracking (docs/PLAN-hardening-1.0.md §9). The bench prints
// numbers; nothing FAILS when they regress. This measures the corpus
// (median-of-N, same protocol as the browser bench) and compares against a
// committed baseline — normalized as RATIOS between books, so a faster or
// slower machine cancels out and only spine's own relative behavior is
// compared. Absolute times are recorded for information, never compared.
//
//   pnpm verify:perf                    # compare vs committed baseline
//   UPDATE_PERF=1 pnpm verify:perf      # re-baseline after a reviewed change
//
// Thresholds: a book×task ratio > baseline×1.5 fails (regression), > ×1.3
// warns. Nightly CI lane — runner noise is why the bar is generous and the
// unit is a ratio, not milliseconds. The `metadata` task is sub-millisecond
// (fixed overhead that doesn't scale with the reference), so it can shift
// across machines without a real regression — it WARNS but never fails.
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '../src/book'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const baselinePath = join(root, 'corpus/perf-baseline.json')
const UPDATE = process.env.UPDATE_PERF === '1'
// the unit everything is expressed in: alice full-extract
const REFERENCE = 'alice.epub'

const fixtures = readdirSync(join(root, 'test/fixtures'))
  .filter((f) => f.endsWith('.epub'))
  .sort()
  .map((f) => ({ name: f, bytes: new Uint8Array(readFileSync(join(root, 'test/fixtures', f))) }))

const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
function time(fn: () => void, iters: number): number {
  fn() // warmup
  const samples: number[] = []
  for (let i = 0; i < iters; i++) {
    const t0 = performance.now()
    fn()
    samples.push(performance.now() - t0)
  }
  return median(samples)
}

const TASKS: Record<string, (bytes: Uint8Array) => void> = {
  metadata: (b) => void parse(b),
  extract: (b) => void parse(b).chunks({ mode: 'size', maxChars: 2000 }),
  chapters: (b) => void parse(b).chapters(),
}

// measure everything in ms first. Small books run sub-20ms and are jittery,
// so give them many more iterations to stabilize the median (the unit itself
// is a small book — a noisy reference would poison every ratio).
const ms: Record<string, Record<string, number>> = {}
for (const { name, bytes } of fixtures) {
  const big = bytes.byteLength > 1_500_000
  ms[name] = {}
  for (const [task, fn] of Object.entries(TASKS)) {
    const iters = task === 'metadata' ? 101 : big ? 11 : 51
    ms[name][task] = time(() => fn(bytes), iters)
  }
}

const unit = ms[REFERENCE]?.extract
if (!unit || unit <= 0) {
  console.error(`perf-baseline: reference ${REFERENCE} missing`)
  process.exit(2)
}

// express as ratios to the reference (machine-speed cancels)
const current: Record<string, Record<string, number>> = {}
for (const [book, tasks] of Object.entries(ms)) {
  current[book] = {}
  for (const [task, v] of Object.entries(tasks)) current[book][task] = Math.round((1000 * v) / unit) / 1000
}

const fmt = (v: number) => (v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2))
console.log(`perf: unit = ${REFERENCE} extract = ${fmt(unit)}ms on this machine\n`)

if (UPDATE || !existsSync(baselinePath)) {
  writeFileSync(
    baselinePath,
    JSON.stringify({ reference: `${REFERENCE}:extract`, note: 'ratios to reference; absolute ms never compared', ratios: current }, null, 2) + '\n',
  )
  console.log('perf-baseline: wrote baseline')
  process.exit(0)
}

const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))
let fails = 0
let warns = 0
for (const [book, tasks] of Object.entries(current)) {
  for (const [task, ratio] of Object.entries(tasks)) {
    const was = baseline.ratios?.[book]?.[task]
    if (was === undefined || was === 0) continue
    if (book === REFERENCE && task === 'extract') continue // the unit itself is 1.0 by construction
    // Generous bars: this is a nightly lane on noisy shared runners, and the
    // unit is a ratio so only a genuine relative shift should trip it. Small
    // books still jitter even at 51 iters.
    const rel = ratio / was
    // metadata is too small/overhead-dominated to fail on cross-machine drift
    if (rel > 1.5 && task !== 'metadata') {
      fails++
      console.error(`  FAIL ${book} ${task}: ratio ${ratio} vs baseline ${was} (${((rel - 1) * 100).toFixed(0)}% slower)`)
    } else if (rel > 1.3) {
      warns++
      console.warn(`  warn ${book} ${task}: ratio ${ratio} vs baseline ${was} (+${((rel - 1) * 100).toFixed(0)}%)`)
    }
  }
}
console.log(`perf-baseline: ${fails} fail(s), ${warns} warning(s)`)
process.exit(fails > 0 ? 1 : 0)
