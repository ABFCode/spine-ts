// What the last reviews before 1.0 found.
// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { elementAt, rangeOfSpan, spanOfRange } from '../src/api/dom'
import { openKindle } from '../src/api/kindle'
import { openBook } from '../src/api/openBook'
import { spanIn } from '../src/api/place'
import { writeEpub } from '../src/api/write/index'
import { CONTAINER_XML, makeZip } from './helpers'

const simpleEpub = (files: Record<string, string | Uint8Array>, { manifest = '' } = {}) =>
  makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="p" href="p.xhtml" media-type="application/xhtml+xml"/>${manifest}</manifest><spine><itemref idref="p"/></spine></package>`,
    ...Object.fromEntries(Object.entries(files).map(([name, content]) => [`OEBPS/${name}`, content])),
  })
const bookOf = (body: string, files: Record<string, string | Uint8Array> = {}, manifest = '') =>
  openBook(simpleEpub({ 'p.xhtml': `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`, ...files }, { manifest }))
const page = (html: string): Element => {
  const root = document.createElement('div')
  root.innerHTML = html
  return root
}

describe('showing', () => {
  it('a file made to fill the memory with one picture does not', () => {
    const picture = new Uint8Array(1_000_000)
    const book = bookOf(`<p>${'<img src="i.png" alt="a"/>'.repeat(300)}</p>`, { 'i.png': picture }, '<item id="i" href="i.png" media-type="image/png"/>')
    const html = book.html(book.span)
    expect(html.length).toBeLessThan(66_000_000)
    expect(html.match(/<img src="data:/g)!.length).toBeGreaterThan(40)
    expect(html.match(/<img /g)).toHaveLength(300)
  })
  it('a picture that stands in the page itself is shown', () => {
    const book = bookOf('<p><img src="data:image/png;base64,AAAA" alt="a"/><img src="data:text/html,x" alt="b"/></p>')
    expect(book.html(book.span)).toContain('<img src="data:image/png;base64,AAAA" alt="a"><img alt="b">')
  })
  it('many marks in one paragraph take their time once', () => {
    const book = bookOf(`<p>${'the quick brown fox jumps<br/>'.repeat(20_000)}</p>`)
    const marks = book.search('e')
    const start = performance.now()
    const html = book.html(book.span, { marks })
    expect(html.match(/<mark/g)).toHaveLength(marks.length)
    expect(performance.now() - start).toBeLessThan(3000)
  })
  it('marks that overlap say so, whatever their order', () => {
    const book = bookOf('<p>abcdefgh</p>')
    const [block] = book.leafBlocks(book.span)
    if (!('inlines' in block)) throw new Error()
    const marks = [spanIn(block, 4, 7), spanIn(block, 0, 5), spanIn(block, 2, 3)]
    expect(book.html(book.span, { marks }).replace(/ data-place="[^"]*"/, '')).toBe('<p><mark data-mark="1">ab</mark><mark data-mark="1 2">c</mark><mark data-mark="1">d</mark><mark data-mark="0 1">e</mark><mark data-mark="0">fg</mark>h</p>')
  })
  it('letters that nobody sees do not move the others', () => {
    const book = bookOf('<p>Call me\u0001 Ishmael.</p><pre>a&#13;&#10;b Ishmael</pre>')
    const hits = book.search('Ishmael')
    const root = page(book.html(book.span, { marks: hits }))
    expect(hits).toHaveLength(2)
    for (const hit of hits) {
      expect(rangeOfSpan(root, hit)!.toString()).toBe('Ishmael')
      expect(spanOfRange(rangeOfSpan(root, hit)!)).toEqual({ start: hit.start, end: hit.end })
    }
  })
  it('there is a way to each picture and rule', () => {
    const book = bookOf('<p>x</p><figure id="a"><img src="i.png" alt=""/><figcaption>Cap</figcaption></figure><p id="b"><img src="i.png" alt=""/></p><figure id="c"><img src="i.png" alt=""/></figure><hr id="d"/><p>y</p>')
    const root = page(book.html(book.span))
    for (const id of 'abcd') {
      const { start } = book.targetOf(`OEBPS/p.xhtml#${id}`)!
      expect(rangeOfSpan(root, { start, end: start }), id).toBeDefined()
      expect(elementAt(root, start)!.dataset.place, id).toBe(start)
    }
    const { start } = book.targetOf('OEBPS/p.xhtml#a')!
    expect(rangeOfSpan(root, { start, end: book.span.end })!.cloneContents().querySelectorAll('img')).toHaveLength(3)
  })
})

describe('damage', () => {
  const alice = new Uint8Array(readFileSync('test/fixtures/alice.epub'))
  const without = (from: number, length: number) => new Uint8Array([...alice.subarray(0, from), ...alice.subarray(from + length)])
  it('a book with a hole in the middle has what stands on both sides', () => {
    const letters = openBook(alice).text(openBook(alice).span).length
    let read = 0
    for (let i = 1; i < 20; i++) {
      try {
        const book = openBook(without(Math.floor((alice.length * i) / 20), 700))
        expect(book.check().some(({ severity }) => severity === 'lost'), `${i}`).toBe(true)
        if (book.text(book.span).length > letters / 2) read++
      } catch (error) {
        expect(error, `${i}`).toMatchObject({ code: 'damaged' })
      }
    }
    expect(read).toBeGreaterThan(14)
  })
  it('a few wrong letters are no loss to tell people about', () => {
    const bytes = new Uint8Array([...new TextEncoder().encode(`<html><body><p>${'word '.repeat(400)}`), 0xe9, ...new TextEncoder().encode('</p></body></html>')])
    const few = openBook(simpleEpub({ 'p.xhtml': bytes }))
    expect(few.check().filter(({ code }) => code === 'decoding')).toMatchObject([{ severity: 'info' }])
  })
})

describe('the public face', () => {
  it('garbage is no book, for either format', () => {
    for (const open of [openBook, openKindle]) expect(() => open(new TextEncoder().encode('no book at all, '.repeat(20)))).toThrow(expect.objectContaining({ code: 'not_a_book' }))
  })
  it('wrong values are told at once', () => {
    const book = bookOf('<p>x</p>')
    const wrong: unknown = null
    expect(() => spanIn(wrong as never, 0, 1)).toThrow(expect.objectContaining({ code: 'invalid_argument' }))
    expect(() => book.epub.source(5 as never)).toThrow(expect.objectContaining({ code: 'invalid_argument' }))
    expect(() => (book.chapters as unknown[]).push(1)).toThrow(TypeError)
  })
  it('a table with nothing but a caption keeps its words', () => {
    const book = bookOf('<table id="t"><caption>Only a caption</caption></table><p>after</p>')
    const { bytes } = writeEpub({ metadata: { title: 'T' }, chapters: [{ title: '', content: { blocks: book.blocks(book.span) } }] })
    const again = openBook(bytes)
    expect(again.text(again.span)).toBe('Only a caption\n\nafter')
  })
})
