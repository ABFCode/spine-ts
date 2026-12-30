// How long does each thing an app does take, and is this build faster or slower than a
// published release? To compare, both run in one process, in turns, so whatever else the
// computer does slows both. Each turn gives a pair of times; the middle of their ratios is
// the answer, and no stored number from another machine or day is needed.
//
//   pnpm bench                               # this build alone: the middle time of each
//   pnpm bench:compare                       # against the releases in corpus/perf-reference.json
//   pnpm bench:compare --against 0.12.0      # any version on npm, or a folder with a dist
//   pnpm bench:compare --task open,blocks --book moby
//   pnpm verify:perf                         # the same, and fails where a task got slower
import { execFileSync, spawnSync } from 'node:child_process'
import { cpSync, rmSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { generateScaleFixture } from './gen-scale-epub.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, '.bench-fixtures')
const { values: args } = parseArgs({
  allowPositionals: true,
  options: {
    compare: { type: 'boolean', default: false },
    against: { type: 'string' },
    task: { type: 'string' },
    book: { type: 'string' },
    ms: { type: 'string', default: '700' }, // for each task of each book
    gate: { type: 'boolean', default: false },
    json: { type: 'string' },
  },
})

const reference = JSON.parse(readFileSync(join(root, 'corpus/perf-reference.json'), 'utf8'))

// Start both builds fresh for every pair. Reusing the current build after
// the first suite made opening a book look ~20% slower in later suites,
// even with an unchanged published build as the candidate.
if ((args.compare || args.gate) && !args.against) {
  const results = {}
  let report
  let failed = false
  for (const { version } of reference.releases) {
    const child = spawnSync(process.execPath, [...process.argv.slice(1), '--against', version], { stdio: 'inherit' })
    if (child.error) throw child.error
    if (child.status !== 0) failed = true
    if (args.json) {
      report = JSON.parse(readFileSync(args.json, 'utf8'))
      Object.assign(results, report.results)
    }
  }
  if (report) writeFileSync(args.json, JSON.stringify({ ...report, results }, null, 2) + '\n')
  process.exit(failed ? 1 : 0)
}

async function load(dist) {
  const all = {}
  for (const entry of ['index', 'write', 'text', 'kindle']) {
    const file = join(dist, `${entry}.js`)
    if (existsSync(file)) Object.assign(all, await import(pathToFileURL(file).href))
  }
  return all
}

/** The dist of a published version, fetched once. */
function published(version) {
  const dir = join(out, 'versions', version)
  const dist = join(dir, 'node_modules', '@abfcode', 'spine', 'dist')
  if (!existsSync(dist)) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), '{"private":true,"type":"module"}\n')
    execFileSync('pnpm', ['add', '--ignore-workspace', `@abfcode/spine@${version}`], { cwd: dir, stdio: 'ignore' })
  }
  return dist
}

const read = (...path) => new Uint8Array(readFileSync(join(root, ...path)))
// Each build is loaded from a folder of its own beside the others: the same build ran up to a tenth
// slower from `dist` than from there. `made` prepares the books, so that what is timed is as cold as the rest.
const beside = join(out, 'versions', 'now', 'node_modules', '@abfcode', 'spine', 'dist')
rmSync(join(out, 'versions', 'now'), { recursive: true, force: true })
cpSync(join(root, 'dist'), beside, { recursive: true })
writeFileSync(join(beside, '..', 'package.json'), '{"type":"module"}\n')
const now = await load(beside)
const made = await load(join(root, '.inner'))

// ── the books ────────────────────────────────────────────────────────────────
const epubs = readdirSync(join(root, 'test/fixtures')).filter((name) => name.endsWith('.epub')).sort().map((name) => [name.replace('.epub', ''), read('test/fixtures', name)])
const scale = generateScaleFixture(out)
epubs.push(['webnovel-3000', new Uint8Array(scale.bytes)])
const plainText = (name) => {
  const chapters = made.parse(epubs.find(([book]) => book === name)[1]).chapters()
  return new TextEncoder().encode(chapters.map(({ text }) => text).join('\n\n\n'))
}
const texts = ['frankenstein', 'moby-dick', 'war-and-peace', 'leaves-of-grass'].map((name) => [name, plainText(name)])
const kindles = readdirSync(join(root, 'test/fixtures-kindle')).sort().map((name) => [name, read('test/fixtures-kindle', name)])

// ── the tasks: what an app does ──────────────────────────────────────────────
// Each task in the words of a build: those before 1.0 had another API.
const specOf = new Map() // made once: writing is measured without reading
function plain(b) {
  if (!specOf.has(b)) {
    const book = made.parse(b)
    specOf.set(b, book.spine.map((_, i) => book.blocks(i).filter(({ kind }) => kind !== 'figure').map(({ kind, level, inlines }) => ({
      kind: kind === 'heading' ? kind : 'paragraph', level,
      inlines: (inlines ?? []).filter((inline) => inline.kind === 'text').map(({ kind, text }) => ({ kind, text })),
    }))))
  }
  return specOf.get(b)
}
const isNew = (l) => typeof l.openBook === 'function'
const either = (now, before) => (l, b) => (isNew(l) ? now(l, b) : before(l, b))
/** Of each build: a book that is open, its words read, with some marks and links that jump about. */
const books = new Map()
const opened = (l, b) => {
  if (!books.has(l)) books.set(l, new Map())
  const known = books.get(l)
  if (!known.has(b)) {
    const book = l.openBook(b)
    const leaves = book.leafBlocks(book.span).filter((block) => 'inlines' in block && book.text(block).length > 60)
    const hrefs = book.epub.toc.flatMap(({ href, children }) => [href, ...children.map((child) => child.href)])
    const some = (list, count) => Array.from({ length: count }, (_, i) => list[(i * 7919) % list.length])
    known.clear() // open books would slow what is measured after them
    known.set(b, { book, marks: some(leaves, 10).map((block) => ({ ...book.bookmark(block), hint: undefined })), links: some(hrefs, 100) })
  }
  return known.get(b)
}
const TASKS = {
  // title and contents
  open: [epubs, either((l, b) => l.openBook(b).metadata.title.length, (l, b) => l.parse(b).metadata.title.length)],
  contents: [epubs, either((l, b) => l.openBook(b).chapters.length, (l, b) => { const book = l.parse(b); return l.flattenToc(book.toc).map(({ href }) => book.resolveAnchor(href)).length })],
  // the contents list, and one chapter of it
  page: [epubs, either((l, b) => { const book = l.openBook(b); return book.blocks(book.chapters[book.chapters.length >> 1].own).length }, (l, b) => { const book = l.parse(b); return book.blocks(book.spine.length >> 1).length })],
  blocks: [epubs, either((l, b) => { const book = l.openBook(b); return book.blocks(book.span).length }, (l, b) => { const book = l.parse(b); return book.spine.reduce((n, _, i) => n + book.blocks(i).length, 0) })],
  chapters: [epubs, either((l, b) => { const book = l.openBook(b); return book.chapters.reduce((n, { own }) => n + book.text(own).length, 0) }, (l, b) => l.parse(b).chapters().length)],
  chunks: [epubs, either((l, b) => l.openBook(b).passages({ maxSize: 2000 }).length, (l, b) => l.parse(b).chunks({ mode: 'size', maxChars: 2000 }).length)],
  rewrite: [epubs, either((l, b) => l.writeEpub(l.editBook(l.openBook(b))).bytes.length, (l, b) => l.writeEpub(l.bookToSpec(l.parse(b))).length), ['bookToSpec', 'editBook']],
  write: [epubs, either(
    (l, b) => l.writeEpub({ metadata: { title: 'T', language: 'en' }, chapters: plain(b).map((blocks, i) => ({ title: `${i + 1}`, content: { blocks } })) }).bytes.length,
    (l, b) => l.writeEpub({ metadata: { title: 'T', language: 'en' }, chapters: plain(b).map((content, i) => ({ title: `${i + 1}`, content })) }).length), ['writeEpub']],
  text: [texts, either((l, b) => l.writeEpub(l.bookFromText(l.decodeText(b).text, { metadata: { title: 'T' } })).bytes.length, (l, b) => l.textToEpub(b, { metadata: { title: 'T' } }).length), ['textToEpub', 'bookFromText']],
  kindle: [kindles, either((l, b) => l.openKindle(b).metadata.title.length, (l, b) => l.kindleToBook(b).metadata.title.length), ['kindleToBook', 'openKindle']],
  // what an app does again and again while a book is open, on a book that was read
  search: [epubs, (l, b) => { const { book } = opened(l, b); let n = 0; for (let i = 0; i < 20; i++) n += book.search(`nowhere ${i}`).length; return n }, ['openBook']],
  // highlights of an older edition: their places have moved
  marks: [epubs, (l, b) => { const { book, marks } = opened(l, b); return marks.map((mark) => book.locate(mark)).length }, ['openBook']],
  links: [epubs, (l, b) => { const { book, links } = opened(l, b); return links.map((href) => book.targetOf(href)).length }, ['openBook']],
}

// ── measuring ────────────────────────────────────────────────────────────────
const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1]
const time = (run) => {
  const start = performance.now()
  run()
  return performance.now() - start
}
/** Fastest times of both, and the middle of the ratios of each pair. */
function compare(before, after, budget) {
  before(); after(); before(); after()
  const pairs = []
  // runs of a millisecond are measured several at once
  const repeat = Math.max(1, Math.ceil(2 / Math.max(0.02, time(after))))
  const many = (run) => () => { for (let i = 0; i < repeat; i++) run() }
  const end = performance.now() + budget
  while (pairs.length < 7 || (performance.now() < end && pairs.length < 400)) {
    const isFirst = pairs.length % 2 === 0
    const a = isFirst ? time(many(before)) : 0
    const b = time(many(after))
    pairs.push([(isFirst ? a : time(many(before))) / repeat, b / repeat])
  }
  return { before: Math.min(...pairs.map(([a]) => a)), after: Math.min(...pairs.map(([, b]) => b)), ratio: middle(pairs.map(([a, b]) => b / a)) }
}

/** The middle of the times of one build. */
function measure(run, budget) {
  run(); run()
  const times = []
  const end = performance.now() + budget
  while (times.length < 7 || (performance.now() < end && times.length < 1000)) times.push(time(run))
  return middle(times)
}

const wanted = (list, name) => !list || list.split(',').some((part) => name.includes(part))
const format = (ms) => (ms >= 100 ? ms.toFixed(0) : ms >= 10 ? ms.toFixed(1) : ms.toFixed(2))
const results = {}
let failures = 0
if (!args.against) {
  console.log(`${now.VERSION} on Node ${process.version}: middle time in ms`)
  results[now.VERSION] = {}
  for (const [task, [books, run]] of Object.entries(TASKS)) {
    if (!wanted(args.task, task)) continue
    const rows = books.filter(([book]) => wanted(args.book, book)).map(([book, bytes]) => [book, measure(() => run(now, bytes), Number(args.ms))])
    results[now.VERSION][task] = Object.fromEntries(rows)
    console.log(`${task.padEnd(9)} ${rows.map(([book, ms]) => `${book} ${format(ms)}`).join('  ')}`)
  }
} else {
  const version = args.against
  const limits = reference.releases.find((release) => release.version === version)?.tasks ?? {}
  const old = await load(existsSync(version) ? join(resolve(version), 'dist') : published(version))
  console.log(`\nthis build (${now.VERSION}) against ${version}${old.VERSION && old.VERSION !== version ? ` (${old.VERSION})` : ''}: time before → now, and now as a part of before`)
  for (const [task, [books, run, needs]] of Object.entries(TASKS)) {
    if (!wanted(args.task, task) || (needs && !needs.some((name) => old[name]))) continue
    const rows = []
    for (const [book, bytes] of books) {
      if (!wanted(args.book, book)) continue
      rows.push([book, compare(() => run(old, bytes), () => run(now, bytes), Number(args.ms))])
    }
    if (rows.length === 0) continue
    const mean = Math.exp(rows.reduce((sum, [, { ratio }]) => sum + Math.log(ratio), 0) / rows.length)
    const limit = limits[task] ?? Infinity
    // the other books must not hide that one became slow
    const slow = rows.filter(([, { ratio }]) => ratio > limit * 1.5).map(([book]) => book)
    const isSlow = mean > limit || slow.length > 0
    if (isSlow) failures++
    console.log(`${task.padEnd(9)} ${mean.toFixed(2)}${isSlow ? `  SLOWER than allowed (${limit}${slow.length > 0 ? `; ${slow.join(', ')}` : ''})` : ''}   ${rows.map(([book, r]) => `${book} ${format(r.before)}→${format(r.after)} (${r.ratio.toFixed(2)})`).join('  ')}`)
    ;(results[version] ??= {})[task] = { mean, books: Object.fromEntries(rows) }
  }
}
if (args.json) writeFileSync(args.json, JSON.stringify({ version: now.VERSION, node: process.version, platform: process.platform, arch: process.arch, scale: scale.manifest, results }, null, 2) + '\n')
if (args.gate && failures > 0) {
  console.error(`\nperf: ${failures} task(s) slower than allowed; see corpus/perf-reference.json`)
  process.exit(1)
}
