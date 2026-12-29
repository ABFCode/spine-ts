// Wild-corpus invariant runner (docs/PLAN-hardening-1.0.md §4). Parses every
// cached book, asserts the invariants the fast suite proves on small inputs
// (reusing test/checkers.ts), and writes ONE deterministic line per book to a
// committed results file. A version-to-version behavior change is then a git
// diff of that file — the closest thing to synthetic user bug reports.
//
// Failure model (what makes verify:corpus exit 1):
//   - a hard invariant VIOLATION: a non-typed throw from parse (a crash), a
//     chapter-partition break, or a per-book time-budget overrun;
//   - a STRUCTURAL diff vs the committed baseline (status/chapters/spine/toc/
//     warnings/round-trip changed) — a spine behavior change;
//   - a book added to or removed from the set vs the baseline.
// What does NOT fail (recorded, or warned only):
//   - typed SpineErrors (DRM, genuinely broken archives) — recorded as data;
//   - a textSha1-only diff — the upstream file was regenerated, not a spine
//     regression — warned so CI doesn't flap on Project Gutenberg re-renders;
//   - a round-trip (writer) hiccup — recorded in the `rt` field, never a
//     hard violation, since the writer is experimental and independent of the
//     parser's own contract.
//
// NOTE (scaling): execution is sequential and the time budget is measured
// post-hoc, so it records a slow book but cannot interrupt a true hang. That
// is safe for the current bounded corpus; growing past a few thousand books
// should move each parse into a worker with a kill-timeout (plan §4b).
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '../test/engine'
import { blocksToXhtml } from '../src/write/xhtmlWriter'
import { parseXhtmlBlocks } from '../src/xhtml'
import { flattenToc } from '../src/toc'
import { isSpineError } from '../src/errors'
import { assertChapterPartition } from '../test/checkers'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cacheDir = process.env.SPINE_CORPUS_DIR || join(root, 'corpus', 'cache')
const resultsDir = join(root, 'corpus', 'results')
const UPDATE = process.env.UPDATE_CORPUS === '1'
const PER_BOOK_BUDGET_MS = Number(process.env.SPINE_CORPUS_BUDGET_MS ?? 20_000)

// Known parser warning codes. A code outside this set is a "novel warning" —
// surfaced in the summary as an investigation lead, not a hard failure.
const KNOWN_WARNINGS = new Set([
  'container', 'content', 'opf', 'metadata', 'spine', 'toc', 'resource',
  'viewport', 'cover', 'nav', 'ncx', 'drm', 'encryption',
])

const sha1 = (s: string) => createHash('sha1').update(s, 'utf8').digest('hex')
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

interface BookResult {
  id: string
  status: string // 'ok' | 'error:<code>' | 'VIOLATION'
  warnings: string
  chapters: number
  tocDepth: number
  spine: number
  roundtrip: string // '<n>/<m>' sampled block counts, or 'throw', or '-'
  textSha1: string
}

/** The tab-joined results line. */
const lineOf = (r: BookResult) =>
  `${r.id}\t${r.status}\t${r.warnings}\tch=${r.chapters}\ttoc=${r.tocDepth}\tspine=${r.spine}\trt=${r.roundtrip}\t${r.textSha1}`

/** Everything on the line except the trailing textSha1 — the part a spine
 *  regression moves. A textSha1-only delta is upstream content drift. */
const structuralOf = (line: string) => line.slice(0, line.lastIndexOf('\t'))

/** Sampled round-trip: blocksToXhtml∘parse on the page with the most blocks.
 *  Returns a recordable summary, never throws — writer limitations must not
 *  fail the parser's regression net. */
function roundtripSample(book: ReturnType<typeof parse>): string {
  const longest = book.spine.reduce((best, _, i) => (book.blocks(i).length > book.blocks(best).length ? i : best), 0)
  const blocks = book.spine.length > 0 ? book.blocks(longest) : []
  if (blocks.length === 0) return '-'
  try {
    const baseHref = book.spine[longest].href
    return `${blocks.length}/${parseXhtmlBlocks(blocksToXhtml(blocks, { baseHref }), { baseHref }).length}` // structural drift shows as a count change
  } catch {
    return 'throw'
  }
}

function summarizeBook(id: string, bytes: Uint8Array): BookResult {
  const t0 = performance.now()
  const base: BookResult = {
    id, status: 'ok', warnings: '', chapters: 0, tocDepth: 0, spine: 0, roundtrip: '-', textSha1: '',
  }
  let book: ReturnType<typeof parse>
  try {
    book = parse(bytes)
  } catch (e) {
    if (isSpineError(e)) return { ...base, status: `error:${e.code}` }
    throw e // non-typed throw = a real crash = hard violation
  }
  assertChapterPartition(book) // pure parser contract — throws = hard violation
  const chapters = book.chapters()
  const toc = flattenToc(book.toc)
  const result: BookResult = {
    id,
    status: 'ok',
    warnings: [...new Set(book.warnings.map((w) => w.code))].sort().join('|'),
    chapters: chapters.length,
    tocDepth: toc.reduce((m, t) => Math.max(m, t.depth), 0),
    spine: book.spine.length,
    roundtrip: roundtripSample(book),
    textSha1: sha1(chapters.map((c) => c.text).join('\n\n')).slice(0, 16),
  }
  const ms = Math.round(performance.now() - t0)
  if (ms > PER_BOOK_BUDGET_MS) throw new Error(`over time budget: ${ms}ms > ${PER_BOOK_BUDGET_MS}ms`)
  return result
}

// ── gather cached books (verifying the fetch lock where present) ────────────
function loadLock(): Record<string, { sha256: string }> {
  const p = join(cacheDir, 'lock.json')
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : {}
}
const lock = loadLock()

function cachedBooks(): { source: string; id: string; path: string }[] {
  const out: { source: string; id: string; path: string }[] = []
  if (!existsSync(cacheDir)) return out
  for (const source of readdirSync(cacheDir)) {
    const dir = join(cacheDir, source)
    if (!statSync(dir).isDirectory()) continue
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.epub'))) {
      out.push({ source, id: f.replace(/\.epub$/, ''), path: join(dir, f) })
    }
  }
  return out
}

const books = cachedBooks()
if (books.length === 0) {
  // A heavy lane that checks nothing must fail loudly, never pass vacuously —
  // an empty cache (e.g. a blocked fetch in CI) is a broken setup, not a pass.
  console.error('corpus-run: no cached books. Run `node scripts/corpus-fetch.mjs` (or --snapshot) first.')
  process.exit(2)
}

const bySource = new Map<string, { source: string; id: string; path: string }[]>()
for (const b of books) {
  if (!bySource.has(b.source)) bySource.set(b.source, [])
  bySource.get(b.source)!.push(b)
}

mkdirSync(resultsDir, { recursive: true })
let violations = 0
let contentDrift = 0
let novelWarnings = 0
const errorHistogram = new Map<string, number>()

for (const [source, group] of bySource) {
  group.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
  const results: BookResult[] = []
  for (const { id, path } of group) {
    const bytes = new Uint8Array(readFileSync(path))
    // lock verification: a partial/tampered cache file is recorded, not parsed
    const expected = lock[`${source}/${id}`]?.sha256
    if (expected && sha256(bytes) !== expected) {
      console.error(`  cache mismatch  ${source}/${id} — sha256 differs from lock (partial download?)`)
      results.push({ id, status: 'error:cache_mismatch', warnings: '', chapters: 0, tocDepth: 0, spine: 0, roundtrip: '-', textSha1: '' })
      continue
    }
    try {
      results.push(summarizeBook(id, bytes))
    } catch (e) {
      violations++
      console.error(`  VIOLATION  ${source}/${id} — ${(e as Error).message}`)
      results.push({ id, status: 'VIOLATION', warnings: '', chapters: 0, tocDepth: 0, spine: 0, roundtrip: '-', textSha1: '' })
    }
  }
  for (const r of results) {
    if (r.status.startsWith('error:')) errorHistogram.set(r.status, (errorHistogram.get(r.status) ?? 0) + 1)
    for (const w of r.warnings.split('|')) if (w && !KNOWN_WARNINGS.has(w)) novelWarnings++
  }

  const body = results.map(lineOf).join('\n') + '\n'
  const outPath = join(resultsDir, `${source}.txt`)
  if (UPDATE || !existsSync(outPath)) {
    writeFileSync(outPath, body)
    console.log(`  wrote baseline ${source}.txt (${group.length} books)`)
    continue
  }

  // Compare against the committed baseline: set membership + structural diff,
  // with a textSha1-only delta treated as content drift (warn, don't fail).
  const baseLines = readFileSync(outPath, 'utf8').split('\n').filter(Boolean)
  const baseById = new Map(baseLines.map((l) => [l.split('\t')[0], l]))
  const curById = new Map(results.map((r) => [r.id, lineOf(r)]))
  const added = [...curById.keys()].filter((id) => !baseById.has(id))
  const removed = [...baseById.keys()].filter((id) => !curById.has(id))
  for (const id of added) console.error(`  ADDED    ${source}/${id} (not in baseline)`)
  for (const id of removed) console.error(`  REMOVED  ${source}/${id} (in baseline, absent now)`)
  violations += added.length + removed.length
  for (const [id, line] of curById) {
    const was = baseById.get(id)
    if (was === undefined || was === line) continue
    if (structuralOf(was) === structuralOf(line)) {
      contentDrift++ // only textSha1 moved
      console.warn(`  content-drift ${source}/${id} (textSha1 only — upstream re-render)`)
    } else {
      violations++
      console.error(`  CHANGED  ${source}/${id}\n    - ${was}\n    + ${line}`)
    }
  }
}

console.log(
  `corpus-run: ${books.length} books, ${violations} violation(s), ${contentDrift} content-drift, ${novelWarnings} novel-warning occurrence(s)`,
)
if (errorHistogram.size > 0) {
  console.log('  recorded errors: ' + [...errorHistogram].map(([k, v]) => `${k}×${v}`).join(' '))
}
process.exit(violations > 0 ? 1 : 0)
