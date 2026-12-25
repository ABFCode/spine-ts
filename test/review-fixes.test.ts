// Regression tests for the pre-0.5.0-publish review findings.
import { describe, it, expect } from 'vitest'
import { parse, parseXhtmlBlocks, flattenToc } from '../src/index'
import { assignTocIds } from '../src/toc'
import { makeZip, simpleEpub, CHAPTER1 } from './helpers'
import type { TocItem } from '../src/types'

describe('epub:type survives same-tag nested children (finding A)', () => {
  it('keeps footnote context after an inner same-named element closes', () => {
    const chapter = `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>T</title></head>
<body>
  <div epub:type="footnote" id="fn1">
    <div><p>inner part</p></div>
    <p>still the footnote</p>
  </div>
  <p>outside</p>
</body></html>`
    const book = parse(simpleEpub({ 'OEBPS/chapter1.xhtml': chapter }))
    const blocks = book.blocks(0)
    expect(blocks[0].epubType).toBe('footnote') // inner part
    expect(blocks[1].epubType).toBe('footnote') // still the footnote
    expect(blocks[2].epubType).toBeUndefined() // outside
  })

  it('nested epub:type overrides then restores', () => {
    const blocks = parseXhtmlBlocks(`<html><body>
      <div epub:type="endnotes">
        <div epub:type="footnote"><p>a</p></div>
        <p>b</p>
      </div>
    </body></html>`)
    expect(blocks[0].epubType).toBe('footnote')
    expect(blocks[1].epubType).toBe('endnotes')
  })
})

describe('anchor-only <a> does not unbalance links (finding B)', () => {
  it('text after a nested <a name> stays linked', () => {
    const blocks = parseXhtmlBlocks(
      '<html><body><p><a href="x.xhtml">one<a name="m"></a> two</a> plain</p></body></html>',
    )
    const inlines = blocks[0].inlines!
    const linked = inlines.filter((i) => i.kind === 'link').map((i) => i.text)
    // adjacent same-attribution link runs merge in the canonical model
    expect(linked.join('')).toContain('one')
    expect(linked.join('')).toContain('two')
    const plain = inlines.find((i) => i.text?.includes('plain'))!
    expect(plain.kind).toBe('text')
  })

  it('<a name> alone produces plain text, not a link', () => {
    const blocks = parseXhtmlBlocks('<html><body><p><a name="m">plain</a></p></body></html>')
    expect(blocks[0].inlines![0].kind).toBe('text')
    expect(blocks[0].anchors).toContain('m')
  })
})

describe('multi-rootfile recovery warnings surface (finding C)', () => {
  it('warns about the selected OPF needing recovery', () => {
    const containerTwo = `<?xml version="1.0"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
  <rootfiles>
    <rootfile full-path="a.opf" media-type="application/oebps-package+xml"/>
    <rootfile full-path="b.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
    const opf = (title: string) => `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0">
  <metadata><dc:title>${title}</dc:title></metadata>
  <manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="c1"/></spine>
</package>`
    const book = parse(
      makeZip({
        'META-INF/container.xml': containerTwo,
        'a.opf': opf('Tiny & Broken'), // raw ampersand -> recovery
        'b.opf': '<package><metadata><dc:title>Empty</dc:title></metadata></package>',
        'ch1.xhtml': CHAPTER1,
      }),
    )
    expect(book.metadata.title).toBe('Tiny & Broken')
    expect(book.warnings.some((w) => w.code === 'opf' && w.message.includes('recovered'))).toBe(true)
  })
})

describe('TOC ids unique beyond 26 siblings (finding D)', () => {
  it('assigns distinct ids to identical items at indexes 0 and 26', () => {
    const items: TocItem[] = Array.from({ length: 30 }, () => ({
      id: '',
      label: '* * *',
      href: 'same.xhtml',
      children: [],
    }))
    assignTocIds(items, [])
    const ids = new Set(flattenToc(items).map((t) => t.id))
    expect(ids.size).toBe(30)
  })
})
