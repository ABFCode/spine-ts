import { describe, it, expect } from 'vitest'
import { parse, parseXhtmlBlocks } from '../src/index'
import { parseOpf } from '../src/opf'
import { simpleEpub } from './helpers'

describe('metadata.properties bag', () => {
  const OPF = `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0">
  <metadata>
    <dc:title>Fixed Layout Comic</dc:title>
    <meta property="rendition:layout">pre-paginated</meta>
    <meta property="rendition:orientation">landscape</meta>
    <meta property="schema:accessibilityFeature">alternativeText</meta>
    <meta property="schema:accessibilityFeature">structuralNavigation</meta>
    <meta property="dcterms:modified">2021-01-01T00:00:00Z</meta>
  </metadata>
  <manifest><item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="c1"/></spine>
</package>`

  it('captures rendition and accessibility properties', () => {
    const data = parseOpf(OPF)!
    expect(data.metadata.properties['rendition:layout']).toEqual(['pre-paginated'])
    expect(data.metadata.properties['rendition:orientation']).toEqual(['landscape'])
    expect(data.metadata.properties['schema:accessibilityFeature']).toEqual([
      'alternativeText',
      'structuralNavigation',
    ])
  })

  it('does not duplicate properties that map to dedicated fields', () => {
    const data = parseOpf(OPF)!
    expect(data.metadata.modified).toBe('2021-01-01T00:00:00Z')
    expect(data.metadata.properties['dcterms:modified']).toBeUndefined()
  })
})

describe('calibre series fallback', () => {
  const opfWith = (metas: string) => `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="2.0">
  <metadata>
    <dc:title>Series Book</dc:title>
    ${metas}
  </metadata>
  <manifest><item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="c1"/></spine>
</package>`

  it('reads calibre:series and calibre:series_index', () => {
    const book = parse(
      simpleEpub({
        'OEBPS/content.opf': opfWith(
          '<meta name="calibre:series" content="The Great Saga"/><meta name="calibre:series_index" content="4"/>',
        ),
      }),
    )
    expect(book.metadata.series).toBe('The Great Saga')
    expect(book.metadata.seriesIndex).toBe('4')
  })

  it('EPUB3 belongs-to-collection wins over calibre metadata', () => {
    const book = parse(
      simpleEpub({
        'OEBPS/content.opf': opfWith(
          '<meta property="belongs-to-collection" id="c">Real Series</meta>' +
            '<meta refines="#c" property="collection-type">series</meta>' +
            '<meta name="calibre:series" content="Calibre Series"/>',
        ),
      }),
    )
    expect(book.metadata.series).toBe('Real Series')
  })
})

describe('blockAttributes opt-in', () => {
  const CHAPTER = `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title></head>
<body>
  <p class="verse indented" lang="fr" dir="rtl">Un texte.</p>
  <h2 class="chapter-title">Heading</h2>
  <p>bare paragraph</p>
</body></html>`

  it('is off by default', () => {
    const book = parse(simpleEpub({ 'OEBPS/chapter1.xhtml': CHAPTER }))
    expect(book.blocks(0)[0].attrs).toBeUndefined()
  })

  it('captures class/lang/dir when enabled', () => {
    const book = parse(simpleEpub({ 'OEBPS/chapter1.xhtml': CHAPTER }), { blockAttributes: true })
    const blocks = book.blocks(0)
    expect(blocks[0].attrs).toEqual({ class: 'verse indented', lang: 'fr', dir: 'rtl' })
    expect(blocks[1].attrs).toEqual({ class: 'chapter-title' })
    expect(blocks[2].attrs).toBeUndefined()
  })

  it('reads xml:lang when lang is absent', () => {
    const blocks = parseXhtmlBlocks(
      '<html><body><p xml:lang="de">Text</p></body></html>',
      { blockAttributes: true },
    )
    expect(blocks[0].attrs).toEqual({ lang: 'de' })
  })
})
