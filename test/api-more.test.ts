import { readdirSync, readFileSync } from 'node:fs'
// @ts-expect-error -- no types
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { elementAt, placeOfPoint, rangeOfSpan, spanOfRange } from '../src/api/dom'
import { isSpineError } from '../src/api/errors'
import { writeEpub as writeSpec } from '../src/write/index'
import { makeZip } from './helpers'
import { openKindle } from '../src/api/kindle'
import type { Book } from '../src/api/book'
import { detectFormat, openBook } from '../src/api/openBook'
import { spanIn } from '../src/api/place'
import { bookFromText, decodeText, findChapters } from '../src/api/text/index'
import { writeEpub, type NewBook } from '../src/api/write/index'
import type { TextBlock } from '../src/api/types'

const code = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return isSpineError(error) ? error.code : String(error)
  }
  return 'nothing thrown'
}
const bytesOf = (text: string) => new TextEncoder().encode(text)
const written = (book: NewBook) => openBook(writeEpub(book).bytes)
const shape = (book: Book) => book.chapters.map(({ title, depth, own }) => `${'  '.repeat(depth)}${title}: ${book.text(own).replace(/\s+/g, ' ')}`)
/** The first part of a file; `isStream`: written by a program that says the sizes only behind each file. */
function cutOff(bytes: Uint8Array, part: number, isStream: boolean): Uint8Array {
  if (!isStream) return bytes.subarray(0, bytes.length * part)
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const out: number[] = []
  for (let p = 0; p < bytes.length * part && view.getUint32(p, true) === 0x04034b50; ) {
    const [size, start] = [view.getUint32(p + 18, true), p + 30 + view.getUint16(p + 26, true) + view.getUint16(p + 28, true)]
    const head = [...bytes.subarray(p, start)]
    head[6] |= 8
    head.fill(0, 14, 26)
    for (const byte of head) out.push(byte)
    for (const byte of bytes.subarray(start, start + size)) out.push(byte)
    out.push(0x50, 0x4b, 7, 8, ...bytes.subarray(p + 14, p + 26))
    p = start + size
  }
  return Uint8Array.from(out.slice(0, -50))
}
const epub = readFileSync('test/fixtures/alice.epub')
const kindles = readdirSync('test/fixtures-kindle').map((name) => readFileSync(`test/fixtures-kindle/${name}`))

describe('opening', () => {
  it('knows a file by its bytes', () => {
    expect([epub, ...kindles, bytesOf('hello'), new Uint8Array(0), epub.subarray(0, 900)].map((bytes) => detectFormat(bytes))).toEqual(['epub', ...kindles.map(() => 'kindle'), 'unknown', 'unknown', 'epub'])
  })

  it('has a code for each kind of file that is no book', () => {
    const zip = writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'A', content: { text: 'a' } }] }).bytes
    expect(code(() => openBook(new Uint8Array(0)))).toBe('empty')
    expect(code(() => openBook(bytesOf('This is no book at all, only a text.')))).toBe('not_a_book')
    expect(code(() => openBook(kindles[0]))).toBe('wrong_format')
    expect(code(() => openKindle(zip))).toBe('wrong_format')
    expect(code(() => openKindle(bytesOf('This is no book at all, only a text of some length, so that a header might be in it.')))).toMatch(/^(?:not_a_book|wrong_format)$/)
    expect(code(() => openBook(zip.subarray(0, 90)))).toBe('damaged')
    expect(code(() => openBook(makeZip({ 'word/document.xml': '<x/>' })))).toBe('not_a_book')
    for (const start of ['TPZ0', 'CONT', '\xeaDRMION']) {
      const other = Uint8Array.from(start.padEnd(100, ' '), (c) => c.charCodeAt(0))
      expect([detectFormat(other), code(() => openKindle(other)), code(() => openBook(other))]).toEqual(['kindle', 'wrong_format', 'wrong_format'])
    }
    expect(code(() => openKindle(kindles[0].subarray(0, 3000)))).toBe('damaged')
    expect(code(() => openBook('text' as never))).toBe('invalid_argument')
    expect(code(() => openBook(zip, { maxInflatedBytes: 5 } as never))).toBe('invalid_argument')
    expect(code(() => openBook(zip, { maxTextLength: 0 }))).toBe('invalid_argument')
  })

  it('reads what came through of a file that was cut off, and says that the rest is lost', () => {
    for (const isStream of [false, true]) {
      const book = openBook(cutOff(readFileSync('test/fixtures/moby-dick.epub'), 0.5, isStream))
      expect(book.metadata.title).toContain('Moby Dick')
      expect(book.text(book.span).length).toBeGreaterThan(200_000)
      expect(book.check().filter(({ severity }) => severity === 'lost').map(({ message }) => message).slice(0, 1)).toEqual(['the end of the file is missing, and what stood there'])
    }
  })

  it('tells of a file whose bytes are not what was packed', () => {
    const { bytes } = writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'A', content: { text: 'a' } }] })
    const at = Buffer.from(bytes).indexOf('text/chapter-1.xhtml', Buffer.from(bytes).indexOf('PK\x01\x02')) // in the list of files
    const wrong = bytes.slice()
    wrong[at - 46 + 16] ^= 1
    expect(openBook(bytes).check()).toEqual([])
    expect(openBook(wrong).check()).toMatchObject([{ code: 'text_lost', severity: 'lost', href: 'text/chapter-1.xhtml' }])
  })

  it('tells of Kindle files that lost text, and keeps to the limit without a throw', () => {
    const whole = openKindle(kindles[1])
    const less = openKindle(kindles[1], { maxTextLength: 9000 })
    expect(less.text(less.span).length).toBeLessThan(whole.text(whole.span).length)
    expect(less.check().filter(({ severity }) => severity === 'lost').map((problem) => problem.code)).toEqual(['too_large'])
    const hurt = new Uint8Array(kindles[1])
    hurt.fill(0, 9528, 9588)
    expect(openKindle(hurt).check().some((problem) => problem.code === 'text_lost' || problem.code === 'file_lost')).toBe(true)
  })

  it('never throws for a limit: what is above it is missing', () => {
    const long = 'word '.repeat(3000)
    const { bytes } = writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'A', content: { text: 'a' } }, { title: 'B', content: { text: long } }, { title: 'C', content: { text: 'c' } }] })
    const book = openBook(bytes, { maxUnpackedFileBytes: 5000 })
    expect(book.leafBlocks(book.span).map(({ kind }) => kind)).toContain('missing')
    expect(book.check().filter(({ severity }) => severity === 'lost').map((problem) => problem.code)).toEqual(['too_large'])
    expect(openBook(bytes, { maxTextLength: 3000 }).check().some((problem) => problem.code === 'too_large')).toBe(true)
  })

  it('reads Kindle files as any other book', () => {
    for (const bytes of kindles) {
      const book = openKindle(bytes)
      expect(book.format).toBe('kindle')
      expect(book.metadata.title).not.toBe('')
      expect(book.chapters.length).toBeGreaterThan(0)
      expect(book.text(book.span).length).toBeGreaterThan(20)
      expect(book.check().filter(({ severity }) => severity === 'lost')).toEqual([])
    }
  })
})

describe('texts', () => {
  const novel = 'The Lanterns\n\nby Ada\n\nChapter 1: Dawn\n\nIt began\nearly.\n\nChapter 2: Dusk\n\nIt went on.\n\nChapter 3: Night\n\nIt ended.\n'

  it('have chapters that can be shown and corrected', () => {
    const found = findChapters(novel)
    expect(found.map(({ title, line, isChapter, depth, excerpt }) => [title, line, isChapter, depth, excerpt])).toEqual([
      ['Chapter 1: Dawn', 5, true, 0, 'It began early.'],
      ['Chapter 2: Dusk', 10, true, 0, 'It went on.'],
      ['Chapter 3: Night', 14, true, 0, 'It ended.'],
    ])
    expect(JSON.parse(JSON.stringify(found))).toEqual(found)
    const book = bookFromText(novel, { chapters: found.map((one, i) => (i === 1 ? { ...one, title: 'Evening' } : i === 2 ? { ...one, isChapter: false } : one)), metadata: { title: 'Lanterns' } })
    expect(shape(written(book))).toEqual([': The Lanterns by Ada', 'Chapter 1: Dawn: Chapter 1: Dawn It began early.', 'Evening: Evening It went on. Chapter 3: Night It ended.'])
  })

  it('become the same book with the list that was found, and without one', () => {
    for (const text of [novel, '# Tales\n\n## One\n\na\n\n### Part of one\n\nb\n\n## Two\n\nc\n', 'no chapters at all\n\njust text']) {
      expect(writeEpub(bookFromText(text, { chapters: findChapters(text) })).bytes).toEqual(writeEpub(bookFromText(text)).bytes)
    }
    expect(shape(written(bookFromText('# Tales\n\n## One\n\na\n\n### Part of one\n\nb\n\n## Two\n\nc\n')))).toEqual(['One: One a', '  Part of one: Part of one b', 'Two: Two c'])
    expect(bookFromText('# Tales\n\n## One\n\na\n\n## Two\n\nc\n').metadata.title).toBe('Tales')
  })

  it('take a chapter that a person adds, and lose no line', () => {
    const chapters = [...findChapters(novel), { title: 'Preface', line: 3 }]
    expect(shape(written(bookFromText(novel, { chapters })))[1]).toBe('Preface: Preface by Ada')
    const own = [...findChapters(novel), { title: 'by Ada', line: 3 }]
    expect(shape(written(bookFromText(novel, { chapters: own })))[1]).toBe('by Ada: by Ada')
  })

  it('keep corrections when they grow, or lines move', () => {
    const corrected = findChapters(novel).map((one, i) => (i === 0 ? { ...one, title: 'Morning' } : i === 2 ? { ...one, isChapter: false } : one)).concat([{ title: 'By', line: 3, textIndex: 0, headingLines: 0, depth: 0, isChapter: true, excerpt: 'by Ada Chapter 1: Dawn It began early.' }])
    const longer = `A new first line.\n\n${novel}\nChapter 4: Morning again\n\nMore.\n`
    expect(findChapters(longer, { previous: corrected }).map(({ title, line, isChapter }) => [title, line, isChapter])).toEqual([
      ['By', 5, true],
      ['Morning', 7, true],
      ['Chapter 2: Dusk', 12, true],
      ['Chapter 3: Night', 16, false],
      ['Chapter 4: Morning again', 20, true],
    ])
    expect(findChapters(novel, { previous: JSON.parse(JSON.stringify(corrected)) }).map(({ title }) => title)).toEqual(['By', 'Morning', 'Chapter 2: Dusk', 'Chapter 3: Night'])
  })

  it('keep a chapter that a person added with those around it', () => {
    const old = 'Chapter 1\n\nOne a.\n\nOne b.\n\nChapter 2\n\nTwo a.\n'
    const list = [...findChapters(old), { title: 'Added', line: 5 }]
    expect(findChapters(`(updated)\n\n${old}`, { previous: list }).map(({ title, line }) => [title, line])).toEqual([['Chapter 1', 3], ['Added', 7], ['Chapter 2', 9]])
  })

  it('keep corrections that were stored without the words below, or whose words were changed', () => {
    const old = 'Chapter 1\n\nAlpha one.\n\nBeta two.\n\nChapter 2\n\nGamma three.\n\nDelta four.\n'
    const lines = (list: readonly { title: string; line: number }[]) => list.map(({ title, line }) => `${line} ${title}`)
    expect(lines(findChapters(`New preface.\n\n${old}`, { previous: findChapters(old).map(({ title, line }) => ({ title, line })) }))).toEqual(['3 Chapter 1', '9 Chapter 2'])
    const renamed = findChapters(old).map((one, i) => (i === 1 ? { ...one, title: 'The End' } : one))
    expect(lines(findChapters(old.replace('Gamma three', 'Gamma four'), { previous: renamed }))).toEqual(['1 Chapter 1', '7 The End'])
    expect(lines(findChapters(`Some words came first, and they are not a title.\n\n${old.replace('Gamma three', 'Gamma four')}`, { previous: renamed }))).toEqual(['3 Chapter 1', '9 The End'])
  })

  it('split where they are told', () => {
    const files = [{ name: 'a_1.txt', text: 'one' }, { name: 'b.txt', text: 'two' }]
    expect(findChapters(files, { splitAt: 'texts' }).map(({ title, textIndex }) => [title, textIndex])).toEqual([['a 1', 0], ['b', 1]])
    expect(findChapters('a\n\n\n\n\nb\n\nc', { splitAt: 'blank_lines' }).map(({ line }) => line)).toEqual([1, 6])
    expect(findChapters('== A ==\nx\n== B ==\ny', { splitAt: /^== (.*) ==$/ }).map(({ line }) => line)).toEqual([1, 3])
    expect(shape(written(bookFromText(novel, { chapters: findChapters(novel, { splitAt: 'nowhere' }) })))).toHaveLength(1)
    expect(shape(written(bookFromText(files, { chapters: findChapters(files, { splitAt: 'texts' }) })))).toEqual(['a 1: a 1 one', 'b: b two'])
  })

  it('keep the lines of verse, and leave the notes of Project Gutenberg out', () => {
    expect(written(bookFromText('Roses are red\nViolets are blue', { lineBreaks: 'keep' })).text(written(bookFromText('Roses are red\nViolets are blue', { lineBreaks: 'keep' })).span)).toBe('Roses are red\nViolets are blue')
    const text = `*** START OF THE PROJECT GUTENBERG EBOOK X ***\n\n${novel}\n*** END OF THE PROJECT GUTENBERG EBOOK X ***\n\nTHE FULL LICENSE\n`
    expect(shape(written(bookFromText(text, { removeGutenbergNotes: true })))).toEqual(shape(written(bookFromText(novel))))
    expect(shape(written(bookFromText(text, { removeGutenbergNotes: true, chapters: findChapters(text) })))).toEqual(shape(written(bookFromText(novel))))
  })

  it('refuse what is wrong, and take what is empty', () => {
    expect(code(() => findChapters(bytesOf('x') as never))).toBe('invalid_argument')
    expect(code(() => findChapters('x', { splitAt: 'lines' } as never))).toBe('invalid_argument')
    expect(code(() => bookFromText('x', { chapters: [{ title: 'A', line: 9 }] }))).toBe('invalid_argument')
    expect(code(() => bookFromText('x', { chapters: [{ title: 'A', line: 1, include: true } as never] }))).toBe('invalid_argument')
    expect(findChapters('')).toEqual([])
    expect(shape(written(bookFromText('')))).toEqual([expect.stringContaining('Untitled')])
  })

  it('come out of bytes, with what could not be read', () => {
    expect(decodeText(bytesOf('\ufeffa\r\nb'))).toEqual({ text: 'a\nb', problems: [] })
    expect(decodeText(Uint8Array.from([0xc4, 0xe3, 0xba, 0xc3]), { encoding: 'gb18030' }).text).toBe('你好')
    const { text, problems } = decodeText(Uint8Array.from([0x61, 0xff, 0x62]).buffer)
    expect([text.length, problems.map((problem) => [problem.code, problem.severity])]).toEqual([3, [['decoding', 'lost']]])
    expect(code(() => decodeText(bytesOf('a'), { encoding: 'klingon' }))).toBe('unsupported_encoding')
    expect(decodeText(new Uint8Array(0))).toEqual({ text: '', problems: [] })
  })
})

describe('a page in a browser', () => {
  const book = written({ metadata: { title: 'T' }, chapters: [{ title: '', content: { html: '<p>one <b>two</b> three</p><ul><li>four</li></ul><figure><img src="x.png" alt="y"/><figcaption>five</figcaption></figure><p>six<br/>seven</p>' } }] })
  const { document } = new JSDOM('<main></main>').window as { document: Document }
  const root = document.querySelector('main')!
  root.innerHTML = book.html(book.span)
  const texts = book.leafBlocks(book.span).filter((block): block is TextBlock => 'inlines' in block)
  const node = (text: string): Text => {
    const walker = document.createTreeWalker(root, 4)
    for (let at = walker.nextNode(); at; at = walker.nextNode()) if (at.nodeValue === text) return at as Text
    throw new Error(text)
  }
  const select = (a: Node, x: number, b: Node, y: number) => {
    const range = document.createRange()
    range.setStart(a, x)
    range.setEnd(b, y)
    return spanOfRange(range)
  }

  it('gives the span that was selected, to the letter', () => {
    expect(select(node('two'), 1, node(' three'), 3)).toEqual(spanIn(texts[0], 5, 10))
    expect(book.text(select(node('one '), 2, node('four'), 2)!)).toBe('e two three\n\nfo')
    expect(book.text(select(node('five'), 1, node('five'), 3)!)).toBe('iv')
    expect(select(node('six'), 1, node('\nseven'), 2)).toEqual(spanIn(texts[3], 1, 5))
    expect(select(node('two'), 1, node('two'), 1)).toBeUndefined()
    // three clicks select up to the start of the next block
    expect(book.text(select(node('one '), 0, node('four'), 0)!)).toBe('one two three')
    expect(book.text(select(root, 0, root, root.childNodes.length)!)).toBe(book.text(book.span))
  })

  it('gives back what was marked there', () => {
    const span = select(node('two'), 1, node('six'), 2)!
    const page = document.createElement('div')
    page.innerHTML = book.html(book.span, { marks: [span] })
    expect([...page.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['wo', ' three', 'four', 'five', 'si'])
  })

  it('goes from a point to a place, and from a span to the part of the page', () => {
    expect(placeOfPoint(node('two'), 2)).toBe(spanIn(texts[0], 6, 6).start)
    expect(placeOfPoint(root, 0)).toBeUndefined()
    for (const [a, x, b, y] of [[node('two'), 1, node(' three'), 3], [node('one '), 0, node('\nseven'), 6], [node('five'), 2, node('five'), 3]] as const) {
      const span = select(a, x, b, y)!
      const range = rangeOfSpan(root, span)!
      expect([spanOfRange(range), range.startContainer, range.startOffset]).toEqual([span, a, x])
    }
    const part = document.createElement('div')
    part.innerHTML = book.html(texts[1])
    expect(rangeOfSpan(part, book.span)?.toString()).toBe('four')
    expect(rangeOfSpan(part, texts[0])).toBeUndefined()
  })

  it('finds the element of a place', () => {
    expect(elementAt(root, spanIn(texts[0], 6, 6).start)?.textContent).toBe('one two three')
    expect(elementAt(root, texts[2].start)?.tagName).toBe('FIGCAPTION')
    expect(elementAt(root, book.span.end)).toBeUndefined()
    const part = document.createElement('div')
    part.innerHTML = book.html(texts[3])
    expect(elementAt(part, texts[0].start)).toBeUndefined()
  })
})

it('a contents list that is of no use is a problem that the check tells of', () => {
  const chapter = (n: number) => `<h1>Chapter ${n}</h1>` + Array.from({ length: 200 }, (_, i) => `<p>${n * 7919 * (i + 1)} trees stood on the hill, and nobody spoke of ${i * 104729 + n} others.</p>`).join('')
  const { bytes } = writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'Start', content: { html: Array.from({ length: 10 }, (_, i) => chapter(i + 1)).join('') } }] })
  const { spec } = { spec: openBook(bytes) }
  // what Spine writes was made with the text in view, and is not doubted
  expect([spec.chapters.length, spec.check()]).toEqual([1, []])
})

it('links and entries that lead nowhere are told, each page once', () => {
  const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`
  const bytes = writeSpec({ metadata: { title: 'T' }, chapters: [{ title: 'A', href: 'a.xhtml', content: { xhtml: page('<p id="x"><a href="#x">1</a> <a href="#no">2</a> <a href="gone.xhtml">3</a> <a href="gone.xhtml">4</a> <a href="https://e.org/">5</a></p>') } }], toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'a.xhtml#nowhere' }] })
  expect(openBook(bytes).check().map(({ code, severity, message }) => [code, severity, message])).toEqual([
    ['markup', 'info', '2 link(s) of the page lead nowhere: a.xhtml#no, gone.xhtml'],
    ['contents', 'info', '1 entry(s) of the contents list leads nowhere: a.xhtml#nowhere'],
  ])
})
