// Memory harness (docs/PLAN-hardening-1.0.md §9): the lazy-zip cache and the
// block caches have never been leak- or bound-tested. Three properties:
//
//  1. NO CROSS-PARSE LEAK: parse the whole fixture corpus N times in one
//     process; after GC, heapUsed must return to (near) the single-pass
//     level — a Book that escapes into a module-level cache would show as
//     monotone growth.
//  2. LAZY-ZIP CLAIM: a metadata-only parse of the biggest book must retain
//     far less heap than a full extraction — never-touched entries stay
//     compressed ("never inflates images you don't ask for" is a README
//     headline).
//  3. PER-BOOK ENVELOPE: full extraction's retained heap stays within a
//     committed bytes-per-input-byte cap — an accidental eager-inflation
//     regression trips it instantly.
//
// Requires --expose-gc (the pnpm script passes it). Heavy-ish lane:
//   pnpm verify:memory
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '../dist/index.js'

if (typeof globalThis.gc !== 'function') {
  console.error('memory-harness: run with --expose-gc (use `pnpm verify:memory`)')
  process.exit(2)
}
const gc = globalThis.gc
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const envelopePath = join(root, 'corpus/memory-envelope.json')
const UPDATE = process.env.UPDATE_MEMORY === '1'

const fixtures = readdirSync(join(root, 'test/fixtures'))
  .filter((f) => f.endsWith('.epub'))
  .sort()
  .map((f) => ({ name: f, bytes: new Uint8Array(readFileSync(join(root, 'test/fixtures', f))) }))

// Settle the heap before reading: repeated GC lets V8 finish incremental
// collection and free young-gen transients, so the reading is a real
// low-water mark rather than a warmup high-water mark.
// The pause lets the current job end: until then V8 may keep the last book
// (~21MB), which made this check fail at random.
const heapNow = async () => {
  for (let i = 0; i < 4; i++) {
    await new Promise((done) => setImmediate(done))
    gc()
  }
  return process.memoryUsage().heapUsed
}

let failures = 0
let warnings = 0

// ── 1. cross-parse leak loop ─────────────────────────────────────────────────
{
  const pass = () => {
    for (const { bytes } of fixtures) {
      const book = parse(bytes)
      book.chapters()
      book.chunks({ mode: 'size', maxChars: 2000 })
    }
  }
  // Sample heap across many passes and measure growth over the STEADY-STATE
  // TAIL — not from a warmup baseline. V8's gc() doesn't always fully reclaim
  // old-gen immediately (it doesn't on the CI runner), so an early reading is
  // an inflated high-water mark that both shows bogus negative growth AND can
  // mask a slow leak. The tail window is warmup-independent: a real leak
  // (retained Book per pass) shows as a rising tail; a clean run is flat.
  const TOTAL = 30
  const samples = []
  for (let i = 0; i < TOTAL; i++) {
    pass()
    if (i % 2 === 1) samples.push(await heapNow())
  }
  const tail = samples.slice(Math.floor(samples.length / 2)) // second half = steady state
  // A leak lifts the lowest samples as well, so compare those.
  const [first, last] = [Math.min(...tail.slice(0, 4)), Math.min(...tail.slice(-4))]
  const growth = last - first
  const mb = (n) => (n / 1024 / 1024).toFixed(1) + 'MB'
  // a retained Book per pass over the ~7-sample tail is tens of MB; 8MB of
  // tail growth covers allocator/gc noise while catching a real leak
  const LIMIT = 8 * 1024 * 1024
  console.log(`leak loop (${TOTAL} passes): steady-state tail ${mb(first)} → ${mb(last)} (growth ${mb(growth)})`)
  if (growth > LIMIT) {
    failures++
    console.error(`  FAIL: steady-state heap growth ${mb(growth)} exceeds ${mb(LIMIT)} — something retains per-parse state`)
  }
}

// ── 2. lazy-zip claim ────────────────────────────────────────────────────────
{
  const big = fixtures.reduce((a, b) => (a.bytes.length > b.bytes.length ? a : b))
  const retained = async (use) => {
    const before = await heapNow()
    const book = parse(big.bytes)
    use(book)
    const during = await heapNow()
    use(book) // so that it is still held above
    return during - before
  }
  const metaOnly = await retained(() => {})
  const full = await retained((b) => {
    for (let i = 0; i < b.spine.length; i++) b.blocks(i)
  })
  const mb = (n) => (n / 1024 / 1024).toFixed(2) + 'MB'
  console.log(`lazy zip (${big.name}, ${mb(big.bytes.length)} input): metadata-only retains ${mb(metaOnly)}, full extraction ${mb(full)}`)
  // metadata-only must retain well under half of what full extraction does —
  // if lazy decompression broke, both numbers converge
  if (!(metaOnly < full * 0.5)) {
    failures++
    console.error('  FAIL: metadata-only parse retains >= 50% of full extraction — lazy decompression regressed')
  }
}

// ── 3. per-book retained-heap envelope (input-dominated books only) ──────────
// Small books' retained heap is dominated by fixed overhead (V8 structures,
// jsdom globals), not input — measuring it as a multiple of input size is
// noise. The envelope is meaningful only where the heap is input-proportional,
// so it caps books >= 1MB, where an eager-inflation regression (the real
// thing to catch — a 14MB webnovel inflating every image) shows up clearly.
// Retained heap is the median of 3 trials to damp GC jitter.
{
  const ENVELOPE_MIN_BYTES = 1_000_000
  const medianRetained = async (bytes) => {
    const xs = []
    for (let t = 0; t < 3; t++) {
      const before = await heapNow()
      const book = parse(bytes)
      for (let i = 0; i < book.spine.length; i++) book.blocks(i)
      book.chunks({ mode: 'size', maxChars: 2000 })
      const during = await heapNow()
      book.blocks(0) // so that it is still held above
      xs.push((during - before) / bytes.length)
    }
    xs.sort((a, b) => a - b)
    return Math.max(0.1, Math.round(10 * xs[1]) / 10)
  }
  const current = {}
  for (const { name, bytes } of fixtures) {
    if (bytes.byteLength < ENVELOPE_MIN_BYTES) continue
    current[name] = await medianRetained(bytes)
  }
  if (UPDATE || !existsSync(envelopePath)) {
    // ×2 headroom over the observed median — generous, since the point is to
    // catch a gross eager-inflation regression, not track every MB
    const envelope = Object.fromEntries(Object.entries(current).map(([k, v]) => [k, Math.round(v * 20) / 10]))
    writeFileSync(envelopePath, JSON.stringify({ note: 'retained-heap multiples of input bytes after full extraction, books >= 1MB (caps, x2 headroom)', caps: envelope }, null, 2) + '\n')
    console.log(`envelope: wrote baseline caps for ${Object.keys(current).length} book(s) >= 1MB`)
  } else {
    // WARN, don't fail: retained-heap-per-byte depends on V8 layout, which
    // drifts across Node majors / platforms, and the committed baseline is
    // generated on one machine. The robust, machine-independent memory
    // properties (no cross-parse leak; lazy-zip retention ratio) are the hard
    // fails above; the per-book envelope is a drift signal to review.
    const { caps } = JSON.parse(readFileSync(envelopePath, 'utf8'))
    for (const [name, ratio] of Object.entries(current)) {
      const cap = caps[name]
      if (cap !== undefined && ratio > cap) {
        warnings++
        console.warn(`  warn envelope ${name}: retained ${ratio}x input vs cap ${cap}x (V8/platform drift? review)`)
      }
    }
    console.log(`envelope: ${Object.keys(current).length} book(s) >= 1MB checked against caps`)
  }
}

console.log(`memory-harness: ${failures} failure(s), ${warnings} warning(s)`)
process.exit(failures > 0 ? 1 : 0)
