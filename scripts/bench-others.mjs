// How does this build compare with other EPUB libraries for Node? Two tasks: open a book
// (title and contents), and get the content of every page in the most finished form that
// a library has: blocks here, HTML from most. Each library runs in a process of its own,
// from a file on disk, warmed up. They do different things: read the numbers as a rough guide.
//
//   pnpm bench:others [file.epub ...]
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { generateScaleFixture } from './gen-scale-epub.mjs'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const home = join(root, '.bench-fixtures', 'others')
const PACKAGES = { epub: '2.1.1', epub2: '4.0.0', '@lingo-reader/epub-parser': '0.4.7', '@gxl/epub-parser': '2.0.4' }

const load = async (name) => {
  const all = await import(pathToFileURL(createRequire(join(home, 'package.json')).resolve(name)).href)
  return { ...all.default, ...all }
}
const LIBRARIES = {
  spine: async (file) => {
    const { parse } = await import('../dist/index.js')
    const open = () => parse(readFileSync(file))
    return { open: () => open().toc.length, read: () => { const book = open(); return book.spine.map((_, i) => book.blocks(i)).length } }
  },
  epub: async (file) => {
    const all = await load('epub')
    const EPub = typeof all.default === 'function' ? all.default : all.EPub
    const open = async () => { const book = new EPub(file); await book.parse(); return book }
    return { open: async () => (await open()).toc.length, read: async () => { const book = await open(); for (const { id } of book.flow) await book.getChapter(id); return book.flow.length } }
  },
  epub2: async (file) => {
    const { EPub } = await load('epub2')
    const open = () => EPub.createAsync(file)
    return { open: async () => (await open()).toc.length, read: async () => { const book = await open(); for (const { id } of book.flow) await book.getChapterAsync(id); return book.flow.length } }
  },
  '@lingo-reader/epub-parser': async (file) => {
    const { initEpubFile } = await load('@lingo-reader/epub-parser')
    const images = mkdtempSync(join(tmpdir(), 'bench-others-'))
    const use = (run) => async () => { const book = await initEpubFile(file, images); const result = await run(book); book.destroy(); return result }
    return { open: use((book) => book.getToc().length), read: use(async (book) => { for (const { id } of book.getSpine()) await book.loadChapter(id); return book.getSpine().length }) }
  },
  '@gxl/epub-parser': async (file) => {
    const { parseEpub } = await load('@gxl/epub-parser')
    const open = () => parseEpub(file, { type: 'path' })
    return { open: async () => (await open()).structure.length, read: async () => (await open()).sections.map((section) => section.toMarkdown()).length }
  },
}

if (process.argv[2] === '--one') {
  const [, , , library, file] = process.argv
  const print = console.log
  for (const name of ['log', 'warn', 'error', 'info']) console[name] = () => {}
  const tasks = await LIBRARIES[library](file)
  const out = {}
  for (const [task, run] of Object.entries(tasks)) {
    const times = []
    let count
    for (const end = performance.now() + 2500; times.length < 5 || (times.length < 50 && performance.now() < end); ) {
      const start = performance.now()
      count = await run()
      times.push(performance.now() - start)
    }
    out[task] = { ms: times.sort((a, b) => a - b)[times.length >> 1], count }
  }
  print(JSON.stringify(out))
  process.exit(0)
}

if (!existsSync(join(home, 'node_modules'))) {
  mkdirSync(home, { recursive: true })
  writeFileSync(join(home, 'package.json'), '{"private":true,"type":"module"}\n')
  const list = Object.entries(PACKAGES).map(([name, version]) => `${name}@${version}`)
  execFileSync('pnpm', ['add', '--ignore-workspace', ...list], { cwd: home, stdio: 'ignore' })
}
const given = process.argv.slice(2)
const files = given.length > 0 ? given.map((file) => resolve(file)) : [...['alice', 'moby-dick', 'war-and-peace'].map((name) => join(root, `test/fixtures/${name}.epub`)), generateScaleFixture().epubPath]
for (const file of files) {
  const rows = {}
  for (const library of Object.keys(LIBRARIES)) {
    try {
      const { open, read } = JSON.parse(execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--one', library, file], { encoding: 'utf8', timeout: 120_000 }).trim().split('\n').at(-1))
      rows[`${library} ${PACKAGES[library] ?? ''}`.trim()] = { 'open ms': +open.ms.toFixed(1), 'read ms': +read.ms.toFixed(1), contents: open.count, pages: read.count }
    } catch (error) {
      rows[library] = { 'open ms': String(error.message).split('\n')[0].slice(0, 60) }
    }
  }
  console.log(`\n${file.split('/').at(-1)}`)
  console.table(rows)
}
