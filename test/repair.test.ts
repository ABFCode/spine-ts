// Broken pages are put right without losing what blocks cannot hold; and what the
// sweep over 4,000 more books found.
import { describe, expect, it } from 'vitest'
import { blocksToText, parse, parseXhtmlBlocks, type Inline } from '../src'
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
    expect(repairDocument(page('<p>a<br></p>', '<title>T</title><style>/*<![CDATA[*/ a > b {} /*]]>*/</style>'), 'a.xhtml', false)).toContain('<style>/**/ a &gt; b {} /**/</style>')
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
    expect(warnings).toEqual([])
    const again = parse(writeEpub(spec))
    expect(again.openTextResource('OEBPS/text/a.xhtml')).toContain('<p>a<br/><img src="../images/p.png" width="5"/></p><math><mi>x</mi></math>')
    expect(again.manifest.get(again.spine[0].idRef)?.properties).toContain('mathml')
  })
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
    expect(inlines(svg('<title>x</title><image href="p.png"/>', ' aria-label="A map"'))).toMatchObject([{ alt: 'A map' }])
  })

  it('leaves the words of other drawings where they are', () => {
    expect(blocksToText(parseXhtmlBlocks(page(`<p>a ${svg('<title>Map</title><text>North</text>')} b</p>`)))).toBe('a MapNorth b')
    expect(blocksToText(parseXhtmlBlocks(page(`<p>a ${svg('<text>North</text><title>Map</title><path/>')} b</p>`)))).toBe('a NorthMap b')
  })

  it('can be the cover of a book that names none', () => {
    expect(book({ 'OEBPS/text/a.xhtml': page(svg('<image xlink:href="../images/p.png"/>')) }).cover()?.href).toBe('OEBPS/images/p.png')
  })
})

describe('paths with backslashes', () => {
  it('lead to the files', () => {
    const windows = book({ 'OEBPS/text/a.xhtml': page('<p>a<img src="..\\images\\p.png"/></p>') }, (xml) => xml.replace('text/a.xhtml', 'text\\a.xhtml'))
    expect(windows.warnings).toEqual([])
    expect(windows.blocks(0)[0].inlines).toMatchObject([{ text: 'a' }, { src: 'OEBPS/images/p.png' }])
    expect(parse(writeEpub(bookToSpec(windows))).spine[0].href).toBe('OEBPS/text/a.xhtml')
  })
})
