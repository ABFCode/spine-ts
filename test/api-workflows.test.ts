// Correctness checks for the repeated operations in scripts/bench-workflows.mjs.
import { expect, it, vi } from 'vitest'
import { openBook, spanIn, type TextBlock } from '../src'
import { elementAt, rangeOfSpan } from '../src/api/dom'
import { insideBook, type BookReader } from '../src/api/openBook'
import { findChapters } from '../src/api/text'
import { editBook, takeChapters, writeEpub } from '../src/api/write'

const metadata = { title: 'Test', language: 'en' }
const read = (...texts: string[]) => openBook(writeEpub({
  metadata,
  chapters: texts.map((text, i) => ({ title: String(i), showTitle: false, content: { text } })),
}).bytes)

it('bounds searches by leaf while keeping original offsets and context in a partial leaf', () => {
  const book = read('café\n\nfirst ca\u00adfé then CAFÉ\n\nfinally café', 'café')
  const [, middle, last] = book.leafBlocks(book.span) as TextBlock[]
  const all = book.search('cafe')
  expect(all).toHaveLength(5)
  expect(book.search('cafe', { span: middle })).toEqual(all.slice(1, 3))
  expect(book.search('cafe', { span: last })).toEqual([all[3]])
  expect(book.search('first', { span: last })).toEqual([])
  expect(book.search('cafe', { span: { start: spanIn(middle, 8, 8).start, end: last.start } })).toEqual([all[2]])
  expect(book.search('cafe', { span: book.chapters[0].own, limit: 1 })).toEqual([all[0]])
  expect(book.search('cafe', { span: book.chapters[1].own })).toEqual([all[4]])
})

it('stops reading at the exclusive document boundary', () => {
  const book = read('first', 'second', 'third')
  const docs = book.epub.documents
  const readPage = vi.spyOn(insideBook(book as BookReader).source, 'blocksByHref')
  expect(book.printedPageAt(book.span)).toBeUndefined()
  expect(readPage).not.toHaveBeenCalled()
  expect(book.text(docs[0])).toBe('first')
  expect(book.search('first', { limit: 1 })).toHaveLength(1)
  expect(readPage.mock.calls).toEqual([[docs[0].href]])
})

it('cuts passages only in the requested chapters, including a partial boundary on each side', () => {
  const book = read('zero', 'one', 'two', 'three', 'four')
  const blocks = book.leafBlocks(book.span) as TextBlock[]
  const span = { start: spanIn(blocks[1], 1, 1).start, end: spanIn(blocks[3], 2, 2).end }
  expect(book.passages({ span }).map(p => [p.text, p.path])).toEqual([['ne', ['1']], ['two', ['2']], ['th', ['3']]])
  expect(book.passages({ span: book.chapters[2].own }).map(p => p.text)).toEqual(['two'])
})

it('keeps original mark numbers across overlapping unsorted spans and gaps', () => {
  const book = read('a\n\nb\n\nc', 'd\n\ne\n\nf')
  const [a, b, c, d, e, f] = book.leafBlocks(book.span)
  const marks = [{ start: d.start, end: e.end }, { start: a.start, end: c.start }, b, { start: b.start, end: e.start }]
  const html = book.html({ start: b.start, end: f.end }, { marks })
  expect([...html.matchAll(/<mark data-mark="(.*?)">(.*?)<\/mark>/g)].map(([, ids, text]) => [ids, text]))
    .toEqual([['1 2 3', 'b'], ['3', 'c'], ['0 3', 'd'], ['0', 'e']])
})

it('refreshes DOM lookups on synchronous and delivered mutations, including reordered pages', async () => {
  const book = read('one\n\ntwo\n\nthree')
  const [one, two, three] = book.leafBlocks(book.span)
  const root = document.createElement('main')
  root.innerHTML = book.html(book.span)
  const [a, b, c] = [...root.children]
  expect(elementAt(root, one.start)).toBe(a)
  const query = vi.spyOn(root, 'querySelectorAll')
  expect(rangeOfSpan(root, two)?.toString()).toBe('two')
  expect(query).not.toHaveBeenCalled()
  root.prepend(c)
  expect(elementAt(root, three.start)).toBe(c)
  expect(rangeOfSpan(root, one)?.toString()).toBe('one')
  b.removeAttribute('data-place')
  expect(rangeOfSpan(root, two)).toBeUndefined()
  root.innerHTML = book.html(two)
  await Promise.resolve()
  expect(elementAt(root, two.start)).toBe(root.firstElementChild)
  root.firstElementChild!.firstChild!.nodeValue = 'new'
  expect(rangeOfSpan(root, two)?.toString()).toBe('new')
})

it('carries corrections over a shared excerpt prefix, shorter lines and reordered chapters', () => {
  const prefix = 'The first words in each chapter are the same. '
  const chapter = (n: number) => `# Part ${n}\n\n${n === 3 ? 'Short\nline.' : prefix + n}\n\n`
  const previous = findChapters([1, 2, 3].map(chapter).join(''), { splitAt: 'markdown' })
    .map((c, i) => ({ ...c, title: 'Edited ' + (i + 1) }))
  const changed = findChapters('Preface\n\n' + [3, 2, 1].map(chapter).join(''), { splitAt: 'markdown', previous })
  expect(changed.map(c => c.title)).toEqual(['Edited 3', 'Edited 2', 'Edited 1'])
})

it('allocates distinct picture names and local ids even with pre-existing numbered suffixes', () => {
  const files = ['a/map.png', 'b/map-2.png', 'c/map.png', 'd/map.png'].map((href, i) => ({ href, bytes: new Uint8Array([i]) }))
  const chapters = files.map(({ href }, i) => ({
    title: String(i), content: { html: `<p id="${i === 1 ? 'x-2' : 'x'}">see <img src="${href}" alt="map"/></p>` },
  }))
  const book = openBook(writeEpub({ metadata, chapters, files: [...files, files[0]] }).bytes)
  const taken = takeChapters(book)
  expect(taken.files.map(file => file.href.split('/').at(-1))).toEqual(['map.png', 'map-2.png', 'map-3.png', 'map-4.png'])
  expect(taken.chapters.map(c => c.content.blocks![0].ids![0].slice(10))).toEqual(['x', 'x-2', 'x-3', 'x-4'])
  const draft = editBook(book)
  draft.removeChapter(book.chapters[1])
  draft.moveChapter(book.chapters[3], { before: book.chapters[0] })
  expect(openBook(writeEpub(draft).bytes).chapters.map(c => c.title)).toEqual(['3', '0', '2'])
})
