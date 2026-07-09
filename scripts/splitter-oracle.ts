// Splitter ground-truth oracle (docs/PLAN-hardening-1.0.md §5). Project
// Gutenberg publishes the same book as .txt AND .epub. The EPUB's TOC-cut
// chapters are a real-world ground truth for what the plain-text heuristic
// splitter SHOULD recover — at thousand-book scale, which 12 authored
// fixtures can't provide.
//
// For each id with both editions cached: run the ordered ruleset on the
// (boilerplate-stripped) text, then match detected break titles against the
// EPUB chapter titles. Aggregate into a calibration report — overall
// precision/recall plus per-rule hit and match rates — committed and diffable.
//
// IMPORTANT (per the plan): the EPUB chaptering is itself PG-generated and
// imperfect, and txt front-matter differs, so absolute precision/recall are
// noisy. This is EVIDENCE, not a contract: the numbers guide rule changes;
// the authored goldens remain the pinned behavior. What matters is the TREND
// across calibration changes — the committed baseline makes each change a
// reviewable delta.
//
// Usage (heavy lane):
//   node scripts/corpus-fetch.mjs --text     # fetch the .txt editions
//   pnpm verify:splitter                      # report + compare to baseline
//   UPDATE_ORACLE=1 pnpm verify:splitter      # accept a reviewed change
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '../src/book'
import { normalizeText } from '../src/read/text/input'
import { splitByRules } from '../src/read/text/split'
import { BUILTIN_RULES } from '../src/read/text/rules'
import { stripGutenberg } from '../src/read/text/boilerplate'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cacheDir = process.env.SPINE_CORPUS_DIR || join(root, 'corpus', 'cache')
const oracleDir = join(root, 'corpus', 'oracle')
const UPDATE = process.env.UPDATE_ORACLE === '1'

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 }
// Canonical Roman-numeral form only — so ordinary words that happen to use
// only {i,v,x,l,c,d,m} ("mix", "did", "civil", "mill") are NOT converted and
// mis-credited in the committed metrics.
const CANONICAL_ROMAN = /^m{0,3}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/
function romanToArabic(s: string): string {
  if (!CANONICAL_ROMAN.test(s)) return s
  let total = 0
  let prev = 0
  for (let i = s.length - 1; i >= 0; i--) {
    const v = ROMAN[s[i]]
    total += v < prev ? -v : v
    prev = v
  }
  return String(total)
}

/** Comparable key: lowercase, roman→arabic, alphanumeric words only. */
function normTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map(romanToArabic)
    .join(' ')
    .trim()
}

/** Fuzzy match at the TOKEN level: equal, or the shorter is a token-prefix of
 *  the longer ("chapter 1" ~ "chapter 1 the storm"). Token-prefix — not raw
 *  substring — so "chapter 1" does NOT match "chapter 10" (a char-substring
 *  false positive that inflated the committed metrics). */
function titlesMatch(a: string, b: string): boolean {
  if (!a || !b) return false
  const at = a.split(' ')
  const bt = b.split(' ')
  const [short, long] = at.length <= bt.length ? [at, bt] : [bt, at]
  return short.every((tok, i) => tok === long[i])
}

interface BookOracle {
  id: string
  epubChapters: number
  detected: number
  matched: number
  byRule: Record<string, { fired: number; matched: number }>
}

function oracleForBook(id: string, epubBytes: Uint8Array, txtBytes: Uint8Array): BookOracle | null {
  let epubTitles: string[]
  try {
    epubTitles = parse(epubBytes)
      .chapters()
      .map((c) => normTitle(c.title))
      .filter(Boolean)
  } catch {
    return null // unparseable epub — no ground truth
  }
  if (epubTitles.length === 0) return null

  const text = stripGutenberg(normalizeText(new TextDecoder().decode(txtBytes)), () => {}, id)
  const segments = splitByRules(text, BUILTIN_RULES, () => {}, id).filter((s) => s.title && s.rule)

  const epubRemaining = new Map<string, number>()
  for (const t of epubTitles) epubRemaining.set(t, (epubRemaining.get(t) ?? 0) + 1)

  const byRule: Record<string, { fired: number; matched: number }> = {}
  let matched = 0
  for (const seg of segments) {
    const rule = seg.rule!
    byRule[rule] ??= { fired: 0, matched: 0 }
    byRule[rule].fired++
    const key = normTitle(seg.title)
    // greedy match against an as-yet-unmatched epub title
    let hit: string | undefined
    for (const [t, n] of epubRemaining) {
      if (n > 0 && titlesMatch(key, t)) {
        hit = t
        break
      }
    }
    if (hit) {
      epubRemaining.set(hit, epubRemaining.get(hit)! - 1)
      byRule[rule].matched++
      matched++
    }
  }
  return { id, epubChapters: epubTitles.length, detected: segments.length, matched, byRule }
}

// ── gather id pairs (both .epub and .txt cached) ─────────────────────────────
const pairs: { source: string; id: string; epub: string; txt: string }[] = []
if (existsSync(cacheDir)) {
  for (const source of readdirSync(cacheDir)) {
    const dir = join(cacheDir, source)
    if (!statSync(dir).isDirectory()) continue
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.epub'))) {
      const id = f.replace(/\.epub$/, '')
      const txt = join(dir, `${id}.txt`)
      if (existsSync(txt)) pairs.push({ source, id, epub: join(dir, f), txt })
    }
  }
}
if (pairs.length === 0) {
  console.error('splitter-oracle: no .txt/.epub pairs cached. Run `node scripts/corpus-fetch.mjs --text` first.')
  process.exit(2)
}

mkdirSync(oracleDir, { recursive: true })
const bySource = new Map<string, typeof pairs>()
for (const p of pairs) (bySource.get(p.source) ?? bySource.set(p.source, []).get(p.source)!).push(p)

let violations = 0
for (const [source, group] of bySource) {
  group.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }))
  const rows: BookOracle[] = []
  for (const p of group) {
    const o = oracleForBook(p.id, new Uint8Array(readFileSync(p.epub)), new Uint8Array(readFileSync(p.txt)))
    if (o) rows.push(o)
  }

  // Metrics are computed only over GRADED books — those whose EPUB has real
  // chapter structure (>= 5 chapters) to validate against. A flat EPUB (e.g.
  // PG's Chinese titles are one big document) offers no ground truth, so
  // counting its detected breaks as unmatched would unfairly tank precision.
  // Ungraded books stay in the per-book data (their rule fires still prove the
  // rule runs on that script) but not in the rates.
  const GRADE_MIN = 5
  const graded = rows.filter((r) => r.epubChapters >= GRADE_MIN)
  const totalEpub = graded.reduce((n, r) => n + r.epubChapters, 0)
  const totalDetected = graded.reduce((n, r) => n + r.detected, 0)
  const totalMatched = graded.reduce((n, r) => n + r.matched, 0)
  const ruleAgg: Record<string, { fired: number; matched: number }> = {}
  for (const r of graded)
    for (const [rule, s] of Object.entries(r.byRule)) {
      ruleAgg[rule] ??= { fired: 0, matched: 0 }
      ruleAgg[rule].fired += s.fired
      ruleAgg[rule].matched += s.matched
    }
  // rules that only ever fired on ungraded books — exercised, but unvalidated
  const ungradedRules = new Set<string>()
  for (const r of rows.filter((x) => x.epubChapters < GRADE_MIN))
    for (const rule of Object.keys(r.byRule)) if (!(rule in ruleAgg)) ungradedRules.add(rule)
  const pct = (n: number, d: number) => (d === 0 ? '—' : ((100 * n) / d).toFixed(1) + '%')

  // committed report: per-book integer stats (stable/diffable) + a summary block
  const lines: string[] = []
  lines.push(`# splitter oracle — ${source} (${rows.length} pairs, ${graded.length} graded with >= ${GRADE_MIN} epub chapters)`)
  lines.push(`# precision (detected breaks that match a real chapter): ${pct(totalMatched, totalDetected)}`)
  lines.push(`# recall (real chapters recovered by the heuristic):      ${pct(totalMatched, totalEpub)}`)
  if (ungradedRules.size > 0) lines.push(`# exercised but unvalidated (only fired on flat-epub books): ${[...ungradedRules].sort().join(', ')}`)
  lines.push(`# per-rule  fired / matched / match-rate  (graded books only):`)
  for (const rule of Object.keys(ruleAgg).sort())
    lines.push(`#   ${rule.padEnd(16)} ${String(ruleAgg[rule].fired).padStart(6)} ${String(ruleAgg[rule].matched).padStart(6)}  ${pct(ruleAgg[rule].matched, ruleAgg[rule].fired)}`)
  lines.push(`# id\tepubCh\tdetected\tmatched\ttopRule`)
  for (const r of rows) {
    const topRule = Object.entries(r.byRule).sort((a, b) => b[1].fired - a[1].fired)[0]?.[0] ?? '-'
    lines.push(`${r.id}\t${r.epubChapters}\t${r.detected}\t${r.matched}\t${topRule}`)
  }
  const body = lines.join('\n') + '\n'
  const outPath = join(oracleDir, `${source}.txt`)

  console.log(`\n${source}: precision ${pct(totalMatched, totalDetected)}, recall ${pct(totalMatched, totalEpub)} over ${graded.length}/${rows.length} graded books`)
  // worst offenders as calibration leads
  const worstRecall = [...rows].filter((r) => r.epubChapters >= 5).sort((a, b) => a.matched / a.epubChapters - b.matched / b.epubChapters).slice(0, 5)
  const worstPrec = [...rows].filter((r) => r.detected >= 5).sort((a, b) => a.matched / a.detected - b.matched / b.detected).slice(0, 5)
  console.log('  under-split leads (low recall): ' + worstRecall.map((r) => `${r.id}(${r.matched}/${r.epubChapters})`).join(' '))
  console.log('  over-split leads (low precision): ' + worstPrec.map((r) => `${r.id}(${r.matched}/${r.detected})`).join(' '))

  if (UPDATE || !existsSync(outPath)) {
    writeFileSync(outPath, body)
    console.log(`  wrote baseline oracle/${source}.txt`)
  } else if (readFileSync(outPath, 'utf8') !== body) {
    console.error(`  oracle/${source}.txt changed vs baseline — review the calibration delta (UPDATE_ORACLE=1 to accept)`)
    violations++
  }
}

process.exit(violations > 0 ? 1 : 0)
