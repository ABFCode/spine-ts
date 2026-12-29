// What an app gives to make a book, or to change one, is what a reader finds in it: every field of a new book,
// the metadata of a book that has much of it, blocks of every kind, chapters of other books, and plain texts.
import { describe, expect, it } from 'vitest'
import type { Book } from '../src/api/book'
import { isSpineError } from '../src/api/errors'
import { openBook } from '../src/api/openBook'
import { bookFromText, decodeText, findChapters, type FindOptions, type TextChapter, type TextSource } from '../src/api/text/index'
import { editBook, takeChapters, writeEpub, type DraftMetadata, type NewBlock, type NewBook, type NewChapter, type NewMetadata } from '../src/api/write/index'
import type { MetadataElement } from '../src/api/epub'
import { writeEpub as writeSpec, type EpubSpec, type TocEntrySpec } from '../src/write/index'
import { CONTAINER_XML, makeZip, simpleEpub } from './helpers'

const png = (n: number) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, n])
// of this realm: jsdom has another
const utf8 = (text: string) => Uint8Array.from(new TextEncoder().encode(text))
const one: NewChapter = { title: 'A', content: { text: 'a' } }

const made = (book: Partial<NewBook>) => {
  const { bytes, problems } = writeEpub({ metadata: { title: 'T', language: 'en' }, chapters: [one], ...book })
  return { book: openBook(bytes), problems }
}
/** The chapters with their text. */
const shape = (book: Book) => book.chapters.map(({ title, depth, own }) => `${'  '.repeat(depth)}${title}: ${book.text(own).replace(/\s+/g, ' ')}`)
/** What stands in the page of a chapter. */
const bodyOf = (book: Book, index = 0) => /<body[^>]*>\s*([^]*?)\s*<\/body>/.exec(book.epub.source(book.epub.documents[index].href)!)![1]
/** Every link with what it leads to. */
const links = (book: Book) =>
  book.leafBlocks(book.span).flatMap((block) => ('inlines' in block ? block.inlines : [])).flatMap((inline) => {
    if (inline.kind !== 'text' || inline.href === undefined) return []
    const target = book.targetOf(inline.href)
    return [`${inline.text} → ${target ? book.text(target).split('\n')[0] : inline.href}`]
  })
/** Refused as a wrong argument, in a message that names what is wrong. */
const refuses = (run: () => unknown, word: string) => {
  let error: unknown
  try {
    run()
  } catch (thrown) {
    error = thrown
  }
  expect(isSpineError(error) ? error.code : `${String(error)}, for ${word}`).toBe('invalid_argument')
  expect(String(error)).toContain(word)
}
const wrong = (value: unknown) => value as never

describe('the metadata of a new book', () => {
  const full: NewMetadata = {
    title: 'The Tides',
    subtitle: 'A Tale',
    authors: ['Ann Moss', { name: 'Bo Reed', sortAs: 'Reed, Bo' }],
    contributors: [{ name: 'Cy Hill', sortAs: 'Hill, Cy', role: 'trl' }, { name: 'Di Lake' }],
    language: 'pt-BR',
    subjects: ['Sea', 'Storms & rain'],
    identifiers: [{ value: 'tides-1' }, { value: '9780306406157', scheme: 'isbn' }, { value: '77', scheme: 'shop' }],
    publisher: 'North Press',
    published: '1999-05',
    modified: '2020-02-03T04:05:06Z',
    description: 'Water, <wind> & sand.',
    rights: 'Free to share.',
    series: { name: 'Tides Cycle', position: '2.5' },
    other: {
      'dc:source': ['An old print', 'A letter'], 'dc:type': ['novel'], 'dc:relation': ['The Dunes'], 'dc:coverage': ['1800'], 'dc:format': ['text'], 'dc:language': ['fr', 'la'], 'dc:publisher': ['South Press'],
      'schema:accessMode': ['textual', 'visual'], 'schema:accessibilitySummary': ['All fine.'],
    },
  }
  const read = { ...full, authors: [{ name: 'Ann Moss' }, { name: 'Bo Reed', sortAs: 'Reed, Bo' }] }

  it('is read back, every field of it', () => {
    const { book, problems } = made({ metadata: full })
    expect(book.metadata).toEqual(read)
    expect(problems).toEqual([])
    // for reader apps that ask what kind of title and creator it is
    const kinds = book.epub.metadataElements.filter(({ name }) => /title|creator/.test(name)).map(({ value, refinements }) => [value, refinements.find(({ attributes }) => /^(?:title-type|role)$/.test(attributes['property']))?.value])
    expect(kinds).toEqual([['The Tides', 'main'], ['A Tale', 'subtitle'], ['Ann Moss', 'aut'], ['Bo Reed', 'aut']])
  })

  it('is read back from EPUB 2 but for what that has no place for, which is told', () => {
    const { book, problems } = made({ metadata: full, version: '2' })
    const { subtitle, modified, ...rest } = read
    // a second title is all that EPUB 2 knows of it
    expect(book.metadata).toEqual({ ...rest, other: { ...rest.other, 'dc:title': [subtitle] } })
    expect(book.epub.metadataElements.filter(({ name }) => name === 'dc:title').map(({ value }) => value)).toEqual(['The Tides', subtitle])
    expect(problems.map(({ code }) => code)).toEqual(['metadata'])
    expect(problems[0].message).toMatch(/modified.*subtitle/)
    // and nothing is told where nothing is lost
    const { subtitle: _, modified: __, ...plain } = full
    expect(made({ metadata: plain, version: '2' }).problems).toEqual([])
  })

  it('has only what was given', () => {
    const { metadata } = made({ metadata: { title: 'T', language: 'en', identifiers: [{ value: 'x' }] } }).book
    expect(metadata).toStrictEqual({ title: 'T', language: 'en', identifiers: [{ value: 'x' }], authors: [], contributors: [], subjects: [], modified: '2000-01-01T00:00:00Z', other: {} })
    expect(made({ metadata: { title: 'T', series: { name: 'S' } } }).book.metadata.series).toStrictEqual({ name: 'S' })
    const { book } = made({ metadata: { title: 'T', language: 'en', subtitle: '', publisher: '', description: '', rights: '', other: { 'dc:language': [], 'dc:publisher': [], 'dc:source': [], 'schema:accessMode': [] } } })
    expect(book.epub.metadataElements.map(({ name, attributes }) => attributes['property'] ?? name)).toEqual(expect.not.arrayContaining(['dc:publisher', 'dc:description', 'dc:rights', 'dc:source', 'schema:accessMode']))
    expect(book.epub.metadataElements.filter(({ name }) => name === 'dc:title' || name === 'dc:language')).toHaveLength(2)
  })

  it('has more languages and publishers also where the first is not known', () => {
    const { other, language, publisher } = made({ metadata: { title: 'T', other: { 'dc:language': ['fr'], 'dc:publisher': ['P'] } } }).book.metadata
    expect([other['dc:language'], language, publisher]).toEqual([['fr'], '', 'P'])
  })

  it.each<[word: string, metadata: unknown]>([
    ['metadata', undefined],
    ['a book needs metadata', null],
    ['metadata', 'The Tides'],
    ['title', {}],
    ['metadata.title', { title: 5 }],
    ['metadata.title is empty', { title: ' \n' }],
    ["'author' in the metadata", { title: 'T', author: 'x' }],
    ...['subtitle', 'publisher', 'published', 'modified', 'description', 'rights', 'language'].map((name): [string, unknown] => [`metadata.${name}`, { title: 'T', [name]: 5 }]),
    ...['authors', 'contributors', 'subjects', 'identifiers'].map((name): [string, unknown] => [`metadata.${name}`, { title: 'T', [name]: 'x' }]),
    ['a person', { title: 'T', authors: [null] }],
    ["'fileAs' in a person", { title: 'T', authors: [{ name: 'x', fileAs: 'y' }] }],
    ['needs a name', { title: 'T', authors: [{ sortAs: 'x' }] }],
    ['needs a name', { title: 'T', authors: [{ name: 5 }] }],
    ['needs a name', { title: 'T', contributors: [{ name: ' ' }] }],
    ['subjects', { title: 'T', subjects: ['x', 5] }],
    ['an identifier', { title: 'T', identifiers: ['x'] }],
    ["'id' in an identifier", { title: 'T', identifiers: [{ value: 'x', id: 'y' }] }],
    ['needs a value', { title: 'T', identifiers: [{ scheme: 'isbn' }] }],
    ['needs a value', { title: 'T', identifiers: [{ value: 5 }] }],
    ['needs a value', { title: 'T', identifiers: [{ value: ' ' }] }],
    ['metadata.series', { title: 'T', series: 'x' }],
    ['metadata.series', { title: 'T', series: null }],
    ['metadata.series', { title: 'T', series: { position: '1' } }],
    ["metadata.other['dc:source']", { title: 'T', other: { 'dc:source': 'x' } }],
    ["metadata.other['dc:source']", { title: 'T', other: { 'dc:source': ['x', 5] } }],
    ['dc:creator', { title: 'T', other: { 'dc:creator': ['x'] } }],
  ])('refuses what is wrong: %s, %j', (word, metadata) => refuses(() => made({ metadata: wrong(metadata) }), word))
})

describe('the files of a new book', () => {
  it('are read back with their type, given or known by the name', () => {
    const { book } = made({
      files: [
        { href: 'images/a.png', bytes: png(1) },
        { href: 'fonts/b.bin', bytes: png(2).buffer, mediaType: 'font/woff2' },
        { href: 'data/c.unheard', bytes: Buffer.from([3]) },
      ],
    })
    expect(['images/a.png', 'fonts/b.bin', 'data/c.unheard'].map((href) => [book.file(href)!.mediaType, book.file(href)!.bytes.at(-1)])).toEqual([['image/png', 1], ['font/woff2', 2], ['application/octet-stream', 3]])
  })

  it('may come twice if they are the same, and else are refused', () => {
    const file = { href: 'images/a.png', bytes: png(1) }
    const { book, problems } = made({ files: [file, { ...file, bytes: png(1) }] })
    expect([book.file('images/a.png')!.bytes, problems]).toEqual([png(1), []])
    refuses(() => made({ files: [file, { ...file, bytes: png(2) }] }), 'images/a.png')
    refuses(() => made({ files: [file, { ...file, bytes: png(1).subarray(0, 6) }] }), 'images/a.png')
    refuses(() => made({ files: [{ ...file, bytes: png(1).subarray(0, 6) }, file] }), 'images/a.png')
    // the same bytes under two names are two files
    expect(made({ files: [file, { ...file, href: 'images/b.png' }] }).book.file('images/b.png')!.bytes).toEqual(png(1))
  })

  it('keep their names when those are the ones that Spine takes', () => {
    const { book } = made({ css: 'p{}', files: ['style.css', 'style-2.css', 'text/chapter-1.xhtml'].map((href) => ({ href, bytes: utf8(`/* ${href} */`), mediaType: 'text/css' })), chapters: [one, { title: 'B', content: { text: 'b' } }] })
    for (const href of ['style.css', 'style-2.css', 'text/chapter-1.xhtml']) expect(new TextDecoder().decode(book.file(href)!.bytes)).toBe(`/* ${href} */`)
    expect(shape(book)).toEqual(['A: A a', 'B: B b'])
    const styles = book.epub.files.filter(({ mediaType }) => mediaType === 'text/css').map(({ href }) => book.epub.source(href))
    expect(styles).toContain('p{}')
  })

  it('have the stylesheet for all in every chapter, and others where they are named', () => {
    const { book } = made({ css: 'p{}', files: [{ href: 'more.css', bytes: utf8('b{}') }], chapters: [one, { ...one, title: 'B', stylesheets: ['more.css'] }] })
    const sheets = book.epub.documents.map(({ href }) => [...book.epub.source(href)!.matchAll(/<link[^>]*href="([^"]*)"/g)].map(([, sheet]) => sheet))
    expect(sheets).toEqual([['../style.css'], ['../style.css', '../more.css']])
    expect(book.file('style.css')!.mediaType).toBe('text/css')
    expect(bodyOf(made({}).book)).not.toContain('style')
    expect(made({}).book.epub.files.map(({ mediaType }) => mediaType)).not.toContain('text/css')
  })

  it('have the cover with the type it was given, or the one of its bytes', () => {
    const svg = utf8('<svg xmlns="http://www.w3.org/2000/svg"/>')
    expect(made({ cover: { bytes: svg, mediaType: 'image/svg+xml' } }).book.cover()).toMatchObject({ mediaType: 'image/svg+xml', bytes: svg })
    expect(made({ cover: { bytes: png(1).buffer } }).book.cover()).toMatchObject({ mediaType: 'image/png', bytes: png(1) })
    // bytes that tell nothing
    const { book, problems } = made({ cover: { bytes: Uint8Array.from([1, 2, 3]), mediaType: 'image/gif' } })
    expect([book.cover()!.mediaType, problems]).toEqual(['image/gif', []])
    expect(made({}).book.cover()).toBeUndefined()
  })

  it.each<[word: string, book: unknown]>([
    ['a file needs an href', { files: [null] }],
    ['a file needs an href', { files: ['a.png'] }],
    ['a file needs an href', { files: [{ bytes: png(1) }] }],
    ["'type' in the file a.png", { files: [{ href: 'a.png', bytes: png(1), type: 'image/png' }] }],
    ['../a.png', { files: [{ href: '../a.png', bytes: png(1) }] }],
    ['https://e.org/a.png', { files: [{ href: 'https://e.org/a.png', bytes: png(1) }] }],
    ['the file a.png needs its bytes', { files: [{ href: 'a.png' }] }],
    ['the file a.png needs its bytes', { files: [{ href: 'a.png', bytes: 'abc' }] }],
    ['the file a.png needs its bytes', { files: [{ href: 'a.png', bytes: [1, 2] }] }],
    ['the file a.png needs its bytes', { files: [{ href: 'a.png', bytes: new Uint16Array(2) }] }],
    ['the cover must be { bytes }', { cover: 'a.png' }],
    ['the cover needs its bytes', { cover: {} }],
    ["'alt' in the cover", { cover: { bytes: png(1), alt: 'x' } }],
  ])('refuse what is wrong: %s', (word, book) => refuses(() => made(wrong(book)), word))
})

describe('a new book as a whole', () => {
  it('may be laid out like print, all pages of one size', () => {
    const { book } = made({ fixedLayout: { width: 600, height: 800 }, pageDirection: 'ltr', chapters: [{ ...one, pageSide: 'left' }, { ...one, title: 'B', pageSide: 'right' }, { ...one, title: 'C', pageSide: 'center' }, { ...one, title: 'D' }] })
    expect(book.epub.source('text/chapter-1.xhtml')).toMatch(/<meta name="viewport" content="width=600, ?height=800"\/>/)
    expect(book.pageDirection).toBe('ltr')
    const sides = [...book.epub.source(book.epub.path)!.matchAll(/<itemref[^>]*?(?:properties="([^"]*)")?\/>/g)].map(([, properties]) => properties)
    expect(sides).toEqual(['page-spread-left', 'page-spread-right', 'rendition:page-spread-center', undefined])
  })

  it('has no side for a page in EPUB 2, which knows none', () => {
    const { book } = made({ version: '2', chapters: [{ ...one, pageSide: 'left' }] })
    expect(book.epub.version).toBe('2.0')
    expect(book.epub.source(book.epub.path)).not.toContain('page-spread')
    expect(made({ version: '3' }).book.epub.version).toMatch(/^3/)
  })

  it('has the contents list of its chapters, however they are nested', () => {
    const chapter = (title: string, depth?: number): NewChapter => ({ title, content: { text: `${title || 'no title'}.` }, ...(depth !== undefined && { depth }) })
    const { book } = made({ chapters: [chapter('Part 1', 0), chapter('A', 1), chapter('A1', 2), chapter('A2', 2), chapter('B', 1), chapter('Part 2'), chapter('', 1), chapter('C', 1), chapter('End', 0)] })
    expect(book.chapters.map(({ path }) => path.join(' › '))).toEqual(['Part 1', 'Part 1 › A', 'Part 1 › A › A1', 'Part 1 › A › A2', 'Part 1 › B', 'Part 2', 'Part 2', 'Part 2 › C', 'End'])
    expect(shape(book)[5]).toBe('Part 2: Part 2 Part 2.')
  })

  it('has headings as deep as its chapters, down to the sixth level', () => {
    const { book } = made({ chapters: Array.from({ length: 8 }, (_, depth) => ({ title: `L${depth}`, depth, content: { text: 'x' } })) })
    expect(book.leafBlocks(book.span).flatMap((block) => (block.kind === 'heading' ? [block.level] : []))).toEqual([1, 2, 3, 4, 5, 6, 6, 6])
  })

  it.each<[word: string, book: unknown]>([
    ['chapter', { chapters: undefined }],
    ['chapter', { chapters: [] }],
    ['chapter', { chapters: 'x' }],
    ['version', { version: '4' }],
    ['version', { version: 3 }],
    ['css', { css: utf8('p{}') }],
    ['pageDirection', { pageDirection: 'up' }],
    ['fixedLayout', { fixedLayout: null }],
    ['fixedLayout', { fixedLayout: { width: 600 } }],
    ['fixedLayout', { fixedLayout: { height: 600 } }],
    ['fixedLayout', { fixedLayout: { width: 0, height: 800 } }],
    ['fixedLayout', { fixedLayout: { width: 600, height: 0 } }],
    ["'covr' in a new book", { covr: 1 }],
  ])('refuses what is wrong: %s, %j', (word, book) => refuses(() => made(wrong(book)), word))

  it.each([undefined, null, 'x'])('refuses %j, which is no book', (book) => refuses(() => writeEpub(wrong(book)), 'writeEpub needs a book'))
})

describe('a chapter of a new book', () => {
  it('has its role, language, and direction', () => {
    const roles = ['cover', 'title', 'contents', 'copyright', 'dedication', 'foreword', 'preface', 'introduction', 'afterword', 'appendix', 'notes', 'bibliography', 'glossary', 'index']
    const { book } = made({ chapters: [...roles.map((role, i) => ({ title: `Number ${i}`, role, content: { text: 'x' } })), { title: 'B', language: 'he', dir: 'rtl', content: { text: 'y' } }, { title: 'C', content: { text: 'z' } }] })
    expect(book.chapters.map(({ role }) => role)).toEqual([...roles, undefined, undefined])
    expect(book.epub.documents.slice(-2).map(({ language, dir }) => [language, dir])).toEqual([['he', 'rtl'], ['en', undefined]])
    expect(book.leafBlocks(book.span).slice(-4).map(({ language }) => language)).toEqual(['he', 'he', undefined, undefined])
  })

  it('has language and direction in EPUB 2 too, and no words of EPUB 3', () => {
    const { book } = made({ version: '2', chapters: [{ title: 'B', id: 'b', role: 'preface', language: 'he', dir: 'rtl', content: { text: 'y' } }] })
    expect([book.epub.documents[0].language, book.epub.documents[0].dir]).toEqual(['he', 'rtl'])
    expect(book.epub.source('text/chapter-1.xhtml')).not.toMatch(/epub:type|<section/)
    expect(book.text(book.targetOf('text/chapter-1.xhtml#b')!)).toBe('B\n\ny')
  })

  it('shows its title once, unless it is told otherwise', () => {
    const text = (chapter: Partial<NewChapter>) => made({ chapters: [{ ...one, title: 'The Storm', ...chapter } as NewChapter] }).book
    const shown = (chapter: Partial<NewChapter>) => text(chapter).text(text(chapter).span)
    const html = { html: '<h2>The  STORM</h2><p>x</p>' }
    expect(shown({ content: { text: 'x' } })).toBe('The Storm\n\nx')
    expect(shown({ content: { text: 'x' }, showTitle: false })).toBe('x')
    expect(shown({ content: html })).toBe('The STORM\n\nx')
    expect(shown({ content: html, showTitle: true })).toBe('The Storm\n\nThe STORM\n\nx')
    expect(shown({ content: { html: '<p>The Storm</p>' } })).toBe('The Storm\n\nThe Storm')
    // '' is in neither, whatever is asked
    expect(shape(made({ chapters: [one, { title: '', showTitle: true, content: { text: 'x' } }] }).book)).toEqual(['A: A a', ': x'])
    expect(bodyOf(made({ chapters: [{ title: '', showTitle: true, content: { text: 'x' } }] }).book)).toBe('<p>x</p>')
  })

  it('may be empty, and is then still a page', () => {
    const { book, problems } = made({ chapters: [{ title: '', content: { text: '' } }, one] })
    expect([problems, book.epub.documents.length, shape(book).at(-1)]).toEqual([[], 2, 'A: A a'])
    expect(bodyOf(book)).not.toBe('')
  })

  it.each<[word: string, chapter: unknown]>([
    ['a chapter must be an object', null],
    ['a chapter must be an object', 'A'],
    ['a chapter needs a title', { content: { text: 'a' } }],
    ['a chapter needs a title', { title: 5, content: { text: 'a' } }],
    ["'level' in the chapter \"A\"", { ...one, level: 1 }],
    ['the chapter "A"', { title: 'A' }],
    ['showTitle of the chapter "A"', { ...one, showTitle: 'no' }],
    ['the id of the chapter "A"', { ...one, id: 5 }],
    ['the id of the chapter "A"', { ...one, id: '' }],
    ['the id of the chapter "A"', { ...one, id: '#a' }],
    ['the id of the chapter "A"', { ...one, id: 'a#' }],
    ['the id of the chapter "A"', { ...one, id: 'a b' }],
    ['dir of the chapter "A"', { ...one, dir: 'auto' }],
    ['pageSide of the chapter "A"', { ...one, pageSide: 'top' }],
    ['depth of the chapter "A"', { ...one, depth: -1 }],
    ['depth of the chapter "A"', { ...one, depth: 0.5 }],
    ['depth of the chapter "A"', { ...one, depth: '1' }],
    ['depth of the chapter "A" is 2; it may be at most 1', { ...one, depth: 2 }],
    ['gone.css', { ...one, stylesheets: ['gone.css'] }],
  ])('is refused if it is wrong: %s, %j', (word, chapter) => refuses(() => made({ chapters: [{ title: 'First', content: { text: '' } }, wrong(chapter)] }), word))

  it('is refused if another has its id', () => {
    const html = { html: '<p id="b">b</p>' }
    refuses(() => made({ chapters: [{ ...one, id: 'a' }, { ...one, id: 'a' }] }), 'the id a')
    refuses(() => made({ chapters: [{ ...one, id: 'b' }, { ...one, content: html }] }), 'the id b')
    // content may have the same ids as that of another chapter: books do
    expect(made({ chapters: [{ ...one, content: html }, { ...one, content: html }] }).problems).toEqual([])
  })
})

describe('the links of new chapters', () => {
  const text = (words: string, more: object = {}) => ({ kind: 'text' as const, text: words, ...more })
  const p = (words: string, more: object = {}): NewBlock => ({ kind: 'paragraph', ...more, inlines: [text(words)] })

  it('lead to an id wherever it stands in the blocks of another', () => {
    const blocks: NewBlock[] = [
      p('in a paragraph', { ids: ['p1', 'p2'] }),
      { kind: 'list', isOrdered: false, items: [{ blocks: [p('first')] }, { ids: ['item'], blocks: [p('of an item')] }, { blocks: [p('x'), { kind: 'list', isOrdered: true, items: [{ blocks: [p('in an item', { ids: ['inner'] })] }] }] }] },
      { kind: 'quote', blocks: [{ kind: 'quote', blocks: [p('in a quote', { ids: ['quote'] })] }] },
      { kind: 'table', ids: ['table'], caption: { kind: 'paragraph', ids: ['caption'], inlines: [text('of a table')] }, rows: [{ cells: [{ blocks: [p('c')] }, { blocks: [p('in a cell', { ids: ['cell'] })] }] }] },
      { kind: 'figure', ids: ['figure'], images: [{ kind: 'image', src: 'a.png', alt: '' }], caption: { kind: 'paragraph', ids: ['under'], inlines: [text('of a figure')] } },
      { kind: 'rule', ids: ['rule'] },
      p('behind the line'),
    ]
    const ids = ['p1', 'p2', 'item', 'inner', 'quote', 'table', 'caption', 'cell', 'figure', 'under']
    for (const version of ['3', '2'] as const) {
      const { book, problems } = made({ version, files: [{ href: 'a.png', bytes: png(1) }], chapters: [{ title: 'Links', content: { html: ids.map((id) => `<p><a href="#${id}">${id}</a></p>`).join('') } }, { title: 'Blocks', content: { blocks } }] })
      expect([version, problems, links(book)]).toEqual([version, [], [
        'p1 → in a paragraph', 'p2 → in a paragraph', 'item → of an item', 'inner → in an item', 'quote → in a quote', expect.stringMatching(/^table → of a table/), expect.stringMatching(/^caption → of a table/),
        expect.stringMatching(/^cell → (?:in a cell|of a table)/), expect.stringMatching(/^figure → /), expect.stringMatching(/^under → (?:of a figure)?/),
      ]])
      expect(book.leafBlocks(book.targetOf('text/chapter-2.xhtml#rule')!)[0].kind).toBe('rule')
      expect(book.check()).toEqual([])
    }
  })

  it('lead to the chapter with that id, to a file, and out of the book', () => {
    const { book, problems } = made({ files: [{ href: 'images/a.png', bytes: png(1) }], chapters: [{ ...one, id: 'first' }, { title: 'B', content: { html: '<p><a href="#first">up</a> <a href="images/a.png">big</a> <a href="https://e.org/x#y">web</a></p>' } }] })
    const hrefs = book.leafBlocks(book.span).flatMap((block) => ('inlines' in block ? block.inlines.flatMap(({ href }) => href ?? []) : []))
    expect([hrefs, problems]).toEqual([['text/chapter-1.xhtml#first', 'images/a.png', 'https://e.org/x#y'], []])
  })

  it('lead to the id in their own chapter, if others have it too', () => {
    const chapter = (title: string): NewChapter => ({ title, content: { blocks: [p(`note of ${title}`, { ids: ['n'] }), { kind: 'paragraph', inlines: [text(title, { href: '#n' })] }] } })
    expect(links(made({ chapters: [chapter('A'), chapter('B'), chapter('C')] }).book)).toEqual(['A → note of A', 'B → note of B', 'C → note of C'])
  })

  it('lead to one of those that have the id, if their own chapter has not', () => {
    const chapter = (title: string): NewChapter => ({ title, content: { blocks: [p('note', { ids: ['n'] })] } })
    const { book, problems } = made({ chapters: [chapter('A'), chapter('B'), { title: 'C', content: { html: '<p><a href="#n">see</a></p>' } }] })
    expect([links(book), problems]).toEqual([['see → note'], []])
  })

  it('that would lead to one of several chapters by the address of another book are plain text, and told', () => {
    const chapter = (title: string): NewChapter => ({ title, content: { blocks: [p('note', { ids: ['n'] })] } })
    const { book, problems } = made({ chapters: [chapter('A'), chapter('B'), { title: 'C', content: { blocks: [{ kind: 'paragraph', inlines: [text('see', { href: 'old/page.xhtml#n' })] }] } }] })
    expect([links(book), problems.map(({ href, severity }) => [href, severity])]).toEqual([[], [['old/page.xhtml#n', 'info']]])
    expect(problems[0].message).toContain('the chapter "C"')
  })

  it('and pictures to files that are not there are told', () => {
    const picture: NewBlock = { kind: 'paragraph', inlines: [{ kind: 'image', src: 'gone.png', alt: 'x' }] }
    expect(made({ chapters: [{ title: 'A', content: { blocks: [picture] } }] }).problems.map(({ code, severity }) => [code, severity])).toEqual([['file_lost', 'lost']])
  })
})

describe('blocks that are written', () => {
  const text = (words: string, more: object = {}) => ({ kind: 'text' as const, text: words, ...more })
  const p = (words: string, more: object = {}): NewBlock & { kind: 'paragraph' } => ({ kind: 'paragraph', ...more, inlines: [text(words)] })
  const files = ['a.png', 'images/b c.png'].map((href, i) => ({ href, bytes: png(i) }))
  const reading = (blocks: readonly NewBlock[], version: '2' | '3' = '3') => made({ version, files, chapters: [{ title: '', content: { blocks } }] })
  /** Without places. */
  const bare = (value: unknown): unknown =>
    Array.isArray(value) ? value.map(bare) : typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value).filter(([name]) => name !== 'start' && name !== 'end').map(([name, inner]) => [name, bare(inner)])) : value

  const image = { kind: 'image' as const, src: 'a.png', alt: 'A "map" <of> it' }
  const trees: Record<string, NewBlock[]> = {
    paragraphs: [p('a & b < c > "d"'), p('x', { ids: ['i1', 'i2', 'i3'], className: 'lead big', style: 'color:red', language: 'fr', dir: 'rtl' })],
    'words of every look': [{ kind: 'paragraph', inlines: [text('plain '), text('em', { em: true }), text('strong', { strong: true }), text('code', { code: true }), text('sub', { sub: true }), text('sup', { sup: true }), text('mot', { language: 'fr' }), text('all', { em: true, strong: true, code: true, sup: true, language: 'la', href: 'https://e.org/?a=1&b=2', isWebLink: true })] }],
    'lines of verse': [{ kind: 'paragraph', inlines: [text('one'), text('\n'), text('two')] }],
    pictures: [{ kind: 'paragraph', inlines: [text('see '), image, { ...image, src: 'images/b c.png', alt: '' }] }],
    headings: ([1, 2, 3, 4, 5, 6] as const).map((level) => ({ kind: 'heading', level, className: `h${level}`, inlines: [text(`h${level}`)] })),
    'text as it is typed': [{ kind: 'pre', className: 'code', inlines: [text('a\n  b\n\n\tc  '), text('d', { strong: true })] }],
    quotes: [{ kind: 'quote', className: 'letter', language: 'de', blocks: [p('a', { language: 'de' }), { kind: 'quote', language: 'de', blocks: [p('b', { language: 'de' })] }] }],
    lists: [{ kind: 'list', isOrdered: false, className: 'dots', items: [{ blocks: [p('a')] }, { className: 'odd', blocks: [p('b'), p('c')] }, { blocks: [p('d'), { kind: 'list', isOrdered: true, items: [{ number: 1, blocks: [p('e')] }] }, p('f')] }, { blocks: [p('g', { className: 'own' })] }, { blocks: [{ kind: 'heading', level: 3, inlines: [text('h')] }, p('i')] }] }],
    'lists that count from anywhere': [
      { kind: 'list', isOrdered: true, items: [3, 4, 9, 10, 2].map((number) => ({ number, blocks: [p(`n${number}`)] })) },
      { kind: 'list', isOrdered: true, items: [0, 1, 1].map((number) => ({ number, blocks: [p(`m${number}`)] })) },
      { kind: 'list', isOrdered: true, items: [1, 2, 5].map((number) => ({ number, blocks: [p(`o${number}`)] })) },
    ],
    tables: [{ kind: 'table', className: 'wide', ids: ['t1', 't2'], caption: p('cap'), rows: [{ cells: [{ isHeader: true, colspan: 2, blocks: [p('head')] }] }, { cells: [{ rowspan: 2, blocks: [p('a')] }, { blocks: [p('b')] }] }, { cells: [{ blocks: [] }] }] }],
    'a line between': [p('a'), { kind: 'rule' }, p('b')],
  }

  it.each(Object.entries(trees))('are read as the same tree: %s', (_, blocks) => {
    for (const version of ['3', '2'] as const) {
      const { book, problems } = reading(blocks, version)
      expect([version, bare(book.blocks(book.span))]).toEqual([version, blocks])
      expect(problems).toEqual([])
      expect(book.check().filter(({ code }) => code !== 'metadata')).toEqual([]) // no cover, but a picture
    }
  })

  const figures: NewBlock[] = [{ kind: 'figure', className: 'plate', ids: ['f1', 'f2'], images: [image, { ...image, src: 'images/b c.png' }], caption: p('A map') }, { kind: 'figure', images: [image] }]
  it('are read as the same tree: figures, and in EPUB 2, which has none, their pictures and words', () => {
    const { book } = reading(figures)
    expect(bare(book.blocks(book.span))).toEqual(figures)
    const old = reading(figures, '2').book
    expect(bare(old.blocks(old.span))).toEqual([
      { kind: 'paragraph', className: 'plate', ids: ['f1', 'f2'], inlines: [image, { ...image, src: 'images/b c.png' }] },
      p('A map'),
      { kind: 'paragraph', inlines: [image] },
    ])
    expect(bodyOf(old)).not.toMatch(/fig|<p[^>]*><\/p>/)
  })

  const notes: NewBlock[] = [
    { kind: 'paragraph', inlines: [text('Night'), text('1', { href: 'text/chapter-1.xhtml#n1', isNoteLink: true, sup: true }), text('2', { href: 'text/chapter-1.xhtml#n2', isNoteLink: true, sup: true })] },
    p('The first note.', { ids: ['n1'], isNote: true }),
    p('More of it.', { isNote: true }),
    p('The second note.', { ids: ['n2', 'n2b'], isNote: true, className: 'small' }),
    { kind: 'pre', isNote: true, inlines: [text('as  typed')] },
    p('The text goes on.'),
  ]
  it('are read as the same tree: notes, each with all of it where its number leads', () => {
    const { book } = reading(notes)
    expect(bare(book.blocks(book.span))).toEqual(notes)
    expect(book.text(book.targetOf('text/chapter-1.xhtml#n1')!)).toBe('The first note.\n\nMore of it.')
    expect(book.text(book.targetOf('text/chapter-1.xhtml#n2')!)).toBe('The second note.\n\nas  typed')
    expect([...book.epub.source('text/chapter-1.xhtml')!.matchAll(/ id="([^"]*)"/g)].map(([, id]) => id)).toEqual(['n1', 'n2', 'n2b'])
  })

  it('are in EPUB 2 without the marks of notes, and links to them work', () => {
    const { book, problems } = reading(notes, '2')
    expect(book.epub.source('text/chapter-1.xhtml')).not.toMatch(/epub:type|<aside/)
    expect([links(book), problems]).toEqual([['1 → The first note.', '2 → The second note.'], []])
    expect(book.text(book.span)).toBe(reading(notes).book.text(reading(notes).book.span))
  })

  it('may lack what a reader counts, or have it out of range', () => {
    const levels = [0, -1, 7, 2.4].map((level): NewBlock => wrong({ kind: 'heading', level, inlines: [text('h')] }))
    const { book } = reading([...levels, { kind: 'list', isOrdered: true, items: [{ blocks: [p('a')] }, { blocks: [p('b')] }, { number: 7, blocks: [p('c')] }, { blocks: [p('d')] }] }])
    expect(book.leafBlocks(book.span).flatMap((block) => (block.kind === 'heading' ? [block.level] : []))).toEqual([1, 1, 6, 2])
    const list = book.blocks(book.span).at(-1)!
    expect(list.kind === 'list' && list.items.map(({ number }) => number)).toEqual([1, 2, 7, 8])
  })

  it('that hold nothing leave nothing behind', () => {
    const blocks: NewBlock[] = [p('a'), { kind: 'table', rows: [] }, { kind: 'quote', blocks: [] }, { kind: 'table', rows: [{ cells: [] }] }, { kind: 'table', rows: [{ cells: [] }, { cells: [{ blocks: [p('b')] }] }] }]
    const { book } = reading([...blocks, { kind: 'list', isOrdered: true, items: [] }, { kind: 'list', isOrdered: false, items: [] }])
    expect(book.leafBlocks(book.span).map((block) => book.text(block))).toEqual(['a', 'b'])
    expect(bodyOf(book).match(/<table>/g)).toHaveLength(1)
  })

  it('that are missing in their book are left out, and told as lost', () => {
    const missing: NewBlock = { kind: 'missing', problem: { code: 'text_lost', severity: 'lost', message: 'x' } }
    const { book, problems } = reading([p('a'), missing, p('b'), missing])
    expect(bodyOf(book)).toBe('<p>a</p>\n<p>b</p>')
    expect(problems.map(({ code, severity }) => [code, severity])).toEqual([['text_lost', 'lost']])
    expect(problems[0].message).toContain('2 block')
  })

  it('make a plain page: styles for paragraphs do not reach the words of an item or a cell', () => {
    const list = (...blocks: NewBlock[]): NewBlock => ({ kind: 'list', isOrdered: false, items: [{ blocks }] })
    const page = (block: NewBlock) => bodyOf(reading([block]).book).replace(/\n/g, '')
    expect(page(list(p('a')))).toBe('<ul><li>a</li></ul>')
    expect(page({ kind: 'table', rows: [{ cells: [{ blocks: [p('a')] }] }] })).toBe('<table><tr><td>a</td></tr></table>')
    const count = (...numbers: (number | undefined)[]): NewBlock => ({ kind: 'list', isOrdered: true, items: numbers.map((number) => ({ number, blocks: [p('a')] })) })
    expect([count(1, 2), count(undefined, undefined, 3), count(3, 4, 9, 10)].map(page)).toEqual(['<ol><li>a</li><li>a</li></ol>', '<ol><li>a</li><li>a</li><li>a</li></ol>', '<ol start="3"><li>a</li><li>a</li><li value="9">a</li><li>a</li></ol>'])
    expect(bodyOf(reading([{ kind: 'pre', inlines: [text('a\n  b')] }]).book)).toBe('<pre>a\n  b</pre>')
    // but two paragraphs are two alike
    expect(page(list(p('a'), p('b')))).toBe('<ul><li><p>a</p><p>b</p></li></ul>')
  })

  it('say their language to browsers and to older reader apps, which look for it in two ways', () => {
    const { book } = reading([{ kind: 'paragraph', language: 'fr', inlines: [text('mot '), text('Wort', { language: 'de' })] }])
    expect(bodyOf(book)).toBe('<p lang="fr" xml:lang="fr">mot <span lang="de" xml:lang="de">Wort</span></p>')
  })

  it('have the words for a picture in one line', () => {
    const { book, problems } = reading([{ kind: 'paragraph', inlines: [{ ...image, alt: 'a\nmap' }] }])
    expect(book.leafBlocks(book.span)).toMatchObject([{ inlines: [{ kind: 'image', alt: 'a map' }] }])
    expect(problems).toEqual([])
  })

  it('have addresses that XML readers and browsers understand', () => {
    const { book } = made({ files: [{ href: 'images/b c.png', bytes: png(1) }], chapters: [{ title: '', content: { blocks: [{ kind: 'paragraph', inlines: [{ ...image, src: 'images/b c.png' }, text('w', { href: 'https://e.org/a b?c="d"\t', isWebLink: true })] }] } }] })
    expect([...bodyOf(book).matchAll(/(?:src|href)="([^"]*)"/g)].map(([, address]) => address)).toEqual(['../images/b%20c.png', 'https://e.org/a%20b?c=%22d%22%09'])
  })

  it('say that a page has pictures from the web', () => {
    const { book } = reading([{ kind: 'paragraph', inlines: [{ ...image, src: 'https://e.org/a.png' }] }])
    expect(book.epub.documents[0].properties).toContain('remote-resources')
  })
})

describe('metadata that is changed in a book that has much more of it', () => {
  const metadata = `<dc:identifier id="uid">urn:uuid:3b9f6d2e-5c1a-4e8f-9f10-000000000001</dc:identifier><dc:identifier id="i2">9780306406157</dc:identifier><meta refines="#i2" property="identifier-type" scheme="onix:codelist5">15</meta><dc:identifier>shop-7</dc:identifier>
    <dc:title id="t1">The Tides</dc:title><meta refines="#t1" property="title-type">main</meta><dc:title id="t2">A Tale</dc:title><meta refines="#t2" property="title-type">subtitle</meta><dc:title id="t3">Sea Classics</dc:title><meta refines="#t3" property="title-type">edition</meta>
    <dc:creator id="c1">Ann Moss</dc:creator><meta refines="#c1" property="role" scheme="marc:relators">aut</meta><meta refines="#c1" property="file-as">Moss, Ann</meta><meta refines="#c1" property="alternate-script" xml:lang="ja">アン</meta><dc:creator id="c2" xml:lang="cy">Bo Reed</dc:creator>
    <dc:contributor id="c3" xml:lang="ga">Cy Hill</dc:contributor><meta refines="#c3" property="role" scheme="marc:relators">trl</meta><meta refines="#c3" property="file-as">Hill, Cy</meta>
    <dc:language>en-GB</dc:language><dc:language>la</dc:language>
    <dc:subject id="s1">Sea</dc:subject><meta refines="#s1" property="authority">BISAC</meta><meta refines="#s1" property="term">FIC047000</meta><dc:subject>Storms</dc:subject>
    <dc:publisher>North Press</dc:publisher><dc:publisher>South Press</dc:publisher><dc:date>1851-10-18</dc:date><dc:description>One.</dc:description><dc:description>Two.</dc:description><dc:rights>Free.</dc:rights><dc:rights>Really.</dc:rights>
    <dc:source>Old print</dc:source><dc:type>novel</dc:type>
    <meta property="dcterms:modified">2020-01-02T03:04:05Z</meta><meta property="schema:accessMode">textual</meta><meta property="schema:accessMode">visual</meta>
    <meta property="a11y:certifiedBy" id="by">Dee</meta><meta refines="#by" property="a11y:certifierCredential">Tester</meta>
    <meta property="belongs-to-collection" id="s">Tides Cycle</meta><meta refines="#s" property="collection-type">series</meta><meta refines="#s" property="group-position">2</meta><meta property="belongs-to-collection" id="k">Sea Shelf</meta><meta refines="#k" property="collection-type">set</meta>
    <meta name="shop:rank" content="5"/><meta name="shop:shelf" content="B"/>`
  const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`
  const rich = openBook(makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid"><metadata>${metadata}</metadata><manifest><item id="n" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>`,
    'OEBPS/nav.xhtml': page('<nav epub:type="toc"><ol><li><a href="c.xhtml">C</a></li></ol></nav>'),
    'OEBPS/c.xhtml': page('<p>c</p>'),
  }))
  const fact = ({ name, value, attributes, refinements }: MetadataElement): string => {
    const { id, refines, property, content, scheme, name: named, ...more } = attributes
    return `${property ?? named ?? name}: ${content ?? value}${Object.values(more).map((one) => ` (${one})`).join('')}${refinements.length > 0 ? ` [${refinements.map(fact).sort().join('; ')}]` : ''}`
  }
  /** Each fact that the package states, without the ids; the series is there for older readers too. */
  const facts = (book: Book) => book.epub.metadataElements.map(fact).filter((line) => !line.startsWith('calibre:'))
  const changed = (change: (metadata: DraftMetadata) => void, book = rich) => {
    const draft = editBook(book)
    change(draft.metadata)
    const { bytes, problems } = writeEpub(draft)
    return { book: openBook(bytes), problems }
  }

  it('stays as detailed as it was if nothing changes', () => {
    const { book, problems } = changed(() => {})
    expect(facts(book).sort()).toEqual(facts(rich).sort())
    expect(book.metadata).toEqual(rich.metadata)
    expect(problems).toEqual([])
  })

  const ann = 'dc:creator: Ann Moss [alternate-script: アン (ja); file-as: Moss, Ann; role: aut]'
  const cy = 'dc:contributor: Cy Hill (ga) [file-as: Hill, Cy; role: trl]'
  const cycle = 'belongs-to-collection: Tides Cycle [collection-type: series; group-position: 2]'
  it.each<[what: string, change: (metadata: DraftMetadata) => void, gone: string[], come: string[]]>([
    ['another title', (m) => { m.title = 'The Waves' }, ['dc:title: The Tides [title-type: main]'], ['dc:title: The Waves [title-type: main]']],
    ['another subtitle', (m) => { m.subtitle = 'A Story' }, ['dc:title: A Tale [title-type: subtitle]'], ['dc:title: A Story [title-type: subtitle]']],
    ['no subtitle', (m) => { delete m.subtitle }, ['dc:title: A Tale [title-type: subtitle]'], []],
    ['one more author', (m) => { m.authors.push({ name: 'Eve Nye' }) }, [], ['dc:creator: Eve Nye [role: aut]']],
    ['an author less', (m) => { m.authors.shift() }, [ann], []],
    ['an author to sort in another way', (m) => { m.authors[0] = { name: 'Ann Moss', sortAs: 'MOSS' } }, [ann], [ann.replace('Moss, Ann', 'MOSS')]],
    ['an author to sort by the name', (m) => { m.authors[0] = { name: 'Ann Moss' } }, [ann], [ann.replace(' file-as: Moss, Ann;', '')]],
    ['an author of another name', (m) => { m.authors[0] = { name: 'Ann Reef' } }, [ann], ['dc:creator: Ann Reef [role: aut]']],
    ['a translator who is an illustrator', (m) => { m.contributors[0] = { ...m.contributors[0], role: 'ill' } }, [cy], [cy.replace('trl', 'ill')]],
    ['one more contributor', (m) => { m.contributors.push({ name: 'Flo Ash', sortAs: 'Ash, Flo', role: 'edt' }) }, [], ['dc:contributor: Flo Ash [file-as: Ash, Flo; role: edt]']],
    ['one more subject', (m) => { m.subjects.push('Wind') }, [], ['dc:subject: Wind']],
    ['a subject less', (m) => { m.subjects.pop() }, ['dc:subject: Storms'], []],
    ['another identifier behind the first', (m) => { m.identifiers[2] = { value: '10.1/x', scheme: 'doi' } }, ['dc:identifier: shop-7'], ['dc:identifier: urn:doi:10.1/x']],
    ['another publisher', (m) => { m.publisher = 'East Press' }, ['dc:publisher: North Press'], ['dc:publisher: East Press']],
    ['another date', (m) => { m.published = '1999' }, ['dc:date: 1851-10-18'], ['dc:date: 1999']],
    ['no date', (m) => { delete m.published }, ['dc:date: 1851-10-18'], []],
    ['another description', (m) => { m.description = 'New.' }, ['dc:description: One.'], ['dc:description: New.']],
    ['other rights', (m) => { m.rights = 'None.' }, ['dc:rights: Free.'], ['dc:rights: None.']],
    ['another time of change', (m) => { m.modified = '2021-01-01T00:00:00Z' }, ['dcterms:modified: 2020-01-02T03:04:05Z'], ['dcterms:modified: 2021-01-01T00:00:00Z']],
    ['another series', (m) => { m.series = { name: 'Dunes', position: '3' } }, [cycle], ['belongs-to-collection: Dunes [collection-type: series; group-position: 3]']],
    ['another place in the series', (m) => { m.series = { name: 'Tides Cycle', position: '4' } }, [cycle], [cycle.replace('2', '4')]],
    ['a series without a place in it', (m) => { m.series = { name: 'Dunes' } }, [cycle], ['belongs-to-collection: Dunes [collection-type: series]']],
    ['no series', (m) => { delete m.series }, [cycle], []],
    ['another property', (m) => { m.other['schema:accessMode'] = ['tactile', 'visual'] }, ['schema:accessMode: textual'], ['schema:accessMode: tactile']],
    ['one more property', (m) => { m.other['schema:accessibilitySummary'] = ['Fine.'] }, [], ['schema:accessibilitySummary: Fine.']],
    ['a property less', (m) => { delete m.other['schema:accessMode'] }, ['schema:accessMode: textual', 'schema:accessMode: visual'], []],
    ['another property that had more to it', (m) => { m.other['a11y:certifiedBy'] = ['Gil'] }, ['a11y:certifiedBy: Dee [a11y:certifierCredential: Tester]'], ['a11y:certifiedBy: Gil']],
    ['that property gone', (m) => { delete m.other['a11y:certifiedBy'] }, ['a11y:certifiedBy: Dee [a11y:certifierCredential: Tester]'], []],
    ['one more of that property', (m) => { m.other['a11y:certifiedBy'].push('Gil') }, [], ['a11y:certifiedBy: Gil']],
    ['another entry of a shop', (m) => { m.other['shop:rank'] = ['6', '7'] }, ['shop:rank: 5'], ['shop:rank: 6', 'shop:rank: 7']],
    ['an entry of a shop less', (m) => { delete m.other['shop:rank'] }, ['shop:rank: 5'], []],
    ['other sources', (m) => { m.other['dc:source'] = ['A letter', 'A diary'] }, ['dc:source: Old print'], ['dc:source: A diary', 'dc:source: A letter']],
    ['no source', (m) => { m.other['dc:source'] = [] }, ['dc:source: Old print'], []],
    ['other languages behind the first', (m) => { m.other['dc:language'] = ['fr', 'de'] }, ['dc:language: la'], ['dc:language: de', 'dc:language: fr']],
    ['one language', (m) => { delete m.other['dc:language'] }, ['dc:language: la'], []],
    ['other publishers behind the first', (m) => { m.other['dc:publisher'] = ['West Press'] }, ['dc:publisher: South Press'], ['dc:publisher: West Press']],
    ['one publisher', (m) => { delete m.other['dc:publisher'] }, ['dc:publisher: South Press'], []],
  ])('changes only in that: %s', (_, change, gone, come) => {
    const { book, problems } = changed(change)
    const [before, after] = [facts(rich), facts(book)]
    expect({ gone: before.filter((line) => !after.includes(line)).sort(), come: after.filter((line) => !before.includes(line)).sort() }).toEqual({ gone: gone.sort(), come: come.sort() })
    expect(after).toHaveLength(before.length - gone.length + come.length)
    expect(problems).toEqual([])
  })

  it('has its people in the order that they were given, each with all that the book says of them', () => {
    const { book } = changed((metadata) => {
      metadata.authors.reverse()
      metadata.authors.push(metadata.contributors.pop()!)
    })
    expect(facts(book).filter((line) => /creator|contributor/.test(line))).toEqual(['dc:creator: Bo Reed (cy)', ann, cy.replace('contributor', 'creator').replace('trl', 'aut')])
  })

  it('has the subjects and identifiers in the order that they were given', () => {
    const { book } = changed((metadata) => {
      metadata.subjects.reverse()
      metadata.identifiers.reverse()
    })
    expect(book.metadata.subjects).toEqual(['Storms', 'Sea'])
    expect(book.metadata.identifiers.map(({ value }) => value)).toEqual(['shop-7', '9780306406157', '3b9f6d2e-5c1a-4e8f-9f10-000000000001'])
    expect(facts(book)).toEqual(expect.arrayContaining(['dc:subject: Sea [authority: BISAC; term: FIC047000]', 'dc:identifier: 9780306406157 [identifier-type: 15]']))
  })

  it('has another language, and the others that it had', () => {
    const draft = editBook(rich)
    draft.setLanguage('fr')
    expect(facts(openBook(writeEpub(draft).bytes)).filter((line) => line.startsWith('dc:language'))).toEqual(['dc:language: fr', 'dc:language: la'])
  })

  it('gets a subtitle, which is told from the title, where there was none', () => {
    const book = made({ metadata: { title: 'T', other: { 'schema:accessMode': ['textual'] } } }).book
    const next = changed((metadata) => { metadata.subtitle = 'S' }, book).book
    expect(facts(next).filter((line) => line.startsWith('dc:title'))).toEqual(['dc:title: T [title-type: main]', 'dc:title: S [title-type: subtitle]'])
    expect([next.metadata.title, next.metadata.subtitle, next.metadata.other]).toEqual(['T', 'S', { 'schema:accessMode': ['textual'] }])
    const both = changed((metadata) => { [metadata.title, metadata.subtitle] = ['T2', 'S2'] }, book).book
    expect([both.metadata.title, both.metadata.subtitle]).toEqual(['T2', 'S2'])
  })

  it('gets a subtitle in a book that does not say what its title is', () => {
    const { book } = changed((metadata) => { metadata.subtitle = 'S' }, openBook(simpleEpub()))
    expect(facts(book).filter((line) => line.startsWith('dc:title'))).toEqual(['dc:title: Test Book [title-type: main]', 'dc:title: S [title-type: subtitle]'])
  })

  it('that says how pages are laid out is not in EPUB 2 under a name that means nothing there', () => {
    const { book, problems } = made({ version: '2', metadata: { title: 'T', other: { 'rendition:layout': ['pre-paginated'], 'schema:accessMode': ['visual'] } }, fixedLayout: { width: 600, height: 800 } })
    expect(book.metadata.other).toEqual({ 'schema:accessMode': ['visual'] })
    expect(problems.map(({ code }) => code)).toContain('metadata')
  })

  it('in EPUB 2 stays too, but for what that has no place for', () => {
    const draft = editBook(rich, { version: '2' })
    draft.metadata.other['schema:accessMode'].push('tactile')
    const { subtitle, modified, ...rest } = rich.metadata
    const { metadata: now } = openBook(writeEpub(draft).bytes)
    const { 'belongs-to-collection': _, 'dc:title': titles = [], ...other } = rest.other
    expect(now).toEqual({ ...rest, other: { ...other, 'dc:title': [subtitle, ...titles], 'schema:accessMode': ['textual', 'visual', 'tactile'] } })
  })

  it('is not taken if it is wrong, whichever part it is', () => {
    for (const [word, change] of [
      ['metadata.title', (m) => { m.title = wrong(5) }],
      ['subjects', (m) => { m.subjects.push(wrong(5)) }],
      ['needs a value', (m) => { m.identifiers.push({ value: '' }) }],
      ['needs a name', (m) => { m.contributors.push({ name: '' }) }],
      ["metadata.other['x:y']", (m) => { m.other['x:y'] = wrong('z') }],
      ['dc:creator', (m) => { m.other['dc:creator'] = ['z'] }],
    ] as [string, (metadata: DraftMetadata) => void][]) refuses(() => changed(change), word)
  })
})

describe('chapters that are taken from other books', () => {
  const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`
  const entry = (label: string, href: string, ...children: TocEntrySpec[]): TocEntrySpec => ({ label, href, children })
  const pages = (bodies: Record<string, string>, more: Partial<EpubSpec> = {}) =>
    openBook(writeSpec({ metadata: { title: 'Old', language: 'en' }, chapters: Object.entries(bodies).map(([href, body]) => ({ title: href, href, content: { xhtml: page(body) } })), ...more }))
  const joined = (...parts: ReturnType<typeof takeChapters>[]) => made({ chapters: parts.flatMap(({ chapters }) => chapters), files: parts.flatMap(({ files }) => files) })
  const named = (book: Book, ...titles: string[]) => titles.map((title) => book.chapters.find((chapter) => chapter.title === title)!)
  const pictures = (book: Book) => book.leafBlocks(book.span).flatMap((block) => (block.kind === 'figure' ? block.images : 'inlines' in block ? block.inlines.filter((inline) => inline.kind === 'image') : [])).map(({ src }) => book.file(src)?.bytes.at(-1))

  const nested = () =>
    pages(
      { 'p.xhtml': '<h1>P</h1><p>p</p>', 'a.xhtml': '<h1>A</h1><p>a</p><h2 id="a1">A1</h2><p>a1</p><h3 id="a2">A2</h3><p>a2</p>', 'b.xhtml': '<h1>B</h1><p>b</p>', 'c.xhtml': '<h1>C</h1><p>c</p>' },
      { toc: [entry('P', 'p.xhtml', entry('A', 'a.xhtml', entry('A1', 'a.xhtml#a1', entry('A2', 'a.xhtml#a2'))), entry('B', 'b.xhtml')), entry('C', 'c.xhtml')] },
    )

  it('come with all below them, once, in the order of the book, as deep as they stand among each other', () => {
    const book = nested()
    const taken = (...titles: string[]) => takeChapters(book, named(book, ...titles)).chapters.map(({ title, depth }) => `${depth} ${title}`)
    expect(taken('P', 'A', 'B', 'A1', 'A2', 'C')).toEqual(['0 P', '1 A', '2 A1', '3 A2', '1 B', '0 C'])
    expect(taken('P')).toEqual(['0 P', '1 A', '2 A1', '3 A2', '1 B'])
    expect(taken('C', 'A1')).toEqual(['0 A1', '1 A2', '0 C'])
    expect(taken('B', 'A2', 'A2')).toEqual(['0 A2', '0 B'])
    expect(takeChapters(book, [])).toEqual({ chapters: [], files: [] })
  })

  it('may be named by a copy, such as one that came from a worker', () => {
    const book = nested()
    expect(takeChapters(book, structuredClone(named(book, 'A1')))).toEqual(takeChapters(book, named(book, 'A1')))
  })

  it('are refused if they are of another book', () => {
    const book = nested()
    const [a1] = named(book, 'A1')
    for (const other of [{ ...a1, title: 'A3' }, { ...a1, depth: 0 }, { ...a1, own: named(book, 'B')[0].own }]) refuses(() => takeChapters(book, [other]), other.title)
    refuses(() => takeChapters(book, wrong([{ title: 'A1' }])), 'A1')
  })

  it('two that begin at one place are told apart', () => {
    const book = pages({ 'a.xhtml': '<h1>One</h1><p>x</p>' }, { toc: [entry('Part', 'a.xhtml', entry('One', 'a.xhtml')), entry('End', 'a.xhtml')] })
    for (const { title } of book.chapters) expect(takeChapters(book, named(book, title)).chapters[0].title).toBe(title)
  })

  it('without a title and text stay behind, and with one of them come along', () => {
    const book = pages({ 'e.xhtml': '', 'f.xhtml': '<p>before</p>', 'a.xhtml': '<h1>A</h1><p>a</p>', 'part.xhtml': '' }, { toc: [entry('A', 'a.xhtml'), entry('Part', 'part.xhtml')] })
    expect(takeChapters(book).chapters.map(({ title }) => title)).toEqual(['', 'A', 'Part'])
    const empty = pages({ 'e.xhtml': '', 'a.xhtml': '<h1>A</h1><p>a</p>' }, { toc: [entry('A', 'a.xhtml')] })
    expect(empty.chapters.map(({ title }) => title)).toEqual(['', 'A'])
    expect(takeChapters(empty).chapters.map(({ title }) => title)).toEqual(['A'])
  })

  it('have their role and the language of their book', () => {
    const book = pages({ 'a.xhtml': '<h1>Preface</h1><p>a</p>', 'b.xhtml': '<h1>B</h1><p>b</p>' }, { metadata: { title: 'Old', language: 'fr' }, toc: [entry('Preface', 'a.xhtml'), entry('B', 'b.xhtml')] })
    expect(takeChapters(book).chapters.map(({ role, language }) => [role, language])).toEqual([['preface', 'fr'], [undefined, 'fr']])
    const now = joined(takeChapters(book)).book
    expect(now.chapters.map(({ role }) => role)).toEqual(['preface', undefined])
    expect(now.leafBlocks(now.span).map(({ language }) => language)).toEqual(['fr', 'fr', 'fr', 'fr'])
  })

  it('have the heading that they had, made anew from the title only if it says no more', () => {
    const bodies = {
      'same.xhtml': '<h2>The\n  Storm </h2><p>1</p>',
      'other.xhtml': '<h2>Another</h2><p>2</p>',
      'link.xhtml': '<h2><a href="same.xhtml">Linked</a></h2><p>3</p>',
      'web.xhtml': '<h2><a href="https://e.org/">Web</a> page</h2><p>4</p>',
      'picture.xhtml': '<h2><img src="1.png" alt=""/>Picture</h2><p>5</p>',
      'words.xhtml': '<p>Words</p><p>6</p>',
      'none.xhtml': '<h2><img src="1.png" alt=""/></h2><p>7</p>',
    }
    const titles = ['The Storm', 'Mine', 'Linked', 'Web page', 'Picture', 'Words', '']
    const book = pages(bodies, { resources: [{ href: '1.png', bytes: png(1), mediaType: 'image/png' }], toc: Object.keys(bodies).flatMap((href, i) => (titles[i] ? [entry(titles[i], href)] : [])) })
    const { chapters, files } = takeChapters(book)
    const renamed = made({ files, chapters: chapters.map((chapter) => (chapter.title ? { ...chapter, title: `New ${chapter.title}` } : chapter)) }).book
    expect(shape(renamed)).toEqual(['New The Storm: New The Storm 1', 'New Mine: Another 2', 'New Linked: Linked 3', 'New Web page: Web page 4', 'New Picture: Picture 5', 'New Words: Words 6 7'])
    expect(renamed.leafBlocks(renamed.chapters[2].own)[0]).toMatchObject({ kind: 'heading', inlines: [{ href: expect.stringContaining('chapter-1') as string }] })
    expect(pictures(renamed)).toEqual([1, 1])
  })

  it('keep the links among them, however they were written, and lose the others', () => {
    const book = pages(
      {
        'a.xhtml': `<h1 id="top">A</h1><p id="n">note a</p><p id="caf\u00e9">coffee</p><ul><li>x</li><li id="li">item</li></ul><table><tr><td>y</td><td id="td">cell</td></tr></table>`,
        'b.xhtml': `<h1>B</h1><p id="n">note b</p><p>${['a.xhtml', 'a.xhtml#top', 'a.xhtml#n', '#n', 'a.xhtml#caf%C3%A9', 'a.xhtml#caf\u00e9', 'a.xhtml#li', 'a.xhtml#td', 'c.xhtml#n', 'c.xhtml', 'gone.xhtml', 'https://e.org/#n'].map((href, i) => `<a href="${href}">${i}</a> `).join('')}</p>`,
        'c.xhtml': '<h1>C</h1><p id="n">note c</p>',
      },
      { toc: [entry('A', 'a.xhtml'), entry('B', 'b.xhtml'), entry('C', 'c.xhtml')] },
    )
    const { book: now, problems } = joined(takeChapters(book, named(book, 'A', 'B')))
    expect(links(now)).toEqual(['0 → A', '1 → A', '2 → note a', '3 → note b', '4 → coffee', '5 → coffee', '6 → item', expect.stringMatching(/^7 → .*cell$/), '11 → https://e.org/#n'])
    expect(problems).toEqual([])
    expect(links(joined(takeChapters(book)).book).slice(8, 10)).toEqual(['8 → note c', '9 → C'])
    // which links leave the book is told, for an app that looks at them
    const taken = takeChapters(book, named(book, 'B')).chapters[0].content.blocks!.flatMap((block) => ('inlines' in block ? block.inlines : []))
    expect(taken.filter(({ href }) => href !== undefined)).toStrictEqual([{ kind: 'text', text: '3', href: expect.stringMatching(/^#/) as string }, { kind: 'text', text: '11', href: 'https://e.org/#n', isWebLink: true }])
  })

  it('a link to where the next chapter begins leads to that one', () => {
    const book = pages({ 'a.xhtml': '<h1 id="a">A</h1><p>a <a href="#b">b</a></p><h1 id="b">B</h1><p>b</p>' }, { toc: [entry('A', 'a.xhtml#a'), entry('B', 'a.xhtml#b')] })
    expect(links(joined(takeChapters(book)).book)).toEqual(['b → B'])
    expect(links(joined(takeChapters(book, named(book, 'A'))).book)).toEqual([])
  })

  it('have notes that belong to their numbers, whatever the ids of other files and books', () => {
    const chapter = (words: string) => `<h1>${words}</h1><p>Night<a epub:type="noteref" href="#n1">1</a></p><aside epub:type="footnote" id="n1"><p>of ${words}</p><p>more</p></aside>`
    const old = (name: string) => pages(Object.fromEntries([1, 2, 3].map((n) => [`${n}.xhtml`, chapter(`${name}${n}`)])), { metadata: { title: name, language: 'en' }, toc: [1, 2, 3].map((n) => entry(`${name}${n}`, `${n}.xhtml`)) })
    const { book, problems } = joined(takeChapters(old('X')), takeChapters(old('Y')))
    expect(links(book)).toEqual(['X1', 'X2', 'X3', 'Y1', 'Y2', 'Y3'].map((name) => `1 → of ${name}`))
    expect(book.leafBlocks(book.span).filter(({ isNote }) => isNote)).toHaveLength(12)
    expect(book.leafBlocks(book.span).flatMap((block) => ('inlines' in block ? block.inlines.filter(({ isNoteLink }) => isNoteLink) : []))).toHaveLength(6)
    expect([problems, book.check()]).toEqual([[], []])
  })

  it('have their own pictures, though all have the same name', () => {
    const hrefs = ['x/1.png', 'y/1.png', 'z/1.png', 'map.v2.png', 'plain']
    const resources = hrefs.map((href, i) => ({ href, bytes: png(i + 1), mediaType: 'image/png' }))
    const old = (name: string) =>
      pages(
        { 'a.xhtml': `<h1>A</h1><p>${hrefs.map((href) => `<img src="${href}" alt=""/>`).join('')}</p>`, 'b.xhtml': '<h1>B</h1><figure><img src="x/1.png" alt=""/></figure><ul><li>i <img src="y/1.png" alt=""/></li></ul><table><tr><td><img src="z/1.png" alt=""/></td></tr></table>' },
        { metadata: { title: name, language: 'en' }, resources, toc: [entry('A', 'a.xhtml'), entry('B', 'b.xhtml')] },
      )
    const { files } = takeChapters(old('X'))
    expect(files.map(({ href }) => href.split('/').at(-1))).toEqual(['1.png', '1-2.png', '1-3.png', 'map.v2.png', 'plain'])
    expect(files.map(({ mediaType }) => mediaType)).toEqual(hrefs.map(() => 'image/png'))
    const { book, problems } = joined(takeChapters(old('X')), takeChapters(old('Y')))
    expect(pictures(book)).toEqual([1, 2, 3, 4, 5, 1, 2, 3, 1, 2, 3, 4, 5, 1, 2, 3])
    expect(problems.filter(({ severity }) => severity === 'lost')).toEqual([])
    // only what is in them comes along
    expect(takeChapters(old('X'), named(old('X'), 'B')).files).toHaveLength(3)
  })

  it('tell of a picture that their book does not have either', () => {
    const { chapters, files } = takeChapters(pages({ 'a.xhtml': '<h1>A</h1><p><img src="gone.png" alt="x"/> a</p>' }))
    expect(files).toEqual([])
    expect(made({ chapters, files }).problems.map(({ code }) => code)).toEqual(['file_lost'])
  })

  it('get names that no other book has, the same each time', () => {
    const id = (metadata: EpubSpec['metadata']) => takeChapters(pages({ 'a.xhtml': '<p>a</p>' }, { metadata })).chapters[0].id
    const some = { title: 'T', language: 'en', identifiers: [{ value: 'x' }], authors: ['Ann'] }
    expect(id(some)).toBe(id(structuredClone(some)))
    expect(new Set([some, { ...some, title: 'U' }, { ...some, identifiers: [{ value: 'y' }] }, { ...some, authors: ['Bo'] }].map(id)).size).toBe(4)
    // books without an identifier have names too
    const opf = '<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="2.0"><metadata><dc:title>T</dc:title></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>'
    const bare = openBook(makeZip({ 'META-INF/container.xml': CONTAINER_XML, 'OEBPS/content.opf': opf, 'OEBPS/a.xhtml': page('<p>a</p>') }))
    expect(bare.metadata.identifiers).toEqual([])
    expect(takeChapters(bare).chapters).toMatchObject([{ id: expect.stringMatching(/^\w+-chapter-0$/) as string }])
    expect(takeChapters(bare).chapters[0]).not.toHaveProperty('language')
  })
})

describe('bytes that become text', () => {
  it('of which half a letter is missing are put right, and told', () => {
    const { text, problems } = decodeText(Uint8Array.from([0xff, 0xfe, 0x61, 0, 0x62]))
    expect([text, problems.map(({ code, severity }) => [code, severity])]).toEqual(['a', [['decoding', 'repaired']]])
  })

  it('that are only white space are that, and no error', () => {
    expect(decodeText(utf8(' \r\n '))).toEqual({ text: ' \n ', problems: [] })
    expect(decodeText(Uint8Array.from([0xff, 0xfe]))).toEqual({ text: '', problems: [] })
  })

  it('are refused if they are none, or the encoding is no name', () => {
    refuses(() => decodeText(wrong('abc')), 'decodeText')
    refuses(() => decodeText(utf8('a'), wrong({ encoding: 5 })), 'encoding')
    refuses(() => decodeText(utf8('a'), wrong({ charset: 'utf-8' })), "'charset' in the options")
  })
})

describe('the chapters of a text', () => {
  const text = (...chapters: [title: string, words: string][]) => chapters.map(([title, words]) => `${title}\n\n${words}\n`).join('\n')
  const list = (source: TextSource, options?: FindOptions) => findChapters(source, options).map(({ title, textIndex, line, depth, isChapter }) => `${textIndex}:${line} ${'  '.repeat(depth)}${title}${isChapter ? '' : ' (none)'}`)
  const three = text(['Chapter 1', 'One.'], ['Chapter 2', 'Two.'], ['Chapter 3', 'Three.'])
  const files = [{ name: 'empty.txt', text: ' \n' }, { name: 'dir/my_first.txt', text: 'b1\n\n\n\n \nb2' }, { name: '', text: 'c' }]

  it('are found where they are asked for', () => {
    expect(list('# A\n\nChapter 1\n\n### B\n\nb\n\n## C\n\nc\n\n# D\n\nd', { splitAt: 'markdown' })).toEqual(['0:1 A', '0:5   B', '0:9   C', '0:13 D'])
    expect(list(files, { splitAt: 'texts' })).toEqual(['1:1 my first', expect.stringMatching(/^2:1 Part \d$/)])
    expect(list([{ name: '', text: 'a' }, { name: '', text: 'b' }], { splitAt: 'texts' })).toEqual(['0:1 Part 1', '1:1 Part 2'])
    expect(list(files, { splitAt: 'blank_lines' })).toEqual(['1:1 Chapter 1', '1:6 Chapter 2', '2:1 Chapter 3'])
    expect(list(files, { splitAt: 'nowhere' })).toEqual(['1:1 '])
    expect(list(files, { splitAt: /^b/ })).toEqual(['1:1 b1', '1:6 b2'])
  })

  it.each(['auto', 'markdown', 'blank_lines', 'texts', 'nowhere', /x/] as const)('are none in a text without words: %s', (splitAt) => {
    for (const source of ['', ' \n\n', [], [{ name: 'a', text: '\n' }]]) expect(findChapters(source, { splitAt })).toEqual([])
  })

  it('make a book with all of the text, whatever they were split at', () => {
    for (const splitAt of ['auto', 'markdown', 'blank_lines', 'texts', 'nowhere'] as const) {
      const { book } = made(bookFromText(files, { chapters: findChapters(files, { splitAt }) }))
      expect([splitAt, book.text(book.span).replace(/Chapter \d|my first|Part \d/g, '').split(/\s+/).filter(Boolean)]).toEqual([splitAt, ['b1', 'b2', 'c']])
    }
  })

  it('stand below those above them, and lines that are none stand nowhere', () => {
    const contents = 'The Lanterns\n\nCONTENTS\n\nChapter 1\nChapter 2\nChapter 3\n\n'
    expect(list(contents + three)).toEqual(['0:5 Chapter 1 (none)', '0:6 Chapter 2 (none)', '0:7 Chapter 3 (none)', '0:9 Chapter 1', '0:13 Chapter 2', '0:17 Chapter 3'])
  })

  it('have the first words below them, up to the next chapter and to 120 letters', () => {
    const long = `${'storm '.repeat(40)}`
    const found = findChapters(text(['Chapter 1', 'One\n  two\tthree.'], ['Chapter 2', '😀'.repeat(200)], ['Chapter 3', long], ['Chapter 4', '']))
    expect(found.map(({ excerpt }) => excerpt)).toEqual(['One two three.', '😀'.repeat(120), long.slice(0, 119), ''])
    const [first, second] = findChapters(files, { splitAt: 'blank_lines' })
    expect([first.excerpt, second.excerpt]).toEqual(['b1', 'b2'])
    expect(findChapters(files, { splitAt: 'nowhere' })[0].excerpt).toBe('b1 b2')
  })

  it('are refused in what is no text, or in a way that is none', () => {
    for (const source of [5, null, { name: 'a', text: 'b' }]) refuses(() => findChapters(wrong(source)), 'the text must be')
    for (const part of [null, 'x', { name: 'a' }, { text: 'a' }, { name: 5, text: 'a' }]) refuses(() => findChapters(wrong([{ name: 'a', text: 'b' }, part])), 'text 1')
    refuses(() => findChapters('x', wrong({ splitAt: 'lines' })), "'auto', 'markdown'")
    refuses(() => findChapters('x', wrong({ split: 'auto' })), "'split' in the options")
    refuses(() => findChapters('x', wrong({ previous: {} })), 'previous')
  })

  it.each<[word: string, chapter: unknown]>([
    ['must be an object', null],
    ['must be an object', 'A'],
    ['needs a title', { line: 1 }],
    ['line must be', { title: 'A' }],
    ['line must be', { title: 'A', line: 0 }],
    ['line must be', { title: 'A', line: 1.5 }],
    ['textIndex must be', { title: 'A', line: 1, textIndex: -1 }],
    ['headingLines must be', { title: 'A', line: 1, headingLines: -1 }],
    ['headingLines must be', { title: 'A', line: 1, headingLines: 0.5 }],
    ['depth must be', { title: 'A', line: 1, depth: '1' }],
    ['isChapter must be', { title: 'A', line: 1, isChapter: 'no' }],
    ["'include' in chapter 1", { title: 'A', line: 1, include: true }],
  ])('are refused in a list that is wrong: %s, %j', (word, chapter) => {
    const chapters: TextChapter[] = [{ title: 'First', line: 1 }, wrong(chapter)]
    refuses(() => findChapters(three, { previous: chapters }), word)
    refuses(() => bookFromText(three, { chapters }), word)
    refuses(() => bookFromText(three, { chapters }), 'chapter 1')
  })
})

describe('a corrected list of chapters, when the text has changed', () => {
  const chapter = (title: string, words: string) => `${title}\n\n${words}\n\n`
  const letters = 'ABCDEFGH'
  /** As a person who gave every chapter another name. */
  const renamed = (source: TextSource) => findChapters(source).map((found, i) => ({ ...found, title: letters[i] }))
  const list = (source: TextSource, previous: readonly TextChapter[]) => findChapters(source, { previous }).map(({ title, textIndex, line, isChapter }) => `${textIndex}:${line} ${title}${isChapter ? '' : ' (none)'}`)
  const [one, two, three, four] = [chapter('Chapter 1', 'One came.'), chapter('Chapter 2', 'Two came.'), chapter('Chapter 3', 'Three came.'), chapter('Chapter 4', 'Four came.')]

  it('is the same on the same text', () => {
    const previous = renamed(one + two + three)
    expect(findChapters(one + two + three, { previous })).toEqual(previous)
    expect(findChapters(one + two, { previous: [] })).toEqual(findChapters(one + two))
  })

  it('goes along when chapters are put in, taken out, or put elsewhere', () => {
    const previous = renamed(one + two + three)
    expect(list(one + three, previous)).toEqual(['0:1 A', '0:5 C'])
    expect(list(three + one + two, previous)).toEqual(['0:1 C', '0:5 A', '0:9 B'])
    expect(list(one + four + two + three, previous)).toEqual(['0:1 A', '0:5 Chapter 4', '0:9 B', '0:13 C'])
  })

  it('keeps the last chapter when that goes on, and one that has no words yet', () => {
    expect(list(one + chapter('Chapter 2', 'Two came. Then more.') + three, renamed(one + two))).toEqual(['0:1 A', '0:5 B', '0:9 Chapter 3'])
    const empty = `Chapter 1\n\n${two}${three}`
    expect(list(`Some words first.\n\n${empty}`, renamed(empty))).toEqual(['0:3 A', '0:5 B', '0:9 C'])
  })

  it('tells chapters apart that have the same words, by where they stood', () => {
    const same = [1, 2, 3].map((n) => chapter(`Chapter ${n}`, 'The same words came again, as they had come on each day before.')).join('')
    expect(list(`Some words first.\n\n${same}`, renamed(same))).toEqual(['0:3 A', '0:7 B', '0:11 C'])
    // the same titles too, with only the words changed
    const interludes = (words: string) => [1, 2, 3].map((n) => `# Interlude\n\n${words} ${n}.\n\n`).join('')
    const previous = findChapters(interludes('old')).map((found, i) => ({ ...found, isChapter: i !== 1 }))
    expect(list(`Some words first.\n\n${interludes('new')}`, previous)).toEqual(['0:3 Interlude', '0:7 Interlude (none)', '0:11 Interlude'])
  })

  it('finds a chapter by the words below it alone, however many there are and however far they moved', () => {
    const long = 'The wind came over the hill and took the leaves from the trees, one by one, until nothing was left but the branches and the sky behind them.'
    const text = `# Chapter 1\n \n${long}\n`
    for (const first of ['Some words first.\n\n', '\n\n\n\n', 'Some words.\n\nAnd more of them.\n\n']) {
      const [found] = findChapters(first + text, { previous: renamed(text) })
      expect(found).toMatchObject({ title: 'A', line: first.split('\n').length, headingLines: 1, excerpt: long.slice(0, 120).trim() })
    }
    // also if it was stored without the lines of its heading
    const stored = findChapters(text).map(({ title, line, excerpt }) => ({ title, line, excerpt }))
    expect(findChapters(text, { previous: stored })).toMatchObject([{ title: 'Chapter 1', line: 1, headingLines: 1 }])
  })

  it('finds a chapter by its title alone, the nearest in its own text', () => {
    const interludes = [1, 2, 3].map((n) => `# Interlude\n\nWords ${n}.\n\n`).join('')
    const files = [{ name: 'a', text: `Some words first.\n\n${interludes}` }, { name: 'b', text: `# Other\n\n${interludes}` }]
    expect(list(files, [{ title: 'Interlude', line: 6, isChapter: false }, { title: 'Interlude', line: 8, textIndex: 1, isChapter: false }])).toEqual(['0:3 Interlude', '0:7 Interlude (none)', '0:11 Interlude', '1:1 Other', '1:3 Interlude', '1:7 Interlude (none)', '1:11 Interlude'])
  })

  it('has no chapter where nothing is left of it', () => {
    const previous = renamed(one + two + three)
    // its words were changed, and there is no heading where it stood
    expect(list(`${one}Other words.\n\nMore of them.\n\n${chapter('Chapter 9', 'Nine came.')}`, previous.slice(0, 2))).toEqual(['0:1 A', '0:9 Chapter 9'])
    // though another text has one at that line, or one with that title
    const files = [{ name: 'a', text: `${one}Other words.\n` }, { name: 'b', text: one + two }]
    expect(list(files, previous.slice(0, 2))).toEqual(['0:1 A', '1:1 Chapter 1', '1:5 Chapter 2'])
    expect(findChapters(files, { previous: [{ title: 'Chapter 2', line: 5 }] })[1]).toMatchObject({ title: 'Chapter 2', textIndex: 0, line: 5, headingLines: 0, excerpt: 'Other words.' })
    // what stood above the first chapter that is left
    expect(list(one, [{ title: 'Above', line: 1 }, { ...previous[0], line: 5 }])).toEqual(['0:1 A'])
    expect(list('One came.\n', previous.slice(0, 1))).toEqual([])
    // the first line, the last, and the one behind it
    expect(list(`Some words.\n\n${one}`, [{ title: 'Front', line: 1 }, { ...previous[0], line: 3 }])).toEqual(['0:1 Front', '0:3 A'])
    const last = one.split('\n').length
    expect(list(one, [...renamed(one), { title: 'Last', line: last }])).toEqual(['0:1 A', `0:${last} Last`])
    expect(list(one, [...renamed(one), { title: 'Behind', line: last + 1 }])).toEqual(['0:1 A'])
  })

  it('has a new chapter right below the heading of an old one', () => {
    expect(list('# Part\n## One\n\na\n', [{ title: 'Part', line: 1 }])).toEqual(['0:1 Part', '0:2 One'])
  })

  it('is of each text by itself', () => {
    const files = (...texts: string[]) => texts.map((text, i) => ({ name: `${i}.txt`, text }))
    const previous = renamed(files(one + two, one + two))
    expect(list(files(`Some words first.\n\n${one + two}`, one + two), previous)).toEqual(['0:3 A', '0:7 B', '1:1 C', '1:5 D'])
    expect(list(files(one + two, `Some words first.\n\n${one + two}`), previous)).toEqual(['0:1 A', '0:5 B', '1:3 C', '1:7 D'])
    // a text that is no longer there, and one that is empty now
    expect(list(files(one + two), previous)).toEqual(['0:1 A', '0:5 B'])
    expect(list(files(' ', one + two), previous)).toEqual(['1:1 C', '1:5 D'])
    // names that were changed over words that were changed as well
    const other = (text: string) => text.replace(/came/g, 'went')
    expect(list(files(one + other(two), `Some words first.\n\n${one}${other(two)}`), previous)).toEqual(['0:1 A', '0:5 B', '1:3 C', '1:7 D'])
  })

  it('keeps a chapter where a person put one, with what stands around it', () => {
    const text = `${one}${two}The wind was strong.\n\nThe sea rose.\n\n${three}`
    const previous = [...renamed(text), { title: 'The wind', line: 9 }]
    expect(list(text, previous)).toEqual(['0:1 A', '0:5 B', '0:9 The wind', '0:13 C'])
    expect(list(`${one}Between.\n\n${text.slice(one.length)}`, previous)).toEqual(['0:1 A', '0:7 B', '0:11 The wind', '0:15 C'])
    // it is in front of its line, which stays in the text; or it is the line, if that says the same
    expect(findChapters(text, { previous }).find(({ title }) => title === 'The wind')).toMatchObject({ headingLines: 0, excerpt: 'The wind was strong. The sea rose.' })
    const own = findChapters(text, { previous: [...renamed(text), { title: 'the  WIND was strong.', line: 9 }] })
    expect(own.find(({ line }) => line === 9)).toMatchObject({ headingLines: 1, excerpt: 'The sea rose.' })
    // and it goes when there is no such line
    expect(list(one, [...renamed(one), { title: 'Gone', line: 40 }])).toEqual(['0:1 A'])
  })

  it('does not find the lines of a longer heading as chapters again', () => {
    const text = 'Chapter 1\nChapter One\n\nOne came.\n\nChapter 2\nChapter Two\n\nTwo came.\n'
    const previous = [{ title: 'First', line: 1, headingLines: 2 }, { title: 'Second', line: 6, headingLines: 2 }]
    expect(list(text, previous)).toEqual(['0:1 First', '0:6 Second'])
    expect(made(bookFromText(text, { chapters: findChapters(text, { previous }) })).book.chapters.map(({ title }) => title)).toEqual(['First', 'Second'])
  })

  it('keeps what is no chapter as that, or it would be found again', () => {
    const previous = findChapters(one + two).map((found) => ({ ...found, isChapter: false }))
    expect(list(`Some words first.\n\n${one}${two}${three}`, previous)).toEqual(['0:3 Chapter 1 (none)', '0:7 Chapter 2 (none)', '0:11 Chapter 3'])
  })

  it('keeps how deep its chapters stand', () => {
    const previous = findChapters(one + two).map((found, i) => ({ ...found, depth: i }))
    expect(findChapters(`Some words first.\n\n${one}${two}`, { previous }).map(({ depth }) => depth)).toEqual([0, 1])
  })
})

describe('a book of a text', () => {
  const novel = 'The Lanterns\n\nChapter 1\n\nIt began\nearly.\n\nChapter 2\n\nIt went on.\n\nChapter 3\n\nIt ended.\n'
  const read = (source: TextSource, options: Parameters<typeof bookFromText>[1] = {}) => made(bookFromText(source, options)).book

  it('has the metadata that it is given', () => {
    const metadata = { title: 'Lanterns', authors: ['Ann'], language: 'fr', identifiers: [{ value: 'x' }], series: { name: 'S' } }
    expect(bookFromText(novel, { metadata }).metadata).toEqual(metadata)
    expect(bookFromText('', { metadata }).metadata).toEqual(metadata)
    const { title, ...rest } = metadata
    expect(bookFromText(novel, { metadata: rest }).metadata).toEqual({ ...rest, title: 'Untitled' })
    expect(bookFromText('# The Waves\n\nIt began.', { metadata: { title } }).metadata.title).toBe('Lanterns')
  })

  it('has a title from its heading or its name, or none', () => {
    const title = (source: TextSource) => bookFromText(source).metadata.title
    expect(title([{ name: 'my_novel.txt', text: 'Some words.' }])).toBe('my novel')
    expect(title([{ name: 'my_novel.txt', text: '# The Waves\n\n## One\n\na\n' }])).toBe('The Waves')
    expect(['Some words.', '', ' \n', [], [{ name: '', text: 'Some words.' }], [{ name: 'a', text: 'a' }, { name: 'b', text: 'b' }]].map((source) => title(source as TextSource))).toEqual(Array(6).fill('Untitled'))
  })

  it('has the one heading above all others for its title, however much stands below it, and those as chapters', () => {
    const preface = 'A long word before the first chapter, which says what the book is about. '.repeat(5).trim()
    const text = `# The Waves\n\n${preface}\n\n## One\n\na\n\n### Deep\n\nb\n\n## Two\n\nc\n`
    for (const source of [text, [{ name: 'a', text }], [{ name: 'a', text }, { name: 'b', text: '## Three\n\nd\n' }]]) {
      for (const options of [{}, { chapters: findChapters(source) }]) {
        const { metadata, chapters } = bookFromText(source, options)
        expect(metadata.title).toBe('The Waves')
        expect(chapters.slice(0, 4).map(({ title, depth }) => [title, depth ?? 0])).toEqual([['', 0], ['One', 0], ['Deep', 1], ['Two', 0]])
      }
    }
    // also if it is no heading of the highest kind
    expect(bookFromText(`## The Waves\n\n${preface}\n\n### One\n\na\n`)).toMatchObject({ metadata: { title: 'The Waves' }, chapters: [{ title: '' }, { title: 'One' }] })
    // a line that a person chose is a chapter, whatever is in it
    const chosen = bookFromText('Song # 1\n\na\n\nb', { chapters: [{ title: 'Song # 1', line: 1 }, { title: 'B', line: 5, depth: 1 }] })
    expect([chosen.metadata.title, chosen.chapters.map(({ title }) => title)]).toEqual(['Untitled', ['Song # 1', 'B']])
    // headings beside it are chapters as it is
    expect(shape(read('# Dawn\n\nIt began.\n\n# Dusk\n\nIt ended.\n'))).toEqual(['Dawn: Dawn It began.', 'Dusk: Dusk It ended.'])
  })

  it('has its chapters where the list says, in any order, and loses no line', () => {
    const found = findChapters(novel)
    const shapes = shape(read(novel, { chapters: found }))
    expect(shapes).toEqual([': The Lanterns', 'Chapter 1: Chapter 1 It began early.', 'Chapter 2: Chapter 2 It went on.', 'Chapter 3: Chapter 3 It ended.'])
    expect(shape(read(novel, { chapters: [...found].reverse() }))).toEqual(shapes)
    const deep = found.map((chapter, i) => ({ ...chapter, depth: i }))
    expect(bookFromText(novel, { chapters: [...deep].reverse() })).toEqual(bookFromText(novel, { chapters: deep }))
    expect(found.map(({ line }) => line)).toEqual([3, 8, 12])
    // none: all of the text is one
    expect(read(novel, { chapters: [] }).text(read(novel, { chapters: [] }).span)).toBe('The Lanterns\n\nChapter 1\n\nIt began early.\n\nChapter 2\n\nIt went on.\n\nChapter 3\n\nIt ended.')
  })

  it('has the chapters of each of several texts, in their order', () => {
    const files = [{ name: 'a', text: 'a1\n\na2\n\na3' }, { name: 'b', text: 'b1\n\nb2\n\nb3' }]
    const chapters = [{ title: 'Y', line: 3, textIndex: 1, depth: 1 }, { title: 'X', line: 5 }, { title: 'W', line: 3 }, { title: 'b1', line: 1, textIndex: 1 }]
    expect(shape(read(files, { chapters }))).toEqual([': a1', 'W: W a2', 'X: X a3', 'b1: b1', '  Y: Y b2 b3'])
    // an empty one counts, too
    expect(shape(read([{ name: 'e', text: '' }, ...files], { chapters: [{ title: 'X', line: 1, textIndex: 1 }, { title: 'Y', line: 1, textIndex: 2 }] }))).toEqual(['X: X a1 a2 a3', 'Y: Y b1 b2 b3'])
  })

  it('has its chapters as deep as the list says, as far as a book can', () => {
    const depths = (...wanted: number[]) => bookFromText(novel, { chapters: findChapters(novel).map((chapter, i) => ({ ...chapter, depth: wanted[i] })) }).chapters.slice(1).map(({ depth = 0 }) => depth)
    expect(depths(0, 1, 2)).toEqual([0, 1, 2])
    expect(depths(0, 1, 0)).toEqual([0, 1, 0])
    expect(depths(3, 7, 7)).toEqual([0, 1, 1])
    expect(depths(1, 5, 0)).toEqual([0, 1, 0])
    // the same with the lines of verse
    const verse = bookFromText(novel, { lineBreaks: 'keep', chapters: findChapters(novel).map((chapter, i) => ({ ...chapter, depth: i })) })
    expect(verse.chapters.map(({ title, depth = 0 }) => [title, depth])).toEqual([['', 0], ['Chapter 1', 0], ['Chapter 2', 1], ['Chapter 3', 2]])
  })

  it('has a chapter whose title was cleared, without one, and all that stands below it', () => {
    const chapters = findChapters(novel).map((chapter, i) => (i === 1 ? { ...chapter, title: ' ', depth: 1 } : { ...chapter, depth: i }))
    const made = bookFromText(novel, { chapters })
    expect(made.chapters.map(({ title, depth = 0 }) => [title, depth])).toEqual([['', 0], ['Chapter 1', 0], ['', 1], ['Chapter 3', 2]])
    expect(shape(read(novel, { chapters }))).toEqual([': The Lanterns', 'Chapter 1: Chapter 1 It began early.', '  : It went on.', '  Chapter 3: Chapter 3 It ended.'])
  })

  it('has a line that says the title once, whatever marks and letters it has', () => {
    const text = 'Some words.\n\n  ##  The   DAWN\n\na\n\nThe Dusk\n\nb\n\n###### Night\n\nc\n\n#5 is alive\n\nd\n'
    const at = (title: string, line: number) => ({ title, line })
    expect(shape(read(text, { chapters: [at('The Dawn', 3), at('THE DUSK', 7), at('night', 11), at('5 is alive', 15)] }))).toEqual([': Some words.', 'The Dawn: The Dawn a', 'THE DUSK: THE DUSK b', 'night: night c', '5 is alive: 5 is alive #5 is alive d'])
  })

  it('has headings of more than one line, up to the end of the text', () => {
    const text = 'Chapter 1\nThe Storm\n\na\n\nThe\nEnd'
    expect(shape(read(text, { chapters: [{ title: 'Storm', line: 1, headingLines: 2 }, { title: 'End', line: 6, headingLines: 9 }] }))).toEqual(['Storm: Storm a', 'End: End'])
  })

  it('has the lines of verse as they are, with a title above them and without', () => {
    const verse = 'Roses\nViolets\n\nSugar\nYou'
    const words = (source: string, lineBreaks: 'join' | 'keep') => read(source, { lineBreaks }).text(read(source, { lineBreaks }).span)
    expect([words(verse, 'keep'), words(verse, 'join')]).toEqual([verse, 'Roses Violets\n\nSugar You'])
    expect([words(`Chapter 1\n\n${verse}`, 'keep'), words(`Chapter 1\n\n${verse}`, 'join')]).toEqual([`Chapter 1\n\n${verse}`, 'Chapter 1\n\nRoses Violets\n\nSugar You'])
  })

  it('is without the notes of Project Gutenberg if that is asked, and the lines keep their numbers', () => {
    const [start, end] = ['START', 'END'].map((word) => `*** ${word} OF THE PROJECT GUTENBERG EBOOK X ***`)
    const text = `Produced by X.\n\nChapter 0\n\n${start}\n\n${novel}\n${end}\n\nChapter 9\n\nThe license.\n`
    const plain = shape(read(novel))
    expect(shape(read(text, { removeGutenbergNotes: true, chapters: findChapters(text) }))).toEqual(plain)
    expect(shape(read(text, { removeGutenbergNotes: true }))).toEqual(plain)
    // chapters that a person put into the notes go with them; the others stay where they were put
    const line = (words: string) => text.split('\n').indexOf(words) + 1
    const chapters = [{ title: 'About', line: 1 }, { title: 'Mine', line: line('It began') }, { title: 'Chapter 9', line: line('Chapter 9'), headingLines: 1 }, { title: 'Marks', line: line(end), headingLines: 3 }]
    expect(shape(read(text, { removeGutenbergNotes: true, chapters }))).toEqual([': The Lanterns Chapter 1', 'Mine: Mine It began early. Chapter 2 It went on. Chapter 3 It ended.'])
    // and they stay if it is not asked, also in the first of several texts
    expect(read(text).text(read(text).span)).toContain('The license.')
    expect(shape(read([{ name: 'a', text }, { name: 'b', text: 'Some words.' }], { removeGutenbergNotes: true, chapters: [{ title: 'B', line: 1, textIndex: 1 }] }))).toEqual([': The Lanterns Chapter 1 It began early. Chapter 2 It went on. Chapter 3 It ended.', 'B: B Some words.'])
    // nothing beside the notes goes with them, also without an empty line between, and a heading may have an empty line in it
    const tight = `Produced by X.\n${start}\nChapter 1\n\nIt began.\n\nChapter 2\n\nIt ended.\n${end}\nThe license.`
    expect(shape(read(tight, { removeGutenbergNotes: true, chapters: [{ title: 'Mark', line: 2 }, { title: 'One', line: 3, headingLines: 2 }, { title: 'Two', line: 7, headingLines: 1 }] }))).toEqual(['One: One It began.', 'Two: Two It ended.'])
    expect(shape(read(tight, { removeGutenbergNotes: true, chapters: [{ title: 'Two', line: 9 }] }))).toEqual([': Chapter 1 It began. Chapter 2', 'Two: Two It ended.'])
    // an empty line is a place for a chapter where nothing was taken away
    expect(shape(read('a\n\nb', { chapters: [{ title: 'B', line: 2 }] }))).toEqual([': a', 'B: B b'])
  })

  it('is refused with what is wrong', () => {
    for (const [word, options] of [
      ['lineBreaks', { lineBreaks: 'none' }],
      ['removeGutenbergNotes', { removeGutenbergNotes: 1 }],
      ["'verse' in the options", { verse: true }],
      ['chapters must be a list', { chapters: {} }],
      ['metadata.authors', { metadata: { authors: 'Ann' } }],
      ['there is no text 1', { chapters: [{ title: 'A', line: 1, textIndex: 1 }] }],
      ['line 99', { chapters: [{ title: 'A', line: 99 }] }],
    ] as const) refuses(() => bookFromText(novel, wrong(options)), word)
    refuses(() => bookFromText(wrong(5)), 'the text must be')
  })
})

describe('what the tests of others found', () => {
  const text = (value: string) => ({ kind: 'text' as const, text: value })
  const paragraph = (value: string, more: object = {}) => ({ kind: 'paragraph' as const, inlines: [text(value)], ...more })
  const made = (book: NewBook) => openBook(writeEpub(book).bytes)

  it('a heading line that is gone takes no words with it, and no two chapters begin at one line', () => {
    const old = 'Chapter 1\n\nOne came.\n\nChapter 2\n\nTwo came.\n'
    const now = old.replace('Chapter 2\n\n', '')
    const book = made(bookFromText(now, { chapters: findChapters(now, { previous: findChapters(old) }) }))
    expect(book.text(book.span)).toContain('One came.\n\nTwo came.')
    const same = ['A', 'B', 'C'].map((_, i) => `Chapter ${i + 1}\n\nThe same words.\n\n`)
    const renamed = findChapters(same.join('')).map((one, i) => ({ ...one, title: 'ABC'[i] }))
    const found = findChapters(same[0] + same[2], { previous: renamed })
    expect(new Set(found.map(({ line }) => line)).size).toBe(found.length)
  })

  it('a note with a list in it stays one note', () => {
    const book = made({ metadata: { title: 'T' }, chapters: [{ title: '', content: { html: '<p><a href="#n">1</a></p><aside epub:type="footnote" id="n"><p>a</p><ul><li>b</li></ul><p>c</p></aside><p>d</p>' } }] })
    for (const again of [book, made({ metadata: { title: 'T' }, ...takeChapters(book, [book.chapters[0]]) })]) {
      const [link] = again.leafBlocks(again.span).flatMap((block) => ('inlines' in block ? block.inlines.filter(({ href }) => href) : []))
      expect(again.text(again.targetOf(link.href!)!).replace(/\s+/g, ' ')).toBe('a b c')
    }
  })

  it('a chapter that is taken stands under those that were around it, and under no other', () => {
    const chapter = (title: string, depth: number) => ({ title, depth, content: { text: title } })
    const book = made({ metadata: { title: 'T' }, chapters: [chapter('A', 0), chapter('P', 0), chapter('E', 1), chapter('F', 2)] })
    const depths = (...titles: string[]) => takeChapters(book, book.chapters.filter(({ title }) => titles.includes(title))).chapters.map(({ title, depth }) => `${title}${depth}`)
    expect([depths('A', 'E'), depths('P'), depths('F')]).toEqual([['A0', 'E0', 'F1'], ['P0', 'E1', 'F2'], ['F0']])
  })

  it('every id of a list or a line can be linked to', () => {
    const book = made({ metadata: { title: 'T' }, chapters: [{ title: '', content: { blocks: [{ kind: 'list', isOrdered: false, ids: ['a', 'b'], items: [{ blocks: [paragraph('x')] }] }, { kind: 'rule', ids: ['c', 'd'] }, { ...paragraph('y'), inlines: [{ ...text('go'), href: '#b' }, { ...text('on'), href: '#d' }] }] } }] })
    expect(book.check()).toEqual([])
  })

  it('a book in two series keeps the one that nobody changed', () => {
    const opf = '<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language><meta property="belongs-to-collection" id="a">One</meta><meta refines="#a" property="collection-type">series</meta><meta property="belongs-to-collection" id="b">Two</meta><meta refines="#b" property="collection-type">series</meta></metadata><manifest><item id="p" href="p.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="p"/></spine></package>'
    const page = '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><p>a</p></body></html>'
    const draft = editBook(openBook(makeZip({ 'META-INF/container.xml': CONTAINER_XML, 'OEBPS/content.opf': opf, 'OEBPS/p.xhtml': page })))
    draft.metadata.series = { name: 'New', position: '3' }
    const names = openBook(writeEpub(draft).bytes).epub.metadataElements.filter(({ attributes }) => attributes['property'] === 'belongs-to-collection').map(({ value }) => value)
    expect(names.sort()).toEqual(['New', 'Two'])
  })

  it.each<[string, () => unknown]>([
    ['a role that is no text', () => writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'A', role: 5 as never, content: { text: '' } }] })],
    ['a language that is none', () => writeEpub({ metadata: { title: 'T', language: 'Arabic!' }, chapters: [{ title: 'A', content: { text: '' } }] })],
    ['an unknown name in the series', () => writeEpub({ metadata: { title: 'T', series: { name: 'S', index: 2 } as never }, chapters: [{ title: 'A', content: { text: '' } }] })],
    ['an author without a name', () => writeEpub({ metadata: { title: 'T', authors: [''] }, chapters: [{ title: 'A', content: { text: '' } }] })],
    ['an inline of no kind', () => writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'A', content: { blocks: [{ kind: 'paragraph', inlines: [{ kind: 'txt', text: 'a' } as never] }] } }] })],
    ['an item without blocks', () => writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'A', content: { blocks: [{ kind: 'list', isOrdered: false, items: [{} as never] }] } }] })],
    ['no list of files', () => writeEpub({ metadata: { title: 'T' }, files: 'x' as never, chapters: [{ title: 'A', content: { text: '' } }] })],
    ['nothing for a chapter', () => takeChapters(made({ metadata: { title: 'T' }, chapters: [{ title: 'A', content: { text: 'a' } }] }), [undefined as never])],
  ])('%s is refused as an invalid argument', (_, run) => expect(run).toThrow(expect.objectContaining({ code: 'invalid_argument' })))
})
