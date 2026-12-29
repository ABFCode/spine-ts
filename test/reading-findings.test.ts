// Found by a review of reading with invented books.
import { describe, it, expect } from 'vitest'
import { blocksToText, indexAt, parse, parseXhtmlBlocks } from '../src/index'
import { bookToSpec, writeEpub } from '../src/write'
import { CONTAINER_XML, makeZip } from './helpers'

const read = (html: string) => blocksToText(parseXhtmlBlocks(html))
const page = (body: string, ns = '') => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"${ns}><head><title>P</title></head><body>${body}</body></html>`
function epub(o: { metadata?: string; manifest?: string; spine?: string; files?: Record<string, string | Uint8Array> } = {}) {
  return makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata>${o.metadata ?? '<dc:title>T</dc:title>'}<dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language></metadata><manifest>${o.manifest ?? '<item id="n" href="n.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/>'}</manifest><spine>${o.spine ?? '<itemref idref="c"/>'}</spine></package>`,
    'OEBPS/n.xhtml': page('<nav epub:type="toc"><ol><li><a href="c.xhtml">One</a></li></ol></nav>'),
    'OEBPS/c.xhtml': page('<p>Hello</p>'),
    ...o.files,
  })
}

describe('reading', () => {
  it('shows a page whose head never ends, or that has none', () => {
    expect(read('<html><head><title>T</title><meta charset="utf-8"><body><h1>Chapter 1</h1><p>Hello</p></body></html>')).toBe('Chapter 1\n\nHello')
    expect(read('<html><head><title>T</title><h1>Chapter 1</h1><p>Hello</p></html>')).toBe('Chapter 1\n\nHello')
    expect(read('<html><title>T</title><body><p>Hello</p></body></html>')).toBe('Hello')
    expect(read('<html><head><title>T</title><script>x</script></head><body>Hello<iframe src="x"><p>no frames</p></iframe></body></html>')).toBe('Hello')
  })

  it('keeps text with markup in metadata and labels in order', () => {
    const book = parse(epub({
      metadata: '<dc:title>The <i>Great <b>Big</b> old</i> Book</dc:title><dc:description>A <b>bold</b> tale of <i>woe</i>.</dc:description>',
      manifest: '<item id="ncx" href="t.ncx" media-type="application/x-dtbncx+xml"/><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/>',
      files: { 'OEBPS/t.ncx': '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint id="a"><navLabel><text>Chapter <b>One</b>: Dawn</text></navLabel><content src="c.xhtml"/></navPoint></navMap></ncx>' },
    }))
    expect(book.metadata.title).toBe('The Great Big old Book')
    expect(book.metadata.descriptions[0].value).toBe('A bold tale of woe.')
    expect(book.toc[0].label).toBe('Chapter One: Dawn')
  })

  it('reads declarations inside a doctype, and the entities they define', () => {
    const doctype = '<!DOCTYPE html [ <!-- ]> --> <!ENTITY nbsp "&#160;"> <!ENTITY pub "Acme ]> Press"> <!ENTITY a "&pub;&pub;"> ]>'
    expect(read(`<?xml version="1.0"?>${doctype}${page('<p>By&nbsp;&pub; &a;</p>')}`)).toBe('By\u00a0Acme ]> Press &a;')
    const big = `<!DOCTYPE html [ <!ENTITY e "${'x'.repeat(5000)}"> ]>${page(`<p>${'&e;'.repeat(20_000)}</p>`)}`
    expect(read(big).length).toBeLessThan(big.length * 3)
  })

  it('opens an archive with backslashes in its names', () => {
    const files = { mimetype: 'application/epub+zip', 'META-INF\\container.xml': CONTAINER_XML, 'OEBPS\\content.opf': '<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata/><manifest><item id="c" href="Text/c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>', 'OEBPS\\Text\\c.xhtml': page('<p>Hello</p>') }
    expect(parse(makeZip(files)).chapters()[0].text).toBe('Hello')
  })

  it('ignores space around references', () => {
    const book = parse(epub({
      manifest: '<item id="n" href="n.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id=" c " href=" c.xhtml" media-type="application/xhtml+xml"/>',
      spine: '<itemref idref="c "/>',
      files: { 'OEBPS/n.xhtml': page('<nav epub:type="toc"><ol><li><a href="\n c.xhtml#a\n">One</a></li></ol></nav>'), 'OEBPS/c.xhtml': page('<p id="a"><a href=" c.xhtml#a ">x</a><img src=" i.png " alt="a\n  b"/></p>') },
    }))
    expect([book.spine[0].href, book.toc[0].href]).toEqual(['OEBPS/c.xhtml', 'OEBPS/c.xhtml#a'])
    expect(book.blocks(0)[0].inlines).toMatchObject([{ href: 'OEBPS/c.xhtml#a' }, { src: 'OEBPS/i.png', alt: 'a b' }])
  })

  it('reads CDATA as text', () => {
    expect(read('<p>if <![CDATA[a < b && c > d]]> then</p>')).toBe('if a < b && c > d then')
  })

  it('takes an empty anchor at the end of a paragraph to the next', () => {
    const blocks = parseXhtmlBlocks('<h1>One</h1><p id="p">End.<a id="c2"/></p><h1 id="h">Two</h1><p>Text <a id="end"></a> </p>')
    expect(blocks.map((b) => b.anchors)).toEqual([[], ['p'], ['c2', 'h'], ['end']])
    expect(parseXhtmlBlocks('<p>x <a id="back" href="#ref">^</a></p><p>y</p>')[0].anchors).toEqual(['back'])
    expect(parseXhtmlBlocks('<p>x<a id="e"/></p><hr/>').map((b) => b.anchors)).toEqual([['e'], undefined])
  })

  it('gives all pieces of a long last paragraph one range', () => {
    const book = parse(epub({ files: { 'OEBPS/c.xhtml': page(`<p>${'Some words here. '.repeat(20)}</p><p id="end"></p>`) } }))
    const chunks = book.chunks({ mode: 'size', maxChars: 100 })
    expect(chunks.length).toBeGreaterThan(2)
    expect(new Set(chunks.map((c) => JSON.stringify([c.start, c.end, c.anchors]))).size).toBe(1)
    expect(indexAt(chunks, { spineIndex: 0, blockIndex: 1 })).toBeGreaterThanOrEqual(0)
  })

  it('gives blocks the attributes of the container their text stands in', () => {
    const html = '<div class="para" lang="la" dir="rtl">Lorem</div><blockquote class="epigraph">Bonjour</blockquote><p class="p">Hallo</p><div class="a"><div class="b">x</div>y<p>z</p></div>w'
    expect(parseXhtmlBlocks(html, { blockAttributes: true }).map((b) => b.attrs)).toEqual([{ class: 'para', lang: 'la', dir: 'rtl' }, { class: 'epigraph' }, { class: 'p' }, { class: 'b' }, { class: 'a' }, undefined, undefined])
  })

  it('knows the EPUB namespace by any prefix', () => {
    const other = (body: string) => page(body, ' xmlns:ops="http://www.idpf.org/2007/ops"').replace(' xmlns:epub="http://www.idpf.org/2007/ops"', '')
    const book = parse(epub({ files: { 'OEBPS/n.xhtml': other('<nav ops:type="toc"><ol><li><a href="c.xhtml">One</a></li></ol></nav><nav ops:type="landmarks"><ol><li><a ops:type="bodymatter" href="c.xhtml">Start</a></li></ol></nav>'), 'OEBPS/c.xhtml': other('<aside ops:type="footnote"><p>n</p></aside>') } }))
    expect([book.toc[0].label, book.landmarks[0].epubType, book.blocks(0)[0].epubType]).toEqual(['One', 'bodymatter', 'footnote'])
  })

  it('numbers lists as a browser does', () => {
    expect(read('<ol start="0"><li>zero</li><li>one</li></ol><ol start="-1"><li>m</li></ol><ol reversed><li>b</li><li>a</li></ol><ol reversed start="9"><li>x</li><li>y</li></ol>').split('\n\n')).toEqual(['0. zero', '1. one', '-1. m', '2. b', '1. a', '9. x', '8. y'])
  })

  it('says so when the reading order or the letters of a page are not right', () => {
    const book = parse(epub({ spine: '<itemref idref="gone"/><itemref idref="c"/>', files: { 'OEBPS/c.xhtml': Uint8Array.from('<html><body><p>Caf\xe9</p></body></html>', (c) => c.charCodeAt(0)) } }))
    book.chapters()
    expect(book.warnings.map((w) => w.message).join('\n')).toMatch(/gone[\s\S]*could not be decoded/)
    expect(book.spine).toHaveLength(1)
  })

  it('reads UTF-16 without a mark', () => {
    const text = page('<p>Привет</p>')
    for (const big of [false, true]) {
      const bytes = Uint8Array.from([...text].flatMap((c) => { const n = c.charCodeAt(0); return big ? [n >> 8, n & 255] : [n & 255, n >> 8] }))
      expect(parse(epub({ files: { 'OEBPS/c.xhtml': bytes } })).chapters()[0].text).toBe('Привет')
    }
  })

  it('writes what it read', () => {
    const source = page('<ol start="0"><li>zero</li><li>one</li></ol><p>x<br></p>')
    const book = parse(epub({ files: { 'OEBPS/c.xhtml': source } }))
    expect(parse(writeEpub(bookToSpec(book))).chapters()[0].text).toBe(book.chapters()[0].text)
  })
})

describe('what is stored as JSON', () => {
  it('comes back the same, with no field that is there but undefined', () => {
    const blocks = parseXhtmlBlocks('<p id="a"><a href="#x" id="y"></a>One <a href="#n"><b>two</b></a><a href="#z"> </a></p><hr/><ul><li>three</li></ul><table><tr><td><a href="#q"></a>four</td></tr></table>')
    expect(JSON.parse(JSON.stringify(blocks))).toStrictEqual(blocks)
  })
})

describe('an address', () => {
  it('that hides a script from us, but not from a browser, is seen as what it is', () => {
    const href = (written: string) => parseXhtmlBlocks(`<p><a href="${written}">a</a></p>`, { baseHref: 'a.xhtml' })[0].inlines?.[0].href
    for (const written of ['java&#10;script:x()', '&#9;java&#9;script:x()', '&#1;javascript:x()', 'java\nscript:x()']) expect(href(written)).toBe('javascript:x()')
    expect(href('b\n.xhtml#c')).toBe('b.xhtml#c')
  })
})

describe('a link', () => {
  const item = (id: string) => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"/>`
  const book = () =>
    parse(epub({
      manifest: `<item id="n" href="n.xhtml" media-type="application/xhtml+xml" properties="nav"/>${['a', 'b', 'blank', 'end'].map(item).join('')}`,
      spine: ['a', 'b', 'blank', 'end'].map((id) => `<itemref idref="${id}"/>`).join(''),
      files: {
        'OEBPS/n.xhtml': page('<nav epub:type="toc"><ol><li><a href="a.xhtml">A</a></li><li><a href="a.xhtml#two">Two</a></li><li><a href="b.xhtml#three">Three</a></li></ol></nav>'),
        'OEBPS/a.xhtml': page('<h2>One</h2><p>x</p><p id="up">&#160;</p><h2 id="two">Two</h2><p id="line"></p><hr/><p id="pic"><img src="p.png"/></p><p id="over"></p>'),
        'OEBPS/b.xhtml': page('<p></p><h2 id="three">Three</h2><p>y</p>'),
        'OEBPS/blank.xhtml': page('<p>&#160;</p>'),
        'OEBPS/end.xhtml': page('<p>z</p><p id="last"></p>'),
      },
    }))

  it('leads to what there is to see, in the chapter that it names', () => {
    const b = book()
    const chapters = b.chapters()
    const at = (href: string) => {
      const found = b.resolveAnchor(`OEBPS/${href}`)!
      return [found.href.slice(6), found.spineIndex, blocksToText(b.blocks(found.spineIndex).slice(found.blockIndex, found.blockIndex + 1)), found.id, chapters[indexAt(chapters, found)].title]
    }
    expect(at('a.xhtml#up')).toEqual(['a.xhtml', 0, 'Two', 'up', 'Two'])
    expect(at('a.xhtml#line')).toEqual(['a.xhtml', 0, '---', 'line', 'Two'])
    expect(at('a.xhtml#pic')).toEqual(['a.xhtml', 0, '[image]', 'pic', 'Two'])
    // the id is at the end of one page, the heading at the start of the next
    expect(at('a.xhtml#over')).toEqual(['b.xhtml', 1, 'Three', 'over', 'Three'])
    expect(at('b.xhtml')).toEqual(['b.xhtml', 1, 'Three', undefined, 'Three'])
  })

  it('stays where it is when nothing follows, or when it names a blank page', () => {
    const b = book()
    expect(b.resolveAnchor('OEBPS/blank.xhtml')).toEqual({ href: 'OEBPS/blank.xhtml', spineIndex: 2, blockIndex: 0 })
    expect(b.resolveAnchor('OEBPS/end.xhtml#last')).toEqual({ href: 'OEBPS/end.xhtml', spineIndex: 3, blockIndex: 1, id: 'last' })
  })
})
