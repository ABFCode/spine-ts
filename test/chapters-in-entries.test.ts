// Chapters that the contents list leaves out: a whole novel in one entry of a collection, files that a converter cut
// by their size, and titles that only their numbers give away. The other half: what counts, and is no chapter.
import { describe, expect, it } from 'vitest'
import { editBook, writeEpub } from '../src/api/write/index'
import { openBook } from '../src/api/openBook'
import type { Book } from '../src/api/book'
import { CONTAINER_XML, makeZip } from './helpers'

let seed = 11
const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n
const word = () => Array.from({ length: 2 + next(7) }, () => 'etaoinshrdlucmfw'[next(16)]).join('')
/** About so many letters, as no packer can make them small. */
const prose = (length: number): string => {
  let out = ''
  for (let n = 0; n < length; ) {
    const text = `Then ${Array.from({ length: 50 }, word).join(' ')}.`
    out += `<p>${text}</p>`
    n += text.length
  }
  return out
}
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
const p = (text: string) => `<p>${text}</p>`
const WORDS = 'One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve'.split(' ')
const chapters = (from: number, to: number, title: (n: number) => string, length = 12_000) => range(from, to).map((n) => title(n) + prose(length)).join('')

type Listed = readonly [title: string, file: number | string, below?: readonly Listed[]]
function made(files: readonly string[], list?: readonly Listed[], meta = ''): Book {
  const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>A Book</title></head><body>${body}</body></html>`
  const items = (entries: readonly Listed[]): string => `<ol>${entries.map(([title, at, below]) => `<li><a href="${typeof at === 'number' ? `p${at}.xhtml` : at}">${title}</a>${below ? items(below) : ''}</li>`).join('')}</ol>`
  return openBook(makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid"><metadata><dc:title>T</dc:title><dc:identifier id="uid">x</dc:identifier><dc:language>en</dc:language>${meta}</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${files.map((_, i) => `<item id="i${i}" href="p${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${files.map((_, i) => `<itemref idref="i${i}"/>`).join('')}</spine></package>`,
    'OEBPS/nav.xhtml': page(list ? `<nav epub:type="toc">${items(list)}</nav>` : ''),
    ...Object.fromEntries(files.map((body, i) => [`OEBPS/p${i}.xhtml`, page(body)])),
  }))
}
/** Each title, moved to the right by its depth. */
const shape = (book: Book) => book.chapters.map(({ title, depth }) => '  '.repeat(depth) + title)
const below = (titles: readonly string[]) => titles.map((title) => `  ${title}`)
/** One novel of a collection, among two that are short. */
const novel = (body: string, title = 'The Long Novel') => made([p('The Tale') + prose(40_000), body, p('The Fable') + prose(40_000)], [['The Tale', 0], [title, 1], ['The Fable', 2]])

describe('a long entry of the contents list', () => {
  it('has its chapters below it, and stays', () => {
    const count = (n: number) => chapters(1, n, (i) => p(`Chapter ${i}`))
    const book = made([p('The Hill') + count(10), p('The Lake') + count(9), p('The Road') + count(12)], [['The Hill', 0], ['The Lake', 1], ['The Road', 2]])
    const titles = (n: number) => below(range(1, n).map((i) => `Chapter ${i}`))
    expect(shape(book)).toEqual(['The Hill', ...titles(10), 'The Lake', ...titles(9), 'The Road', ...titles(12)])
    const [hill, first, second] = book.chapters
    expect(book.text(hill.own)).toBe('The Hill')
    expect(hill.whole.end).toBe(book.chapters[11].own.start)
    expect(book.text(first.own)).toMatch(/^Chapter 1\n\nThen /)
    expect(first.whole.end).toBe(second.own.start)
    expect(second.path).toEqual(['The Hill', 'Chapter 2'])
    // all of the text is still there, once
    expect(book.chapters.map(({ own }) => book.text(own)).join('\n\n')).toBe(book.text(book.span))
    expect(book.check().map(({ code, severity }) => [code, severity])).toEqual([['contents', 'repaired']])
  })

  it.each([
    ['words', (n: number) => WORDS[n - 1].toUpperCase()],
    ['figures', String],
    ['figures of two digits', (n: number) => String(n).padStart(2, '0')],
    ['numerals', (n: number) => ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][n - 1]],
    ['numerals with a name', (n: number) => `${['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][n - 1]}. The Otter`],
    ['words with a name', (n: number) => `${WORDS[n - 1]}: The Otter`],
    ['another language', (n: number) => `Глава ${n}`],
  ])('may count in %s', (_name, title) => {
    expect(shape(novel(chapters(1, 10, (n) => p(title(n)))))).toEqual(['The Tale', 'The Long Novel', ...below(range(1, 10).map(title)), 'The Fable'])
  })

  it.each([
    ['in tags within the line', (n: number) => `<p class="c"><a id="n${n}"></a><b><i>Chapter</i> ${n}</b></p>`],
    ['in a line of its own above the name', (n: number) => `<h2>${n}<br/>The Otter</h2>`],
    ['with spaces that are written as entities', (n: number) => `<div>&nbsp;&#160;${WORDS[n - 1]}&nbsp;</div>`],
  ])('may count %s', (_name, title) => expect(novel(chapters(1, 10, title)).chapters).toHaveLength(13))

  it('has its parts, prologue, and epilogue too, but no second list of them', () => {
    const printed = ['Prologue', 'Part One', ...range(1, 5).map((n) => `Chapter ${n}`), 'Part Two', ...range(6, 9).map((n) => `Chapter ${n}`), 'Epilogue'].map(p).join('')
    const body = `${printed}${p('Prologue')}${prose(5000)}${p('Part One')}${prose(400)}${chapters(1, 5, (n) => p(`Chapter ${n}`))}${p('Part Two')}${chapters(6, 9, (n) => p(`Chapter ${n}`))}${p('Epilogue')}${prose(5000)}${p('Part One of the next novel')}${p('Part One')}${prose(1000)}`
    expect(shape(novel(body)).slice(2, -1)).toEqual(below(['Prologue', 'Part One', ...range(1, 5).map((n) => `Chapter ${n}`), 'Part Two Chapter 6', ...range(7, 9).map((n) => `Chapter ${n}`), 'Epilogue']))
  })

  it('may be a part whose numbers go on from the part before, and a short part is treated like its neighbours', () => {
    const part = (from: number, to: number) => chapters(from, to, (n) => p(String(n)))
    const book = made([part(1, 3), part(4, 13), part(14, 16)], [['Part One', 0], ['Part Two', 1], ['Part Three', 2]])
    expect(shape(book)).toEqual(['Part One', ...below(['1', '2', '3']), 'Part Two', ...below(range(4, 13).map(String)), 'Part Three', ...below(['14', '15', '16'])])
  })

  it('may be a chapter whose followers are not listed: they stand beside it', () => {
    const titles = range(3, 12).map((n) => `Chapter ${n}`)
    const book = made([p('Chapter 1') + prose(30_000), p('Chapter 2') + prose(30_000), chapters(3, 12, (n) => p(`Chapter ${n}`))], [['Chapter 1', 0], ['Chapter 2', 1], ['Chapter 3', 2]])
    expect(shape(book)).toEqual(['Chapter 1', 'Chapter 2', ...titles])
  })

  it('may begin and end within a file', () => {
    const one = (id: string, title: string, n: number) => `<h1 id="${id}">${title}</h1>${chapters(1, n, (i) => p(`Chapter ${i}`))}`
    const list: Listed[] = [['The Hill', 'p0.xhtml#a'], ['The Lake', 'p0.xhtml#b'], ['The Road', 'p0.xhtml#c']]
    const expected = ['The Hill', ...below(range(1, 9).map((n) => `Chapter ${n}`)), 'The Lake', ...below(range(1, 10).map((n) => `Chapter ${n}`)), 'The Road', ...below(range(1, 3).map((n) => `Chapter ${n}`))]
    const body = one('a', 'The Hill', 9) + one('b', 'The Lake', 10) + one('c', 'The Road', 3)
    expect(shape(made([body], list))).toEqual(expected)
    // where no quick look can tell, the file is read
    expect(shape(made([`<p><![CDATA[x]]></p>${body}`], list)).slice(-expected.length)).toEqual(expected)
  })

  it('keeps its chapters when the book is changed', () => {
    const count = (n: number) => chapters(1, n, (i) => p(`Chapter ${i}`))
    const book = made([p('The Hill') + count(10), p('The Lake') + count(9), p('The Road') + count(12)], [['The Hill', 0], ['The Lake', 1], ['The Road', 2]])
    expect(book.chapters).toHaveLength(34)
    const renamed = editBook(book)
    renamed.metadata.title = 'Another'
    expect(shape(openBook(writeEpub(renamed).bytes))).toEqual(shape(book))
    const shorter = editBook(book)
    shorter.removeChapter(book.chapters[2])
    expect(shape(openBook(writeEpub(shorter).bytes))).toEqual(shape(book).filter((_, i) => i !== 2))
  })
})

describe('a long book without a contents list, cut into files by size', () => {
  const split = (text: string, pieces: number) => {
    const all = text.match(/<p>.*?<\/p>/g)!
    const size = Math.ceil(all.length / pieces)
    return range(0, pieces - 1).map((i) => all.slice(i * size, (i + 1) * size).join(''))
  }

  it('has the chapters that count, wherever the files begin', () => {
    const files = split(chapters(1, 24, (n) => p(`${n}. The Otter`), 20_000), 5)
    const book = made(files)
    expect(shape(book)).toEqual(range(1, 24).map((n) => `${n}. The Otter`))
    expect(book.chapters.map(({ own }) => book.text(own)).join('\n\n')).toBe(book.text(book.span))
    expect(book.check().map(({ message }) => message)).toEqual(['there is no working contents list; chapters were found in the text instead'])
  })

  it('keeps the files that stand before them', () => {
    expect(shape(made([p('A Novel, by someone.'), ...split(chapters(1, 24, (n) => p(`${n} - The Otter`), 20_000), 5)]))).toEqual(['', ...range(1, 24).map((n) => `${n} - The Otter`)])
  })

  it('stays as it is if nothing counts', () => {
    expect(made(split(prose(500_000), 5)).chapters).toHaveLength(5)
  })
})

describe('titles that only count', () => {
  /** A book with one entry for all. */
  const whole = (body: string) => shape(made([p('A Novel') + prose(400) + body], [['Start', 0]])).slice(1)

  it('may be a number and a name', () => {
    expect(whole(chapters(1, 12, (n) => p(n === 2 ? '2 -Otter' : `${n} - The Otter`)))).toEqual(range(1, 12).map((n) => (n === 2 ? '2 -Otter' : `${n} - The Otter`)))
  })

  it('may be capitals that the text goes on from, of which some are lost', () => {
    const lost = [2, 3, 6, 9, 11]
    const body = chapters(1, 16, (n) => (lost.includes(n) ? '' : p(`${n}. “WHO IS THERE,” ${'said the otter to the heron at the lake. '.repeat(4)}`)))
    const found = whole(body)
    expect(found).toHaveLength(11)
    for (const title of found) expect(title).toMatch(/^\d+\. “WHO IS THERE,” said the.*…$/)
  })

  it('are found among page numbers, and one may be lost', () => {
    let page = 7
    const scanned = (length: number) => range(1, Math.round(length / 1600)).map(() => `${prose(1500)}${p(String(++page))}`).join('')
    const body = range(1, 12).map((n) => (n === 2 ? '' : p(WORDS[n - 1])) + scanned(30_000)).join('')
    expect(whole(body)).toEqual(WORDS.filter((_, i) => i !== 1))
    // or misread, and is still the same kind of line
    const label = (n: number) => `• ${n === 3 ? 5 : n} •`
    expect(whole(range(1, 12).map((n) => p(label(n)) + scanned(30_000)).join(''))).toEqual(range(1, 12).map(label))
  })

  it('may stand at the top of every page: the first counts', () => {
    const body = range(1, 10).map((n) => range(1, 6).map(() => p(`${n} - The Otter`) + prose(4000)).join('')).join('')
    const book = made([p('A Novel') + prose(400) + body], [['Start', 0]])
    expect(shape(book).slice(1)).toEqual(range(1, 10).map((n) => `${n} - The Otter`))
    for (const { own } of book.chapters.slice(1)) expect(book.text(own).length).toBeGreaterThan(20_000)
  })
})

describe('what counts, and is no chapter', () => {
  const stays = (body: string, title = 'The Long Novel') => expect(shape(novel(body, title))).toEqual(['The Tale', title, 'The Fable'])

  it('scenes of a chapter', () => {
    const scenes = chapters(1, 10, (n) => p(String(n)))
    for (const title of ['Chapter 7', 'CHAPTER SEVEN The Otter', '7', 'Seven', '7. The Otter', 'VII: The Otter', 'Day Seven', 'Letter VII']) stays(scenes, title)
    // nor below a chapter that has an entry of its own
    const book = made([p('Chapter 1'), scenes, p('The End') + prose(40_000)], [['Chapter 1', 0, [['The Otter', 1]]], ['The End', 2]])
    expect(shape(book)).toEqual(['Chapter 1', '  The Otter', 'The End'])
  })

  it('scenes that count anew in each chapter', () => {
    stays(range(1, 5).map((n) => p(`The Otter Came ${'Again '.repeat(n)}`) + chapters(1, 4, (i) => p(String(i)), 9000)).join(''))
  })

  it('page numbers, verses, and items of a list', () => {
    stays(chapters(1, 80, (n) => p(String(n)), 1500))
    stays(chapters(1, 50, (n) => `<h2>${n}</h2>`, 3000))
    stays(prose(60_000) + range(1, 8).map((n) => p(`${n}. Never feed the otter`) + prose(300)).join('') + prose(60_000))
    stays(`<ol>${range(1, 10).map((n) => `<li>${n}. The Otter${prose(12_000)}</li>`).join('')}</ol>`)
  })

  it('years, and numbers in no order', () => {
    stays(chapters(1911, 1920, (n) => p(String(n))))
    stays([40, 3, 17, 8, 25, 1, 90, 12, 60, 5].map((n) => p(String(n)) + prose(12_000)).join(''))
  })

  it('answers, and sentences that begin with a chapter', () => {
    stays(chapters(1, 10, (n) => p(`“${WORDS[n - 1]}!”`)))
    stays(chapters(1, 10, (n) => p(`Chapter ${n} of the law says so.`)))
  })

  it('a hundred thousand lines and more', () => {
    const lines = (n: number) => Array.from({ length: n }, () => p(String(1 + next(150)))).join('')
    expect(made([lines(150_000)], [['All', 0]]).chapters).toHaveLength(1)
    expect(made([p('The Hill') + lines(150_000), p('The Lake') + lines(150_000), p('The Road') + lines(150_000)], [['The Hill', 0], ['The Lake', 1], ['The Road', 2]]).chapters).toHaveLength(3)
  })

  it('notes', () => stays(chapters(1, 10, (n) => p(`Chapter ${n}`)), 'Notes'))

  it('anything in a list that was made with the text in view', () => {
    const files = [chapters(1, 10, (n) => p(`Chapter ${n}`)), p('The Lake') + prose(40_000)]
    const list: Listed[] = [['The Hill', 0], ['The Lake', 1]]
    expect(shape(made(files, list, '<meta name="spine:chapters" content="settled"/>'))).toEqual(['The Hill', 'The Lake'])
    expect(shape(made(files, list))).toHaveLength(12)
  })

  it('anything in an entry that is as long as a chapter', () => stays(chapters(1, 8, (n) => p(`Chapter ${n}`), 10_000)))
})
