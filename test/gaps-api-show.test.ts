// What an app shows of a book, and what it can ask about it: blocks, HTML, selections, links, pages, metadata, files, and problems.
// @ts-expect-error -- no types
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Book } from '../src/api/book'
import { elementAt, placeOfPoint, rangeOfSpan, spanOfRange } from '../src/api/dom'
import { isSpineError } from '../src/api/errors'
import { openKindle } from '../src/api/kindle'
import { writeIdentifier } from '../src/api/metadata'
import { detectFormat, openBook, type OpenOptions } from '../src/api/openBook'
import { isPlace, spanIn, type Place, type Span } from '../src/api/place'
import type { Block, Figure, List, Table, TextBlock } from '../src/api/types'
import { writeEpub as writeSpec } from '../src/write/index'
import { CONTAINER_XML, encryptionXml, makeZip } from './helpers'
import { bytesOf as bytesFrom, newBook, oldBook } from './kindle-file'

// ── books, written by hand ──────────────────────────────────────────────────

const PNG = new Uint8Array([137, 80, 78, 71])
const SOUND = '<dc:title>T</dc:title><dc:language>en</dc:language><dc:identifier id="uid">x</dc:identifier>'
const page = (body: string, attributes = '') => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" ${attributes}><head><title>t</title></head><body>${body}</body></html>`

interface Raw {
  /** By name: what stands in the body, or a whole page. All are in the reading order. */
  pages?: Record<string, string | Uint8Array>
  metadata?: string
  /** More items of the manifest. */
  manifest?: string
  /** In place of all pages, as `<itemref>`s. */
  spine?: string
  /** The id of the identifier that the book goes by. */
  own?: string
  /** What stands in the body of the contents page. */
  nav?: string
  files?: Record<string, string | Uint8Array>
  container?: string
}
const stem = (name: string) => name.replace(/\W/g, '_')
/** The ids of pages are `a_xhtml` for `a.xhtml`. */
function bytesOf({ pages = {}, metadata = SOUND, manifest = '', spine, own = 'uid', nav, files = {}, container = CONTAINER_XML.replace('OEBPS/', '') }: Raw): Uint8Array {
  const items = Object.keys(pages).map((name) => `<item id="${stem(name)}" href="${name}" media-type="application/xhtml+xml"/>`).join('')
  const order = spine ?? Object.keys(pages).map((name) => `<itemref idref="${stem(name)}"/>`).join('')
  const list = nav === undefined ? '' : '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
  return makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': container,
    'content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="${own}"><metadata>${metadata}</metadata><manifest>${items}${list}${manifest}</manifest><spine>${order}</spine></package>`,
    ...Object.fromEntries(Object.entries(pages).map(([name, body]) => [name, typeof body !== 'string' || body.startsWith('<html') ? body : page(body)])),
    ...(nav !== undefined && { 'nav.xhtml': page(nav) }),
    ...files,
  })
}
const open = (raw: Raw, options?: OpenOptions) => openBook(bytesOf(raw), options)
const one = (body: string, more: Raw = {}) => open({ pages: { 'a.xhtml': body }, ...more })
const blocksOf = (body: string, more?: Raw) => {
  const book = one(body, more)
  return book.blocks(book.span)
}
const htmlOf = (body: string) => {
  const book = one(body)
  return withoutPlaces(book.html(book.span))
}
const withoutPlaces = (html: string) => html.replace(/ data-place="[^"]*"/g, '')
const textsOf = (book: Book, span: Span = book.span) => book.leafBlocks(span).filter((block): block is TextBlock => 'inlines' in block)

/** Blocks without their places. */
const bare = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(bare) : value !== null && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([name]) => name !== 'start' && name !== 'end').map(([name, inner]) => [name, bare(inner)])) : value
const text = (words: string) => ({ kind: 'text', text: words })
const p = (words: string, more: object = {}) => ({ kind: 'paragraph', inlines: [text(words)], ...more })
const list = (items: object[], more: object = {}) => ({ kind: 'list', isOrdered: false, items, ...more })
const li = (...blocks: object[]) => ({ blocks })

const codeOf = (work: () => unknown): string => {
  try {
    work()
  } catch (error) {
    return isSpineError(error) ? error.code : String(error)
  }
  return 'nothing thrown'
}
const messageOf = (work: () => unknown): string => {
  try {
    work()
  } catch (error) {
    return (error as Error).message
  }
  return ''
}

// ── blocks ──────────────────────────────────────────────────────────────────

describe('words in a block', () => {
  it.each([
    ['<b>x</b>', { strong: true }, '<strong>x</strong>'],
    ['<i>x</i>', { em: true }, '<em>x</em>'],
    ['<code>x</code>', { code: true }, '<code>x</code>'],
    ['<sub>x</sub>', { sub: true }, '<sub>x</sub>'],
    ['<sup>x</sup>', { sup: true }, '<sup>x</sup>'],
    ['<span lang="fr">x</span>', { language: 'fr' }, '<span lang="fr">x</span>'],
    ['<span xml:lang="fr_CA">x</span>', { language: 'fr-CA' }, '<span lang="fr-CA">x</span>'],
    ['<span class="y">x</span>', {}, 'x'],
    ['<b><i><code>x</code></i></b>', { strong: true, em: true, code: true }, '<em><strong><code>x</code></strong></em>'],
  ])('that are %s keep only what they are', (source, more, html) => {
    expect(bare(blocksOf(`<p>a ${source} b</p>`))).toEqual([{ kind: 'paragraph', inlines: Object.keys(more).length === 0 ? [text('a x b')] : [text('a '), { ...text('x'), ...more }, text(' b')] }])
    expect(htmlOf(`<p>a ${source} b</p>`)).toBe(`<p>a ${html} b</p>`)
  })

  it('have no language if the book writes one that no program knows', () => {
    const [block] = blocksOf('<p>a <span lang="French">x</span> b</p>') as TextBlock[]
    expect(block.inlines.map((inline) => [inline.kind === 'text' && inline.text, inline.language])).toEqual([['a ', undefined], ['x', undefined], [' b', undefined]])
    expect(htmlOf('<p>a <span lang="French">x</span> b</p>')).toBe('<p>a x b</p>')
  })

  it.each([
    ['noteref', true],
    ['x-mine noteref', true],
    ['noteref x-mine', true],
    ['noterefs', false],
    ['mynoteref', false],
    ['biblioref', false],
  ])('lead to a note if the book calls them %s: %s', (type, isNote) => {
    const [block] = blocksOf(`<p>a<a epub:type="${type}" href="#n">1</a></p><p id="n">b</p>`) as TextBlock[]
    expect(block.inlines[1].isNoteLink ?? false).toBe(isNote)
    expect(htmlOf(`<p>a<a epub:type="${type}" href="#n">1</a></p><p id="n">b</p>`)).toBe(`<p>a<a role="link" tabindex="0" data-href="a.xhtml#n"${isNote ? ' data-note-link' : ''}>1</a></p>\n<p>b</p>`)
  })

  it('and pictures stand in the order of the page, and nothing is made of an empty link', () => {
    expect(bare(blocksOf('<p>a <img src="i.png" alt="A &quot;b&quot;"/> c<a href="#x"></a><a href="#x"><img src="j.png"/></a></p>'))).toEqual([
      { kind: 'paragraph', inlines: [text('a '), { kind: 'image', src: 'i.png', alt: 'A "b"' }, text(' c'), { kind: 'image', src: 'j.png', alt: '', href: 'a.xhtml#x' }] },
    ])
  })
})

describe('links', () => {
  it.each([
    ['https://e.org/a?b=c&amp;d', 'https://e.org/a?b=c&d'],
    [' HTTP://e.org/ ', 'HTTP://e.org/'],
    ['//e.org/a', 'https://e.org/a'],
    ['mailto:ann@e.org', 'mailto:ann@e.org'],
    ['tel:+4912', 'tel:+4912'],
  ])('to %j are for the browser', (href, wanted) => {
    const [block] = blocksOf(`<p><a href="${href}">x</a></p>`) as TextBlock[]
    expect(block.inlines).toEqual([{ kind: 'text', text: 'x', href: wanted, isWebLink: true }])
    expect(htmlOf(`<p><a href="${href}">x</a></p>`)).toBe(`<p><a href="${wanted.replace('&', '&amp;')}" rel="noopener noreferrer">x</a></p>`)
  })

  it.each(['javascript:alert(1)', ' java&#10;script:alert(1)', '&#1;javascript:alert(1)', 'JavaScript:alert(1)', 'vbscript:x', 'data:text/html,x', 'file:///etc/passwd', 'blob:x'])('to %j are none', (href) => {
    const [block] = blocksOf(`<p><a href="${href}">x</a></p>`) as TextBlock[]
    expect(block.inlines).toEqual([text('x')])
    expect(htmlOf(`<p><a href="${href}">x</a></p>`)).toBe('<p>x</p>')
  })

  it('to a web address with a line break in it are for the browser too, which leaves that out', () => {
    const [block] = blocksOf('<p><a href="htt&#10;ps://e.org/">x</a></p>') as TextBlock[]
    expect(block.inlines[0].isWebLink).toBe(true)
  })

  it('in the book have the address from the top of the book, and get one of the app if it gives one', () => {
    const book = open({ pages: { 'text/a.xhtml': '<p><a href="../b%20c.xhtml#x">x</a> <a href="#y">y</a></p>', 'b c.xhtml': '<p id="x">z</p>' } })
    const [{ inlines }] = textsOf(book)
    expect(inlines.flatMap(({ href }) => href ?? [])).toEqual(['b c.xhtml#x', 'text/a.xhtml#y'])
    expect(withoutPlaces(book.html(textsOf(book)[0], { linkUrl: (href) => (href.includes('b c') ? `#/read/"${href}"` : undefined) }))).toBe(
      '<p><a href="#/read/&quot;b c.xhtml#x&quot;" data-href="b c.xhtml#x">x</a> <a role="link" tabindex="0" data-href="text/a.xhtml#y">y</a></p>',
    )
  })
})

describe('language and direction', () => {
  const languages = (body: string, attributes = '', metadata = SOUND) => textsOf(open({ pages: { 'a.xhtml': page(body, attributes) }, metadata })).map(({ language, dir }) => [language, dir])

  it('of a block are told where they are not those of the book', () => {
    expect(languages('<p>a</p><p lang="fr">b</p><p lang="EN">c</p><p lang="en-GB">d</p><p lang="pt_br">e</p><p lang="English">f</p><p xml:lang="de" lang="fr">g</p><p lang="12">h</p><p lang="fr-!!">i</p>')).toEqual([
      [undefined, undefined], ['fr', undefined], [undefined, undefined], ['en-GB', undefined], ['pt-br', undefined], [undefined, undefined], ['de', undefined], [undefined, undefined], [undefined, undefined],
    ])
    expect(languages('<p dir="rtl">a</p><p dir="ltr">b</p><p dir="auto">c</p><p dir="sideways">d</p>').map(([, dir]) => dir)).toEqual(['rtl', 'ltr', 'auto', undefined])
  })

  it('of the page are those of its blocks', () => {
    expect(languages('<p>a</p><p lang="en">b</p><ul><li>c</li></ul>', 'xml:lang="ar" dir="rtl"')).toEqual([['ar', 'rtl'], [undefined, 'rtl'], ['ar', 'rtl']])
    expect(languages('<p>a</p>', 'lang="EN"')).toEqual([[undefined, undefined]])
    expect(languages('<p>a</p>', 'lang="en-US"', SOUND.replace('>en<', '>en-us<'))).toEqual([[undefined, undefined]])
    expect(languages('<p>a</p>', 'lang="en"', SOUND.replace(/<dc:language>.*<\/dc:language>/, ''))).toEqual([['en', undefined]])
  })

  it('reach what stands inside', () => {
    expect(bare(blocksOf('<ul class="l" style="x:y" lang="fr" dir="rtl"><li lang="de" dir="ltr">a</li></ul><blockquote xml:lang="de" lang="fr" dir="auto"><p>b</p></blockquote>'))).toEqual([
      list([{ language: 'de', dir: 'ltr', blocks: [p('a', { language: 'de', dir: 'ltr' })] }], { className: 'l', style: 'x:y', language: 'fr', dir: 'rtl' }),
      { kind: 'quote', language: 'de', dir: 'auto', blocks: [p('b', { language: 'de', dir: 'auto' })] },
    ])
  })

  it('are in the HTML, also of right-to-left text that nobody marked', () => {
    expect(htmlOf('<p lang="fr" dir="ltr">a</p><p>שלום</p><p>1. «שלום»</p><p>Shalom: שלום</p><p dir="ltr">שלום</p><p dir="auto">שלום</p>')).toBe(
      '<p lang="fr" dir="ltr">a</p>\n<p dir="rtl">שלום</p>\n<p dir="rtl">1. «שלום»</p>\n<p>Shalom: שלום</p>\n<p dir="ltr">שלום</p>\n<p dir="auto">שלום</p>',
    )
    expect(htmlOf('<ul dir="rtl" lang="he"><li lang="yi">a</li></ul>')).toMatch(/^<ul lang="he" dir="rtl">\n<li lang="yi".*><p lang="yi" dir="rtl">a<\/p><\/li>\n<\/ul>$/)
  })
})

describe('lists and quotations', () => {
  it('are a tree, each with what the book says of it and no more', () => {
    expect(bare(blocksOf('<ol class="o"><li id="i" class="c" style="s:t">a<p class="d" style="u:v" dir="ltr">b</p><ul><li>c</li></ul></li><li class="c"><p class="d" style="u:v" dir="ltr" xml:lang="fr">d</p></li></ol>'))).toEqual([
      list([
        { number: 1, className: 'c', style: 's:t', blocks: [p('a', { ids: ['i'] }), p('b', { className: 'd', style: 'u:v', dir: 'ltr' }), list([li(p('c'))])] },
        { number: 2, className: 'c', blocks: [p('d', { className: 'd', style: 'u:v', dir: 'ltr', language: 'fr' })] },
      ], { isOrdered: true, className: 'o' }),
    ])
  })

  it.each([
    ['<ul><p>a</p></ul>', 'a paragraph that stands in no item', [list([{ isImplied: true, ...li(p('a')) }])]],
    ['<ul><ul><li>a</li></ul></ul>', 'a list right in a list', [list([{ isImplied: true, ...li(list([li(p('a'))])) }])]],
    ['<ul><li>a</li><ul><li>b</li></ul><li>c</li></ul>', 'a list between items', [list([li(p('a')), { isImplied: true, ...li(list([li(p('b'))])) }, li(p('c'))])]],
    ['<ul><blockquote><p>a</p></blockquote></ul>', 'a quotation right in a list', [list([{ isImplied: true, ...li({ kind: 'quote', blocks: [p('a')] }) }])]],
    ['<blockquote><li>a</li></blockquote>', 'an item in a quotation', [{ kind: 'quote', blocks: [list([li(p('a'))])] }]],
    ['<li>a</li><li>b</li>', 'items without a list', [expect.objectContaining({ kind: 'list' })]],
    ['<ul></ul><p>a</p><ul><li></li></ul>', 'a list with nothing in it', [p('a')]],
  ])('are whole also in %s: %s', (body, _, wanted) => {
    expect((bare(blocksOf(body)) as unknown[]).slice(0, 1)).toEqual(wanted.slice(0, 1))
  })

  it('that stand alone as an item keep all their words, each in an item', () => {
    const blocks = blocksOf('<li>a</li><li>b</li>') as List[]
    expect(blocks.flatMap(({ items }) => items.map((item) => bare(item)))).toEqual([li(p('a')), li(p('b'))])
  })

  it('keep the class of a block also where it is that of the item', () => {
    const more = { className: 'c', style: 's:t' }
    expect(bare(blocksOf('<ul><li class="c" style="s:t">a<h2 class="c" style="s:t">b</h2><pre class="c">d</pre></li><li class="c"><div class="d">e</div></li><li class="c" style="s:t"><div class="c">f</div></li></ul>'))).toEqual([
      list([
        { ...more, blocks: [p('a'), { kind: 'heading', level: 2, ...more, inlines: [text('b')] }, { kind: 'pre', className: 'c', inlines: [text('d')] }] },
        { className: 'c', blocks: [p('e', { className: 'd' })] },
        { ...more, blocks: [p('f', { className: 'c' })] },
      ]),
    ])
  })

  it('begin and end where what is in them does', () => {
    const [quote] = blocksOf('<blockquote><p>a</p><ul><li><p>b</p><p>cd</p></li></ul></blockquote><p>e</p>') as Extract<Block, { kind: 'quote' }>[]
    const [a, inner] = quote.blocks as [TextBlock, List]
    const [b, cd] = inner.items[0].blocks
    expect([quote.start, quote.end]).toEqual([a.start, cd.end])
    expect([inner.start, inner.end, inner.items[0].start, inner.items[0].end]).toEqual([b.start, cd.end, b.start, cd.end])
  })

  it('may stand in each other without an end: no text is lost, and an app can go through them', () => {
    const book = one('<ul><li>'.repeat(400) + 'deep' + '</li></ul>'.repeat(400) + '<p>after</p>')
    expect(book.text(book.span)).toBe('deep\n\nafter')
    const depthOf = (blocks: readonly Block[]): number => Math.max(0, ...blocks.map((block) => (block.kind === 'list' ? 1 + Math.max(...block.items.map((item) => depthOf(item.blocks))) : 0)))
    expect(depthOf(book.blocks(book.span))).toBeLessThanOrEqual(100)
  })

  it('show the numbers of the book', () => {
    expect(htmlOf('<ol start="3"><li>a</li><li>b</li><li value="9">c</li><li>d</li></ol><ol><li>e</li></ol><ul><li>f</li></ul>')).toBe(
      '<ol>\n<li value="3"><p>a</p></li>\n<li><p>b</p></li>\n<li value="9"><p>c</p></li>\n<li><p>d</p></li>\n</ol>\n<ol>\n<li><p>e</p></li>\n</ol>\n<ul>\n<li><p>f</p></li>\n</ul>',
    )
  })
})

describe('tables', () => {
  it('have their cells, with text beside a table in a cell', () => {
    const [table] = blocksOf('<table class="t"><caption>a</caption><tr><th colspan="2" rowspan="3">b</th><td></td></tr><tr><td>c<br/><table><tr><td>d</td></tr></table><br/>e<br/>f</td></tr></table>') as Table[]
    expect(bare(table)).toEqual({
      kind: 'table', className: 't', caption: p('a'),
      rows: [
        { cells: [{ blocks: [p('b')], isHeader: true, colspan: 2, rowspan: 3 }, { blocks: [] }] },
        { cells: [{ blocks: [p('c'), { kind: 'table', rows: [{ cells: [{ blocks: [p('d')] }] }] }, expect.objectContaining({ kind: 'paragraph' })] }] },
      ],
    })
    const last = table.rows[1].cells[0].blocks[2] as TextBlock
    expect(last.inlines.map((inline) => (inline.kind === 'text' ? inline.text : '')).join('')).toBe('e\nf')
  })

  it('have the text of a cell as that of any paragraph, with its line breaks', () => {
    for (const words of ['a<br/>b', '<br/>a<br/>']) expect(bare(blocksOf(`<table><tr><td>${words}</td></tr></table>`))).toEqual([{ kind: 'table', rows: [{ cells: [{ blocks: bare(blocksOf(`<p>${words}</p>`)) }] }] }])
  })

  it('have nothing between two tables in a cell but what is there', () => {
    const [table] = blocksOf('<table><tr><td><br/><table><tr><td>a</td></tr></table><br/><br/><table><tr><td>b</td></tr></table><br/></td></tr></table>') as Table[]
    expect(table.rows[0].cells[0].blocks.map(({ kind }) => kind)).toEqual(['table', 'table'])
  })

  it('may have no cell at all, and stand between the others with a place', () => {
    const book = one('<p>a</p><table></table><p>b</p><table><tr></tr></table><p>c</p>')
    const blocks = book.blocks(book.span)
    expect(book.text(book.span)).toBe('a\n\nb\n\nc')
    expect(book.leafBlocks(book.span).map((block) => book.text(block))).toEqual(['a', 'b', 'c'])
    expect(blocks.every(({ start, end }, i) => start < end && (i === 0 || blocks[i - 1].end <= start))).toBe(true)
  })

  it('hand on language, direction, and that they are of a note, to every cell in them', () => {
    const more = { language: 'he', dir: 'rtl', isNote: true }
    const cell = (...blocks: object[]) => expect.objectContaining({ blocks })
    expect(bare(blocksOf('<aside epub:type="footnote"><table lang="he" dir="rtl"><caption>a</caption><tr><td>b<table><tr><td>c</td></tr></table></td></tr></table></aside>'))).toEqual([
      { kind: 'table', ...more, caption: p('a', more), rows: [{ cells: [cell(p('b', more), { kind: 'table', ...more, rows: [{ cells: [cell(p('c', more))] }] })] }] },
    ])
  })

  it('without a word are no leaf blocks, but have a place', () => {
    const book = one('<p>a</p><table><tr><td></td><td> </td></tr></table><p>b</p>')
    expect(book.leafBlocks(book.span).map(({ kind }) => kind)).toEqual(['paragraph', 'paragraph'])
    const [a, table, b] = book.blocks(book.span)
    expect([a.end <= table.start, table.start < table.end, table.end <= b.start]).toEqual([true, true, true])
    // the cell is no block: what comes next is
    expect(book.blockAt(table.start)).toEqual(b)
    expect(book.targetOf('a.xhtml')).toEqual({ start: a.start, end: book.span.end })
  })

  it('are HTML with all that the cells say', () => {
    // whether the cells say the language again makes no difference
    expect(htmlOf('<table lang="fr"><caption>a</caption><tr><th colspan="2">b</th><td rowspan="3">c</td></tr></table>').replace(/(<t[hd] [^>]*) lang="fr"/g, '$1')).toBe(
      '<table lang="fr">\n<caption lang="fr">a</caption>\n<tr><th colspan="2"><p lang="fr">b</p></th><td rowspan="3"><p lang="fr">c</p></td></tr>\n</table>',
    )
    expect(htmlOf('<table><tr><td>a</td></tr></table>')).toBe('<table>\n<tr><td><p>a</p></td></tr>\n</table>')
  })
})

describe('figures, lines, and preformatted text', () => {
  it('have what the book says of them', () => {
    expect(bare(blocksOf('<figure id="f" class="c" style="s:t" lang="fr"><img src="i.png" alt="x"/><img src="j.png"/><figcaption>a</figcaption></figure><hr/><figure><img src="i.png" alt=""/></figure>'))).toEqual([
      { kind: 'figure', ids: ['f'], className: 'c', style: 's:t', language: 'fr', images: [{ kind: 'image', src: 'i.png', alt: 'x' }, { kind: 'image', src: 'j.png', alt: '' }], caption: p('a', { language: 'fr' }) },
      { kind: 'rule' },
      { kind: 'figure', images: [{ kind: 'image', src: 'i.png', alt: '' }] },
    ])
  })

  it('are of a note with all that is in them', () => {
    const book = one('<aside epub:type="footnote"><figure><img src="i.png" alt=""/><figcaption>a</figcaption></figure><p>b</p></aside><p>c</p>')
    expect(book.leafBlocks(book.span).map(({ kind, isNote }) => [kind, isNote])).toEqual([['figure', true], ['paragraph', true], ['paragraph', true], ['paragraph', undefined]])
    expect(withoutPlaces(book.html(book.span))).toBe('<figure data-note><img alt=""><figcaption>a</figcaption></figure>\n<p data-note>b</p>\n<p>c</p>')
  })

  it('are HTML', () => {
    expect(htmlOf('<hr/><figure><a href="#x"><img src="i.png" alt="a&lt;b"/></a></figure><p id="x">c<img src="i.png" alt=""/></p>')).toBe(
      '<hr>\n<figure><a role="link" tabindex="0" data-href="a.xhtml#x"><img alt="a&lt;b"></a></figure>\n<p>c<img alt=""></p>',
    )
  })

  it('keep their lines in the page of a browser', () => {
    const { document } = new JSDOM('').window as { document: Document }
    const book = one('<pre>\n\n  a\n b &lt;</pre><p>c<br/>d</p><pre>e</pre>')
    document.body.innerHTML = book.html(book.span)
    expect([...document.body.children].map((element) => element.textContent)).toEqual(textsOf(book).map((block) => book.text(block)))
    expect(book.html(book.span)).toContain('\n b &lt;</pre>')
    expect(withoutPlaces(book.html(textsOf(book)[1]))).toBe('<p>c<br>\nd</p>')
    expect(withoutPlaces(book.html(textsOf(book)[2]))).toBe('<pre>e</pre>')
  })
})

it('only notes are of a note, whatever else the book says of its parts', () => {
  const types = ['footnote', 'endnote', 'rearnote', 'note', 'footnotes', 'endnotes', 'x-mine footnote', 'chapter', 'epigraph', 'notebook', 'footnote-like', 'bodymatter']
  const book = one(types.map((type) => `<section epub:type="${type}"><p>a</p></section>`).join(''))
  expect(textsOf(book).map(({ isNote }) => isNote ?? false)).toEqual([true, true, true, true, true, true, true, false, false, false, false, false])
})

it('the HTML has a place for each block with text, a picture, or a line, and for nothing else', () => {
  const book = one('<h1>a</h1><ul><li>b<p>c</p></li></ul><blockquote><p>d</p></blockquote><table><caption>e</caption><tr><td>f</td><td></td></tr></table><figure><img src="i.png" alt="x"/><img src="j.png" alt="y"/><figcaption>g</figcaption></figure><hr/>')
  const html = book.html(book.span)
  const places = [...html.matchAll(/data-place="([^"]*)"/g)].map(([, place]) => place)
  expect(places.every(isPlace)).toBe(true)
  expect(places).toEqual(book.leafBlocks(book.span).map(({ start }) => start))
  expect(withoutPlaces(html)).toContain('<figure><img alt="x"><img alt="y"><figcaption>g</figcaption></figure>')
})

it('a page that is a picture is a figure', () => {
  const book = open({ pages: {}, manifest: '<item id="i" href="i.png" media-type="image/png"/>', spine: '<itemref idref="i"/>', files: { 'i.png': PNG } })
  expect(bare(book.blocks(book.span))).toEqual([{ kind: 'figure', images: [{ kind: 'image', src: 'i.png', alt: '' }] }])
  expect(withoutPlaces(book.html(book.span))).toBe('<figure><img src="data:image/png;base64,iVBORw==" alt=""></figure>')
  expect(book.targetOf('i.png')).toEqual(book.span)
  expect(book.targetOf('i.png#x')).toEqual({ start: book.span.start, end: book.span.start })
})

it('a page that is not there says so in its place', () => {
  const book = open({ pages: { 'a.xhtml': '<p>a</p>' }, manifest: '<item id="b" href="b&quot;.xhtml" media-type="application/xhtml+xml"/>', spine: '<itemref idref="a_xhtml"/><itemref idref="b"/><itemref idref="a_xhtml"/>' })
  const blocks = book.blocks(book.span)
  expect(blocks.map(({ kind }) => kind)).toEqual(['paragraph', 'missing', 'paragraph'])
  expect(book.leafBlocks(book.span)).toEqual(blocks)
  expect(book.text(book.span)).toBe('a\n\na')
  expect(withoutPlaces(book.html(blocks[1]))).toBe('<p data-missing title="the page b&quot;.xhtml is not in the file">[…]</p>')
  expect(blocks[1]).toMatchObject({ problem: { code: 'text_lost', severity: 'lost', href: 'b".xhtml', at: blocks[1].start } })
})

// ── marks and options of the HTML ───────────────────────────────────────────

describe('marks', () => {
  const book = one('<p>one <b>two</b> three</p><p><img src="i.png" alt=""/></p><p>four</p><pre>fi\nve</pre><p></p><p>six<img src="i.png" alt=""/> seven</p>')
  const [one1, picture, four, five, six] = textsOf(book)
  const marked = (marks: Span[], span: Span = book.span) => withoutPlaces(book.html(span, { marks, imageUrl: () => undefined }))
  /** The words of each mark, with its numbers. */
  const wordsOf = (marks: Span[], span?: Span) => [...marked(marks, span).matchAll(/<mark data-mark="([^"]*)">(.*?)<\/mark>/gs)].map(([, numbers, words]) => `${numbers}: ${words}`)
  const over = (from: TextBlock, a: number, to: TextBlock, b: number): Span => ({ start: spanIn(from, a, a).start, end: spanIn(to, b, b).start })

  it('overlap, and say which ones each part is of, in the order of the list', () => {
    expect(marked([spanIn(one1, 2, 9), spanIn(one1, 5, 13), spanIn(one1, 5, 6)], one1)).toBe(
      '<p>on<mark data-mark="0">e </mark><strong><mark data-mark="0">t</mark><mark data-mark="0 1 2">w</mark><mark data-mark="0 1">o</mark></strong><mark data-mark="0 1"> t</mark><mark data-mark="1">hree</mark></p>',
    )
    // a long one first, then one in a block, then a long one
    expect(wordsOf([over(one1, 8, four, 2), spanIn(four, 0, 4), over(four, 1, five, 1)])).toEqual(['0: three', '0 1: f', '0 1 2: o', '1 2: ur', '2: f'])
    expect(wordsOf(Array.from({ length: 12 }, () => spanIn(four, 1, 2)))).toEqual(['0 1 2 3 4 5 6 7 8 9 10 11: o'])
  })

  it('go over several blocks, but not beyond their ends', () => {
    expect(wordsOf([over(one1, 8, five, 0)])).toEqual(['0: three', '0: four'])
    expect(wordsOf([over(four, 4, five, 2)])).toEqual(['0: fi'])
    expect(wordsOf([{ start: one1.end, end: five.start }])).toEqual(['0: four'])
    expect(wordsOf([book.span])).toEqual(['0: one ', '0: two', '0:  three', '0: four', '0: fi\nve', '0: six', '0:  seven'])
    expect(wordsOf([{ start: six.end, end: book.span.end }, { start: book.span.start, end: one1.start }])).toEqual([])
  })

  it('leave everything else as it is', () => {
    expect(marked([over(four, 2, six, 5)])).toBe(
      '<p>one <strong>two</strong> three</p>\n<p><img alt=""></p>\n<p>fo<mark data-mark="0">ur</mark></p>\n<pre><mark data-mark="0">fi\nve</mark></pre>\n<p><mark data-mark="0">six</mark><img alt=""><mark data-mark="0"> s</mark>even</p>',
    )
    expect(marked([picture])).toBe(marked([]))
    expect(marked([{ start: four.start, end: four.start }, spanIn(four, 2, 2)])).toBe(marked([]))
  })

  it('stand on the same letters in a part of a block', () => {
    expect(wordsOf([spanIn(one1, 5, 10), spanIn(one1, 0, 3)], spanIn(one1, 6, 12))).toEqual(['0: o', '0:  th'])
    expect(wordsOf([spanIn(one1, 8, 10), spanIn(one1, 9, 99)], spanIn(one1, 6, 12))).toEqual(['0: t', '0 1: h', '1: re'])
    expect(wordsOf([spanIn(one1, 0, 13)], spanIn(one1, 6, 12))).toEqual(['0: o', '0:  thre'])
    expect(wordsOf([over(one1, 2, four, 1)], spanIn(one1, 6, 12))).toEqual(['0: o', '0:  thre'])
  })

  it('stand in their own file, though the blocks of others have the same numbers', () => {
    const two = open({ pages: { 'a.xhtml': '<p>abc</p>', 'b.xhtml': '<p>def</p>', 'c.xhtml': '<p>ghi</p>' } })
    const [, b, c] = textsOf(two)
    expect(two.html(two.span, { marks: [spanIn(b, 1, 2)] }).match(/<mark.*mark>/g)).toEqual(['<mark data-mark="0">e</mark>'])
    // the first block of one file up to the first of the next
    expect(two.html(two.span, { marks: [{ start: spanIn(b, 1, 1).start, end: spanIn(c, 1, 1).start }] }).match(/<mark.*mark>/g)).toEqual(['<mark data-mark="0">ef</mark>', '<mark data-mark="0">g</mark>'])
  })
})

it('options of the HTML that are wrong are told by name', () => {
  const book = one('<p>a</p>')
  const html = (options: object) => messageOf(() => book.html(book.span, options))
  expect(html({ imageUrl: 'x' })).toContain('imageUrl')
  expect(html({ linkUrl: {} })).toContain('linkUrl')
  expect(html({ marks: book.span })).toContain('marks')
  expect(html({ mark: [] })).toContain('mark')
  for (const options of [{ imageUrl: 'x' }, { marks: book.span }, { marks: [{ start: 'x', end: 'y' }] }, { mark: [] }]) expect(codeOf(() => book.html(book.span, options as never))).toBe('invalid_argument')
  expect(html({ imageUrl: undefined, linkUrl: undefined, marks: undefined })).toBe('')
})

// ── the page in a browser ───────────────────────────────────────────────────

describe('a selection', () => {
  const book = open({ pages: {
    'a.xhtml': '<h1>ab</h1><figure><img src="i.png" alt=""/><figcaption>cd</figcaption></figure><hr/><p><img src="i.png" alt=""/></p><table><tr><td>ef</td><td>gh</td></tr></table>',
    'b.xhtml': '<p>ij <i>kl</i> mn</p><p>op</p>',
  } })
  const { document } = new JSDOM('<header>menu</header><main></main><footer>foot</footer>').window as { document: Document }
  const main = document.querySelector('main')!
  main.innerHTML = book.html(book.span)
  const node = (words: string, root: Node = document.body): Node => {
    const walker = document.createTreeWalker(root, 4)
    for (let at = walker.nextNode(); at; at = walker.nextNode()) if (at.nodeValue === words) return at
    throw new Error(words)
  }
  const select = (a: Node, x: number, b: Node, y: number): Range => {
    const range = document.createRange()
    range.setStart(a, x)
    range.setEnd(b, y)
    return range
  }
  const chosen = (...at: Parameters<typeof select>) => {
    const span = spanOfRange(select(...at))
    return span && book.text(span)
  }
  const [ab, cd, , ef, gh, ij, op] = textsOf(book)

  it('may begin and end outside of the book', () => {
    expect(chosen(node('menu'), 1, node('ab'), 1)).toBe('a')
    expect(chosen(node('op'), 1, node('foot'), 2)).toBe('p')
    expect(chosen(document.body, 0, document.body, 3)).toBe(book.text(book.span))
    expect(chosen(node('menu'), 0, node('menu'), 3)).toBeUndefined()
    expect(chosen(node('menu'), 0, main, 0)).toBeUndefined()
  })

  it('may begin and end between words of a block, in its elements, and in several files', () => {
    const paragraph = node('ij ').parentNode!
    expect(chosen(paragraph, 1, paragraph, 2)).toBe('kl')
    expect(chosen(node('ij '), 3, node('kl'), 1)).toBe('k')
    expect(chosen(node('gh'), 1, node('kl'), 2)).toBe('h\n\nij kl')
    expect(spanOfRange(select(node('gh'), 1, node('kl'), 2))).toEqual({ start: spanIn(gh, 1, 1).start, end: spanIn(ij, 5, 5).start })
    // the ends of blocks where nothing is chosen are not in it
    expect(spanOfRange(select(node('ab'), 2, node('ef'), 0))).toEqual({ start: cd.start, end: cd.end })
  })

  it('of a caption is of the caption, not of the figure around it', () => {
    const figure = main.querySelector('figure')!
    expect(spanOfRange(select(node('cd'), 0, node('cd'), 2))).toEqual({ start: cd.start, end: cd.end })
    expect(spanOfRange(select(figure, 0, figure, figure.childNodes.length))).toEqual({ start: cd.start, end: cd.end })
    expect(spanOfRange(select(node('ab'), 1, node('cd'), 1))).toEqual({ start: spanIn(ab, 1, 1).start, end: spanIn(cd, 1, 1).start })
  })

  it('without a letter in it is none', () => {
    const picture = main.querySelector('p img')!.parentNode!
    expect(chosen(picture, 0, picture, 1)).toBeUndefined()
    expect(chosen(node('ab'), 2, node('cd'), 0)).toBeUndefined()
    expect(chosen(node('ab'), 1, node('ab'), 1)).toBeUndefined()
    // elements that are not of the book, whatever they call their place
    const other = document.createElement('div')
    other.innerHTML = '<p data-place="here">xy</p>'
    expect(chosen(other, 0, other, 1)).toBeUndefined()
    expect(placeOfPoint(other.firstChild!.firstChild!, 1)).toBeUndefined()
    expect(placeOfPoint(document, 0)).toBeUndefined()
  })

  it('comes back from its span, in one block and over several', () => {
    const again = (span: Span) => rangeOfSpan(main, span)?.toString()
    expect(again(spanIn(ij, 1, 4))).toBe('j k')
    expect(again({ start: spanIn(ij, 4, 4).start, end: spanIn(op, 1, 1).start })).toBe('l mn\no')
    expect(again({ start: spanIn(ab, 1, 1).start, end: spanIn(cd, 1, 1).start })).toBe('b\nc')
    expect(again({ start: spanIn(ab, 1, 1).start, end: ab.end })).toBe('b')
    expect(again(book.span)).toBe(main.textContent!.trim())
    // up to where the next block begins, but nothing of that
    const range = rangeOfSpan(main, { start: ij.start, end: op.start })!
    expect([range.startContainer, range.startOffset, range.endContainer, range.endOffset]).toEqual([node('ij '), 0, node(' mn'), 3])
    expect(rangeOfSpan(main, { start: ef.start, end: gh.start })?.endContainer).toBe(node('ef'))
  })

  it('of a place is a point, at the start of the text behind it only if it must', () => {
    const at = (place: Place) => {
      const range = rangeOfSpan(main, { start: place, end: place })!
      return [range.collapsed, range.startContainer, range.startOffset]
    }
    expect(at(ij.start)).toEqual([true, node('ij '), 0])
    expect(at(spanIn(ij, 4, 4).start)).toEqual([true, node('kl'), 1])
    expect(at(op.start)).toEqual([true, node('op'), 0])
    expect(at(op.end)).toEqual([true, node('op'), 2])
    // a picture has no letters: a point in its block
    const picture = textsOf(book)[2]
    expect(at(picture.start)).toEqual([true, main.querySelector('p img')!.parentNode, 0])
  })

  it('is that of the letters in a part of a block', () => {
    const part = document.createElement('div')
    part.innerHTML = book.html(spanIn(ij, 1, 7))
    expect(rangeOfSpan(part, spanIn(ij, 3, 5))?.toString()).toBe('kl')
    expect(rangeOfSpan(part, ij)?.toString()).toBe('j kl m')
    expect(rangeOfSpan(part, { start: ij.start, end: spanIn(ij, 2, 2).start })?.toString()).toBe('j')
    expect(placeOfPoint(node('kl', part), 1)).toBe(spanIn(ij, 4, 4).start)
    // the block itself may be all that the app has
    const block = part.firstElementChild!
    expect(rangeOfSpan(block, spanIn(ij, 3, 5))?.toString()).toBe('kl')
    expect(elementAt(block, spanIn(ij, 3, 3).start)).toBe(block)
  })

  it('may have a point in a block or in one of its elements, where a click is', () => {
    const paragraph = node('ij ').parentNode!
    expect([0, 1, 2, 3].map((offset) => placeOfPoint(paragraph, offset))).toEqual([0, 3, 5, 8].map((letter) => spanIn(ij, letter, letter).start))
    expect(placeOfPoint(paragraph.childNodes[1], 1)).toBe(spanIn(ij, 5, 5).start)
    expect(placeOfPoint(node('menu'), 1)).toBeUndefined()
  })

  it('of a picture is in its block', () => {
    const picture = textsOf(book)[2]
    expect(rangeOfSpan(main, picture)?.startContainer).toBe(main.querySelector('p img')!.parentNode)
  })

  it('finds the part of a block that has the place, if an app shows a block in parts', () => {
    const parts = document.createElement('div')
    parts.innerHTML = book.html(spanIn(ij, 0, 3)) + book.html(spanIn(ij, 3, 8))
    expect([0, 1, 3, 5].map((letter) => elementAt(parts, spanIn(ij, letter, letter).start))).toEqual([0, 0, 1, 1].map((i) => parts.children[i]))
  })

  it('and a place that is none is refused', () => {
    expect(codeOf(() => rangeOfSpan(main, { start: 'x' as Place, end: op.end }))).toBe('invalid_argument')
    expect(codeOf(() => rangeOfSpan(main, { start: op.start, end: 'x' as Place }))).toBe('invalid_argument')
    expect(codeOf(() => elementAt(main, 'x' as Place))).toBe('invalid_argument')
    const empty = document.createElement('div')
    expect(codeOf(() => rangeOfSpan(empty, { start: 'x' as Place, end: op.end }))).toBe('invalid_argument')
    expect(codeOf(() => elementAt(empty, 'x' as Place))).toBe('invalid_argument')
    expect(codeOf(() => rangeOfSpan(empty, { start: op.start, end: 'x' as Place }))).toBe('invalid_argument')
  })

  it('has an element to scroll to: that of the place, or the next', () => {
    const tagAt = (place: Place, root: Element = main) => elementAt(root, place)?.textContent
    expect([ab, cd, ef, gh, ij, op].map(({ start }) => tagAt(start))).toEqual(['ab', 'cd', 'ef', 'gh', 'ij kl mn', 'op'])
    expect([ab, cd, ef, gh, ij, op].map(({ end }) => tagAt(end))).toEqual(['ab', 'cd', 'ef', 'gh', 'ij kl mn', 'op'])
    expect(elementAt(main, book.leafBlocks(book.span).find(({ kind }) => kind === 'rule')!.start)?.tagName).toBe('HR')
    const empty = document.createElement('div')
    expect(elementAt(empty, ab.start)).toBeUndefined()
    // behind the text of the first file: the next that is on the page
    const part = document.createElement('div')
    part.innerHTML = `${book.html(ab)}${book.html(op)}`
    expect([tagAt(cd.start, part), tagAt(ij.end, part), tagAt(ab.start, part)]).toEqual(['op', 'op', 'ab'])
    // an empty cell is no block
    const table = one('<p>a</p><table><tr><td></td><td>b</td></tr></table>')
    const cells = document.createElement('div')
    cells.innerHTML = table.html(table.span)
    expect(elementAt(cells, table.blocks(table.span)[1].start)?.textContent).toBe('b')
  })
})

// ── links ───────────────────────────────────────────────────────────────────

describe('what a link leads to', () => {
  const target = (book: Book, href: string) => {
    const span = book.targetOf(href)
    return span && (span.start === span.end ? 'nothing' : book.text(span))
  }

  it('is the element with the id: a block, several, or the one it stands in', () => {
    const book = one(`<section id="s"><h1 id="h">a</h1><p id="p">b <i id="i">c</i> d</p></section><ul id="l"><li id="l1">e</li><li id="l2">f<p>g</p></li></ul>
      <table id="t"><caption>h <i id="tc">i</i></caption><tr><td><b id="c1">j</b></td><td>k <b id="c2">l</b><table><tr><td><b id="c3">m</b></td></tr></table></td></tr></table>
      <figure id="f"><img id="fi" src="i.png" alt=""/><figcaption>n <i id="fc">o</i></figcaption></figure><p>q<a id="last"></a></p>`)
    expect(Object.fromEntries(['s', 'h', 'p', 'i', 'l', 'l1', 'l2', 't', 'tc', 'c1', 'c2', 'c3', 'f', 'fc', 'last'].map((id) => [id, target(book, `a.xhtml#${id}`)]))).toEqual({
      s: 'a\n\nb c d', h: 'a', p: 'b c d', i: 'b c d', l: 'e\n\nf\n\ng', l1: 'e', l2: 'f\n\ng', t: 'h i\n\nj\tk l\nm', tc: 'h i', c1: 'j', c2: 'k l', c3: 'm', f: 'n o', fc: 'n o', last: 'q',
    })
    const figure = book.leafBlocks(book.span).find((block): block is Figure => block.kind === 'figure')!
    expect(book.targetOf('a.xhtml#fc')).toEqual({ start: figure.caption!.start, end: figure.caption!.end })
    expect(book.targetOf('a.xhtml#fi')!.start).toBe(figure.start)
  })

  it('is the next that shows something, if the element shows nothing', () => {
    const book = open({ pages: { 'a.xhtml': '<p>a</p><p id="x"> </p><a id="y"></a><p>b</p><p id="z"></p>', 'b.xhtml': '<p>&#160;</p><table><tr><td></td></tr></table><p>c</p><p id="end"></p>' }, manifest: '<item id="n" href="n.xhtml" media-type="application/xhtml+xml"/>', files: { 'n.xhtml': page('<p>note</p>') } })
    expect(['a.xhtml#x', 'a.xhtml#y', 'a.xhtml#z'].map((href) => target(book, href))).toEqual(['b', 'b', 'c'])
    // no page of the reading order follows: not a note that stands aside, but where it is
    const end = book.targetOf('b.xhtml#end')!
    expect(book.chapterAt(end.start)).toBe(book.chapterAt(textsOf(book).find((block) => book.text(block) === 'c')!.start))
    expect(book.text(end)).not.toContain('note')
    const last = one('<p>a</p><p id="x"></p>')
    expect(last.text(last.targetOf('a.xhtml#x')!)).toBe('a')
  })

  it('is all of an element, also of what shows nothing in it', () => {
    const book = one('<div id="d"><p>a</p><p>&#160;</p><p><img src="i.png" alt=""/></p><p>b</p></div><p>c</p>')
    expect(book.leafBlocks(book.targetOf('a.xhtml#d')!)).toEqual(book.leafBlocks(book.span).slice(0, 4))
  })

  it('is a whole file without an id, and nothing at its start for an id that it has not', () => {
    const book = open({ pages: { 'text/a.xhtml': '<p>a</p>', 'text/b.xhtml': '<p>b</p><p>c</p>' } })
    const [a, b] = book.epub.documents
    expect(book.targetOf('text/b.xhtml')).toEqual({ start: b.start, end: b.end })
    for (const href of ['/text/b.xhtml', 'text/../text/b.xhtml', './text/b.xhtml', 'text/b.xhtml#']) expect([href, target(book, href)]).toEqual([href, 'b\n\nc'])
    expect(book.targetOf('text/b.xhtml#gone')).toEqual({ start: b.start, end: b.start })
    expect(book.targetOf('text/a.xhtml#gone')).toEqual({ start: a.start, end: a.start })
    for (const href of ['', '#', '#gone', 'b.xhtml', 'https://e.org/text/b.xhtml', '//e.org', 'mailto:a@e.org']) expect([href, book.targetOf(href)]).toEqual([href, undefined])
    expect(codeOf(() => book.targetOf(undefined as never))).toBe('invalid_argument')
    expect(messageOf(() => book.targetOf(3 as never))).toContain('targetOf')
  })

  it('is found by an id that is written in another way, and in the first page that has it', () => {
    const book = open({ pages: { 'a.xhtml': '<p>a</p><p id="b c">b</p><p id="d%20e">c</p><p id="é">d</p>', 'b.xhtml': '<p id="x">e</p><p id="b c">f</p>', 'c.xhtml': '<p>g</p><p id="x">h</p><p id="only">i</p>' }, manifest: '<item id="n" href="n.xhtml" media-type="application/xhtml+xml"/>', files: { 'n.xhtml': page('<p>j</p><p id="aside">k</p>') } })
    expect(['a.xhtml#b%20c', 'a.xhtml#b c', 'a.xhtml#d%20e', 'a.xhtml#%C3%A9', 'a.xhtml#é'].map((href) => target(book, href))).toEqual(['b', 'b', 'c', 'd', 'd'])
    expect(['#x', '#only', '#b%20c', '#b c', '#%C3%A9'].map((href) => target(book, href))).toEqual(['e', 'i', 'b', 'b', 'd'])
    expect(target(book, 'n.xhtml#aside')).toBe('k')
  })

  it('is the first one of a page that the reading order has twice', () => {
    const book = open({ pages: { 'a.xhtml': '<p>a</p>', 'b.xhtml': '<p>b</p>' }, spine: '<itemref idref="a_xhtml"/><itemref idref="b_xhtml"/><itemref idref="a_xhtml"/>' })
    expect(book.targetOf('a.xhtml')).toEqual({ start: book.epub.documents[0].start, end: book.epub.documents[0].end })
    expect(book.text(book.span)).toBe('a\n\nb\n\na')
  })
})

it('a contents list without a file in its links leads to the first page that has the id', () => {
  const book = open({ pages: { 'a.xhtml': '<p>a</p>', 'b.xhtml': '<h1 id="x">b</h1><p>c</p><h1 id="y">d</h1>' }, files: { 'toc.ncx': '<ncx><navMap><navPoint><navLabel><text>One</text></navLabel><content src="b.xhtml#x"/></navPoint><navPoint><navLabel><text>Two</text></navLabel><content src="b.xhtml#y"/></navPoint></navMap></ncx>' }, manifest: '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>' })
  expect(book.chapters.map(({ title, own }) => [title, book.text(own)])).toEqual([['', 'a'], ['One', 'b\n\nc'], ['Two', 'd']])
})

it('a book whose contents list leads nowhere has a chapter for each file, by its heading', () => {
  const book = open({ pages: { 'a.xhtml': '<p>a</p><h2>&#160;</h2><h2>The <br/> <i>First</i></h2><h2>No</h2>', 'b.xhtml': '<p>b</p>' }, nav: '<nav epub:type="toc"><ol><li><a href="gone.xhtml">Gone</a></li></ol></nav>' })
  expect(book.chapters.map(({ title, own }) => [title, book.text(own).at(-1)])).toEqual([['The First', 'o'], ['', 'b']])
})

// ── places, pages of the printed book, progress ─────────────────────────────

describe('printed pages', () => {
  const nav = (...pages: [href: string, label: string][]) => `<nav epub:type="toc"><ol><li><a href="a.xhtml">A</a></li></ol></nav><nav epub:type="page-list"><ol>${pages.map(([href, label]) => `<li><a href="${href}">${label}</a></li>`).join('')}</ol></nav>`
  const pagesAt = (book: Book) => (words: string) => {
    const [hit] = book.search(words)
    return book.printedPageAt(hit.start)
  }

  it('begin in the middle of a paragraph, a cell, a caption, or verse, to the letter', () => {
    const at = (id: string) => `<span id="${id}"/>`
    const book = open({
      pages: { 'a.xhtml': `<p>zero ${at('p1')} one <img src="i.png" alt="long words here"/>${at('p 2')}two</p><table><tr><td>three</td><td>four ${at('p3')}five</td></tr></table><figure><img src="i.png" alt=""/><figcaption>six ${at('p4')}seven</figcaption></figure><pre>eight   and\n\n  ${at('p5')}nine</pre><p>ten ${at('p6')}</p><p>eleven</p><p id="p7">twelve</p>` },
      nav: nav(['a.xhtml#p1', '1'], ['a.xhtml#p%202', '2'], ['a.xhtml#p3', '3'], ['a.xhtml#p4', '4'], ['a.xhtml#p5', '5'], ['a.xhtml#p6', '6'], ['a.xhtml#p7', '7']),
    })
    const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
    expect(words.map(pagesAt(book))).toEqual([undefined, '1', '2', '2', '2', '3', '3', '4', '4', '5', '5', '6', '7'])
    // the letter before is on the page before
    for (const [word, page, before] of [['two', '2', '1'], ['five', '3', '2'], ['nine', '5', '4']] as const) {
      const block = textsOf(book).find((one) => book.text(one).includes(word))!
      const letter = book.text(block).indexOf(word)
      expect([word, book.printedPageAt(spanIn(block, letter, letter).start), book.printedPageAt(spanIn(block, letter - 1, letter - 1).start)]).toEqual([word, page, before])
    }
  })

  it('go on into the next files, whatever the order of the list, and skip what leads nowhere or has no name', () => {
    const book = open({
      pages: { 'a.xhtml': '<p>one</p>', 'b.xhtml': '<p id="x">two</p><p id="y z">three</p><p id="v">and</p><p id="w">more</p>', 'c.xhtml': '<p>four</p>', 'd.xhtml': '<p>five</p><p>six</p>' },
      nav: nav(['b.xhtml#w', '12d'], ['b.xhtml#v', '12c'], ['b.xhtml#y%20z', '12'], ['d.xhtml', '13'], ['b.xhtml#x', '11'], ['gone.xhtml#x', '99'], ['c.xhtml', ''], ['b.xhtml#y%20z', '12b']),
    })
    expect(['one', 'two', 'three', 'and', 'more', 'four', 'five', 'six'].map(pagesAt(book))).toEqual([undefined, '11', '12b', '12c', '12d', '12d', '13', '13'])
    expect(book.printedPageAt(book.span.end)).toBe('13')
    expect(book.epub.printedPages.map(({ label, href }) => [label, href]).slice(0, 2)).toEqual([['12d', 'b.xhtml#w'], ['12c', 'b.xhtml#v']])
  })

  it('of a span are the first and the last that has a letter of it', () => {
    const book = open({ pages: { 'a.xhtml': '<p>one</p><p id="p1">two</p><p id="p2">three</p>', 'b.xhtml': '<p>four</p>' }, nav: nav(['a.xhtml#p1', '1'], ['a.xhtml#p2', '2'], ['b.xhtml', '3']) })
    const [one1, two, three, four] = textsOf(book)
    const over = (from: TextBlock, to: Place) => book.printedPageAt({ start: from.start, end: to })
    expect([over(two, two.end), over(two, three.start), over(two, spanIn(three, 0, 1).end), over(two, four.end)]).toEqual(['1', '1', '1–2', '1–3'])
    expect([over(one1, one1.end), over(one1, two.start), over(one1, two.end)]).toEqual([undefined, undefined, '1'])
    const three3 = open({ pages: { 'a.xhtml': '<p>one</p><p id="p2">two</p><p id="p3">three</p>' }, nav: nav(['a.xhtml', '1'], ['a.xhtml#p2', '2'], ['a.xhtml#p3', '3']) })
    expect(three3.printedPageAt({ start: three3.span.start, end: textsOf(three3)[2].start })).toBe('1–2')
    // nothing of the page that begins there
    expect([over(three, three.start), over(two, two.start), over(four, book.span.end)]).toEqual(['2', '1', '3'])
    expect(codeOf(() => book.printedPageAt({ start: three.end, end: two.start }))).toBe('invalid_argument')
    expect(codeOf(() => book.printedPageAt('x' as Place))).toBe('invalid_argument')
  })

  it('are unknown where the book has none', () => {
    const book = one('<p>a</p>')
    expect([book.printedPageAt(book.span.start), book.printedPageAt(book.span), book.epub.printedPages]).toEqual([undefined, undefined, []])
  })
})

describe('progress', () => {
  // words that do not pack well, by a fixed rule
  const words = (count: number) => {
    let seed = 7
    return Array.from({ length: count }, () => ((seed = (seed * 48271) % 2147483647) % 1e6).toString(36)).join(' ')
  }
  const long = () => open({
    pages: { 'a.xhtml': '<p>short</p>', 'b.xhtml': `<p>${words(1500)}</p><p><img src="i.png" alt=""/></p><hr/><p>${words(1500)}</p>`, 'c.xhtml': '', 'd.xhtml': '<p>end</p>' },
    manifest: '<item id="n" href="n.xhtml" media-type="application/xhtml+xml"/>',
    files: { 'n.xhtml': page('<p>a note that stands aside</p>') },
  })

  it('goes from 0 to 1, with a long file as long as it is', () => {
    const book = long()
    const [, b, c, , n] = book.epub.documents
    expect([book.progressAt(book.span.start), book.progressAt(n.start), book.progressAt(book.span.end)]).toEqual([0, 1, 1])
    expect(book.progressAt(b.start)).toBeLessThan(0.1)
    expect(book.progressAt(c.start)).toBeGreaterThan(0.9)
    const [, first, , last] = textsOf(book)
    // two halves of one file
    const middle = (book.progressAt(b.start) + book.progressAt(c.start)) / 2
    expect(Math.abs(book.progressAt(first.end) - middle)).toBeLessThan(0.02)
    expect(Math.abs(book.progressAt(last.start) - middle)).toBeLessThan(0.02)
    const quarter = book.progressAt(spanIn(first, book.text(first).length / 2 | 0, book.text(first).length / 2 | 0).start)
    expect(Math.abs(quarter - book.progressAt(b.start) - (middle - book.progressAt(b.start)) / 2)).toBeLessThan(0.02)
  })

  it('never goes back, and leads to the place again', () => {
    const book = long()
    const [a, b] = book.epub.documents
    const places = [a.start, spanIn(textsOf(book)[0], 2, 2).start, ...book.leafBlocks(b).flatMap((block) => ('inlines' in block && book.text(block) !== '' ? [0, 1, 999, 2500].map((at) => spanIn(block, at, at).start) : [block.start])), spanIn(textsOf(book).at(-2)!, 1, 1).start]
    const progress = places.map((place) => book.progressAt(place))
    expect(progress).toEqual([...progress].sort((x, y) => x - y))
    expect(progress.map((at) => book.placeAt(at))).toEqual(places)
  })

  it('takes any number, and no other thing', () => {
    const book = long()
    const [a, , , d] = book.epub.documents
    expect([-1, 0, -Infinity].map((at) => book.placeAt(at))).toEqual([a.start, a.start, a.start])
    for (const at of [1, 7, Infinity]) expect([at, book.placeAt(at) >= d.start, book.placeAt(at) <= d.end]).toEqual([at, true, true])
    for (const wrong of [NaN, '0.5', undefined, null]) expect(codeOf(() => book.placeAt(wrong as number))).toBe('invalid_argument')
    expect(messageOf(() => book.placeAt('half' as never))).toContain('half')
    const all = Array.from({ length: 101 }, (_, i) => book.placeAt(i / 100))
    expect(all).toEqual([...all].sort())
  })

  it('is there for a book without a letter', () => {
    const empty = open({ pages: { 'a.xhtml': '', 'b.xhtml': '' } })
    expect(empty.progressAt(empty.span.start)).toBe(0)
    expect(empty.progressAt(empty.epub.documents[1].start)).toBe(0.5)
    expect(empty.placeAt(0.75)).toBe(empty.epub.documents[1].start)
    expect([empty.text(empty.span), empty.blocks(empty.span), empty.leafBlocks(empty.span), empty.html(empty.span)]).toEqual(['', [], [], ''])
  })
})

describe('places', () => {
  const book = open({ pages: { 'a.xhtml': '<p>a</p><table><tr><td></td><td>b</td></tr></table>', 'b.xhtml': '<p>c</p><table><tr><td></td></tr></table>' } })
  const longer = open({ pages: { 'a.xhtml': '<p>a</p>'.repeat(9), 'b.xhtml': '<p>c</p>', 'c.xhtml': '<p>d</p>' } })

  it('that are not in the book are refused, but its end is in it', () => {
    const { end } = book.span
    expect(book.text({ start: end, end })).toBe('')
    const [, , beyond] = longer.epub.documents
    for (const span of [{ start: book.span.start, end: beyond.end }, { start: book.span.start, end: spanIn(textsOf(longer).at(-1)!, 1, 1).start }, { start: textsOf(longer)[7].start, end: book.span.end }]) {
      for (const read of [() => book.text(span), () => book.blocks(span), () => book.leafBlocks(span), () => book.html(span)]) expect(codeOf(read)).toBe('invalid_argument')
      expect(messageOf(() => book.text(span))).toContain('not in this book')
    }
    expect(codeOf(() => book.bookmark({ start: book.span.end, end: book.span.start }))).toBe('invalid_argument')
  })

  it('have the block that they are in, or the next that can be seen', () => {
    const [a, b, c] = textsOf(book)
    expect(book.blockAt(a.end)).toEqual(a)
    expect(book.blockAt(book.blocks(book.span)[1].start)).toEqual(b)
    expect(book.blockAt(c.start)).toEqual(c)
    expect(book.blockAt(book.blocks(book.span).at(-1)!.start)).toBeUndefined()
    expect(book.blockAt(book.span.end)).toBeUndefined()
  })

  it('give the same content each time, for one file and for several', () => {
    expect(book.blocks(book.epub.documents[1]).map(({ kind }) => kind)).toEqual(['paragraph', 'table'])
    expect(book.blocks(book.span).map(({ kind }) => kind)).toEqual(['paragraph', 'table', 'paragraph', 'table'])
    expect(book.leafBlocks(book.span)).toHaveLength(3)
    expect(book.blocks(book.span)[0]).toBe(book.blocks(book.span)[0])
  })
})

// ── files ───────────────────────────────────────────────────────────────────

it('a file comes with its type, as the book has it or by its name, and as a copy', () => {
  const book = one('<p><img src="i.png" alt=""/><img src="j.gif" alt=""/></p>', { manifest: '<item id="i" href="i.png" media-type="image/x-mine"/><item id="k" href="k.jpg"/><item id="w" href="https://e.org/w.png" media-type="image/png"/>', files: { 'i.png': PNG, 'j.gif': PNG, 'k.jpg': PNG } })
  expect(book.file('i.png')).toEqual({ href: 'i.png', mediaType: 'image/x-mine', bytes: PNG })
  expect(['j.gif', 'k.jpg', 'i.png#x'].map((href) => [book.file(href)?.href, book.file(href)?.mediaType])).toEqual([['j.gif', 'image/gif'], ['k.jpg', 'image/jpeg'], ['i.png', 'image/x-mine']])
  book.file('i.png')!.bytes.fill(0)
  expect(book.file('i.png')!.bytes).toEqual(PNG)
  expect(['gone.png', 'https://e.org/w.png', ''].map((href) => book.file(href))).toEqual([undefined, undefined, undefined])
  expect(codeOf(() => book.file(undefined as never))).toBe('invalid_argument')
  expect(messageOf(() => book.file(1 as never))).toContain('file')
  expect(withoutPlaces(book.html(book.span))).toBe('<p><img src="data:image/x-mine;base64,iVBORw==" alt=""><img src="data:image/gif;base64,iVBORw==" alt=""></p>')
})

it('the cover is a file, if there is one', () => {
  const cover = '<item id="c" href="c.png" media-type="image/png" properties="cover-image"/>'
  expect(one('<p>a</p>', { manifest: cover, files: { 'c.png': PNG } }).cover()).toEqual({ href: 'c.png', mediaType: 'image/png', bytes: PNG })
  expect(one('<p>a</p>', { manifest: cover }).cover()).toBeUndefined()
  expect(one('<p>a</p>').cover()).toBeUndefined()
})

// ── the EPUB below ──────────────────────────────────────────────────────────

describe('book.epub', () => {
  it('has all files of the package, with what it says of each', () => {
    const { epub } = open({
      pages: { 'a.xhtml': '<p>a</p>' },
      manifest: '<item id="s" href="s.smil" media-type="application/smil+xml"/><item id="q" href="q.xhtml" media-type="application/xhtml+xml" media-overlay="s" properties="svg scripted"/><item id="f" href="f.pdf" media-type="application/pdf" fallback="q"/><item id="n" href="n.png"/><item id="w" href="https://e.org/w.mp3" media-type="audio/mpeg"/><item id="x" href="x.css" media-type="text/css" fallback="gone" media-overlay="gone"/><item id="y" media-type="text/css"/>',
      files: { 'q.xhtml': page('<p>q</p>') },
    })
    expect(epub.files).toEqual([
      { href: 'a.xhtml', mediaType: 'application/xhtml+xml', id: 'a_xhtml', properties: [], isRemote: false },
      { href: 's.smil', mediaType: 'application/smil+xml', id: 's', properties: [], isRemote: false },
      { href: 'q.xhtml', mediaType: 'application/xhtml+xml', id: 'q', properties: ['svg', 'scripted'], isRemote: false, mediaOverlayHref: 's.smil' },
      { href: 'f.pdf', mediaType: 'application/pdf', id: 'f', properties: [], isRemote: false, fallbackHref: 'q.xhtml' },
      { href: 'n.png', mediaType: 'image/png', id: 'n', properties: [], isRemote: false },
      { href: 'https://e.org/w.mp3', mediaType: 'audio/mpeg', id: 'w', properties: [], isRemote: true },
      { href: 'x.css', mediaType: 'text/css', id: 'x', properties: [], isRemote: false },
    ])
    expect([epub.version, epub.path]).toEqual(['3.0', 'content.opf'])
    expect(epub.files[5]).not.toHaveProperty('fallbackHref', '')
  })

  it('has the files with text: those of the reading order, and the others behind them', () => {
    const book = open({
      pages: { 'a.xhtml': page('<p>a</p>', 'lang="fr" dir="rtl"'), 'b.xhtml': '<p>b</p>' },
      spine: '<itemref idref="a_xhtml"/><itemref idref="b_xhtml" linear="no"/><itemref idref="gone"/><itemref idref="g"/>',
      manifest: '<item id="n" href="n.xhtml" media-type="application/xhtml+xml"/><item id="m" href="missing.xhtml" media-type="application/xhtml+xml"/><item id="g" href="gone.xhtml" media-type="application/xhtml+xml"/><item id="w" href="https://e.org/w.xhtml" media-type="application/xhtml+xml"/>',
      files: { 'n.xhtml': page('<p>n</p>') }, nav: '<nav epub:type="toc"><ol><li><a href="a.xhtml">A</a></li></ol></nav>',
    })
    const { documents } = book.epub
    expect(documents.map(({ href, id, isInReadingOrder, isLinear, language, dir }) => [href, id, isInReadingOrder, isLinear, language, dir])).toEqual([
      ['a.xhtml', 'a_xhtml', true, true, 'fr', 'rtl'], ['b.xhtml', 'b_xhtml', true, false, undefined, undefined], ['gone.xhtml', 'g', true, true, undefined, undefined], ['n.xhtml', 'n', false, false, undefined, undefined],
    ])
    expect(documents.map((document) => book.text(document))).toEqual(['a', 'b', '', 'n'])
    expect(documents.slice(1).map(({ start }) => start)).toEqual(documents.slice(0, -1).map(({ end }) => end))
    expect([documents[0].start, documents[3].end]).toEqual([book.span.start, book.span.end])
    expect(documents.map(({ start }) => book.epub.documentAt(start).href)).toEqual(['a.xhtml', 'b.xhtml', 'gone.xhtml', 'n.xhtml'])
    expect(book.epub.documentAt(book.span.end).href).toBe('n.xhtml')
    expect(book.chapterAt(documents[3].start).title).toBe('')
  })

  it('has its lists as they are, each entry with those below', () => {
    const { epub } = open({ pages: { 'a.xhtml': '<p id="x">a</p>' }, nav: '<nav epub:type="toc"><ol><li><a href="a.xhtml">A</a><ol><li><a href="a.xhtml#x">B</a></li></ol></li></ol></nav><nav epub:type="landmarks"><ol><li><a epub:type="bodymatter" href="a.xhtml#x">Start</a></li></ol></nav><nav epub:type="page-list"><ol><li><a href="a.xhtml#x">iv</a></li></ol></nav>' })
    expect(epub.toc).toEqual([{ label: 'A', href: 'a.xhtml', children: [{ label: 'B', href: 'a.xhtml#x', children: [] }] }])
    expect(epub.landmarks).toEqual([{ label: 'Start', href: 'a.xhtml#x', epubType: 'bodymatter', children: [] }])
    expect(epub.printedPages).toEqual([{ label: 'iv', href: 'a.xhtml#x', children: [] }])
  })

  it('has every element of the metadata, with what is said about it below it', () => {
    const elements = (metadata: string) => one('<p>a</p>', { metadata }).epub.metadataElements
    const [title, creator, own, around] = elements(`<dc:title id="t">\n T </dc:title><dc:creator id="c">A</dc:creator><meta refines="#c" property="file-as" id="f">B</meta><meta refines="#f" property="x">C</meta><meta refines="t" property="y">D</meta>
      <meta id="o" refines="#o" property="z">E</meta><meta id="p" refines="#q" property="z">F</meta><meta id="q" refines="#p" property="z">G</meta><meta refines="#gone" property="z">H</meta><meta name="n" content="m"/>`)
    expect(title).toEqual({ name: 'dc:title', value: 'T', attributes: { id: 't' }, refinements: [{ name: 'meta', value: 'D', attributes: { refines: 't', property: 'y' }, refinements: [] }] })
    expect(creator).toMatchObject({ name: 'dc:creator', value: 'A', refinements: [{ value: 'B', refinements: [{ value: 'C', refinements: [] }] }] })
    expect([own.value, own.refinements, around.value]).toEqual(['E', [], 'F'])
    const all = elements('<dc:title id="t">T</dc:title><meta id="o" refines="#o" property="z">E</meta><meta id="p" refines="#q" property="z">F</meta><meta id="q" refines="#p" property="z">G</meta><meta refines="#gone" property="z">H</meta><meta name="n" content="m"/>')
    expect(all.map(({ value }) => value)).toEqual(['T', 'E', 'F', 'G', 'H', ''])
    expect(all.at(-1)?.attributes).toEqual({ name: 'n', content: 'm' })
    // one that is about two that are about each other: wherever it stands, nothing is lost and nothing goes round
    const values = (list: typeof all): string[] => list.flatMap(({ value, refinements }) => [value, ...values(refinements)])
    expect(values(elements('<meta id="p" refines="#q" property="z">F</meta><meta id="q" refines="#p" property="z">G</meta><meta refines="#p" property="z">H</meta>')).sort()).toEqual(['F', 'G', 'H'])
  })

  it('has what old books wrap once more', () => {
    const elements = one('<p>a</p>', { metadata: '<dc-metadata><dc:Title>T</dc:Title><dc:Creator role="aut">A</dc:Creator></dc-metadata><x-metadata><meta name="n" content="m"/></x-metadata>' }).epub.metadataElements
    expect(elements.map(({ name, value }) => [name.toLowerCase(), value])).toEqual([['dc:title', 'T'], ['dc:creator', 'A'], ['meta', '']])
  })

  it('has none of it where there is no package', () => {
    const { epub } = openBook(makeZip({ 'a.html': page('<h1>a</h1>') + ' ' }))
    expect([epub.metadataElements, epub.path, epub.files.map(({ href }) => href)]).toEqual([[], '', ['a.html']])
    expect(open({ pages: { 'a.xhtml': '<h1>a</h1>' }, files: { 'content.opf': '<package><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>' } }).epub.metadataElements).toEqual([])
  })

  it('gives the source inside a block, or what Spine writes for a part of one', () => {
    const book = open({ pages: { 'text/a.xhtml': '<p>a <b class="k">bc</b> <img src="../i.png" alt=""/></p><table><tr><td></td><td><i class="k">d</i></td><td>e<table><tr><td><u>f</u></td></tr></table></td></tr></table><div>g <span class="k">h<p>i</p></span></div>' } })
    const inside = (block: TextBlock) => book.epub.innerHtml(block)
    const [a, d, e, f, g, i] = textsOf(book)
    expect([a, d, f, i].map(inside)).toEqual(['a <b class="k">bc</b> <img src="../i.png" alt=""/>', '<i class="k">d</i>', '<u>f</u>', 'i'])
    expect([e, g].map(inside)).toEqual(['e', 'g h']) // halves of elements are no use to anybody
    const part = (from: number, to: number) => inside(book.leafBlocks(spanIn(a, from, to))[0] as TextBlock)
    expect([part(0, 3), part(3, 5), part(1, 4)]).toEqual(['a <strong>b</strong>', expect.stringMatching(/^<strong>c<\/strong> <img src="\.\.\/i\.png" alt=""\/>$/), ' <strong>bc</strong>'])
  })
})

// ── problems ────────────────────────────────────────────────────────────────

describe('check', () => {
  const FINE = { 'a.xhtml': '<h1>a</h1>' }
  const found = (raw: Raw, options?: OpenOptions) => open(raw, options).check().map(({ code, severity, href }) => [code, severity, href])
  const item = (id: string, href: string, type = 'application/xhtml+xml', more = '') => `<item id="${id}" href="${href}" media-type="${type}" ${more}/>`
  const toc = (...hrefs: string[]) => `<nav epub:type="toc"><ol>${hrefs.map((href) => `<li><a href="${href}">E</a></li>`).join('')}</ol></nav>`
  const latin = Uint8Array.from([...page('<p>caf').replace(/<\/p>.*|<\/body>.*/s, '')].map((c) => c.charCodeAt(0)).concat(0xe9, ...[...'</p></body></html>'].map((c) => c.charCodeAt(0))))

  it.each<[string, Raw, [code: string, severity: string, href?: string][]]>([
    ['nothing at all', { pages: FINE, nav: toc('a.xhtml') }, []],
    ['letters that cannot be decoded', { pages: { 'a.xhtml': latin } }, [['decoding', 'lost', 'a.xhtml']]],
    ['a page of a kind that nobody can show', { pages: FINE, spine: '<itemref idref="a_xhtml"/><itemref idref="f"/>', manifest: item('f', 'f.pdf', 'application/pdf'), files: { 'f.pdf': '%PDF' } }, [['cannot_show', 'lost', 'f.pdf']]],
    ['names for letters that no list has', { pages: { 'a.xhtml': '<p>a &nosuch; b</p>' } }, [['markup', 'info', 'a.xhtml']]],
    ['a contents page that is not there', { pages: FINE, manifest: item('nav', 'nav.xhtml', undefined, 'properties="nav"') }, [['contents', 'repaired', 'nav.xhtml'], ['file_lost', 'info', 'nav.xhtml']]],
    ['no title at all', { pages: { 'a.xhtml': '<html><body><p>a</p></body></html>' }, metadata: '<dc:language>en</dc:language>' }, [['metadata', 'info', undefined]]],
    ['a title only on the first page', { pages: FINE, metadata: '<dc:language>en</dc:language>' }, [['metadata', 'repaired', 'a.xhtml']]],
    ['a cover that only the first page shows', { pages: { 'a.xhtml': '<p><img src="i.png" alt=""/></p>' }, files: { 'i.png': PNG } }, [['metadata', 'repaired', 'i.png']]],
    ['a page that the package does not name', { pages: FINE, spine: '<itemref idref="a_xhtml"/><itemref idref="gone"/>' }, [['package', 'lost', 'content.opf']]],
    ['a page that is not there, and is told once', { pages: FINE, spine: '<itemref idref="a_xhtml"/><itemref idref="b"/><itemref idref="b"/>', manifest: item('b', 'b.xhtml') }, [['text_lost', 'lost', 'b.xhtml']]],
    ['pages that come again and again', { pages: FINE, spine: '<itemref idref="a_xhtml"/>'.repeat(40) }, [['package', 'info', 'content.opf']]],
    ['no reading order', { pages: FINE, spine: '' }, [['package', 'repaired', 'content.opf']]],
    ['a package with errors in it', { pages: FINE, metadata: `${SOUND}<x>&</x>` }, [['package', 'repaired', 'content.opf']]],
    ['a container that names no package', { pages: FINE, container: '<container/>' }, [['package', 'repaired', 'META-INF/container.xml']]],
    ['a container that names one that is not there', { pages: FINE, container: CONTAINER_XML }, [['package', 'repaired', 'OEBPS/content.opf']]],
    ['two versions of the book', { pages: FINE, container: CONTAINER_XML.replace('OEBPS/', '').replace('</rootfiles>', '<rootfile full-path="old.opf"/></rootfiles>'), files: { 'old.opf': '<package/>' } }, [['package', 'info', 'content.opf']]],
    ['a picture that only the app of a shop can show', { pages: { 'a.xhtml': '<h1>a</h1>' }, files: { 'META-INF/encryption.xml': encryptionXml([{ uri: 'i.png', algorithm: 'x' }]), 'i.png': PNG }, manifest: item('i', 'i.png', 'image/png') }, [['protected', 'lost', 'META-INF/encryption.xml']]],
    ['a picture on a page that is not there', { pages: { 'a.xhtml': '<h1>a <img src="i.png" alt=""/></h1><figure><img src="j.png" alt=""/></figure><p>b<img src="" alt=""/><img src="https://e.org/k.png" alt=""/></p>' } }, [['file_lost', 'lost', 'i.png'], ['file_lost', 'lost', 'j.png']]],
    ['files of the package that are not there', { pages: FINE, manifest: item('i', 'i.png', 'image/png') + item('s', 's.css', 'text/css') + item('x', 'x.xml', 'application/x-image/y') + item('w', 'https://e.org/w.mp3', 'audio/mpeg') + '<item id="g" href="g.jpg"/><item id="none" media-type="text/css"/>' }, [['file_lost', 'lost', 'i.png'], ['file_lost', 'info', 's.css'], ['file_lost', 'info', 'x.xml'], ['file_lost', 'lost', 'g.jpg']]],
    ['a video, a formula, and a form', { pages: { 'a.xhtml': '<p>a</p><VIDEO src="x"></VIDEO><m:math><m:mi>x</m:mi></m:math><video/>', 'b.xhtml': '<p>the audience</p>' } }, [['cannot_show', 'info', 'a.xhtml']]],
  ])('tells of %s', (_, raw, wanted) => {
    expect(found(raw)).toEqual(wanted)
  })

  it('has words that say which file and why', () => {
    const messages = (raw: Raw) => open(raw).check().map(({ message }) => message)
    expect(messages({ pages: { 'a.xhtml': '<p>a<img src="i.png" alt=""/></p>' }, manifest: item('s', 's.css', 'text/css') })).toEqual([expect.stringMatching(/picture i\.png.*not in the file/), expect.stringMatching(/file s\.css.*not in the file/)])
    expect(messages({ pages: { 'a.xhtml': '<p>a</p><VIDEO/><m:math/><video/>' } })).toEqual([expect.stringMatching(/: <video>, <math>$/)])
  })

  it('tells of links into pages that are lost, and into pictures', () => {
    const book = open({ pages: { 'a.xhtml': '<p><a href="b.xhtml#x">a</a> <a href="i.png#x">b</a> <a href="i.png">c</a></p>' }, spine: '<itemref idref="a_xhtml"/><itemref idref="b"/><itemref idref="i"/>', manifest: item('b', 'b.xhtml') + item('i', 'i.png', 'image/png'), files: { 'i.png': PNG } })
    expect(book.check().map(({ code, href }) => [code, href])).toEqual(expect.arrayContaining([['text_lost', 'b.xhtml'], ['markup', 'a.xhtml']]))
    expect(book.check()).toHaveLength(2)
    const [, b] = book.epub.documents
    expect(book.targetOf('b.xhtml#x')).toEqual({ start: b.start, end: b.start })
  })

  it('tells of a video in each page, and where it is', () => {
    const book = open({ pages: { 'a.xhtml': '<p>a</p><video/>', 'b.xhtml': '<p>b</p><iframe/>' }, spine: '<itemref idref="a_xhtml"/><itemref idref="b_xhtml"/><itemref idref="a_xhtml"/>' })
    expect(book.check().map(({ href, at }) => [href, at])).toEqual([['a.xhtml', book.epub.documents[0].start], ['b.xhtml', book.epub.documents[1].start]])
  })

  it('tells of files above the limit, as what they are', () => {
    const pages = { 'a.xhtml': '<p>a</p>', 'b.xhtml': `<p>${'long '.repeat(1000)}</p>` }
    expect(found({ pages, manifest: item('i', 'i.png', 'image/png') + item('s', 's.css', 'text/css'), files: { 'i.png': new Uint8Array(9000), 's.css': new Uint8Array(9000) } }, { maxUnpackedFileBytes: 4000 })).toEqual([
      ['too_large', 'lost', 'b.xhtml'], ['too_large', 'lost', 'i.png'], ['too_large', 'info', 's.css'],
    ])
  })

  it('tells of files whose bytes were changed: a page has lost text, another file is damaged', () => {
    const bytes = bytesOf({ pages: { 'a.xhtml': '<p>a</p>', 'b.xhtml': '<p>b</p>' }, manifest: item('i', 'i.png', 'image/png'), files: { 'i.png': PNG } })
    // in the list of files, the sum of the bytes stands 30 bytes before the name
    for (const name of ['b.xhtml', 'i.png']) bytes[Buffer.from(bytes).lastIndexOf(name) - 30] ^= 1
    const problems = openBook(bytes).check()
    expect(problems.map(({ code, severity, href }) => [code, severity, href])).toEqual([['text_lost', 'lost', 'b.xhtml'], ['file_lost', 'lost', 'i.png']])
    expect(problems.map(({ message, href }) => message.includes(href!) && message.includes('damaged'))).toEqual([true, true])
  })

  it('tells of links that lead nowhere, and not of those that lead somewhere', () => {
    const body = '<h1 id="x y">a</h1><p id="é">b <a href="#x%20y">1</a><a href="#é">2</a><a href="b.xhtml#in">3</a><a href="b.xhtml">4</a><a href="i.png">5</a><a href="https://e.org/#z">6</a><a href="mailto:a@e.org">7</a><a href="toc.xhtml#q">8</a></p>'
    const pages = { 'a.xhtml': body, 'b.xhtml': '<table><tr><td>c <span id="in"/></td></tr></table>' }
    const files = { 'i.png': PNG, 'toc.xhtml': page('<p>q</p>') }
    expect(found({ pages, files, nav: toc('a.xhtml', 'b.xhtml#in', 'https://e.org/') })).toEqual([])
    const book = open({ pages: { ...pages, 'c.xhtml': '<p><a href="#1">a</a><a href="b.xhtml#2">b</a><a href="#1">a</a><a href="gone.xhtml">c</a></p>', 'd.xhtml': '<p><a href="#1">a</a><a href="#2">a</a><a href="#3">a</a><a href="#4">a</a></p>', 'e.xhtml': '<p><a href="#5">a</a></p>' }, files, nav: toc('a.xhtml', 'b.xhtml#none', 'z.xhtml') })
    expect(book.check()).toEqual([
      { code: 'markup', severity: 'info', href: 'c.xhtml', at: book.epub.documents[2].start, message: expect.stringMatching(/^3 .*: c\.xhtml#1, b\.xhtml#2, gone\.xhtml$/) },
      { code: 'markup', severity: 'info', href: 'd.xhtml', at: book.epub.documents[3].start, message: expect.stringMatching(/^4 .*: d\.xhtml#1, d\.xhtml#2, d\.xhtml#3, …$/) },
      { code: 'markup', severity: 'info', href: 'e.xhtml', at: book.epub.documents[4].start, message: expect.stringMatching(/^1 .*: e\.xhtml#5$/) },
      { code: 'contents', severity: 'info', message: expect.stringMatching(/^2 .*: b\.xhtml#none, z\.xhtml$/) },
    ])
  })

  it('tells of a contents list that is of no use: put right where the text shows its chapters, else only told', () => {
    const paragraphs = (n: number) => Array.from({ length: 60 }, (_, i) => `<p>${`Tree ${n * 7919 + i} stood on the hill, and nobody spoke of the others that had been there before. `.repeat(3)}</p>`).join('')
    const long = Array.from({ length: 10 }, (_, i) => paragraphs(i))
    const contents = (body: string) => found({ pages: { 'a.xhtml': body }, nav: toc('a.xhtml') })
    expect(contents(long.map((text, i) => `<h1>Chapter ${i + 1}</h1>${text}`).join(''))).toEqual([['contents', 'repaired', undefined]])
    expect(contents(long.join(''))).toEqual([['contents', 'info', undefined]])
  })
})

// ── opening ─────────────────────────────────────────────────────────────────

describe('a file', () => {
  const at = (offset: number, words: string) => bytesFrom(new Uint8Array(offset), words, new Uint8Array(40))

  it('is known by where its marks stand', () => {
    const kinds = [at(60, 'BOOKMOBI'), at(60, 'TEXtREAd'), at(0, 'TPZ0'), at(0, 'CONT'), at(59, 'BOOKMOBI'), at(61, 'TEXtREAd'), at(60, 'BOOKMOB'), at(2, 'TPZ'), at(3, 'CONT'), bytesFrom('PK'), bytesFrom('application/epub+zip')]
    expect(kinds.map((bytes) => detectFormat(bytes))).toEqual(['kindle', 'kindle', 'kindle', 'kindle', ...Array.from({ length: 7 }, () => 'unknown')])
  })

  it.each<[Record<string, string>, string]>([
    [{ 'a.txt': 'x', mimetype: 'application/epub+zip' }, 'unknown'],
    [{ 'x/y.txt': 'x'.repeat(300), 'META-INF/container.xml': '<x/>' }, 'epub'],
    [{ 'book/Content.OPF': '<x/>', 'a.txt': 'x' }, 'epub'],
    [{ 'old/META-INF/container.xml': '<x/>' }, 'unknown'],
    [{ 'META-INF/container.xml.bak': '<x/>', 'x.opf.txt': 'x' }, 'unknown'],
    [{ 'word/document.xml': '<x/>' }, 'unknown'],
  ])('that is an archive with %j is %s', (files, wanted) => {
    // the first file is behind 200 bytes of another, so that only the list of files tells
    expect(detectFormat(makeZip({ ['z'.repeat(200)]: '', ...files }))).toBe(wanted)
  })

  it('that begins as an archive and is none is unknown', () => {
    expect(detectFormat(bytesFrom('PK\x03\x04', 'nothing of a list in it'.repeat(20)))).toBe('unknown')
    expect(codeOf(() => openBook(bytesFrom('PK\x03\x04', 'nothing of a list in it'.repeat(20))))).toBe('not_a_book')
  })

  it('is given as bytes, of any kind that is one', () => {
    const bytes = bytesOf({ pages: { 'a.xhtml': '<p>a</p>' } })
    const buffer = bytes.slice().buffer
    for (const given of [bytes, buffer, Buffer.from(bytes), new Uint8ClampedArray(buffer)]) expect([detectFormat(given as Uint8Array), openBook(given as Uint8Array).metadata.title]).toEqual(['epub', 'T'])
    for (const [name, read] of [['openBook', openBook], ['detectFormat', detectFormat], ['openKindle', openKindle]] as const) {
      for (const given of ['PK', [80, 75], new Uint16Array(9), new DataView(buffer), {}, null, undefined]) {
        expect([codeOf(() => read(given as never)), messageOf(() => read(given as never))]).toEqual(['invalid_argument', expect.stringContaining(name)])
      }
    }
  })

  it('without a page has a code of its own, unless it ends too early', () => {
    const empty = bytesOf({ spine: '' })
    expect(codeOf(() => openBook(empty))).toBe('no_text')
    expect(codeOf(() => openBook(bytesFrom('PK\x03\x04', new Uint8Array(26), 'mimetypeapplication/epub+zip', 'and no more')))).toBe('damaged')
    expect(codeOf(() => openBook(makeZip({ 'a.txt': 'x' })))).toBe('not_a_book')
    expect(codeOf(() => openBook(bytesOf({ pages: { 'a.xhtml': '<p>a</p>' }, files: { 'META-INF/encryption.xml': encryptionXml([{ uri: 'a.xhtml', algorithm: 'x' }]) } })))).toBe('protected')
  })

  it('has limits that are numbers from 1', () => {
    const bytes = bytesOf({ pages: { 'a.xhtml': '<p>a</p>' } })
    for (const read of [openBook, openKindle]) {
      for (const name of ['maxUnpackedFileBytes', 'maxTextBytes']) {
        for (const value of [0, 0.5, -1, NaN, '9', null]) expect([codeOf(() => read(bytes, { [name]: value })), messageOf(() => read(bytes, { [name]: value }))]).toEqual(['invalid_argument', expect.stringContaining(name)])
      }
      expect(messageOf(() => read(bytes, { limit: 1 } as never))).toContain('limit')
      expect(codeOf(() => read(bytes, 7 as never))).toBe('invalid_argument')
    }
    expect(openBook(bytes, { maxTextBytes: undefined, maxUnpackedFileBytes: undefined }).check()).toEqual([])
    expect(openBook(bytes, { maxTextBytes: 1, maxUnpackedFileBytes: 1 }).check().some(({ code }) => code === 'too_large')).toBe(true)
  })
})

// ── metadata ────────────────────────────────────────────────────────────────

describe('metadata', () => {
  const metadataOf = (metadata: string, own?: string) => one('<p>a</p>', { metadata, own }).metadata
  const identifiers = (...all: [value: string, scheme?: string][]) => metadataOf(all.map(([value, scheme]) => `<dc:identifier${scheme === undefined ? '' : ` opf:scheme="${scheme}"`}>${value}</dc:identifier>`).join('')).identifiers

  it('is empty where the book says nothing, and does not change', () => {
    const { metadata } = one('', { pages: { 'a.xhtml': '<html><body><p>a</p></body></html>' }, metadata: '' })
    expect(metadata).toEqual({ title: '', authors: [], contributors: [], language: '', subjects: [], identifiers: [], other: {} })
    expect(Object.keys(metadata).sort()).toEqual(['authors', 'contributors', 'identifiers', 'language', 'other', 'subjects', 'title'])
    expect(() => ((metadata.authors as unknown[]).push({ name: 'x' }))).toThrow()
    expect(metadataOf('<dc:title>Unknown</dc:title>').title).toBe('Unknown') // that is its title
  })

  it('has authors, and all others by what they did', () => {
    const { authors, contributors } = metadataOf(`<dc:creator opf:file-as="B, A" opf:role="aut">A B</dc:creator><dc:creator>C</dc:creator><dc:creator opf:role="cre">D</dc:creator><dc:creator opf:role="ill">E</dc:creator>
      <dc:contributor opf:role="aut">F</dc:contributor><dc:contributor id="g">G</dc:contributor><meta refines="#g" property="role">trl</meta><meta refines="#g" property="file-as">Gg</meta><dc:contributor>H</dc:contributor>`)
    expect(authors).toEqual([{ name: 'A B', sortAs: 'B, A' }, { name: 'C' }, { name: 'D', role: 'cre' }])
    expect(contributors).toEqual([{ name: 'E', role: 'ill' }, { name: 'F', role: 'aut' }, { name: 'G', role: 'trl', sortAs: 'Gg' }, { name: 'H' }])
    // a book that only an editor made has an author too, with the role
    expect(metadataOf('<dc:creator opf:role="edt">A</dc:creator><dc:creator opf:role="ill">B</dc:creator>')).toMatchObject({ authors: [{ name: 'A', role: 'edt' }, { name: 'B', role: 'ill' }], contributors: [] })
  })

  it('has the language as a tag, however it is written', () => {
    const languageOf = (language: string) => metadataOf(`<dc:language>${language}</dc:language>`).language
    expect(['en', 'en_US', ' pt-BR ', 'zh-Hant-TW', 'grc', 'x-klingon', 'i-navajo', 'EN'].map(languageOf)).toEqual(['en', 'en-US', 'pt-BR', 'zh-Hant-TW', 'grc', 'x-klingon', 'i-navajo', 'EN'])
    expect(['English', 'e', 'en-', 'en--US', 'en US', 'en-toolongapart', 'en-U!', 'x-', 'x-a b', 'max-y z', '12', 'old x-klingon'].map(languageOf)).toEqual(Array.from({ length: 12 }, () => ''))
    expect(metadataOf('<dc:language>fr</dc:language><dc:language>la</dc:language><dc:language>el</dc:language>').other).toEqual({ 'dc:language': ['la', 'el'] })
  })

  it('has the identifier of the book first, and the others in their order', () => {
    const metadata = '<dc:identifier id="a">1</dc:identifier><dc:identifier id="b">2</dc:identifier><dc:identifier id="c">3</dc:identifier><dc:identifier id="d">4</dc:identifier>'
    const values = (own: string) => metadataOf(metadata, own).identifiers.map(({ value }) => value)
    expect(values('c')).toEqual(['3', '1', '2', '4'])
    expect(values('none')).toEqual(['1', '2', '3', '4'])
  })

  it('knows ISBNs, DOIs, and UUIDs, and leaves alone what only looks like one', () => {
    const uuid = '3b9f6d2e-5c1a-4e8f-9f10-000000000001'
    expect(identifiers(['urn:isbn:9780306406157'], ['ISBN-13: 9780306406157'], ['0-306-40615-2'], ['080442957X'], ['080442957x'], ['978 0 306 40615 7'], ['9781861972712'], ['123', 'ISBN-10'], ['123', '02'], ['123', '2'], ['123', '15'])).toEqual([
      { value: '9780306406157', scheme: 'isbn' }, { value: '9780306406157', scheme: 'isbn' }, { value: '0-306-40615-2', scheme: 'isbn' }, { value: '080442957X', scheme: 'isbn' }, { value: '080442957x', scheme: 'isbn' }, { value: '978 0 306 40615 7', scheme: 'isbn' }, { value: '9781861972712', scheme: 'isbn' },
      ...Array.from({ length: 4 }, () => ({ value: '123', scheme: 'isbn' })),
    ])
    expect(identifiers([uuid], [`urn:uuid:${uuid}`], ['x', 'UUID'], ['10.1/2', 'doi'], ['10.1/2', '06'], ['10.1/2', '6'], ['doi:10.1/2'], ['http://dx.doi.org/10.1/2'])).toEqual([
      { value: uuid, scheme: 'uuid' }, { value: uuid, scheme: 'uuid' }, { value: 'x', scheme: 'uuid' }, ...Array.from({ length: 5 }, () => ({ value: '10.1/2', scheme: 'doi' })),
    ])
    // a wrong last digit, too many or too few digits, digits inside of other words
    for (const value of ['9780306406158', '0-306-40615-3', '97803064061570', 'x9780306406157', '9780306406157x', '1230306406157', '9771234567898', '030640615', '0306406152a', 'a0306406152', '55', 'abcdefghiX']) expect(identifiers([value])).toEqual([{ value }])
    expect(identifiers(['9780306406157', 'SKU'], ['1', ' SHOP '], ['2', 'my isbn'], ['3', '15a'], ['3', '115'], ['4', 'uuid-like'], ['4', 'my uuid'], ['5', 'doi-like'], ['5', 'my doi'], ['6', '66a'], ['6', '106'])).toEqual([
      { value: '9780306406157', scheme: 'SKU' }, { value: '1', scheme: 'SHOP' }, { value: '2', scheme: 'my isbn' }, { value: '3', scheme: '15a' }, { value: '3', scheme: '115' }, { value: '4', scheme: 'uuid-like' }, { value: '4', scheme: 'my uuid' }, { value: '5', scheme: 'doi-like' }, { value: '5', scheme: 'my doi' }, { value: '6', scheme: '66a' }, { value: '6', scheme: '106' },
    ])
  })

  it('writes a known identifier in the way of EPUB, once', () => {
    expect([{ value: '9780306406157', scheme: 'ISBN' }, { value: 'urn:isbn:9780306406157', scheme: 'isbn' }, { value: '10.1/2', scheme: 'doi' }, { value: 'https://doi.org/10.1/2', scheme: 'doi' }, { value: '7', scheme: 'SHOP' }, { value: '7' }].map(writeIdentifier)).toEqual([
      { value: 'urn:isbn:9780306406157' }, { value: 'urn:isbn:9780306406157' }, { value: 'urn:doi:10.1/2' }, { value: 'https://doi.org/10.1/2' }, { value: '7', scheme: 'SHOP' }, { value: '7' },
    ])
  })

  it('has the series of new books and of old ones', () => {
    const series = (metadata: string) => metadataOf(metadata).series
    expect(series('<meta property="belongs-to-collection" id="c">S</meta><meta refines="#c" property="collection-type">series</meta><meta refines="#c" property="group-position">2.5</meta>')).toEqual({ name: 'S', position: '2.5' })
    expect(series('<meta name="calibre:series" content="S"/><meta name="calibre:series_index" content="3"/>')).toEqual({ name: 'S', position: '3' })
    expect(series('<meta name="calibre:series" content="S"/>')).toEqual({ name: 'S' })
    expect(series('')).toBeUndefined()
  })

  it('has all else under its name, more than one where there are, whatever the name', () => {
    const { other, publisher } = metadataOf('<dc:publisher>P</dc:publisher><dc:publisher>Q</dc:publisher><dc:publisher>R</dc:publisher><dc:source>s</dc:source><dc:source>t</dc:source><meta property="schema:accessMode">textual</meta><meta property="schema:accessMode">visual</meta><meta name="__proto__" content="x"/><meta name="__proto__" content="y"/><meta name="schema:accessMode" content="z"/><meta name="constructor" content="c"/>')
    expect(publisher).toBe('P')
    expect(Object.entries(other).sort(([a], [b]) => (a < b ? -1 : 1))).toEqual([['__proto__', ['x', 'y']], ['constructor', ['c']], ['dc:publisher', ['Q', 'R']], ['dc:source', ['s', 't']], ['schema:accessMode', ['textual', 'visual', 'z']]])
  })
})

// ── Kindle files ────────────────────────────────────────────────────────────

describe('a Kindle file', () => {
  const found = (bytes: Uint8Array, options?: OpenOptions) => openKindle(bytes, options).check().map(({ code, severity }) => [code, severity])
  const html = '<html><body><h1>One</h1><p>It began.</p></body></html>'

  it('is read with the blocks and the classes that it has', () => {
    const book = openKindle(newBook(['<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><p class="x">a</p></body></html>']))
    expect(bare(book.blocks(book.span))).toEqual([p('a', { className: 'x' })])
    expect([book.format, book.metadata.title, book.check()]).toEqual(['kindle', 'A Small Book', []])
  })

  it('has its lists and quotations as a tree', () => {
    const book = openKindle(oldBook('<html><body><ul><li>a</li><li>b</li></ul><blockquote>c</blockquote></body></html>'))
    expect(book.blocks(book.span).map(({ kind }) => kind)).toEqual(['list', 'quote'])
  })

  it('has problems by what is wrong', () => {
    expect(found(oldBook(html))).toEqual([])
    expect(found(oldBook(html, { textLength: 9000 }))).toEqual([['text_lost', 'lost']])
    expect(found(oldBook('<html><body><p>a<img recindex="00005"></p></body></html>', { firstImage: 2 }))).toEqual([['file_lost', 'lost']])
    expect(found(oldBook(html, { codepage: 12345 }))).toEqual([['decoding', 'lost']])
  })

  it('keeps to the limits of the app', () => {
    const long = oldBook(['<html><body>', ...Array.from({ length: 8 }, () => `<p>${'word '.repeat(100)}</p>`), '</body></html>'].map((part) => bytesFrom(part)))
    expect(found(long)).toEqual([])
    const less = openKindle(long, { maxTextBytes: 1200 })
    expect(less.check().map(({ code, severity }) => [code, severity])).toEqual([['too_large', 'lost']])
    expect(less.text(less.span)).toMatch(/^word word/)
  })
})

describe('what the tests of others found', () => {
  const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`
  const bookOf = (bodies: string[], more: object = {}) => openBook(writeSpec({ metadata: { title: 'T', language: 'en' }, chapters: bodies.map((body, i) => ({ title: `Page ${i}`, href: `p${i}.xhtml`, content: { xhtml: page(body) } })), ...more }))

  it('a span that ends with its file has all its printed pages', () => {
    const book = bookOf(['<h1 id="a">A</h1><p id="b">b</p>', '<p id="c">c</p>'], { pageList: ['a', 'b', 'c'].map((id, i) => ({ label: `${i + 1}`, href: `p${i >> 1}.xhtml#${id}` })) })
    expect([book.printedPageAt(book.chapters[0].own), book.printedPageAt(book.span), book.printedPageAt(book.chapters[1].own)]).toEqual(['1–2', '1–3', '3'])
  })

  it('a link to a cell, a row, or a table in a cell leads to what is in it', () => {
    const book = bookOf(['<table><caption>cap</caption><tr id="r1"><td id="c1">a</td><td id="c2">b</td></tr><tr id="r2"><td>c</td><td id="c4"><p>d</p><table id="in"><tr><td>e</td><td>f</td></tr></table></td></tr></table><p>z</p>'])
    const at = (id: string) => book.text(book.targetOf(`p0.xhtml#${id}`)!).replace(/\s+/g, ' ').trim()
    expect(['c1', 'c2', 'r1', 'r2', 'c4', 'in'].map(at)).toEqual(['a', 'b', 'a b', 'c d e f', 'd e f', 'e f'])
  })

  it('what stands in a list or a cell has the language around it', () => {
    const book = bookOf(['<ul lang="fr" dir="ltr"><li>a</li><li lang="en">b</li></ul><table lang="de"><tr><td>c</td></tr></table>'])
    const [list, table] = book.blocks(book.span)
    if (list.kind !== 'list' || table.kind !== 'table') throw new Error('other blocks')
    expect([list.language, ...list.items.map(({ language, dir }) => [language, dir]), table.rows[0].cells[0].language]).toEqual(['fr', ['fr', 'ltr'], [undefined, 'ltr'], 'de'])
  })

  it('a Kindle file whose text is all above the limit opens, and says so', () => {
    const book = openKindle(readFileSync('test/fixtures-kindle/older.mobi'), { maxTextBytes: 10 })
    expect(book.check().filter(({ severity }) => severity === 'lost').map(({ code }) => code)).toContain('too_large')
  })
})
