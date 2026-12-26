// Kindle and Mobipocket files: the three small books in fixtures-kindle were made
// by calibre from one EPUB written for these tests; the rest is built in kindle-file.ts.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { blocksToText, flattenToc, isSpineError, parse, type Book } from '../src'
import { kindleToBook, kindleToEpub, kindleToSpec } from '../src/read/kindle'
import { isWellFormed } from '../src/write/wellFormed'
import { assertChapterPartition } from './checkers'
import { be, bytesOf, codes, headerRecord, huffmanRecords, indexRecords, oldBook, palmFile, stringTable } from './kindle-file'

const fixture = (name: string) => new Uint8Array(readFileSync(join(__dirname, 'fixtures-kindle', name)))
const FILES = ['older.mobi', 'both.mobi', 'newer.azw3']
const pagesOf = (book: Book) => book.spine.map((_, i) => blocksToText(book.blocks(i)))
const inlinesOf = (book: Book) => book.spine.flatMap((_, i) => book.blocks(i)).flatMap((block) => block.inlines ?? [])
const codeOf = (read: () => unknown): string => {
  try {
    read()
  } catch (e) {
    if (isSpineError(e)) return e.code
    throw e
  }
  return 'no error'
}
/** Pages of a small older book, as text. */
const read = (html: string, fields = {}, others: Uint8Array[] = []) => pagesOf(kindleToBook(oldBook(html, fields, others)))
const page = (html: string): string => {
  const { content } = kindleToSpec(oldBook(html)).chapters[0]
  if (Array.isArray(content) || !('xhtml' in content)) throw new Error('a page of the older format is XHTML')
  return content.xhtml
}

describe.each(FILES)('a real file: %s', (name) => {
  const isOld = name === 'older.mobi'
  const book = kindleToBook(fixture(name))

  it('has the text of the book, in chapters', () => {
    expect(book.chapters().map(({ title }) => title)).toEqual(['The Start', 'Lists and Tables', 'A Part of It', 'The Long One'])
    const pages = pagesOf(book)
    expect(pages[0]).toContain('First. The road went on over the hill, and nobody spoke of what had happened there: “café”, naïve, 東京, Привет.')
    expect(pages[1]).toContain('Name\tAge\nAnn\t30')
    expect(pages[1]).toContain('H2O and x2 <tag> & more')
    for (let i = 1; i <= 60; i++) expect(pages[3]).toContain(`\nLine ${i}. The road`)
    expect(pages.join('')).not.toContain('\uFFFD')
    assertChapterPartition(book)
  })

  it('keeps structure and emphasis', () => {
    const kinds = book.blocks(1).map(({ kind }) => kind)
    // calibre writes the headings of the older format as large bold paragraphs
    expect(kinds).toEqual(expect.arrayContaining([isOld ? 'paragraph' : 'heading', 'list_item', 'table', 'blockquote', 'hr']))
    const inlines = inlinesOf(book)
    expect(inlines).toEqual(expect.arrayContaining([expect.objectContaining({ text: 'spoke', emph: true }), expect.objectContaining({ text: 'happened', strong: true })]))
  })

  it('has its contents list, links, and picture', () => {
    const toc = flattenToc(book.toc)
    expect(toc.map(({ label }) => label)).toEqual(['The Start', 'Lists and Tables', 'A Part of It', 'The Long One'])
    expect(toc.map(({ href }) => book.resolveAnchor(href)?.spineIndex)).toEqual([0, 1, 2, 3])
    expect(toc[2].depth).toBe(isOld ? 0 : 1)

    const links = inlinesOf(book).filter(({ kind }) => kind === 'link')
    const deep = book.resolveAnchor(links.find(({ text }) => text === 'the deep place')!.href!)!
    expect(blocksToText([book.blocks(deep.spineIndex)[deep.blockIndex!]])).toBe('The Deep Place')
    expect(links.find(({ text }) => text === 'the web')!.href).toBe('https://example.org/a?b=1&c=2')
    expect(book.resolveAnchor(links.find(({ text }) => text === 'Back to the start')!.href!)).toMatchObject({ spineIndex: 0, blockIndex: 0 })

    const picture = inlinesOf(book).find(({ kind }) => kind === 'image')!
    expect(book.openResource(picture.src!)!.length).toBeGreaterThan(50)
    expect(book.cover()?.bytes.length).toBeGreaterThan(50)
  })

  it('has its metadata', () => {
    expect(book.metadata).toMatchObject({ title: 'The Hill Road', authors: ['Ann Walker'], language: 'en', publisher: 'Test House', description: 'A short book for tests.' })
    expect(book.metadata.subjects.map(({ value }) => value)).toEqual(['Roads', 'Hills'])
    expect(book.metadata.date).toMatch(/^2026-12-26T/)
    expect(book.metadata.contributors[0]).toMatchObject({ role: 'bkp' })
  })

  it('becomes an EPUB of well-formed pages, without warnings', () => {
    const warnings: string[] = []
    const epub = parse(kindleToEpub(fixture(name), { onWarning: ({ message }) => warnings.push(message) }))
    expect(warnings).toEqual([])
    expect(epub.warnings).toEqual([])
    for (const { href } of epub.spine) expect(isWellFormed(epub.openTextResource(href)!, false), href).toBe(true)
    expect(pagesOf(epub)).toEqual(pagesOf(book))
  })
})

describe('the older format', () => {
  it('starts a page at each break, and leaves blank ones out', () => {
    expect(read('<p>One</p><mbp:pagebreak/><mbp:pagebreak/><p> </p><mbp:pagebreak><p>Two</p>')).toEqual(['One', 'Two'])
  })

  it('leads links to their place, also one just above a page break', () => {
    const text = (at: string) => `<p><a filepos=${at}>go</a></p><mbp:pagebreak/><h1>There</h1>`
    const place = text('0000000000').indexOf('<mbp')
    const book = kindleToBook(oldBook(text(String(place).padStart(10, '0'))))
    expect(book.resolveAnchor(book.blocks(0)[0].inlines![0].href!)).toMatchObject({ spineIndex: 1, blockIndex: 0 })
  })

  it('keeps the text of a link that leads nowhere', () => {
    const book = kindleToBook(oldBook('<p><a filepos=0009999999>text</a> <a href="chapter2.html">more</a> <a href="file:///c:/x.html">end</a></p>'))
    expect(book.blocks(0)[0].inlines!.map(({ kind }) => kind)).toEqual(['text'])
    expect(pagesOf(book)).toEqual(['text more end'])
  })

  it('writes the old attributes as CSS', () => {
    expect(page('<p width="2em" height="1em" align="center">a</p>')).toContain('<p style="text-align: center; margin-top: 1em; text-indent: 2em">a</p>')
    expect(page('<p width="0" height=0pt>a</p>')).toContain('<p>a</p>')
    expect(page('<p><font size="+2" color="#ff0000">a</font></p>')).toContain('<span style="font-size: x-large; color: #ff0000">a</span>')
    expect(page('<center>a</center>')).toContain('<div style="text-align: center">a</div>')
  })

  it('puts wrong nesting right', () => {
    expect(page('<p><b>a<i>b</b>c</i></p>')).toContain('<p><b>a<i>b</i></b><i>c</i></p>')
    expect(page('<p>a<p>b')).toMatch(/^<p>a<\/p>\s*<p>b<\/p>\s*$/)
    expect(page('<ul>a<li>b<li>c</ul>')).toMatch(/^<ul><li>a<\/li>\s*<li>b<\/li>\s*<li>c<\/li>\s*<\/ul>\s*$/)
    expect(page('<table><td>a<td>b</table>')).toMatch(/^<table><tr><td>a<\/td>\s*<td>b<\/td>\s*<\/tr>\s*<\/table>\s*$/)
  })

  it('repeats what is open around a page break on the next page', () => {
    const { chapters } = kindleToSpec(oldBook('<div align="center"><p>a</p><mbp:pagebreak/><p>b</p></div>'))
    expect(chapters.map(({ content }) => (content as { xhtml: string }).xhtml.match(/text-align: center/g)?.length)).toEqual([1, 1])
  })

  it('uses an id once on a page', () => {
    expect(page('<p id="x">a</p><p id="x">b</p>').match(/id="x"/g)).toHaveLength(1)
  })

  it('reads the letters of Windows, and characters cut in two by a record', () => {
    expect(pagesOf(kindleToBook(oldBook(bytesOf('<p>', [0x93], 'caf', [0xe9, 0x94], '</p>'), { codepage: 1252 })))).toEqual(['“café”'])
    // é is c3 a9: the first record holds the rest of it at its end, and how long that is
    const records = [bytesOf('<p>caf', [0xc3], [0xa9], [1]), bytesOf([0xa9], '</p>', [0])]
    expect(pagesOf(kindleToBook(oldBook(records, { trailing: 1 })))).toEqual(['café'])
  })

  it('leaves out what is appended to a text record', () => {
    // two bytes of an index and their length, then no bytes of a character
    const record = bytesOf('<p>text</p>', [0], [7, 7, 0x83])
    expect(pagesOf(kindleToBook(oldBook([record], { trailing: 3 })))).toEqual(['text'])
  })

  it('unpacks PalmDOC', () => {
    // literal letters, a space and a letter in one byte, a run of bytes, and a repeat of 5 from 7 back
    const packed = bytesOf('<p>abcde', [0x80 | (' b'.charCodeAt(1) & 0x7f) | 0x40], [2], 'é', be(0x8000 | (9 << 3) | 2, 2), '</p>')
    expect(pagesOf(kindleToBook(oldBook(packed, { compression: 2 })))).toEqual(['abcde béabcde'])
  })

  it('unpacks Huffman codes, also for phrases made of phrases', () => {
    const dictionary = huffmanRecords([{ text: '<p>' }, { text: 'the road ' }, { text: codes(1, 3), isCodes: true }, { text: 'went on ' }, { text: '</p>' }])
    const file = oldBook(bytesOf(codes(0, 2, 1, 2, 4)), { compression: 17480, huff: [2, 2] }, dictionary)
    expect(pagesOf(kindleToBook(file))).toEqual(['the road went on the road the road went on'])
  })

  it('reads the contents list, with its levels', () => {
    const html = '<h1>Part</h1><p>a</p><mbp:pagebreak/><h2>One</h2><p>b</p>'
    const { record, places } = stringTable(['Part &amp; Whole', 'One'])
    const index = indexRecords([[1, 1], [3, 1], [21, 1]], [{ values: { 1: [0], 3: [places[0]] } }, { values: { 1: [html.indexOf('<h2>')], 3: [places[1]], 21: [0] } }], record)
    const book = kindleToBook(oldBook(html, { ncx: 2 }, index))
    expect(flattenToc(book.toc).map(({ label, depth, href }) => [label, depth, book.resolveAnchor(href)?.spineIndex])).toEqual([['Part & Whole', 0, 0], ['One', 1, 1]])
  })

  it('without one, takes the page of contents that the guide names', () => {
    const at = (place: number) => String(place).padStart(10, '0')
    const make = (toc: number, one: number, two: number) =>
      `<html><head><guide><reference type="toc" title="Contents" filepos=${at(toc)} /></guide></head><body><p><a filepos=${at(one)}>First</a></p><p><a filepos=${at(two)}>Second</a></p><mbp:pagebreak/><p>a</p><mbp:pagebreak/><p>b</p></body></html>`
    const draft = make(0, 0, 0)
    const book = kindleToBook(oldBook(make(draft.indexOf('<body>') + 6, draft.indexOf('<p>a'), draft.indexOf('<p>b'))))
    expect(book.toc.map(({ label, href }) => [label, book.resolveAnchor(href)?.spineIndex])).toEqual([['First', 1], ['Second', 2]])
  })

  it('without either, finds the chapters in the text', () => {
    const story = (n: number) => `<p>Chapter ${n}</p>${`<p>${'The road went on over the hill and nobody spoke of it. '.repeat(20)}</p>`.repeat(30)}`
    const book = kindleToBook(oldBook([1, 2, 3, 4, 5].map(story).join('')))
    expect(book.chapters().map(({ title }) => title)).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3', 'Chapter 4', 'Chapter 5'])
    // a short one may have no chapters: its pages serve
    expect(kindleToBook(oldBook('<p>a</p><mbp:pagebreak/><p>b</p>')).chapters().map(({ title }) => title)).toEqual(['Section 1', 'Section 2'])
  })

  it('shows its pictures, and the words for one that is missing', () => {
    const gif = bytesOf('GIF89a', [1, 0, 1, 0, 0, 0, 0, 59])
    const warnings: string[] = []
    const file = oldBook('<p>a<img recindex="00001" alt="x"/>b<img recindex="00002" alt="a tree"/></p>', { firstImage: 2, exth: [[201, be(0)]] }, [gif])
    const book = kindleToBook(file, { onWarning: ({ message }) => warnings.push(message) })
    expect(book.openResource('images/00001.gif')).toEqual(gif)
    expect(book.cover()?.href).toBe('images/00001.gif')
    expect(blocksToText(book.blocks(0))).toContain('a tree')
    expect(warnings).toEqual(['picture or font 2 is missing or damaged'])
  })
})

describe('metadata', () => {
  const metadataOf = (...exth: [number, string | number[]][]) => kindleToSpec(oldBook('<p>a</p>', { exth })).metadata

  it('writes names as they are said, and keeps how they are sorted', () => {
    expect(metadataOf([100, 'Walker, Ann'], [100, 'Bo Li'], [100, 'King, Martin Luther, Jr.'], [100, 'Smith, Jr.']).authors).toEqual([{ name: 'Ann Walker', fileAs: 'Walker, Ann' }, 'Bo Li', 'King, Martin Luther, Jr.', 'Smith, Jr.'])
  })

  it('makes a date of EPUB, and none of the year 101', () => {
    expect(metadataOf([106, '2010-02-23 00:00:00-03:00']).date).toBe('2010-02-23T00:00:00-03:00')
    expect(metadataOf([106, '0101-01-01T00:00:00+00:00']).date).toBeUndefined()
  })

  it('has the store number and ISBN, and the title and language of the header if there are no others', () => {
    expect(metadataOf([113, 'B00ABCDEFG'], [104, '9780000000002']).identifiers).toEqual([{ value: 'B00ABCDEFG', scheme: 'ASIN' }, { value: '9780000000002', scheme: 'ISBN' }])
    const { metadata } = kindleToSpec(oldBook('<p>a</p>', { title: 'Der Weg', locale: 0x407 }))
    expect(metadata).toMatchObject({ title: 'Der Weg', language: 'de' })
  })
})

describe('the newer format', () => {
  const flow = (start: number, end: number) => [...be(start), ...be(end)]
  /** A page of a head and body, with two pieces that go between them. */
  const newBook = (pieces: string[], options: { css?: string; others?: Uint8Array[]; inserts?: number[]; count?: number } = {}) => {
    const [head, tail] = ['<html xmlns="http://www.w3.org/1999/xhtml"><head><link rel="stylesheet" href="kindle:flow:0001?mime=text/css"/></head><body>', '</body></html>']
    const text = head + tail + pieces.join('')
    const css = options.css ?? 'p { margin: 0 }'
    const skeletons = indexRecords([[1, 1], [6, 2]], [{ label: 'SKEL0', values: { 1: [options.count ?? pieces.length], 6: [0, head.length + tail.length] } }])
    let at = head.length
    const rows = pieces.map((piece, i) => {
      const row = { label: String(options.inserts?.[i] ?? at).padStart(10, '0'), values: { 6: [0, piece.length] } }
      at += piece.length
      return row
    })
    const fragments = indexRecords([[6, 2]], rows)
    const fdst = bytesOf('FDST', be(12), be(2), flow(0, text.length), flow(text.length, text.length + css.length))
    const header = headerRecord({ version: 8, skeletons: 2, fragments: 4, flows: 6, firstImage: 7 })
    return palmFile([header, bytesOf(text + css), ...skeletons, ...fragments, fdst, ...(options.others ?? [])])
  }
  const xhtmlOf = (file: Uint8Array) => (kindleToSpec(file).chapters[0].content as { xhtml: string }).xhtml

  it('puts a page together from its pieces, also from one that goes inside another', () => {
    expect(pagesOf(kindleToBook(newBook(['<p>one</p>', '<p>two</p>'])))).toEqual(['one\n\ntwo'])
    const start = '<html xmlns="http://www.w3.org/1999/xhtml"><head><link rel="stylesheet" href="kindle:flow:0001?mime=text/css"/></head><body>'.length
    expect(pagesOf(kindleToBook(newBook(['<p>one</p>', ' and two'], { inserts: [start, start + 6] })))).toEqual(['one and two'])
  })

  it('links to a place in a piece', () => {
    const book = kindleToBook(newBook(['<p><a href="kindle:pos:fid:0001:off:0000000009">go</a> <a href="kindle:pos:fid:0009:off:0000000000">nowhere</a></p>', '<p>a</p><p>b</p>']))
    const [link] = inlinesOf(book).filter(({ kind }) => kind === 'link')
    expect(book.resolveAnchor(link.href!)).toMatchObject({ blockIndex: 2 })
    expect(inlinesOf(book).filter(({ kind }) => kind === 'link')).toHaveLength(1)
  })

  it('names a link target anew if its id is on another element before', () => {
    const html = '<p><a href="kindle:pos:fid:0001:off:0000000000">go</a></p><p id="x">a</p>'
    const book = kindleToBook(newBook([html, '<p id="x">b</p>']))
    expect(book.resolveAnchor(inlinesOf(book)[0].href!)).toMatchObject({ blockIndex: 2 })
    expect(xhtmlOf(newBook([html, '<p id="x">b</p>'])).match(/id="x"/g)).toHaveLength(1)
  })

  it('has its stylesheets and fonts, also a scrambled one', () => {
    const font = bytesOf('OTTO', Array.from({ length: 40 }, (_, i) => i))
    const key = [1, 2, 3]
    const record = bytesOf('FONT', be(font.length), be(2), be(27), be(3), be(24), key, font.map((byte, i) => byte ^ key[i % 3]))
    const book = kindleToBook(newBook(['<p>a</p>'], { css: '@font-face { font-family: x; src: url(kindle:embed:0001?mime=font/otf) }', others: [record] }))
    expect(book.openTextResource('styles/style1.css')).toContain('url(../fonts/00001.otf)')
    expect(book.openResource('fonts/00001.otf')).toEqual(font)
  })

  it('writes a page as EPUB wants it', () => {
    const xhtml = xhtmlOf(newBook(['<p aid="01" align="center" id="a b">x&nbsp;y &amp; z</p><p id="a_b">c</p><p epub:type="z3998:letter bodymatter">d</p><st1:place>e</st1:place><img src="kindle:embed:0009" alt="a tree"/><br clear="all"/>']))
    expect(isWellFormed(xhtml, false)).toBe(true)
    expect(xhtml).toContain('<p id="a_b" style="text-align: center">x\u00a0y &amp; z</p><p>c</p><p epub:type="bodymatter">d</p>ea tree<br style="clear: both"/>')
    expect(xhtml).toContain('<title>A Small Book</title>')
    expect(xhtml).toContain('<link rel="stylesheet" href="../styles/style1.css"/>')
  })
})

describe('files that cannot be read', () => {
  it('says what they are', () => {
    expect(codeOf(() => kindleToBook(new Uint8Array()))).toBe('empty_input')
    for (const start of ['PK\x03\x04', 'CONT\x02', 'TPZ0', 'hello there']) expect(codeOf(() => kindleToBook(bytesOf(start, new Uint8Array(200))))).toBe('unsupported_format')
    expect(codeOf(() => kindleToBook(palmFile([new Uint8Array(20)], { type: 'DataPlkr' })))).toBe('unsupported_format')
    expect(codeOf(() => kindleToBook(oldBook('<p>a</p>', { encryption: 2 })))).toBe('drm_encrypted')
    expect(codeOf(() => kindleToBook(oldBook('<p>a</p>', { compression: 3 })))).toBe('unsupported_format')
    expect(codeOf(() => kindleToBook(oldBook('')))).toBe('no_spine')
    expect(codeOf(() => kindleToBook(oldBook('a', { compression: 17480 })))).toBe('malformed_container')
  })

  it('is told by `parse` where a Kindle file belongs', () => {
    expect(() => parse(fixture('older.mobi'))).toThrow(/spine\/kindle/)
    expect(codeOf(() => parse(fixture('older.mobi')))).toBe('unsupported_format')
  })

  it('checks its arguments', () => {
    expect(codeOf(() => kindleToBook('text' as never))).toBe('invalid_input')
    expect(codeOf(() => kindleToBook(fixture('older.mobi'), { maxInflatedBytes: 0 }))).toBe('invalid_input')
    expect(codeOf(() => kindleToBook(fixture('older.mobi'), { maxInflatedBytes: 1000 }))).toBe('invalid_input')
    expect(kindleToBook(fixture('older.mobi').slice().buffer).metadata.title).toBe('The Hill Road')
  })

  it('reads the older book of a file whose newer one is not where it says', () => {
    expect(read('<p>a</p>', { exth: [[121, be(1)]] })).toEqual(['a'])
  })
})
