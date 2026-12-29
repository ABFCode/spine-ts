// What the last reviews before 1.0 found.
// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { elementAt, rangeOfSpan, spanOfRange } from '../src/api/dom'
import { base64, ownBase64 } from '../src/api/base64'
import type { Bookmark } from '../src/api/bookmark'
import { foldText } from '../src/api/search'
import { openKindle } from '../src/api/kindle'
import { openBook } from '../src/api/openBook'
import { spanIn, type Span } from '../src/api/place'
import type { Book } from '../src/api/book'
import type { Chapter, TextBlock } from '../src/api/types'
import { bookFromText, decodeText, findChapters } from '../src/api/text/index'
import { editBook, takeChapters, writeEpub, type Draft, type EditOptions, type NewBook } from '../src/api/write/index'
import { newBook } from './kindle-file'
import { isWellFormed } from '../src/write/wellFormed'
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

describe('changing books', () => {
  const X = 'xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"'
  /** Pages by name, and entries of the contents list: title and address. */
  const made = (pages: Record<string, string>, toc: [string, string][], { spine = Object.keys(pages), files = {} as Record<string, string | Uint8Array> } = {}) => {
    const names = [...Object.keys(pages), ...Object.keys(files)]
    const typeOf = (name: string) => (name.endsWith('.png') ? 'image/png' : name.endsWith('.woff') ? 'font/woff' : 'application/xhtml+xml')
    return openBook(
      makeZip({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>Book</dc:title><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>${names.map((name, i) => `<item id="i${i}" href="${name}" media-type="${typeOf(name)}"/>`).join('')}</manifest><spine>${spine.map((name) => `<itemref idref="i${names.indexOf(name)}"/>`).join('')}</spine></package>`,
        'OEBPS/nav.xhtml': `<html ${X}><head><title>n</title></head><body><nav epub:type="toc"><ol>${toc.map(([title, href]) => `<li><a href="${href}">${title}</a></li>`).join('')}</ol></nav></body></html>`,
        ...Object.fromEntries(Object.entries(pages).map(([name, body]) => [`OEBPS/${name}`, body.startsWith('<html') ? body : `<html ${X}><head><title>${name}</title></head><body>${body}</body></html>`])),
        ...Object.fromEntries(Object.entries(files).map(([name, content]) => [`OEBPS/${name}`, content])),
      }),
    )
  }
  const change = (book: Book, what: (draft: Draft, chapters: readonly Chapter[]) => void, options?: EditOptions) => {
    const draft = editBook(book, options)
    what(draft, book.chapters)
    const { bytes, problems } = writeEpub(draft)
    return { now: openBook(bytes), problems }
  }
  const shape = (book: Book) => book.chapters.map(({ title, own }) => `${title}: ${book.text(own).replace(/\s+/g, ' ')}`)
  const link = (book: Book, words: string) => {
    for (const block of book.leafBlocks(book.span)) if ('inlines' in block) for (const inline of block.inlines) if (inline.kind === 'text' && inline.text === words) return inline.href === undefined ? 'no link' : book.chapterAt(book.targetOf(inline.href)!.start).title
    return 'no such words'
  }
  const body = (book: Book, name: string) => /<body[^>]*>([^]*)<\/body>/.exec(book.epub.source(`OEBPS/${name}`)!)![1].trim()
  const block = (book: Book, words: string) => book.leafBlocks(book.span).find((one) => book.text(one) === words) as TextBlock

  it('a new title keeps the ids in its heading, and the link around it', () => {
    const book = made({ 'a.xhtml': '<h2><a id="one"></a>One</h2><p>1</p><h2><a href="#one"><span id="two"></span>Two</a></h2><p>2</p><p><a href="#two">to two</a></p>' }, [['One', 'a.xhtml#one'], ['Two', 'a.xhtml#two']])
    const { now } = change(book, (draft, [, two]) => draft.renameChapter(two, 'Zwei'))
    expect(shape(now)).toEqual(['One: One 1', 'Zwei: Zwei 2 to two'])
    expect([link(now, 'to two'), link(now, 'Zwei')]).toEqual(['Zwei', 'One'])
  })
  it('new HTML inside a block keeps the ids that something leads to', () => {
    const book = made({ 'a.xhtml': '<h1>A</h1><p>x</p>', 'b.xhtml': '<p>y</p><h1>B</h1><p>old <i id="n">note</i></p><p><a href="#n">to n</a></p>' }, [['A', 'a.xhtml'], ['B', 'b.xhtml']])
    const { now } = change(book, (draft) => draft.setInnerHtml(block(book, 'old note'), 'new'))
    expect(now.text(now.targetOf('OEBPS/b.xhtml#n')!)).toBe('new')
  })

  const ABOVE: [string, string][] = [
    ['an anchor in the wrapper', '<div class="chapter"><a id="ID"></a><h2>TITLE</h2><p>TEXT</p></div>'],
    ['an empty paragraph', '<p><a id="ID"></a></p><h2>TITLE</h2><p>TEXT</p>'],
    ['the wrapper itself', '<div id="ID"><h2>TITLE</h2><p>TEXT</p></div>'],
    ['an anchor beside it', '<span id="ID"></span><h2>TITLE</h2><p>TEXT</p>'],
  ]
  it.each(ABOVE)('links follow a chapter whose id stands above it: %s', (_, pattern) => {
    const part = (id: string, title: string, text: string) => pattern.replace('ID', id).replace('TITLE', title).replace('TEXT', text)
    const to = '<a href="a.xhtml#one">l1</a></p><p><a href="a.xhtml#two">l2</a>'
    const book = made({ 'a.xhtml': part('one', 'One', 'see <a href="#one">top</a>') + part('two', 'Two', '2'), 'b.xhtml': `<h2>Three</h2><p>${to}</p>` }, [['One', 'a.xhtml#one'], ['Two', 'a.xhtml#two'], ['Three', 'b.xhtml']])
    const changes: ((draft: Draft, chapters: readonly Chapter[]) => void)[] = [
      (draft, [one, , three]) => draft.moveChapter(one, { after: three }),
      (draft, [one, two]) => draft.moveChapter(one, { after: two }),
      (draft, [, two, three]) => draft.moveChapter(two, { after: three }),
      (draft, [one]) => draft.addChapter({ title: 'New', content: { text: 'n' } }, { before: one }),
    ]
    for (const what of changes) {
      const { now, problems } = change(book, what)
      expect([link(now, 'l1'), link(now, 'l2'), link(now, 'top'), problems]).toEqual(['One', 'Two', 'One', []])
    }
    const { now, problems } = change(book, (draft, [one]) => draft.removeChapter(one))
    expect([link(now, 'l1'), link(now, 'l2')]).toEqual(['no link', 'Two'])
    expect(problems).toHaveLength(1)
  })
  it('links follow a chapter whose id stands at the end of the file before', () => {
    const book = made({ 'a.xhtml': '<h2>One</h2><p>1</p><p><a id="two"></a></p>', 'b.xhtml': '<p></p><h2 id="h">Two</h2><p>2</p>', 'c.xhtml': '<h2>Three</h2><p><a href="a.xhtml#two">l2</a></p>' }, [['One', 'a.xhtml'], ['Two', 'b.xhtml#h'], ['Three', 'c.xhtml']])
    expect(link(book, 'l2')).toBe('Two')
    expect(link(change(book, (draft, [one, , three]) => draft.moveChapter(one, { after: three })).now, 'l2')).toBe('Two')
    expect(link(change(book, (draft, [, two, three]) => draft.moveChapter(two, { after: three })).now, 'l2')).toBe('Two')
    expect(link(change(book, (draft, [one]) => draft.removeChapter(one)).now, 'l2')).toBe('Two')
    expect(link(change(book, (draft, [, two]) => draft.removeChapter(two)).now, 'l2')).toBe('no link')
  })
  it('a link to a file whose first chapter is gone leads nowhere, not to the next', () => {
    const book = made({ 'a.xhtml': '<h2>One</h2><p>1</p><h2 id="two">Two</h2><p>2</p>', 'c.xhtml': '<h2>Three</h2><p><a href="a.xhtml">l1</a></p>' }, [['One', 'a.xhtml'], ['Two', 'a.xhtml#two'], ['Three', 'c.xhtml']])
    const { now, problems } = change(book, (draft, [one]) => draft.removeChapter(one))
    expect([link(now, 'l1'), problems.length]).toEqual(['no link', 1])
    expect(shape(now)).toEqual(['Two: Two 2', 'Three: Three l1'])
  })
  it('new text in place of a part is in the part, not in the last chapter below it', () => {
    const book = made({ 'a.xhtml': '<h1 id="part">Part</h1><h2 id="c1">C1</h2><p>1</p><h2 id="c2">C2</h2><p>2</p><h1 id="end">End</h1>' }, [['Part', 'a.xhtml#part'], ['C1', 'a.xhtml#c1'], ['C2', 'a.xhtml#c2'], ['End', 'a.xhtml#end']])
    const { now } = change(book, (draft, [part, , c2]) => draft.replace({ start: part.own.start, end: c2.own.end }, { text: 'All of it.' }))
    expect(shape(now)).toEqual(['Part: All of it.', 'C1: ', 'C2: ', 'End: End'])
  })
  it('a page that comes twice in the reading order is no obstacle', () => {
    const book = made({ 'a.xhtml': '<h1>A</h1><p>a</p>', 'b.xhtml': '<h1>B</h1><p>b</p>', 'c.xhtml': '<h1>C</h1><p>c</p>' }, [['A', 'a.xhtml'], ['B', 'b.xhtml'], ['C', 'c.xhtml']], { spine: ['a.xhtml', 'b.xhtml', 'a.xhtml', 'c.xhtml'] })
    expect(shape(change(book, (draft, [, b]) => draft.renameChapter(b, 'Bee')).now)).toEqual(['A: A a', 'Bee: Bee b', 'C: C c'])
    const all = change(book, (draft) => book.leafBlocks(book.span).forEach((one) => draft.setInnerHtml(one as TextBlock, `${book.text(one)}!`)))
    expect(shape(all.now)).toEqual(['A: A! a!', 'B: B! b!', 'C: C! c!'])
  })
  it('what is put behind a picture is not in its caption', () => {
    const book = made({ 'a.xhtml': '<figure><img src="i.png" alt=""/><figcaption>Cap</figcaption></figure><p>x</p>' }, [['A', 'a.xhtml']], { files: { 'i.png': 'x' } })
    const [figure] = book.blocks(book.span)
    for (const place of [figure, block(book, 'Cap')]) expect(body(change(book, (draft) => draft.insert({ text: 'N' }, { after: place })).now, 'a.xhtml')).toContain('Cap</figcaption></figure><p>N</p><p>x</p>')
  })
  it('an id that the page has gets another name in what is put in', () => {
    const book = made({ 'a.xhtml': '<p id="p">a <a href="#p">old</a></p><p>b</p>' }, [['A', 'a.xhtml']])
    const { now } = change(book, (draft) => {
      draft.insert({ html: '<p id="p">N <a href="#p">new</a></p>' }, { after: block(book, 'b') })
      draft.setInnerHtml(block(book, 'b'), '<i id="p">c</i>')
    })
    const ids = [...body(now, 'a.xhtml').matchAll(/ id="([^"]*)"/g)].map(([, id]) => id)
    expect([ids.length, new Set(ids).size]).toEqual([3, 3])
  })
  it('what is left without a contents list has the name of the book', () => {
    const book = made({ 'a.xhtml': '<p>For you.</p><h1 id="s">Story</h1><p>x</p>' }, [['Story', 'a.xhtml#s']])
    expect(shape(change(book, (draft, [, story]) => draft.removeChapter(story)).now)).toEqual(['Book: For you.'])
  })
  it('a title may have any signs, also where a page has no head', () => {
    const title = "Win $' and $& and $`"
    const book = made({ 'a.xhtml': `<html ${X}><body><p>x</p></body></html>` }, [[title.replace('&', '&amp;'), 'a.xhtml']])
    expect(change(book, () => {}, { css: 'p{}' }).now.epub.source('OEBPS/a.xhtml')).toContain("<title>Win $' and $&amp; and $`</title>")
  })
  it('a file that a page has in a style, or for large screens, stays when a chapter goes', () => {
    const files = { 'one.png': 'a', 'two.png': 'b', 'three.woff': 'c' }
    const book = made({ 'a.xhtml': `<html ${X}><head><title>a</title><style>@font-face{src:url(three.woff)}</style></head><body><p style="background:url(one.png)">a</p><img srcset="two.png 2x" src="four.png" alt=""/></body></html>`, 'b.xhtml': '<p><img src="one.png" alt=""/><img src="two.png" alt=""/><a href="three.woff">f</a></p>' }, [['A', 'a.xhtml'], ['B', 'b.xhtml']], { files })
    const { now } = change(book, (draft, [, b]) => draft.removeChapter(b))
    for (const name of Object.keys(files)) expect(now.file(`OEBPS/${name}`), name).toBeDefined()
  })
  it('a term keeps its element', () => {
    const book = made({ 'a.xhtml': '<dl><dt>T</dt><dd>D</dd></dl>' }, [['A', 'a.xhtml']])
    expect(body(change(book, (draft) => draft.replace(block(book, 'T'), { text: 'N\n\nM' })).now, 'a.xhtml')).toBe('<dl><dt>N<br/>M</dt><dd>D</dd></dl>')
    expect(body(change(book, (draft) => draft.insert({ text: 'N' }, { after: block(book, 'D') })).now, 'a.xhtml')).toBe('<dl><dt>T</dt><dd>D<p>N</p></dd></dl>')
  })
  it('a chapter that one draft gave is none of another', () => {
    const book = made({ 'a.xhtml': '<p>x</p>' }, [['A', 'a.xhtml']])
    const [one, two] = [editBook(book), editBook(book)]
    const added = one.addChapter({ title: 'N', content: { text: '' } })
    two.addChapter({ title: 'M', content: { text: '' } })
    expect(() => two.renameChapter(added, 'X')).toThrow('was not added to this draft')
  })
  it('who is put with the authors is one', () => {
    const book = made({ 'a.xhtml': '<p>x</p>' }, [['A', 'a.xhtml']])
    const { now } = change(book, (draft) => draft.metadata.authors.push({ name: 'Ann', role: 'ill' }))
    expect(now.metadata).toMatchObject({ authors: [{ name: 'Ann' }], contributors: [] })
  })
  it('what was put in goes with the span around it, also over a border between files', () => {
    const book = made({ 'a.xhtml': '<h2>One</h2><p>a1</p><p>a2</p><p>a3</p><p>a4</p>', 'b.xhtml': '<p>b0</p><p>b1</p><p>b2</p><p>b3</p><h2 id="t">Two</h2>' }, [['One', 'a.xhtml'], ['Two', 'b.xhtml#t']])
    for (const last of ['b0', 'b1', 'b2']) {
      const { now } = change(book, (draft) => {
        draft.insert({ text: 'GONE' }, { before: block(book, 'a4') })
        draft.replace({ start: block(book, 'a2').start, end: block(book, last).end }, { text: 'NEW' })
      })
      expect(now.text(now.span), last).not.toContain('GONE')
    }
  })
  it('a list that is removed is gone, and links to it stay on the page', () => {
    const book = made({ 'a.xhtml': '<p>x</p><ul><li>1</li><li id="i">2</li></ul><p>y</p>', 'b.xhtml': '<p><a href="a.xhtml#i">l</a></p>' }, [['A', 'a.xhtml'], ['B', 'b.xhtml']])
    expect(body(change(book, (draft) => draft.remove(book.blocks(book.span)[1])).now, 'a.xhtml')).toBe('<p>x</p><div id="i"></div><p>y</p>')
  })
  it('the first cell of a table in a table can be changed by itself', () => {
    const book = made({ 'a.xhtml': '<table><tr><td>a</td><td><table><tr><td>in1</td><td>in2</td></tr></table></td><td>c</td></tr></table>' }, [['A', 'a.xhtml']])
    const { now, problems } = change(book, (draft) => book.leafBlocks(book.span).forEach((one) => draft.setInnerHtml(one as TextBlock, book.text(one).toUpperCase())))
    expect([now.text(now.span).split(/\s+/), problems]).toEqual([['A', 'IN1', 'IN2', 'C'], []])
  })
  it('a link leads to the text behind a table in a cell', () => {
    const book = made({ 'a.xhtml': '<table><tr><td id="h"><p id="p">hp</p><table><tr><td>in</td></tr></table><p id="t">tail</p></td></tr></table>' }, [['A', 'a.xhtml']])
    expect(['p', 't', 'h'].map((id) => book.text(book.targetOf(`OEBPS/a.xhtml#${id}`)!).replace(/\s+/g, ' '))).toEqual(['hp', 'tail', 'hp in tail'])
  })
  it('the id of a wrapper that goes on behind what is replaced stands once', () => {
    const book = made({ 'a.xhtml': '<div class="part" id="p1"><h1>Part</h1><p>intro</p><div id="c1"><h2>C1</h2><p>1</p></div><div id="c2"><h2>C2</h2><p>2</p></div></div><h1 id="e">End</h1>' }, [['Part', 'a.xhtml#p1'], ['C1', 'a.xhtml#c1'], ['C2', 'a.xhtml#c2'], ['End', 'a.xhtml#e']])
    const { now } = change(book, (draft, [part, , c2]) => draft.replace({ start: part.own.start, end: c2.own.end }, { text: 'All new.' }))
    const ids = [...body(now, 'a.xhtml').matchAll(/ id="([^"]*)"/g)].map(([, id]) => id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(shape(now)[0]).toBe('Part: All new.')
  })
  it('a page stays XML when a chapter begins in the middle of a list that is replaced', () => {
    const book = made({ 'a.xhtml': '<h2 id="c1">One</h2><p>1</p><ol><li><p>p1</p><p id="c2">Two starts</p><p>p3</p></li><li>q</li></ol><h2 id="c3">Three</h2><p>3</p>', 'b.xhtml': '<h2>Four</h2><p>4</p>' }, [['One', 'a.xhtml#c1'], ['Two', 'a.xhtml#c2'], ['Three', 'a.xhtml#c3'], ['Four', 'b.xhtml']])
    const list = book.blocks(book.span)[2]
    const changes: ((draft: Draft, chapters: readonly Chapter[]) => void)[] = [
      (draft, [, two]) => draft.addChapter({ title: 'N', content: { text: 'n' } }, { before: two }),
      (draft, [, two, , four]) => draft.moveChapter(four, { before: two }),
      (draft, [, two, , four]) => draft.moveChapter(two, { after: four }),
      (draft, [, two]) => draft.removeChapter(two),
    ]
    changes.forEach((what, i) => {
      const { now, problems } = change(book, (draft, chapters) => {
        draft.replace(list, { text: 'S' })
        what(draft, chapters)
      })
      for (const { href } of now.epub.documents) expect(isWellFormed(now.epub.source(href)!, false), `${i}`).toBe(true)
      expect(now.text(now.span).match(/S(?=\n|$)/g), `${i}`).toHaveLength(1)
      expect(problems.filter(({ severity }) => severity === 'repaired'), `${i}`).toEqual([])
    })
  })
  it('names of a vocabulary that the book declares, and of Apple, are properties', () => {
    const { bytes } = writeEpub({ metadata: { title: 'T', other: { 'ibooks:specified-fonts': ['true'] } }, chapters: [{ title: 'A', content: { text: 'a' } }] })
    const opf = (book: Book) => book.epub.source(book.epub.path)!
    expect(opf(openBook(bytes))).toMatch(/prefix="ibooks: http[^]*<meta property="ibooks:specified-fonts">true</)
    const { now } = change(openBook(bytes), (draft) => { draft.metadata.other['ibooks:binding'] = ['false'] })
    expect(opf(now)).toContain('<meta property="ibooks:binding">false<')
    expect(opf(now).match(/ibooks: http/g)).toHaveLength(1)
  })
  it('a change of every block takes no longer the more there are', () => {
    const book = openBook(new Uint8Array(readFileSync('test/fixtures/war-and-peace.epub')))
    const blocks = book.leafBlocks(book.span).filter((one): one is TextBlock => 'inlines' in one)
    const draft = editBook(book)
    const start = performance.now()
    for (const one of blocks) draft.setInnerHtml(one, 'x')
    expect(performance.now() - start).toBeLessThan(600)
  })
})

describe('reading', () => {
  const X = 'xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"'
  const made = (pages: Record<string, string>, { nav = '', aside = [] as string[] } = {}) =>
    openBook(
      makeZip({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>Book</dc:title><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>${Object.keys(pages).map((name, i) => `<item id="i${i}" href="${name}" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${Object.keys(pages).map((name, i) => `<itemref idref="i${i}"${aside.includes(name) ? ' linear="no"' : ''}/>`).join('')}</spine></package>`,
        'OEBPS/nav.xhtml': `<html ${X}><head><title>n</title></head><body>${nav}</body></html>`,
        ...Object.fromEntries(Object.entries(pages).map(([name, body]) => [`OEBPS/${name}`, `<html ${X}><head><title>${name}</title></head><body>${body}</body></html>`])),
      }),
    )
  const li = (href: string, title: string, children = ''): string => `<li><a href="${href}">${title}</a>${children && `<ol>${children}</ol>`}</li>`
  const toc = (items: string) => `<nav epub:type="toc"><ol>${items}</ol></nav>`
  const quick = (run: () => unknown, ms: number) => {
    const start = performance.now()
    run()
    expect(performance.now() - start).toBeLessThan(ms)
  }

  it('search is right where one letter grows and another goes', () => {
    const book = made({ 'a.xhtml': '<p>Er sag\u00adte … und ging nach Hau\u00adse.</p><p>½ cup of sug\u00adar</p><p>İ\u00adx ging</p>' })
    for (const [words, count] of [['ging', 2], ['nach', 1], ['cup', 1], ['sagte', 1]] as const) {
      const hits = book.search(words)
      expect(hits).toHaveLength(count)
      for (const hit of hits) expect([hit.text.replace(/\u00ad/g, ''), book.text(hit).replace(/\u00ad/g, '')]).toEqual([words, words])
    }
  })
  it('a page put aside in the middle of a part is of the part', () => {
    const page = (name: string) => `<h1 id="h">${name}</h1><p>${name} text.</p>`
    const book = made({ '1.xhtml': page('One'), 'n.xhtml': '<p>note</p>', '2.xhtml': page('Two'), '3.xhtml': page('Three') }, { aside: ['n.xhtml'], nav: toc(li('1.xhtml', 'Part', li('1.xhtml#h', 'One') + li('2.xhtml', 'Two')) + li('3.xhtml', 'End')) })
    expect(book.chapters.map(({ title, path, depth }) => `${depth} ${title}: ${path}`)).toEqual(['0 Part: Part', '1 One: Part,One', '1 : Part', '1 Two: Part,Two', '0 End: End'])
    expect(book.text(book.chapters[0].whole)).toContain('Two text.')
  })
  it('each page before the first entry is by itself, with its own role', () => {
    const book = made({ 'c.xhtml': '<section epub:type="cover"><p>C</p></section>', 'p.xhtml': '<section epub:type="prologue"><h2>Prologue</h2><p>A storm.</p></section>', '1.xhtml': '<h2>One</h2><p>text</p>' }, { nav: toc(li('1.xhtml', 'One')) })
    expect(book.chapters.map(({ title, role }) => [title, role])).toEqual([['', 'cover'], ['', 'prologue'], ['One', undefined]])
  })
  it('text above the first heading of a file is none of the cover before it', () => {
    const book = made({ 'c.xhtml': '<section epub:type="cover"><p>C</p></section>', '1.xhtml': '<p>It was the best of times.</p><h2 id="one">One</h2><p>1</p>' }, { nav: toc(li('1.xhtml#one', 'One')) })
    expect(book.chapters.map(({ title, role, own }) => [title, role, book.text(own).replace(/\s+/g, ' ')])).toEqual([['', 'cover', 'C'], ['', undefined, 'It was the best of times.'], ['One', undefined, 'One 1']])
  })
  it('lists and quotations that stand deep in each other take their time once', () => {
    for (const part of ['<ul><li>x', '<blockquote><p>a</p>']) quick(() => made({ 'a.xhtml': part.repeat(20_000) }).leafBlocks({ start: 'a10-10-10', end: 'a11-10-10' } as Span), 1500)
  })
  it('many dead links into two long pages take their time once', () => {
    const long = (id: string) => `<p id="${id}">x</p>${'<p>some words in a paragraph that is like any other one.</p>'.repeat(5000)}`
    const book = made({ 'a.xhtml': long('a'), 'b.xhtml': long('b'), 'i.xhtml': `<p>${Array.from({ length: 2000 }, (_, i) => `<a href="${i % 2 ? 'a' : 'b'}.xhtml#m${i}">${i}</a> `).join('')}</p>` })
    quick(() => expect(book.check()).toMatchObject([{ code: 'markup', message: expect.stringContaining('2000 link(s)') }]), 1500)
  })
  it('printed pages whose ids are not there are told, and count for nothing', () => {
    const book = made({ 'a.xhtml': '<p id="p1">a</p><p id="p2">b</p>', 'b.xhtml': '<p>c</p><p>d</p>' }, { nav: `${toc(li('a.xhtml', 'A'))}<nav epub:type="page-list"><ol>${li('a.xhtml#p1', '1')}${li('a.xhtml#p2', '2')}${li('b.xhtml#p3', '3')}${li('b.xhtml#p4', '4')}</ol></nav>` })
    expect(book.leafBlocks(book.span).map(({ start }) => book.printedPageAt(start))).toEqual(['1', '2', '2', '2'])
    expect(book.check()).toMatchObject([{ code: 'contents', message: expect.stringContaining('2 entry(s) of the list of printed pages') }])
  })
  it('bookmarks that have moved a little are found without a look at the whole book', () => {
    const book = openBook(new Uint8Array(readFileSync('test/fixtures/war-and-peace.epub')))
    const blocks = book.leafBlocks(book.span).filter((one): one is TextBlock => 'inlines' in one && book.text(one).length > 300)
    const marks = blocks.filter((_, i) => i % 50 === 0).slice(0, 40).map((block) => spanIn(block, 100, 160))
    const moved = marks.map((span) => ({ ...book.bookmark(span), hint: book.bookmark({ start: span.start, end: span.end }).hint!.replace(/\d+$/, '3105') }))
    quick(() => expect(moved.map((one) => book.locate(one))).toEqual(marks), 2500)
  })
  it('the inside of every cell of a long table comes quickly', () => {
    const book = made({ 'a.xhtml': `<table>${'<tr><td>a <i>b</i></td><td>c</td></tr>'.repeat(10_000)}</table>` })
    const blocks = book.leafBlocks(book.span) as TextBlock[]
    quick(() => expect(blocks.map((block) => book.epub.innerHtml(block)).filter((html) => html === 'a <i>b</i>')).toHaveLength(10_000), 1500)
  })
})

describe('making books', () => {
  const again = (book: NewBook) => {
    const { bytes, problems } = writeEpub(book)
    return { book: openBook(bytes), problems }
  }
  const page = (html: string, more: Partial<NewBook> = {}) => {
    const { book, problems } = again({ metadata: { title: 'T' }, chapters: [{ title: '', content: { html } }], ...more })
    return { source: book.epub.source('text/chapter-1.xhtml')!, problems }
  }
  const part = (n: number) => `The story of part ${n} goes on for a while here, with words enough to be a chapter.\n\nAnd more of it follows.\n\n`

  it('a chapter in the list is one in the book, also with a # before it', () => {
    const text = `### The Arrival\n\n${part(1)}Chapter 2\n\n${part(2)}Chapter 3\n\n${part(3)}`
    const titles = findChapters(text).map(({ title }) => title)
    expect(titles).toEqual(['The Arrival', 'Chapter 2', 'Chapter 3'])
    expect(bookFromText(text).chapters.map(({ title }) => title)).toEqual(titles)
    const files = [1, 2, 3].map((n) => ({ name: `${n}.txt`, text: `${n === 1 ? '# ' : ''}Chapter ${n}\n\n${part(n)}` }))
    expect(bookFromText(files).chapters).toHaveLength(3)
  })
  it('many chapters of a text take their time once', () => {
    const text = Array.from({ length: 20_000 }, (_, i) => `Chapter ${i + 1}\n\nSome text here.\n\n`).join('')
    const chapters = findChapters(text)
    const start = performance.now()
    expect(bookFromText(text, { chapters }).chapters).toHaveLength(20_000)
    expect(performance.now() - start).toBeLessThan(1500)
  })
  it('chapters are taken from a book whose ids look like those that are made', () => {
    const book = again({ metadata: { title: 'A' }, chapters: [{ title: 'One', content: { html: '<p id="chapter-1">a</p><p>b</p><p>the list</p>' } }, { title: 'Two', content: { html: '<p><a href="#chapter-1">back</a></p>' } }] }).book
    const now = again({ metadata: { title: 'B' }, ...takeChapters(book) }).book
    const [link] = now.leafBlocks(now.span).flatMap((block) => ('inlines' in block ? block.inlines : [])).filter(({ href }) => href)
    expect(now.text(now.targetOf(link.href!)!)).toBe('a')
  })
  it('a link to a page in the middle of a chapter still leads there', () => {
    const book = openBook(
      makeZip({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': '<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="n" href="n.xhtml" properties="nav" media-type="application/xhtml+xml"/><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
        'OEBPS/n.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="a.xhtml">One</a></li></ol></nav></body></html>',
        'OEBPS/a.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><h1>One</h1><p><a href="b.xhtml">list</a></p></body></html>',
        'OEBPS/b.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><ul><li>The list</li></ul></body></html>',
      }),
    )
    const now = again({ metadata: { title: 'B' }, ...takeChapters(book) }).book
    const [link] = now.leafBlocks(now.span).flatMap((block) => ('inlines' in block ? block.inlines : [])).filter(({ href }) => href)
    expect(now.text(now.targetOf(link.href!)!)).toBe('The list')
  })
  it('links back to a page in the middle of a chapter lead there too', () => {
    const files = { 'a.xhtml': '<h1>One</h1><p><a href="b.xhtml">on</a></p>', 'b.xhtml': '<ul><li>The list</li></ul>', 'd.xhtml': '<h1>Two</h1><p><a href="b.xhtml">back</a></p>' }
    const book = openBook(
      makeZip({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="n" href="n.xhtml" properties="nav" media-type="application/xhtml+xml"/>${Object.keys(files).map((name) => `<item id="${name[0]}" href="${name}" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${Object.keys(files).map((name) => `<itemref idref="${name[0]}"/>`).join('')}</spine></package>`,
        'OEBPS/n.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol><li><a href="a.xhtml">One</a></li><li><a href="d.xhtml">Two</a></li></ol></nav></body></html>',
        ...Object.fromEntries(Object.entries(files).map(([name, inside]) => [`OEBPS/${name}`, `<html xmlns="http://www.w3.org/1999/xhtml"><body>${inside}</body></html>`])),
      }),
    )
    const { book: now, problems } = again({ metadata: { title: 'B' }, ...takeChapters(book) })
    const links = now.leafBlocks(now.span).flatMap((block) => ('inlines' in block ? block.inlines : [])).flatMap(({ href }) => (href ? [now.text(now.targetOf(href)!)] : []))
    expect([links, problems]).toEqual([['The list', 'The list'], []])
  })
  it('words in tags and scripts that look like a drawing stay as they are', () => {
    expect(page('<p title="&lt;svg here>">text</p><p title="<svg here>">more</p>').source).not.toContain('2000/svg')
    expect(page('<script>if (a<svg && b>c) {}</script>').source).not.toContain('2000/svg')
  })
  it('one line with a # above a text is its title', () => {
    expect(bookFromText('# Only\n\nSome text.\n')).toMatchObject({ metadata: { title: 'Only' }, chapters: [{ title: '' }] })
    expect(bookFromText(`# My Book\n\n${part(1)}Chapter 1\n\n${part(2)}Chapter 2\n\n${part(3)}`)).toMatchObject({ metadata: { title: 'My Book' }, chapters: [{ title: '' }, { title: 'Chapter 1' }, { title: 'Chapter 2' }] })
  })
  it('drawings and formulas as on the web are drawings and formulas', () => {
    const { source, problems } = page('<svg viewBox="0 0 1 1"><circle r="1"/><use xlink:href="#a"/></svg><p>x <math><mi>x</mi></math></p>')
    expect(source).toContain('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox')
    expect(source).toContain('<math xmlns="http://www.w3.org/1998/Math/MathML"')
    expect(problems).toEqual([])
  })
  it('addresses in styles and for large screens count from the top of the book too', () => {
    const files = ['a b.png', 'b.png', 'c.css'].map((href) => ({ href, bytes: new TextEncoder().encode('p{}') }))
    const { source, problems } = page('<style>@import "c.css"; p { background: url( \'b.png\' ) }</style><p style="background:url(b.png)">x</p><img srcset="b.png 1x, a%20b.png 2x" src="b.png" alt=""/>', { files })
    for (const part of ['@import "../c.css"', "url( '../b.png' )", 'style="background:url(../b.png)"', 'srcset="../b.png 1x, ../a%20b.png 2x"', 'src="../b.png"']) expect(source).toContain(part)
    expect(problems).toEqual([])
  })
  it('links find ids that are written in another way', () => {
    const { book, problems } = again({ metadata: { title: 'T' }, chapters: [{ title: 'A', content: { html: '<p><a href="#%C3%A9">x</a></p><p><a href="#a%20b">y</a></p>' } }, { title: 'B', content: { html: '<p id="é">e</p><p id="a b">s</p>' } }] })
    const links = book.leafBlocks(book.span).flatMap((block) => ('inlines' in block ? block.inlines : [])).flatMap(({ href }) => (href ? [book.text(book.targetOf(href)!)] : []))
    expect([links, problems]).toEqual([['e', 's'], []])
    expect(book.epub.source('text/chapter-1.xhtml')).toContain('#a%20b"')
  })
  it('a picture on the web is told, since a reader may not load it', () => {
    expect(page('<img src="https://e.com/a.png" alt=""/>').problems).toMatchObject([{ code: 'file_lost', severity: 'lost', href: 'https://e.com/a.png' }])
  })
  it('names of metadata that are no property are written as names', () => {
    const other = { 'calibre:title_sort': ['T'], 'Sigil version': ['1'], 'schema:accessMode': ['textual'] }
    const { book } = again({ metadata: { title: 'T', other }, chapters: [{ title: 'A', content: { text: 'a' } }] })
    const opf = book.epub.source(book.epub.path)!
    expect(opf).toContain('<meta name="calibre:title_sort" content="T"/>')
    expect(opf).toContain('<meta name="Sigil version" content="1"/>')
    expect(opf).toContain('<meta property="schema:accessMode">textual</meta>')
    expect(book.metadata.other).toEqual(other)
    expect(() => again({ metadata: { title: 'T', other: { 'dcterms:modified': ['2020'] } }, chapters: [{ title: 'A', content: { text: 'a' } }] })).toThrow('set metadata.modified')
  })
  it('a role is one word, and a title of blanks is none', () => {
    const chapter = { title: '', content: { text: 'a' } }
    expect(() => again({ metadata: { title: 'T' }, chapters: [{ ...chapter, role: 'a b"<' }] })).toThrow('one word')
    expect(again({ metadata: { title: 'T' }, chapters: [{ ...chapter, role: 'constructor' }] }).book.epub.source('text/chapter-1.xhtml')).toContain('epub:type="constructor"')
    expect(page('x', { chapters: [{ title: '  ', content: { text: 'a' } }] }).source).not.toContain('<h1>')
  })
  it('UTF-16 without a mark is read', () => {
    for (const isLittle of [true, false]) for (const text of ['Chapter 1\n\n日本語 and “he”.\n', '第一章\n\n' + '\u3000一天，他一个人走了。\n'.repeat(40)]) {
      const bytes = new Uint8Array(text.length * 2)
      for (let i = 0; i < text.length; i++) new DataView(bytes.buffer).setUint16(i * 2, text.charCodeAt(i), isLittle)
      expect(decodeText(bytes)).toEqual({ text, problems: [] })
    }
  })
  it('a Kindle file without a contents list has all headings of its pages', () => {
    const body = (names: string[]) => `<html><head><title>t</title></head><body>${names.map((name) => `<h1>${name}</h1><p>${'Words of it. '.repeat(30)}</p>`).join('')}</body></html>`
    const book = openKindle(newBook([body(['One', 'Two', 'Three']), body(['Four', 'Five'])]))
    expect(book.chapters.map(({ title }) => title)).toEqual(['One', 'Two', 'Three', 'Four', 'Five'])
    expect(openBook(writeEpub(editBook(book)).bytes).chapters.map(({ title }) => title)).toEqual(['One', 'Two', 'Three', 'Four', 'Five'])
  })
})

describe('what was known and left', () => {
  it('a bookmark has the pictures at its ends, and is found by a picture alone', () => {
    const book = bookOf('<p>One before.</p><figure><img src="a.png" alt=""/></figure><p><img src="b.png" alt=""/></p><hr/><p>Two behind.</p><figure><img src="c.png" alt=""/><figcaption>Cap</figcaption></figure><p>End.</p>')
    const again = bookOf('<p>Quite new, and in front.</p><p>One  before.</p><figure><img src="a.png" alt=""/></figure><p><img src="b.png" alt=""/></p><hr/><p>Two behind.</p><figure><img src="c.png" alt=""/><figcaption>Cap</figcaption></figure><p>End.</p>')
    const [a, b] = [book, again].map((one) => one.leafBlocks(one.span))
    for (let i = 0; i < a.length; i++) {
      for (let k = i; k < a.length; k++) {
        const mark = JSON.parse(JSON.stringify(book.bookmark({ start: a[i].start, end: a[k].end }))) as Bookmark
        expect(book.locate(mark), `${i} to ${k}`).toEqual({ start: a[i].start, end: a[k].end })
        expect(again.locate(mark), `${i} to ${k} in another edition`).toEqual({ start: b[i + 1].start, end: b[k + 1].end })
      }
    }
  })
  it('a picture alone in its file, and one at the end of a file with words in the next, are found by that alone', () => {
    const files = { 'c.xhtml': '<img src="c.png" alt=""/>', 'a.xhtml': '<p>One is here.</p><hr/>', 'b.xhtml': '<img src="b.png" alt=""/><p>Two is here.</p>' }
    const open = (pages: Record<string, string>) =>
      openBook(
        makeZip({
          mimetype: 'application/epub+zip',
          'META-INF/container.xml': CONTAINER_XML,
          'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language></metadata><manifest>${Object.keys(pages).map((name) => `<item id="${name[0]}" href="${name}" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${Object.keys(pages).map((name) => `<itemref idref="${name[0]}"/>`).join('')}</spine></package>`,
          ...Object.fromEntries(Object.entries(pages).map(([name, body]) => [`OEBPS/${name}`, `<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`])),
        }),
      )
    const [book, other] = [open(files), open({ 'x.xhtml': '<p>Quite new.</p>', ...files })]
    const [a, b] = [book, other].map((one) => one.leafBlocks(one.span))
    for (let i = 0; i < a.length; i++) {
      for (let k = i; k < a.length; k++) {
        const { hint: _, ...words } = book.bookmark({ start: a[i].start, end: a[k].end })
        expect(other.locate(words), `${i} to ${k}`).toEqual({ start: b[i + 1].start, end: b[k + 1].end })
      }
    }
  })
  it('a bookmark whose picture is gone still has its words', () => {
    const book = bookOf('<p>One before.</p><figure><img src="a.png" alt=""/></figure><p>Two behind.</p>')
    const without = bookOf('<p>One before.</p><p>Two behind.</p>')
    const [first, picture] = book.leafBlocks(book.span)
    expect(without.text(without.locate(book.bookmark({ start: first.start, end: picture.end }))!)).toBe('One before.')
    const point = without.locate(book.bookmark(picture))!
    expect(point.start).toBe(point.end)
  })
  it('parts without a title stay by themselves when others move, come, and go, however often', () => {
    const chapters = ['One', '', '', 'Two', '', 'Three', ''].map((title, i) => ({ title, content: { text: `text ${i}.` } }))
    const shape = (book: Book) => book.chapters.map(({ title, own }) => `${title}:${book.text(own).match(/\d/g)?.join('') ?? ''}`)
    const next = (book: Book, what: (draft: Draft, chapters: readonly Chapter[]) => void) => {
      const draft = editBook(book)
      what(draft, book.chapters)
      return openBook(writeEpub(draft).bytes)
    }
    let book = openBook(writeEpub({ metadata: { title: 'T' }, chapters }).bytes)
    expect(shape(book)).toEqual(['One:0', ':1', ':2', 'Two:3', ':4', 'Three:5', ':6'])
    expect(book.metadata.other).toEqual({})
    book = next(book, (draft, [one, , , two]) => draft.moveChapter(two, { before: one }))
    expect(shape(book)).toEqual(['Two:3', 'One:0', ':1', ':2', ':4', 'Three:5', ':6'])
    book = next(book, (draft, all) => draft.removeChapter(all[3]))
    expect(shape(book)).toEqual(['Two:3', 'One:0', ':1', ':4', 'Three:5', ':6'])
    // a title that is taken away joins two chapters, as ever
    book = next(book, (draft, all) => draft.renameChapter(all[4], ''))
    expect(shape(book)).toEqual(['Two:3', 'One:0', ':1', ':45', ':6'])
    book = next(book, (draft, all) => draft.metadata.title = `${all.length}`)
    expect(shape(book)).toEqual(['Two:3', 'One:0', ':1', ':45', ':6'])
  })
  it('what a book gives away cannot be changed, but a copy can', () => {
    const book = bookOf('<p>One <i>two</i>.</p><ul><li><p>a</p></li></ul><table><tr><td>c</td></tr></table>')
    const [first, list] = book.blocks(book.span)
    const [chapter] = book.chapters
    const given: Record<string, unknown> = { first, list, inlines: (first as TextBlock).inlines, inline: (first as TextBlock).inlines[0], leaf: book.leafBlocks(book.span)[0], at: book.blockAt(book.span.start), chapter, own: chapter.own, whole: chapter.whole, path: chapter.path, chapters: book.chapters, document: book.epub.documents[0], files: book.epub.files, file: book.epub.files[0], metadata: book.metadata, problems: book.check() }
    for (const [name, one] of Object.entries(given)) expect(Object.isFrozen(one), name).toBe(true)
    if (list.kind !== 'list') throw new Error()
    expect(Object.isFrozen(list.items[0].blocks[0])).toBe(true)
    expect(() => { (first as { kind: string }).kind = 'x' }).toThrow(TypeError)
    const copy = structuredClone(first) as { kind: string }
    copy.kind = 'x'
    expect(book.blocks(book.span)[0].kind).toBe('paragraph')
  })
  it('a line of --- at the edge of a chapter stays', () => {
    const text = 'One\n\na\n\n---\n\nb\n---\nc\n\nTwo\n---\n\nd'
    const lines = text.split('\n')
    for (let line = 2; line <= lines.length; line++) {
      const { chapters } = bookFromText(text, { chapters: [{ title: 'One', line: 1 }, { title: 'New', line, headingLines: 0 }] })
      const { bytes } = writeEpub({ metadata: { title: 'T' }, chapters })
      const book = openBook(bytes)
      const rules = book.leafBlocks(book.span).filter((block) => block.kind === 'rule' || /---/.test(book.text(block))).length
      expect(rules, `line ${line}`).toBe(3)
    }
  })
})

describe('in no more time than it takes', () => {
  const war = openBook(new Uint8Array(readFileSync('test/fixtures/war-and-peace.epub')))
  const quick = (run: () => unknown, ms: number) => {
    const start = performance.now()
    run()
    expect(performance.now() - start).toBeLessThan(ms)
  }
  const long = war.leafBlocks(war.span).filter((block): block is TextBlock => 'inlines' in block && war.text(block).length > 120)
  const some = Array.from({ length: 200 }, (_, i) => long[(i * 7919) % long.length])

  it('two hundred highlights of an older edition are found in a whole novel', () => {
    const marks = some.map((block) => ({ ...war.bookmark(spanIn(block, 10, 90)), hint: undefined }))
    // 16 s once, when each looked through the whole book anew
    quick(() => expect(marks.map((mark) => war.locate(mark))).toEqual(some.map((block) => spanIn(block, 10, 90))), 2000)
  })
  it('who searches again does not read again', () => {
    war.search('nowhere to be found')
    quick(() => Array.from({ length: 200 }, (_, i) => war.search(`nowhere ${i}`)), 700)
  })
  it('links may jump about in the book', () => {
    const links = war.epub.toc.flatMap((entry) => [entry, ...entry.children]).map(({ href }) => href)
    links.forEach((href) => war.targetOf(href))
    quick(() => Array.from({ length: 5000 }, (_, i) => war.targetOf(links[(i * 7919) % links.length])), 700)
  })
  it('a picture is the same whoever writes its letters', () => {
    const { Buffer } = globalThis
    const bytes = Uint8Array.from({ length: 1003 }, (_, i) => (i * 151) & 255)
    const toBase64 = Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'toBase64')
    for (const length of [0, 1, 2, 3, 4, 255, 1000, 1001, 1002, 1003]) {
      const part = bytes.subarray(0, length)
      const wanted = Buffer.from(part).toString('base64')
      expect(ownBase64(part)).toBe(wanted)
      expect(base64(part)).toBe(wanted)
      // a part of a larger piece of memory
      expect(base64(bytes.subarray(1, 1 + length))).toBe(Buffer.from(bytes.subarray(1, 1 + length)).toString('base64'))
      Object.assign(part, { toBase64: () => 'by the runtime' })
      expect(base64(part)).toBe('by the runtime')
    }
    expect(toBase64).toEqual(Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'toBase64'))
  })
  it('what a book calls the type of a picture cannot leave its attribute', () => {
    const book = bookOf('<p><img src="i.png" alt=""/></p>', { 'i.png': 'x' }, '<item id="i" href="i.png" media-type="image/png&quot; onerror=&quot;alert(1)"/>')
    expect(book.html(book.span)).toContain('src="data:image/png&quot; onerror=&quot;alert(1);base64,eA=="')
    expect(book.html(book.span, { imageUrl: () => '"x' })).toContain('src="&quot;x"')
  })
  it('letters that move are folded as each by itself', () => {
    // the plain way, to compare with: a mark behind a letter with an accent goes, white space is one space
    const letters = [...'aZ9 .-\n\t', '\u00a0', '\u00ad', '\u200b', 'é', 'e\u0301', '\u0301', 'İ', 'ß', 'Σ', 'ς', '…', '½', 'ﬁ', '“', '’', '語', 'か\u3099', 'ا\u064e', '😀', '\ud800', '\0']
    let seed = 3
    const any = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
    for (let round = 0; round < 3000; round++) {
      const text = Array.from({ length: any(12) }, () => letters[any(letters.length)]).join('')
      for (const matchCase of [true, false]) {
        const { text: folded, from } = foldText(text, matchCase)
        const wanted = { text: '', from: [] as number[] }
        let at = 0
        let accented = false
        for (const letter of text) {
          const isMark = /\p{M}/u.test(letter)
          let is = isMark && accented ? '' : (foldText(letter, true).text)
          if (!isMark) accented = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u.test(letter)
          if (!matchCase) is = is.toLowerCase().replace(/\u0307/g, '')
          is = is.replace(/ς/g, 'σ')
          if (is === ' ' && wanted.text.endsWith(' ')) is = ''
          for (let i = 0; i < is.length; i++) wanted.from.push(at)
          wanted.text += is
          at += letter.length
        }
        wanted.from.push(at)
        expect(folded, JSON.stringify(text)).toBe(wanted.text)
        // absent: no letter has moved
        if (from) expect(from, JSON.stringify(text)).toEqual(wanted.from)
        else expect(folded).toHaveLength(text.length)
      }
    }
  })
})
