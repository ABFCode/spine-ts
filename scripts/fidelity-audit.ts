// Independent first-pass and second-pass EPUB fidelity gate.
//
// The transformation uses Spine, but every before/after observation comes
// from epub-fingerprint.mjs, which deliberately imports none of Spine's EPUB
// implementation. This is release/scheduled tooling and never enters dist/.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, join, resolve } from 'node:path'
import { parse } from '../test/engine'
import { bookToSpec, writeEpub } from '../src/write'
import type { Warning } from '../src/types'
import {
  compareEpubFidelity,
  fingerprintEpub,
  formatFidelityDiff,
  summarizeEpubFeatures,
  type EpubFingerprint,
} from './epub-fingerprint.mjs'

interface InputBook {
  id: string
  path: string
  /** Why a rewrite is meant to differ; how much it does is in the baseline. */
  accepted?: string
}

interface BookResult {
  id: string
  sourceSha256: string
  outputSha256: string
  secondOutputSha256: string
  entries: number
  manifestItems: number
  spineItems: number
  documents: number
  rawDocumentsPreserved: number
  firstPassDiffs: number
  secondPassDiffs: number
  warnings: string[]
  epubcheck: 'not-run' | 'pass'
}

const args = process.argv.slice(2)
const corpusMode = args.includes('--corpus')
const fixtureMode = !corpusMode || args.includes('--fixtures')
const update = args.includes('--update')
const runEpubcheck = args.includes('--epubcheck') || process.env.FIDELITY_EPUBCHECK === '1'
const valueAfter = (flag: string) => {
  const index = args.indexOf(flag)
  return index === -1 ? undefined : args[index + 1]
}
const limit = Number(valueAfter('--limit') ?? Infinity)
const onlyBook = valueAfter('--book')
const root = resolve(import.meta.dirname, '..')
const baselinePath = join(root, 'corpus', 'results', 'fidelity.json')
const currentReportPath = join(
  root,
  '.fidelity-results',
  fixtureMode ? 'fixtures.json' : 'corpus.json',
)

function sha256(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex')
}

function fixtureInputs(): InputBook[] {
  const directory = join(root, 'test', 'fixtures')
  return readdirSync(directory)
    .filter((name) => name.endsWith('.epub'))
    .sort()
    .map((name) => ({ id: `fixture/${name}`, path: join(directory, name) }))
}

function corpusInputs(): InputBook[] {
  const manifest = JSON.parse(readFileSync(join(root, 'corpus', 'manifest.json'), 'utf8')) as {
    sources: Record<string, { ids: Array<string | number> | Record<string, string>; accepted?: Record<string, string> }>
  }
  const cache = process.env.SPINE_CORPUS_DIR || join(root, 'corpus', 'cache')
  const inputs: InputBook[] = []
  for (const [source, config] of Object.entries(manifest.sources)) {
    for (const id of Array.isArray(config.ids) ? config.ids : Object.keys(config.ids)) {
      const path = join(cache, source, `${id}.epub`)
      if (!existsSync(path)) throw new Error(`missing corpus book ${source}/${id}: run pnpm corpus:fetch`)
      inputs.push({ id: `${source}/${id}`, path, accepted: config.accepted?.[id] ?? config.accepted?.['*'] })
    }
  }
  return inputs
}

function warningKey(warning: Warning) {
  return `${warning.code}:${warning.path}:${warning.message}`
}

function mergeSummary(target: Record<string, any>, source: Record<string, any>) {
  const maps = new Set([
    'featureElements',
    'mediaTypes',
    'manifestProperties',
    'linkRelations',
    'metadataProperties',
  ])
  for (const [key, value] of Object.entries(source)) {
    if (key === 'schemaVersion') continue
    if (maps.has(key)) {
      target[key] ??= {}
      for (const [name, count] of Object.entries(value as Record<string, number>)) {
        target[key][name] = (target[key][name] ?? 0) + count
      }
    } else if (typeof value === 'number') {
      target[key] = (target[key] ?? 0) + value
    }
  }
}

function epubcheckJar() {
  return process.env.EPUBCHECK_JAR ||
    join(root, '.epubcheck', 'epubcheck-5.4.0', 'epubcheck.jar')
}

/** The first EPUBCheck problem of each file, warnings included; '' if valid. */
function epubProblems(paths: string[]): Map<string, string> {
  const jar = epubcheckJar()
  if (!existsSync(jar)) throw new Error(`epubcheck jar missing at ${jar}; run pnpm conformance first`)
  const classpath = [jar, join(dirname(jar), 'lib', '*')].join(delimiter)
  const { status, stdout, stderr } = spawnSync(
    'java',
    ['-cp', classpath, join(root, 'scripts', 'EpubCheckBatch.java')],
    { input: paths.join('\n'), encoding: 'utf8', maxBuffer: 1 << 28 },
  )
  const problems = new Map(stdout.split('\n').filter(Boolean).map((line) => line.split('\t') as [string, string]))
  if (status !== 0 || problems.size !== paths.length) {
    throw new Error(`EPUBCheck checked ${problems.size} of ${paths.length} files\n${stderr}`)
  }
  return problems
}

function rawPreserved(source: EpubFingerprint, output: EpubFingerprint) {
  const byPath = new Map(output.documents.map((document: any) => [document.path, document.rawHash]))
  return source.documents.filter((document: any) => byPath.get(document.path) === document.rawHash).length
}

const inputs = (fixtureMode ? fixtureInputs() : corpusInputs())
  .filter((input) => !onlyBook || input.id === onlyBook || basename(input.path) === onlyBook)
  .slice(0, limit)
if (inputs.length === 0) throw new Error('no EPUBs selected')

const temp = runEpubcheck ? mkdtempSync(join(tmpdir(), 'spine-fidelity-')) : ''
const books: BookResult[] = []
const featureSummary: Record<string, any> = { schemaVersion: 1 }
let failures = 0
const toCheck: { id: string; source: string; written: string[] }[] = []

try {
  for (const input of inputs) {
    // jsdom frees the documents of the last book only when the event loop turns
    await new Promise((resume) => setImmediate(resume))
    const bytes = new Uint8Array(readFileSync(input.path))
    const warnings: Warning[] = []
    const firstBook = parse(bytes)
    const first = writeEpub(bookToSpec(firstBook, { onWarning: (warning) => warnings.push(warning) }))
    const secondBook = parse(first)
    const second = writeEpub(bookToSpec(secondBook, { onWarning: (warning) => warnings.push(warning) }))

    const sourceFingerprint = fingerprintEpub(bytes, { label: `${input.id}:source` })
    const firstFingerprint = fingerprintEpub(first, { label: `${input.id}:first` })
    const secondFingerprint = fingerprintEpub(second, { label: `${input.id}:second` })
    const firstDiffs = compareEpubFidelity(sourceFingerprint, firstFingerprint)
    const secondDiffs = compareEpubFidelity(firstFingerprint, secondFingerprint)
    mergeSummary(featureSummary, summarizeEpubFeatures([sourceFingerprint]))

    if (runEpubcheck) {
      const written = [first, second].map((bytes, pass) => {
        const path = join(temp, `${books.length}-${pass + 1}.epub`)
        writeFileSync(path, bytes)
        return path
      })
      toCheck.push({ id: input.id, source: input.path, written })
    }

    const sourcePackage = sourceFingerprint.packages[0]
    const result: BookResult = {
      id: input.id,
      sourceSha256: sha256(bytes),
      outputSha256: sha256(first),
      secondOutputSha256: sha256(second),
      entries: sourceFingerprint.entryCount,
      manifestItems: sourcePackage?.manifest.length ?? 0,
      spineItems: sourcePackage?.spine.length ?? 0,
      documents: sourceFingerprint.documents.length,
      rawDocumentsPreserved: rawPreserved(sourceFingerprint, firstFingerprint),
      firstPassDiffs: firstDiffs.length,
      secondPassDiffs: secondDiffs.length,
      warnings: [...new Set(warnings.map(warningKey))].sort(),
      epubcheck: runEpubcheck ? 'pass' : 'not-run',
    }
    books.push(result)

    if (input.accepted && firstDiffs.length > 0 && secondDiffs.length === 0) {
      console.log(`PASS ${input.id}: ${firstDiffs.length} accepted differences (${input.accepted})`)
    } else if (firstDiffs.length > 0 || secondDiffs.length > 0) {
      failures++
      console.error(`FAIL ${input.id}: first=${firstDiffs.length} second=${secondDiffs.length}`)
      for (const diff of firstDiffs.slice(0, 20)) console.error(`  first  ${formatFidelityDiff(diff)}`)
      for (const diff of secondDiffs.slice(0, 20)) console.error(`  second ${formatFidelityDiff(diff)}`)
    } else {
      console.log(
        `PASS ${input.id}: ${result.documents} documents, ` +
        `${result.rawDocumentsPreserved} raw, ${result.warnings.length} explicit warnings` +
        '',
      )
    }
  }
  // Test books are often invalid on purpose; what must hold is that rewriting
  // a valid book gives a valid book.
  if (runEpubcheck) {
    const problems = epubProblems(toCheck.flatMap(({ source, written }) => [source, ...written]))
    let valid = 0
    for (const { id, source, written } of toCheck) {
      if (problems.get(source) !== '') continue
      valid++
      const problem = written.map((path) => problems.get(path)).find(Boolean)
      if (!problem) continue
      failures++
      console.error(`FAIL ${id}: valid before the rewrite, and now ${problem}`)
    }
    const repaired = toCheck.filter(({ source, written }) => problems.get(source) && !problems.get(written[0])).length
    console.log(`EPUBCheck: ${valid} of ${toCheck.length} sources are valid and were compared; ${repaired} others were repaired`)
    if (valid === 0) throw new Error('EPUBCheck found no valid source to compare')
  }
} finally {
  if (temp) rmSync(temp, { recursive: true, force: true })
}

const report = {
  schemaVersion: 1,
  mode: fixtureMode ? 'fixtures' : 'corpus',
  books,
  features: featureSummary,
}
mkdirSync(join(root, '.fidelity-results'), { recursive: true })
writeFileSync(currentReportPath, JSON.stringify(report, null, 2) + '\n')

if (corpusMode) {
  if (update) {
    if (failures > 0) {
      console.error(`refusing to update ${baselinePath}: the fidelity audit has failures`)
    } else {
      mkdirSync(join(root, 'corpus', 'results'), { recursive: true })
      writeFileSync(baselinePath, JSON.stringify(report, null, 2) + '\n')
      console.log(`updated ${baselinePath}`)
    }
  } else if (onlyBook || Number.isFinite(limit)) {
    console.log('partial corpus run: baseline comparison skipped')
  } else if (!existsSync(baselinePath)) {
    failures++
    console.error(`missing fidelity baseline: run pnpm verify:fidelity:corpus -- --update`)
  } else {
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as typeof report
    const expectedById = new Map(baseline.books.map((book) => [book.id, book]))
    const actualById = new Map(books.map((book) => [book.id, book]))
    let sourceDrift = false
    for (const id of new Set([...expectedById.keys(), ...actualById.keys()])) {
      const expected = expectedById.get(id)
      const actual = actualById.get(id)
      if (!expected || !actual) {
        failures++
        console.error(`baseline membership changed for ${id}`)
        continue
      }
      if (expected.sourceSha256 !== actual.sourceSha256) {
        sourceDrift = true
        console.warn(`source drift ${id}: baseline retained for review, fidelity invariants still enforced`)
        continue
      }
      const stable = (book: BookResult) => ({ ...book, epubcheck: 'not-run' as const })
      if (JSON.stringify(stable(expected)) !== JSON.stringify(stable(actual))) {
        failures++
        console.error(`baseline changed for ${id}; inspect and use --update only after review`)
      }
    }
    if (!sourceDrift && JSON.stringify(baseline.features) !== JSON.stringify(report.features)) {
      failures++
      console.error('feature inventory changed; inspect and use --update only after review')
    }
  }
}

console.log(
  `fidelity-audit: ${books.length} books, ${featureSummary.documents ?? 0} documents, ` +
  `${featureSummary.linkedStylesheets ?? 0} stylesheet links, ${failures} failures`,
)
console.log(`report: ${currentReportPath}`)
if (failures > 0) process.exitCode = 1
