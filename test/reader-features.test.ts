import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse, parseXhtmlBlocks, VERSION } from '../src/index'
import { decodeText } from '../src/container'
import { makeZip, simpleEpub, CHAPTER1 } from './helpers'

describe('VERSION export', () => {
  it('matches package.json (bump src/version.ts with every release)', () => {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'))
    expect(VERSION).toBe(pkg.version)
  })
})

describe('archive-relative resolution of srcs and hrefs', () => {
  const CHAPTER_WITH_REFS = `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title></head>
<body>
  <p><img src="../images/map.png" alt="map"/></p>
  <p><a href="ch2.xhtml#s2">next</a> <a href="#local">here</a>
     <a href="https://example.test/x">out</a></p>
</body></html>`

  const book = () =>
    parse(
      makeZip({
        'META-INF/container.xml': `<?xml version="1.0"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
        'OEBPS/content.opf': `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0">
  <metadata><dc:title>Refs</dc:title></metadata>
  <manifest>
    <item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="img" href="images/map.png" media-type="image/png"/>
  </manifest>
  <spine><itemref idref="c1"/></spine>
</package>`,
        'OEBPS/text/ch1.xhtml': CHAPTER_WITH_REFS,
        'OEBPS/images/map.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      }),
    )

  it('resolves image src so openResource just works', () => {
    const b = book()
    const img = b.blocks(0)[0].inlines![0]
    expect(img.src).toBe('OEBPS/images/map.png')
    expect(b.openResource(img.src!)).toBeDefined()
  })

  it('resolves relative and fragment-only link hrefs; leaves external alone', () => {
    const links = book()
      .blocks(0)[1]
      .inlines!.filter((i) => i.kind === 'link')
    expect(links[0].href).toBe('OEBPS/text/ch2.xhtml#s2')
    expect(links[1].href).toBe('OEBPS/text/ch1.xhtml#local')
    expect(links[2].href).toBe('https://example.test/x')
  })

  it('leaves refs raw when parsing standalone without baseHref', () => {
    const blocks = parseXhtmlBlocks('<html><body><p><img src="../images/x.png"/></p></body></html>')
    expect(blocks[0].inlines![0].src).toBe('../images/x.png')
  })
})

describe('page-progression-direction', () => {
  const opfWithDir = (dir: string) => `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0">
  <metadata><dc:title>Dir</dc:title></metadata>
  <manifest><item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine page-progression-direction="${dir}"><itemref idref="c1"/></spine>
</package>`

  it('surfaces rtl', () => {
    const b = parse(simpleEpub({ 'OEBPS/content.opf': opfWithDir('rtl') }))
    expect(b.pageProgression).toBe('rtl')
  })

  it('defaults when absent or invalid', () => {
    expect(parse(simpleEpub()).pageProgression).toBe('default')
    const b = parse(simpleEpub({ 'OEBPS/content.opf': opfWithDir('sideways') }))
    expect(b.pageProgression).toBe('default')
  })
})

describe('epub:type passthrough', () => {
  it('marks noteref links and footnote blocks', () => {
    const chapter = `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>T</title></head>
<body>
  <p>Some text<a epub:type="noteref" href="#fn1">1</a> continues.</p>
  <aside epub:type="footnote" id="fn1">
    <p>The footnote body.</p>
  </aside>
</body></html>`
    const book = parse(simpleEpub({ 'OEBPS/chapter1.xhtml': chapter }))
    const blocks = book.blocks(0)
    const noteref = blocks[0].inlines!.find((i) => i.kind === 'link')!
    expect(noteref.epubType).toBe('noteref')
    expect(noteref.href).toBe('OEBPS/chapter1.xhtml#fn1')
    const footnote = blocks.find((b) => b.epubType === 'footnote')!
    expect(footnote).toBeDefined()
    expect(footnote.anchors).toContain('fn1')
    expect(footnote.inlines![0].text).toBe('The footnote body.')
  })

  it('does not leak epub:type past the closing element', () => {
    const chapter = `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>T</title></head>
<body>
  <aside epub:type="footnote"><p>note</p></aside>
  <p>plain paragraph</p>
</body></html>`
    const book = parse(simpleEpub({ 'OEBPS/chapter1.xhtml': chapter }))
    const blocks = book.blocks(0)
    expect(blocks[0].epubType).toBe('footnote')
    expect(blocks[1].epubType).toBeUndefined()
  })
})

describe('decodeText without TextDecoder dependency', () => {
  it('decodes UTF-16LE/BE including non-Latin text', () => {
    const s = 'Hé😀ll—o'
    const le = Buffer.from(s, 'utf16le')
    expect(decodeText(new Uint8Array([0xff, 0xfe, ...le]))).toBe(s)
    const be = new Uint8Array(le.length)
    for (let i = 0; i < le.length; i += 2) {
      be[i] = le[i + 1]
      be[i + 1] = le[i]
    }
    expect(decodeText(new Uint8Array([0xfe, 0xff, ...be]))).toBe(s)
  })
})
