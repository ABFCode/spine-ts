// What the first app that used the new API ran into.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Book } from '../src/api/book'
import { openKindle } from '../src/api/kindle'
import { openBook } from '../src/api/openBook'
import { editBook, writeEpub, type Draft } from '../src/api/write/index'
import { CONTAINER_XML, makeZip } from './helpers'

const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`
const zipOf = (pages: Record<string, string>, metadata = '<dc:title>T</dc:title>', left: readonly string[] = []) =>
  makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language>${metadata}</metadata><manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>${Object.keys(pages).map((name, i) => `<item id="i${i}" href="${name}" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${Object.keys(pages).map((_, i) => `<itemref idref="i${i}"/>`).join('')}</spine></package>`,
    'OEBPS/nav.xhtml': page(`<nav epub:type="toc"><ol>${Object.keys(pages).map((name) => `<li><a href="${name}">${name}</a></li>`).join('')}</ol></nav>`),
    ...Object.fromEntries(Object.entries(pages).filter(([name]) => !left.includes(name)).map(([name, body]) => [`OEBPS/${name}`, page(body)])),
  })
const change = (book: Book, what: (draft: Draft) => void) => {
  const draft = editBook(book)
  what(draft)
  return openBook(writeEpub(draft).bytes)
}

describe('details that a book says more than once', () => {
  const collection = (id: string, name: string, type?: string) => `<meta property="belongs-to-collection" id="${id}">${name}</meta>${type ? `<meta refines="#${id}" property="collection-type">${type}</meta>` : ''}`
  const withMetadata = (metadata: string) => openBook(zipOf({ 'a.xhtml': '<p>a</p>' }, `<dc:title>T</dc:title>${metadata}`))

  it.each([
    ['without a type', collection('a', 'Saga')],
    ['twice', collection('a', 'Saga', 'series') + collection('b', 'Saga', 'series')],
    ['two of them', collection('a', 'Saga', 'series') + collection('b', 'World', 'series')],
    ['as calibre has it too', '<meta name="calibre:series" content="Saga"/><meta name="calibre:series_index" content="2"/>' + collection('a', 'The Saga', 'series')],
  ])('a series that is taken away is gone: %s', (_, metadata) => {
    const book = withMetadata(metadata + collection('s', 'Shelf', 'set'))
    expect(book.metadata.series).toBeDefined()
    const now = change(book, (draft) => { delete draft.metadata.series })
    expect(now.metadata.series).toBeUndefined()
    expect(now.metadata.other).toEqual({ 'belongs-to-collection': ['Shelf'] })
    expect(now.epub.source(now.epub.path)).not.toMatch(/Saga|World|calibre/)
  })
  it('another series takes the place of the old one, and of itself', () => {
    const book = withMetadata(collection('a', 'Saga', 'series') + collection('b', 'Saga', 'series') + collection('c', 'World', 'series') + collection('d', 'Land'))
    expect(book.metadata.other).toEqual({ 'belongs-to-collection': ['Saga', 'World', 'Land'] })
    expect(change(book, (draft) => { draft.metadata.series = { name: 'New', position: '1' } }).metadata).toMatchObject({ series: { name: 'New', position: '1' }, other: { 'belongs-to-collection': ['World', 'Land'] } })
    expect(change(book, (draft) => { draft.metadata.series = { name: 'World' } }).metadata).toMatchObject({ series: { name: 'World' }, other: { 'belongs-to-collection': ['Land'] } })
  })
  it('all copies can be seen, changed, and taken away', () => {
    const book = withMetadata('<dc:title>Uno</dc:title><dc:description>First</dc:description><dc:description xml:lang="fr">Second</dc:description><dc:rights>r1</dc:rights><dc:rights>r2</dc:rights><dc:date>2001</dc:date><dc:date>2002</dc:date>')
    const rest = { 'dc:title': ['Uno'], 'dc:description': ['Second'], 'dc:rights': ['r2'], 'dc:date': ['2002'] }
    expect(book.metadata.other).toEqual(rest)
    expect(change(book, () => {}).metadata).toMatchObject({ title: 'T', description: 'First', rights: 'r1', published: '2001', other: rest })
    const changed = change(book, (draft) => {
      Object.assign(draft.metadata, { title: 'New', description: 'Words', rights: 'mine', published: '2003' })
      for (const name of Object.keys(rest)) delete draft.metadata.other[name]
    })
    expect(changed.metadata).toMatchObject({ title: 'New', description: 'Words', rights: 'mine', published: '2003', other: {} })
    expect(changed.epub.source(changed.epub.path)).not.toMatch(/Uno|First|Second|r1|r2|2001|2002/)
    // those that stay keep what else the book says of them
    const more = change(book, (draft) => { draft.metadata.other['dc:description'].push('Third') })
    expect(more.metadata).toMatchObject({ description: 'First', other: { 'dc:description': ['Second', 'Third'] } })
    expect(more.epub.source(more.epub.path)).toMatch(/xml:lang="fr">Second</)
    // to take one away takes all of its kind
    expect(change(book, (draft) => { delete draft.metadata.description }).metadata).not.toHaveProperty('description')
  })
  it('a new book has them too', () => {
    const { metadata } = withMetadata('<dc:title>Uno</dc:title><dc:description>First</dc:description><dc:description>Second</dc:description>' + collection('a', 'Saga', 'series') + collection('b', 'Shelf', 'set'))
    expect(openBook(writeEpub({ metadata, chapters: [{ title: 'A', content: { text: 'a' } }] }).bytes).metadata).toMatchObject({ title: 'T', description: 'First', series: { name: 'Saga' }, other: metadata.other })
  })
})

describe('isComplete', () => {
  const files = ['alice', 'moby-dick', 'war-and-peace'].map((name) => new Uint8Array(readFileSync(`test/fixtures/${name}.epub`)))
  it('is true of whole books', () => {
    for (const bytes of files) expect(openBook(bytes).isComplete).toBe(true)
    for (const name of ['newer.azw3', 'older.mobi', 'both.mobi']) expect(openKindle(readFileSync(`test/fixtures-kindle/${name}`)).isComplete).toBe(true)
  })
  it('is false of a book that ends too early, has a hole, or lists a page that is not there', () => {
    for (const bytes of files) {
      for (const share of [0.6, 0.9, 0.99]) expect(openBook(bytes.subarray(0, Math.floor(bytes.length * share))).isComplete, `${share}`).toBe(false)
      const at = bytes.length >> 1
      expect(openBook(new Uint8Array(Buffer.concat([bytes.subarray(0, at), bytes.subarray(at + 300)]))).isComplete).toBe(false)
    }
    const pages = { 'a.xhtml': '<p>a</p>', 'b.xhtml': '<p>b</p>' }
    expect(openBook(zipOf(pages)).isComplete).toBe(true)
    expect(openBook(zipOf(pages, undefined, ['b.xhtml'])).isComplete).toBe(false)
    const kindle = readFileSync('test/fixtures-kindle/older.mobi')
    expect(openKindle(kindle.subarray(0, Math.floor(kindle.length * 0.8))).isComplete).toBe(false)
  })
})

it('an item that Spine puts around text in a list says so', () => {
  const book = openBook(zipOf({ 'a.xhtml': '<ul><p>loose</p><li>real</li><ul><li>deep</li></ul></ul><ol><li value="3">x</li>bare</ol>' }))
  const shape = book.blocks(book.span).map((block) => (block.kind === 'list' ? block.items.map((item) => [book.text(item), item.isImplied]) : block.kind))
  expect(shape).toEqual([[['loose', true], ['real', undefined], ['deep', true]], [['x', undefined], ['bare', true]]])
  const [list] = book.blocks(book.span)
  if (list.kind !== 'list') throw new Error()
  const again = openBook(writeEpub({ metadata: { title: 'T' }, chapters: [{ title: '', content: { blocks: [list] } }] }).bytes)
  expect(again.text(again.span)).toBe(book.text(list))
})

it('links that lead to one file and another in turn come quickly, also those to nothing', () => {
  const text = '<p>some words in a paragraph that is like any other one.</p>'.repeat(1500)
  const pages = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`p${i}.xhtml`, `${text}<table><tr><td><p id="c">cell ${i}</p></td></tr></table><p>x <b id="t">target ${i}</b></p>`]))
  const book = openBook(zipOf(pages))
  book.text(book.span)
  for (let i = 0; i < 12; i++) book.targetOf(`OEBPS/p${i}.xhtml#t`)
  const start = performance.now()
  for (let i = 0; i < 1200; i++) {
    const n = i % 12
    expect(book.text(book.targetOf(`OEBPS/p${n}.xhtml#t`)!)).toBe(`x target ${n}`)
    expect(book.text(book.targetOf(`OEBPS/p${n}.xhtml#c`)!)).toBe(`cell ${n}`)
    const none = book.targetOf(`OEBPS/p${n}.xhtml#nope${i}`)!
    expect(none.start).toBe(none.end)
  }
  expect(performance.now() - start).toBeLessThan(700)
})
