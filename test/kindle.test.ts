// Kindle and Mobipocket files: the three small books in fixtures-kindle were made
// by calibre from one EPUB written for these tests; the rest is built in kindle-file.ts.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { zlibSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { blocksToText, flattenToc, isSpineError, parse, type Book } from '../src'
import { kindleToBook, kindleToEpub, kindleToSpec } from '../src/read/kindle'
import { isWellFormed } from '../src/write/wellFormed'
import { assertChapterPartition } from './checkers'
import { be, bytesOf, codes, headerRecord, huffmanRecords, indexRecords, linkTo, newBook as pagesFile, oldBook, palmFile, stringTable } from './kindle-file'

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

  it('names an entry without a name by its heading, and keeps those below one that is left out', () => {
    const html = '<h1>Part</h1><p>a</p><mbp:pagebreak/><h2>One</h2><p>b</p>'
    const { record, places } = stringTable(['', 'Below'])
    const at = html.indexOf('<h2>')
    const index = indexRecords([[1, 1], [3, 1], [21, 1]], [{ values: { 1: [at], 3: [places[0]] } }, { values: { 1: [99999], 3: [places[0]] } }, { values: { 1: [at], 3: [places[1]], 21: [1] } }], record)
    const { toc } = kindleToSpec(oldBook(html, { ncx: 2 }, index))
    expect(toc?.map(({ label }) => label)).toEqual(['One', 'Below'])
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
    const warnings: string[] = []
    kindleToEpub(oldBook([1, 2, 3, 4, 5, 6].map(story).join('')), { onWarning: ({ message }) => warnings.push(message) })
    expect(warnings).toEqual([])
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

  it('writes a language tag, or takes the number of the header', () => {
    const language = (name: string, locale = 0x407) => kindleToSpec(oldBook('<p>a</p>', { exth: [[524, name]], locale })).metadata.language
    expect(['en_US', 'zh-Hant-TW', 'English', '?'].map((name) => language(name))).toEqual(['en-US', 'zh-Hant-TW', 'de', 'de'])
    // Croatian, Serbian, and Bosnian share the lower part of theirs
    expect([0x1a, 0x41a, 0x81a, 0xc1a, 0x141a].map((locale) => language('?', locale))).toEqual(['hr', 'hr', 'sr', 'sr', 'bs'])
  })

  it('has no author where the file says "Unknown"', () => {
    expect(metadataOf([100, 'Unknown']).authors).toEqual([])
    expect(metadataOf([100, 'Unknown Soldier']).authors).toEqual(['Unknown Soldier'])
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
    expect(xhtml).toContain('<p id="a_b" style="text-align: center">x\u00a0y &amp; z</p><p>c</p><p epub:type="bodymatter">d</p>e a tree <br style="clear: both"/>')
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

describe('what a review found', () => {
  const html = (body: string) => `<html><head><title>x</title></head><body>${body}</body></html>`
  const xhtmlOf = (file: Uint8Array, i = 0) => (kindleToSpec(file).chapters[i].content as { xhtml: string }).xhtml

  it('decodes an entity once', () => {
    const text = '<p>Write &amp;lt;b&amp;gt; and &amp;nbsp; &amp;amp; so on</p>'
    expect(read(text)).toEqual(['Write &lt;b&gt; and &nbsp; &amp; so on'])
    expect(pagesOf(kindleToBook(pagesFile([html(text)])))).toEqual(['Write &lt;b&gt; and &nbsp; &amp; so on'])
  })

  it('unpacks codes longer than a byte', () => {
    const phrases = Array.from({ length: 300 }, (_, i) => ({ text: i === 0 ? '<p>' : `word${i} ` }))
    const file = oldBook(bytesOf(codes(0, 127, 128, 299, 1)), { compression: 17480, huff: [2, 2] }, huffmanRecords(phrases))
    expect(pagesOf(kindleToBook(file))).toEqual(['word127 word128 word299 word1'])
  })

  it('keeps the words of a page without its root, or before it', () => {
    for (const page of ['<body><p>All the words.</p></body>', '<p>All the words.</p>', 'All the words.']) expect(pagesOf(kindleToBook(pagesFile([page])))).toEqual(['All the words.'])
    expect(pagesOf(kindleToBook(pagesFile([`the end of it</p>${html('<p>b</p>')}`])))).toEqual(['the end of it\n\nb'])
  })

  it('keeps a line that holds only a space that does not break', () => {
    expect(page('<p>a</p><p>&nbsp;</p><p>b</p>')).toContain('<p>\u00a0</p>')
  })

  it('reads blocks that the older format does not have as blocks', () => {
    expect(read('<section>one</section><section>two</section><figure>three<figcaption>four</figcaption></figure>')).toEqual(['one\n\ntwo\n\nthree\n\nfour'])
  })

  it('does not cut a character or an entity for a link to a place inside', () => {
    const older = (text: string, at: string, more: number) => {
      const link = (place: number) => `<p><a filepos=${String(place).padStart(10, '0')}>go</a></p>${text}`
      return read(link(bytesOf(link(0).slice(0, link(0).indexOf(at))).length + more))
    }
    expect(older('<p>caf\u00e9 and more</p>', '\u00e9', 1)).toEqual(['go\n\ncaf\u00e9 and more'])
    expect(older('<p>AT&amp;T</p>', '&amp;T', 3)).toEqual(['go\n\nAT&T'])
    const [before, after] = ['<p>caf', '\u00e9 and more</p>']
    const start = '<html><head><title>x</title></head><body>'.length + `<p><a href="${linkTo(0)}">go</a></p>${before}`.length
    const book = kindleToBook(pagesFile([html(`<p><a href="${linkTo(start + 1)}">go</a></p>${before}${after}`)]))
    expect(pagesOf(book)).toEqual(['go\n\ncaf\u00e9 and more'])
    expect(book.resolveAnchor(inlinesOf(book)[0].href!)).toMatchObject({ blockIndex: 1 })
  })

  it('leads a link by name to its page, and leaves words alone that look like one', () => {
    const book = kindleToBook(oldBook('<p><a href="#ch2">go</a> write href="#place5" here</p><mbp:pagebreak/><p><a name="ch2"></a>There</p>'))
    expect(book.resolveAnchor(inlinesOf(book)[0].href!)).toMatchObject({ spineIndex: 1 })
    expect(pagesOf(book)[0]).toBe('go write href="#place5" here')
  })

  it('finds places in pages that do not rise', () => {
    const [first, second] = [html('<p>first in the text</p>'), html(`<p><a href="${linkTo(0)}">go</a></p>`)]
    const book = kindleToBook(pagesFile([first, second], { order: [1, 0] }))
    expect(book.resolveAnchor(inlinesOf(book)[0].href!)).toMatchObject({ spineIndex: 1 })
  })

  it('keeps the words for a missing picture apart', () => {
    expect(read('<p>a<img src="pic.jpg" alt="a tree"/>b</p>')).toEqual(['a a tree b'])
    expect(pagesOf(kindleToBook(pagesFile([html('<p>a<img src="pic.jpg" alt="a tree"/>b</p>')])))).toEqual(['a a tree b'])
  })

  it('reads other code pages, and says so of an unknown one', () => {
    expect(pagesOf(kindleToBook(oldBook(bytesOf('<p>', [0xcf, 0xf0, 0xe8]), { codepage: 1251 })))).toEqual(['При'])
    expect(pagesOf(kindleToBook(oldBook(bytesOf('<p>', [0xe0, 0xe8]), { codepage: 1257 })))).toEqual(['ąč'])
    const warnings: string[] = []
    kindleToBook(oldBook('<p>a', { codepage: 4711 }), { onWarning: ({ message }) => warnings.push(message) })
    expect(warnings).toEqual([expect.stringContaining('cannot decode the code page 4711')])
    const decode = (bytes: Uint8Array, encoding: string) => `${encoding}:${bytes.length}`
    expect(kindleToBook(oldBook('<p>a', { codepage: 4711 }), { decode }).metadata.title).toMatch(/^cp4711:/)
    expect(() => kindleToSpec(oldBook('<p>a'), { onWarning: 'x' as never })).toThrow('onWarning')
    expect(() => kindleToSpec(oldBook('<p>a', { codepage: 4711 }), { decode: (() => 5) as never })).toThrow('decode')
  })

  it('reads plain Palm text by its lines, with the name of the database', () => {
    const file = palmFile([bytesOf(be(1, 2), be(0, 2), be(20), be(1, 2), be(4096, 2), be(0)), bytesOf('One & only.\nTwo <b.')], { type: 'TEXtREAd' })
    const book = kindleToBook(file)
    expect([pagesOf(book), book.metadata.title]).toEqual([['One & only.\n\nTwo <b.'], 'small_book'])
  })

  it('has no scripts', () => {
    const xhtml = xhtmlOf(pagesFile([html('<script src="cs.js"></script><script>a < b</script><p onclick="x()"><a href="javascript:x()">a</a></p>')]))
    expect(xhtml).toContain('<body><p><a>a</a></p></body>')
  })

  it('takes no options for options that are null', () => {
    expect(kindleToSpec(oldBook('<p>a'), null as never).chapters).toHaveLength(1)
  })
})

describe('more of the formats', () => {
  const html = (body: string, head = '') => `<html><head>${head}</head><body>${body}</body></html>`

  it('fonts that are packed and scrambled', () => {
    const font = bytesOf('OTTO', Array.from({ length: 2000 }, (_, i) => i % 7))
    const packed = zlibSync(font)
    const key = [9, 8, 7, 6]
    const record = bytesOf('FONT', be(font.length), be(3), be(28), be(4), be(24), key, packed.map((byte, i) => (i < 1040 ? byte ^ key[i % 4] : byte)))
    const book = kindleToBook(pagesFile([html('<p>a</p>', '<link rel="stylesheet" href="kindle:flow:0001?mime=text/css"/>')], { flows: ['@font-face{src:url(kindle:embed:0001)}'], others: [record] }))
    expect(book.openResource('fonts/00001.otf')).toEqual(font)
  })

  it('drawings in a part of the text, with their pictures', () => {
    const drawing = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="kindle:embed:0001?mime=image/gif"/></svg>'
    const book = kindleToBook(pagesFile([html('<p><img src="kindle:flow:0001?mime=image/svg+xml" alt="a map"/></p>')], { flows: [drawing], others: [bytesOf('GIF89a', new Uint8Array(20))] }))
    expect(inlinesOf(book)[0]).toMatchObject({ src: 'images/drawing1.svg', alt: 'a map' })
    expect(book.openTextResource('images/drawing1.svg')).toContain('xlink:href="../images/00001.gif"')
  })

  it('fixed pages with their size, read from right to left', () => {
    const file = pagesFile([html('<p>a</p>')], { fields: { exth: [[122, 'true'], [307, '800x1200'], [527, 'rtl'], [105, 'Maps; Hills;Maps'], [109, 'Free'], [104, '9780000000002']] } })
    const book = kindleToBook(file)
    expect(book.pageProgression).toBe('rtl')
    expect(book.metadata.properties['rendition:layout']).toEqual(['pre-paginated'])
    expect(book.openTextResource(book.spine[0].href)).toContain('<meta name="viewport" content="width=800, height=1200"/>')
    expect(book.metadata.subjects.map(({ value }) => value)).toEqual(['Maps', 'Hills'])
    expect(book.metadata.rights).toBe('Free')
  })

  it('the places that the guide names, and the contents page among them', () => {
    const pages = [html('<p>Cover</p>'), html(`<p><a href="${linkTo(0)}">Front</a></p><p><a href="PLACE">Text</a></p>`), html('<h1>One</h1><p>b</p>')]
    const start = (i: number) => pages.slice(0, i).join('').length - 'PLACE'.length * (i > 1 ? 1 : 0) + (i > 1 ? linkTo(0).length : 0)
    pages[1] = pages[1].replace('PLACE', linkTo(start(2)))
    const { record, places } = stringTable(['Contents', 'Begin'])
    const guide = indexRecords([[1, 1], [6, 2]], [{ label: 'toc', values: { 1: [places[0]], 6: [0, pages[0].length] } }, { label: 'text', values: { 1: [places[1]], 6: [0, start(2)] } }], record)
    const file = pagesFile(pages, { others: guide, fields: { firstImage: undefined } })
    // the header has no field for the guide in the builder: it stands at 260
    const header = ((file[78] << 24) | (file[79] << 16) | (file[80] << 8) | file[81]) >>> 0
    file.set(be(7), header + 260)
    const book = kindleToBook(file)
    expect(book.toc.map(({ label, href }) => [label, book.resolveAnchor(href)?.spineIndex])).toEqual([['Front', 0], ['Text', 2]])
    expect(book.landmarks.map(({ label, href }) => [label, book.resolveAnchor(href)?.spineIndex])).toEqual([['Begin', 2]])
  })

  it('the newer half of a file that holds both, with the cover of the older, unless it is encrypted', () => {
    const [older, newer] = [(encryption: number) => [headerRecord({ exth: [[121, be(2)], [201, be(0)]], firstImage: 9 }), bytesOf('<p>old</p>'), headerRecord({ version: 8, encryption })], bytesOf('<html><body><p>new</p></body></html>')]
    const file = (encryption: number) => palmFile([...older(encryption), newer, ...Array.from({ length: 5 }, () => new Uint8Array(4)), bytesOf('GIF89a', new Uint8Array(9))])
    const book = kindleToBook(file(0))
    expect([pagesOf(book), book.cover()?.href]).toEqual([['new'], 'images/00001.gif'])
    expect(codeOf(() => kindleToBook(file(2)))).toBe('drm_encrypted')
  })

  it('tables, lists, and headings of the older one', () => {
    expect(page('<table><tr><td colspan="2" rowspan=3>a</td></tr></table>')).toContain('<td colspan="2" rowspan="3">a</td>')
    expect(page('<ol start="4"><li>a</li></ol>')).toContain('<ol start="4">')
    const file = oldBook('<html><head><title>no</title><guide></guide></head><body><h2>One<br/>Two</h2><p>a</p><mbp:pagebreak/><h2>Three</h2></body></html>')
    expect(kindleToSpec(file).chapters.map(({ title }) => title)).toEqual(['One Two', 'Three'])
  })

  it('pages that repeat what a page has once, or miss what it needs', () => {
    const { content } = kindleToSpec(pagesFile([html('<p>a</p><body><p>b</p></body><a href="old.html">c</a>', '<meta charset="x"/><meta http-equiv="Content-Type" content="text/html"/><meta http-equiv="Content-Style-Type" content="text/css"/><link rel="stylesheet" href="old.css"/>')])).chapters[0]
    const { xhtml } = content as { xhtml: string }
    expect(xhtml).toContain('<head><meta charset="utf-8"/><title>A Small Book</title></head><body><p>a</p><p>b</p><a>c</a></body>')
  })
})

describe('what a second review found', () => {
  const html = (body: string, head = '<title>t</title>') => `<html><head>${head}</head><body>${body}</body></html>`
  const BREAK = '<mbp:pagebreak/>'
  const PARA = 'It was a bright cold day in April, and the clocks were striking thirteen again.'
  const xhtml = (file: Uint8Array, i = 0): string => {
    const { content } = kindleToSpec(file).chapters[i]
    return !Array.isArray(content) && 'xhtml' in content ? content.xhtml : JSON.stringify(content)
  }
  const palmText = (text: string, position = 0) => palmFile([bytesOf(be(1, 2), be(0, 2), be(text.length), be(1, 2), be(4096, 2), be(position)), bytesOf(text)], { type: 'TEXtREAd' })
  /** The first of two pages, which links to where `needle` stands in the second. */
  const leadTo = (second: string, needle: string, more = 0) => {
    const first = html(`<p><a href="${linkTo(0)}">go</a></p>`)
    return pagesFile([first.replace(linkTo(0), linkTo(bytesOf(first).length + bytesOf(second.slice(0, second.indexOf(needle))).length + more)), second])
  }

  it('takes only tags for tags in plain Palm text', () => {
    expect(pagesOf(kindleToBook(palmText('One\nWrite to <bob@example.org> or if a<b and b>c\nThree')))).toEqual(['One\n\nWrite to <bob@example.org> or if a<b and b>c\n\nThree'])
    expect(pagesOf(kindleToBook(palmText('<p align="left">One<br>Two</p><b>x</b>')))).toEqual(['One\nTwo\n\nx'])
    // where someone stopped reading is no encryption, and a name of nothing no title
    const file = palmText('One', 70_000)
    file.fill(0, 0, 32)
    expect(kindleToBook(file).metadata.title).toBe('Untitled')
  })

  it('keeps links and paragraphs behind many tags that were never closed', () => {
    const last = '<p>See <a href="https://example.org/">our site</a> and <b>this</b>.</p>'
    for (const tag of ['<i>', '<font size="3">']) expect(xhtml(oldBook(html(`${tag}<p>${PARA}</p>`.repeat(2000) + last)))).toContain('<a href="https://example.org/">our site</a>')
    const many = Array.from({ length: 40 }, (_, i) => `<font color="#0000${10 + i}">`).join('')
    expect(xhtml(oldBook(html(`${many}${last}`)))).toMatch(/<a href="https:\/\/example.org\/">.*our site/)
    expect(read(html('<div><p>alpha</p><p>beta</p>'.repeat(300)))[0].split('\n\n')).toHaveLength(600)
    expect(read(html(`<h2>Title</h2><h2>${`<p>${PARA}</p>`.repeat(120)}<h2>Next</h2><p>two</p>`))[0].split('\n\n').length).toBeGreaterThan(100)
  })

  it('ends a format once for each time it began', () => {
    expect(page('<p><b>a<b>b</b>c</b>d</p>')).toContain('<b>abc</b>d')
    expect(page('<b><p>a<b>b</p></b><p>c</p>')).toContain('<p>c</p>')
  })

  it('makes a contents list of links by name, and of none that lead out', () => {
    const text = (at: number) => `<html><head><guide><reference type="toc" title="Contents" filepos=${String(at).padStart(10, '0')} /></guide></head><body><p>Contents</p><p><a href="#c1">One</a></p><p><a href="#c2">Two</a></p><p><a href="https://example.org/">Shop</a></p>${BREAK}<p><a name="c1"></a>one</p>${BREAK}<p><a name="c2"></a>two</p></body></html>`
    const book = kindleToBook(oldBook(text(text(0).indexOf('<p>Contents'))))
    expect(book.toc.map(({ label, href }) => [label, book.resolveAnchor(href)?.spineIndex])).toEqual([['One', 1], ['Two', 2]])
  })

  it('does not write into a comment, or into a value with a `>`', () => {
    const older = (rest: string, at: string) => {
      const link = (place: number) => `<p><a filepos=${String(place).padStart(10, '0')}>go</a></p>`
      return read(link(link(0).length + rest.indexOf(at) + at.length) + rest)[0]
    }
    expect(older('<p>one</p><!-- <p>old</p> --><p>two</p><p>three</p>', 'old</p> ')).toBe('go\n\none\n\ntwo\n\nthree')
    expect(older('<p title="a > b">one</p><p>two</p>', 'a > ')).toBe('go\n\none\n\ntwo')
    const second = html('<p>one</p><!-- <p>old</p> --><p>two</p><p>three</p>')
    expect(pagesOf(kindleToBook(leadTo(second, ' --><p>two', 3)))[1]).toBe('one\n\ntwo\n\nthree')
  })

  it('tells a name like that of a place from the place', () => {
    const text = (place: number) => `<p><a filepos=${String(place).padStart(10, '0')}>go</a> one</p>${BREAK}<p>two TARGET</p>${BREAK}<p><a name="place${place}"></a>three</p><p><a href="#place${place}">by name</a></p>`
    let place = 0
    for (let i = 0; i < 3; i++) place = text(place).indexOf('<p>two')
    const book = kindleToBook(oldBook(text(place)))
    const [link, byName] = inlinesOf(book).filter(({ kind }) => kind === 'link')
    expect(book.resolveAnchor(link.href!)).toMatchObject({ spineIndex: 1 })
    expect(book.resolveAnchor(byName.href!)).toMatchObject({ spineIndex: 2, blockIndex: 0 })
  })

  it('finds names with spaces and signs, the one on the same page first, and the last of all', () => {
    const book = kindleToBook(oldBook(`<p><a href="#Chapter 1">1</a> <a href="#R&amp;D">2</a> <a href="#Ch%C3%A9ri">3</a> <a href="#x">4</a> <a href="#end">5</a></p><p><a name="x"></a>here</p>${BREAK}<p><a name="Chapter 1"></a>a</p><p><a name="R&amp;D"></a>b</p><p><a name="Ch\u00e9ri"></a>c</p><p><a name="x"></a>d</p>${BREAK}<a name="end"></a>`))
    expect(inlinesOf(book).filter(({ kind }) => kind === 'link').map(({ href }) => { const at = book.resolveAnchor(href!); return [at?.spineIndex, at?.blockIndex] })).toEqual([[1, 0], [1, 1], [1, 2], [0, 1], [1, expect.any(Number)]])
  })

  it('hands the ids of a blank page to the next', () => {
    const book = kindleToBook(oldBook(`<p><a href="#x">go</a></p>${BREAK}<p id="x"></p>${BREAK}<p>there</p>`))
    expect(book.resolveAnchor(inlinesOf(book)[0].href!)).toMatchObject({ spineIndex: 1 })
  })

  it('keeps the numbers of list items', () => {
    expect(page('<ol><li value="5">five</li><li value="6">six</li></ol>')).toMatch(/<li value="5">five<\/li>\s*<li value="6">/)
  })

  it.each([
    ['two bodies', '<html><head></head><body><p>A</p></body><body><p>B</p></body></html>', 'A\n\nB'],
    ['a head without a root', '<head><title>T</title></head><body><p>A</p></body>', 'A'],
    ['words above and no body', 'words above<html><p>A</p></html>', 'words above\n\nA'],
    ['two heads', '<html><head></head><head><title>x</title></head><body><p>A</p></body></html>', 'A'],
    ['a script that writes one', html('<p>A</p><script>document.write("<script><p>no</p>")</script><p>B</p>'), 'A\n\nB'],
    ['a script in the head', html('<p>A</p>', '<script>var a = "<p>"</script><title>t</title>'), 'A'],
    ['words below', '<html><head></head><body><p>A</p></body></html><p>B</p>', 'A\n\nB'],
  ])('puts a page right that has %s', (_, source, words) => {
    const file = pagesFile([source])
    expect(isWellFormed(xhtml(file), false)).toBe(true)
    expect(xhtml(file).match(/<(?:head|title|body)>/g)).toEqual(['<head>', '<title>', '<body>'])
    expect(pagesOf(kindleToBook(file))).toEqual([words])
  })

  it('leads to ids with signs, and to what is left out', () => {
    for (const [body, needle] of [['<p>x</p><p id="a&amp;b">target</p>', '<p id'], ['<p>x</p><img id="pic" src="gone.png" alt="x"/><p>after</p>', '<img'], ['<p id="place66">x</p><p>target</p>', '<p>target']]) {
      const book = kindleToBook(leadTo(html(body), needle))
      const at = book.resolveAnchor(inlinesOf(book).find(({ kind }) => kind === 'link')!.href!)
      expect([body, at?.spineIndex, at?.blockIndex]).toEqual([body, 1, 1])
      expect(at?.id).toBeDefined()
    }
  })

  it('finds places behind the first page where pages do not rise', () => {
    const second = html('<p>second in the text</p>')
    const [last, first] = [html(`<p>last</p><p><a href="${linkTo(0)}">go</a></p>`), html('<p>first in the book</p>')]
    // in the text: last, first, second; in the book: first, second, last
    const at = bytesOf(last).length
    const book = kindleToBook(pagesFile([last.replace(linkTo(0), linkTo(at)), first, second], { order: [1, 2, 0] }))
    expect(book.resolveAnchor(inlinesOf(book).find(({ kind }) => kind === 'link')!.href!)).toMatchObject({ spineIndex: 0 })
  })

  it('leaves names alone that are not one person turned round', () => {
    const authors = (name: string) => kindleToSpec(oldBook('<p>x</p>', { exth: [[100, name]] })).metadata.authors
    for (const name of ['John Smith, Jane Doe', 'A University Press, USA', 'Li, Bo; Doe, Jane', 'A Very Long Institute, Paris']) expect(authors(name)).toEqual([name])
    expect(authors('Tolkien, J. R. R.')).toEqual([{ name: 'J. R. R. Tolkien', fileAs: 'Tolkien, J. R. R.' }])
    expect(authors('van der Berg, Jan')).toEqual([{ name: 'Jan van der Berg', fileAs: 'van der Berg, Jan' }])
  })

  it('cuts a long title between characters', () => {
    const { title } = kindleToSpec(oldBook('<p>x</p>', { exth: [[503, 'a'.repeat(999) + '\u{1F600}b']] })).metadata
    expect(title).toBe('a'.repeat(999))
  })

  it('looks for chapters in long books, whatever cut their pages, and in short ones takes the pages', () => {
    const text = (paragraphs: number) => Array.from({ length: 12 }, (_, i) => `<p>Chapter ${i + 1}</p>${`<p>${PARA}</p>`.repeat(paragraphs)}${i % 2 ? BREAK : ''}`).join('')
    const chapters = (paragraphs: number) => kindleToBook(oldBook(text(paragraphs))).chapters().map(({ title }) => title)
    expect(chapters(160)).toEqual(Array.from({ length: 12 }, (_, i) => `Chapter ${i + 1}`))
    expect(chapters(20)).toEqual(Array.from({ length: 6 }, (_, i) => `Section ${i + 1}`))
    const styled = pagesFile([html('<p>a</p>'), html('<p>b</p>')], { flows: ['p { margin: 0 } '.repeat(12_000)] })
    expect(kindleToBook(styled).chapters()).toHaveLength(2)
  })

  it('has no addresses that run something', () => {
    const file = pagesFile([html('<form action="javascript:a()"><button formaction=" JavaScript:b()">b</button></form><iframe src="javascript:c()"></iframe>', '<meta http-equiv="refresh" content="0;url=javascript:d()"/>')])
    expect(xhtml(file)).not.toMatch(/javascript/i)
  })
})
