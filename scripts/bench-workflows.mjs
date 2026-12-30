// Run from the repository root after building. Pass a directory containing the
// previous dist/ to compare outputs and alternate timings with that build.
import { deepStrictEqual } from 'node:assert'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { JSDOM } from 'jsdom'

async function load(dir) {
  const api = {}
  for (const name of ['index', 'dom', 'text', 'write']) {
    Object.assign(api, await import(pathToFileURL(resolve(dir, 'dist', name + '.js'))))
  }
  return api
}

const now = await load('.')
const before = process.argv[2] && await load(process.argv[2])
const median = (times) => times.sort((a, b) => a - b)[times.length >> 1]
function bench(name, setup) {
  if (process.argv[3] && !name.includes(process.argv[3])) return
  const run = setup(now)
  const was = before && setup(before)
  const result = run()
  if (was) deepStrictEqual(result, was())
  const old = [], current = []
  function sample(fn, times) {
    const start = performance.now()
    fn()
    times.push(performance.now() - start)
  }
  for (let i = 0; i < 7; i++) {
    if (was && i % 2 === 0) sample(was, old)
    sample(run, current)
    if (was && i % 2 !== 0) sample(was, old)
  }
  const ms = median(current)
  console.log(name.padEnd(27), was ? median(old).toFixed(2) + ' →' : '', ms.toFixed(2) + ' ms', was ? (median(old) / ms).toFixed(1) + 'x' : '')
}

const list = (n, fn) => Array.from({ length: n }, (_, i) => fn(i))
const metadata = { title: 'Test', language: 'en' }
const novel = readFileSync('test/fixtures/war-and-peace.epub')
const original = now.openBook(novel)
const text = original.text(original.span)
// The same novel with the whole text in a single XHTML file.
const single = now.writeEpub({ metadata, chapters: [{ title: '', content: { text } }] }).bytes
const serial = now.writeEpub({ metadata, chapters: list(3000, i => ({ title: 'Chapter ' + i, content: { text: 'Paragraph ' + i } })) }).bytes
console.log('Node', process.version, 'median of 7, open books and DOM prepared before timing')
bench('100 paragraph searches', ({ openBook }) => {
  const book = openBook(single)
  const blocks = book.leafBlocks(book.span)
  const spans = list(100, i => blocks[(i * 7919) % blocks.length])
  return () => spans.map(span => book.search('the', { span }))
})
bench('1,000 multi-block marks', ({ openBook }) => {
  const book = openBook(novel)
  const blocks = book.leafBlocks(book.span)
  const marks = list(1000, i => {
    const at = (i * 7919) % (blocks.length - 2)
    return { start: blocks[at].start, end: blocks[at + 2].end }
  })
  return () => book.html(book.span, { marks })
})
bench('100 chapter passage cuts', ({ openBook }) => {
  const book = openBook(serial)
  const spans = list(100, i => book.chapters[(i * 7919) % book.chapters.length].own)
  return () => spans.map(span => book.passages({ span, maxSize: 500 }))
})
bench('3,000 page lookups', ({ openBook }) => {
  const book = openBook(serial)
  const chapters = book.chapters.map(c => c.own)
  return () => chapters.map(span => book.printedPageAt(span))
})
const untitled = now.writeEpub({
  metadata, chapters: list(3000, i => ({ title: i === 0 || i === 2999 ? 'Section ' + i : '', content: { text: 'Page ' + i } })),
}).bytes
bench('3,000 mostly untitled pages', ({ openBook }) => () => openBook(untitled).chapters.map(c => c.depth))
const blocks = original.leafBlocks(original.span).filter(b => 'inlines' in b).slice(0, 1000)
const page = original.html({ start: blocks[0].start, end: blocks.at(-1).end }, { imageUrl: () => undefined })
const sample = list(100, i => blocks[(i * 7919) % blocks.length])
for (const task of ['rangeOfSpan', 'elementAt']) {
  bench('100 ' + task, api => {
    const root = new JSDOM(page).window.document.body
    return () => sample.map(block => task === 'elementAt' ? api.elementAt(root, block.start)?.getAttribute('data-place') : api.rangeOfSpan(root, block)?.toString())
  })
}
bench('move one of 3,000 chapters', ({ openBook, editBook, writeEpub }) => {
  const book = openBook(serial)
  const draft = editBook(book)
  draft.moveChapter(book.chapters.at(-1), { before: book.chapters[0] })
  return () => writeEpub(draft)
})
const files = list(5000, i => ({ href: 'images/' + i + '.png', bytes: new Uint8Array([i % 256]) }))
bench('write with 5,000 files', ({ writeEpub }) => () => writeEpub({ metadata, chapters: [{ title: 'Start', content: { text: 'Hello' } }], files }))
// Reused local ids and basename collisions when combining illustrated chapters.
const pictures = list(1500, i => ({ href: i + '/map.png', bytes: new Uint8Array([i % 256]) }))
const illustrated = now.writeEpub({
  metadata, files: pictures,
  chapters: pictures.map(({ href }, i) => ({
    title: 'Chapter ' + i,
    content: { blocks: [{ kind: 'paragraph', ids: ['start'], inlines: [{ kind: 'image', src: href, alt: 'map' }] }] },
  })),
}).bytes
bench('take illustrated chapters', ({ openBook, takeChapters }) => {
  const book = openBook(illustrated)
  return () => takeChapters(book)
})
const markdown = list(3000, i => '# Chapter ' + i + '\n\nThis is the beginning of a chapter about ' + i + '.\n').join('\n')
const previous = now.findChapters(markdown, { splitAt: 'markdown' })
bench('refresh moved chapters', ({ findChapters }) => () => findChapters('New preface\n\n' + markdown, { previous, splitAt: 'markdown' }))
