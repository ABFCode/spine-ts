// What a parsed book promises, and what a rewritten one keeps: found by making small
// mistakes in the source that no other test noticed.
import { describe, expect, it } from 'vitest'
import { blockInlines, blocksToText, blockToText, parse, parseXhtmlBlocks, type Block, type ChapterOptions, type Inline, type ParseOptions, type Table, type TocItem } from '../src'
import { escapeWords } from '../src/strayTags'
import { bookToSpec, writeEpub, type BookToSpecOptions } from '../src/write'
import { cssOf, extractDocumentMetadata } from '../src/write/documentMetadata'
import { repairDocument, write } from '../src/write/repair'
import { collectWarnings, CONTAINER_XML, encryptionXml, makeZip } from './helpers'

const X = 'application/xhtml+xml'
const page = (body: string, head = '<title>P</title>', attrs = '', bodyAttrs = '') =>
  `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"${attrs}><head>${head}</head><body${bodyAttrs}>${body}</body></html>`
const item = (id: string, href: string, type = X, rest = '') => `<item id="${id}" href="${href}" media-type="${type}" ${rest}/>`
const link = (href: string, label: string, rest = '') => `<li><a href="${href}"${rest}>${label}</a></li>`

interface Parts {
  /** Bodies, or whole pages; they are listed, and are the reading order. */
  pages?: Record<string, string>
  /** What is in `<metadata>` for the title. */
  title?: string
  id?: string
  version?: string
  metadata?: string
  manifest?: string
  spine?: string
  /** After the spine. */
  more?: string
  /** The entries of the contents page. */
  nav?: string
  landmarks?: string
  files?: Record<string, string | Uint8Array>
}
function epub({ pages = { 'a.xhtml': '<p>a</p>' }, title = '<dc:title>T</dc:title>', id = 'urn:x:1', version = '3.0', metadata = '', manifest = '', spine, more = '', nav, landmarks, files = {} }: Parts = {}): Uint8Array {
  const names = Object.keys(pages)
  const list = (type: string, entries: string) => `<nav epub:type="${type}"><ol>${entries}</ol></nav>`
  return makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="${version}" unique-identifier="uid"><metadata>${title}<dc:language>en</dc:language><dc:identifier id="uid">${id}</dc:identifier>${metadata}</metadata><manifest>${names.map((name, i) => item(`p${i}`, name)).join('')}${nav === undefined ? '' : item('nav', 'nav.xhtml', X, 'properties="nav"')}${manifest}</manifest><spine>${spine ?? names.map((_, i) => `<itemref idref="p${i}"/>`).join('')}</spine>${more}</package>`,
    ...(nav === undefined ? {} : { 'OEBPS/nav.xhtml': page(list('toc', nav) + (landmarks === undefined ? '' : list('landmarks', landmarks))) }),
    ...Object.fromEntries(names.map((name) => [`OEBPS/${name}`, pages[name].startsWith('<html') || pages[name].startsWith('<?xml') ? pages[name] : page(pages[name])])),
    ...files,
  })
}
const read = (parts?: Parts, options?: ParseOptions) => parse(epub(parts), options)
const codeOf = (act: () => unknown): unknown => {
  try {
    act()
  } catch (error) {
    return (error as { code?: unknown }).code
  }
  return 'nothing thrown'
}
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
const png = (name: string) => item(name, `${name}.png`, 'image/png')


describe('the text of a block', () => {
  const texts = (html: string, options?: Parameters<typeof blockToText>[1]) => parseXhtmlBlocks(page(html)).map((block) => blockToText(block, options))

  it('of verse keeps the shape of the lines, whatever they are all set in by, past empty lines', () => {
    expect(texts('<p>&#160;&#160;One<br/><br/>&#160;&#160;&#160;Two<br/>&#160;&#160;Three</p>')).toEqual(['One\n\n\u00a0Two\nThree'])
  })

  it('is empty where a table or a `<pre>` shows nothing, and does not end in empty lines', () => {
    expect(texts('<table><tr><td></td><td></td></tr><tr><td></td></tr></table>')).toEqual([''])
    expect(texts('<table><tr><td>a</td></tr><tr><td></td></tr></table>')).toEqual(['a'])
    expect(texts('<pre>\n\n </pre>')).toEqual([''])
    expect(texts('<pre>  if x:\n    go\n\n\t </pre>')).toEqual(['  if x:\n    go'])
  })

  it('has one space for a line break that is not kept', () => {
    expect(texts('<p>a <br/> b</p>', { preserveLineBreaks: false })).toEqual(['a b'])
  })

  it('leaves out lines across the page when asked', () => {
    expect(texts('<p>a</p><hr/><p>b</p>', { includeHorizontalRules: false })).toEqual(['a', '', 'b'])
  })

  it('leaves out headings when asked, and shows the words for pictures', () => {
    expect(texts('<h1>One</h1><p>a</p>', { includeHeadings: false })).toEqual(['', 'a'])
    expect(texts('<pre>a <img src="p.png" alt="map"/></pre>')).toEqual(['a map'])
    expect(texts('<figure><img src="1.png" alt="map"/><img src="2.png" alt="plan"/></figure>')).toEqual(['map plan'])
  })

  it('takes blocks made by hand, with a level that no heading has, or without inlines', () => {
    const marked = (level: number) => blockToText({ kind: 'heading', level, inlines: [{ kind: 'text', text: 'T' }] }, { headingMarkers: true })
    expect([0, 1, 6, 9].map(marked)).toEqual(['# T', '# T', '###### T', '###### T'])
    const nothing: Block[] = [{ kind: 'paragraph' }, { kind: 'pre' }, { kind: 'paragraph', inlines: [{ kind: 'text' }] }, { kind: 'pre', inlines: [{ kind: 'text' }] }, { kind: 'table', table: { rows: [] } }]
    expect(nothing.map((block) => blockToText(block))).toEqual(['', '', '', '', ''])
  })
})

it('all links and pictures of a page are found, also in cells, captions, and figures', () => {
  const blocks = parseXhtmlBlocks(page('<hr/><table><caption>cap</caption><tr><td>a<table><tr><td>in</td></tr></table>b</td></tr></table><figure><img src="1.png"/><figcaption>fig</figcaption></figure><p>p</p>'))
  expect([...blockInlines(blocks)].map(({ text, src }) => src ?? text).filter((text) => text !== '\n')).toEqual(['cap', 'a', 'in', 'b', '1.png', 'fig', 'p'])
})

describe('chunks', () => {
  const cut = (text: string, maxChars: number) => read({ pages: { 'a.xhtml': /^<(?:p|pre)>/.test(text) ? text : `<p>${text}</p>` } }).chunks({ maxChars }).map((chunk) => chunk.text)

  it('have other ids in another book, also where the two run together to the same', () => {
    const id = (identifier: string, title: string) => read({ id: identifier, title: `<dc:title>${title}</dc:title>` }).chunks()[0].id
    expect(id('x1', '2 Kings')).toBe(id('x1', '2 Kings'))
    expect(new Set([id('x1', '2Kings'), id('x12', 'Kings'), id('x1', '3 Kings'), id('x2', '2 Kings')]).size).toBe(4)
    // a package may forget to say which identifier is its own
    const opf = (identifier: string) => `<package><metadata><identifier>${identifier}</identifier><title>T</title></metadata><manifest>${item('a', 'a.xhtml')}</manifest><spine><itemref idref="a"/></spine></package>`
    const [one, other] = ['x1', 'x2'].map((identifier) => read({ files: { 'OEBPS/content.opf': opf(identifier) } }))
    expect(one.metadata.identifiers[0].value).toBe('x1')
    expect(one.chunks()[0].id).not.toBe(other.chunks()[0].id)
  })

  it.each([
    ['an abbreviation, which a small letter follows', 'It took them approx. ten minutes to get there', 28, ['It took them approx. ten', 'minutes to get there']],
    ['an initial', 'They all wanted J. Verne to come along', 26, ['They all wanted J. Verne', 'to come along']],
    ...['p.', 'pp.', 'no.', 'nos.', 'No.', 'nr.', 'vol.', 'fig.', 'Fig.', 'ch.'].map((short): [string, string, number, string[]] =>
      [`"${short}" with its number`, `This is in the book on ${short} 12 of the first part`, 28 + short.length, [`This is in the book on ${short} 12`, 'of the first part']]),
  ])('are not cut behind %s', (_, text, maxChars, pieces) => expect(cut(text, maxChars)).toEqual(pieces))

  it.each([
    ['a question, whatever letter follows', 'Who on earth was calling? iPhones rang all over the hall', 36, ['Who on earth was calling?', 'iPhones rang all over the hall']],
    ['a year', 'That was in 1999. Then we left for home', 28, ['That was in 1999.', 'Then we left for home']],
    ['a short name after an initial', 'Go and ask J. Go. Then come home with us', 28, ['Go and ask J. Go.', 'Then come home with us']],
    ['a word that ends like an abbreviation', 'They rode into the gulch. 12 men were there', 34, ['They rode into the gulch.', '12 men were there']],
    ['a sentence with a wide gap behind it', '<pre>And here it ends.     Then a new one starts</pre>', 28, ['And here it ends.', 'Then a new one starts']],
    ['a line of verse', 'The road is long<br/>and the night is cold', 25, ['The road is long', 'and the night is cold']],
    ['the last comma that fits', 'at last one, two, three, four and five', 26, ['at last one, two, three,', 'four and five']],
    ['the last comma that fits, in Chinese', '甲乙丙丁戊己，庚，辛壬癸子丑', 10, ['甲乙丙丁戊己，庚，', '辛壬癸子丑']],
  ])('are cut behind %s', (_, text, maxChars, pieces) => expect(cut(text, maxChars)).toEqual(pieces))

  it('are not cut inside a word with an apostrophe', () => {
    expect(cut('It seems they really don’t know the way', 25)).toEqual(['It seems they really', 'don’t know the way'])
  })

  it('say which part of a long block they hold, and where the text goes on', () => {
    const book = read({ pages: { 'a.xhtml': '<p>Short.</p><p>One two three. Four five six.</p><p>End.</p>' } })
    const chunks = book.chunks({ maxChars: 16 })
    expect(chunks.map(({ text, start, end, textRange }) => [text, start.blockIndex, end.blockIndex, textRange])).toEqual([
      ['Short.', 0, 1, undefined],
      ['One two three.', 1, 2, { blockIndex: 1, start: 0, end: 14 }],
      ['Four five six.', 1, 2, { blockIndex: 1, start: 15, end: 29 }],
      ['End.', 2, 0, undefined],
    ])
    expect(chunks.flatMap(({ anchors }) => anchors)).toEqual([])
  })

  it('hold what shows no text, and name only ids that are there', () => {
    const [chunk, ...others] = read({ pages: { 'a.xhtml': '<p>a</p><p><img src="p.png" alt=""/></p><hr/><p id="x"><img src="p.png" alt=""/></p>' } }).chunks({ text: { imagePlaceholder: '', includeHorizontalRules: false } })
    expect(others).toEqual([])
    expect(chunk).toMatchObject({ text: 'a', end: { spineIndex: 1, blockIndex: 0 }, anchors: ['x'] })
    expect(read({ pages: { 'a.xhtml': '<hr/>' } }).chunks()).toMatchObject([{ text: '---', anchors: [] }])
  })
})

describe('chapters', () => {
  const titles = (parts: Parts, options?: ChapterOptions) => read(parts).chapters(options).map(({ title }) => title)

  it('that go on in the next file have all of it', () => {
    const book = read({ pages: { 'a.xhtml': '<p>before</p><p>it</p><h1 id="one">One</h1><p>a</p>', 'b.xhtml': '<p>b</p><p>c</p><p>d</p><p>e</p>' }, nav: link('a.xhtml#one', 'One') })
    expect(book.chapters().map(({ title, text }) => [title, text])).toEqual([['a', 'before\n\nit'], ['One', 'One\n\na\n\nb\n\nc\n\nd\n\ne']])
  })

  it('leave no page out that stands before the first entry of the contents list', () => {
    const [first, second] = read({ pages: { 'cover.xhtml': '<p>Cover</p>', 'b.xhtml': '<h1>One</h1>' }, nav: link('b.xhtml', 'One') }).chapters()
    expect(first).toMatchObject({ text: 'Cover', href: 'OEBPS/cover.xhtml', start: { spineIndex: 0, blockIndex: 0 }, end: second.start })
    expect(second.title).toBe('One')
  })

  it('have the first of two titles for one place', () => {
    expect(titles({ nav: link('a.xhtml', 'One') + link('a.xhtml', 'Again') })).toEqual(['One'])
  })

  it('take their titles from where they are told to', () => {
    const parts: Parts = {
      pages: { 'first_page.xhtml': '<h1>Heading</h1>', 'b.xhtml': '<h1>Other</h1>', 'c.xhtml': '<p>c</p>' },
      nav: `<li><span>Part</span><ol>${link('first_page.xhtml', 'One')}${link('first_page.xhtml', 'Again')}</ol></li>${link('b.xhtml', '')}${link('b.xhtml', 'Two')}${link('gone.xhtml', 'Gone')}`,
    }
    const from = (titleSource: ChapterOptions['titleSource']) => titles(parts, { titleSource, titleFallback: '-', granularity: 'spine' })
    expect(from('toc')).toEqual(['One', 'Two', '-'])
    expect(from('heading')).toEqual(['Heading', 'Other', '-'])
    expect(from('filename')).toEqual(['first page', 'b', 'c'])
    expect(from('none')).toEqual(['-', '-', '-'])
    expect(from('auto')).toEqual(['One', 'Two', 'c'])
    expect(titles({ nav: link('a.xhtml', ''), pages: { 'a.xhtml': '<h1><a id="x"></a></h1><h1>Heading</h1>' } }, { titleSource: 'toc', titleFallback: '-', granularity: 'toc' })).toEqual(['-'])
    expect(titles({ nav: link('a.xhtml', ''), pages: { 'a.xhtml': '<h1><a id="x"></a></h1><h1>Heading</h1>' } })).toEqual(['Heading'])
  })

  it('follow the pages, whatever the order of the contents list', () => {
    const book = read({ pages: { 'a.xhtml': '<h1 id="1">1</h1><h1 id="2">2</h1>', 'b.xhtml': '<h1>3</h1>' }, nav: link('b.xhtml', 'Three') + link('a.xhtml#2', 'Two') + link('a.xhtml#1', 'One') })
    expect(book.chapters().map(({ title, text }) => [title, text])).toEqual([['One', '1'], ['Two', '2'], ['Three', '3']])
  })

  it('say it of the whole book, not of a file, that its contents list is of no use', () => {
    const chapter = (n: number) => `<h1>Chapter ${n}</h1>` + Array.from({ length: 200 }, (_, i) => `<p>${n * 7919 * (i + 1)} trees stood on the hill, and nobody spoke of ${i * 104729 + n} others.</p>`).join('')
    const book = read({ pages: { 'a.xhtml': Array.from({ length: 10 }, (_, i) => chapter(i + 1)).join('') }, nav: link('a.xhtml', 'Start') })
    expect(book.chapters()).toHaveLength(10)
    expect(book.chapters({ titleSource: 'heading' })).toHaveLength(10)
    expect(book.warnings).toMatchObject([{ code: 'toc', path: '' }])
  })
})

describe('a contents list made from headings', () => {
  it('nests them, leads to them, and has an id for each entry', () => {
    const book = read({ pages: { 'a.xhtml': '<h1 id="one">One</h1><h2>Part</h2><h2 id="x"></h2><h1>Two</h1>', 'b.xhtml': '<h2>Part</h2>' } })
    expect(book.toc).toMatchObject([
      { label: 'One', href: 'OEBPS/a.xhtml#one', children: [{ label: 'Part', href: 'OEBPS/a.xhtml', children: [] }, { label: 'Untitled', href: 'OEBPS/a.xhtml#x', children: [] }] },
      { label: 'Two', href: 'OEBPS/a.xhtml', children: [{ label: 'Part', href: 'OEBPS/b.xhtml', children: [] }] },
    ])
    const ids = (items: TocItem[]): string[] => items.flatMap(({ id, children }) => [id, ...ids(children)])
    expect(new Set(ids(book.toc)).size).toBe(5)
  })
})

describe('a heading that is only a picture', () => {
  const pages = { 'a.xhtml': '<h1><img src="1.png"/></h1><h2>Two</h2>' }
  it('gives no name of its own', () => {
    expect(read({ pages }).toc).toMatchObject([{ label: 'Untitled', children: [{ label: 'Two' }] }])
    expect(read({ pages, nav: '' }).chapters({ titleSource: 'heading' })[0].title).toBe('Two')
  })
  it('has the words that stand for the picture', () => {
    expect(read({ pages: { 'a.xhtml': '<h1><img src="1.png" alt="One"/></h1>' } }).toc).toMatchObject([{ label: 'One' }])
  })
})

describe('a title and cover from the first page', () => {
  const nothing = { id: '', language: '', type: '', fileAs: '', role: '', refinements: [] }
  const untitled = (body: string, head = '<title></title>', more?: Parts) => read({ title: '', pages: { 'a.xhtml': page(body, head), 'b.xhtml': page('', '<title>B</title>') }, ...more })

  it('are those of its head, else its first heading', () => {
    expect(untitled('<h1>Heading</h1>', '<title>Head</title>').metadata).toMatchObject({ title: 'Head', titles: [{ ...nothing, value: 'Head' }] })
    expect(untitled('<hr/><p>no title</p><h6>Six</h6><h1>One</h1>').metadata.title).toBe('Six')
    const { metadata, warnings } = untitled('<h2>The <i>first</i></h2><h1>Heading</h1>')
    expect(metadata.title).toBe('The first')
    expect(metadata.titles).toEqual([{ ...nothing, value: 'The first' }])
    expect(warnings).toMatchObject([{ code: 'metadata', message: expect.stringContaining('first page'), path: 'OEBPS/a.xhtml' }])
  })

  it('find the picture whatever follows its name', () => {
    for (const src of ['c.png#x', 'c.png?v=2']) expect(read({ pages: { 'a.xhtml': `<img src="${src}"/>` }, files: { 'OEBPS/c.png': PNG } }).metadata.coverHref).toBe('OEBPS/c.png')
  })

  it('are not made up where there are none', () => {
    const book = untitled('<p>a</p>')
    expect(book.metadata).toMatchObject({ title: 'Unknown', titles: [{ ...nothing, value: 'Unknown' }], coverHref: '' })
    expect(book.cover()).toBeUndefined()
    expect(book.warnings).toMatchObject([{ code: 'metadata', message: expect.stringContaining('title'), path: 'OEBPS/a.xhtml' }])
    // a reading order may start with a page that is not in the file
    const gone = read({ title: '', manifest: item('gone', 'gone.xhtml'), spine: '<itemref idref="gone"/><itemref idref="p0"/>' })
    expect(gone.metadata).toMatchObject({ title: 'Unknown', coverHref: '' })
  })

  it('do not take the place of those the book has', () => {
    const { metadata, warnings } = read({ pages: { 'a.xhtml': page('<h1>Heading</h1>', '<title>Head</title>') } })
    expect(metadata.titles).toEqual([{ ...nothing, value: 'T' }])
    expect(warnings).toEqual([])
  })

  it.each([
    ['the first picture', '<img src="1.png"/><img src="2.png"/>', 'OEBPS/1.png'],
    ['one with a file', '<img alt="x"/><img src=" 2.png "/><img src="1.png"/>', 'OEBPS/2.png'],
    ['one in a drawing, not a part of the drawing itself', '<svg><image href="#a"/><image href="data:image/png;base64,x"/><image xlink:href=" 2.png "/></svg>', 'OEBPS/2.png'],
    ['none that is not there', '<img src="3.png"/>', ''],
  ])('are %s', (_, html, coverHref) => {
    const book = untitled(html, undefined, { files: { 'OEBPS/1.png': PNG, 'OEBPS/2.png': PNG } })
    expect(book.metadata.coverHref).toBe(coverHref)
    expect(book.warnings.filter(({ message }) => message.includes('cover'))).toHaveLength(coverHref === '' ? 0 : 1)
  })
})

describe('pages', () => {
  it('say their language and direction, which XML writes its own way', () => {
    const info = (attrs: string, bodyAttrs?: string) => read({ pages: { 'a.xhtml': page('<p>a</p>', undefined, attrs, bodyAttrs) } }).pageInfo(0)
    expect(info(' xml:lang="fr"')).toEqual({ language: 'fr' })
    expect(info(' xml:lang="fr" lang="en"', ' dir="RTL"')).toEqual({ language: 'fr', dir: 'rtl' })
    expect(info(' xml:lang=" fr "', ' dir=" ltr "')).toEqual({ language: 'fr', dir: 'ltr' })
    expect(info(' dir="auto"')).toEqual({ dir: 'auto' })
    expect(info('')).toEqual({})
    expect(read().pageInfo(7)).toEqual({})
  })

  it('that are drawings show their words', () => {
    const book = read({
      manifest: item('d', 'd.svg', 'image/svg+xml') + png('p'), spine: '<itemref idref="d"/><itemref idref="p"/>',
      files: { 'OEBPS/d.svg': '<svg xmlns="http://www.w3.org/2000/svg"><text>Map of the hill</text></svg>', 'OEBPS/p.png': PNG },
    })
    expect(blocksToText(book.blocks(0))).toBe('Map of the hill')
    expect(book.blocks(1)).toMatchObject([{ kind: 'figure', figure: { images: [{ src: 'OEBPS/p.png' }] } }])
  })

  it('of a type that nobody reads are shown as the fallback they name, also over several steps', () => {
    const [f1, f2] = ['f1', 'f2'].map((id, i) => item(id, `${id}.bin`, 'application/x-unknown', `fallback="${['f2', 'f3'][i]}"`))
    const book = read({
      pages: { 'a.xhtml': '<p>shown</p>' }, spine: '<itemref idref="f2"/><itemref idref="f1"/><itemref idref="p0"/>',
      // f3 is not in the file, and the one after it is
      manifest: f1 + f2 + item('f3', 'f3.xhtml', X, 'fallback="p0"'), files: { 'OEBPS/f1.bin': '\x00\x01', 'OEBPS/f2.bin': '\x00\x01' },
    })
    expect([0, 1, 2].map((i) => blocksToText(book.blocks(i)))).toEqual(['shown', 'shown', 'shown'])
    expect(book.warnings).toEqual([])
  })

  it('of such a type are empty where no fallback can be read, with a warning', () => {
    const type = 'application/x-unknown'
    const book = read({
      manifest: item('f1', 'f1.bin', type, 'fallback="f2"') + item('f2', 'f2.bin', type, 'fallback="f1"') + item('f3', 'f3.bin', type, 'fallback="nowhere"') + item('f4', 'f4.mp4', 'video/mp4') + item('f5', 'f5.bin', type),
      spine: ['f1', 'f2', 'f3', 'f4', 'f5', 'p0'].map((id) => `<itemref idref="${id}"/>`).join(''),
      files: { 'OEBPS/f5.bin': 'words < more', 'OEBPS/f1.bin': 'words', 'OEBPS/f2.bin': 'words', 'OEBPS/f3.bin': 'words', 'OEBPS/f4.mp4': '<p>no page' },
    })
    expect([0, 1, 2, 3, 4].map((i) => book.blocks(i))).toEqual([[], [], [], [], []])
    expect(book.warnings.map(({ code, path }) => [code, path])).toEqual(['f1.bin', 'f2.bin', 'f3.bin', 'f4.mp4', 'f5.bin'].map((name) => ['content', `OEBPS/${name}`]))
    expect(book.warnings[0].message).toContain(type)
  })

  it.each([
    ['its type is of any text', 'application/x-unknown', '\n  <html><body><p>shown</p></body></html>'],
    ['it is plain text', 'text/plain', 'shown'],
    ['it is XML', 'application/xml', '<p>shown</p>'],
    ['it is an older book', 'text/x-oeb1-document', '<p>shown</p>'],
  ])('are read where %s', (_, type, text) => {
    expect(blocksToText(read({ manifest: item('f', 'f.bin', type), spine: '<itemref idref="f"/>', files: { 'OEBPS/f.bin': text } }).blocks(0))).toBe('shown')
  })

  it('are known by their names, even if the manifest gives them a wrong type', () => {
    for (const name of ['f.xhtml', 'f.html', 'f.htm', 'f.HTM']) {
      const book = read({ manifest: item('f', name, 'image/jpeg'), spine: '<itemref idref="f"/>', files: { [`OEBPS/${name}`]: page('<p>shown</p>') } })
      expect([name, blocksToText(book.blocks(0))]).toEqual([name, 'shown'])
    }
    const picture = read({ manifest: item('f', 'f.html.jpg', 'image/jpeg'), spine: '<itemref idref="f"/>', files: { 'OEBPS/f.html.jpg': 'x' } })
    expect(picture.blocks(0)).toMatchObject([{ kind: 'figure' }])
  })

  it('that cannot be read are empty, and reported once', () => {
    const book = read({ pages: { 'a.xhtml': '<p>a</p>', 'big.xhtml': `<p>${'word '.repeat(2000)}</p>` }, manifest: item('gone', 'gone.xhtml'), spine: '<itemref idref="p0"/><itemref idref="p1"/><itemref idref="gone"/>', nav: link('a.xhtml', 'A') }, { maxInflatedBytes: 5000 })
    const before = book.warnings.length
    expect([1, 2, 1, 2].map((i) => book.blocks(i))).toEqual([[], [], [], []])
    expect(book.pageInfo(1)).toEqual({})
    const [big, gone, ...more] = book.warnings.slice(before)
    expect(more).toEqual([])
    expect(big).toMatchObject({ code: 'content', path: 'OEBPS/big.xhtml', message: expect.stringContaining('limit') })
    expect(gone).toMatchObject({ code: 'content', path: 'OEBPS/gone.xhtml', message: expect.stringContaining('not found') })
    expect(book.blocksByHref('')).toEqual([])
    expect(book.blocks(9)).toEqual([])
  })

  it('report letters that are lost, and names that nobody defines', () => {
    const warnings = (html: string) => {
      const book = read({ pages: { 'a.xhtml': html } })
      book.blocks(0)
      return book.warnings
    }
    expect(warnings('<p>caf\ufffd</p>')).toMatchObject([{ code: 'content', path: 'OEBPS/a.xhtml' }])
    const names = ['foo1', 'foo2', 'foo3', 'foo4', 'foo5', 'foo6', 'foo7'].map((name) => `&${name};`)
    const [five, ...others] = warnings(`<p>${names.slice(0, 5).join(' ')}</p>`)
    expect(others).toEqual([])
    expect(five).toMatchObject({ code: 'entity', path: 'OEBPS/a.xhtml' })
    expect(five.message.endsWith(names.slice(0, 5).join(' '))).toBe(true) // and says of no others
    const [seven] = warnings(`<p>${names.join(' ')}</p>`)
    expect(seven.message).toMatch(/\b2 more/)
    expect(seven.message).not.toContain('foo6')
  })
})

it('an id without a page is looked for in reading order, however it is escaped', () => {
  const book = read({ pages: { 'a.xhtml': '<p>a</p>', 'b.xhtml': '<p>b</p><p id="x y">1</p>', 'c.xhtml': '<p id="x%20y">2</p><p id="only">3</p><p id="x y">4</p>' } })
  expect(book.resolveAnchor('#x%20y')).toEqual({ href: 'OEBPS/b.xhtml', spineIndex: 1, blockIndex: 1, id: 'x y' })
  expect(book.resolveAnchor('#only')).toMatchObject({ spineIndex: 2, blockIndex: 1 })
  expect(book.resolveAnchor('b.xhtml#x%20y')).toBeUndefined()
  for (const nowhere of ['#none', '#', '']) expect(book.resolveAnchor(nowhere)).toBeUndefined()
})

describe('the lists of a book', () => {
  const ncx = '<ncx><navMap><navPoint><navLabel><text>Old</text></navLabel><content src="a.xhtml"/></navPoint></navMap><pageList><pageTarget><navLabel><text>7</text></navLabel><content src="a.xhtml"/></pageTarget></pageList></ncx>'
  const parts: Parts = {
    manifest: item('ncx', 'toc.ncx', 'application/x-dtbncx+xml'), files: { 'OEBPS/toc.ncx': ncx },
    more: '<guide><reference type="text" title="Guide" href="a.xhtml"/></guide>',
  }
  const labels = (parts: Parts) => {
    const { toc, pageList, landmarks } = read(parts)
    return [toc, pageList, landmarks].map((list) => list.map(({ label }) => label))
  }

  it('are those of the contents page, and of an older one only what that lacks', () => {
    expect(labels({ ...parts, nav: link('a.xhtml', 'New'), landmarks: link('a.xhtml', 'Start', ' epub:type="bodymatter"') })).toEqual([['New'], ['7'], ['Start']])
    expect(labels({ ...parts, nav: '' })).toEqual([['Old'], ['7'], ['Guide']])
    const nav = page(`<nav epub:type="toc"><ol>${link('a.xhtml', 'New')}</ol></nav><nav epub:type="page-list"><ol>${link('a.xhtml', '1')}</ol></nav>`)
    expect(labels({ ...parts, nav: '', files: { ...parts.files, 'OEBPS/nav.xhtml': nav } })).toEqual([['New'], ['1'], ['Guide']])
  })
})

describe('damaged packages', () => {
  const pages = { 'OEBPS/b.xhtml': page('<h1>B</h1>'), 'OEBPS/a.html': page('<h1>A</h1>'), 'OEBPS/c.HTM': page('<h1>C</h1>'), 'notes.txt': 'x' }
  const bare = (files: Record<string, string | Uint8Array> = {}) => makeZip({ ...pages, ...files })
  const inOrder = ['OEBPS/a.html', 'OEBPS/b.xhtml', 'OEBPS/c.HTM']
  const container = (...paths: string[]) => `<container><rootfiles>${paths.map((path) => `<rootfile full-path="${path}"/>`).join('')}</rootfiles></container>`
  const OFF = { scanArchive: false }

  it('without any package file are read page by page, in the order of their paths', () => {
    const book = parse(bare())
    expect(book.spine).toEqual(inOrder.map((href) => ({ idRef: expect.any(String), href, linear: true, properties: [] })))
    expect(book.spine.map(({ idRef }) => book.manifest.get(idRef)?.href)).toEqual(inOrder)
    expect(book.toc.map(({ label }) => label)).toEqual(['A', 'B', 'C'])
    expect(book.metadata.title).toBe('P')
    expect(book.warnings.map(({ code, path }) => [code, path])).toEqual([['container', 'META-INF/container.xml'], ['container', ''], ['metadata', 'OEBPS/a.html']])
    expect(book.warnings.every(({ message }) => message !== '')).toBe(true)
    expect([...book.manifest.values()].map(({ properties }) => properties)).toEqual([[], [], []])
    const { rootfilePath, basePath, uniqueIdentifier, packageVersion, packagePrefix, packageLanguage, packageDir, pageProgression } = book
    expect([rootfilePath, basePath, uniqueIdentifier, packageVersion, packagePrefix, packageLanguage, packageDir, pageProgression]).toEqual(['', '', '', '', '', '', '', 'default'])
  })

  it('without one are read only as far as allowed', () => {
    const { toc, metadata, warnings } = parse(bare(), { fallbacks: { generateToc: false, generateMetadata: false } })
    expect([toc, metadata.title, warnings.length]).toEqual([[], '', 2])
    expect(codeOf(() => parse(bare(), { fallbacks: { inferSpine: false } }))).toBe('no_spine')
    expect(codeOf(() => parse(bare(), { fallbacks: OFF }))).toBe('missing_container')
    expect(codeOf(() => parse(bare({ 'META-INF/container.xml': container() }), { fallbacks: OFF }))).toBe('no_rootfile')
  })

  it('without one are not read where their pages are encrypted', () => {
    const encrypted = (uri: string) => bare({ 'META-INF/encryption.xml': encryptionXml([{ uri, algorithm: 'http://www.w3.org/2001/04/xmlenc#aes128-cbc' }]) })
    expect(codeOf(() => parse(encrypted('OEBPS/b.xhtml')))).toBe('drm_encrypted')
    expect(parse(encrypted('notes.txt')).warnings).toContainEqual({ code: 'drm', message: expect.stringContaining('1 '), path: 'META-INF/encryption.xml' })
  })

  it('with one that is no XML say nothing, and are read page by page', () => {
    const book = parse(bare({ 'META-INF/container.xml': CONTAINER_XML, 'OEBPS/content.opf': 'nothing here' }))
    const { spine, rootfilePath, uniqueIdentifier, packageVersion, packagePrefix, packageLanguage, packageDir, pageProgression, landmarks, pageList } = book
    expect(spine.map(({ href }) => href)).toEqual(inOrder)
    expect({ rootfilePath, uniqueIdentifier, packageVersion, packagePrefix, packageLanguage, packageDir, pageProgression, landmarks, pageList }).toEqual({
      rootfilePath: 'OEBPS/content.opf', uniqueIdentifier: '', packageVersion: '', packagePrefix: '', packageLanguage: '', packageDir: '', pageProgression: 'default', landmarks: [], pageList: [],
    })
    const [opf, order] = book.warnings
    expect(opf).toMatchObject({ code: 'opf', path: 'OEBPS/content.opf', message: expect.stringContaining('malformed') })
    expect(order).toMatchObject({ code: 'spine', path: 'OEBPS/content.opf', message: expect.stringContaining('path order') })
  })

  it('with a container that names no file that is there say which it named', () => {
    const files = { 'META-INF/container.xml': container('OEBPS/gone.opf'), 'OEBPS/content.opf': 'x' }
    const { rootfilePath, warnings } = parse(bare(files))
    expect(rootfilePath).toBe('OEBPS/content.opf')
    expect(warnings[0]).toMatchObject({ code: 'container', path: 'OEBPS/gone.opf', message: expect.stringContaining('OEBPS/gone.opf') })
    expect(codeOf(() => parse(bare(files), { fallbacks: OFF }))).toBe('no_rootfile')
    expect(codeOf(() => parse(bare(files), { rootfilePath: 'other.opf' }))).toBe('no_rootfile')
    expect(() => parse(bare(files), { rootfilePath: 'other.opf' })).toThrow(/^rootfilePath/) // not what the container names
  })

  it('name the first items of the reading order that the list does not have', () => {
    const [{ code, path, message }] = read({ spine: ['p0', 'i1', 'i2', 'i3', 'i4', 'i5', 'i6'].map((id) => `<itemref idref="${id}"/>`).join('') }).warnings
    expect([code, path]).toEqual(['spine', 'OEBPS/content.opf'])
    expect(message).toContain('i1, i2, i3, i4, i5')
    expect(message).not.toContain('i6')
  })

  it('get no title and cover from a page if that is not wanted', () => {
    const { metadata, warnings } = read({ title: '', pages: { 'a.xhtml': '<h1>One</h1><img src="p.png"/>' }, files: { 'OEBPS/p.png': PNG } }, { fallbacks: { generateMetadata: false } })
    expect([metadata.title, metadata.titles, metadata.coverHref, warnings]).toEqual(['', [], '', []])
  })

  it('without a reading order have the pages of the list in the order of their paths', () => {
    const book = read({ pages: { 'b.xhtml': '<p>b</p>', 'c.xhtml': '<p>c</p>', 'a.xhtml': '<p>a</p>' }, manifest: png('p'), spine: '', files: { 'OEBPS/p.png': PNG, 'OEBPS/0.xhtml': page('unlisted') } })
    expect(book.spine).toEqual([['p2', 'a'], ['p0', 'b'], ['p1', 'c']].map(([idRef, name]) => ({ idRef, href: `OEBPS/${name}.xhtml`, linear: true, properties: [] })))
    expect(codeOf(() => read({ pages: {}, manifest: png('p'), files: { 'OEBPS/p.png': PNG } }))).toBe('no_spine')
  })

  it('name the first pages that are lost or shown again and again', () => {
    const names = Array.from({ length: 7 }, (_, i) => `gone${i}`)
    const lost = read({ manifest: names.map((name) => item(name, `${name}.xhtml`)).join(''), spine: ['p0', ...names].map((id) => `<itemref idref="${id}"/>`).join('') })
    expect(lost.warnings[0]).toMatchObject({ code: 'spine', path: 'OEBPS/content.opf' })
    expect(lost.warnings[0].message).toContain(names.slice(0, 5).map((name) => `OEBPS/${name}.xhtml`).join(', '))
    expect(lost.warnings[0].message).not.toContain('gone5')
    const again = read({ spine: '<itemref idref="p0"/>'.repeat(30) })
    expect(again.spine).toHaveLength(1)
    expect(again.warnings).toMatchObject([{ code: 'spine', path: 'OEBPS/content.opf', message: expect.stringContaining('29') }])
  })

  it('with several versions of the book are read in the fullest one', () => {
    const opf = (pages: number, items = pages, title = 'T') => `<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>${title}</dc:title></metadata><manifest>${Array.from({ length: items }, (_, i) => item(`p${i}`, `${i}.xhtml`)).join('')}</manifest><spine>${'<itemref idref="p0"/>'.repeat(pages)}</spine></package>`
    const versions = (...opfs: string[]) => {
      const names = opfs.map((_, i) => `${i}.opf`)
      return { 'META-INF/container.xml': container(...names, '0.opf'), '0.xhtml': page('<p>a</p>'), ...Object.fromEntries(opfs.map((text, i) => [names[i], text])) }
    }
    const chosen = (...opfs: string[]) => parse(makeZip(versions(...opfs)))
    expect(chosen(opf(1, 9), opf(2, 1)).rootfilePath).toBe('1.opf') // pages first
    expect(chosen(opf(1), opf(1, 2)).rootfilePath).toBe('1.opf') // then files
    expect(chosen(opf(1, 1, ''), opf(1)).rootfilePath).toBe('1.opf') // then a title
    expect(chosen(opf(1), opf(1)).rootfilePath).toBe('0.opf') // then the one that is named first
    expect(chosen('broken', opf(1)).rootfilePath).toBe('1.opf')
    expect(chosen('broken', '<package/>').rootfilePath).toBe('1.opf')
    expect(chosen('broken', 'broken').warnings.map(({ code }) => code)).toEqual(['container', 'opf', 'spine', 'metadata'])
    // but in the one that is asked for, and never in one that the container does not name
    expect(parse(makeZip(versions(opf(1), opf(2))), { rootfilePath: '0.opf' }).rootfilePath).toBe('0.opf')
    expect(parse(makeZip({ ...versions(opf(1)), 'META-INF/container.xml': container('gone.opf', '0.opf'), 'z.opf': opf(3) })).rootfilePath).toBe('0.opf')
    // a hostile file can name thousands
    expect(chosen(...Array.from({ length: 100 }, () => opf(1)), opf(2)).rootfilePath).toBe('0.opf')
    const { warnings } = chosen(...Array.from({ length: 8 }, () => opf(1)))
    const several = warnings.find(({ code }) => code === 'container')
    expect(several).toMatchObject({ path: '0.opf', message: expect.stringContaining('1.opf, 2.opf, 3.opf, 4.opf, 5.opf') })
    expect(several?.message).not.toContain('6.opf')
    expect(chosen(opf(1)).warnings.filter(({ code }) => code === 'container')).toEqual([]) // named twice, and still one
  })
})

it('a book is not read if one of its pages is encrypted', () => {
  const encrypted = (uri: string) => ({ pages: { 'a.xhtml': '<p>a</p>', 'b.xhtml': '<p>b</p>' }, manifest: png('p'), files: { 'OEBPS/p.png': PNG, 'META-INF/encryption.xml': encryptionXml([{ uri, algorithm: 'http://www.w3.org/2001/04/xmlenc#aes128-cbc' }]) } })
  expect(codeOf(() => read(encrypted('OEBPS/b.xhtml')))).toBe('drm_encrypted')
  expect(read(encrypted('OEBPS/p.png')).warnings).toMatchObject([{ code: 'drm', path: 'META-INF/encryption.xml', message: expect.stringContaining('1 ') }])
})

it('the limit for a file is a number from 1', () => {
  for (const maxInflatedBytes of [0, 0.5, -1, Number.NaN]) expect(codeOf(() => read({}, { maxInflatedBytes }))).toBe('invalid_input')
  expect(codeOf(() => read({}, { maxInflatedBytes: 1 }))).not.toBe('invalid_input')
})

it('a file is given in bytes, not in larger numbers', () => {
  expect(codeOf(() => parse(new Uint16Array(8) as unknown as Uint8Array))).toBe('invalid_input')
})

it('a cover that is not in the file is none', () => {
  const book = read({ manifest: item('c', 'gone.png', 'image/png', 'properties="cover-image"') })
  expect(book.cover()).toBeUndefined()
})

describe('words in angle brackets', () => {
  const kept = (html: string) => expect([html, escapeWords(html)]).toEqual([html, html])
  it.each([
    ['one of which is also the name of an attribute', '<p>a <saint of="" style=""></saint> b</p>', '<p>a &lt;saint of style&gt;</saint> b</p>'],
    ['that begin like an element which the page also has', '<p>an <S Rank> and <S>old</S></p>', '<p>an &lt;S Rank&gt; and <S>old</S></p>'],
    ['with a mark that begins like a prefix of XML inside', '<p>the <S orc-data-thief></p>', '<p>the &lt;S orc-data-thief&gt;</p>'],
    ['after a section that is no markup', '<p><![CDATA[ <Foo Bar> ]]> and <Level Up></p>', '<p><![CDATA[ <Foo Bar> ]]> and &lt;Level Up&gt;</p>'],
  ])('are kept: %s', (_, html, out) => expect(escapeWords(html)).toBe(out))

  it('are not seen in markup', () => {
    kept('<p epigraph="">x</p>') // small letters, an attribute that nobody knows
    kept('<Div Foo>x</Div>') // ends as it began
    kept('<P Align class="x">a') // an attribute with a value
    kept('<P Align class>a') // not written as the words of a name are
    kept('<p>a <Foo bar <b>x</b></p>') // is not closed
    kept('<Table Nowrap>a') // written so on purpose
    kept('<P  Id = "x">a')
    kept('<p><![CDATA[ <Foo Bar> ') // never ends
  })
})

function rewrite(bytes: Uint8Array, options?: BookToSpecOptions) {
  const { warnings, onWarning } = collectWarnings()
  const source = parse(bytes)
  const spec = bookToSpec(source, { ...options, onWarning })
  const written = writeEpub(spec, { onWarning })
  const book = parse(written)
  return { spec, book, opf: book.openTextResource(book.rootfilePath)!, text: (path: string) => book.openTextResource(path)!, isSame: (path: string) => book.openTextResource(path) === source.openTextResource(path), warnings }
}
const REBUILD: BookToSpecOptions = { documents: 'rebuild' }
const LEGACY = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">'
const DECLARED = '<?xml version="1.0" encoding="utf-8"?>\n'
const named = (code: string, path: string, message = '') => ({ code, path, message: expect.stringContaining(message) })

describe('rewriting a sound book', () => {
  const parts: Parts = {
    pages: { 'cover.xhtml': '<p><img src="p.png" alt=""/></p>', 'a.xhtml': page('<h1>One</h1><p id="s">s</p>', '<title>One</title><link rel="stylesheet" href="s.css"/>'), 'b.xhtml': '<p>b</p>' },
    manifest: item('css', 's.css', 'text/css') + item('p', 'p.png', 'image/png', 'properties="cover-image"') + item('help', 'help.xhtml', X, 'properties="scripted"'),
    spine: '<itemref idref="p0" linear="no"/><itemref idref="p1"/><itemref idref="p2"/>',
    nav: `<li><span>Part</span><ol>${link('a.xhtml', 'One', ' id="one"')}${link('a.xhtml#s', 'Section')}${link('b.xhtml', 'Two')}</ol></li>`,
    landmarks: link('nav.xhtml', 'Contents', ' epub:type="toc"') + link('nav.xhtml#toc', 'List', ' epub:type="toc"') + link('a.xhtml', 'Start', ' epub:type="bodymatter"'),
    files: { 'OEBPS/s.css': 'p {}', 'OEBPS/p.png': PNG, 'OEBPS/help.xhtml': page('<p>help</p>') },
  }

  it('changes no page, and has nothing to report', () => {
    const { warnings, isSame } = rewrite(epub(parts))
    expect(warnings).toEqual([])
    expect(['cover.xhtml', 'a.xhtml', 'b.xhtml', 'help.xhtml'].filter((name) => !isSame(`OEBPS/${name}`))).toEqual([])
    expect(rewrite(epub({ ...parts, version: '2.0', landmarks: undefined })).warnings).toEqual([])
  })

  it('keeps pages beside the reading order there, the cover, and what files are said to need', () => {
    const { spec, book } = rewrite(epub(parts))
    expect(book.spine.map(({ linear }) => linear)).toEqual([false, true, true])
    expect(spec.cover).toEqual({ href: 'OEBPS/p.png' })
    expect(book.metadata.coverHref).toBe('OEBPS/p.png')
    const properties = Object.fromEntries([...book.manifest.values()].map(({ href, properties }) => [href, properties]))
    expect(properties).toMatchObject({ 'OEBPS/p.png': ['cover-image'], 'OEBPS/s.css': [], 'OEBPS/help.xhtml': ['scripted'] })
  })

  it('names each chapter as the contents list does at first, on whatever level', () => {
    expect(rewrite(epub(parts)).spec.chapters.map(({ title }) => title)).toEqual(['Section 1', 'One', 'Two'])
  })

  it('has a landmark for the contents page only where that is a page of the book', () => {
    const labels = (spine?: string) => rewrite(epub({ ...parts, spine })).book.landmarks.map(({ label }) => label)
    expect(labels()).toEqual(['Start'])
    expect(labels('<itemref idref="nav"/><itemref idref="p1"/>')).toEqual(['Contents', 'List', 'Start'])
  })

  it('keeps a contents list of which one entry works', () => {
    const nav = `<li><span>Part</span><ol>${link('gone.xhtml', 'Gone')}${link('a.xhtml', 'One')}</ol></li>`
    expect(rewrite(epub({ nav })).book.toc).toMatchObject([{ label: 'Part', children: [{ label: 'One', href: 'OEBPS/a.xhtml' }] }])
    const dead = `<li><span>Part</span><ol>${link('gone.xhtml', 'Gone')}</ol></li>`
    expect(rewrite(epub({ nav: dead })).spec.toc).toEqual([{ label: 'Section 1', href: 'OEBPS/a.xhtml' }])
  })

  it('needs nobody who listens', () => {
    const spec = bookToSpec(read({ spine: '<itemref idref="p0" linear="no"/>', files: { 'META-INF/signatures.xml': '<signatures/>' } }))
    expect(parse(writeEpub(spec)).spine).toHaveLength(1)
  })
})

describe('rewriting reports', () => {
  it.each<[string, Parts, ReturnType<typeof named>[]]>([
    ['a page that is listed twice', { spine: '<itemref idref="p0"/><itemref idref="p0"/>' }, [named('spine', 'OEBPS/a.xhtml')]],
    ['a book with no page in the main reading order', { spine: '<itemref idref="p0" linear="no"/>' }, [named('spine', 'OEBPS/content.opf')]],
    ['a file that the manifest forgot', { pages: { 'a.xhtml': '<p><img src="p.png" alt=""/></p>' }, files: { 'OEBPS/p.png': PNG } }, [named('resource', 'OEBPS/p.png', 'OEBPS/a.xhtml')]],
    ['a stylesheet that is not there, once', { pages: { 'a.xhtml': page('<p>a</p>', '<title>P</title>' + '<link rel="stylesheet" href="gone.css"/>'.repeat(2)) } }, [named('resource', 'OEBPS/a.xhtml', 'OEBPS/gone.css')]],
    ['a fallback that is not there', { manifest: item('f', 'f.bin', 'application/x-unknown', 'fallback="g"') + item('g', 'g.png', 'image/png'), files: { 'OEBPS/f.bin': 'x' } }, [named('resource', 'OEBPS/f.bin', 'OEBPS/g.png'), named('resource', 'OEBPS/g.png', 'left out')]],
    ['a page that is not there', { spine: '<itemref idref="p0"/><itemref idref="g"/>', manifest: item('g', 'gone.xhtml') }, [named('content', 'OEBPS/gone.xhtml', 'empty')]],
    ['a page that can only be rebuilt', { pages: { 'a.xhtml': `<p>a${'<div>'.repeat(5000)}</p>` } }, [named('content', 'OEBPS/a.xhtml', 'rebuilt from its blocks')]],
    ['signatures, which no longer hold', { files: { 'META-INF/signatures.xml': '<signatures/>', 'META-INF/manifest.xml': '<manifest/>' } }, [named('resource', 'META-INF/manifest.xml'), named('resource', 'META-INF/signatures.xml')]],
    ['other versions of the book', { files: { 'b.opf': 'x', 'c.OPF': 'x' } }, [named('container', 'OEBPS/content.opf', 'b.opf, c.OPF')]],
  ])('%s', (_, parts, expected) => {
    const { warnings, onWarning } = collectWarnings()
    bookToSpec(read({ nav: link('a.xhtml', 'A'), ...parts }), { onWarning })
    expect(warnings.sort((a, b) => (a.path < b.path ? -1 : 1))).toEqual(expected)
  })

  it('what a page made from blocks loses, by name', () => {
    const math = '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math>'
    const { warnings } = rewrite(epub({ nav: link('a.xhtml', 'A'), pages: { 'a.xhtml': `<p>a ${math}<q>b</q></p>` } }), REBUILD)
    expect(warnings).toEqual([named('content', 'OEBPS/a.xhtml', 'math, q')])
  })
})

describe('rewriting without the other files', () => {
  it('drops what belongs to them without a word, and keeps pages that blocks cannot hold', () => {
    const math = '<p><math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math></p>'
    const head = '<title>P</title><link rel="stylesheet" href="s.css"/>'
    const { book, opf, text, isSame, warnings } = rewrite(epub({
      nav: link('a.xhtml', 'A'), pages: { 'a.xhtml': page('<p>a</p>', head), 'b.xhtml': page(math, head) },
      manifest: item('css', 's.css', 'text/css') + item('d', 'd.svg', 'image/svg+xml', 'fallback="p"') + png('p') + item('far', 'https://x.test/a.mp3', 'audio/mpeg'),
      spine: '<itemref idref="p0"/><itemref idref="p1"/><itemref idref="d"/>',
      files: { 'OEBPS/s.css': 'p {}', 'OEBPS/p.png': PNG, 'OEBPS/d.svg': '<svg xmlns="http://www.w3.org/2000/svg"><text>d</text></svg>' },
    }), { includeResources: false })
    expect(text('OEBPS/a.xhtml')).not.toContain('s.css')
    expect(isSame('OEBPS/b.xhtml')).toBe(true)
    expect(opf).not.toMatch(/fallback=|x\.test|s\.css"|p\.png/)
    expect(book.spine).toHaveLength(3)
    expect(warnings.filter(({ path }) => path !== 'OEBPS/b.xhtml')).toEqual([])
  })
})

it('a file that the manifest forgot gets an entry that says no more than its type', () => {
  const { book } = rewrite(epub({ pages: { 'a.xhtml': '<p><img src="p.png" alt=""/></p><p><img src="q.png" alt=""/></p>' }, files: { 'OEBPS/p.png': PNG, 'OEBPS/q.png': PNG } }))
  expect([...book.manifest.values()].find(({ href }) => href.endsWith('q.png'))).toMatchObject({ mediaType: 'image/png', properties: [] })
})

describe('files from the web', () => {
  it('are named once, with what the manifest says of them, if that is enough', () => {
    const url = 'https://x.test/a.mp3'
    const manifest = item('m1', url, 'audio/mpeg', 'properties="x:loud"') + item('m2', url, 'audio/mpeg') + '<item id="m3" href="https://x.test/what"/>'
    const { spec, book } = rewrite(epub({ manifest }))
    expect(spec.resources).toMatchObject([{ href: url, mediaType: 'audio/mpeg', properties: ['x:loud'] }])
    expect([...book.manifest.values()].filter(({ href }) => href.startsWith('https:'))).toMatchObject([{ href: url, mediaType: 'audio/mpeg' }])
  })
})

describe('paths that no book can have', () => {
  /** A book of one page and one picture at such paths. */
  const moved = (name: string, more: Parts = {}, options?: BookToSpecOptions) =>
    rewrite(epub({ nav: link('a.xhtml', 'A') + link(name, 'Moved'), pages: { 'a.xhtml': '<p>a</p>' }, manifest: item('m', name), spine: '<itemref idref="p0"/><itemref idref="m"/>', ...more, files: { [name.replace('../', '')]: page('<p>moved</p>'), ...more.files } }), options)

  it('of pages change to free ones of the same kind', () => {
    const hrefs = (...args: Parameters<typeof moved>) => moved(...args).book.spine.map(({ href }) => href)
    expect(hrefs('../META-INF/v1.2.xhtml')).toEqual(['OEBPS/a.xhtml', 'page-1.xhtml'])
    expect(hrefs('../META-INF/v1.d/te')).toEqual(['OEBPS/a.xhtml', 'page-1.xhtml'])
    expect(hrefs('../META-INF/m.xhtml', { files: { 'page-1.xhtml': 'mine' } })).toEqual(['OEBPS/a.xhtml', 'page-page-1.xhtml'])
  })

  it('are reported with the page, and what it means for links', () => {
    const { warnings, book } = moved('../META-INF/m.xhtml')
    expect(warnings).toEqual([named('spine', 'META-INF/m.xhtml', 'page-1.xhtml'), named('content', 'OEBPS/content.opf', 'rebuilt')])
    expect(book.toc[1]).toMatchObject({ label: 'Moved', href: 'page-1.xhtml' })
    const kept = moved('../META-INF/m.xhtml', {}, { documents: 'keep' })
    expect(kept.isSame('OEBPS/a.xhtml')).toBe(true)
    expect(kept.warnings[1]).toEqual(named('content', 'OEBPS/content.opf', 'still link'))
  })

  it('are changed in what the head of a page names', () => {
    const { text } = moved('../META-INF/m.xhtml', { pages: { 'a.xhtml': page('<p>a</p>', '<title>P</title><link rel="next" href="../META-INF/m.xhtml"/>') } })
    expect(text('OEBPS/a.xhtml')).toContain('href="../page-1.xhtml"')
  })

  it('are not repeated in full where they have no end', () => {
    const long = 'x'.repeat(5000)
    const { warnings, book } = moved(`../${long}.xhtml`, { pages: { 'a.xhtml': `<p><img src="../${long}.png" alt=""/>a</p>` }, files: { [`${long}.png`]: PNG } })
    expect(blocksToText(book.blocks(1))).toBe('moved')
    const own = warnings.filter(({ message }) => message.startsWith('the path of'))
    expect(own.map(({ code }) => code)).toEqual(['spine', 'resource'])
    expect(own.every(({ message }) => message.length < 300)).toBe(true)
  })

  it('of the package itself are no files of the book', () => {
    const { text, warnings } = rewrite(epub({ nav: link('a.xhtml', 'A'), pages: { 'a.xhtml': page('<p>a</p>', '<title>P</title><link rel="meta" href="content.opf"/>') } }), REBUILD)
    expect(text('OEBPS/a.xhtml')).not.toContain('content.opf')
    expect(warnings).toEqual([named('resource', 'OEBPS/a.xhtml', 'OEBPS/content.opf')])
  })
})

describe('a page made from blocks', () => {
  const rebuilt = (source: string) => rewrite(epub({ pages: { 'a.xhtml': source } }), REBUILD)

  it('keeps its head, and says that it is UTF-8', () => {
    const { text, spec } = rebuilt(page('<p>a</p>', '<title>P &amp; Q</title><meta http-equiv="Content-Type" content="text/html; charset=windows-1252"/><meta name="viewport" content="width=600"/><style title="s" media="screen">p > b {}</style>', ' lang="fr" dir="rtl"'))
    const xhtml = text('OEBPS/a.xhtml')
    for (const part of ['<title>P &amp; Q</title>', 'content="text/html; charset=utf-8"', 'content="width=600"', 'p > b {}', 'title="s"', 'media="screen"', 'lang="fr"', 'dir="rtl"']) expect(xhtml).toContain(part)
    expect(xhtml).not.toContain('1252')
    expect(spec.chapters[0].headMetadata).toMatchObject([{ httpEquiv: 'Content-Type', content: 'text/html; charset=utf-8' }])
  })

  it('has each id once, also those of `<html>` and `<body>`', () => {
    const { text, book } = rebuilt(page('<hr/><p id="p">a</p>', undefined, ' id="h"', ' id="b"'))
    const ids = [...text('OEBPS/a.xhtml').matchAll(/ id="([^"]*)"/g)].map(([, id]) => id)
    expect(ids.sort()).toEqual(['b', 'h', 'p'])
    expect(book.resolveAnchor('#b')).toMatchObject({ spineIndex: 0, id: 'b' })
  })
})

it('a page that is kept keeps its old doctype too', () => {
  const pages = { 'a.xhtml': `<?xml version="1.0"?>${LEGACY}${page('<p>a</p>')}` }
  expect(rewrite(epub({ pages }), { documents: 'keep' }).isSame('OEBPS/a.xhtml')).toBe(true)
  expect(rewrite(epub({ pages })).text('OEBPS/a.xhtml')).toBe(pages['a.xhtml'].replace(LEGACY, '<!DOCTYPE html>'))
})

describe('what the head of a page says', () => {
  const lost = (source: string) => extractDocumentMetadata(source, 'OEBPS/a.xhtml').unmodeledFeatures
  const PREFIXED = ' xmlns:x="http://x.test/" x:y="z"'

  it('is all held, for an ordinary page', () => {
    const head = '<title>P</title><meta charset="utf-8"/><meta http-equiv="a" content="b"/><meta property="a" name="b" refines="#c" scheme="d" content="e" class="f"/><meta name="viewport" content="width=1"/>' +
      '<style type="text/css" title="a" media="b" class="c">p {}</style><link rel="stylesheet" type="text/css" href="a.css" title="b" media="c" class="d"/>'
    expect(lost(page('<p class="a">a</p>', head, ' lang="en" xml:lang="en" dir="ltr" epub:prefix="a: http://x.test/" class="b"', ' class="c"').replace('<head>', '<head class="d">'))).toEqual([])
    expect(lost('<html><head><title>P</title><style>p {}</style><link href="a.css"/></head><body><p>a</p></body></html>')).toEqual([])
  })

  it.each([
    ['html attributes', page('', '', PREFIXED)],
    ['head attributes', page('').replace('<head>', `<head${PREFIXED}>`)],
    ['body attributes', page('', '', '', PREFIXED)],
    ['meta attributes', page('', `<meta name="a"${PREFIXED}/>`)],
    ['style attributes', page('', `<style${PREFIXED}></style>`)],
    ['stylesheet link attributes', page('', `<link rel="stylesheet" href="a.css"${PREFIXED}/>`)],
    ['viewport attributes', page('', '<meta name="viewport" content="width=1" class="a"/>')],
    ['link:alternate stylesheet', page('', '<link rel="Alternate  Stylesheet"/>')],
    ['link:unknown', page('', '<link/>')],
    ['iframe', page('<iframe src="a.xhtml"></iframe>')],
    ['script', page('', '<script src="a.js"></script>')],
  ])('is named where blocks have no place for it: %s', (name, source) => expect(lost(source)).toEqual([name]))

  it('names all media, forms, and scripts, of which blocks hold nothing', () => {
    const tags = 'audio base canvas embed form iframe input map math object noscript picture q script select source svg template textarea track video'.split(' ')
    expect(lost(page(tags.map((tag) => `<div><${tag}/></div>`).join(''))).sort()).toEqual(tags.sort())
  })

  it('is what stands in `<head>`, not in the drawings of the page', () => {
    const { documentTitle, headLinks, dir, headMetadata } = extractDocumentMetadata(page('<svg><title>Map</title></svg><link rel="x" href="b"/>', '<title> P </title><meta property="a" refines="#b" scheme="c"/>', ' dir="AUTO"'))
    expect({ documentTitle, headLinks, dir }).toEqual({ documentTitle: 'P', headLinks: [], dir: 'auto' })
    expect(headMetadata).toEqual([{ property: 'a', refines: '#b', scheme: 'c' }])
  })

  it('knows an older doctype, whole or not', () => {
    const isOld = (source: string) => extractDocumentMetadata(source).legacyXhtml
    expect(isOld(LEGACY + page(''))).toBe(true)
    expect(isOld('<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN">' + page(''))).toBe(true)
    for (const doctype of ['', '<!DOCTYPE html>', '<!DOCTYPE html PUBLIC "x">']) expect(isOld(doctype + page('about XHTML 1.1'))).toBe(false)
  })

  it('names the files that the page uses', () => {
    const files = (body: string) => extractDocumentMetadata(page(body), 'OEBPS/a.xhtml').mediaHrefs
    expect(files('<img src="1.png" srcset="2.png  1x,\n  3,4.png  2x"/>')).toEqual(['OEBPS/1.png', 'OEBPS/2.png', 'OEBPS/3,4.png'])
    expect(files('<img srcset="2.png, 3.png 2x"/>')).toEqual(['OEBPS/2.png', 'OEBPS/3.png'])
    expect(files('<video poster="1.png"/><object data="2.png"/><svg><image xlink:href="3.png"/><use href="4.svg#x"/></svg><a href="b.xhtml">b</a>')).toEqual(['OEBPS/1.png', 'OEBPS/2.png', 'OEBPS/3.png', 'OEBPS/4.svg#x'])
  })

  it.each([
    ['', 'OEBPS/text/a.css'],
    ['<base href="../css/"/><base href="other/"/>', 'OEBPS/css/a.css'],
    ['<base href="../css/index.html"/>', 'OEBPS/css/a.css'],
    ['<base href="/css/"/>', 'css/a.css'],
    ['<base href="https://x.test/css/"/>', 'https://x.test/css/a.css'],
    ['<base href="https://["/>', 'OEBPS/text/a.css'],
  ])('has links that start from its base: %s', (base, href) => {
    expect(extractDocumentMetadata(page('', `${base}<link rel="stylesheet" href="a.css"/>`), 'OEBPS/text/a.xhtml')).toMatchObject({ stylesheetHrefs: [href], headLinks: [{ href }] })
  })

  it('names as stylesheets only those that are linked as such', () => {
    expect(extractDocumentMetadata(page('', '<link href="a"/><link rel="next" href="b"/><link rel="Alternate StyleSheet" href="c"/><a href="d"></a>')).stylesheetHrefs).toEqual(['c'])
  })

  it('has CSS as a reader sees it, in sections or not, also in one that never ends', () => {
    expect(cssOf('a &gt; b {}<![CDATA[ c &gt; d {} ]]> e &gt; f {}')).toBe('a > b {} c &gt; d {}  e > f {}')
    expect(cssOf('a {}<![CDATA[ b &gt; c {}')).toBe('a {} b &gt; c {}')
  })
})

describe('repairing a page', () => {
  const bodyOf = (body: string) => /<body>([^]*)<\/body>/.exec(repairDocument(page(body), 'a.xhtml', false) ?? '')?.[1]
  const headOf = (head: string) => /<head>([^]*)<\/head>/.exec(repairDocument(page('a<br>', head), 'a.xhtml', false) ?? '')?.[1]

  it('changes only what is broken: spaces, comments, and languages stay', () => {
    const lines = (br: string) => `<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en"><head>\n  <title>T</title>\n  <style>p > b { }</style>\n</head>\n<body class="x">\n  <!-- note -->\n  <p xml:lang="fr">a  &lt; b\n c${br}</p>\n</body></html>`
    expect(repairDocument(`<!-- top -->\n${lines('<br>').replace('><head>', '>\n<head>')}`, 'a.xhtml', false)).toBe(`${DECLARED}<!DOCTYPE html>\n${lines('<br/>')}`)
  })

  it('gives it the title that XHTML asks for, if it has none', () => {
    const repaired = (head: string, body = '<p>a<br></p>') => repairDocument(`<html><head>${head}</head><body>${body}</body></html>`, 'a.xhtml', false, 'One & $1')
    for (const head of ['', '<title></title>', '<title/>']) expect(repaired(head)).toContain('<head><title>One &amp; $1</title></head>')
    expect(repaired('<title>T</title>', '<br><svg><title></title></svg>')).toContain('<head><title>T</title></head>')
    expect(repaired('<title>T</title>', '<br><svg><title></title></svg>')).toContain('<title></title></svg>')
    expect(headOf('')).toBe('<title></title>')
    expect(headOf('<title>T</title>')).toBe('<title>T</title>')
    expect(write('<html><head><noscript><link href="x"><body>a', false, false)).toBe(`${DECLARED}<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><noscript><link href="x"/></noscript><title></title></head><body>a</body></html>`)
  })

  it.each([
    ['a format that goes on in the next paragraph, without its id', '<p><b id="note" class="y">a<p>b<br>c<i>d</i></b>', '<p><b id="note" class="y">a</b></p><p><b class="y">b<br/>c<i>d</i></b></p>'],
    ['a format that ends before any more text', '<p><b>a<i>b</b></i>c</p>', '<p><b>a<i>b</i></b>c</p>'],
    ['words about markup', '<p>Write &amp;lt; for a sign<br></p>', '<p>Write &amp;lt; for a sign<br/></p>'],
    ['elements that hold nothing', '<p><a id="x"/>a<br></p>', '<p><a id="x"></a>a<br/></p>'],
    ['a template, which is HTML like the rest', '<div><div><template><b>x</b></template></div></div><br>', '<div><div><template><b>x</b></template></div></div><br/>'],
    ['a template among columns', '<table><colgroup><template></template><col></colgroup><tr><td>a</td></tr></table>', '<table><colgroup><template></template><col/></colgroup><tr><td>a</td></tr></table>'],
    ['rows that end before their cells', '<table><tr><td>a</tr><tr><td>b</tr></table>', '<table><tr><td>a</td></tr><tr><td>b</td></tr></table>'],
    ['comments, but those that XML forbids', 'a<br><!---b--><!-- c?--><!-- d ---><!-- e--f --><?x y?>', 'a<br/><!---b--><!-- c?-->'],
  ])('writes %s', (_, before, after) => expect(bodyOf(before)).toBe(after))

  it('leaves a script the same script', () => {
    const script = (code: string) => headOf(`<title>T</title><script>${code}</script>`)?.slice('<title>T</title>'.length)
    expect(script('if (a < b) s = "&amp;"')).toBe('<script>if (a &lt; b) s = "&amp;amp;"</script>') // as HTML
    expect(script('if (a &lt; b) s = "x"')).toBe('<script>if (a &lt; b) s = "x"</script>') // as XHTML
    expect(script('<!--\ngo("a&amp;b")\n//-->')).toBe('<script>&lt;!--\ngo("a&amp;b")\n//--></script>')
    expect(script('s = "&lt;"\n//<![CDATA[\nif (a < b && c) go()\n//]]>')).toBe('<script>s = "&lt;"\n//\nif (a &lt; b &amp;&amp; c) go()\n//</script>')
    expect(script('//<![CDATA[\na()\n//]]>\nif (a < b) s = "&amp;"')).toBe('<script>//&lt;![CDATA[\na()\n//]]&gt;\nif (a &lt; b) s = "&amp;amp;"</script>') // as HTML
  })

  it('declares a prefix once, wherever the page does', () => {
    const attrs = ' epub:prefix="z: http://x.test/" xmlns:epub="http://www.idpf.org/2007/ops"'
    expect(repairDocument(`<html${attrs}><head><title>T</title></head><body>a<br></body></html>`, 'a.xhtml', false)).toBe(`${DECLARED}<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml"${attrs}><head><title>T</title></head><body>a<br/></body></html>`)
  })

  it('keeps notes to a formula where they are HTML, and only there', () => {
    const formula = (encoding: string, note: string) => `<math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mi>x</mi><annotation-xml${encoding}>${note}</annotation-xml></semantics></math>`
    const html = ' encoding="application/xhtml+xml"'
    expect(bodyOf(`${formula(html, '<p>b</p>')}<br>`)).toBe(`${formula(html, '<p xmlns="http://www.w3.org/1999/xhtml">b</p>')}<br/>`)
    for (const other of ['', ' encoding="x-text/html"', ' encoding="text/html-not"']) expect(bodyOf(`${formula(other, '<p>b</p>')}<br>`)).toBeUndefined()
  })

  it('keeps a format that is open around a table, whatever ends in its cells', () => {
    expect(/<body>([^]*)<\/body>/.exec(write(page('<b><table><tr><td>a</b>c</td></tr></table>d</b>'), false, false)!)?.[1]).toBe('<b><table><tr><td>ac</td></tr></table>d</b>')
  })

  it('can end a paragraph where a block begins, as HTML does, but not around it', () => {
    const inHtml = (body: string) => /<body>([^]*)<\/body>/.exec(write(page(body), false, true) ?? '')?.[1]
    expect(inHtml('<p>a<div>b</div>c')).toBe('<p>a</p><div>b</div>c')
    expect(inHtml('<div><p>a<ul><li>b</ul></div>')).toBe('<div><p>a</p><ul><li>b</li></ul></div>')
    expect(inHtml('<p><object><div>b</div></object></p>')).toBe('<p><object><div>b</div></object></p>')
    expect(inHtml('<p>a <svg><section>b</section></svg></p>')).toBe('<p>a <svg xmlns="http://www.w3.org/2000/svg"><section>b</section></svg></p>')
  })

  it.each([
    ['a second `<html>`', '<html><html><head></head><body>a</body></html>'],
    ['no `<head>`', '<html><p>a</p></html>'],
    ['a paragraph before it', '<html><p>a</p><head></head><body>b</body></html>'],
    ['words in the head', '<html><head>words</head><body>a</body></html>'],
    ['words between head and body', '<html><head></head>words<body>a</body></html>'],
    ['formats that grow with each paragraph', page(`<p>${Array.from({ length: 20 }, (_, i) => `<b class="format-${i}">`).join('')}${'<p>a'.repeat(3000)}`)],
  ])('leaves a page alone that has %s', (_, source) => expect(write(source, false, false)).toBeUndefined())
})

describe('bold and the like in a table', () => {
  /** The text of each cell and block, with what is on. */
  const cells = (source: string) => {
    const said = (inlines: Inline[] = []) => inlines.map(({ text, strong, emph }) => `${text?.trim()}${strong ? '/b' : ''}${emph ? '/i' : ''}`).join(' ')
    const inTable = (table?: Table): string[] => table?.rows.flatMap(({ cells }) => cells.flatMap(({ inlines, tables = [] }) => [said(inlines), ...tables.flatMap(inTable)])) ?? []
    return read({ pages: { 'a.xhtml': source } }).blocks(0).flatMap(({ inlines, table }) => (table ? inTable(table) : said(inlines)))
  }

  it('that is never closed ends with its cell', () => {
    expect(cells('<table><tr><td><b>a</td><td>c</td></tr></table><p>d</p>')).toEqual(['a/b', 'c', 'd'])
    expect(cells('<table><tr><td><b><i>a<td>c<tr><td>d</table><p>e</p>')).toEqual(['a/b/i', 'c', 'd', 'e'])
    expect(cells('<table><tr><td><b>a<table><tr><td><i>c</td></tr></table>d</td></tr></table>e')).toEqual(['a/b  d/b', 'c/b/i', 'e'])
  })

  it('that is never closed ends with its caption', () => {
    const [{ table, inlines }, after] = read({ pages: { 'a.xhtml': '<table><caption><b>x</caption><tr><td>a</td></tr></table><p>b</p>' } }).blocks(0)
    expect(inlines).toEqual([{ kind: 'text', text: 'x', strong: true }])
    expect([table!.rows[0].cells[0].inlines, after.inlines]).toEqual([[{ kind: 'text', text: 'a' }], [{ kind: 'text', text: 'b' }]])
  })

  it('that is on around it goes on, whatever ends inside', () => {
    expect(cells('<b><table><tr><td>a</b>c</td></tr></table>d</b>e')).toEqual(['ac/b', 'd/b e'])
    expect(cells('<i><table><tr><td><b>a</b></i>c</td></tr></table>d</i>')).toEqual(['a/b/i c/i', 'd/i'])
  })
})
