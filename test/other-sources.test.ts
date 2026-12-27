// Shapes found in books from outside Project Gutenberg: W3C samples and tests,
// comics, scanned books, calibre, and reader test sets.
import { describe, it, expect } from 'vitest'
import * as fc from 'fast-check'
import { SaxesParser } from 'saxes'
import { blockToText, parse, parseXhtmlBlocks, resolvePath } from '../src/index'
import type { Warning } from '../src/types'
import { blocksToXhtml, bookToSpec, writeEpub } from '../src/write'
import { isWellFormed } from '../src/write/wellFormed'
import { CONTAINER_XML, CHAPTER1, makeZip } from './helpers'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x26, 0x4d, 0x3b, 0x00, 0xff, 0x3c, 0x61, 0x3e])

const page = (body: string, head = '') =>
  `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>P</title>${head}</head><body>${body}</body></html>`

function epub(o: { manifest: string; spine: string; metadata?: string; files?: Record<string, string | Uint8Array> }) {
  return makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid">
<metadata>${o.metadata ?? '<dc:title>T</dc:title>'}<dc:identifier id="uid">x</dc:identifier><dc:language>en</dc:language></metadata>
<manifest>${o.manifest}</manifest><spine>${o.spine}</spine></package>`,
    ...o.files,
  })
}

const rewrite = (bytes: Uint8Array) => {
  const warnings: Warning[] = []
  const output = writeEpub(bookToSpec(parse(bytes), { onWarning: (w) => warnings.push(w) }))
  return { output, book: parse(output), warnings }
}

describe('a media type that is none', () => {
  it('is known by the name of the file', () => {
    const book = parse(epub({
      metadata: '<dc:title>T</dc:title><meta name="cover" content="c"/>',
      manifest: '<item id="p" href="p.html" media-type="html"/><item id="c" href="c.png" media-type="cover"/><item id="x" href="x.bin" media-type="data"/><item id="y" href="y.png" media-type=""/>',
      spine: '<itemref idref="p"/>',
      files: { 'OEBPS/p.html': page('<p>One.</p>'), 'OEBPS/c.png': PNG, 'OEBPS/x.bin': 'x', 'OEBPS/y.png': PNG },
    }))
    expect([...book.manifest.values()].map((item) => item.mediaType)).toEqual(['text/html', 'image/png', 'data', ''])
    expect(book.metadata.coverHref).toBe('OEBPS/c.png')
    expect(parse(writeEpub(bookToSpec(book))).cover()?.bytes).toEqual(PNG)
  })
})

describe('pages that are not documents', () => {
  const comic = epub({
    metadata: ' ',
    manifest: `<item id="p1" href="1.png" media-type="image/png" fallback="nav"/><item id="p2" href="2.png" media-type="image/png" fallback="nav"/>
      <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    spine: '<itemref idref="p1"/><itemref idref="p2"/>',
    files: { 'OEBPS/1.png': PNG, 'OEBPS/2.png': PNG, 'OEBPS/nav.xhtml': page('<nav epub:type="toc"><ol/></nav>') },
  })

  it('shows an image page as the image, not its bytes as text', () => {
    const book = parse(comic)
    expect(book.blocks(0)).toEqual([
      { kind: 'figure', inlines: [], anchors: [], figure: { images: [{ kind: 'image', src: 'OEBPS/1.png', alt: '' }], caption: [] } },
    ])
    expect(book.chapters().map((c) => c.text)).toEqual(['[image]', '[image]'])
    expect(book.metadata.coverHref).toBe('OEBPS/1.png')
    expect(book.metadata.title).toBe('Unknown')
    expect(book.warnings.map((w) => w.code)).toEqual(['metadata', 'metadata']) // neither title nor cover
  })

  it('keeps image pages and their fallback when rewriting', () => {
    const { book, output, warnings } = rewrite(comic)
    expect(book.openResource('OEBPS/2.png')).toEqual(PNG)
    expect(book.blocks(1)[0].figure?.images[0].src).toBe('OEBPS/2.png')
    expect([...book.manifest.values()].filter((i) => i.fallbackId === 'nav')).toHaveLength(2)
    expect(warnings).toEqual([])
    // an EPUB2 has no contents page for them to fall back to
    const spec = bookToSpec(parse(comic))
    expect(() => writeEpub({ ...spec, target: 'epub2' })).not.toThrow()
    expect(output.length).toBeGreaterThan(0)
  })

  const foreign = (fallback: string, type = 'application/json', body = '{"a": 1}') =>
    epub({
      manifest: `<item id="d" href="data.bin" media-type="${type}"${fallback}/><item id="e" href="other.bin" media-type="application/x-other" fallback="c"/>
        <item id="c" href="c.xhtml" media-type="application/xhtml+xml"/>`,
      spine: '<itemref idref="d"/>',
      files: { 'OEBPS/data.bin': body, 'OEBPS/other.bin': 'zzz', 'OEBPS/c.xhtml': CHAPTER1 },
    })

  it('reads the fallback of a foreign page, through a chain', () => {
    for (const id of ['c', 'e']) {
      const book = parse(foreign(` fallback="${id}"`))
      expect(book.chapters()[0].text).toContain('Hello world')
      expect(book.warnings).toEqual([])
    }
  })

  it('warns about a foreign page without a usable fallback', () => {
    for (const fallback of ['', ' fallback="d"', ' fallback="nope"']) {
      const book = parse(foreign(fallback))
      expect(book.blocks(0)).toEqual([])
      expect(book.warnings.map((w) => w.code)).toEqual(['content'])
    }
  })

  it('still reads a document that was given a wrong type', () => {
    for (const type of ['application/xml', 'text/plain', '']) {
      expect(parse(foreign('', type, `\n${CHAPTER1}`)).chapters()[0].text).toContain('Hello world')
    }
  })

  it('keeps a foreign page as it is when rewriting', () => {
    const { book } = rewrite(foreign(' fallback="c"'))
    const item = book.manifest.get(book.spine[0].idRef)
    expect(item?.mediaType).toBe('application/json')
    expect(book.openTextResource(book.spine[0].href)).toBe('{"a": 1}')
    expect(book.chapters()[0].text).toContain('Hello world')
  })
})

describe('paths', () => {
  it('resolves from the root of the book, and never above it', () => {
    expect(resolvePath('OEBPS/text', '/images/a.png#x')).toBe('images/a.png#x')
    expect(resolvePath('OEBPS/text', '../../../../images/a.png')).toBe('images/a.png')
    expect(resolvePath('/', '..')).toBe('')
  })

  it('keeps an image that is linked from the root', () => {
    const { book, warnings } = rewrite(
      epub({
        manifest: '<item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="i" href="/media/a.png" media-type="image/png"/>',
        spine: '<itemref idref="c"/>',
        files: { 'OEBPS/c.xhtml': page('<p>x</p><img src="/media/a.png" alt="a"/>'), 'media/a.png': PNG },
      }),
    )
    expect(book.openResource(book.blocks(0).at(-1)?.figure?.images[0].src ?? book.blocks(0).at(-1)?.inlines?.[0].src ?? '')).toEqual(PNG)
    expect(warnings).toEqual([])
  })
})

it('keeps the space after a non-breaking space', () => {
  const text = (html: string) => parseXhtmlBlocks(page(html))[0].inlines?.map((i) => i.text).join('')
  expect(text('<p>a\u00a0<b> b</b></p>')).toBe('a\u00a0 b')
  expect(text('<p>a <b> b</b></p>')).toBe('a b')
})

describe('rewriting', () => {
  const book = (metadata: string, body = '<p>x</p>', files = {}) =>
    epub({
      metadata: `<dc:title>T</dc:title>${metadata}`,
      manifest: '<item id="c" href="c.xhtml" media-type="application/xhtml+xml"/>',
      spine: '<itemref idref="c"/>',
      files: { 'OEBPS/c.xhtml': page(body), ...files },
    })

  it('keeps name/content metadata, once', () => {
    const source = book(`<meta name="fixed-layout" content="true"/><meta name="calibre:user_metadata:#a" content="{&quot;x&quot;: &quot;&lt;&amp;&quot;}"/>
      <meta name="cover" content="none"/><meta name="calibre:series" content="S"/><meta name="calibre:series_index" content="2"/><meta name="empty" content=""/>`)
    const expected = [
      { name: 'fixed-layout', content: 'true' },
      { name: 'calibre:user_metadata:#a', content: '{"x": "<&"}' },
    ]
    expect(parse(source).metadata.namedMeta).toEqual(expected)
    const once = rewrite(source)
    expect(once.book.metadata.namedMeta).toEqual(expected)
    expect(once.book.metadata.series?.name).toBe('S')
    const opf = once.book.openTextResource(once.book.rootfilePath) ?? ''
    expect(opf.match(/calibre:series"/g)).toHaveLength(1)
    expect(rewrite(once.output).output).toEqual(once.output)
  })

  it('keeps quotation marks and image maps, which blocks cannot hold', () => {
    const body = '<p>He said <q cite="http://x.test/">hello</q>.</p><map name="m"><area shape="rect" coords="0,0,1,1" href="c.xhtml" alt="a"/></map>'
    const { book: out } = rewrite(book('', body))
    const html = out.openTextResource('OEBPS/c.xhtml') ?? ''
    expect(html).toContain('<q cite="http://x.test/">hello</q>')
    expect(html).toContain('<area ')
  })

  it('writes an id of the page itself only once', () => {
    const source = book('', '', { 'OEBPS/c.xhtml': page('<h1 id="h">x</h1>').replace('<body>', '<body id="b">').replace('<html ', '<html id="r" ') })
    const { book: out } = rewrite(source)
    const html = out.openTextResource('OEBPS/c.xhtml') ?? ''
    expect(html.match(/ id="[a-z]"/g)).toEqual([' id="r"', ' id="b"', ' id="h"'])
    expect(out.resolveAnchor('OEBPS/c.xhtml#b')).toMatchObject({ blockIndex: 0, id: 'b' })
  })

  it('reports the other versions of a book it leaves out', () => {
    const { warnings } = rewrite(book('', '<p>x</p>', { 'BRAILLE/content.opf': '<package/>' }))
    expect(warnings).toEqual([expect.objectContaining({ code: 'container', message: expect.stringContaining('BRAILLE/content.opf') })])
  })

  it('gives a book a title when its first page is missing', () => {
    const source = epub({
      metadata: ' ',
      manifest: '<item id="c" href="c.xhtml" media-type="application/xhtml+xml"/>',
      spine: '<itemref idref="cover"/><itemref idref="c"/>',
      files: { 'OEBPS/c.xhtml': page('<p>x</p>') },
    })
    const book = parse(source)
    expect(book.spine.map((s) => s.idRef)).toEqual(['c'])
    expect(book.warnings.map((w) => w.code)).toContain('spine')
    expect(book.metadata.title).toBe('P') // of the first page there is
    expect(rewrite(source).book.chapters().at(-1)?.text).toBe('x')
  })
})

describe('which pages are kept as they are', () => {
  const styled = '<div class="box"><p>a <span class="sc">b</span> <img src="p.png" style="width:90%" alt=""/></p></div>'
  const kept = (html: string, version = '3.0') => {
    const source = makeZip({
      'META-INF/container.xml': CONTAINER_XML,
      'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="${version}" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier></metadata>
<manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="p" href="p.png" media-type="image/png"/></manifest><spine><itemref idref="c"/></spine></package>`,
      'OEBPS/c.xhtml': html,
      'OEBPS/p.png': PNG,
    })
    return rewrite(source).book.openTextResource('OEBPS/c.xhtml') === html
  }
  const LEGACY = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">'

  it('keeps a sound page, styling included', () => {
    expect(kept(page(styled))).toBe(true)
    expect(kept(LEGACY + page(`${styled}<p>&nbsp;</p>`), '2.0')).toBe(true)
    expect(kept(page('<script><![CDATA[ if (a && b < 1) c() ]]></script><!-- R&D <br> --><p>x</p>'))).toBe(true)
  })

  it('rebuilds a page readers would refuse', () => {
    for (const html of [
      page('<p>a<br></p>'),
      page('<p>a & b</p>'),
      page('<p>a < b <1</p>'),
      page('<p>&nbsp;</p>'),
      page('<p epub:type="x">undeclared prefix</p>'),
      page('<p class="a"">stray quote</p>'),
      page('<p ­1="x">scanning noise</p>'),
      page('<p>a</p><!-- never closed'),
    ]) {
      expect(kept(html), html).toBe(false)
    }
  })

  it('updates the doctype and encoding of an older page in an EPUB3 book', () => {
    const source = epub({
      manifest: '<item id="c" href="c.xhtml" media-type="application/xhtml+xml"/>',
      spine: '<itemref idref="c"/>',
      files: { 'OEBPS/c.xhtml': `<?xml version="1.0" encoding="iso-8859-1"?>${LEGACY}${page('<p class="é">é</p>')}` },
    })
    expect(rewrite(source).book.openTextResource('OEBPS/c.xhtml')).toBe(
      `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html>${page('<p class="é">é</p>')}`,
    )
  })
})

it('does not make the contents page a landmark of itself', () => {
  const source = (spine = '') => makeZip({
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier></metadata>
<manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="n" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/>${spine}</spine>
<guide><reference type="toc" title="Contents" href="nav.xhtml"/><reference type="text" title="Start" href="c.xhtml"/></guide></package>`,
    'OEBPS/c.xhtml': CHAPTER1,
    'OEBPS/nav.xhtml': page('<nav epub:type="toc"><ol><li><a href="c.xhtml">One</a></li></ol></nav>').replace('<html ', '<html xmlns:epub="http://www.idpf.org/2007/ops" '),
  })
  expect(rewrite(source()).book.landmarks.map((item) => item.label)).toEqual(['Start'])
  expect(rewrite(source('<itemref idref="n"/>')).book.landmarks.map((item) => item.label)).toEqual(['Contents', 'Start'])
})

it('names a contents entry that is only a picture after the picture', () => {
  const source = epub({
    manifest: `<item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    spine: '<itemref idref="c"/>',
    files: {
      'OEBPS/c.xhtml': CHAPTER1,
      'OEBPS/nav.xhtml': page(`<nav epub:type="toc"><ol><li><a href="c.xhtml"><img src="a.png" alt="The Abbey"/></a></li>
        <li><a href="c.xhtml" title="Tooltip"><img src="a.png"/></a></li><li><a href="c.xhtml" title="Tooltip">Text <img src="a.png" alt="x"/></a></li></ol></nav>`),
    },
  })
  expect(parse(source).toc.map((item) => item.label)).toEqual(['The Abbey', 'Tooltip', 'Text'])
})

it('uses the EPUB3 contents list where a book has both, unless it is empty', () => {
  const source = (nav: string) => epub({
    manifest: `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    spine: '<itemref idref="c"/>',
    files: {
      'OEBPS/c.xhtml': CHAPTER1,
      'OEBPS/nav.xhtml': page(`<nav epub:type="toc"><ol>${nav}</ol></nav><nav epub:type="landmarks"><ol><li><a epub:type="bodymatter" href="c.xhtml">Start</a></li></ol></nav>`),
      'OEBPS/toc.ncx': '<ncx><navMap><navPoint><navLabel><text>Old</text></navLabel><content src="c.xhtml"/></navPoint></navMap></ncx>',
    },
  })
  const read = (nav: string) => {
    const book = parse(source(nav))
    return [book.toc.map((item) => item.label), book.landmarks.map((item) => item.label)]
  }
  expect(read('<li><a href="c.xhtml">New</a></li>')).toEqual([['New'], ['Start']])
  expect(read('')).toEqual([['Old'], ['Start']])
})

it('keeps every role of a person, and leaves an unstated language open', () => {
  const role = (code: string) => `<meta property="role" refines="#a" scheme="marc:relators">${code}</meta>`
  const source = makeZip({
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier><dc:creator id="a">A</dc:creator>${role('ann')}${role('aut')}${role('ill')}</metadata>
<manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>`,
    'OEBPS/c.xhtml': CHAPTER1,
  })
  const { book } = rewrite(source)
  for (const { metadata } of [parse(source), book]) {
    expect(metadata.creators[0]).toMatchObject({ value: 'A', role: 'aut', otherRoles: ['ann', 'ill'] })
  }
  expect(book.metadata.language).toBe('und')
})

it('writes dates, vendor landmarks, brackets, and custom columns so that they are valid and survive', () => {
  const column = '{"#note": "one  two\\n three"}'
  const source = makeZip({
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier><dc:date opf:event="modification">2017-01-20</dc:date><meta property="calibre:user_metadata">${column}</meta></metadata>
<manifest><item id="c" href="c%5B1%5D.xhtml" media-type="application/xhtml+xml"/><item id="n" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>`,
    'OEBPS/c[1].xhtml': CHAPTER1,
    'OEBPS/nav.xhtml': page(`<nav epub:type="toc"><ol><li><a href="c%5B1%5D.xhtml">One</a></li></ol></nav><nav epub:type="landmarks"><ol>
<li><a epub:type="ibooks:reader-start-page" href="c%5B1%5D.xhtml">Start</a></li><li><a epub:type="acme:thing" href="c%5B1%5D.xhtml">Unknown</a></li></ol></nav>`),
  })
  const { book } = rewrite(source)
  const opf = book.openTextResource(book.rootfilePath) ?? ''
  expect(opf).toContain('href="c%5B1%5D.xhtml"')
  expect(opf).not.toContain('date-type')
  expect(book.metadata.dates).toMatchObject([{ value: '2017-01-20', type: 'modification' }])
  expect(book.metadata.properties['calibre:user_metadata']).toEqual([column])
  expect(book.chapters()[0].text).toContain('Hello world')
  expect(book.landmarks.map((item) => item.epubType)).toEqual(['ibooks:reader-start-page'])
  expect(book.openTextResource('OEBPS/nav.xhtml')).toContain('epub:prefix="ibooks: http://vocabulary.itunes.apple.com/')
})

describe('a table inside a table cell', () => {
  const inner = '<table><tr><td>T</td></tr></table>'
  const cell = (html: string) => parseXhtmlBlocks(page(`<table><tr><td>${html}</td></tr></table>`))

  it('keeps its place in the text', () => {
    const text = (html: string) => blockToText(cell(html)[0])
    expect(text(`<p>one</p>${inner}<p>two</p>`)).toBe('one\nT\ntwo')
    expect(text(`${inner}two`)).toBe('T\ntwo')
    expect(text(`a${inner}${inner}b <b>c</b>${inner}`)).toBe('a\nT\nT\nb c\nT')
    const { table } = cell(`one${inner}`)[0]
    expect(table?.rows[0].cells[0]).not.toHaveProperty('tablesAt')
  })

  it('survives being written', async () => {
    const piece = fc.constantFrom('a', ' b ', '<br/>', '<p>c</p>', '<b>d</b>', '<i> e</i>', inner, '<img src="x" alt="y"/>', '\u00a0', '<table><caption>k</caption><tr><td>l<table><tr><td>m</td></tr></table>n</td></tr></table>')
    await fc.assert(
      fc.property(fc.array(piece, { maxLength: 7 }), (pieces) => {
        const blocks = cell(pieces.join(''))
        expect(parseXhtmlBlocks(blocksToXhtml(blocks))).toEqual(blocks)
      }),
      { numRuns: Number(process.env.PBT_RUNS ?? 300), seed: Number(process.env.PBT_SEED ?? 1729) },
    )
  })
})

describe('review of 0.19.0', () => {
  const NAV_ITEM = '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'
  const NAV = page('<nav epub:type="toc"><ol><li><a href="c1.xhtml">One</a></li></ol></nav>').replace('<html ', '<html xmlns:epub="http://www.idpf.org/2007/ops" ')
  const single = (type: string, file: string, content: string, more = '') =>
    epub({
      manifest: `<item id="c1" href="${file}" media-type="${type}"/>${NAV_ITEM}${more}`,
      spine: '<itemref idref="c1"/>',
      files: { [`OEBPS/${file}`]: content, 'OEBPS/nav.xhtml': NAV },
    })
  const quickly = (budget: number, run: () => void) => {
    const start = performance.now()
    run()
    expect(performance.now() - start).toBeLessThan(budget)
  }

  it('follows a long fallback chain once, not once per page', () => {
    const n = 10_000
    const items = Array.from({ length: n }, (_, i) => `<item id="f${i}" href="f${i}.bin" media-type="application/x-foo" fallback="f${i + 1}"/>`)
    const build = (last: string) =>
      epub({
        manifest: items.join('') + last + NAV_ITEM,
        spine: items.map((_, i) => `<itemref idref="f${i}"/>`).join(''),
        files: { ...Object.fromEntries(items.map((_, i) => [`OEBPS/f${i}.bin`, 'x'])), 'OEBPS/end.xhtml': page('<p>End</p>'), 'OEBPS/nav.xhtml': NAV },
      })
    const good = parse(build(`<item id="f${n}" href="end.xhtml" media-type="application/xhtml+xml"/>`))
    const loop = parse(build(`<item id="f${n}" href="f0.bin" media-type="application/x-foo" fallback="f0"/>`))
    quickly(5000, () => {
      for (const i of [0, 1, n - 1]) expect(blockToText(good.blocks(i)[0])).toBe('End')
      good.chapters()
      loop.chapters()
    })
    expect(loop.blocks(5)).toEqual([])
  }, 30_000)

  it('reads a cell with thousands of tables in linear time', () => {
    const cell = '<b>x</b><i>y</i><table><tr><td>z</td></tr></table>'.repeat(20_000)
    quickly(1500, () => parseXhtmlBlocks(`<table><tr><td>${cell}</td></tr></table>`))
  })

  it('keeps the place of tables after one without rows', () => {
    for (const empty of ['<table></table>', '<table><colgroup><col/></colgroup></table>', '<table><table></table></table>']) {
      const [block] = parseXhtmlBlocks(`<table><tr><td>a${empty}b<table><tr><td>T</td></tr></table>c</td></tr></table>`)
      expect(blockToText(block)).toBe('a\nb\nT\nc')
      expect(block.table!.rows[0].cells[0].tablesAt).toEqual([1, 3])
      expect(parseXhtmlBlocks(blocksToXhtml([block]))).toEqual([block])
    }
    const [unclosed] = parseXhtmlBlocks('<table><tr><td>a<table>')
    expect(unclosed.table!.rows[0].cells[0].tablesAt).toEqual([1])
  })

  it('takes the page list from the NCX when the contents page has none', () => {
    const book = parse(
      epub({
        manifest: `<item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>${NAV_ITEM}`,
        spine: '<itemref idref="c1"/>',
        files: {
          'OEBPS/c1.xhtml': page('<p id="p7">x</p>'),
          'OEBPS/nav.xhtml': NAV,
          'OEBPS/toc.ncx': `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint id="n"><navLabel><text>Old</text></navLabel><content src="c1.xhtml"/></navPoint></navMap>
            <pageList><pageTarget id="t"><navLabel><text>7</text></navLabel><content src="c1.xhtml#p7"/></pageTarget></pageList></ncx>`,
        },
      }),
    )
    expect(book.toc.map((e) => e.label)).toEqual(['One'])
    for (const b of [book, parse(writeEpub(bookToSpec(book)))]) expect(b.pageList.map((e) => e.label)).toEqual(['7'])
  })

  it('reads plain text pages, stray text before the markup, and DTBook', () => {
    expect(parse(single('text/plain', 'c1.txt', 'Hello plain text.')).chapters()[0].text).toBe('Hello plain text.')
    expect(parse(single('application/xml', 'c1.xml', 'Stray <p>Hello</p>')).chapters()[0].text).toBe('Stray\n\nHello')
    const dtbook = single('application/x-dtbook+xml', 'c1.xml', '<dtbook><p>Talking</p></dtbook>')
    expect(parse(dtbook).chapters()[0].text).toBe('Talking')
  })

  const legacy = (subset: string) =>
    `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd"${subset}>`

  it('replaces a whole doctype, its internal subset included', () => {
    const source = legacy(' [\n<!ATTLIST p foo CDATA "a>]b">\n]') + page('<p>x</p>')
    const { book } = rewrite(single('application/xhtml+xml', 'c1.xhtml', source))
    expect(book.openTextResource('OEBPS/c1.xhtml')).toBe('<!DOCTYPE html>' + page('<p>x</p>'))
  })

  it('keeps the bytes of a page whose encoding it cannot decode', () => {
    const source = `<?xml version="1.0" encoding="x-nobody"?>${legacy('')}${page('<p>caf\xe9</p>')}`
    const bytes = Uint8Array.from(source, (c) => c.charCodeAt(0))
    const { book } = rewrite(
      epub({
        manifest: `<item id="c1" href="c1.xhtml" media-type="application/xhtml+xml"/>${NAV_ITEM}`,
        spine: '<itemref idref="c1"/>',
        files: { 'OEBPS/c1.xhtml': bytes, 'OEBPS/nav.xhtml': NAV },
      }),
    )
    expect(book.openResource('OEBPS/c1.xhtml')).toEqual(bytes)
  })

  describe('isWellFormed', () => {
    const refused = [
      '<p class=foo>x</p>', '<p a="1" a="2"/>', '<p a="b<c"/>', '<p a="1"b="2"/>', '<p a/>', '&#0;', '&#x1;', '&#xD800;', '&#x110000;',
      '&nbsp;', '&', 'a ]]> b', '<!-- a -- b -->', '<!-- a --->', '<!-- xmlns:a --><a:b/>', '<a:b xmlns:a=""/>', '<a:b:c/>', '<b xmlns:a="u"/><a:c/>',
      '<?xml version="1.0"?>', '<b><i></b></i>', '<br>', '<P></p>', '<![CDATA[ x', '\u0001', '<!DOCTYPE html>', '<p xmlns:xml="u"/>', '< p/>',
    ]
    const accepted = [
      '', '&amp;&#233;&#xE9;', '<!-- < & - -->', '<![CDATA[ <<< & ]]>', '<?php echo "<p>" ?>', "<p a='>' b = \"'\" />", '<a:b xmlns:a="u" a:c="d"/>',
      '<a:b xmlns:a="u"><a:c/></a:b>', '<é/>', '<p xml:lang="en"/>', '<br  />',
    ]
    it('agrees with a strict XML parser', async () => {
      const strict = (source: string) => {
        let ok = true
        const parser = new SaxesParser({ xmlns: true })
        parser.on('error', () => (ok = false))
        parser.write(source).close()
        return ok
      }
      for (const body of refused) expect([body, isWellFormed(page(body), false)]).toEqual([body, false])
      for (const body of accepted) expect([body, isWellFormed(page(body), false)]).toEqual([body, true])
      const piece = fc.constantFrom(
        ...refused, ...accepted, 'text', '<b>', '</b>', '<i>', '</i>', '<', '>', '"', "'", '--', '-->', '/', '=', ' ', ' a="1"', '<a:b>', '</a:b>', ' xmlns:a="u"',
      )
      await fc.assert(
        fc.property(fc.array(piece, { maxLength: 8 }), fc.constantFrom('', '<?xml version="1.0"?>', ' ', '<!--x-->', 'x'), fc.constantFrom('', '\n', '<!--x-->', 'x', '<b/>'), (parts, before, after) => {
          const source = `${before}<html>${parts.join('')}</html>${after}`
          expect(isWellFormed(source, false)).toBe(strict(source))
        }),
        { numRuns: 3000 },
      )
    })

    it('checks what comes before and after the page', () => {
      const html = page('<p>x</p>')
      const doctype = legacy('')
      for (const ok of ['', '<?xml version="1.0" encoding="utf-8" standalone=\'no\'?>\n', '<!DOCTYPE html>', doctype, `<!-- a -->${doctype}\n`]) {
        expect([ok, isWellFormed(ok + html + '\n<!-- end -->', false)]).toEqual([ok, true])
      }
      for (const bad of ['text', '<!doctype html>', '<!DOCTYPE html PUBLIC "x">', '<!DOCTYPE html><!DOCTYPE html>', '\n<?xml version="1.0"?>', '<!DOCTYPE html [ <!ENTITY a "b"> >']) {
        expect([bad, isWellFormed(bad + html, false)]).toEqual([bad, false])
      }
      expect(isWellFormed(html + 'text', false)).toBe(false)
      expect(isWellFormed(html + html, false)).toBe(false)
      expect(isWellFormed('', false)).toBe(false)
      expect(isWellFormed(page('&nbsp;'), true)).toBe(true)
      expect(isWellFormed(page('&nosuch;'), true)).toBe(false)
    })

    it('stays linear on hostile pages', () => {
      const many = Array.from({ length: 40_000 }, (_, i) => `<p${i}:x xmlns:p${i}="u"/>`).join('')
      const deep = '<b>'.repeat(200_000) + '</b>'.repeat(200_000)
      const attributes = `<p ${Array.from({ length: 100_000 }, (_, i) => `a${i}="1"`).join(' ')}/>`
      const subset = `<!DOCTYPE html [${'"'.repeat(200_000)}x`
      quickly(2000, () => {
        for (const body of [many, deep, attributes, '<!--'.repeat(200_000), '&'.repeat(500_000), '<'.repeat(500_000)]) isWellFormed(page(body), false)
        isWellFormed(subset + page(''), false)
      })
    })
  })
})
