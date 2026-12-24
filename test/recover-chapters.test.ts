// Books whose contents list is of no use: one stub entry, or every entry
// leading to the same place. Shapes found in converted store-bought books.
import { describe, it, expect } from 'vitest'
import { parse, Book } from '../src/index'
import { bookToSpec, writeEpub } from '../src/write'
import { CONTAINER_XML, makeZip } from './helpers'
import { assertChapterPartition } from './checkers'

const SENTENCE = 'The road went on over the hill and nobody spoke of what had happened there. '
let salt = 0
/** About `length` characters, different each time so that it does not compress away. */
const prose = (length: number): string => {
  let out = ''
  while (out.length < length) out += `<p>${SENTENCE.replace('hill', `hill ${(++salt * 7919) % 100003} and ${(salt * 104729) % 1000003} trees`)}</p>`
  return out
}

function epub(docs: string[], nav: [label: string, href: string][], names = docs.map((_, i) => `part${i}.xhtml`)): Book {
  const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>P</title></head><body>${body}</body></html>`
  return parse(
    makeZip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': CONTAINER_XML,
      'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid">
<metadata><dc:title>T</dc:title><dc:identifier id="uid">x</dc:identifier><dc:language>en</dc:language></metadata>
<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${names.map((n, i) => `<item id="d${i}" href="${n}" media-type="application/xhtml+xml"/>`).join('')}</manifest>
<spine>${names.map((_, i) => `<itemref idref="d${i}"/>`).join('')}</spine></package>`,
      'OEBPS/nav.xhtml': page(`<nav epub:type="toc"><ol>${nav.map(([label, href]) => `<li><a href="${href}">${label}</a></li>`).join('')}</ol></nav>`),
      ...Object.fromEntries(docs.map((body, i) => [`OEBPS/${names[i]}`, page(body)])),
    }),
  )
}

const START: [string, string][] = [['Start', 'part0.xhtml']]
const titles = (book: Book) => book.chapters().map((c) => c.title)
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
const chapters = (n: number, title: (i: number) => string, length = 15_000) => range(n).map((i) => title(i) + prose(length)).join('')
const p = (text: string) => `<p>${text}</p>`

describe('chapters of a book whose contents list is of no use', () => {
  it('cuts at paragraphs that announce a chapter, across files cut by size', () => {
    const all = p('A Novel') + p('Prologue') + prose(9000) + chapters(12, (i) => p(`Chapter ${i}`))
    const middle = all.indexOf('</p>', all.length / 2) + 4
    const book = epub([all.slice(0, middle), all.slice(middle)], START)
    expect(titles(book)).toEqual(['Start', 'Prologue', ...range(12).map((i) => `Chapter ${i}`)])
    expect(book.toc.map((e) => e.label)).toEqual(['Start']) // the list itself is left alone
    assertChapterPartition(book)
    const rewritten = parse(writeEpub(bookToSpec(book)))
    expect(titles(rewritten)).toEqual(titles(book))
  })

  it('does not take the lines of a printed contents page for chapters', () => {
    const list = range(10).map((i) => p(`Chapter ${i}`)).join('')
    const direct = epub([p('Contents') + list + chapters(10, (i) => p(`Chapter ${i}`))], START)
    expect(titles(direct)).toEqual(['Start', ...range(10).map((i) => `Chapter ${i}`)])
    const apart = epub([p('Contents') + list + prose(2000) + chapters(10, (i) => p(`Chapter ${i}`))], START)
    expect(titles(apart)).toEqual(titles(direct))
    expect(apart.chapters()[1].text.length).toBeGreaterThan(14_000)
  })

  it('finds the chapters named by entries that all lead to one place', () => {
    const names = ['A Bad Start', 'The River', 'Smoke', 'Home']
    const book = epub([p('T') + names.map((n) => p(n) + prose(30_000)).join('')], names.map((n, i) => [n, `part0.xhtml#lost${i}`]))
    expect(titles(book)).toEqual(['part0', ...names])
    expect(book.chapters().slice(1).every((c) => c.text.startsWith(c.title))).toBe(true)
  })

  it('follows the links of a contents page inside the book', () => {
    const names = ['Smoke', 'Ash', 'Ember', 'Rain']
    const list = names.map((n, i) => `<p><a id="t${i}" href="part${i + 1}.xhtml#c${i}">${n} ${[4, 31, 58, 90][i]}</a></p>`).join('')
    // titles link back to the list, and the target may sit below the title
    const docs = names.map((n, i) => `<p><a href="part0.xhtml#t${i}">${n}</a></p><p id="c${i}">It began. </p>${prose(30_000)}`)
    expect(titles(epub([list, ...docs], START))).toEqual(['Start', ...names])
  })

  it('uses headings, but not every small one', () => {
    const book = epub([chapters(6, (i) => `<h2>Place ${i}</h2>` + prose(9000) + '<h4>A note</h4>' + prose(300) + '<h4>Another</h4>' + prose(300) + '<h4>A third</h4>')], START)
    expect(titles(book)).toEqual(range(6).map((i) => `Place ${i}`))
  })

  it('takes bare numbers for chapters, not for pages or talk', () => {
    const word = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight']
    expect(titles(epub([p('T') + word.map((w) => p(w) + prose(8000) + p('“Four?”') + p('two.') + prose(7000)).join('')], START))).toEqual(['Start', ...word])
    expect(titles(epub([p('T') + chapters(80, (i) => p(String(i)), 1800)], START))).toEqual(['Start'])
    expect(titles(epub([p('T') + chapters(20, (i) => p(String(i * 9)), 9000)], START))).toEqual(['Start'])
  })

  it('cuts at files when they differ in length, not when a converter cut them by size', () => {
    const lengths = [2000, 9000, 21_000, 14_000, 30_000, 8000, 17_000, 25_000, 12_000]
    const varied = epub(lengths.map((n, i) => (i === 3 ? p('The Mill') : '') + prose(n)), START)
    expect(varied.chapters()).toHaveLength(9)
    expect(titles(varied).slice(2, 5)).toEqual(['part2', 'The Mill', 'part4'])
    expect(titles(epub(range(10).map(() => prose(30_000)), START))).toEqual(['Start'])
  })

  it('leaves other books alone', () => {
    // short, without any sign of chapters, or with a list that works
    expect(titles(epub([chapters(5, (i) => p(`Chapter ${i}`), 5000)], START))).toEqual(['Start'])
    expect(titles(epub([prose(150_000)], START))).toEqual(['Start'])
    const parts = epub([chapters(5, (i) => p(`Chapter ${i}`)), chapters(5, (i) => p(`Chapter ${i}`))], [['Part A', 'part0.xhtml'], ['Part B', 'part1.xhtml']])
    expect(titles(parts)).toEqual(['Part A', 'Part B'])
    const book = epub([chapters(9, (i) => p(`Chapter ${i}`))], START)
    expect(book.chapters({ granularity: 'spine' })).toHaveLength(1)
    expect(book.chapters({ maxDepth: 1 })).toHaveLength(9)
  })

  it('stays fast on hostile books', () => {
    const start = performance.now()
    const line = (i: number) => `<p id="x${i}"><a href="part0.xhtml#x${(i * 7) % 30_000}">Chapter ${i}</a></p>`
    epub([range(30_000).map(line).join('') + prose(100_000)], START).chapters()
    epub([range(60_000).map((i) => p(String(i))).join('')], START).chapters()
    epub([range(100_000).map(() => '<h1>A</h1>').join('')], START).chapters()
    expect(performance.now() - start).toBeLessThan(6000)
  }, 30_000)
})
