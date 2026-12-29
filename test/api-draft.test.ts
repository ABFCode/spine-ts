import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Book } from '../src/api/book'
import { openBook } from '../src/api/openBook'
import { editBook, takeChapters, writeEpub as write, type Draft, type NewBook } from '../src/api/write/index'
import { spanIn } from '../src/api/place'
import { isSpineError } from './engine'
import { writeEpub } from '../src/write/index'
import type { TextBlock } from '../src/api/types'
import type { EpubSpec, TocEntrySpec } from '../src/write/index'

const page = (body: string, head = '') => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title>${head}</head><body>${body}</body></html>`
const pages = (bodies: Record<string, string>, more: Partial<EpubSpec> = {}) =>
  openBook(writeEpub({ metadata: { title: 'T', language: 'en' }, chapters: Object.entries(bodies).map(([href, body]) => ({ title: href, href, content: { xhtml: body.includes('<html') ? body : page(body) } })), ...more }))
const toc = (...entries: [label: string, href: string, ...children: TocEntrySpec[]][]): TocEntrySpec[] => entries.map(([label, href, ...children]) => ({ label, href, children }))
const code = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return isSpineError(error) ? error.code : String(error)
  }
  return 'nothing thrown'
}
const saved = (draft: Draft) => {
  const { bytes, problems } = write(draft)
  return { book: openBook(bytes), problems }
}
/** The contents list with the text of each entry. */
const shape = (book: Book) => book.chapters.map(({ title, depth, own }) => `${'  '.repeat(depth)}${title}: ${book.text(own).replace(/\s+/g, ' ')}`)
const chapter = (book: Book, title: string) => book.chapters.find((one) => one.title === title)!

/** One file with three chapters, one of them with a section; and a second file. */
const novel = () =>
  pages(
    {
      'text/one.xhtml': '<div class="ch"><h1 id="a">A</h1><p>a1 <a href="#c">to C</a></p></div><div class="ch"><h1 id="b">B</h1><p>b1</p><h2 id="b2">B2</h2><p>b2 <a href="two.xhtml#d">to D</a></p></div><div class="ch"><h1 id="c">C</h1><p>c1</p></div>',
      'text/two.xhtml': '<h1 id="d">D</h1><p>d1 <a href="one.xhtml#b2">to B2</a></p>',
    },
    { toc: toc(['A', 'text/one.xhtml#a'], ['B', 'text/one.xhtml#b', { label: 'B2', href: 'text/one.xhtml#b2' }], ['C', 'text/one.xhtml#c'], ['D', 'text/two.xhtml']) },
  )
const links = (book: Book) =>
  book.leafBlocks(book.span).flatMap((block) => ('inlines' in block ? block.inlines : [])).flatMap((inline) => (inline.kind === 'text' && inline.href ? [`${inline.text}: ${book.text(book.targetOf(inline.href)!).split('\n')[0]}`] : []))

describe('chapters of a book that was read', () => {
  it('stay as they are without changes', () => {
    const book = novel()
    const { book: same, problems } = saved(editBook(book))
    expect(shape(same)).toEqual(shape(book))
    expect(problems).toEqual([])
    for (const { href } of book.epub.documents) expect(same.epub.source(href)).toBe(book.epub.source(href))
  })

  it('are added beside and under others, in the page or as one of their own', () => {
    const book = novel()
    const draft = editBook(book)
    const x = draft.addChapter({ title: 'X', content: { text: 'x1' } }, { after: chapter(book, 'A') })
    draft.addChapter({ title: 'Y', content: { html: '<p>y1 <a href="#b2">b</a></p>' } }, { after: x })
    draft.addChapter({ title: 'Z', content: { text: 'z1' } }, { under: chapter(book, 'B') })
    draft.addChapter({ title: 'V', content: { text: 'v1' } }, { before: chapter(book, 'A') })
    draft.addChapter({ title: 'W', content: { text: 'w1' } })
    const { book: next } = saved(draft)
    expect(shape(next)).toEqual(['V: V v1', 'A: A a1 to C', 'X: X x1', 'Y: Y y1 b', 'B: B b1', '  B2: B2 b2 to D', '  Z: Z z1', 'C: C c1', 'D: D d1 to B2', 'W: W w1'])
    expect(links(next)).toEqual(expect.arrayContaining(['to C: C', 'to D: D', 'to B2: B2']))
  })

  it('that are put in one after another at one place stand in that order', () => {
    const book = novel()
    const draft = editBook(book)
    for (const title of ['1', '2', '3']) draft.addChapter({ title, content: { text: title }, showTitle: false }, { after: chapter(book, 'B') })
    expect(shape(saved(draft).book).slice(1, 7)).toEqual(['B: B b1', '  B2: B2 b2 to D', '1: 1', '2: 2', '3: 3', 'C: C c1'])
  })

  it('are renamed in the list and in their heading', () => {
    const book = novel()
    const draft = editBook(book)
    draft.renameChapter(chapter(book, 'B'), 'The Storm & <more>')
    const { book: next } = saved(draft)
    expect(shape(next)[1]).toBe('The Storm & <more>: The Storm & <more> b1')
    expect(next.targetOf('text/one.xhtml#b')!.start).toBe(chapter(next, 'The Storm & <more>').own.start)
  })

  it('are removed with all below them, and links to them are told', () => {
    const book = novel()
    const draft = editBook(book)
    draft.removeChapter(chapter(book, 'B'))
    draft.removeChapter(chapter(book, 'B2'))
    const { book: next, problems } = saved(draft)
    expect(shape(next)).toEqual(['A: A a1 to C', 'C: C c1', 'D: D d1 to B2'])
    expect(next.epub.source('text/one.xhtml')).not.toContain('b1')
    expect(problems.map(({ href }) => href)).toEqual(['text/one.xhtml#b2'])
    expect(next.epub.source('text/two.xhtml')).toContain('d1 <a>to B2</a>')
  })

  it('are followed by links also in pages with the line ends of Windows', () => {
    const book = pages({ 'a.xhtml': '<h1 id="a">A</h1>\r\n<p>x</p>\r\n<h1 id="b">B</h1>\r\n<p>y</p>', 'c.xhtml': '<p>\r\nl\r\n<a href="a.xhtml#a">to A</a> <a href="a.xhtml#b">to B</a></p>' }, { toc: toc(['A', 'a.xhtml#a'], ['B', 'a.xhtml#b'], ['C', 'c.xhtml']) })
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'A'), { after: chapter(book, 'C') })
    draft.removeChapter(chapter(book, 'B'))
    const { book: next } = saved(draft)
    expect(shape(next)).toEqual(['C: l to A to B', 'A: A x'])
    expect(links(next)).toEqual(['to A: A'])
  })

  it('are removed with their file if that is all of it', () => {
    const book = novel()
    const draft = editBook(book)
    draft.removeChapter(chapter(book, 'D'))
    const { book: next } = saved(draft)
    expect(next.epub.documents.map(({ href }) => href)).toEqual(['text/one.xhtml'])
    expect(shape(next)).toHaveLength(4)
  })

  it('move within their page, to another, and to one of their own, and links follow', () => {
    for (const [title, where, wanted] of [
      ['C', { before: 'A' }, ['C: C c1', 'A: A a1 to C', 'B: B b1', '  B2: B2 b2 to D', 'D: D d1 to B2']],
      ['B', { after: 'D' }, ['A: A a1 to C', 'C: C c1', 'D: D d1 to B2', 'B: B b1', '  B2: B2 b2 to D']],
      ['D', { after: 'A' }, ['A: A a1 to C', 'D: D d1 to B2', 'B: B b1', '  B2: B2 b2 to D', 'C: C c1']],
      ['A', { under: 'D' }, ['B: B b1', '  B2: B2 b2 to D', 'C: C c1', 'D: D d1 to B2', '  A: A a1 to C']],
      ['B2', { after: 'C' }, ['A: A a1 to C', 'B: B b1', 'C: C c1', 'B2: B2 b2 to D', 'D: D d1 to B2']],
    ] as const) {
      const book = novel()
      const draft = editBook(book)
      const [side, other] = Object.entries(where)[0]
      draft.moveChapter(chapter(book, title), { [side]: chapter(book, other) } as never)
      const { book: next, problems } = saved(draft)
      expect(shape(next)).toEqual(wanted)
      expect(links(next).sort()).toEqual(['to B2: B2', 'to C: C', 'to D: D'])
      expect(problems).toEqual([])
    }
  })

  it('may be named again after they were moved or removed', () => {
    const book = novel()
    const draft = editBook(book)
    draft.removeChapter(chapter(book, 'B'))
    draft.addChapter({ title: 'X', content: { text: 'x' } }, { after: chapter(book, 'B') })
    draft.moveChapter(chapter(book, 'A'), { after: chapter(book, 'D') })
    draft.addChapter({ title: 'Y', content: { text: 'y' } }, { after: chapter(book, 'A') })
    expect(shape(saved(draft).book)).toEqual(['X: X x', 'C: C c1', 'D: D d1 to B2', 'A: A a1 to C', 'Y: Y y'])
  })

  it('refuse what cannot be', () => {
    const book = novel()
    const draft = editBook(book)
    const [a, b] = book.chapters
    for (const run of [
      () => draft.moveChapter(b, { under: chapter(book, 'B2') }),
      () => draft.moveChapter(b, { after: b }),
      () => draft.addChapter({ title: 'X', content: { text: '' } }, { after: undefined } as never),
      () => draft.addChapter({ title: 'X' } as never),
      () => draft.addChapter({ title: 'X', content: { text: 'a', html: 'b' } } as never),
      () => draft.renameChapter(undefined as never, 'x'),
      () => draft.renameChapter(a, 5 as never),
      () => draft.renameChapter({ ...a, title: 'other' }, 'x'),
      () => editBook(book, { version: '2', pages: 'keep' }),
      () => editBook(book, { rebuild: true } as never),
    ]) expect(code(run)).toBe('invalid_argument')
    expect(code(() => draft.renameChapter(structuredClone(a), 'copy'))).toBe('nothing thrown')
  })

  it('leave the contents list, and their text stays with the chapter before', () => {
    const book = pages({ 'one.xhtml': '<h1>One</h1><p>a</p>', 'two.xhtml': '<h1 id="t">Two</h1><p>b</p><h2 id="s">Part</h2><p>c <a href="#t">up</a></p>' }, { toc: toc(['One', 'one.xhtml'], ['Two', 'two.xhtml', ...toc(['Part', 'two.xhtml#s'])]) })
    const draft = editBook(book)
    draft.renameChapter(chapter(book, 'Two'), '')
    const { book: now, problems } = saved(draft)
    expect([shape(now), problems]).toEqual([['One: One a Two b', 'Part: Part c up'], []])
    expect(now.text(now.targetOf('two.xhtml#t')!)).toBe('Two')
  })

  it('work in a book whose contents list was made by Spine', () => {
    const book = openBook(new Uint8Array(readFileSync('test/fixtures/frankenstein.epub')))
    const draft = editBook(book)
    const at = book.chapters.findIndex(({ title }) => /letter 3/i.test(title))
    draft.addChapter({ title: 'Letter 3½', content: { text: 'Quite new.' } }, { after: book.chapters[at] })
    draft.removeChapter(book.chapters[at + 1])
    const { book: next } = saved(draft)
    expect(next.chapters.slice(at, at + 3).map(({ title }) => title)).toEqual([book.chapters[at].title, 'Letter 3½', book.chapters[at + 2].title])
    for (const one of book.chapters.filter(({ title }, i) => i !== at + 1 && title !== '')) expect(next.text(chapter(next, one.title).own)).toBe(book.text(one.own))
  })
})

describe('blocks of a book that was read', () => {
  const leaves = (book: Book) => book.leafBlocks(book.span) as TextBlock[]
  const body = (book: Book) => {
    const source = book.epub.source('p.xhtml')!
    return source.slice(source.indexOf('<body>') + 6, source.indexOf('</body>'))
  }
  const one = (html: string) => pages({ 'p.xhtml': html })

  it('are replaced, removed, and put in, and nothing else changes', () => {
    const book = one('<p class="x">a</p>\n<ul><li>b</li><li>c</li></ul>\n<p>d</p>')
    const [a, b, c, d] = leaves(book)
    const draft = editBook(book)
    draft.replace(a, { html: '<p>A</p><p>AA</p>' })
    draft.remove(b)
    draft.insert({ text: 'C' }, { after: c })
    draft.insert({ blocks: [{ kind: 'rule' }] }, { before: d })
    expect(body(saved(draft).book)).toBe('<p>A</p><p>AA</p>\n<ul><li>c<p>C</p></li></ul>\n<hr/><p>d</p>')
  })

  it('change inside, and keep their element', () => {
    const book = one('<p class="x" id="i">a <b>b</b></p><table><tr><td>c</td><td>d</td></tr></table><figure><img src="i.png" alt=""/><figcaption>e</figcaption></figure>')
    const draft = editBook(book)
    for (const block of book.leafBlocks(book.span)) if ('inlines' in block) draft.setInnerHtml(block, book.epub.innerHtml(block).toUpperCase().replace(/<(\/?)B>/g, '<$1b>'))
    expect(body(saved(draft).book)).toBe('<p class="x" id="i">A <b>B</b></p><table><tr><td>C</td><td>D</td></tr></table><figure><img src="i.png" alt=""/><figcaption>E</figcaption></figure>')
  })

  it('make HTML that is no XML into XHTML', () => {
    const book = one('<p>a</p>')
    const draft = editBook(book)
    draft.setInnerHtml(leaves(book)[0], 'x&nbsp;&amp; y<br>z')
    expect(body(saved(draft).book)).toBe('<p>x\u00a0&amp; y<br/>z</p>')
  })

  it('of a table are its cells, one by one or all', () => {
    const book = one('<table><tr><td>a</td><td>b</td></tr></table><p>c</p>')
    const [a, b] = leaves(book)
    const draft = editBook(book)
    draft.replace(b, { text: 'B' })
    draft.remove(a)
    expect(body(saved(draft).book)).toBe('<table><tr><td></td><td><p>B</p></td></tr></table><p>c</p>')
    const whole = editBook(book)
    whole.replace(book.blocks(book.span)[0], { text: 'T' })
    expect(body(saved(whole).book)).toBe('<p>T</p><p>c</p>')
  })

  it('keep the ids that links lead to', () => {
    const book = pages({ 'p.xhtml': '<p id="x">a</p><p id="y">b</p>', 'q.xhtml': '<p><a href="p.xhtml#x">l</a></p>' })
    const draft = editBook(book)
    draft.replace(leaves(book)[0], { text: 'A' })
    draft.remove(leaves(book)[1])
    const next = saved(draft).book
    expect(body(next)).toBe('<div id="x"></div><p>A</p>')
    expect(next.text(next.targetOf('p.xhtml#x')!)).toBe('A')
  })

  it('take a later change for an earlier one, and refuse what no longer stands there', () => {
    const book = one('<p>a</p><p>b</p><p>c</p>')
    const [a, b, c] = leaves(book)
    const draft = editBook(book)
    draft.replace(a, { text: '1' })
    draft.replace(a, { text: '2' })
    draft.replace({ start: b.start, end: c.end }, { text: '3' })
    draft.remove(a)
    draft.remove(a)
    expect(code(() => draft.setInnerHtml(b, 'x'))).toBe('invalid_argument')
    expect(code(() => draft.replace({ start: a.start, end: b.end }, { text: 'x' }))).toBe('invalid_argument')
    expect(code(() => draft.remove(spanIn(c, 0, 0)))).toBe('invalid_argument')
    expect(code(() => editBook(book).remove(book.search('b')[0]))).toBe('nothing thrown') // all of the block
    const other = one('<p>one two</p>')
    expect(code(() => editBook(other).remove(other.search('two')[0]))).toBe('invalid_argument')
    expect(body(saved(draft).book)).toBe('<p>3</p>')
  })

  it('go along with their chapter', () => {
    const book = novel()
    const draft = editBook(book)
    const b1 = leaves(book).find((block) => book.text(block) === 'b1')!
    draft.replace(b1, { text: 'new' })
    draft.moveChapter(chapter(book, 'B'), { after: chapter(book, 'D') })
    expect(shape(saved(draft).book)[3]).toBe('B: B new')
  })
})

describe('a book as a whole', () => {
  it('has other metadata, and keeps what was not touched', () => {
    const book = pages({ 'p.xhtml': '<p>a</p>' }, { metadata: { title: 'Old', language: 'en', authors: [{ name: 'Ann B', fileAs: 'B, Ann', language: 'en-GB' }], identifiers: [{ value: 'urn:uuid:3b9f6d2e-5c1a-4e8f-9f10-000000000001' }, { value: '9780306406157', scheme: 'ISBN' }], modified: '2011-01-01T00:00:00Z', properties: { 'schema:accessMode': ['textual'] }, series: { name: 'S', index: 1 }, date: '1851' } })
    const draft = editBook(book)
    draft.metadata.title = 'New'
    draft.metadata.subtitle = 'Sub'
    draft.metadata.contributors.push({ name: 'Tr D', role: 'trl' })
    draft.metadata.identifiers[1] = { value: '978-0-306-40615-7', scheme: 'isbn' }
    draft.metadata.other['schema:accessibilitySummary'] = ['All fine.']
    delete draft.metadata.series
    delete draft.metadata.published
    const { book: next } = saved(draft)
    expect(next.metadata).toEqual({ ...book.metadata, title: 'New', subtitle: 'Sub', contributors: [{ name: 'Tr D', role: 'trl' }], identifiers: [book.metadata.identifiers[0], { value: '978-0-306-40615-7', scheme: 'isbn' }], other: { ...book.metadata.other, 'schema:accessibilitySummary': ['All fine.'] }, series: undefined, published: undefined })
    expect(next.epub.metadataElements.find(({ name }) => name === 'dc:creator')!.attributes['xml:lang']).toBe('en-GB')
    expect(book.metadata.title).toBe('Old')
    draft.metadata.authors.push({ name: '' })
    expect(code(() => write(draft))).toBe('invalid_argument')
  })

  it('has another language, cover, and files', () => {
    const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])
    const book = pages({ 'p.xhtml': page('<p>a <i lang="la">b</i></p>').replace('<html', '<html lang="en" xml:lang="en"') })
    const draft = editBook(book)
    draft.setLanguage('ar', 'rtl')
    draft.setCover({ bytes: png })
    draft.setFile({ href: 'images/x.png', bytes: png.buffer })
    const { book: next } = saved(draft)
    expect([next.metadata.language, next.pageDirection, next.cover()?.bytes.length, next.file('images/x.png')?.mediaType]).toEqual(['ar', 'rtl', 8, 'image/png'])
    expect(next.epub.source('p.xhtml')).toContain('<html dir="rtl" lang="ar" xml:lang="ar"')
    expect(next.epub.source('p.xhtml')).toContain('<i lang="la">')
    expect(code(() => draft.setLanguage('Arabic!'))).toBe('invalid_argument')
    expect(code(() => draft.setFile({ href: 'p.xhtml', bytes: png }))).toBe('invalid_argument')
  })

  it('is made anew for another version', () => {
    const book = novel()
    const draft = editBook(book, { version: '2' })
    draft.addChapter({ title: 'X', content: { html: '<section><p>x</p></section>' } }, { after: chapter(book, 'A') })
    const { book: next } = saved(draft)
    expect(next.epub.version).toBe('2.0')
    expect(shape(next)).toEqual(['A: A a1 to C', 'X: X x', ...shape(book).slice(1)])
    expect(next.epub.source('text/one.xhtml')).toContain('XHTML 1.1')
  })
})

describe('a new book', () => {
  const made = (book: Partial<NewBook> & Pick<NewBook, 'chapters'>) => {
    const { bytes, problems } = write({ metadata: { title: 'New' }, ...book })
    return { book: openBook(bytes), problems }
  }

  it('has its chapters, with titles above them and in the contents list', () => {
    const { book, problems } = made({
      metadata: { title: 'Two Tales', authors: ['Ada Moss', { name: 'B', sortAs: 'C' }], language: 'en', identifiers: [{ value: '9780306406157', scheme: 'isbn' }] },
      css: 'p { margin: 0 }',
      chapters: [
        { title: 'Part', content: { text: '' } },
        { title: 'One', id: 'one', depth: 1, content: { text: 'It began.\n\nIt went on.' } },
        { title: 'Two', depth: 1, content: { html: '<h2>Two</h2><p>As in <a href="#one">One</a> and <a href="#deep">there</a>.<br>End</p>' } },
        { title: 'Three', content: { blocks: [{ kind: 'list', isOrdered: false, items: [{ blocks: [{ kind: 'paragraph', ids: ['deep'], inlines: [{ kind: 'text', text: 'x' }] }] }] }] } },
        { title: '', content: { text: 'Unlisted.' } },
      ],
    })
    expect(problems).toEqual([])
    expect(shape(book)).toEqual(['Part: Part', '  One: One It began. It went on.', '  Two: Two As in One and there. End', 'Three: Three x', ': Unlisted.'])
    expect(links(book)).toEqual(['One: One', 'there: x'])
    expect(book.metadata).toMatchObject({ title: 'Two Tales', authors: [{ name: 'Ada Moss' }, { name: 'B', sortAs: 'C' }], identifiers: [{ value: '9780306406157', scheme: 'isbn' }] })
    expect(book.epub.source(book.epub.documents[1].href)).toContain('../style.css')
  })

  it('has pictures and styles by their address, wherever its pages are', () => {
    const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10])
    const { book } = made({ files: [{ href: 'images/a.png', bytes: png }, { href: 'more.css', bytes: new TextEncoder().encode('b{}') }], css: 'body { background: url(images/a.png) }', cover: { bytes: png }, chapters: [{ title: 'A', content: { html: '<p><img src="images/a.png" alt="x"/></p>' }, stylesheets: ['more.css'] }] })
    expect(book.check().filter(({ severity }) => severity === 'lost')).toEqual([])
    expect(book.html(book.chapters[0].whole)).toContain('data:image/png')
    expect(book.cover()?.bytes).toEqual(png)
  })

  it('takes blocks of a book that was read', () => {
    const read = novel()
    const { book } = made({ chapters: [{ title: 'B', content: { blocks: read.blocks(chapter(read, 'B').whole) } }] })
    expect(book.text(book.chapters[0].own)).toBe(read.text(chapter(read, 'B').whole))
  })

  it('is written the same each time, and refuses what is wrong', () => {
    const book: NewBook = { metadata: { title: 'T' }, chapters: [{ title: 'A', content: { text: 'a' } }] }
    expect(write(book).bytes).toEqual(write(structuredClone(book)).bytes)
    for (const wrong of [{}, { metadata: { title: '' }, chapters: book.chapters }, { ...book, chapters: [] }, { ...book, covr: 1 }, { ...book, chapters: [{ title: 'A', content: { text: 'a' }, depth: 1 }] }, { ...book, chapters: [{ title: 'A', content: { blocks: [{ kind: 'para' }] } }] }, { ...book, metadata: { title: 'T', author: 'x' } }, { ...book, version: '4' }]) expect(code(() => write(wrong as never))).toBe('invalid_argument')
  })

  it('is EPUB2, or laid out like print, if asked', () => {
    expect(made({ version: '2', chapters: [{ title: 'A', role: 'preface', content: { html: '<figure><img src="x.png" alt=""/></figure>' } }] }).book.epub.version).toBe('2.0')
    const { book } = made({ fixedLayout: { width: 600, height: 800 }, pageDirection: 'rtl', chapters: [{ title: 'A', pageSide: 'left', content: { text: 'a' } }] })
    expect(book.metadata.other['rendition:layout']).toEqual(['pre-paginated'])
    expect(book.pageDirection).toBe('rtl')
  })
})

describe('what EPUBCheck found', () => {
  const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2])

  it('a new cover of another type gets a name that says so, and the pages show it', () => {
    const files = { resources: [{ href: 'art/cover.jpg', bytes: Uint8Array.from([0xff, 0xd8, 1]), mediaType: 'image/jpeg' }, { href: 'art/cover.png', bytes: PNG, mediaType: 'image/png' }], cover: { href: 'art/cover.jpg' } }
    const book = pages({ 'c.xhtml': '<p><img src="art/cover.jpg" alt="Cover"/></p>', 'a.xhtml': '<p>a</p>' }, files)
    const draft = editBook(book)
    draft.setCover({ bytes: PNG })
    const { book: now, problems } = saved(draft)
    expect([problems, now.cover()?.href, now.cover()?.mediaType]).toEqual([[], 'art/cover-2.png', 'image/png'])
    expect(now.epub.source('c.xhtml')).toContain('src="art/cover-2.png"')
    expect(now.file('art/cover.jpg')).toBeUndefined()
    // the same type stays in its place
    draft.setCover({ bytes: Uint8Array.from([0xff, 0xd8, 9]) })
    expect(saved(draft).book.cover()?.href).toBe('art/cover.jpg')
  })

  it('words and pictures beside blocks get one around them in EPUB 2', () => {
    const make = (html: string) => openBook(write({ metadata: { title: 'T' }, version: '2', chapters: [{ title: '', content: { html } }] }).bytes).epub.source('text/chapter-1.xhtml')
    expect(make('<p>a</p><img src="x.png" alt="">')).toMatch(/<body[^>]*>\s*<div><p>a<\/p><img/)
    expect(make('<p>a <img src="x.png" alt=""></p>')).not.toContain('<div>')
  })
})

describe('links that newcomers found broken', () => {
  const two = () => pages({ 'one.xhtml': '<h1 id="one">One</h1><p id="mid">m</p><p>x</p>', 'two.xhtml': '<h1 id="two">Two</h1><p>go <a href="one.xhtml#mid">there</a></p>' }, { toc: toc(['One', 'one.xhtml'], ['Two', 'two.xhtml']) })
  /** What each link of a book leads to. */
  const links = (book: Book) => book.leafBlocks(book.span).flatMap((block) => ('inlines' in block ? block.inlines.flatMap((inline) => (inline.kind === 'text' && inline.href ? [`${inline.text} → ${book.text(book.targetOf(inline.href)!).trim()}`] : [])) : []))

  it('new content links to what the book has, and says what it does not', () => {
    const book = two()
    const draft = editBook(book)
    draft.addChapter({ title: 'Three', content: { html: '<p id="new"><a href="#mid">a</a> <a href="#nope">b</a> <a href="gone.xhtml">c</a></p>' } })
    draft.replace(book.leafBlocks(chapter(book, 'Two').own)[1], { blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'd', href: '#new' }, { kind: 'text', text: 'e', href: '#one' }] }] })
    draft.setInnerHtml(book.leafBlocks(chapter(book, 'One').own)[2] as TextBlock, '<a href="#two">f</a>')
    const { book: now, problems } = saved(draft)
    expect(links(now)).toEqual(['f → Two', 'd → a b c', 'e → One', 'a → m'])
    expect(problems.map(({ href, severity }) => [href, severity])).toEqual([['#nope', 'info'], ['gone.xhtml', 'info']])
  })

  it('what is taken out and put in elsewhere keeps its links', () => {
    const book = two()
    const draft = editBook(book)
    const mid = book.leafBlocks(chapter(book, 'One').own)[1]
    draft.remove(mid)
    draft.insert({ blocks: [mid] }, { after: book.leafBlocks(chapter(book, 'Two').own)[1] })
    expect(links(saved(draft).book)).toEqual(['there → m'])
  })

  it('an empty paragraph above a heading, which links name, is of the chapter below', () => {
    const book = pages({ 'a.xhtml': '<p><a href="#c2">two</a></p><h2 id="h1">One</h2><p>1</p><p><a id="c2"></a></p><p><br/></p><h2 id="h2">Two</h2><p>2</p>' }, { toc: toc(['One', 'a.xhtml#h1'], ['Two', 'a.xhtml#h2']) })
    const draft = editBook(book)
    draft.addChapter({ title: 'New', content: { text: 'n' } }, { before: chapter(book, 'Two') })
    expect(links(saved(draft).book)).toEqual(['two → Two'])
    draft.moveChapter(chapter(book, 'Two'), { before: chapter(book, 'One') })
    expect(links(saved(draft).book)).toEqual(['two → Two'])
  })

  it('a new book has no link to a page that only has the same name', () => {
    const make = (more: Partial<NewBook> & Pick<NewBook, 'chapters'>) => write({ metadata: { title: 'T' }, ...more })
    const old = openBook(make({ chapters: [{ title: 'One', content: { text: '1' } }, { title: 'Two', id: 'two', content: { text: '2' } }, { title: 'Three', content: { html: '<p><a href="#two">go</a> <a href="#two">on</a></p>' } }] }).bytes)
    const [one, second, three] = old.chapters.map(({ title, own }) => ({ title, showTitle: false, content: { blocks: old.blocks(own) } }))
    expect(links(openBook(make({ chapters: [three, one, second] }).bytes))).toEqual(['go → Two', 'on → Two'])
    const without = make({ chapters: [three, one] })
    expect([links(openBook(without.bytes)), without.problems.length]).toEqual([[], 1])
  })

  it('books are put together with the pictures and links of each', () => {
    const PNG = (n: number) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, n])
    const make = (n: number) => openBook(write({ metadata: { title: `Book ${n}`, language: n === 1 ? 'en' : 'fr' }, files: [{ href: 'images/1.png', bytes: PNG(n) }], chapters: [{ title: 'Part', content: { text: '' } }, { title: 'A', depth: 1, content: { html: `<p id="p">${n}a <img src="images/1.png" alt="i"/></p>` } }, { title: 'B', depth: 1, content: { html: '<p><a href="#p">to a</a></p><table><tr><td><a href="#p">too</a></td></tr></table>' } }] }).bytes)
    const parts = [make(1), make(2)].map((book) => takeChapters(book))
    const { bytes, problems } = write({ metadata: { title: 'Both' }, chapters: parts.flatMap(({ chapters }) => chapters), files: parts.flatMap(({ files }) => files) })
    const book = openBook(bytes)
    expect(problems).toEqual([])
    expect(links(book)).toEqual(['to a → 1a', 'too → 1a', 'to a → 2a', 'too → 2a'])
    const pictures = book.leafBlocks(book.span).flatMap((block) => ('inlines' in block ? block.inlines.flatMap((inline) => (inline.kind === 'image' ? [book.file(inline.src)!.bytes[4]] : [])) : []))
    expect([pictures, shape(book).length, book.leafBlocks(book.chapters[4].own)[1].language]).toEqual([[1, 2], 6, 'fr'])
    // one chapter with those below it, whose links to others are text
    const some = takeChapters(make(1), [make(1).chapters[2]])
    expect([some.chapters.map(({ title, depth }) => [title, depth]), some.files.length]).toEqual([[['B', 0]], 0])
    expect(links(openBook(write({ metadata: { title: 'T' }, chapters: some.chapters }).bytes))).toEqual([])
  })

  it('a removed chapter takes its pictures along, and no others', () => {
    const files = ['a.png', 'b.png', 'both.png', 'free.png'].map((href, i) => ({ href, bytes: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, i]) }))
    const image = (...names: string[]) => names.map((name) => `<p><img src="${name}" alt="x"/></p>`).join('')
    const book = openBook(write({ metadata: { title: 'T' }, files, chapters: [{ title: 'A', content: { html: image('a.png', 'both.png') } }, { title: 'B', content: { html: image('b.png', 'both.png') } }] }).bytes)
    const draft = editBook(book)
    draft.removeChapter(book.chapters[0])
    expect(saved(draft).book.epub.files.map(({ href }) => href).filter((href) => href.endsWith('png')).sort()).toEqual(['b.png', 'both.png', 'free.png'])
  })
})

it('the lists of a book are no files that an app sets', () => {
  const draft = editBook(pages({ 'a.xhtml': '<p>a</p>' }))
  for (const href of draft.book.epub.files.filter(({ properties, mediaType }) => properties.includes('nav') || mediaType.includes('ncx')).map(({ href }) => href)) expect(code(() => draft.setFile({ href, bytes: new Uint8Array(1) }))).toBe('invalid_argument')
})

it('EPUB 2 keeps what EPUB 3 calls properties, by name', () => {
  const { bytes, problems } = write({ metadata: { title: 'T', other: { 'schema:accessibilitySummary': ['Good.'] } }, version: '2', chapters: [{ title: 'A', content: { text: 'a' } }] })
  expect(problems).toEqual([])
  const book = openBook(bytes)
  const draft = editBook(book)
  draft.metadata.other['schema:accessMode'] = ['textual', 'visual']
  const { book: now, problems: later } = saved(draft)
  expect([now.metadata.other, later]).toEqual([{ 'schema:accessibilitySummary': ['Good.'], 'schema:accessMode': ['textual', 'visual'] }, []])
})

describe('what the second newcomers ran into', () => {
  const links = (book: Book) => book.leafBlocks(book.span).flatMap((block) => ('inlines' in block ? block.inlines.flatMap((inline) => (inline.kind === 'text' && inline.href ? [`${inline.text} → ${book.text(book.targetOf(inline.href)!).trim()}`] : [])) : []))

  it('an id that is put into a block can be linked to', () => {
    const book = pages({ 'a.xhtml': '<p>one</p><p>two</p>' })
    const draft = editBook(book)
    const [one] = book.leafBlocks(book.span) as TextBlock[]
    draft.setInnerHtml(one, `<a id="x1"></a>${book.epub.innerHtml(one)}`)
    draft.addChapter({ title: 'N', content: { html: '<p><a href="#x1">back</a></p>' } })
    expect(links(saved(draft).book)).toEqual(['back → one'])
  })

  it('chapters that are taken have the links of their own file, though another has the same id', () => {
    const book = pages({ 'a.xhtml': '<h1 id="c">A</h1><p id="n">a</p>', 'b.xhtml': '<h1 id="c">B</h1><p id="n">b</p><p><a href="a.xhtml#n">1</a> <a href="b.xhtml#n">2</a> <a href="a.xhtml#c">3</a> <a href="#c">4</a></p>' }, { toc: toc(['A', 'a.xhtml'], ['B', 'b.xhtml']) })
    expect(links(openBook(write({ metadata: { title: 'T' }, ...takeChapters(book) }).bytes))).toEqual(['1 → a', '2 → b', '3 → A\n\na', expect.stringMatching(/^4 → B\n\nb/)])
  })

  it('a new title of a chapter that was taken is its heading too', () => {
    const { chapters, files } = takeChapters(pages({ 'a.xhtml': '<h2>Old  name</h2><p>a</p>', 'b.xhtml': '<p>no heading</p>' }, { toc: toc(['Old name', 'a.xhtml'], ['B', 'b.xhtml']) }))
    const { bytes } = write({ metadata: { title: 'T' }, files, chapters: chapters.map((one) => ({ ...one, title: `New ${one.title}` })) })
    expect(shape(openBook(bytes))).toEqual(['New Old name: New Old name a', 'New B: no heading'])
  })

  it('chapters that were taken go into a book that exists, as deep as they were', () => {
    const from = openBook(write({ metadata: { title: 'F' }, chapters: [{ title: 'P', content: { text: 'p' } }, { title: 'Q', depth: 1, content: { text: 'q' } }] }).bytes)
    const draft = editBook(pages({ 'a.xhtml': '<p>a</p>' }))
    for (const one of takeChapters(from).chapters) draft.addChapter(one)
    expect(shape(saved(draft).book)).toEqual(['a.xhtml: a', 'P: P p', '  Q: Q q'])
    expect(code(() => editBook(from).addChapter({ title: 'X', depth: 3, content: { text: '' } }))).toBe('invalid_argument')
    expect(code(() => editBook(from).addChapter({ title: 'X', depth: 1, content: { text: '' } }, { after: from.chapters[0] }))).toBe('invalid_argument')
  })

  it('plain pages have nothing of the look, and a stylesheet can be given', () => {
    const file = (href: string, css: string) => ({ href, bytes: new TextEncoder().encode(css), mediaType: 'text/css' })
    const book = pages({ 'a.xhtml': page('<p class="lead" style="color:red">a</p>', '<link rel="stylesheet" type="text/css" href="main.css"/>'), 'n.xhtml': page('<p>n</p>').replace('<body>', '<body epub:type="endnotes">') }, { resources: [file('main.css', '.lead{}')] })
    const plain = saved(editBook(book, { pages: 'plain', css: 'p{margin:0}' })).book
    expect(plain.epub.source('a.xhtml')).not.toMatch(/lead|color|main\.css/)
    expect(plain.epub.source('a.xhtml')).toContain('href="style.css"')
    expect([plain.epub.source('style.css'), plain.file('main.css'), plain.chapters[1].role]).toEqual(['p{margin:0}', undefined, 'notes'])
    const kept = saved(editBook(book, { css: 'p{margin:0}' })).book.epub.source('a.xhtml')!
    expect([kept.indexOf('main.css') < kept.indexOf('style.css'), kept.includes('class="lead"')]).toEqual([true, true])
    // another version is written from the blocks, with the look
    const other = saved(editBook(book, { version: '2' })).book.epub.source('a.xhtml')
    expect(other).toMatch(/main\.css[^]*class="lead"/)
    const styled = pages({ 'a.xhtml': page('<p>a</p>', '<style>p{margin:0}</style>') })
    expect(saved(editBook(styled, { version: '2' })).book.epub.source('a.xhtml')).toContain('<style type="text/css">p{margin:0}</style>') // XHTML 1.1 asks for it
  })

  it('takes the cover of a book as it is', () => {
    const cover = { href: 'art/c.png', bytes: Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 7]), mediaType: 'image/png' }
    const from = pages({ 'a.xhtml': '<p>a</p>' }, { resources: [cover], cover: { href: cover.href } })
    const draft = editBook(pages({ 'b.xhtml': '<p>b</p>' }))
    draft.setCover(from.cover())
    expect(saved(draft).book.cover()?.bytes).toEqual(cover.bytes)
    const same = write({ metadata: { title: 'T' }, files: [from.cover()!, from.cover()!], chapters: [{ title: 'A', content: { text: 'a' } }] })
    expect(openBook(same.bytes).file(cover.href)?.bytes).toEqual(cover.bytes)
  })

  it('a damaged page that was removed is not told of', () => {
    const good = writeEpub({ metadata: { title: 'T' }, chapters: ['A', 'B'].map((title) => ({ title, href: `${title}.xhtml`, content: { xhtml: page(`<p>${title}</p>`) } })) })
    const bytes = Buffer.from(good)
    bytes[bytes.lastIndexOf('B.xhtml')] = 0x58 // in the list of files: another name
    const book = openBook(Uint8Array.from(bytes))
    expect(book.leafBlocks(book.span).map(({ kind }) => kind)).toEqual(['paragraph', 'missing'])
    const draft = editBook(book)
    draft.removeChapter(book.chapters[1])
    expect(saved(draft).problems).toEqual([])
  })
})
