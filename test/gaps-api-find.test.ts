// Finding things again and cutting them out: bookmarks, search, passages, parts of trees, contents lists, and roles.
import { describe, expect, it } from 'vitest'
import type { Book } from '../src/api/book'
import type { Bookmark } from '../src/api/bookmark'
import { insideBook, openBook } from '../src/api/openBook'
import type { PassageOptions } from '../src/api/passages'
import { isPlace, offsetIn, placeOf, spanIn, type Place, type Span } from '../src/api/place'
import { roleOfTitle, roleOfType } from '../src/api/roles'
import type { SearchOptions } from '../src/api/search'
import type { Block, LeafBlock, TextBlock, TextOptions } from '../src/api/types'
import { writeEpub as writeSpec } from '../src/write/index'
import { isSpineError } from './engine'
import { CONTAINER_XML, makeZip } from './helpers'

const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`

interface Entry {
  title: string
  href?: string
  below?: Entry[]
}

interface Made {
  /** Undefined: no contents list at all. */
  toc?: Entry[] | undefined
  landmarks?: readonly (readonly [type: string, href: string])[]
  /** The files that are not linear. */
  aside?: readonly number[]
  meta?: string
}

/** An EPUB made by hand: whatever is odd in its contents list stays as it is. A body that begins with `<html` or `<!` is a whole page. */
function made(bodies: readonly string[], { toc, landmarks = [], aside = [], meta = '' }: Made = {}): Book {
  const list = (entries: readonly Entry[]): string =>
    `<ol>${entries.map(({ title, href, below }) => `<li>${href === undefined ? `<span>${title}</span>` : `<a href="${href}">${title}</a>`}${below ? list(below) : ''}</li>`).join('')}</ol>`
  const nav = page(`${toc ? `<nav epub:type="toc">${list(toc)}</nav>` : ''}<nav epub:type="landmarks"><ol>${landmarks.map(([type, href]) => `<li><a epub:type="${type}" href="${href}">x</a></li>`).join('')}</ol></nav>`)
  return openBook(makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid"><metadata><dc:title>T</dc:title><dc:identifier id="uid">x</dc:identifier><dc:language>en</dc:language>${meta}</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${bodies.map((_, i) => `<item id="i${i}" href="p${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${bodies.map((_, i) => `<itemref idref="i${i}"${aside.includes(i) ? ' linear="no"' : ''}/>`).join('')}</spine></package>`,
    'OEBPS/nav.xhtml': nav,
    ...Object.fromEntries(bodies.map((body, i) => [`OEBPS/p${i}.xhtml`, /^<(?:html|!)/.test(body) && !body.startsWith('<!--') ? body : page(body)])),
  }))
}

const simple = (...bodies: string[]) => made(bodies, { toc: bodies.map((_, i) => ({ title: `Page ${i}`, href: `p${i}.xhtml` })) })
const letters = (block: LeafBlock): string => ('inlines' in block ? block.inlines.map((inline) => (inline.kind === 'text' ? inline.text : '')).join('') : '')
const textBlocks = (book: Book) => book.leafBlocks(book.span).filter((block): block is TextBlock => 'inlines' in block)
const code = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return isSpineError(error) ? error.code : String(error)
  }
  return 'nothing thrown'
}
const flat = (text: string) => text.replace(/\s+/g, ' ')

// ── bookmarks ──

const without = ({ hint: _, ...words }: Bookmark): Bookmark => words
const stored = (bookmark: Bookmark): Bookmark => JSON.parse(JSON.stringify(bookmark)) as Bookmark
/** The span of these words, from the `nth` time that they stand there. */
const wordsIn = (book: Book, words: string, nth = 0): Span => {
  const hit = book.search(words, { matchCase: true })[nth]
  return { start: hit.start, end: hit.end }
}

describe('a bookmark in the same file', () => {
  const book = simple(
    '<h1>One</h1><p>The mill stood by the river.</p><p><img src="a.png" alt="A"/></p><p>  </p><ul><li>flour</li><li>water</li></ul><hr/>',
    '<p id="e"></p><table><caption>Prices</caption><tr><td>rye</td><td></td><td>oats</td></tr></table>',
    '<p><img src="b.png" alt="B"/></p>',
    '<figure><img src="c.png"/><figcaption>The wheel.</figcaption></figure><p>It turned all night, and nobody knew why it did.</p>',
  )
  const places = [...new Set(book.leafBlocks(book.span).flatMap((block) => ('inlines' in block && letters(block).length > 2 ? [block.start, spanIn(block, 2, 2).start, block.end] : [block.start])))]

  it('gives every span back: the same words, and the same start', () => {
    for (const start of places) {
      for (const end of places.filter((end) => end >= start)) {
        const found = book.locate(stored(book.bookmark({ start, end })))
        expect(found?.start, `${start} ${end}`).toBe(start)
        expect(book.text(found!), `${start} ${end}`).toBe(book.text({ start, end }))
        expect(found!.end <= end).toBe(true)
      }
    }
  })

  it('has the words of all files that it goes over, and 40 letters around it', () => {
    const { text, before, after } = book.bookmark({ start: wordsIn(book, 'river').start, end: wordsIn(book, 'night').end })
    // '\ufffc' is a rule or a picture
    expect(text.split(/\s+/)).toEqual(['river.', '\ufffc', 'flour', 'water', '\ufffc', 'Prices', 'rye', 'oats', '\ufffc', '\ufffc', 'The', 'wheel.', 'It', 'turned', 'all', 'night'])
    expect([before, after]).toEqual(['One\nThe mill stood by the ', ', and nobody knew why it did.'])
    const long = simple(`<p>${'abcde '.repeat(20)}here ${'vwxyz '.repeat(20)}</p>`)
    const mark = long.bookmark(wordsIn(long, 'here'))
    expect([mark.before, mark.after]).toEqual(['abcde '.repeat(20).slice(-40), ` ${'vwxyz '.repeat(20)}`.slice(0, 40)])
    // also where it ends in another file
    const two = simple('<p>First.</p>', `<p>Second ${'vwxyz '.repeat(20)}</p>`)
    expect(two.bookmark({ start: two.span.start, end: wordsIn(two, 'Second').end }).after).toBe(` ${'vwxyz '.repeat(20)}`.slice(0, 40))
  })

  it('of a chapter ends with the last words of it, not with those of the next', () => {
    const { text, after } = book.bookmark(book.chapters[0].whole)
    expect([text.replace(/[\s\ufffc]+$/, '').endsWith('water'), text.includes('Prices'), after]).toEqual([true, false, ''])
  })

  it('knows a place among many equal ones', () => {
    const same = simple(`<p>Yes.</p>`.repeat(40), `<p>Yes.</p>`.repeat(40))
    for (const at of [0, 1, 17, 38, 39, 40, 41, 62, 79]) {
      const block = textBlocks(same)[at]
      expect(same.locate(stored(same.bookmark(block)))).toEqual({ start: block.start, end: block.end })
      expect(same.locate(same.bookmark(block.start))).toEqual({ start: block.start, end: block.start })
    }
  })

  it('is found where no words are, but only in a book that has the place', () => {
    const pictures = simple('<p><img src="a.png"/></p>', '<p><img src="b.png"/></p>')
    const at = pictures.leafBlocks(pictures.span)[1].start
    const mark = stored(pictures.bookmark(at))
    expect(pictures.locate(mark)).toEqual({ start: at, end: at })
    expect(simple('<p><img src="a.png"/></p>').locate(mark)).toBeUndefined()
    expect(pictures.locate(without(mark))).toBeUndefined()
  })
})

describe('a bookmark in another edition', () => {
  const many = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `Boat ${from + i} left the harbour at ${(from + i) * 7} minutes past.`)
  const lines = (all: readonly string[]) => all.map((line) => `<p>${line}</p>`).join('')

  /** What is found there of `words` in the old text; the same without the place it had. */
  const across = (old: Book, next: Book, span: Span) => {
    const mark = stored(old.bookmark(span))
    const [found, bare] = [next.locate(mark), next.locate(without(mark))]
    return [found && next.text(found), bare && next.text(bare)]
  }

  it.each([
    ['soft hyphens', 'the co\u00adop\u00aderative', 'the cooperative'],
    ['letters without a width', 'the co\u200bop\u200cer\u200da\ufefftive', 'the cooperative'],
    ['no-break spaces', 'ten\u00a0miles\u202foff', 'ten miles off'],
    ['wide and thin spaces', 'ten\u2000miles\u200aoff\u3000it', 'ten miles off it'],
    ['two spaces for one', 'ten\u00a0 miles \u2003off', 'ten miles off'],
    ['breaks of a line and of a paragraph', 'ten\u2028miles\u2029off<br/>it', 'ten miles off it'],
    ['English quotation marks', '\u201cIt\u2019s \u2018so\u2018\u201d', '"It\'s \'so\'"'],
    ['German quotation marks', '\u201eNein\u201c, \u201adoch\u201b', '"Nein", \'doch\''],
    ['French quotation marks', '\u00abNon\u00bb', '"Non"'],
    ['hyphens that do not break', 'a well\u2011known\u2010fact', 'a well-known-fact'],
  ])('is found with other %s', (_, one, other) => {
    const around = (words: string) => simple(`<p>Before all else she said: ${words} and then no more of that.</p>`)
    const [first, second] = [around(one), around(other)]
    const spanOf = (book: Book) => {
      const text = letters(textBlocks(book)[0])
      return spanIn(textBlocks(book)[0], text.indexOf('said: ') + 6, text.indexOf(' and then'))
    }
    expect(across(first, second, spanOf(first))).toEqual([other, other])
    const back = second.bookmark(spanOf(second))
    expect(first.locate(without(back))).toEqual(spanOf(first))
  })

  it('tells sentences that are the same apart by what stands around them', () => {
    const scene = (n: string) => `<p>The ${n} guest knocked twice.</p><p>Nobody came.</p><p>So the ${n} guest went away.</p>`
    const names = ['tall', 'small', 'old', 'young', 'last']
    const old = simple(...names.map(scene))
    // two new files in front, and all in one file: no place and no number is as it was
    const next = simple('<p>Nobody came.</p>', '<p>A new beginning.</p>', names.map(scene).join(''))
    names.forEach((name, i) => {
      const mark = stored(old.bookmark(wordsIn(old, 'Nobody came.', i)))
      for (const one of [mark, without(mark)]) {
        const found = next.locate(one)!
        const blocks = textBlocks(next)
        const at = blocks.findIndex(({ start }) => start === found.start)
        expect([name, letters(blocks[at]), letters(blocks[at - 1])]).toEqual([name, 'Nobody came.', `The ${name} guest knocked twice.`])
      }
    })
  })

  it('does not take an equal line for it that stands at its place now, if the words around that are others', () => {
    const [before, line, after] = ['<p>The king spoke first, as he always did.</p>', '<p>Long live the king!</p>', '<p>Then they all went home in the rain.</p>']
    const old = simple(before + line + after)
    const mark = stored(old.bookmark(wordsIn(old, 'Long live the king!')))
    const others = [`<p>Nobody had said one word up to now, not even a child.</p>${line}${after}`, `${before}${line}<p>But the crowd only laughed, and threw apples at him.</p>`]
    for (const other of others) {
      const next = simple(other + before + line + after)
      expect(next.locate(mark)).toEqual(wordsIn(next, 'Long live the king!', 1))
    }
  })

  it('takes the nearest of those that are the same all around', () => {
    const line = '<p>Row, row, row the boat.</p>'
    const old = simple(line.repeat(60))
    const next = simple(line.repeat(59))
    const blocks = textBlocks(old)
    for (const at of [20, 30, 40]) {
      const found = next.locate(without(old.bookmark(blocks[at])))!
      const index = textBlocks(next).findIndex(({ start }) => start === found.start)
      // by its part of the text, which is a little more than before
      expect(Math.abs(index - at), String(at)).toBeLessThanOrEqual(2)
    }
  })

  it('knows the first and the last of equal lines by the end that is near', () => {
    const chorus = '<p>Sing it again.</p>'.repeat(9)
    const [old, next] = [simple('<p>Start.</p>', chorus, '<p>Stop.</p>'), simple(chorus, '<p>Start.</p>', '<p>Stop.</p>')]
    const sung = textBlocks(old).filter((block) => letters(block).startsWith('Sing'))
    const wanted = textBlocks(next).filter((block) => letters(block).startsWith('Sing'))
    const found = (at: number) => wanted.findIndex(({ start }) => start === next.locate(without(old.bookmark(sung[at])))?.start)
    expect([found(0), found(1), found(7), found(8)]).toEqual([0, 1, 7, 8])
    // also where so much stands in front now that the part of the text says nothing
    const [alone, behind] = [simple(chorus), simple(lines(many(0, 60)), chorus)]
    const there = textBlocks(behind).slice(-9)
    const at = (i: number) => there.findIndex(({ start }) => start === behind.locate(without(alone.bookmark(textBlocks(alone)[i])))?.start)
    expect([0, 1, 7, 8].map(at)).toEqual([0, 1, 7, 8])
  })

  it('finds a word only among the words that it stood among', () => {
    const old = simple('<p>Along the quay came Marta with two baskets of plums.</p>')
    const mark = old.bookmark(wordsIn(old, 'Marta'))
    const found = (body: string) => {
      const next = simple('<p>A new first page.</p>', body)
      const span = next.locate(mark)
      return span && next.text(span)
    }
    expect(found('<p>Marta slept. Along the old quay came Marta with two baskets of ripe plums.</p>')).toBe('Marta')
    expect(found('<p>Nobody here had ever seen Marta laugh in all those years.</p>')).toBeUndefined()
  })

  it('finds a whole sentence wherever it went', () => {
    const sentence = 'The lamps along the harbour wall were lit at six.'
    const old = simple(`<p>He waited there. ${sentence} Then a bell rang out.</p>`)
    const next = simple('<p>Chapter without it.</p>', `<p>Quite another scene. ${sentence} Something else follows here.</p>`)
    expect(across(old, next, wordsIn(old, sentence))).toEqual([sentence, sentence])
    // with the space behind it, though there it is the end of the file
    const last = simple('<p>Chapter without it.</p>', `<p>Quite another scene. ${sentence}</p>`)
    expect(across(old, last, { start: wordsIn(old, sentence).start, end: wordsIn(old, 'Then a bell').start })).toEqual([sentence, sentence])
  })

  it('finds words in a script without gaps, by the letters around them', () => {
    const old = simple('<p>他走进村子的时候，天已经黑了。老人坐在门口，没有说话。</p>')
    const next = simple('<p>他走进村子时，天已经黑了。老人坐在门口，并没有说话。</p><p>第二天，老人不在。</p>')
    const mark = without(old.bookmark(wordsIn(old, '老人')))
    expect(next.locate(mark)).toEqual(wordsIn(next, '老人'))
    // with a letter or two of each part corrected
    const other = simple('<p>他走进村庄的时候，天早已经黑了。老人坐在门前，没说话。</p>')
    expect(other.locate(mark)).toEqual(wordsIn(other, '老人'))
    expect(simple('<p>城里有一个老人很有名。</p>').locate(mark)).toBeUndefined()
  })

  it('finds a place by the words behind it, or by those before it where none are behind', () => {
    const old = simple('<p>The tide was out.</p><p>Gulls walked on the sand.</p>', '<p>The very last words of all.</p>')
    const next = simple('<p>New: a note on tides.</p>', '<p>The tide was out.</p><p>Gulls walked on the sand.</p>', '<p>The very last words of all.</p><p>And a line after them.</p>')
    const at = wordsIn(old, 'walked').start
    const there = wordsIn(next, 'walked').start
    for (const mark of [old.bookmark(at), without(old.bookmark(at))]) expect(next.locate(mark)).toEqual({ start: there, end: there })
    const end = wordsIn(old, 'of all.').end
    const found = next.locate(without(old.bookmark(end)))!
    expect([found.start === found.end, next.text({ start: next.leafBlocks(found)[0]?.start ?? wordsIn(next, 'The very').start, end: found.end })]).toEqual([true, 'The very last words of all.'])
  })

  it('finds a long one by its two ends, whatever has changed in the middle', () => {
    const all = many(0, 40)
    const [old, next] = [simple(lines(all)), simple('<p>A preface.</p>', lines([...all.slice(0, 18), 'A storm came up, and all of them turned back.', ...all.slice(22)]))]
    const span = { start: wordsIn(old, 'Boat 5 ').start, end: wordsIn(old, 'at 210 minutes').end }
    const mark = stored(old.bookmark(span))
    for (const one of [mark, without(mark)]) expect(next.locate(one)).toEqual({ start: wordsIn(next, 'Boat 5 ').start, end: wordsIn(next, 'at 210 minutes').end })
  })

  it('finds a long one between the right ones of long verses that come again', () => {
    const refrain = `<p>${'Row the boat, and row it well, the night is long and the water is wide. '.repeat(3).trim()}</p>`
    const song = Array.from({ length: 7 }, (_, i) => `<p>Verse ${i}: ${many(i * 3, i * 3 + 3).join(' ')}</p>${refrain}`)
    const [old, next] = [simple(song.join('')), simple(lines(many(100, 160)), song.join(''))]
    const refrains = (book: Book) => textBlocks(book).filter((block) => letters(block).startsWith('Row'))
    for (const [a, b] of [[1, 3], [0, 6], [2, 4], [4, 5]]) {
      const [from, to, first, last] = [refrains(old)[a], refrains(old)[b], refrains(next)[a], refrains(next)[b]]
      expect(next.locate(without(old.bookmark({ start: from.start, end: to.end }))), `${a} ${b}`).toEqual({ start: first.start, end: last.end })
    }
  })

  it('finds a long one that goes over files, also where they are cut elsewhere', () => {
    const all = many(0, 60)
    const old = simple(lines(all.slice(0, 20)), lines(all.slice(20, 40)), lines(all.slice(40)))
    const next = simple(lines(all.slice(0, 11)), lines([...all.slice(11, 24), 'New.', ...all.slice(24, 51)]), lines(all.slice(51)))
    const ends = (book: Book) => ({ start: wordsIn(book, 'Boat 10 ').start, end: wordsIn(book, 'Boat 51 left').end })
    expect(next.locate(without(old.bookmark(ends(old))))).toEqual(ends(next))
  })

  it('does not find a long one if an end of it is gone, or the two have changed places', () => {
    const all = many(0, 40)
    const old = simple(lines(all))
    const mark = stored(old.bookmark({ start: wordsIn(old, 'Boat 8 ').start, end: wordsIn(old, 'at 210 minutes').end }))
    const next = (...parts: string[][]) => simple(lines(parts.flat()))
    expect(next(all.slice(0, 20)).locate(mark)).toBeUndefined()
    expect(next(all.slice(20)).locate(mark)).toBeUndefined()
    expect(next(all.slice(20), ['Between the two.'], all.slice(0, 20)).locate(mark)).toBeUndefined()
  })

  describe('that goes from one file into the next', () => {
    const old = simple('<p>A quiet street.</p><p>She shut the door.</p>', '<p>Rain fell on the roofs.</p><p>Nobody slept.</p>')
    const span = { start: wordsIn(old, 'the door').start, end: wordsIn(old, 'Rain fell').end }
    const mark = stored(old.bookmark(span))
    const found = (...bodies: string[]) => {
      const next = simple('<p>New.</p>', ...bodies)
      const at = next.locate(mark)
      return at && flat(next.text(at))
    }

    it('is found where the file still ends there, or no longer does', () => {
      expect(found('<p>A quiet street.</p><p>She shut the door.</p>', '<p>Rain fell on the roofs.</p>')).toBe('the door. Rain fell')
      expect(found('<p>A quiet street.</p><p>She shut the door.</p><p>Rain fell on the roofs.</p>')).toBe('the door. Rain fell')
    })

    it('is found over empty lines and pictures at the end and at the beginning', () => {
      expect(found('<p>A quiet street.</p><p>She shut the door.</p><p id="x"></p><p>&#160;</p><hr/>', '<p>&#160;</p><p>Rain fell on the roofs.</p>')).toBe('the door. Rain fell')
    })

    it('is found up to the end of a paragraph, whether it ends there or where the next one begins', () => {
      const next = simple('<p>New.</p>', '<p>A quiet street.</p><p>She shut the door.</p>', '<p>Rain fell on the roofs.</p><p>Nobody slept.</p>')
      const start = wordsIn(old, 'the door').start
      for (const end of [wordsIn(old, 'the roofs.').end, wordsIn(old, 'Nobody').start]) expect(next.locate(old.bookmark({ start, end }))).toEqual({ start: wordsIn(next, 'the door').start, end: wordsIn(next, 'the roofs.').end })
    })

    it('is not found where a word of it is another now, at the very same place', () => {
      expect(simple('<p>A quiet street.</p><p>She shut the gate.</p>', '<p>Rain fell on the roofs.</p><p>Nobody slept.</p>').locate(mark)).toBeUndefined()
      expect(simple('<p>A quiet street.</p><p>She shut the door.</p>', '<p>Hail fell on the roofs.</p><p>Nobody slept.</p>').locate(mark)).toBeUndefined()
    })

    it('is not found where other words stand between the two, or the rest is gone', () => {
      expect(found('<p>A quiet street.</p><p>She shut the door.</p><p>Then she opened it.</p>', '<p>Rain fell on the roofs.</p>')).toBeUndefined()
      expect(found('<p>A quiet street.</p><p>She shut the door.</p>', '<p>Snow lay on the roofs.</p>')).toBeUndefined()
      expect(found('<p>A quiet street.</p><p>She shut the door.</p>')).toBeUndefined()
      expect(found('<p>Rain fell on the roofs.</p>')).toBeUndefined()
    })
  })

  it('is refused if it is none, and a hint that this Spine cannot read does not matter', () => {
    const book = simple('<p>The first line.</p><p>Some words to find again.</p>')
    const mark = stored(book.bookmark(wordsIn(book, 'words to find')))
    for (const [name, wrong] of [['text', 5], ['before', undefined], ['after', null], ['progress', '0.5']] as const) expect([name, code(() => book.locate({ ...mark, [name]: wrong } as never))]).toEqual([name, 'invalid_argument'])
    for (const none of [undefined, null]) expect(code(() => book.locate(none as never))).toBe('invalid_argument')
    for (const hint of ['z99', '', placeOf(7, 0), placeOf(1, 0), placeOf(0, 900), placeOf(0, 2), placeOf(0, 0)]) expect(book.locate({ ...mark, hint }), hint).toEqual(wordsIn(book, 'words to find'))
  })
})

// ── search ──

describe('search', () => {
  const found = (body: string, words: string, options?: SearchOptions) => simple(body).search(words, options).map(({ text }) => text)

  it.each([
    ['Vietnamese, with two marks on one letter', '<p>Tie\u0302\u0301ng Vi\u1ec7t</p>', 'tieng viet', ['Tie\u0302\u0301ng Vi\u1ec7t']],
    ['Greek, with marks of their own, at the end', '<p>\u039f \u039f\u03b4\u03c5\u03c3\u03c3\u03b5\u03c5\u0301\u03c2</p>', '\u03bf\u03b4\u03c5\u03c3\u03c3\u03b5\u03c5\u03c2', ['\u039f\u03b4\u03c5\u03c3\u03c3\u03b5\u03c5\u0301\u03c2']],
    ['Russian', '<p>Всё ещё ЁЛКА</p>', 'елка', ['ЁЛКА']],
    ['Turkish', '<p>Eski İstanbul</p>', 'istanbul', ['İstanbul']],
    ['French quotation marks', '<p>Il dit «\u00a0oui\u00a0».</p>', '" oui "', ['«\u00a0oui\u00a0»']],
    ['hyphens that do not break', '<p>A well\u2011known well\u2010known one</p>', 'well-known', ['well\u2011known', 'well\u2010known']],
    ['letters outside of the first plane', '<p>One 😀 two 😀 three</p>', '😀 TWO 😀', ['😀 two 😀']],
    ['white space of a listing', '<pre>let  x\n\n  = 5</pre>', 'x = 5', ['x\n\n  = 5']],
    ['words with white space around them', '<p>one two three</p>', '  two\n', ['two']],
  ])('finds %s', (_, body, words, wanted) => {
    expect(found(body, words)).toEqual(wanted)
  })

  it('keeps to the case if asked, whatever else is in the text', () => {
    expect(found('<p>Le cafe\u0301, le Cafe\u0301</p>', 'Café', { matchCase: true })).toEqual(['Cafe\u0301'])
    expect(found('<pre>Tea  tea</pre>', 'tea', { matchCase: true })).toEqual(['tea'])
  })

  it('finds whole words of one script beside another that has no gaps', () => {
    expect(found('<p>山の chat と hat です</p>', 'hat', { wholeWords: true })).toEqual(['hat'])
    expect(found('<p>chat, hats, that</p>', 'hat', { wholeWords: true })).toEqual([])
    expect(found('<p>hat</p>', 'hat', { wholeWords: true })).toEqual(['hat'])
  })

  it('looks into every block with letters, and no further than the limit', () => {
    const book = simple('<p>a sail</p><hr/><figure><img src="x.png"/><figcaption>a sail</figcaption></figure>', '<ul><li>a sail, a sail</li></ul>')
    const count = (limit?: number) => book.search('sail', { limit }).length
    expect([count(), count(1), count(2), count(3), count(9), count(2.5)]).toEqual([4, 1, 2, 3, 4, 2])
  })

  it('finds only what is wholly in the span', () => {
    const book = simple('<p>sail sail sail</p><p>sail</p>')
    const [first] = textBlocks(book)
    const inside = (from: number, to: number) => book.search('sail', { span: spanIn(first, from, to) }).map(({ start }) => offsetIn(first, start))
    expect([inside(0, 14), inside(5, 9), inside(1, 14), inside(0, 13), inside(6, 8), inside(4, 5)]).toEqual([[0, 5, 10], [5], [5, 10], [0, 5], [], []])
  })

  it('shows up to 40 letters around, of whole words, as many as there is room for', () => {
    /** The words nearest to the hit that take 40 letters or less. */
    const best = (words: readonly string[], join: (words: readonly string[]) => string) => words.map((_, i) => join(words.slice(0, i + 1))).filter((part) => part.length <= 40).at(-1) ?? ''
    const lengths = [3, 1, 8, 5, 2, 11, 4, 6, 9, 7]
    for (let first = 1; first < 40; first++) {
      for (const count of first < 6 ? [0, 1, 4, 6, 7, 8, 30] : [30]) {
        // from the hit outwards, on both sides
        const words = ['x'.repeat(first), ...Array.from({ length: count }, (_, i) => 'y'.repeat(lengths[(i + first) % 10]))]
        const [{ before, after }] = simple(`<p>${[...words].reverse().join(' ')} HERE ${words.join(' ')}</p>`).search('HERE')
        expect([before.trimStart(), after.trimEnd()], `${first} ${count}`).toEqual([best(words, (part) => `${[...part].reverse().join(' ')} `), best(words, (part) => ` ${part.join(' ')}`)])
      }
    }
  })

  it('shows 40 letters around where there are no gaps to cut at', () => {
    const [{ before, after }] = simple(`<p>${'山'.repeat(70)}川${'海'.repeat(70)}</p>`).search('川')
    expect([before, after]).toEqual(['山'.repeat(40), '海'.repeat(40)])
    const [beside] = simple(`<p>${'山'.repeat(70)} 川 ${'海'.repeat(70)}</p>`).search('川')
    expect([beside.before, beside.after]).toEqual([`${'山'.repeat(39)} `, ` ${'海'.repeat(39)}`])
    const [short] = simple(`<p>${'山'.repeat(3)}川${'海'.repeat(40)}</p>`).search('川')
    expect([short.before, short.after]).toEqual(['山山山', '海'.repeat(40)])
  })

  it('refuses what is no option', () => {
    const book = simple('<p>a</p>')
    const place = book.span.start
    for (const wrong of [{ limit: -1 }, { limit: '5' }, { limit: NaN }, { matchCase: 'yes' }, { wholeWords: 1 }, { span: { start: 'x', end: place } }, { span: { start: place, end: 'zz' } }, { span: null }, null, 7]) {
      expect(code(() => book.search('a', wrong as never)), JSON.stringify(wrong)).toBe('invalid_argument')
    }
    // also where there is nothing to look for
    expect(code(() => book.search('', { span: { start: place, end: 'zz' as Place } }))).toBe('invalid_argument')
  })
})

// ── places ──

describe('places', () => {
  const book = simple('<p>One two three.</p><p>Four.</p>', '<p>Five six.</p>')
  const [first, second, third] = textBlocks(book)

  it('of a letter are asked for with whole numbers', () => {
    for (const [from, to] of [[1.5, 3], [0, 2.5], [-1, 2], [3, 2], [NaN, 2], [0, Infinity], ['0', 2]]) expect(code(() => spanIn(first, from as number, to as number)), `${from} ${to}`).toBe('invalid_argument')
    expect(spanIn(first, 0, 0)).toEqual({ start: first.start, end: first.start })
    expect(spanIn(first, 90, 99)).toEqual({ start: first.end, end: first.end })
  })

  it('count the letters of a block from any place of the book', () => {
    const at = (block: TextBlock) => [first.start, spanIn(first, 3, 3).start, first.end, second.start, spanIn(second, 2, 2).start, third.start, spanIn(third, 1, 1).start].map((place) => offsetIn(block, place))
    expect([at(first), at(second), at(third)]).toEqual([[0, 3, 14, 14, 14, 14, 14], [0, 0, 0, 0, 2, 5, 5], [0, 0, 0, 0, 0, 0, 1]])
    // in the last part of a block, those before it are none
    const [rest] = book.leafBlocks(spanIn(first, 4, 13)) as TextBlock[]
    expect([first.start, spanIn(first, 6, 6).start, spanIn(first, 13, 13).start, first.end].map((place) => offsetIn(rest, place))).toEqual([0, 2, 9, 9])
  })

  it('are strings and nothing else', () => {
    expect([isPlace([first.start]), isPlace({ toString: () => first.start }), isPlace(first.start)]).toEqual([false, false, true])
  })

  it('that are none are refused at either end of a span, by all that take one', () => {
    for (const span of [{ start: '0' as Place, end: book.span.end }, { start: book.span.start, end: 'zz' as Place }, { start: second.start, end: first.start }]) {
      for (const [name, run] of Object.entries({ text: () => book.text(span), blocks: () => book.blocks(span), search: () => book.search('a', { span }), passages: () => book.passages({ span }), bookmark: () => book.bookmark(span), html: () => book.html(span) })) {
        expect([name, code(run)]).toEqual([name, 'invalid_argument'])
      }
    }
  })
})

// ── parts of trees ──

/** One of each kind, in and beside each other. */
const EVERY = [
  '<h1 id="h">Harvest</h1><p id="p">Oats <b>and <i>rye</i></b> grow<img src="a.png" alt="A"/> here.</p><ol start="3" id="l"><li id="i">Cut.<ul><li>Bind.</li><li><p>Dry.</p><p>Turn.</p></li></ul></li><li><blockquote id="q"><p>Rest.</p><p>Eat.</p></blockquote></li></ol><hr/>',
  '<table id="t"><caption id="c">Yield</caption><tr><th>Field</th><th>Sacks</th></tr><tr><td></td><td>40</td></tr><tr><td>Hill<table><tr><td>N</td><td>S</td></tr></table>all</td><td>7</td></tr></table>',
  '<figure id="f"><img src="b.png" alt="B"/><img src="c.png"/><img src="d.png" alt="D"/><figcaption>The barn.</figcaption></figure><figure><img src="e.png" alt="E"/></figure><p><img src="f.png" alt="F"/></p><pre>a\n  b</pre>',
]

describe('a part of the book', () => {
  const book = simple(...EVERY)
  const leaves = book.leafBlocks(book.span)
  /** All places where something can begin or end. */
  const places = [...new Set(leaves.flatMap((block) => ('inlines' in block && letters(block).length > 1 ? Array.from({ length: letters(block).length + 1 }, (_, i) => spanIn(block, i, i).start) : [block.start, block.end])))]

  /** Each letter, picture, and line, with its place and with what stands around it, from the outside in. */
  function atoms(blocks: readonly Block[], around = ''): { at: Place; is: string }[] {
    return blocks.flatMap((block): { at: Place; is: string }[] => {
      const path = `${around}/${block.kind}`
      if (block.kind === 'quote') return atoms(block.blocks, path)
      if (block.kind === 'list') return block.items.flatMap((item) => atoms(item.blocks, `${path}${item.number ?? ''}`))
      if (block.kind === 'table') return [...atoms(block.caption ? [block.caption] : [], `${path}-caption`), ...block.rows.flatMap(({ cells }) => cells.flatMap((cell, column) => atoms(cell.blocks, `${path}-${column}${cell.isHeader ? 'h' : ''}`)))]
      if (block.kind === 'figure') return [...block.images.map(({ src }) => ({ at: block.start, is: `${path} ${src}` })), ...atoms(block.caption ? [block.caption] : [], path)]
      if (!('inlines' in block)) return [{ at: block.start, is: path }]
      const [document, leaf, letter] = block.start.split('-').map((part) => Number(part.replace('a', '').slice(1)))
      let at = letter
      return block.inlines.flatMap((inline) => {
        if (inline.kind === 'image') return [{ at: placeOf(document, leaf, at), is: `${path} ${inline.src}` }]
        return [...inline.text].map((one) => ({ at: placeOf(document, leaf, at++), is: `${path}${inline.strong ? ' b' : ''}${inline.em ? ' i' : ''} ${one}` }))
      })
    })
  }
  const all = atoms(book.blocks(book.span))

  it('has each letter of the span and no other, where it stood in the tree', () => {
    for (let a = 0; a < places.length; a += 3) {
      for (let b = a + 1; b < places.length; b += a % 2 === 0 ? 1 : 7) {
        const span = { start: places[a], end: places[b] }
        const wanted = all.filter(({ at }) => at >= span.start && at < span.end)
        const found = atoms(book.blocks(span))
        if (JSON.stringify(found) !== JSON.stringify(wanted)) expect(found, `${span.start} ${span.end}`).toEqual(wanted)
      }
    }
  })

  /** Everything in a tree that has a place. */
  const nodes = (blocks: readonly Block[]): Span[] =>
    blocks.flatMap((block): Span[] => {
      if (block.kind === 'quote') return [block, ...nodes(block.blocks)]
      if (block.kind === 'list') return [block, ...block.items.flatMap((item) => [item, ...nodes(item.blocks)])]
      if (block.kind === 'table') return [block, ...nodes(block.caption ? [block.caption] : []), ...block.rows.flatMap(({ cells }) => cells.flatMap((cell) => nodes(cell.blocks)))]
      return block.kind === 'figure' && block.caption ? [block, block.caption] : [block]
    })

  it('has blocks that begin and end in the span, each where the whole one does or the span does', () => {
    const whole = nodes(book.blocks(book.span))
    for (let a = 0; a < places.length; a += 5) {
      for (let b = a + 1; b < places.length; b += 4) {
        const span = { start: places[a], end: places[b] }
        const wanted = whole.filter(({ start, end }) => start < span.end && end > span.start).map(({ start, end }) => [start > span.start ? start : span.start, end < span.end ? end : span.end])
        const found = nodes(book.blocks(span)).map(({ start, end }) => [start, end])
        if (JSON.stringify(found) !== JSON.stringify(wanted)) expect(found, `${span.start} ${span.end}`).toEqual(wanted)
        const flat = book.leafBlocks(span).map(({ start }) => start)
        expect(flat.every((start, i) => start >= span.start && start < span.end && (i === 0 || start > flat[i - 1]))).toBe(true)
      }
    }
  })

  it('keeps an id only with the beginning of its block', () => {
    const [, paragraph] = textBlocks(book)
    const ids = (from: number, to: number) => book.leafBlocks(spanIn(paragraph, from, to)).map((block) => ('ids' in block ? block.ids : 'none'))
    expect([ids(0, 4), ids(1, 4)]).toEqual([[['p']], ['none']])
  })

  it('keeps the columns of a table, but not its other rows', () => {
    const [table] = book.blocks({ start: wordsIn(book, '40').start, end: wordsIn(book, 'Hill').end })
    if (table.kind !== 'table') throw new Error('no table')
    expect(table.caption).toBeUndefined()
    expect(table.rows.map(({ cells }) => cells.map((cell) => book.text(cell).length > 0 && cell.blocks.length))).toEqual([[false, 1], [1, 0]])
    const [top] = book.blocks({ start: wordsIn(book, 'eld', 1).start, end: wordsIn(book, 'eld', 1).end })
    expect(top).toMatchObject({ kind: 'table', rows: [{ cells: [{ isHeader: true, blocks: [{ inlines: [{ text: 'eld' }] }] }, { isHeader: true, blocks: [] }] }] })
    const [title] = book.blocks(wordsIn(book, 'iel'))
    expect(title).toMatchObject({ kind: 'table', caption: { inlines: [{ text: 'iel' }] }, rows: [] })
    // from behind the last letter of a caption or row, that is none of it
    const [below] = book.blocks({ start: wordsIn(book, 'Yield').end, end: wordsIn(book, 'Sacks').end })
    expect([below.kind, 'caption' in below]).toEqual(['table', false])
    const [last] = book.blocks({ start: wordsIn(book, 'Sacks').end, end: wordsIn(book, '40').end })
    expect(last.kind === 'table' && last.rows.length).toBe(1)
  })

  it('has the pictures of a figure only with its beginning, and the caption only where it is in', () => {
    const figure = leaves.find((block) => block.kind === 'figure')!
    const caption = wordsIn(book, 'The barn.')
    const shape = (span: Span) => book.blocks(span).map((block) => (block.kind === 'figure' ? [block.images.length, block.caption && letters(block.caption)] : block.kind))
    expect(shape({ start: figure.start, end: wordsIn(book, 'The').end })).toEqual([[3, 'The']])
    expect(shape({ start: figure.start, end: caption.start })).toEqual([[3, undefined]])
    expect(shape(wordsIn(book, 'barn'))).toEqual([[0, 'barn']])
    expect(book.leafBlocks(wordsIn(book, 'barn')).map(({ kind }) => kind)).toEqual(['paragraph'])
    expect(book.leafBlocks(caption).map(({ kind }) => kind)).toEqual(['paragraph'])
  })
})

describe('plain text', () => {
  const alt: TextOptions = { imageText: (image) => image.alt }
  const text = (body: string, options?: TextOptions) => {
    const book = simple(body)
    return book.text(book.span, options)
  }

  it.each<[name: string, body: string, options: TextOptions | undefined, wanted: string]>([
    ['the numbers of notes, if not told otherwise', '<p>At night.<a epub:type="noteref" href="#n">1</a> Then day.</p>', undefined, 'At night.1 Then day.'],
    ['no numbers of notes', '<p>At night.<a epub:type="noteref" href="#n">1</a> Then day.</p>', { noteNumbers: false }, 'At night. Then day.'],
    ['other links also then', '<p>At <a href="#n">night</a>.</p>', { noteNumbers: false }, 'At night.'],
    ['a line for each picture of a figure that says something', '<figure><img src="a" alt="A"/><img src="b"/><img src="c" alt="C"/><figcaption>Three</figcaption></figure>', alt, 'A\nC\n\nThree'],
    ['nothing for a picture, if not told otherwise', '<p>a</p><figure><img src="a" alt="A"/></figure><p>b <img src="c" alt="C"/></p>', undefined, 'a\n\nb '],
    ['no mark for an item or heading that shows nothing', '<ul><li><img src="a"/></li><li>b</li></ul><h2><img src="c"/></h2><p>d</p>', { listMarkers: true, headingMarkers: true }, '- b\n\nd'],
    ['a mark for a heading that is a picture with words', '<h2><img src="c" alt="Two"/></h2><p>d</p>', { headingMarkers: true, ...alt }, '## Two\n\nd'],
    ['no mark for a heading of one space, and no line for it', '<h2>&#160;</h2><p>d</p><p>&#160;</p><p>e</p>', { headingMarkers: true }, 'd\n\ne'],
    ['a mark without a number for an item that the book forgot', '<ol><p>a</p></ol>', { listMarkers: true }, '- a'],
    ['how deep an item is', '<ul><li>a<ol start="9"><li>b</li><li>c<ul><li>d</li></ul></li></ol></li></ul>', { listMarkers: true }, '- a\n\n  9. b\n\n  10. c\n\n    - d'],
    ['a mark for the first block of an item only', '<ul><li><p>a</p><p>b</p></li></ul>', { listMarkers: true }, '- a\n\nb'],
    ['a line, if told what to say for it', '<p>a</p><hr/><p>b</p>', { ruleText: '***' }, 'a\n\n***\n\nb'],
    ['nothing for a line, if not told otherwise', '<p>a</p><hr/><p>b</p>', undefined, 'a\n\nb'],
    ['a table behind a paragraph, with its first cell empty', '<p>a</p><table><tr><td></td><td>b</td></tr></table>', undefined, 'a\n\nb'],
    ['a paragraph behind a table with its last cell empty', '<table><tr><td>a</td><td></td></tr></table><p>b</p>', undefined, 'a\n\nb'],
    ['a row behind one whose last cell is empty', '<table><tr><td>a</td><td></td></tr><tr><td>b</td></tr></table>', undefined, 'a\nb'],
    ['two tables apart', '<table><tr><td>a</td></tr></table><table><tr><td>b</td></tr></table>', undefined, 'a\n\nb'],
    ['a table in a cell', '<table><tr><td>a<table><tr><td>x</td><td>y</td></tr></table>c</td><td>d</td></tr></table>', undefined, 'a\nx\ty\nc\td'],
  ])('has %s', (_, body, options, wanted) => {
    // a paragraph behind, so that it is no single block
    expect(text(`${body}<p>.</p>`, options)).toBe(`${wanted}\n\n.`)
  })

  it('of a part has the marks of blocks that begin in it', () => {
    const book = simple('<h2>Part two</h2><ul><li>One item</li></ul>')
    const how = { listMarkers: true, headingMarkers: true }
    const [heading, item] = textBlocks(book)
    expect([book.text(spanIn(heading, 0, 4), how), book.text(spanIn(heading, 5, 8), how), book.text(spanIn(item, 0, 3), how), book.text(spanIn(item, 4, 8), how)]).toEqual(['## Part', 'two', '- One', 'item'])
  })

  it('refuses options that are none', () => {
    const book = simple('<p>a</p>')
    for (const wrong of [null, 5, 'x', { imageText: 'x' }, { noteNumbers: 0 }, { ruleText: 5 }, { headingMarkers: 'x' }, { ruletext: '' }]) expect(code(() => book.text(book.span, wrong as never)), JSON.stringify(wrong)).toBe('invalid_argument')
    expect(book.text(book.span, { listMarkers: undefined, imageText: undefined })).toBe('a')
  })
})

// ── passages ──

describe('passages', () => {
  const said = (n: number) => ['Snow fell.', 'The road to the pass was closed for the night.', 'He asked, twice, what it would cost; she laughed.', 'No.', 'A lantern moved behind the shutters of the inn.'][n % 5]
  const prose = (from: number, sentences: number) => Array.from({ length: sentences }, (_, i) => said(from + i)).join(' ')
  const tale = (sign: string, lamp: string) => made(
    [
      `<h1>Pass</h1><p>${prose(0, 1)}</p><p>${prose(1, 4)}</p><ul><li>${prose(3, 5)}</li><li>${prose(2, 1)}<ol><li>${prose(1, 9)}</li></ol></li></ul><h2 id="b">Inn</h2><p>${prose(0, 3)}${sign} ${prose(2, 6)} ${lamp}</p><hr/><p> </p><p><img src="c.png" alt="A door"/></p>`,
      `<table><tr><td>${prose(4, 2)}</td><td></td><td>${prose(1, 1)}</td></tr><tr><td>${prose(0, 6)}</td></tr></table><p>雪落下来了。路关了，天黑了。${'灯在窗后移动，没有人说话。'.repeat(6)}</p><p>${'😀'.repeat(45)}</p><p>${'x'.repeat(140)}</p><pre>${prose(0, 2)}\n\n  ${prose(1, 3)}</pre>`,
    ],
    { toc: [{ title: 'Pass', href: 'p0.xhtml', below: [{ title: 'Inn', href: 'p0.xhtml#b' }] }, { title: 'Rest', href: 'p1.xhtml' }] },
  )
  const book = tale('', '')
  const pictured = tale('<img src="a.png" alt="A sign"/>', '<img src="b.png" alt="A lamp"/>')
  const words = (text: string) => text.split(/\s+/).filter(Boolean).length
  /** Two texts together measure more than their sum. */
  const square = (text: string) => (text.length / 10) ** 2
  /** Two texts together measure less than their sum: each has a mark at its beginning and end. */
  const framed = (text: string) => text.length + 9
  const squeeze = (text: string) => text.replace(/\s+/g, '')
  const middle = { start: wordsIn(book, 'cost').start, end: wordsIn(book, 'laughed', 7).end }

  it.each<[name: string, options: PassageOptions]>([
    ['by letters', { maxSize: 100 }],
    ['of one sentence or less', { maxSize: 30, overlap: 12 }],
    ['of a word', { maxSize: 9 }],
    ['with room for all', { maxSize: 5000, overlap: 100 }],
    ['with an overlap', { maxSize: 160, overlap: 60 }],
    ['with an overlap that is nearly all', { maxSize: 60, overlap: 59 }],
    ['by words', { maxSize: 25, overlap: 6, measure: words }],
    ['by tokens', { maxSize: 24, overlap: 5, measure: (text) => Math.ceil(text.length / 4) }],
    ['where sums are too small', { maxSize: 150, overlap: 20, measure: square }],
    ['where sums are too large', { maxSize: 90, overlap: 25, measure: framed }],
    ['with marks', { maxSize: 80, overlap: 20, listMarkers: true, headingMarkers: true }],
    ['with words for pictures and lines', { maxSize: 70, overlap: 15, imageText: ({ alt }) => `[${alt}]`, ruleText: '* * *', listMarkers: true }],
    ['of a part', { maxSize: 60, overlap: 20, span: middle, listMarkers: true }],
    ['of a part, uncut', { maxSize: 3000, span: middle, headingMarkers: true }],
    ['of a part, block by block', { span: middle, listMarkers: true }],
  ])('%s are never too large, hold all once, and are as the book has them', (_, options) => {
    check(book, options)
    check(pictured, options)
  })

  function check(book: Book, options: PassageOptions): void {
    const { maxSize = Infinity, overlap = 0, measure = (text: string) => text.length, span = book.span, ...how } = options
    const passages = book.passages(options)
    expect(squeeze(passages.map(({ text }) => text).join(''))).toBe(squeeze(book.text(span, how)))
    passages.forEach((passage, i) => {
      const { start, end, text, overlapText, path } = passage
      const last = passages[i - 1]
      expect(measure(overlapText + text)).toBeLessThanOrEqual(maxSize)
      if (overlapText !== '') expect(measure(overlapText)).toBeLessThanOrEqual(overlap)
      expect(text).toBe(book.text({ start, end }, how))
      expect(text.trim()).not.toBe('')
      expect([start >= span.start, start < end, end <= span.end, last === undefined || last.end <= start]).toEqual([true, true, true, true])
      expect(path).toEqual(book.chapterAt(start).path)
      // no half of a character
      expect(/[\udc00-\udfff]/.test(text[0]) || /[\ud800-\udbff]$/.test(text)).toBe(false)
      if (overlapText === '' || !last) return
      expect(last.path).toEqual(path)
      // what a model reads is what the book has there, from a word on
      const both = book.text({ start: last.start, end }, how)
      expect(squeeze(both).endsWith(squeeze(overlapText + text))).toBe(true)
      if (book === pictured) return
      expect(flat(both).endsWith(flat(overlapText + text))).toBe(true)
      if (start > book.chapters[2].own.start) return
      expect(both.slice(-(overlapText + text).length)).toBe(overlapText + text)
      const from = both.length - (overlapText + text).length
      expect(/\s/.test(overlapText[0]) || /[\udc00-\udfff]/.test(overlapText[0])).toBe(false)
      if (/\s/.test(overlapText.trimEnd())) expect(from === 0 || /\s/.test(both[from - 1])).toBe(true)
    })
  }

  it('take whole blocks as long as they fit, and cut only what does not', () => {
    const options = { maxSize: 200, listMarkers: true }
    const { maxSize, ...how } = options
    const passages = book.passages(options)
    const blocks = textBlocks(book)
    for (const { start, end } of blocks) {
      const { length } = book.text({ start, end }, how).trim()
      if (length > 0 && length <= maxSize) expect(passages.some((passage) => passage.start <= start && passage.end >= end), start).toBe(true)
    }
    for (let i = 1; i < passages.length; i++) {
      const [last, next] = [passages[i - 1], passages[i]]
      if (last.path.join() !== next.path.join() || !blocks.some(({ start }) => start === next.start)) continue
      const block = blocks.find(({ start }) => start === next.start)!
      const isPiece = !blocks.some(({ start }) => start === last.start) || !blocks.some(({ end }) => end === last.end)
      if (!isPiece) expect(book.text({ start: last.start, end: block.end }, how).length, next.start).toBeGreaterThan(maxSize)
    }
  })

  it('have as much overlap as may be', () => {
    const [maxSize, overlap] = [160, 60]
    const passages = book.passages({ maxSize, overlap })
    let checked = 0
    passages.forEach(({ start, end, text, overlapText }, i) => {
      const last = passages[i - 1]
      if (!last || last.path.join() !== passages[i].path.join() || !/\s/.test(last.text)) return
      const both = book.text({ start: last.start, end })
      const from = both.length - text.length - overlapText.length
      if (from === 0) return
      // one word more would be too much
      const more = both.slice(both.slice(0, from).trimEnd().search(/\S+$/), from).length + overlapText.length
      expect(more > overlap || more + text.length > maxSize, start).toBe(true)
      checked++
    })
    expect(checked).toBeGreaterThan(5)
  })

  const cut = (body: string, options: PassageOptions) => simple(body).passages(options).map(({ overlapText, text }) => [overlapText, text])

  it.each<[name: string, body: string, options: PassageOptions, wanted: string[][]]>([
    ['exactly what fits', '<p>abcd</p><p>efgh</p><p>ijkl</p>', { maxSize: 10 }, [['', 'abcd\n\nefgh'], ['', 'ijkl']]],
    ['one letter less than that', '<p>abcd</p><p>efgh</p><p>ijkl</p>', { maxSize: 9 }, [['', 'abcd'], ['', 'efgh'], ['', 'ijkl']]],
    ['a block that is just as large as may be', '<p>abcd efgh</p>', { maxSize: 9 }, [['', 'abcd efgh']]],
    ['an overlap over a cut in a paragraph, with the space that was there', '<p>One two. Three four. Five six.</p>', { maxSize: 21, overlap: 11 }, [['', 'One two. Three four.'], ['four. ', 'Five six.']]],
    ['an overlap where there are no spaces', `<p>${'山川海天'.repeat(3)}</p>`, { maxSize: 6, overlap: 2 }, [['', '山川海天山川'], ['山川', '海天山川'], ['山川', '海天']]],
    ['an overlap from the pieces of a long block into the next block', '<p>One two three four.</p><p>Five.</p>', { maxSize: 14, overlap: 7 }, [['', 'One two three'], ['three ', 'four.'], ['four.\n\n', 'Five.']]],
    ['no gap at the ends of a piece', '<pre>one   two   three</pre>', { maxSize: 6 }, [['', 'one'], ['', 'two'], ['', 'three']]],
    ['characters of two halves whole, also in an overlap', `<p>${'😀'.repeat(5)}</p>`, { maxSize: 7, overlap: 3 }, [['', '😀😀😀'], ['😀', '😀😀']]],
    ['no overlap where the last word is longer than that', '<p>Incomprehensible <img src="a.png"/></p><p>Yes, it was so.</p>', { maxSize: 25, overlap: 8 }, [['', 'Incomprehensible '], ['', 'Yes, it was so.']]],
    ['as many blocks as fit, where together they measure far more than one by one', `<p>${'x'.repeat(60)}</p>`.repeat(5), { maxSize: 150, measure: square }, [2, 2, 1].map((count) => ['', Array.from({ length: count }, () => 'x'.repeat(60)).join('\n\n')])],
    ['as many sentences as fit, in a block that is far longer', `<p>${'It rained all day in. '.repeat(100).trim()}</p>`, { maxSize: 700 }, [31, 31, 31, 7].map((count) => ['', 'It rained all day in. '.repeat(count).trim()])],
    ['characters of two halves whole', '<p>😀😀😀</p>', { maxSize: 3 }, [['', '😀'], ['', '😀'], ['', '😀']]],
    ['cells apart, with an empty one between them', '<table><tr><td>a</td><td></td><td>b</td></tr></table>', { maxSize: 4 }, [['', 'a\t\tb']]],
  ])('have %s', (_, body, options, wanted) => {
    expect(cut(body, options)).toEqual(wanted)
  })

  it('have each picture once, with its words, and end with no white space', () => {
    const body = `<p><img src="a.png" alt="A"/> ${prose(0, 3)} <img src="b.png" alt="B"/>${prose(3, 1)}<img src="c.png" alt="C"/><img src="d.png" alt="D"/> ${prose(1, 2)} <img src="e.png" alt="E"/> ${prose(3, 2)} <img src="f.png" alt="F"/></p>`
    const one = simple(body, body.replaceAll('p>', 'pre>').replaceAll('. ', '.   '))
    const how = { imageText: ({ alt }: { alt: string }) => `(${alt})` }
    for (let maxSize = 12; maxSize < 260; maxSize += 3) {
      const texts = one.passages({ maxSize, ...how }).map(({ text }) => text)
      expect(squeeze(texts.join('')), String(maxSize)).toBe(squeeze(one.text(one.span, how)))
      expect(texts.map((text) => text.trimEnd())).toEqual(texts)
    }
  })

  it('do not overlap from one chapter into the next', () => {
    const two = simple('<p>One two three.</p>', '<p>Four five.</p><p>Six seven.</p>')
    expect(two.passages({ maxSize: 19, overlap: 9 }).map(({ overlapText, text }) => [overlapText, text])).toEqual([['', 'One two three.'], ['', 'Four five.'], ['five.\n\n', 'Six seven.']])
  })

  it('refuse what cannot be', () => {
    const small = simple('<p>abc</p><hr/>')
    const bad = [{ maxSize: '9' }, { maxSize: -1 }, { maxSize: NaN }, { overlap: -1 }, { overlap: '1' }, { overlap: NaN }, { maxSize: 9, measure: 5 }, { maxSize: 9, measure: () => '3' }, { maxSize: 9, measure: () => undefined }, { span: null }, { maxSize: 5, ruleText: '* * * *' }, null]
    for (const wrong of bad) expect(code(() => small.passages(wrong as never)), JSON.stringify(wrong)).toBe('invalid_argument')
  })
})

// ── chapters ──

describe('chapters', () => {
  /** The link of each in the contents list: what a change of the book goes by. */
  const hrefsOf = (book: Book) => insideBook(book as Parameters<typeof insideBook>[0]).hrefs
  /** Title and own text of each, after a look at what holds for the chapters of any book. */
  const shape = (book: Book): string[] => {
    const { chapters } = book
    expect([chapters[0].own.start, chapters.at(-1)!.own.end]).toEqual([book.span.start, book.span.end])
    chapters.forEach(({ own, whole, depth }, i) => {
      if (i > 0) expect(own.start).toBe(chapters[i - 1].own.end)
      const next = chapters.slice(i + 1).find((other) => other.depth <= depth && other.own.start > own.start)
      expect(whole).toEqual({ start: own.start, end: next?.own.start ?? book.span.end })
    })
    for (const { start } of book.leafBlocks(book.span)) {
      const { own } = book.chapterAt(start)
      expect(own.start <= start && start < own.end).toBe(true)
    }
    return chapters.map(({ title, own }) => `${title}: ${flat(book.text(own))}`)
  }

  it('come in the order of the book, whatever the order of the list', () => {
    const bodies = ['<p id="a">a</p><p id="b">b</p><p id="c">c</p>', '<p>d</p><p id="e">e</p>', '<p>f</p>']
    const entry = (title: string, href: string) => ({ title, href })
    const [a, b, c, d, e, f] = [entry('A', 'p0.xhtml'), entry('B', 'p0.xhtml#b'), entry('C', 'p0.xhtml#c'), entry('D', 'p1.xhtml'), entry('E', 'p1.xhtml#e'), entry('F', 'p2.xhtml')]
    for (const toc of [[a, b, c, d, e, f], [f, e, d, c, b, a], [d, f, c, a, e, b]]) expect(shape(made(bodies, { toc }))).toEqual(['A: a', 'B: b', 'C: c', 'D: d', 'E: e', 'F: f'])
  })

  it('at one place keep the order of the list, and the last has the text', () => {
    const toc = [{ title: 'Two', href: 'p0.xhtml#x' }, { title: 'One', href: 'p0.xhtml#x' }, { title: 'Zero', href: 'p0.xhtml' }, { title: 'Late', href: 'p1.xhtml' }, { title: 'Later', href: 'p1.xhtml#y' }]
    expect(shape(made(['<p>front</p><p id="x">text</p>', '<p id="y">end</p>'], { toc }))).toEqual(['Zero: front', 'Two: ', 'One: text', 'Late: ', 'Later: end'])
  })

  it.each([
    ['in a comment as well', '<!-- <p id="b">b</p> --><p>x</p><h2 id="a">A</h2><h2 id="b">B</h2>'],
    ['in one of several comments', '<!-- 1 --><p>x</p><!-- id="b" --><h2 id="a">A</h2><!-- 2 --><h2 id="b">B</h2>'],
    ['in single quotes, with spaces, or in capitals', '<p>x</p><h2 id = \'a\'>A</h2><h2\nID\n=\n"b">B</h2>'],
    ['there twice', '<p>x</p><h2 id="a">A</h2><h2 id="b">B</h2><h3 id="a">C</h3>'],
    ['the name of an old link', '<p>x</p><h2><a name="a"></a>A</h2><h2><a name="b"></a>B</h2>'],
    ['in a section of plain characters as well', '<style><![CDATA[ p[ id="b"] {} ]]></style><p>x</p><h2 id="a">A</h2><h2 id="b">B</h2>'],
    ['those of what stands inside a block', '<p>x</p><h2><i id="a">A</i></h2><h2>B<b id="b"></b></h2>'],
  ])('are found where the id is %s', (_, body) => {
    for (const toc of [[{ title: 'a', href: 'p0.xhtml#a' }, { title: 'b', href: 'p0.xhtml#b' }], [{ title: 'b', href: 'p0.xhtml#b' }, { title: 'a', href: 'p0.xhtml#a' }]]) {
      expect(shape(made([body], { toc }))).toEqual([': x', 'a: A', expect.stringMatching(/^b: B/)])
    }
  })

  it('are found by ids that addresses write in another way', () => {
    const toc = [{ title: 'c', href: 'p0.xhtml#x%20y' }, { title: 'b', href: 'p0.xhtml#p&amp;q' }, { title: 'a', href: 'p0.xhtml#caf%C3%A9' }]
    expect(shape(made(['<p>x</p><h2 id="café">A</h2><h2 id="p&amp;q">B</h2><h2 id="x y">C</h2>'], { toc }))).toEqual([': x', 'a: A', 'b: B', 'c: C'])
  })

  it('begin with the file where it does not have the id, and are none where the file is not there', () => {
    const toc = [{ title: 'gone', href: 'p1.xhtml#gone' }, { title: 'b', href: 'p1.xhtml#b' }, { title: 'no', href: 'p7.xhtml' }, { title: 'a', href: 'p0.xhtml' }]
    expect(shape(made(['<p>a</p>', '<p>x</p><p id="b">b</p>'], { toc }))).toEqual(['a: a', 'gone: x', 'b: b'])
  })

  it('of a part without a link begin where the first one below does', () => {
    const toc = [
      { title: '  Part \n One ', below: [{ title: 'Nothing', below: [] }, { title: 'Half', below: [{ title: 'a', href: 'p0.xhtml#a' }, { title: 'b', href: 'p1.xhtml' }] }] },
      { title: 'Empty', below: [{ title: 'gone', href: 'p9.xhtml' }] },
      { title: 'Part Two', below: [{ title: 'c', href: 'p1.xhtml#c' }] },
    ]
    const book = made(['<p>x</p><p id="a">a</p>', '<p>b</p><p id="c">c</p>'], { toc })
    expect(shape(book)).toEqual([': x', 'Part One: ', 'Half: ', 'a: a', 'b: b', 'Part Two: ', 'c: c'])
    expect(book.chapters.map(({ path }) => path.join('/'))).toEqual(['', 'Part One', 'Part One/Half', 'Part One/Half/a', 'Part One/Half/b', 'Part Two', 'Part Two/c'])
    expect(book.chapters.map(({ depth }) => depth)).toEqual([0, 0, 1, 2, 2, 0, 1])
  })

  it('go back up as many levels as the list does', () => {
    const toc = [{ title: 'A', href: 'p0.xhtml', below: [{ title: 'B', href: 'p1.xhtml', below: [{ title: 'C', href: 'p2.xhtml' }] }, { title: 'D', href: 'p3.xhtml' }] }, { title: 'E', href: 'p4.xhtml' }]
    const book = made(['a', 'b', 'c', 'd', 'e'].map((name) => `<p>${name}</p>`), { toc })
    expect(shape(book)).toEqual(['A: a', 'B: b', 'C: c', 'D: d', 'E: e'])
    expect(book.chapters.map(({ path, whole }) => [path.join(''), flat(book.text(whole))])).toEqual([['A', 'a b c d'], ['AB', 'b c'], ['ABC', 'c'], ['AD', 'd'], ['E', 'e']])
  })

  it('of text that no entry leads to have no title: in front, and pages put aside', () => {
    const toc = [{ title: 'a', href: 'p1.xhtml#a' }, { title: 'c', href: 'p4.xhtml' }]
    const bodies = ['<p>front</p>', '<p>x</p><p id="a">a</p>', '<p>aside, in the middle</p>', '<p>goes on</p>', '<p>c</p>', '<p>n1</p>', '<p>n2</p>']
    const book = made(bodies, { toc, aside: [2, 5, 6] })
    expect(shape(book)).toEqual([': front', ': x', 'a: a aside, in the middle goes on', 'c: c', ': n1', ': n2'])
    expect(book.chapters.map(({ path }) => path)).toEqual([[], [], ['a'], ['c'], [], []])
    // a page put aside is a part of a chapter only if that goes on behind it
    expect(shape(made(['<p>a</p>', '<p>x</p>', '<p>c</p>'], { toc: [{ title: 'a', href: 'p0.xhtml' }, { title: 'c', href: 'p2.xhtml' }], aside: [1] }))).toEqual(['a: a', ': x', 'c: c'])
    expect(hrefsOf(book)).toEqual(['', '', 'OEBPS/p1.xhtml#a', 'OEBPS/p4.xhtml', '', ''])
  })

  it('are the files with their headings where there is no list', () => {
    const book = made(['<h1>One\n  <i>fine</i> day</h1><p>a</p>', '<p>b</p><h1> </h1><h1>Two</h1>'])
    expect(shape(book)).toEqual(['One fine day: One fine day a', 'Two: b Two'])
    expect(book.chapters.map(({ depth }) => depth)).toEqual([0, 0])
    // without headings too, all of it is there
    expect(shape(made(['<p>a</p>', '<p>b</p>'])).join(' ').replace(/: /g, '')).toBe('a b')
  })

  describe('of a long book', () => {
    let seed = 7
    const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n
    const word = () => Array.from({ length: 2 + next(7) }, () => 'etaoinshrdlucmfw'[next(16)]).join('')
    const prose = Array.from({ length: 10 }, () => Array.from({ length: 24 }, () => `<p>${Array.from({ length: 85 }, word).join(' ')}.</p>`).join(''))
    const files = prose.map((text, i) => `<h1 id="c${i + 1}">Chapter ${i + 1}</h1>${text}`)
    const recovered = files.map((_, i) => `Chapter ${i + 1}`)
    const to = (i: number, title = `No. ${i + 1}`) => ({ title, href: `p${i}.xhtml` })
    const inOne = (i: number) => ({ title: `No. ${i + 1}`, href: `p0.xhtml#c${i + 1}` })
    const all = files.map((_, i) => i)
    const titles = (book: Book) => book.chapters.map(({ title }) => title)

    it('are looked for in the text where one entry of the list holds nearly all', () => {
      expect(titles(made(files, { toc: [to(0, 'Start')] }))).toEqual(recovered)
      expect(titles(made(files, { toc: all.map((i) => ({ title: `No. ${i}`, href: 'p0.xhtml' })) }))).toEqual(recovered)
      expect(titles(made(files, { toc: [to(9, 'End')] }))).toEqual(recovered)
      expect(titles(made(files, { toc: [to(0), to(9)] }))).toEqual(recovered)
      expect(titles(made([files.join('')], { toc: [inOne(0)] }))).toEqual(recovered)
      expect(titles(made([files.join('')], { toc: [inOne(0), inOne(9)] }))).toEqual(recovered)
    })

    it('have the text below their heading then, and the check says so', () => {
      const book = made(files, { toc: [to(0, 'Start')] })
      for (const { title, own, depth } of book.chapters) expect([book.text(own).startsWith(`${title}\n\n`), depth]).toEqual([true, 0])
      expect(hrefsOf(book)).toEqual(all.map(() => undefined))
      expect(book.check().map(({ code }) => code)).toContain('contents')
      expect(made(files, { toc: all.map((i) => to(i)) }).check()).toEqual([])
    })

    it('are those of the list where it is good, or was made with the text in view', () => {
      const listed = all.map((i) => `No. ${i + 1}`)
      expect(titles(made(files, { toc: all.map((i) => to(i)) }))).toEqual(listed)
      expect(titles(made([files.join('')], { toc: all.map(inOne).reverse() }))).toEqual(listed)
      expect(titles(made(files, { toc: [to(0, 'Start')], meta: '<meta name="spine:chapters" content="settled"/>' }))).toEqual(['Start'])
      expect(titles(made(files, { toc: [to(0, 'Start')], meta: '<meta name="spine:chapters" content="other"/><meta name="other" content="settled"/>' }))).toEqual(recovered)
    })
  })
})

// ── roles ──

describe('roles', () => {
  const roles = (titles: readonly string[]) => made(titles.map((title) => `<p>${title}</p>`), { toc: titles.map((title, i) => ({ title, href: `p${i}.xhtml` })) }).chapters.map(({ role }) => role)

  it.each([
    ['cover', ['Cover', 'Front Cover', 'Cover Page', 'Couverture', 'Umschlag', 'Обложка', '封面', '表紙']],
    ['title', ['Title Page', 'Titlepage', 'Half Title Page', 'Titelseite', 'Page de titre', 'Титульный лист', '扉']],
    ['contents', ['Contents', 'CONTENTS', 'Table of Contents', '— Contents —', '[Contents]', 'Inhalt', 'Inhaltsverzeichnis', 'Table des matières', 'Índice', 'Índice general', 'Sommario', 'Содержание', '目录', '目次', '목차']],
    ['copyright', ['Copyright', 'Copyright Page', 'Impressum', 'Mentions légales', 'Colophon', '版权信息', '奥付']],
    ['dedication', ['Dedication', 'Widmung', 'Dédicace', 'Посвящение', '献词']],
    ['foreword', ['Foreword', 'Geleitwort', 'Avant-propos', 'Предисловие', '序']],
    ['preface', ['Preface', 'Vorwort', 'Préface', 'Prefacio', '前言', 'まえがき', '머리말']],
    ['introduction', ['Introduction', 'Einleitung', 'Einführung', 'Introducción', 'Введение', '引言']],
    ['afterword', ['Afterword', 'Nachwort', 'Postface', 'Послесловие', '后记', 'あとがき']],
    ['appendix', ['Appendix', 'Appendix A', 'Appendix 12', 'Anhang', 'Anhang B', 'Приложение 1', '附录']],
    ['notes', ['Notes', 'NOTES.', 'Endnotes', 'Footnotes', 'Anmerkungen', 'Fußnoten', 'Примечания', '注释']],
    ['bibliography', ['Bibliography', 'Selected Bibliography', 'Works Cited', 'Literaturverzeichnis', 'Bibliographie', '参考文献']],
    ['glossary', ['Glossary', 'Glossaire', 'Glosario', 'Глоссарий', '术语表']],
    ['index', ['Index', '*Index*', 'Register', 'Stichwortverzeichnis', '索引']],
    ['acknowledgments', ['Acknowledgments', 'Acknowledgements', 'Danksagung', 'Remerciements', 'Благодарности', '致谢']],
    [undefined, ['Notes from the Cellar', 'The Cover', 'Index Finger', 'A Preface to Murder', 'Appendix of Horrors', 'Chapter One', '1', '* * *', 'The Introduction of Mr. Gale', '序曲']],
  ])('are told by whole titles, in many languages: %s', (role, titles) => {
    expect(roles(titles).map((found, i) => [titles[i], found])).toEqual(titles.map((title) => [title, role]))
  })

  it('are told by a title however it is set', () => {
    expect([' Table  of\n Contents ', '«Index»', '…Notes…', '(Appendix\u00a0A)', '', ' ', '-', 'x'.repeat(5000)].map(roleOfTitle)).toEqual(['contents', 'index', 'notes', 'appendix', undefined, undefined, undefined, undefined])
  })

  it.each([
    ['cover', 'cover'], ['titlepage', 'title'], ['halftitlepage', 'title'], ['toc', 'contents'], ['copyright-page', 'copyright'], ['colophon', 'copyright'], ['dedication', 'dedication'], ['foreword', 'foreword'],
    ['preface', 'preface'], ['introduction', 'introduction'], ['prologue', 'prologue'], ['epilogue', 'epilogue'], ['afterword', 'afterword'], ['conclusion', 'conclusion'], ['appendix', 'appendix'],
    ['acknowledgments', 'acknowledgments'], ['footnotes', 'notes'], ['endnotes', 'notes'], ['rearnotes', 'notes'], ['bibliography', 'bibliography'], ['glossary', 'glossary'], ['index', 'index'],
    ['bodymatter', undefined], ['chapter', undefined], ['', undefined], ['constructor', undefined], ['frontmatter  Preface', 'preface'], ['BODYMATTER\n prologue chapter', 'prologue'],
  ])('are told by the words of EPUB: "%s"', (type, role) => {
    expect(roleOfType(type)).toBe(role)
  })

  it('by the book itself count before those by a title: of the block, then of the landmarks', () => {
    const bodies = ['<section epub:type="dedication"><p>For M.</p></section>', '<p>b</p><p id="x">c</p>', '<p id="y">d</p>', '<p>e</p><section id="z" epub:type="epilogue"><p>f</p></section>']
    const toc = [{ title: 'Preface', href: 'p0.xhtml' }, { title: 'Notes', href: 'p1.xhtml' }, { title: 'Two', href: 'p1.xhtml#x' }, { title: 'Glossary', href: 'p2.xhtml' }, { title: 'Index', href: 'p3.xhtml' }, { title: 'Last', href: 'p3.xhtml#z' }]
    const landmarks = [['foreword', 'p0.xhtml'], ['prologue', 'p1.xhtml'], ['afterword', 'p1.xhtml#x'], ['bodymatter', 'p2.xhtml'], ['loi', 'p3.xhtml'], ['preface', 'p9.xhtml'], ['cover', 'p3.xhtml#z']] as const
    expect(made(bodies, { toc, landmarks }).chapters.map(({ title, role }) => [title, role])).toEqual([['Preface', 'dedication'], ['Notes', 'prologue'], ['Two', 'afterword'], ['Glossary', 'glossary'], ['Index', 'index'], ['Last', 'epilogue']])
    expect(made(bodies, { toc }).chapters.map(({ role }) => role)).toEqual(['dedication', 'notes', undefined, 'glossary', 'index', 'epilogue'])
  })

  it('of text without an entry are told by what the book says of its file', () => {
    const book = made(['<p>jacket</p>', '<p>a</p>', '<section epub:type="footnotes"><p>1</p></section>'], { toc: [{ title: 'A', href: 'p1.xhtml' }], landmarks: [['cover', 'p0.xhtml']], aside: [2] })
    expect(book.chapters.map(({ title, role }) => [title, role])).toEqual([['', 'cover'], ['A', undefined], ['', 'notes']])
  })

  it('hold for all that stands below notes, an appendix, and the like, unless that has its own', () => {
    for (const [title, below] of [['Notes', 'notes'], ['Appendix', 'appendix'], ['Bibliography', 'bibliography'], ['Glossary', 'glossary'], ['Index', 'index'], ['Copyright', 'copyright'], ['Contents', undefined], ['Preface', undefined], ['Introduction', undefined], ['Part One', undefined]] as const) {
      const toc = [{ title, href: 'p0.xhtml', below: [{ title: 'A', href: 'p1.xhtml', below: [{ title: 'B', href: 'p2.xhtml' }] }, { title: 'Dedication', href: 'p3.xhtml', below: [{ title: 'C', href: 'p4.xhtml' }] }] }, { title: 'D', href: 'p5.xhtml' }]
      const [, a, b, dedication, c, d] = made(['', 'a', 'b', 'c', 'd', 'e'].map((text) => `<p>${text}.</p>`), { toc }).chapters.map(({ role }) => role)
      expect([title, a, b, dedication, c, d]).toEqual([title, below, below, 'dedication', undefined, undefined])
    }
  })
})

describe('what these tests found', () => {
  const open = (bodies: string[], toc?: [string, string][]) =>
    openBook(writeSpec({ metadata: { title: 'T', language: 'en' }, chapters: bodies.map((body, i) => ({ title: `P${i}`, href: `p${i}.xhtml`, content: { xhtml: `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>` } })), ...(toc && { toc: toc.map(([label, href]) => ({ label, href })) }) }))

  it.each([
    ['in the text', '<p>Set id="b" there.</p>'],
    ['in a comment', '<!-- <p id="b"> -->'],
  ])('an id that only stands %s is none', (_, before) => {
    const book = open([`<p>x</p>${before}<h2 id="a">A</h2><p>1</p><h2 id="b">B</h2><p>2</p>`], [['A', 'p0.xhtml#a'], ['B', 'p0.xhtml#b']])
    expect(book.chapters.filter(({ title }) => title).map(({ title, own }) => `${title}: ${book.text(own).replace(/\s+/g, ' ')}`)).toEqual(['A: A 1', 'B: B 2'])
  })

  it('the end of a book can be kept as a bookmark', () => {
    const book = open(['<p>One.</p><p>The end.</p>'])
    expect(book.locate(book.bookmark(book.span.end))?.start).toBe(book.leafBlocks(book.span)[1].end)
  })

  it('a bookmark without words is not found where the book has no such place', () => {
    const pictures = (n: number) => open([Array.from({ length: n }, () => '<p><img src="a.png" alt=""/></p>').join('')])
    const old = pictures(5)
    expect(pictures(1).locate(old.bookmark(old.leafBlocks(old.span)[4].start))).toBeUndefined()
  })

  it('a Chinese word is found though the paragraph before it has gone', () => {
    const old = open(['<p>新。</p><p>他走进村子，天黑了。老人坐着。</p>'])
    const now = open(['<p>他走进村子，天黑了。老人坐着。</p>'])
    expect(now.text(now.locate(old.bookmark(old.search('老人')[0]))!)).toBe('老人')
  })

  it('a hit that does not count hides none that begins in it', () => {
    const book = open(['<p>the he he</p>', '<p>aaa</p>'])
    expect(book.search('he he', { wholeWords: true })).toHaveLength(1)
    const [, letters] = book.leafBlocks(book.span)
    if (letters.kind !== 'paragraph') throw new Error('another block')
    expect(book.search('aa', { span: spanIn(letters, 1, 3) })).toHaveLength(1)
  })

  it('an overlap has whole words, and what parts the cells of a row', () => {
    const overlaps = (body: string, maxSize: number, overlap: number) => open([body]).passages({ maxSize, overlap }).map(({ overlapText }) => overlapText)
    expect(overlaps('<p>Incomprehensible.</p><p>Yes.</p>', 26, 8)).toEqual([''])
    expect(overlaps('<p>Incomprehensible things.</p><p>Yes, they are.</p>', 26, 9)).toEqual(['', 'things.\n\n'])
    expect(overlaps('<table><tr><td>One two.</td><td>Six ten.</td></tr></table>', 15, 6)).toEqual(['', 'two.\t'])
  })

  it('a span with nothing in it shows nothing', () => {
    const book = open(['<figure><img src="a.png" alt="A"/><figcaption>cap</figcaption></figure>'])
    const caption = book.leafBlocks(book.span)[1]
    expect(book.html({ start: caption.start, end: caption.start })).toBe('')
  })
})
