// Mutational fuzzer (docs/PLAN-hardening-1.0.md §7a). The existing generative
// fuzz (test/fuzz.test.ts) invents STRINGS from a model of what input looks
// like; it cannot reach the binary/zip attack surface. This mutates REAL EPUB
// bytes — byte flips, truncation, splices, and structure-aware zip-field
// surgery (corrupting CRCs, sizes, offsets, methods) — seeded from the corpus,
// and drives the whole pipeline (parse → chapters → blocks → chunks). The
// property: no input, however mangled, throws anything but a typed SpineError,
// and every parse stays within a time budget.
//
// The run is TIME-bounded (predictable for CI) with an iteration ceiling as
// a backstop; FUZZ_SEED + FUZZ_ITERS reproduce a run exactly. On a finding it
// minimizes the input and writes the repro to .fuzz-findings/.
//
// Usage (heavy lane, nightly CI): pnpm verify:fuzz
//   FUZZ_TIME_MS=600000 pnpm verify:fuzz             # 10-minute deep run
//   FUZZ_ITERS=200000 FUZZ_SEED=1 pnpm verify:fuzz   # iteration-bounded
import { readFileSync, writeFileSync, mkdirSync, readdirSync, existsSync, statSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse, isSpineError } from '../test/engine'
import { exerciseBook } from '../test/exercise'
import { openBook } from '../src/api/openBook'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ITERS = Number(process.env.FUZZ_ITERS ?? Infinity)
const TIME_MS = Number(process.env.FUZZ_TIME_MS ?? 60_000)
const SEED = Number(process.env.FUZZ_SEED ?? 0x5719) || 1
const PER_INPUT_BUDGET_MS = Number(process.env.FUZZ_BUDGET_MS ?? 2_000)

// mulberry32 — deterministic PRNG (same family as the generative fuzz)
function prng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const rand = prng(SEED)
const rint = (n: number) => Math.floor(rand() * n)

// ── seeds: fixture epubs + a sample of cached wild books ─────────────────────
function seeds(): { name: string; bytes: Uint8Array }[] {
  const out: { name: string; bytes: Uint8Array }[] = []
  // Sorted, fixtures-first: readdirSync order is NOT stable across machines,
  // so canonicalize it — a given FUZZ_SEED must explore the same byte stream
  // everywhere. Fixtures are always present (so CI, which has no cache, is
  // fully reproducible); the optional cache adds local diversity and, when
  // present, extends the pool deterministically after the fixtures.
  const fx = join(root, 'test/fixtures')
  for (const f of readdirSync(fx).filter((n) => n.endsWith('.epub')).sort()) {
    out.push({ name: f, bytes: new Uint8Array(readFileSync(join(fx, f))) })
  }
  const cache = process.env.SPINE_CORPUS_DIR || join(root, 'corpus/cache')
  if (existsSync(cache)) {
    for (const src of readdirSync(cache).sort()) {
      const dir = join(cache, src)
      if (!statSync(dir).isDirectory()) continue
      const epubs = readdirSync(dir).filter((n) => n.endsWith('.epub')).sort()
      // a handful per source keeps the seed set diverse without loading GBs
      for (const f of epubs.slice(0, 6)) out.push({ name: `${src}/${f}`, bytes: new Uint8Array(readFileSync(join(dir, f))) })
    }
  }
  return out
}

// ── mutation strategies ──────────────────────────────────────────────────────
const u32le = (b: Uint8Array, p: number, v: number) => {
  b[p] = v & 0xff
  b[p + 1] = (v >> 8) & 0xff
  b[p + 2] = (v >> 16) & 0xff
  b[p + 3] = (v >>> 24) & 0xff
}

/** Structure-aware: corrupt central-directory field(s) — the surface H3's
 *  bomb defense guards, exercised adversarially. */
function zipSurgery(b: Uint8Array): Uint8Array {
  const out = b.slice()
  // scan for central-directory signatures (PK\x01\x02) and clobber a field
  const sites: number[] = []
  for (let i = 0; i + 4 < out.length && sites.length < 64; i++) {
    if (out[i] === 0x50 && out[i + 1] === 0x4b && out[i + 2] === 0x01 && out[i + 3] === 0x02) sites.push(i)
  }
  if (sites.length === 0) return byteFlips(out) // no CD found — fall back
  const p = sites[rint(sites.length)]
  // offsets into the central-directory header of juicy fields
  const field = [10, 16, 20, 24, 28, 42][rint(6)] // method, crc, compSize, uncompSize, nameLen, localOffset
  if (field === 10) out[p + 10] = [0, 8, 99, 0xff][rint(4)] // compression method
  else u32le(out, p + field, [0, 1, 0xffffffff, rint(0x7fffffff)][rint(4)])
  return out
}

function byteFlips(b: Uint8Array): Uint8Array {
  const out = b.slice()
  const n = 1 + rint(8)
  for (let i = 0; i < n && out.length > 0; i++) {
    const at = rint(out.length)
    out[at] = rand() < 0.5 ? out[at] ^ (1 << rint(8)) : rint(256)
  }
  return out
}

function truncate(b: Uint8Array): Uint8Array {
  return b.slice(0, rint(b.length + 1))
}

function splice(b: Uint8Array): Uint8Array {
  const at = rint(b.length + 1)
  if (rand() < 0.5) {
    // delete a run
    const len = 1 + rint(64)
    return new Uint8Array([...b.slice(0, at), ...b.slice(at + len)])
  }
  // insert a run of random bytes
  const ins = new Uint8Array(1 + rint(64)).map(() => rint(256))
  return new Uint8Array([...b.slice(0, at), ...ins, ...b.slice(at)])
}

const STRATEGIES: ((b: Uint8Array) => Uint8Array)[] = [byteFlips, truncate, splice, zipSurgery, zipSurgery]
const mutate = (b: Uint8Array): Uint8Array => STRATEGIES[rint(STRATEGIES.length)](b)

// ── the property: only SpineError, within budget ────────────────────────────
type Outcome = { ok: true } | { ok: false; kind: 'throw' | 'timeout'; detail: string }

function exercise(bytes: Uint8Array): Outcome {
  const t0 = performance.now()
  try {
    const book = parse(bytes)
    // drive the whole pipeline — mutated metadata/spine feed every accessor
    book.chapters()
    for (let i = 0; i < book.spine.length && i < 50; i++) book.blocks(i)
    exerciseBook(openBook(bytes))
  } catch (e) {
    if (!isSpineError(e)) return { ok: false, kind: 'throw', detail: `${(e as Error).name}: ${(e as Error).message}` }
  }
  const ms = performance.now() - t0
  if (ms > PER_INPUT_BUDGET_MS) return { ok: false, kind: 'timeout', detail: `${Math.round(ms)}ms` }
  return { ok: true }
}

/** Shrink a failing input while it still fails the SAME way (same kind AND
 *  same detail — so a truncation that swaps one crash for another isn't
 *  mistaken for the original finding). */
function minimize(bytes: Uint8Array, kind: string, detail: string): Uint8Array {
  let best = bytes
  let improved = true
  let guard = 0
  while (improved && guard++ < 40) {
    improved = false
    for (const frac of [0.5, 0.75, 0.9]) {
      const cand = best.slice(0, Math.floor(best.length * frac))
      const o = exercise(cand)
      if (!o.ok && o.kind === kind && o.detail === detail) {
        best = cand
        improved = true
        break
      }
    }
  }
  return best
}

// ── run ──────────────────────────────────────────────────────────────────────
const pool = seeds()
if (pool.length === 0) {
  console.error('fuzz-mutate: no seed epubs found in test/fixtures')
  process.exit(2)
}
const deadline = performance.now() + TIME_MS
console.log(
  `fuzz-mutate: seed ${SEED}, ${pool.length} seeds, ${Number.isFinite(ITERS) ? ITERS + ' iters' : Math.round(TIME_MS / 1000) + 's'}, budget ${PER_INPUT_BUDGET_MS}ms/input`,
)

let findings = 0
let i = 0
for (; i < ITERS; i++) {
  if ((i & 0xf) === 0 && performance.now() > deadline) break // time backstop, checked cheaply
  const seed = pool[rint(pool.length)]
  const mutant = mutate(seed.bytes)
  const outcome = exercise(mutant)
  if (!outcome.ok) {
    findings++
    const minimal = minimize(mutant, outcome.kind, outcome.detail)
    mkdirSync(join(root, '.fuzz-findings'), { recursive: true })
    const file = join(root, '.fuzz-findings', `finding-${SEED}-${i}-${outcome.kind}.epub`)
    writeFileSync(file, minimal)
    console.error(
      `  FINDING #${findings} @iter ${i} from ${seed.name}: ${outcome.kind} — ${outcome.detail}\n` +
        `    minimized ${mutant.length}→${minimal.length} bytes → ${file}`,
    )
    if (findings >= 20) {
      console.error('  stopping after 20 findings')
      break
    }
  }
}

const secs = (TIME_MS - (deadline - performance.now())) / 1000
console.log(`fuzz-mutate: done — ${i} iters in ${secs.toFixed(1)}s (${Math.round(i / secs)}/s), ${findings} finding(s)`)
process.exit(findings > 0 ? 1 : 0)
