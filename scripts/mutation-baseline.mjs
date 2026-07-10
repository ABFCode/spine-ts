// Distill Stryker's large JSON report (gitignored) into a small COMMITTED,
// diffable baseline: per-file mutation score + killed/survived/timeout/total
// (docs/PLAN-hardening-1.0.md §8). Ratchet, don't gate — a score DROP vs the
// baseline is a regression to review (a mutant newly survives = a test got
// weaker); a rise is accepted with UPDATE_MUTATION=1.
//
//   pnpm verify:mutation && node scripts/mutation-baseline.mjs
//   UPDATE_MUTATION=1 node scripts/mutation-baseline.mjs   # accept improvements
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const reportPath = join(root, 'corpus/mutation/report.json')
const baselinePath = join(root, 'corpus/mutation-baseline.json')
const UPDATE = process.env.UPDATE_MUTATION === '1'

if (!existsSync(reportPath)) {
  console.error('mutation-baseline: no report at corpus/mutation/report.json — run `pnpm verify:mutation` first.')
  process.exit(2)
}
const report = JSON.parse(readFileSync(reportPath, 'utf8'))

// detected = killed + timeout; undetected = survived + no-coverage.
const DETECTED = new Set(['Killed', 'Timeout'])
const UNDETECTED = new Set(['Survived', 'NoCoverage'])
const current = {}
for (const [file, data] of Object.entries(report.files ?? {})) {
  const c = { killed: 0, timeout: 0, survived: 0, noCoverage: 0, ignored: 0 }
  for (const m of data.mutants ?? []) {
    if (m.status === 'Killed') c.killed++
    else if (m.status === 'Timeout') c.timeout++
    else if (m.status === 'Survived') c.survived++
    else if (m.status === 'NoCoverage') c.noCoverage++
    else c.ignored++
  }
  const detected = c.killed + c.timeout
  const scored = detected + c.survived + c.noCoverage
  const short = file.replace(/^.*\/(src\/.*)$/, '$1').replace(root + '/', '')
  current[short] = {
    score: scored === 0 ? 100 : Math.round((10000 * detected) / scored) / 100,
    killed: c.killed,
    survived: c.survived,
    timeout: c.timeout,
    noCoverage: c.noCoverage,
  }
}
const overall = (() => {
  let det = 0
  let scored = 0
  for (const v of Object.values(current)) {
    det += v.killed + v.timeout
    scored += v.killed + v.timeout + v.survived + v.noCoverage
  }
  return scored === 0 ? 100 : Math.round((10000 * det) / scored) / 100
})()
const snapshot = { overall, files: current }

if (UPDATE || !existsSync(baselinePath)) {
  writeFileSync(baselinePath, JSON.stringify(snapshot, null, 2) + '\n')
  console.log(`mutation-baseline: wrote baseline (overall ${overall}%)`)
  process.exit(0)
}

// ratchet: fail on any per-file score DROP
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))
let regressions = 0
for (const [file, cur] of Object.entries(current)) {
  const was = baseline.files[file]
  if (was && cur.score < was.score - 0.01) {
    regressions++
    console.error(`  REGRESSION ${file}: ${was.score}% → ${cur.score}% (${cur.survived} survived, was ${was.survived})`)
  }
}
console.log(`mutation-baseline: overall ${overall}% (baseline ${baseline.overall}%), ${regressions} regression(s)`)
process.exit(regressions > 0 ? 1 : 0)
