import { readFileSync } from 'node:fs'
import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { Book } from '../src/api/book'
import { openBook } from '../src/api/openBook'
import { isPlace, offsetIn, placeOf, spanIn } from '../src/api/place'
import { isSpineError } from './engine'
import { writeEpub } from '../src/write/index'
import type { Block, LeafBlock, TextBlock } from '../src/api/types'
import type { ChapterSpec, EpubSpec, TocEntrySpec } from '../src/write/index'

const pages = (bodies: string[], more: Partial<EpubSpec> = {}, linear: boolean[] = []) => {
  const chapters: ChapterSpec[] = bodies.map((body, i) => ({ title: `Page ${i}`, href: `p${i}.xhtml`, linear: linear[i] ?? true, content: { xhtml: body.includes('<html') ? body : `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>` } }))
  return openBook(writeEpub({ metadata: { title: 'T', language: 'en' }, chapters, ...more }))
}
const toc = (...entries: [label: string, href: string, ...children: TocEntrySpec[]][]): TocEntrySpec[] => entries.map(([label, href, ...children]) => ({ label, href, children }))
const one = (body: string) => pages([body])
const moby = openBook(new Uint8Array(readFileSync('test/fixtures/moby-dick.epub')))
const code = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return isSpineError(error) ? error.code : String(error)
  }
  return 'nothing thrown'
}
/** Blocks without their places, short. */
const short = (blocks: readonly Block[]): unknown[] =>
  blocks.map((block) => {
    if (block.kind === 'list') return { [block.isOrdered ? 'ol' : 'ul']: block.items.map((item) => (item.number === undefined ? short(item.blocks) : [item.number, ...short(item.blocks)])) }
    if (block.kind === 'quote') return { quote: short(block.blocks) }
    if (block.kind === 'table') return { table: block.rows.map((row) => row.cells.map((cell) => short(cell.blocks))), ...(block.caption && { caption: moby.text === undefined ? '' : letters(block.caption) }) }
    if (block.kind === 'figure') return { figure: block.images.map((image) => image.src), ...(block.caption && { caption: letters(block.caption) }) }
    if (block.kind === 'rule' || block.kind === 'missing') return block.kind
    return block.kind === 'paragraph' ? letters(block) : { [block.kind]: letters(block) }
  })
const letters = (block: TextBlock) => block.inlines.map((inline) => (inline.kind === 'text' ? inline.text : '')).join('')

describe('places', () => {
  it('sort as text, in the order of the numbers', async () => {
    const number = fc.oneof(fc.nat(12), fc.nat(1200), fc.nat(10_000_000))
    await fc.assert(
      fc.property(fc.tuple(number, number, number), fc.tuple(number, number, number), (a, b) => {
        const difference = a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
        const [x, y] = [placeOf(...a), placeOf(...b)]
        expect(x < y ? -1 : x > y ? 1 : 0).toBe(Math.sign(difference))
        expect(isPlace(x)).toBe(true)
      }),
      { numRuns: 2000 },
    )
  })

  it('are nothing else than what this Spine counts', () => {
    for (const other of ['', 'a', 'text/ch1.xhtml', 'b10-10-10', 'a10-10', 'a10-10-10 ', 'a10-10-15x', 'a10-10-25', 'a10-10-205', 5, null, undefined, {}]) expect(isPlace(other)).toBe(false)
    expect(code(() => moby.text({ start: 'x' as never, end: 'y' as never }))).toBe('invalid_argument')
    expect(code(() => moby.text(undefined as never))).toBe('invalid_argument')
    expect(code(() => moby.text({ start: moby.span.end, end: moby.span.start }))).toBe('invalid_argument')
    expect(code(() => moby.text({ start: placeOf(9000, 0), end: placeOf(9001, 0) }))).toBe('invalid_argument')
    expect(code(() => moby.text({ start: placeOf(1, 900_000), end: placeOf(2, 0) }))).toBe('invalid_argument')
  })

  it('count letters as the text has them', () => {
    const book = one('<p>One <b>two</b><img src="x.png" alt="a picture"/> three</p>')
    const block = book.leafBlocks(book.span)[0] as TextBlock
    expect(book.text(block)).toBe('One two three')
    const span = spanIn(block, 4, 7)
    expect(book.text(span)).toBe('two')
    expect([offsetIn(block, span.start), offsetIn(block, span.end), offsetIn(block, book.span.start), offsetIn(block, book.span.end)]).toEqual([4, 7, 0, 13])
    expect(book.text(spanIn(block, 7, 99))).toBe(' three')
    expect(book.text(spanIn(block, 3, 4))).toBe(' ')
    expect(book.leafBlocks(span)).toMatchObject([{ kind: 'paragraph', inlines: [{ text: 'two', strong: true }] }])
    // in a block that is cut, letters are still those of the whole one
    const cut = book.leafBlocks(span)[0] as TextBlock
    expect(book.text(spanIn(cut, 1, 3))).toBe('wo')
    expect(offsetIn(cut, spanIn(block, 5, 6).start)).toBe(1)
    expect(code(() => spanIn(block, 3, 1))).toBe('invalid_argument')
  })
})

describe('blocks as a tree', () => {
  const tree = (body: string) => {
    const book = one(body)
    return short(book.blocks(book.span))
  }

  it('has lists in items, and items in lists', () => {
    expect(tree('<ol start="4"><li>a</li><li><p>b</p><p>c</p><ul><li>d</li></ul>e</li></ol><p>f</p>')).toEqual([{ ol: [[4, 'a'], [5, 'b', 'c', { ul: [['d']] }, 'e']] }, 'f'])
    expect(tree('<ul><li>a</li></ul><ul><li>b</li></ul>')).toEqual([{ ul: [['a']] }, { ul: [['b']] }])
  })

  it('has all that a quotation or an item holds', () => {
    expect(tree('<blockquote><h3>a</h3><ul><li>b</li></ul><pre>c</pre><blockquote><p>d</p></blockquote></blockquote>')).toEqual([{ quote: [{ heading: 'a' }, { ul: [['b']] }, { pre: 'c' }, { quote: ['d'] }] }])
    expect(tree('<ul><li><h3>a</h3><p>b</p><hr/></li></ul>')).toEqual([{ ul: [[{ heading: 'a' }, 'b', 'rule']] }])
  })

  it('has tables with their cells, and captions', () => {
    expect(tree('<table><caption>C</caption><tr><th>a</th><td></td></tr><tr><td>b<table><tr><td>c</td></tr></table>d</td></tr></table>')).toEqual([{ caption: 'C', table: [[['a'], []], [['b', { table: [[['c']]] }, 'd']]] }])
    expect(tree('<figure><img src="i.png"/><figcaption>D</figcaption></figure>')).toEqual([{ figure: ['i.png'], caption: 'D' }])
  })

  it('has an item and a list also where the book forgot them', () => {
    expect(tree('<li>a</li><ul><p>b</p></ul>')).toEqual([{ ul: [['a']] }, { ul: [['b']] }])
  })

  it('says what a block has besides, and where', () => {
    const book = pages(['<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="de"><head><title>t</title></head><body><ul class="l"><li class="i" dir="rtl"><p id="n" class="p" lang="en">a</p></li></ul><aside epub:type="footnote"><p>b</p></aside></body></html>'])
    const [list, note] = book.blocks(book.span)
    expect(list).toMatchObject({ kind: 'list', className: 'l', language: 'de', items: [{ className: 'i', dir: 'rtl', blocks: [{ ids: ['n'], className: 'p' }] }] })
    expect(list.kind === 'list' && 'language' in list.items[0].blocks[0]).toBe(false) // that of the book
    expect(note).toMatchObject({ isNote: true, language: 'de' })
  })

  it('has links that are safe, and says which leave the book', () => {
    const book = one('<p><a href="p0.xhtml#x">a</a><a href="https://e.org/">b</a><a href="java&#10;script:alert(1)">c</a><a href="data:text/html,x">d</a><a href="//e.org/y">e</a><a epub:type="noteref" href="#n">1</a><a href="#empty"></a></p>')
    expect((book.leafBlocks(book.span)[0] as TextBlock).inlines).toEqual([
      { kind: 'text', text: 'a', href: 'p0.xhtml#x' },
      { kind: 'text', text: 'b', href: 'https://e.org/', isWebLink: true },
      { kind: 'text', text: 'c' },
      { kind: 'text', text: 'd' },
      { kind: 'text', text: 'e', href: 'https://e.org/y', isWebLink: true },
      { kind: 'text', text: '1', href: 'p0.xhtml#n', isNoteLink: true },
    ])
  })

  it('knows the language of single words', () => {
    const book = one('<p>a <i lang="fr">b <b>c</b></i> d <span xml:lang="de">e<span>f</span></span> g</p>')
    expect((book.leafBlocks(book.span)[0] as TextBlock).inlines.map((inline) => [inline.kind === 'text' && inline.text, inline.language])).toEqual([['a ', undefined], ['b ', 'fr'], ['c', 'fr'], [' d ', undefined], ['ef', 'de'], [' g', undefined]])
  })

  it('is plain data', () => {
    const blocks = moby.blocks(moby.chapters[20].whole)
    expect(JSON.parse(JSON.stringify(blocks))).toEqual(blocks)
    expect(structuredClone(moby.chapters)).toEqual(moby.chapters)
  })

  it('cuts what begins or ends outside of the span, at any depth', () => {
    const book = one('<p>one</p><ul><li>two</li><li><p>three</p><p>four</p></li></ul><table><tr><td>five</td><td>six</td></tr></table>')
    const leaves = book.leafBlocks(book.span) as TextBlock[]
    const between = (a: number, x: number, b: number, y: number) => short(book.blocks({ start: spanIn(leaves[a], x, 9).start, end: spanIn(leaves[b], 0, y).end }))
    expect(between(0, 1, 2, 2)).toEqual(['ne', { ul: [['two'], ['th']] }])
    expect(between(2, 2, 3, 9)).toEqual([{ ul: [['ree', 'four']] }])
    expect(between(5, 1, 5, 2)).toEqual([{ table: [[[], ['i']]] }])
    expect(book.blocks({ start: leaves[1].start, end: leaves[1].start })).toEqual([])
  })

  it('does not run out of stack', () => {
    const book = one('<blockquote><ul><li>'.repeat(4000) + 'a' + '</li></ul></blockquote>'.repeat(4000))
    expect(JSON.stringify(book.blocks(book.span)).length).toBeGreaterThan(1000)
    expect(book.text(book.span)).toBe('a')
  })
})

describe('text', () => {
  it('has blocks, rows, and cells apart', () => {
    const book = one('<h2>a</h2><ol><li>b</li><li>c<br/>d</li></ol><hr/><table><tr><td>e</td><td></td><td>f</td></tr><tr><td>g</td></tr></table><p><img src="i.png" alt="h"/></p>')
    expect(book.text(book.span)).toBe('a\n\nb\n\nc\nd\n\ne\t\tf\ng')
    expect(book.text(book.span, { listMarkers: true, headingMarkers: true, ruleText: '* * *', imageText: (image) => `(${image.alt})` })).toBe('## a\n\n1. b\n\n2. c\nd\n\n* * *\n\ne\t\tf\ng\n\n(h)')
  })

  it('refuses options that it does not have', () => {
    expect(code(() => moby.text(moby.chapters[3].own, { includeHeadings: true } as never))).toBe('invalid_argument')
    expect(code(() => moby.text(moby.chapters[3].own, { listMarkers: 'yes' } as never))).toBe('invalid_argument')
  })
})

describe('chapters', () => {
  const book = pages(['<p>front</p>', '<h1 id="p1">Part</h1><h2 id="c1">One</h2><p>a</p><h3 id="s1">Sec</h3><p>b</p><h2 id="c2">Two</h2><p>c</p>', '<p>d</p>', '<h1 id="n">Notes</h1><p>e</p><h2 id="n1">To One</h2><p>f</p>'], {
    toc: toc(['Part One', 'p1.xhtml#p1', { label: 'One', href: 'p1.xhtml#c1', children: [{ label: 'Sec', href: 'p1.xhtml#s1' }] }, { label: 'Two', href: 'p1.xhtml#c2' }], ['Notes', 'p3.xhtml', { label: 'To One', href: 'p3.xhtml#n1' }]),
  })
  const texts = (which: 'own' | 'whole') => book.chapters.map((chapter) => book.text(chapter[which]).replace(/\s+/g, ' '))

  it('are the contents list in order, with what they are below', () => {
    expect(book.chapters.map(({ title, depth, path, role }) => [title, depth, path.join('/'), role])).toEqual([
      ['', 0, '', undefined],
      ['Part One', 0, 'Part One', undefined],
      ['One', 1, 'Part One/One', undefined],
      ['Sec', 2, 'Part One/One/Sec', undefined],
      ['Two', 1, 'Part One/Two', undefined],
      ['Notes', 0, 'Notes', 'notes'],
      ['To One', 1, 'Notes/To One', 'notes'],
    ])
  })

  it('have their own text, each letter once, and all of it', () => {
    expect(texts('own')).toEqual(['front', 'Part', 'One a', 'Sec b', 'Two c d', 'Notes e', 'To One f'])
    expect(texts('whole')).toEqual(['front', 'Part One a Sec b Two c d', 'One a Sec b', 'Sec b', 'Two c d', 'Notes e To One f', 'To One f'])
  })

  it('are found by a place: the innermost', () => {
    const at = (href: string) => book.chapterAt(book.targetOf(href)!.start).title
    expect([at('p0.xhtml'), at('p1.xhtml'), at('p1.xhtml#s1'), at('p2.xhtml'), book.chapterAt(book.span.end).title]).toEqual(['', 'Part One', 'Sec', 'Two', 'To One'])
    expect(book.chapterAt(book.chapters[2].own.start)).toBe(book.chapters[2])
  })

  it('that begin at one place both have the text there, and the second its own', () => {
    const same = pages(['<h1 id="a">A</h1><p>x</p>', '<p>y</p>'], { toc: toc(['Part', 'p0.xhtml', { label: 'A', href: 'p0.xhtml#a' }], ['B', 'p1.xhtml'], ['B again', 'p1.xhtml']) })
    expect(same.chapters.map((chapter) => [chapter.title, same.text(chapter.own), same.text(chapter.whole)])).toEqual([
      ['Part', '', 'A\n\nx'],
      ['A', 'A\n\nx', 'A\n\nx'],
      ['B', '', 'y'],
      ['B again', 'y', 'y'],
    ])
  })

  it('keep a part that is no link', () => {
    const part = pages(['<p>a</p>', '<p>b</p>'], { toc: toc(['Part', '', { label: 'A', href: 'p0.xhtml' }, { label: 'B', href: 'p1.xhtml' }]) })
    expect(part.chapters.map(({ title, depth }) => [title, depth])).toEqual([['Part', 0], ['A', 1], ['B', 1]])
    expect(part.text(part.chapters[0].whole)).toBe('a\n\nb')
  })

  it('do not pass the role of a title page on', () => {
    const title = pages(['<section epub:type="titlepage"><h1>Words</h1></section>', '<p>a</p>'], { toc: toc(['Words', 'p0.xhtml', { label: 'A', href: 'p1.xhtml' }]) })
    expect(title.chapters.map(({ role }) => role)).toEqual(['title', undefined])
  })

  it('of a whole book hold all of it', () => {
    const chapters = moby.chapters
    expect(chapters[0].own.start).toBe(moby.span.start)
    expect(chapters.at(-1)!.own.end).toBe(moby.span.end)
    for (let i = 1; i < chapters.length; i++) expect(chapters[i].own.start).toBe(chapters[i - 1].own.end)
    expect(chapters.map(({ own }) => moby.text(own)).filter(Boolean).join('\n\n')).toBe(moby.text(moby.span))
  })
})

describe('links', () => {
  const book = pages(['<p>a <a id="in">b</a> c</p><aside id="note"><p>d</p><p>e</p></aside><p id="none"></p><h2>f</h2><table id="t"><caption id="cap">g</caption><tr><td>h</td><td><span id="cell">i</span></td></tr></table><p>j<a id="end"></a></p>', '<h1>k</h1><p>l</p>'])
  const at = (href: string) => {
    const span = book.targetOf(href)
    return span && book.text(span).replace(/\s+/g, ' ')
  }

  it('lead to their element, or the block it stands in', () => {
    expect(at('p0.xhtml#note')).toBe('d e')
    expect(at('p0.xhtml#in')).toBe('a b c')
    expect(at('p0.xhtml#t')).toBe('g h i')
    expect(at('p0.xhtml#cell')).toBe('i')
    expect(at('p0.xhtml#cap')).toBe('g')
  })

  it('lead on to what shows something', () => {
    expect(at('p0.xhtml#none')).toBe('f')
    expect(at('p0.xhtml#end')).toMatch(/^(?:j|k)$/)
  })

  it('lead to the whole file without an id', () => {
    expect(at('p1.xhtml')).toBe('k l')
    // one that is not there leads to the start of the file, and is nothing to show
    const nowhere = book.targetOf('p1.xhtml#nowhere')!
    expect([at('p1.xhtml#nowhere'), nowhere.start]).toEqual(['', book.targetOf('p1.xhtml')!.start])
    expect([at('p9.xhtml'), at('https://e.org/'), at('')]).toEqual([undefined, undefined, undefined])
  })
})

describe('progress', () => {
  it('grows from 0 to 1, and back to the same place', () => {
    const leaves = moby.leafBlocks(moby.span)
    let last = 0
    for (let i = 0; i < leaves.length; i += 37) {
      const progress = moby.progressAt(leaves[i].start)
      expect(progress).toBeGreaterThanOrEqual(last)
      expect(moby.placeAt(progress)).toBe(leaves[i].start)
      last = progress
    }
    expect([moby.progressAt(moby.span.start), moby.progressAt(moby.span.end), moby.placeAt(0), moby.chapterAt(moby.placeAt(1))]).toEqual([0, 1, moby.span.start, moby.chapters.at(-1)])
    expect([moby.placeAt(-3), code(() => moby.placeAt(NaN))]).toEqual([moby.span.start, 'invalid_argument'])
  })

  it('knows the printed page', () => {
    const book = pages(['<p>a</p><p id="p7">b</p><p>c</p>', '<p>d</p><p id="p8">e</p>'], { pageList: toc(['7', 'p0.xhtml#p7'], ['8', 'p1.xhtml#p8']) })
    expect(book.leafBlocks(book.span).map((block) => book.printedPageAt(block.start))).toEqual([undefined, '7', '7', '7', '8'])
    expect(moby.printedPageAt(moby.span.end)).toBeUndefined()
  })

  it('knows it to the letter: most pages end inside a paragraph', () => {
    const page = '<p>one <a href="#x">two</a> <b>three<span id="p7"/></b> <a id="p8"></a> four</p><table><tr><td>a</td><td>b <i id="p9">c</i></td></tr></table><p>end</p>'
    const book = pages([page], { pageList: toc(['7', 'p0.xhtml#p7'], ['8', 'p0.xhtml#p8'], ['9', 'p0.xhtml#p9']) })
    const [first, a, b, end] = book.leafBlocks(book.span) as TextBlock[]
    const at = (block: TextBlock, words: string) => book.printedPageAt(spanIn(block, letters(block).indexOf(words), letters(block).length).start)
    expect([at(first, 'one'), at(first, 'three'), at(first, 'four'), at(a, 'a'), at(b, 'b'), at(b, 'c'), at(end, 'end')]).toEqual([undefined, undefined, '8', '8', '8', '9', '9'])
  })
})

describe('bookmarks', () => {
  const texts = moby.leafBlocks(moby.span).filter((block): block is TextBlock => 'inlines' in block && letters(block).length > 60)

  it('give the same span in the same file, and by the words alone', () => {
    for (let i = 5; i < texts.length; i += 401) {
      const span = spanIn(texts[i], 7, 48)
      const bookmark = moby.bookmark(span)
      expect(moby.locate(JSON.parse(JSON.stringify(bookmark)))).toEqual(span)
      const { hint: _, ...words } = bookmark
      const found = moby.locate(words)!
      expect(moby.text(found)).toBe(moby.text(span).trim())
      expect(offsetIn(texts[i], found.end)).toBeGreaterThan(40)
    }
    const point = texts[90].start
    expect(moby.locate(moby.bookmark(point))).toEqual({ start: point, end: point })
    expect(moby.locate({ ...moby.bookmark(point), hint: undefined })).toEqual({ start: point, end: point })
  })

  const before = ['<p>It was “dark” there.</p><p>He came.</p><p>He came.</p>', '<p>Then he came.</p><p>The end of it all.</p>']
  const after = ['<h1>New</h1><p>A preface.</p>', '<p>It was "dark"\n there.</p><p>He came.</p><p>Quite new.</p><p>He came.</p>', '<p>Then he came.</p><p>The end of all.</p>']

  it('find the words in another edition: with other marks, and among equal ones the right one', () => {
    const [old, next] = [pages(before), pages(after)]
    const [first, second, third] = old.leafBlocks(old.span) as TextBlock[]
    expect(next.text(next.locate(old.bookmark(first))!)).toBe('It was "dark" there.')
    const leaves = next.leafBlocks(next.span)
    expect([second, third].map((block) => leaves.findIndex(({ start }) => start === next.locate(old.bookmark(block))?.start))).toEqual([3, 5])
  })

  it('say when the words are gone', () => {
    const [old, next] = [pages(before), pages(after)]
    const last = old.leafBlocks(old.span).at(-1)!
    expect(next.locate(old.bookmark(last))).toBeUndefined()
    expect(old.bookmark(last).progress).toBeGreaterThan(0.5)
    expect(code(() => next.locate({ text: 'x' } as never))).toBe('invalid_argument')
  })

  it('hold a long text, also over several files', () => {
    const span = { start: moby.chapters[30].own.start, end: moby.chapters[60].own.end }
    const { hint: _, ...words } = moby.bookmark(span)
    const found = moby.locate(words)!
    expect(moby.chapterAt(found.start).title).toBe(moby.chapters[30].title)
    expect(moby.text(found).length).toBeGreaterThan(moby.text(span).length * 0.99)
  })
})

describe('a book with damage, and files outside the reading order', () => {
  it('shows where a page is missing', () => {
    const bytes = writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'A', href: 'a.xhtml', content: { text: 'a' } }, { title: 'B', href: 'b.xhtml', content: { text: 'b' } }] }, { compressionLevel: 0 })
    // the name of the file in both directories of the archive
    const text = new TextDecoder('latin1').decode(bytes)
    for (let at = text.indexOf('b.xhtmlPK') >= 0 ? text.indexOf('b.xhtml') : text.indexOf('b.xhtml'); at !== -1; at = text.indexOf('b.xhtml', at + 1)) if (/[\0-\x1f<]/.test(text[at + 7]) || text.slice(at + 7, at + 9) === 'PK') bytes[at] = 'z'.charCodeAt(0)
    const book = openBook(bytes)
    const kinds = book.leafBlocks(book.span).map((block: LeafBlock) => block.kind)
    expect(kinds).toContain('missing')
    expect(book.text(book.span)).toBe('a')
  })

  it('has them at the end, without a title', () => {
    const notes = new TextEncoder().encode('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>n</title></head><body><p id="n1">A note.</p></body></html>')
    const book = pages(['<p>a <a href="notes.xhtml#n1">1</a></p>'], { resources: [{ href: 'notes.xhtml', bytes: notes, mediaType: 'application/xhtml+xml' }] })
    expect(book.chapters.map(({ title, own }) => [title, book.text(own)])).toEqual([['Page 0', 'a 1'], ['', 'A note.']])
    expect(book.text(book.targetOf('notes.xhtml#n1')!)).toBe('A note.')
    expect(book.progressAt(book.targetOf('notes.xhtml')!.start)).toBe(1)
    expect(book.chapterAt(book.placeAt(1)).title).toBe('Page 0')
  })
})

describe('what newcomers ran into', () => {
  it('a bookmark over the end of a file is found again', () => {
    const book = pages(['<p>First words.</p><p id="empty"></p>', '<p>Second words.</p><p>x</p>'])
    const [x, , y] = book.leafBlocks(book.span) as TextBlock[]
    const span = { start: spanIn(x, 2, 2).start, end: spanIn(y, 0, 2).end }
    expect(book.locate(JSON.parse(JSON.stringify(book.bookmark(span))))).toEqual(span)
    const other = pages(['<p>New.</p>', '<p>First words.</p>', '<p>Second words.</p><p>x</p>'])
    expect(other.text(other.locate(book.bookmark(span))!)).toBe('rst words.\n\nSe')
    // also a long one, whose last words are in the next file
    const long = pages([`<p>${'Many words, and more of them. '.repeat(20)}</p>`, '<p>The end is here.</p>'])
    const [first, last] = long.leafBlocks(long.span) as TextBlock[]
    const all = { start: spanIn(first, 3, 3).start, end: spanIn(last, 0, 7).end }
    expect(long.locate(long.bookmark(all))).toEqual(all)
  })

  it('a bookmark of a word is found by the words around it, corrected or not, and nowhere else', () => {
    const text = (first: string) => [`<p>${first}</p>`, '<p>It rained.</p><p>There is no such thing! Alice was beginning very angrily, but he went on with his tale.</p>']
    const book = pages(text('One day, long ago, Alice was beginning to get very tired of sitting by her sister.'))
    const mark = book.bookmark(book.search('Alice')[0])
    const found = (first: string) => {
      const other = pages(text(first))
      const span = other.locate(mark)
      return span && other.text(other.blockAt(span.start)!).slice(0, 7)
    }
    expect(found('One day, long since, Alice had been getting very tired of sitting by her sister.')).toBe('One day')
    expect(found('Something else stands here now, and she is gone.')).toBeUndefined()
  })

  it('a citation has the pages of all that is cited', () => {
    const book = pages(['<p>one <a id="p7"/>two <a id="p8"/>three</p><p id="p9">four</p>'], { pageList: toc(['7', 'p0.xhtml#p7'], ['8', 'p0.xhtml#p8'], ['9', 'p0.xhtml#p9']) })
    const [first, second] = book.leafBlocks(book.span) as TextBlock[]
    const cited = (from: number, to: number) => book.printedPageAt(spanIn(first, from, to))
    expect([cited(0, 4), cited(4, 8), cited(4, 9), cited(8, 13), book.printedPageAt({ start: first.start, end: second.end }), cited(5, 5)]).toEqual([undefined, '7', '7–8', '8', '9', '7'])
  })

  it('pages that are put aside are none of the chapter before', () => {
    const make = (...linear: boolean[]) => pages(linear.map((_, i) => `<p>${i}</p>`), { toc: toc(['Story', 'p0.xhtml']) }, linear)
    const shape = (book: Book) => book.chapters.map(({ title, own }) => `${title}: ${book.text(own).replace(/\s+/g, ' ')}`)
    expect(shape(make(true, true, false))).toEqual(['Story: 0 1', ': 2'])
    expect(shape(make(true, false, true))).toEqual(['Story: 0 1 2'])
  })

  it('the block of a place is whole', () => {
    const book = pages(['<p>One two.</p><p>Three.</p>'])
    const [hit] = book.search('two')
    expect([book.text(book.blockAt(hit.start)!), book.blockAt(book.span.end)]).toEqual(['One two.', undefined])
  })

  it('what stands around a hit has no half words', () => {
    const [hit] = pages(['<p>Abcdefgh abcdefgh abcdefgh abcdefgh abcdefgh here abcdefgh abcdefgh abcdefgh abcdefgh abcdefgh.</p>']).search('here')
    expect([hit.before, hit.after]).toEqual(['abcdefgh abcdefgh abcdefgh abcdefgh ', ' abcdefgh abcdefgh abcdefgh abcdefgh'])
  })

  it('languages are tags, and the metadata of a book does not change', () => {
    const book = pages(['<p lang="fr_CA">a</p><p lang="French">b</p>'], { metadata: { title: 'T', language: 'en_US' } })
    expect([book.metadata.language, ...book.leafBlocks(book.span).map(({ language }) => language)]).toEqual(['en-US', 'fr-CA', undefined])
    expect(() => ((book.metadata as { title: string }).title = 'x')).toThrow(TypeError)
    expect(() => (book.metadata.authors as unknown[]).push(1)).toThrow(TypeError)
  })

  it('Hebrew is shown from the right, also where only the styles of the book say so', () => {
    const book = pages(['<p>שלום</p><p>Hello ש</p>'])
    expect(book.html(book.span).match(/dir="\w+"/g)).toEqual(['dir="rtl"'])
  })
})
