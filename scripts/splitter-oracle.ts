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
import {
  alignedDetected,
  cjkOrdinal,
  metricDeltas,
  normTitle,
  parseOracleRows,
  parseGuardRejection,
  summarizeMetrics,
  type GuardRejection,
} from './splitter-oracle-lib'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const cacheDir = process.env.SPINE_CORPUS_DIR || join(root, 'corpus', 'cache')
const oracleDir = join(root, 'corpus', 'oracle')
const UPDATE = process.env.UPDATE_ORACLE === '1'

interface BookOracle {
  id: string
  epubChapters: number
  detected: number
  matched: number
  byRule: Record<string, { fired: number; matched: number }>
  cjkOrdinals: number[]
  rejections: GuardRejection[]
}

interface ClassificationFile {
  schemaVersion: number
  source: string
  books: Record<string, {
    role: 'lead' | 'positive-control'
    metric: 'include' | 'exclude'
    classification: string
    note: string
  }>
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
  const rejections: GuardRejection[] = []
  const segments = splitByRules(text, BUILTIN_RULES, (code, message) => {
    if (code !== 'weak_rule_skipped') return
    const rejection = parseGuardRejection(message)
    if (rejection) rejections.push(rejection)
  }, id).filter((s) => s.title && s.rule)

  const detectedTitles = segments.map((segment) => normTitle(segment.title))
  const aligned = alignedDetected(epubTitles, detectedTitles)

  const byRule: Record<string, { fired: number; matched: number }> = {}
  let matched = 0
  for (const [index, seg] of segments.entries()) {
    const rule = seg.rule!
    byRule[rule] ??= { fired: 0, matched: 0 }
    byRule[rule].fired++
    if (aligned.has(index)) {
      byRule[rule].matched++
      matched++
    }
  }
  const cjkOrdinals = segments
    .filter((segment) => segment.rule === 'cjk-chapter')
    .map((segment) => cjkOrdinal(segment.title))
    .filter((value): value is number => value !== undefined)
  return { id, epubChapters: epubTitles.length, detected: segments.length, matched, byRule, cjkOrdinals, rejections }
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
  const aggregate = summarizeMetrics(graded)
  const totalEpub = aggregate.epubChapters
  const totalDetected = aggregate.detected
  const totalMatched = aggregate.matched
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
  const classificationPath = join(oracleDir, `${source}-classifications.json`)
  const classification = existsSync(classificationPath)
    ? JSON.parse(readFileSync(classificationPath, 'utf8')) as ClassificationFile
    : undefined
  if (classification && (classification.schemaVersion !== 1 || classification.source !== source)) {
    throw new Error(`invalid splitter classification file: ${classificationPath}`)
  }
  if (classification) {
    const rowIds = new Set(rows.map((row) => row.id))
    for (const [id, book] of Object.entries(classification.books)) {
      if (!rowIds.has(id)) throw new Error(`classified book ${source}/${id} has no cached TXT/EPUB oracle pair`)
      if (book.metric === 'include' && (rows.find((row) => row.id === id)?.epubChapters ?? 0) < GRADE_MIN)
        throw new Error(`classified book ${source}/${id} is included without graded EPUB title evidence`)
    }
  }
  const classifiedRows = classification
    ? rows.filter((row) => classification.books[row.id]?.metric === 'include')
    : []
  const classified = summarizeMetrics(classifiedRows)
  const rejectedAgg = new Map<string, { below: number; above: number; books: number }>()
  for (const row of rows) {
    for (const rejection of row.rejections) {
      const value = rejectedAgg.get(rejection.rule) ?? { below: 0, above: 0, books: 0 }
      if (rejection.reason === 'below-min') value.below += rejection.count
      else value.above += rejection.count
      value.books++
      rejectedAgg.set(rejection.rule, value)
    }
  }
  const cjkSequences = rows
    .filter((row) => row.cjkOrdinals.length > 0)
    .map((row) => ({
      id: row.id,
      count: row.cjkOrdinals.length,
      consecutive: row.cjkOrdinals.every((value, index) => value === index + 1),
    }))

  // committed report: per-book integer stats (stable/diffable) + a summary block
  const lines: string[] = []
  lines.push(`# splitter oracle — ${source} (${rows.length} pairs, ${graded.length} graded with >= ${GRADE_MIN} epub chapters)`)
  lines.push(`# precision (detected breaks that match a real chapter): ${pct(totalMatched, totalDetected)}`)
  lines.push(`# recall (real chapters recovered by the heuristic):      ${pct(totalMatched, totalEpub)}`)
  if (classification) {
    const excluded = Object.values(classification.books).filter((book) => book.metric === 'exclude').length
    lines.push(`# classified subset (${classifiedRows.length} included, ${excluded} excluded): precision ${pct(classified.matched, classified.detected)}, recall ${pct(classified.matched, classified.epubChapters)}`)
    const categories = new Map<string, number>()
    for (const book of Object.values(classification.books))
      categories.set(book.classification, (categories.get(book.classification) ?? 0) + 1)
    lines.push(`# classified evidence categories: ${[...categories].sort(([left], [right]) => left.localeCompare(right)).map(([name, count]) => `${name}=${count}`).join(', ')}`)
  }
  const editionMismatches = classification
    ? Object.values(classification.books).filter((book) => book.classification.includes('edition-mismatch')).length
    : 0
  lines.push(`# grading categories: graded=${graded.length}, ungraded=${rows.length - graded.length}, intrinsic=${cjkSequences.length}, edition-mismatch=${editionMismatches}`)
  if (ungradedRules.size > 0) lines.push(`# flat-EPUB rules (no EPUB-title ground truth; see intrinsic evidence below): ${[...ungradedRules].sort().join(', ')}`)
  if (cjkSequences.length > 0) lines.push(`# intrinsic CJK ordinal sequences (flat EPUB fallback): ${cjkSequences.map((row) => `${row.id}=${row.count}:${row.consecutive ? 'consecutive' : 'nonconsecutive'}`).join(' ')}`)
  lines.push(`# per-rule  fired / matched / precision / recall-contribution  (graded books only):`)
  for (const rule of Object.keys(ruleAgg).sort())
    lines.push(`#   ${rule.padEnd(16)} ${String(ruleAgg[rule].fired).padStart(6)} ${String(ruleAgg[rule].matched).padStart(6)}  ${pct(ruleAgg[rule].matched, ruleAgg[rule].fired).padStart(6)}  ${pct(ruleAgg[rule].matched, totalEpub).padStart(6)}`)
  if (rejectedAgg.size > 0) {
    lines.push(`# consistency rejections  below-min candidates / above-max candidates / affected books:`)
    for (const [rule, value] of [...rejectedAgg].sort(([left], [right]) => left.localeCompare(right)))
      lines.push(`#   ${rule.padEnd(16)} ${String(value.below).padStart(6)} ${String(value.above).padStart(6)} ${String(value.books).padStart(6)}`)
  }
  lines.push(`# id\tepubCh\tdetected\tmatched\ttopRule\trejected`)
  for (const r of rows) {
    const topRule = Object.entries(r.byRule).sort((a, b) => b[1].fired - a[1].fired)[0]?.[0] ?? '-'
    const rejected = r.rejections.map((item) => `${item.rule}:${item.reason}:${item.count}`).join(',') || '-'
    lines.push(`${r.id}\t${r.epubChapters}\t${r.detected}\t${r.matched}\t${topRule}\t${rejected}`)
  }
  const body = lines.join('\n') + '\n'
  const outPath = join(oracleDir, `${source}.txt`)
  const baseline = existsSync(outPath) ? readFileSync(outPath, 'utf8') : undefined
  const deltas = baseline
    ? metricDeltas(parseOracleRows(baseline), rows)
    : []

  console.log(`\n${source}: precision ${pct(totalMatched, totalDetected)}, recall ${pct(totalMatched, totalEpub)} over ${graded.length}/${rows.length} graded books`)
  if (classification) console.log(`  classified subset: precision ${pct(classified.matched, classified.detected)}, recall ${pct(classified.matched, classified.epubChapters)} over ${classifiedRows.length} included books`)
  if (cjkSequences.length > 0) console.log('  intrinsic CJK sequences: ' + cjkSequences.map((row) => `${row.id}=${row.count}:${row.consecutive ? 'consecutive' : 'nonconsecutive'}`).join(' '))
  // worst offenders as calibration leads
  const worstRecall = [...graded].sort((a, b) => a.matched / a.epubChapters - b.matched / b.epubChapters).slice(0, 5)
  const worstPrec = [...graded].filter((r) => r.detected >= 5).sort((a, b) => a.matched / a.detected - b.matched / b.detected).slice(0, 5)
  console.log('  under-split leads (low recall): ' + worstRecall.map((r) => `${r.id}(${r.matched}/${r.epubChapters})`).join(' '))
  console.log('  over-split leads (low precision): ' + worstPrec.map((r) => `${r.id}(${r.matched}/${r.detected})`).join(' '))
  if (deltas.length > 0) {
    const signed = (value: number) => `${value >= 0 ? '+' : ''}${value}`
    console.log('  per-book deltas: ' + deltas.map((delta) => `${delta.id}(epub ${signed(delta.epubChapters)}, detected ${signed(delta.detected)}, matched ${signed(delta.matched)})`).join(' '))
  }

  if (classification) {
    const unclassifiedLeads = [...worstRecall, ...worstPrec]
      .filter((row, index, all) => all.findIndex((candidate) => candidate.id === row.id) === index)
      .filter((row) => !classification.books[row.id])
    if (unclassifiedLeads.length > 0)
      throw new Error(`unclassified splitter leads: ${unclassifiedLeads.map((row) => `${source}/${row.id}`).join(', ')}`)
  }

  if (UPDATE || !existsSync(outPath)) {
    writeFileSync(outPath, body)
    console.log(`  wrote baseline oracle/${source}.txt`)
  } else if (baseline !== body) {
    console.error(`  oracle/${source}.txt changed vs baseline — review the calibration delta (UPDATE_ORACLE=1 to accept)`)
    violations++
  }
}

process.exit(violations > 0 ? 1 : 0)
