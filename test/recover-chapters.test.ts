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
  describe('titles that have run into the text', () => {
    const run = (title: (i: number) => string, n = 12) => titles(epub([p('A Novel') + chapters(n, (i) => p(`${title(i)} It was a cold morning, and ${SENTENCE.repeat(3)}`))], START)).slice(1)
    const words = 'One Two Three Four Five Six Seven Eight Nine Ten Eleven Twelve'.split(' ')

    it.each([
      ['in words', (i: number) => `CHAPTER ${words[i - 1].toUpperCase()}`],
      ['in digits', (i: number) => `Chapter ${i}`],
      ['in numerals', (i: number) => `Kapitel ${['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'][i - 1]}`],
      ['in another script', (i: number) => `Глава ${i}`],
    ])('are found, since they count: %s', (_name, title) => expect(run(title)).toEqual(range(12).map(title)))

    it('may have a number of two words, and miss one', () => {
      const tens = [...words, ...'Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen'.split(' '), 'Twenty', 'Twenty One', 'Twenty Two']
      expect(run((i) => (i === 5 ? 'He slept.' : `Chapter ${tens[i - 1]}`), 22)).toEqual(tens.filter((_, i) => i !== 4).map((n) => `Chapter ${n}`))
    })

    it('are not confused by the words below them, or a sentence before them', () => {
      const names = [...words, ...'Thirteen Fourteen Fifteen Sixteen Seventeen Eighteen Nineteen'.split(' '), 'Twenty', 'Twenty-One', 'Twenty-Two']
      const text = names.map((n) => p(`Chapter ${n} One day in spring ${SENTENCE.repeat(3)}`) + prose(15_000)).join('')
      expect(titles(epub([p('A Novel') + text], START)).slice(1)).toEqual(names.map((n) => `Chapter ${n}`))
      expect(titles(epub([p('A Novel') + p(`Chapter 2 of my life began when ${SENTENCE.repeat(3)}`) + chapters(12, (i) => p(`Chapter ${i} The road ${SENTENCE.repeat(3)}`))], START)).slice(1)).toEqual(range(12).map((i) => `Chapter ${i}`))
      expect(run((i) => `Chapter ${i} of the statute, as the court read it,`)).toEqual([])
    })

    it('may go on with a small letter where their number is the one that is missing', () => {
      const from = (text: (i: number) => string) => titles(epub([p('A Novel') + chapters(14, (i) => p(`${text(i)} ${SENTENCE.repeat(3)}`), 8000)], START)).slice(1)
      const all = range(14).map((i) => `Chapter ${i}`)
      expect(from((i) => `Chapter ${i} ${i === 6 ? 'it was' : 'The road'}`)).toEqual(all)
      expect(from((i) => `Chapter ${i} ${i % 3 === 1 && i < 14 ? 'de Vries' : 'The road'}`)).toEqual(all)
      // a sentence about a chapter that is there
      expect(from((i) => `Chapter ${i} The road ${i === 4 ? `</p>${p(`Chapter 5 of the law says ${SENTENCE}`)}<p>` : ''}`)).toEqual(all)
    })

    it('may count again in each volume', () => {
      const text = [12, 8, 10].map((n) => chapters(n, (i) => p(`Chapter ${i} The road ${SENTENCE.repeat(3)}`), 8000)).join('')
      expect(titles(epub([p('A Novel') + text], START))).toHaveLength(31)
    })

    it('are not notes, pictures, or sentences', () => {
      for (const title of [(i: number) => `Note ${i}`, (i: number) => `Abb. ${i}`, (i: number) => `Der ${i}`, (i: number) => `Chapter ${(i * 7) % 12}`, () => 'Chapter One']) expect(run(title), title(1)).toEqual([])
    })
  })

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

  it('reads a title that spans several lines', () => {
    const title = (i: number) => `<p>CHAPTER ${i}<br/><br/>THE RIVER ${i}<br/>By a writer of some renown, Chief of the Society<br/>and others of that town</p>`
    expect(titles(epub([chapters(8, title)], START))).toEqual(range(8).map((i) => `CHAPTER ${i} THE RIVER ${i}`))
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
    const titled = lengths.map((n, i) => (i === 4 ? '' : p(`Mill ${i}`)) + prose(n))
    expect(titles(epub(titled, START))).toEqual(['Mill 0', 'Mill 1', 'Mill 2', 'Mill 3', 'part4', 'Mill 5', 'Mill 6', 'Mill 7', 'Mill 8'])
    const plain = lengths.map(prose)
    expect(titles(epub(plain, [['Start', 'ch0.html']], plain.map((_, i) => `ch${i}.html`))).slice(1, 3)).toEqual(['ch1', 'ch2'])
    expect(titles(epub(plain, START))).toEqual(['Start'])
    expect(titles(epub(range(10).map(() => prose(30_000)), START))).toEqual(['Start'])
  })

  it('leaves the files of a book without a working list alone when they split it well', () => {
    const files = range(20).map((i) => (i % 7 === 1 ? p(`Part ${i}`) : '') + prose(14_000))
    expect(epub(files, [['Lost', 'gone.xhtml']]).chapters()).toHaveLength(20)
  })

  it('keeps the names of a list that works in part', () => {
    const front: [string, string][] = [['Cover', 'part0.xhtml'], ['Copyright', 'part1.xhtml'], ['The Long Road', 'part2.xhtml'], ['About the Author', 'part10.xhtml']]
    const lengths = [9000, 21_000, 14_000, 30_000, 8000, 17_000, 25_000, 12_000]
    const book = epub([p('T'), p('(c)'), ...lengths.map((n) => '<p><img src="o.png" alt=""/></p>' + prose(n)), p('She writes.')], front)
    expect(titles(book)).toEqual(['Cover', 'Copyright', 'The Long Road', ...range(7).map((i) => `part${i + 2}`), 'About the Author'])
  })

  it('does not cut at the pictures of a list of illustrations', () => {
    const plates = range(12).map((i) => `<p><a href="part0.xhtml#p${i}">The Castle, plate ${i}</a></p>`).join('')
    const body = range(12).map((i) => (i % 2 ? p(`Chapter ${(i + 1) / 2}`) : '') + prose(6000) + `<p id="p${i}"><img src="${i}.png" alt="plate"/></p>` + prose(6000)).join('')
    expect(titles(epub([p('T') + plates + body], START))).toEqual(['Start', ...range(6).map((i) => `Chapter ${i}`)])
  })

  it('removes the whole list of an anthology whose stories number their chapters alike', () => {
    const list = [1, 2].map((s) => p(`Story ${s}`) + range(6).map((i) => p(`Chapter ${i}`)).join('')).join('')
    const story = () => chapters(6, (i) => p(`Chapter ${i}`))
    const book = epub([list + prose(3000) + story() + story()], START)
    expect(titles(book)).toEqual(['Start', ...range(6).map((i) => `Chapter ${i}`), ...range(6).map((i) => `Chapter ${i}`)])
    expect(Math.min(...book.chapters().slice(1).map((c) => c.text.length))).toBeGreaterThan(10_000)
  })

  it('does not cut at a list that says something about each chapter', () => {
    const list = range(10).map((i) => p(`Chapter ${i}`) + prose(400)).join('')
    expect(titles(epub([chapters(10, (i) => p(`Chapter ${i}`)) + p('Contents') + list], START))).toEqual(range(10).map((i) => `Chapter ${i}`))
  })

  it('does not take the pages of a book with one file per page for chapters', () => {
    const pages = range(120).map((i) => `<p><img src="${i}.png" alt=""/></p>` + prose(i % 5 ? 900 : 2400))
    expect(titles(epub(pages, START))).toEqual(['Start'])
  })

  it('tells a title from the same word in a conversation', () => {
    const names = ['Smoke', 'Run', 'Yes', 'Morning']
    const book = epub([p('T') + names.map((n) => p('“Run!”') + p('“Yes.”') + p(n) + prose(30_000)).join('')], names.map((n) => [n, 'part0.xhtml']))
    expect(titles(book)).toEqual(['part0', ...names])
  })

  it('ignores countdowns, years, and printer keys among numbered chapters', () => {
    const word = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twenty']
    const body = word.slice(0, 11).map((w) => p(w) + prose(12_000)).join('') + ['Five.', 'Four.', 'Two.', '1943'].map((w) => p(w) + prose(900)).join('')
    expect(titles(epub([p('0987654321') + prose(300) + body], START))).toEqual(['Start', ...word.slice(0, 11)])
  })

  it('takes a number and a name in two headings for one chapter', () => {
    const book = epub([chapters(10, (i) => `<h2>Chapter ${i}</h2><h3>The Tale of ${i}</h3>`, 14_000)], START)
    expect(book.chapters()).toHaveLength(10)
    const lines = epub([p('T') + p('Part One') + chapters(10, (i) => p(`Chapter ${i}`))], START)
    expect(titles(lines).slice(0, 3)).toEqual(['Start', 'Part One Chapter 1', 'Chapter 2'])
  })

  it('removes page numbers from listed titles, but not numbers of their own', () => {
    const linked = (names: string[]) => epub([names.map((n, i) => `<p><a href="part${i + 1}.xhtml">${n}</a></p>`).join(''), ...names.map(() => prose(36_000))], START)
    expect(titles(linked([3, 31, 58, 90, 117].map((page, i) => `The ${['Mill', 'Fox', 'Well', 'Oak', 'Sea'][i]} . . ${page}`))).slice(1)).toEqual(['The Mill', 'The Fox', 'The Well', 'The Oak', 'The Sea'])
    const sonnets = ['Sonnet 18', 'Sonnet 29', 'Sonnet 73', 'Sonnet 116', 'Sonnet 130']
    expect(titles(linked(sonnets)).slice(1)).toEqual(sonnets)
    const years = ['Winter 1914', 'Spring 1916', 'Verdun 1917', 'Home 1919']
    expect(titles(linked(years)).slice(1)).toEqual(years)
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

  it('says that the list was of no use, once', () => {
    const all = chapters(12, (i) => p(`Chapter ${i}`))
    const found = epub([p('A Novel'), all], START)
    expect(found.warnings).toEqual([])
    for (const _ of range(2)) expect(found.chapters().length).toBeGreaterThan(10)
    expect(found.warnings.map((w) => [w.code, w.message])).toEqual([['toc', expect.stringMatching(/\d% of the book in one chapter; chapters were found in the text/)]])

    // cut by size, with nothing that names a chapter
    const lost = epub(range(6).map(() => prose(60_000)), START)
    expect(titles(lost)).toEqual(['Start'])
    expect(lost.warnings.map((w) => w.message)).toEqual([expect.stringMatching(/nothing in the text shows.*'spine' cuts at its 6 files/)])
    expect(lost.chapters({ granularity: 'spine' })).toHaveLength(6)
  })

  it('joins the files of a chapter when the list is good', () => {
    const files = range(24).map((i) => (i % 3 === 1 ? `<h1>Chapter ${(i + 2) / 3}</h1>` : '') + prose(8000))
    const book = epub(files, range(8).map((i) => [`Chapter ${i}`, `part${(i - 1) * 3}.xhtml`]))
    expect(titles(book)).toEqual(range(8).map((i) => `Chapter ${i}`))
    expect(book.chapters().every((c) => c.end.spineIndex - c.start.spineIndex === 3)).toBe(true)
    expect(book.warnings).toEqual([])
    assertChapterPartition(book)
  })

  it('knows the volumes of a Chinese classic, not a volume that is mentioned', () => {
    const numbers = '一二三四五六七八'.split('')
    for (const title of [(n: string) => `卷${n}`, (n: string) => `漢書\u3000卷${n}`, (n: string) => `卷之${n} 高帝`]) {
      const all = numbers.map((n) => p(title(n)) + prose(20_000) + p(`語在卷${n}。`) + p(`卷${n}所載`)).join('')
      expect(titles(epub([all], [['Start', 'part0.xhtml']]))).toEqual(numbers.map((n) => title(n).replace(/\s+/g, ' ')))
    }
  })

  it('stays fast on hostile books', () => {
    const start = performance.now()
    const line = (i: number) => `<p id="x${i}"><a href="part0.xhtml#x${(i * 7) % 30_000}">Chapter ${i}</a></p>`
    epub([range(30_000).map(line).join('') + prose(100_000)], START).chapters()
    epub([range(60_000).map((i) => p(String(i))).join('')], START).chapters()
    epub([range(100_000).map(() => '<h1>A</h1>').join('')], START).chapters()
    expect(performance.now() - start).toBeLessThan(6000)
  }, 30_000)

  describe('from a contents page without links', () => {
    const names = ['The Mill', 'A Letter', 'Two Roads', 'The Bridge', 'Home Again', 'After the Rain', 'The Last Boat']
    const list = `<h1>A Book</h1><p>Ann Walker</p><p>What is in it:</p><p>${names.map((name, i) => `${name}. . . . ${i * 7 + 3}`).join('<br/>')}</p>`
    const body = names.map((name) => p(`${name}.`) + prose(16_000)).join('')

    it('cuts at the lines that it lists, in front of the text or behind it', () => {
      expect(titles(epub([list + body], START)).slice(1)).toEqual(names.map((name) => `${name}.`))
      expect(titles(epub([`<h1>A Book</h1>${prose(300)}${body}${list}`], START)).slice(1)).toEqual(names.map((name) => `${name}.`))
      assertChapterPartition(epub([list + body], START))
    })

    it('does not take a list of pictures, of persons, or of who wrote the letters', () => {
      const plates = range(12).map((i) => `A View of the ${['Hill', 'Ford', 'Mill', 'Barn'][i % 4]} ${'abcdefghijkl'[i]}`)
      const shown = plates.map((plate) => prose(9_000) + p(plate)).join('')
      expect(titles(epub([`${p('LIST OF ILLUSTRATIONS')}<p>${plates.join('<br/>')}</p>${shown}`], START))).toHaveLength(1)
      const pictured = plates.map((plate) => `${prose(9_000)}<p><img src="p.png" alt=""/></p>${p(plate)}`).join('')
      expect(titles(epub([`<p>${plates.join('<br/>')}</p>${pictured}`], START))).toHaveLength(1)

      const minor = ['A SERVANT.', 'THE DOCTOR.', 'A SOLDIER.', 'THE BAKER.', 'A PRIEST.', 'THE MAYOR.']
      const turn = (who: string) => p(who) + p(SENTENCE.repeat(5))
      const acts = minor.map((who) => range(20).map((i) => turn(['ANN.', 'BO.', 'CY.'][i % 3])).join('') + turn(who)).join('')
      expect(titles(epub([`<p>${['ANN.', 'BO.', 'CY.', ...minor].join('<br/>')}</p>${acts}${acts.replaceAll(/<p>(?:A|THE) [A-Z]+\.<\/p>/g, '')}${acts.replaceAll(/<p>(?:A|THE) [A-Z]+\.<\/p>/g, '')}`], START))).toHaveLength(1)

      const writers = ['Ann Walker', 'Bo Li', 'Cy Stone', 'Dee Marsh', 'Eve North', 'Flo West']
      expect(titles(epub([`<p>${writers.join('<br/>')}</p>${writers.map((who) => prose(18_000) + p(who)).join('')}`], START))).toHaveLength(1)
    })

    it('may list its own pictures, and stands beside a list of others', () => {
      const all = [names[0], 'List of Illustrations', ...names.slice(1)]
      const text = all.map((name) => p(name) + prose(14_000)).join('')
      expect(titles(epub([`${p('Contents')}<p>${all.join('<br/>')}</p>${text}`], START)).slice(1)).toEqual(all)
      // the longer list of pictures does not count, also where its captions are lines of their own
      const plates = range(21).map((i) => `A View of the Hill ${'abcdefghijklmnopqrstu'[i]}`)
      const shown = names.map((name, i) => p(name) + plates.slice(i * 3, i * 3 + 3).map((plate) => prose(6_000) + p(plate)).join('')).join('')
      expect(titles(epub([`<h1>A Book</h1><p>${names.join('<br/>')}</p>${p('LIST OF ILLUSTRATIONS')}<p>${plates.join('<br/>')}</p>${shown}`], START)).slice(1)).toEqual(names)
    })

    it('needs most of its lines to come again, and none of them often', () => {
      const half = names.flatMap((name) => [name, `What happens there, ${name.toLowerCase()}`])
      const text = names.map((name) => p(name) + prose(16_000)).join('')
      expect(titles(epub([`<p>${half.join('<br/>')}</p>${text}`], START))).toHaveLength(1)
    })

    it('takes each line once, with the marks of notes left out', () => {
      const listed = names.map((name, i) => (i === 2 ? `${name}[1]` : name))
      const text = names.map((name) => p(name) + prose(8_000) + (name === 'Two Roads' ? p('A Letter') : '') + prose(8_000)).join('')
      expect(titles(epub([`<h1>A Book</h1><p>${listed.join('<br/>')}</p>${text}`], START)).slice(1)).toEqual(names)
    })

    it('does not take the turns of a play, or lines that come in another order', () => {
      const turns = range(400).map((i) => p(['ANN.', 'BO.', 'CY.', 'DEE.', 'EVE.'][i % 5]) + p(SENTENCE.repeat(4))).join('')
      expect(titles(epub([turns], START))).toHaveLength(1)
      const mixed = [3, 0, 6, 1, 5, 2, 4].map((i) => p(`${names[i]}.`) + prose(16_000)).join('')
      expect(titles(epub([list + mixed], START))).toHaveLength(1)
    })
  })
})
