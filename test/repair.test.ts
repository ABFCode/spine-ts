// Broken pages are put right without losing what blocks cannot hold; and what the
// sweep over 4,000 more books found.
import { describe, expect, it } from 'vitest'
import { blocksToText, parse, parseXhtmlBlocks, type Inline } from './engine'
import { bookToSpec, writeEpub } from '../src/write'
import { repairDocument } from '../src/write/repair'
import { isWellFormed } from '../src/write/wellFormed'
import { CONTAINER_XML, makeZip } from './helpers'

const page = (body: string, head = '<title>T</title>') => `<html xmlns="http://www.w3.org/1999/xhtml"><head>${head}</head><body>${body}</body></html>`
const book = (files: Record<string, string>, opf: (xml: string) => string = (xml) => xml) =>
  parse(
    makeZip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': CONTAINER_XML,
      'OEBPS/content.opf': opf(`<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid">
<metadata><dc:title>T</dc:title><dc:identifier id="uid">x</dc:identifier><dc:language>en</dc:language></metadata>
<manifest><item id="a" href="text/a.xhtml" media-type="application/xhtml+xml"/><item id="p" href="images/p.png" media-type="image/png"/></manifest>
<spine><itemref idref="a"/></spine></package>`),
      'OEBPS/images/p.png': 'png',
      ...files,
    }),
  )
const bodyOf = (source: string): string => /<body[^>]*>([^]*)<\/body>/.exec(repairDocument(source, 'a.xhtml', false) ?? '')?.[1] ?? 'not repaired'

describe('repairing a page', () => {
  it.each([
    ['tags left open', '<p>a<br>b<p>c', '<p>a<br/>b</p><p>c</p>'],
    ['end tags without a start', '<div>a</span></div></p>', '<div>a</div>'],
    ['an attribute without a value', '<figure class><img src=p.png></figure>', '<figure class=""><img src="p.png"/></figure>'],
    ['the same attribute twice', '<p id="a" ID="b">a</p>', '<p id="a">a</p>'],
    ['loose signs', '<p>a & b &nbsp; <a href="x?a=1&b=2">c</a> 1 < 2</p>', '<p>a &amp; b \u00a0 <a href="x?a=1&amp;b=2">c</a> 1 &lt; 2</p>'],
    ['formats that overlap', '<p><b>a<i>b</b>c</i>d</p>', '<p><b>a<i>b</i></b><i>c</i>d</p>'],
    ['a format over several paragraphs', '<p><i>a</p><p>b</i></p>', '<p><i>a</i></p><p><i>b</i></p>'],
    ['lists and tables', '<ul><li>a<li>b</ul><table><tr><td>c<td>d<tr><td>e</table>', '<ul><li>a</li><li>b</li></ul><table><tr><td>c</td><td>d</td></tr><tr><td>e</td></tr></table>'],
    ['capital letters', '<P CLASS="x">a</P>', '<p class="x">a</p>'],
    ['a prefix that nobody declares', '<p epub:type="x" o:gfx="y">a<o:p></o:p></p>', '<p epub:type="x">a</p>'],
  ])('with %s', (_, before, after) => {
    expect(bodyOf(page(before))).toBe(after)
    expect(isWellFormed(repairDocument(page(before), 'a.xhtml', false)!, false)).toBe(true)
  })

  it('keeps formulas, drawings, and scripts, with the letters of their names', () => {
    const kept = '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><linearGradient id="g"/><path d="M0 0"/></svg>'
    expect(bodyOf(page(`<p>a<br>${kept}</p>`))).toBe(`<p>a<br/>${kept}</p>`)
    expect(repairDocument(page('<p>a<br></p>', '<title>T</title><style>/*<![CDATA[*/ a > b {} /*]]>*/</style>'), 'a.xhtml', false)).toContain('<style>/**/ a > b {} /**/</style>')
  })

  it('leaves alone what it cannot put right, for the page to be rebuilt', () => {
    expect(repairDocument('<p>no page', 'a.xhtml', false)).toBeUndefined()
    expect(repairDocument(page('<p>a<body>b'), 'a.xhtml', false)).toBeUndefined()
    expect(repairDocument(page('<div>'.repeat(5000)), 'a.xhtml', false)).toBeUndefined()
  })

  it('takes linear time', () => {
    const start = performance.now()
    for (const body of ['<b><i>a</b>'.repeat(10_000), '<p><b>a'.repeat(10_000), '</i>'.repeat(50_000), '<li>'.repeat(20_000), '<div><p>'.repeat(400) + '</b><p>a'.repeat(10_000)]) repairDocument(page(body), 'a.xhtml', false)
    expect(performance.now() - start).toBeLessThan(10_000)
  }, 20_000)

  it('is what rewriting a book does', () => {
    const warnings: string[] = []
    const spec = bookToSpec(book({ 'OEBPS/text/a.xhtml': page('<p>a<br><img src="../images/p.png" width="5"></p><math><mi>x</mi></math>') }), { onWarning: ({ message }) => warnings.push(message) })
    expect(warnings).toEqual(['1 page(s) were no well-formed XML and have been put right: OEBPS/text/a.xhtml'])
    const again = parse(writeEpub(spec))
    expect(again.openTextResource('OEBPS/text/a.xhtml')).toContain('<p>a<br/><img src="../images/p.png" width="5"/></p><math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math>')
    expect(again.manifest.get(again.spine[0].idRef)?.properties).toContain('mathml')
  })
})

describe('what a review of the repair found', () => {
  const SVG = 'http://www.w3.org/2000/svg'

  it.each([
    ['a column group left open', '<table><colgroup><col width="50%"><tr><td>a</td></tr></table>', '<table><colgroup><col width="50%"/></colgroup><tr><td>a</td></tr></table>'],
    ['a caption and sections left open', '<table><caption>P<thead><tr><th>a<tbody><tr><td>b</table>', '<table><caption>P</caption><thead><tr><th>a</th></tr></thead><tbody><tr><td>b</td></tr></tbody></table>'],
    ['ruby without end tags', '<p><ruby>漢<rp>(<rt>kan<rp>)</ruby><br></p>', '<p><ruby>漢<rp>(</rp><rt>kan</rt><rp>)</rp></ruby><br/></p>'],
    ['a drawing and a formula without their namespace', '<svg viewBox="0 0 1 1"><path d=""/></svg><math><mi>x</mi></math><br>', `<svg xmlns="${SVG}" viewBox="0 0 1 1"><path d=""/></svg><math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math><br/>`],
    ['HTML in a drawing', `<svg xmlns="${SVG}"><foreignObject width="9"><p>a<br>b <img src="p.png"> c</p></foreignObject></svg>`, `<svg xmlns="${SVG}"><foreignObject width="9"><p xmlns="http://www.w3.org/1999/xhtml">a<br/>b <img src="p.png"/> c</p></foreignObject></svg>`],
    ['a line break in a value', '<p title="a&#10;b">c<br></p>', '<p title="a&#10;b">c<br/></p>'],
    ['an end tag in a cell for what is outside', '<div><table><tr><td>a</div>b</td></tr></table>c<br></div>', 'not repaired'],
    ['a format with an id that goes on', '<p><i id="x">a</p><p>b</i></p>', '<p><i id="x">a</i></p><p><i>b</i></p>'],
    ['a format before a picture', '<p><b>a</p><p><img src="p.png"></b></p>', '<p><b>a</b></p><p><b><img src="p.png"/></b></p>'],
    ['comments', '<p>a<!-- b --><!-- c -- d --><br></p>', '<p>a<!-- b --><br/></p>'],
    ['a block in a paragraph that goes on', '<p>a<div>b</p>c</div>', '<p>a<div>b</div></p>c'],
  ])('%s', (_, before, after) => expect(bodyOf(page(before))).toBe(after))

  it('names of drawings with a prefix keep their letters', () => {
    const drawing = '<svg:svg viewBox="0 0 1 1"><svg:linearGradient id="g"></svg:linearGradient></svg:svg>'
    const source = page(`<p>a<br></p>${drawing}`).replace('<html ', `<html xmlns:svg="${SVG}" `)
    expect(bodyOf(source)).toContain(drawing)
  })

  it('names the root as XHTML, whatever a word processor called it', () => {
    const repaired = repairDocument(page('<p class=x>a').replace('http://www.w3.org/1999/xhtml', 'http://www.w3.org/TR/REC-html40'), 'a.xhtml', false)
    expect(repaired).toContain('<html xmlns="http://www.w3.org/1999/xhtml">')
    expect(repaired).not.toContain('REC-html40')
  })

  it('leaves a page to be rebuilt where a drawing swallows the text', () => {
    expect(repairDocument(page('<div><svg><rect><p>one</p></div><p>two</p>'), 'a.xhtml', false)).toBeUndefined()
    const again = parse(writeEpub(bookToSpec(book({ 'OEBPS/text/a.xhtml': page('<div><svg><rect><p>one</p></div><p>two</p>') }))))
    expect(blocksToText(again.blocks(0))).toBe('one\n\ntwo')
  })

  it('knows an element called constructor', () => {
    expect(bodyOf(page('<p>a <constructor> class</constructor> b<br></p>'))).toContain('class')
  })

  it('leaves a script as HTML reads it', () => {
    expect(bodyOf(page('<p>a<br></p><script>var s = "&lt;b&gt;"; if (1 < 2 && s) x()</script>'))).toContain('var s = "&amp;lt;b&amp;gt;"; if (1 &lt; 2 &amp;&amp; s) x()')
    expect(bodyOf(page('<p>a<br></p><script>if (1 &lt; 2 &amp;&amp; s) x()</script>'))).toContain('if (1 &lt; 2 &amp;&amp; s) x()')
    expect(bodyOf(page('<p>a<br></p><SCRIPT>a("<b>")</SCRIPT>'))).toContain('<script>a("&lt;b')
  })

  it('writes the doctype of the book, its stylesheet, and its new encoding', () => {
    const source = `<?xml-stylesheet href="a.css" type="text/css"?>\n${page('<p>a<br></p>', '<title>T</title><meta http-equiv="Content-Type" content="text/html; charset=windows-1252"/>')}`
    expect(repairDocument(source, 'a.xhtml', true)).toMatch(/^<\?xml version="1.0" encoding="utf-8"\?>\n<\?xml-stylesheet href="a.css" type="text\/css"\?>\n<!DOCTYPE html PUBLIC "-\/\/W3C\/\/DTD XHTML 1.1/)
    const rewrite = (version: string) => parse(writeEpub(bookToSpec(book({ 'OEBPS/text/a.xhtml': source }, (xml) => xml.replace('version="3.0"', `version="${version}"`))))).openTextResource('OEBPS/text/a.xhtml')
    expect(rewrite('2.0')).toContain('XHTML 1.1')
    expect(rewrite('3.0')).toContain('<!DOCTYPE html>')
    expect(rewrite('3.0')).toContain('charset=utf-8')
  })

  it('is not used if the page would not read the same', () => {
    // a paragraph in a button is one block for the parser and two for the repair
    for (const body of ['<p>a<br></p>', '<ul><li>a<ul><li>b</ul>c</ul>', '<b><p>a</b>b</p>', '<table><p>a<tr><td>b</table>']) {
      const repaired = repairDocument(page(body), 'a.xhtml', false)
      if (repaired) expect(parseXhtmlBlocks(repaired)).toEqual(parseXhtmlBlocks(page(body)))
    }
  })
})

describe('what a second review of the repair found', () => {
  const SVG = 'http://www.w3.org/2000/svg'

  it.each([
    ['marks that HTML ends with the paragraph', '<p>x<sup>2</p><p>next</p>', '<p>x<sup>2</sup></p><p>next</p>'],
    ['a span left open', '<p><span class="sc">One</p><p>text</p>', '<p><span class="sc">One</span></p><p>text</p>'],
    ['a format before a stylesheet', '<p><b>a</p><style>p{}</style><p>b</b></p>', '<p><b>a</b></p><style>p{}</style><p><b>b</b></p>'],
    ['text of a drawing in a paragraph', '<p>a<br><svg><foreignObject><p>q</p></foreignObject></svg> z</p>', `<p>a<br/><svg xmlns="${SVG}"><foreignObject><p xmlns="http://www.w3.org/1999/xhtml">q</p></foreignObject></svg> z</p>`],
    ['a formula with another inside', '<p>a<br><math><semantics><mi>x</mi><annotation-xml encoding="MathML-Content"><ci>x</ci></annotation-xml></semantics></math></p>', '<p>a<br/><math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mi>x</mi><annotation-xml encoding="MathML-Content"><ci>x</ci></annotation-xml></semantics></math></p>'],
    ['definitions', '<dl><dt>a<dd>b<dt>c<dd>d</dl>', '<dl><dt>a</dt><dd>b</dd><dt>c</dt><dd>d</dd></dl>'],
    ['choices', '<p><select><option>a<option>b</select></p>', '<p><select><option>a</option><option>b</option></select></p>'],
    ['a template', '<p>x<br><template><p>t</p></template></p>', '<p>x<br/><template><p>t</p></template></p>'],
  ])('%s', (_, before, after) => expect(bodyOf(page(before))).toBe(after))

  it('leaves a page to be rebuilt that hides words in a column group', () => {
    expect(repairDocument(page('<table><colgroup>hidden words<col width="5"></colgroup><tr><td>a<br></td></tr></table>'), 'a.xhtml', false)).toBeUndefined()
    expect(repairDocument(page('<table><colgroup><p>words</p></colgroup><tr><td>a<br></td></tr></table>'), 'a.xhtml', false)).toBeUndefined()
  })

  it('knows a CDATA section with brackets', () => {
    const css = ' a[href] { color: red } b:before { content: "<" } '
    expect(repairDocument(page('<p>a<br></p>', `<title>T</title><style><![CDATA[${css}]]></style>`), 'a.xhtml', false)).toContain('<style> a[href] { color: red } b:before { content: "&lt;" } </style>')
  })

  it('keeps a page as it is where that is asked for, broken or not', () => {
    const source = page('<p>a<br></p>')
    expect(parse(writeEpub(bookToSpec(book({ 'OEBPS/text/a.xhtml': source }), { documents: 'keep' }))).openTextResource('OEBPS/text/a.xhtml')).toBe(source)
  })

  it('takes linear time', () => {
    const name = (i: number) => `q${[...String(i)].map((d) => 'abcdefghij'[Number(d)]).join('')}`
    const range = (n: number) => Array.from({ length: n }, (_, i) => i)
    const start = performance.now()
    parseXhtmlBlocks(page(range(40_000).map((i) => `<${name(i)}> x`).join('')))
    parseXhtmlBlocks(page(`<svg>${'<title>t</title>'.repeat(30_000)}${'<image href="a.png"/>'.repeat(30_000)}</svg>`))
    parseXhtmlBlocks(page(`<svg>${'<image href="a.png"><title>t</title></image>'.repeat(30_000)}</svg>`))
    repairDocument(page(`<p>a<br></p><script>${'<![CDATA['.repeat(40_000)}</script>`), 'a.xhtml', false)
    expect(performance.now() - start).toBeLessThan(10_000)
  }, 20_000)
})

describe('a picture in a drawing', () => {
  const inlines = (body: string): Inline[] => parseXhtmlBlocks(page(body), { baseHref: 'OEBPS/text/a.xhtml' }).flatMap((block) => [...(block.inlines ?? []), ...(block.figure?.images ?? [])])
  const svg = (inner: string, attrs = '') => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"${attrs}>${inner}</svg>`

  it('is a picture like any other', () => {
    expect(inlines(`<div>${svg('<image width="9" height="9" xlink:href="../images/p.png"/>')}</div>`)).toEqual([{ kind: 'image', src: 'OEBPS/images/p.png', alt: '' }])
    expect(inlines(`<figure>${svg('<image href="../images/p.png"></image>')}</figure>`)).toMatchObject([{ src: 'OEBPS/images/p.png' }])
    expect(inlines(`<a href="b.xhtml">${svg('<image href="../images/p.png"/>')}</a>`)).toEqual([{ kind: 'image', src: 'OEBPS/images/p.png', alt: '', href: 'OEBPS/text/b.xhtml' }])
    expect(inlines(svg('<image href="#x"/><image/>'))).toEqual([])
  })

  it('has the title and description of the drawing as its text', () => {
    expect(inlines(svg('<title>Map</title><desc>of the hills</desc><image href="p.png"/>'))).toMatchObject([{ alt: 'Map. of the hills' }])
    expect(inlines(svg('<image href="p.png"><title>Map</title></image><image href="q.png"/>'))).toMatchObject([{ alt: 'Map' }, { alt: '' }])
    expect(inlines(svg('<title>x</title><image href="p.png"/>', ' aria-label="A map"'))).toMatchObject([{ alt: 'A map. x' }])
  })

  it('leaves the words of other drawings where they are', () => {
    expect(blocksToText(parseXhtmlBlocks(page(`<p>a ${svg('<title>Map</title><text>North</text>')} b</p>`)))).toBe('a Map North b')
    expect(blocksToText(parseXhtmlBlocks(page(`<p>a ${svg('<text>North</text><title>Map</title><path/>')} b</p>`)))).toBe('a North Map b')
    // with the space between them
    expect(blocksToText(parseXhtmlBlocks(page(svg('\n<title>Map</title>\n<desc>of hills</desc>\n<g>\n<text>North</text>\n<text>South</text></g>'))))).toBe('Map of hills North South')
    expect(blocksToText(parseXhtmlBlocks(page(`<p>a${svg('<title/> <text>North</text>')}</p>`)))).toBe('a North')
    expect(inlines(svg('\n<title>Map</title>\n<image href="p.png"/>\n'))).toEqual([{ kind: 'image', src: 'OEBPS/text/p.png', alt: 'Map' }])
  })

  it('each has its own words, and those of the drawing are for the first', () => {
    expect(inlines(svg('<image href="a.png"><title>A</title></image><image href="b.png"><title>B</title></image>'))).toMatchObject([{ alt: 'A' }, { alt: 'B' }])
    expect(inlines(svg(`<title>Both</title>${svg('<image href="a.png"/>')}<image href="b.png"/>`))).toMatchObject([{ alt: 'Both' }, { alt: '' }])
  })

  it('loses no word of a drawing', () => {
    expect(inlines(svg('<title>Whole</title><image href="a.png"><title>Own</title></image>'))).toMatchObject([{ alt: 'Whole. Own' }])
    expect(inlines(svg('<title>Fig. 1</title><image href="a.png" aria-label="A"/><text>label</text>'))).toMatchObject([{ alt: 'Fig. 1. A' }, { text: 'label' }])
    expect(inlines(svg('<image href="a.png"><title>The cover</title>'))).toMatchObject([{ alt: 'The cover' }])
    expect(inlines(svg('<image href="a.png" xlink:href="b.png"/>'))).toMatchObject([{ src: 'OEBPS/text/a.png' }])
    for (const hidden of ['symbol', 'pattern', 'mask', 'marker', 'clipPath']) expect(inlines(svg(`<${hidden}><image href="a.png"/></${hidden}><image href="b.png"/>`))).toMatchObject([{ src: 'OEBPS/text/b.png' }])
  })

  it('does not count where the drawing only keeps it', () => {
    expect(inlines(svg('<defs><image href="a.png"/></defs><image href="b.png"/>'))).toMatchObject([{ src: 'OEBPS/text/b.png' }])
  })

  it('does not swallow the page if its words are left open', () => {
    const read = (body: string) => blocksToText(parseXhtmlBlocks(page(body)))
    expect(read('<p>a</p><svg><desc>Cover<image href="c.png"/><p>The rest.</p><p>More.</p>')).toContain('The rest.\n\nMore.')
    expect(read('<p>a</p><svg><title>Map of the hills</title><path d="M0"/>')).toContain('Map of the hills')
    expect(read(svg('<title>Fig. 1</title><foreignObject><p>Hello</p></foreignObject>'))).toBe('Fig. 1\n\nHello')
  })

  it('can be the cover of a book that names none', () => {
    const cover = (body: string) => book({ 'OEBPS/text/a.xhtml': page(body) }).cover()?.href
    expect(cover(svg('<image xlink:href="../images/p.png"/>'))).toBe('OEBPS/images/p.png')
    expect(cover(svg('<image href="../images/p.png" xlink:href="../images/q.png"/>'))).toBe('OEBPS/images/p.png')
    for (const other of ['<image href="#none"/>', '<image href="data:image/png;base64,AAAA"/>', '<defs><image href="../images/q.png"/></defs>', '<mask><image href="../images/q.png"/></mask>']) {
      expect(cover(`${svg(other)}<img src="../images/p.png"/>`)).toBe('OEBPS/images/p.png')
      expect(cover(`${svg(other)}${svg('<image href="../images/p.png"/>')}`)).toBe('OEBPS/images/p.png')
    }
  })
})

describe('paths with backslashes', () => {
  it('lead to the files', () => {
    const windows = book({ 'OEBPS/text/a.xhtml': page('<p>a<img src="..\\images\\p.png"/></p>') }, (xml) => xml.replace('text/a.xhtml', 'text\\a.xhtml'))
    expect(windows.warnings.map(({ message }) => message)).toEqual([expect.stringContaining('names no cover')])
    expect(windows.blocks(0)[0].inlines).toMatchObject([{ text: 'a' }, { src: 'OEBPS/images/p.png' }])
    expect(parse(writeEpub(bookToSpec(windows))).spine[0].href).toBe('OEBPS/text/a.xhtml')
  })

  it('lead to a file whose name has one, where it is encoded', () => {
    const files = { mimetype: 'application/epub+zip', 'META-INF/container.xml': CONTAINER_XML, 'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata/><manifest><item id="a" href="a%5Cb.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>`, 'OEBPS/a\\b.xhtml': page('<p>words</p>') }
    expect(blocksToText(parse(makeZip(files)).blocks(0))).toBe('words')
  })

  it('lead to files whose own names have some', () => {
    const files = { mimetype: 'application/epub+zip', 'META-INF/container.xml': CONTAINER_XML, 'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata/><manifest><item id="a" href="text\\a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>`, 'OEBPS/text\\a.xhtml': page('<p>words</p>') }
    expect(blocksToText(parse(makeZip(files)).blocks(0))).toBe('words')
  })
})
