import { describe, it, expect } from 'vitest'
import { parseOpf, resolveCover } from '../src/opf'

const OPF3 = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid">
  <metadata>
    <dc:title id="t1">Main Title</dc:title>
    <dc:title id="t2">Subtitle Here</dc:title>
    <dc:creator id="cre">Jane Author</dc:creator>
    <dc:identifier id="uid">urn:isbn:9780000000001</dc:identifier>
    <dc:language>en-US</dc:language>
    <dc:publisher>Test House</dc:publisher>
    <dc:date>2020-01-02</dc:date>
    <meta refines="#t2" property="title-type">subtitle</meta>
    <meta refines="#cre" property="role" scheme="marc:relators">aut</meta>
    <meta refines="#cre" property="file-as">Author, Jane</meta>
    <meta refines="#cre" property="display-seq">1</meta>
    <meta refines="#uid" property="identifier-type" scheme="onix:codelist5">15</meta>
    <meta property="dcterms:modified">2021-05-06T07:08:09Z</meta>
    <meta property="belongs-to-collection" id="col">Great Series</meta>
    <meta refines="#col" property="collection-type">series</meta>
    <meta refines="#col" property="group-position">3</meta>
  </metadata>
  <manifest>
    <item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml" properties="scripted svg"/>
    <item id="cov" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>
  </manifest>
  <spine>
    <itemref idref="c1"/>
    <itemref idref="c2" linear="no" properties="page-spread-right"/>
  </spine>
</package>`

describe('parseOpf (EPUB3)', () => {
  const data = parseOpf(OPF3)!

  it('parses core metadata', () => {
    expect(data).not.toBeNull()
    expect(data.version).toBe('3.0')
    expect(data.metadata.title).toBe('Main Title')
    expect(data.metadata.authors).toEqual(['Jane Author'])
    expect(data.metadata.language).toBe('en-US')
    expect(data.metadata.publisher).toBe('Test House')
    expect(data.metadata.date).toBe('2020-01-02')
    expect(data.metadata.modified).toBe('2021-05-06T07:08:09Z')
  })

  it('applies refinements', () => {
    const subtitle = data.metadata.titles.find((t) => t.id === 't2')!
    expect(subtitle.type).toBe('subtitle')
    const creator = data.metadata.creators[0]
    expect(creator.fileAs).toBe('Author, Jane')
    expect(creator.role).toBe('aut')
    expect(creator.displaySeq).toBe(1)
    expect(data.metadata.identifiers[0].scheme).toBe('15')
  })

  it('resolves series from belongs-to-collection', () => {
    expect(data.metadata.series?.name).toBe('Great Series')
    expect(data.metadata.series?.index).toBe('3')
    expect(data.metadata.collections[0].type).toBe('series')
  })

  it('parses manifest properties and spine linear', () => {
    expect(data.manifest.get('c2')!.properties).toEqual(['scripted', 'svg'])
    expect(data.spine[0].linear).toBe(true)
    expect(data.spine[1].linear).toBe(false)
    expect(data.spine[1].properties).toEqual(['page-spread-right'])
  })

  it('finds the cover via cover-image property', () => {
    for (const item of data.manifest.values()) item.href = item.rawHref
    expect(resolveCover(data.manifest, data.coverId)).toBe('cover.jpg')
  })
})

const OPF2 = `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="2.0" unique-identifier="uid">
  <metadata>
    <dc:title>Old Style</dc:title>
    <dc:creator opf:role="aut" opf:file-as="Writer, A." xmlns:opf="http://www.idpf.org/2007/opf">A. Writer</dc:creator>
    <dc:identifier id="uid" opf:scheme="ISBN" xmlns:opf="http://www.idpf.org/2007/opf">9780000000002</dc:identifier>
    <dc:language>de</dc:language>
    <meta name="cover" content="cov"/>
  </metadata>
  <manifest>
    <item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="cov" href="images/cover.png" media-type="image/png"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="c1"/>
  </spine>
</package>`

describe('parseOpf (EPUB2)', () => {
  const data = parseOpf(OPF2)!

  it('parses EPUB2 attribute-style metadata', () => {
    expect(data.metadata.title).toBe('Old Style')
    expect(data.metadata.creators[0].role).toBe('aut')
    expect(data.metadata.creators[0].fileAs).toBe('Writer, A.')
    expect(data.metadata.identifiers[0].scheme).toBe('ISBN')
  })

  it('finds the cover via meta name=cover', () => {
    expect(data.coverId).toBe('cov')
    for (const item of data.manifest.values()) item.href = item.rawHref
    expect(resolveCover(data.manifest, data.coverId)).toBe('images/cover.png')
  })

  it('records the NCX reference', () => {
    expect(data.spineToc).toBe('ncx')
  })
})

describe('parseOpf failure modes', () => {
  it('recovers structurally broken XML with a warning', () => {
    let warned = ''
    const data = parseOpf('<package><metadata><dc:title>Broken', (_c, m) => {
      warned = m
    })
    expect(data).not.toBeNull()
    expect(data!.metadata.title).toBe('Broken')
    expect(warned).toContain('recovered')
  })

  it('returns null when there is no XML at all', () => {
    expect(parseOpf('')).toBeNull()
    expect(parseOpf('just some text')).toBeNull()
  })

  it('recovers from raw ampersands and reports it', () => {
    let warned = ''
    const data = parseOpf(OPF2.replace('Old Style', 'Cakes & Ale'), (_c, m) => {
      warned = m
    })!
    expect(data.metadata.title).toBe('Cakes & Ale')
    expect(warned).toContain('recovered')
  })
})
