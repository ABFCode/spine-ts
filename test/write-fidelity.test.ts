// Independent attachment-graph regressions for parse -> bookToSpec -> write.
// Source EPUBs here are hand-authored, never produced by the writer under test.
import { describe, expect, it } from 'vitest'
import { bookToSpec, writeEpub } from '../src/write/index'
import { parse } from '../src/book'
import { CONTAINER_XML, encryptionXml, makeZip } from './helpers'

const OPF = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid" prefix="test: https://example.com/vocab#" xml:lang="ko" dir="rtl">
  <metadata>
    <dc:identifier id="uid">fidelity-test</dc:identifier>
    <dc:title>Relationship graph</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-07-16T00:00:00Z</meta>
    <meta property="test:edition">audit</meta>
  </metadata>
  <manifest>
    <item id="chapter" href="text/chapter.xhtml" media-type="application/xhtml+xml" properties="scripted svg mathml" media-overlay="overlay"/>
    <item id="css" href="styles/book.css" media-type="text/css"/>
    <item id="diagram" href="images/diagram.svg" media-type="image/svg+xml" fallback="diagram-png"/>
    <item id="diagram-png" href="images/diagram.png" media-type="image/png"/>
    <item id="overlay" href="media/chapter.smil" media-type="application/smil+xml"/>
    <item id="nonspine" href="text/notes.xhtml" media-type="application/xhtml+xml"/>
    <item id="font" href="fonts/book.otf" media-type="font/otf"/>
  </manifest>
  <spine>
    <itemref idref="chapter" properties="page-spread-right rendition:layout-pre-paginated"/>
  </spine>
</package>`

const XHTML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="ko" dir="rtl" epub:prefix="z: https://example.com/z#">
<head>
  <title>관계</title>
  <meta name="viewport" content="width=device-width, initial-scale=1"/>
  <style type="text/css" media="screen">.lead { text-indent: 1em }</style>
  <link rel="alternate stylesheet" href="../styles/book.css"/>
</head>
<body><p class="lead" lang="ko" dir="rtl">본문</p></body>
</html>`

function sourceBook(extras: Record<string, string | Uint8Array> = {}) {
  const encryption = encryptionXml([
    {
      uri: 'OEBPS/fonts/book.otf',
      algorithm: 'http://www.idpf.org/2008/embedding',
    },
  ])
  return parse(
    makeZip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': CONTAINER_XML,
      'OEBPS/content.opf': OPF,
      'OEBPS/text/chapter.xhtml': XHTML,
      'OEBPS/styles/book.css': '.lead { line-height: 1.6 }',
      'OEBPS/images/diagram.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
      'OEBPS/images/diagram.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      'OEBPS/media/chapter.smil': '<smil xmlns="http://www.w3.org/ns/SMIL"/>',
      'OEBPS/text/notes.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>note</p></body></html>',
      'OEBPS/fonts/book.otf': new Uint8Array([9, 8, 7, 6]),
      'META-INF/encryption.xml': encryption,
      'META-INF/com.apple.ibooks.display-options.xml': '<display_options/>',
      ...extras,
    }),
  )
}

describe('bookToSpec relationship fidelity', () => {
  it('preserves document, manifest, and spine attachment metadata', () => {
    const spec = bookToSpec(sourceBook())
    const chapter = spec.chapters[0]
    expect(chapter).toMatchObject({
      href: 'OEBPS/text/chapter.xhtml',
      language: 'ko',
      dir: 'rtl',
      epubPrefix: 'z: https://example.com/z#',
      cssHrefs: ['OEBPS/styles/book.css'],
      viewport: 'width=device-width, initial-scale=1',
      inlineStyles: [
        { css: '.lead { text-indent: 1em }', media: 'screen', type: 'text/css' },
      ],
      manifestProperties: ['scripted', 'svg', 'mathml'],
      spineProperties: ['page-spread-right', 'rendition:layout-pre-paginated'],
      mediaOverlayHref: 'OEBPS/media/chapter.smil',
    })
    expect(spec.packagePrefix).toBe('test: https://example.com/vocab#')
    expect(spec.packageLanguage).toBe('ko')
    expect(spec.packageDir).toBe('rtl')
    expect(spec.encryptionXml).toBeDefined()
    expect(spec.containerEntries).toEqual([
      expect.objectContaining({ href: 'META-INF/com.apple.ibooks.display-options.xml' }),
    ])
    expect(chapter.content).toEqual({ xhtml: XHTML })
    expect(spec.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          href: 'OEBPS/images/diagram.svg',
          fallbackHref: 'OEBPS/images/diagram.png',
        }),
        expect.objectContaining({ href: 'OEBPS/text/notes.xhtml' }),
      ]),
    )
    const rewritten = parse(writeEpub(spec))
    const spine = rewritten.spine[0]
    expect(spine.properties).toEqual([
      'page-spread-right',
      'rendition:layout-pre-paginated',
    ])
    expect(rewritten.manifest.get(spine.idRef)?.properties).toEqual(['scripted', 'svg', 'mathml'])
    expect(rewritten.manifest.get(spine.idRef)?.mediaOverlayId).toBeTruthy()
    const overlay = rewritten.manifest.get(rewritten.manifest.get(spine.idRef)!.mediaOverlayId!)
    expect(overlay?.path).toBe('OEBPS/media/chapter.smil')
    const diagram = [...rewritten.manifest.values()].find(
      (item) => item.path === 'OEBPS/images/diagram.svg',
    )!
    expect(rewritten.manifest.get(diagram.fallbackId!)?.path).toBe('OEBPS/images/diagram.png')
    expect(
      [...rewritten.manifest.values()].some((item) => item.path === 'OEBPS/text/notes.xhtml'),
    ).toBe(true)
    expect(rewritten.packagePrefix).toBe('test: https://example.com/vocab#')
    expect(rewritten.packageLanguage).toBe('ko')
    expect(rewritten.packageDir).toBe('rtl')
    expect(rewritten.openTextResource('META-INF/encryption.xml')).toContain(
      'http://www.idpf.org/2008/embedding',
    )
    expect([...rewritten.openResource('OEBPS/fonts/book.otf')!]).toEqual([9, 8, 7, 6])
    expect(rewritten.openTextResource('META-INF/com.apple.ibooks.display-options.xml')).toBe(
      '<display_options/>',
    )
    expect(rewritten.openTextResource(spine.href)).toContain(
      '<meta name="viewport" content="width=device-width, initial-scale=1"/>',
    )
    expect(rewritten.openTextResource(spine.href)).toContain(
      '<link rel="alternate stylesheet" href="../styles/book.css"/>',
    )
    expect(rewritten.openTextResource(spine.href)).toContain(
      '<style type="text/css" media="screen">.lead { text-indent: 1em }</style>',
    )
  })

  it('makes semantic Block normalization explicit and retains supported CSS attributes', () => {
    const book = sourceBook()
    const warnings: string[] = []
    const spec = bookToSpec(book, {
      preserveDocumentXhtml: false,
      onWarning: (warning) => warnings.push(warning.message),
    })
    const content = spec.chapters[0].content
    expect(Array.isArray(content)).toBe(true)
    expect(Array.isArray(content) && content[0]?.attrs).toEqual({
      class: 'lead',
      lang: 'ko',
      dir: 'rtl',
    })
    expect(spec.chapters[0].cssHrefs).toEqual(['OEBPS/styles/book.css'])
    expect(spec.chapters[0].inlineStyles).toEqual([
      { css: '.lead { text-indent: 1em }', media: 'screen', type: 'text/css' },
    ])
    expect(spec.chapters[0].manifestProperties).toEqual([])
    expect(warnings).toEqual([
      expect.stringContaining('semantic normalization drops unmodeled document features'),
    ])
    expect(book.warnings.at(-1)?.path).toBe('OEBPS/text/chapter.xhtml')
  })

  it('drops invalidated signature/hash files loudly instead of copying stale claims', () => {
    const warnings: string[] = []
    const spec = bookToSpec(
      sourceBook({
        'META-INF/signatures.xml': '<signatures/>',
        'META-INF/manifest.xml': '<manifest/>',
      }),
      {
        preserveDocumentXhtml: true,
        onWarning: (warning) => warnings.push(warning.path),
      },
    )
    expect(warnings).toEqual(['META-INF/signatures.xml', 'META-INF/manifest.xml'])
    expect(spec.containerEntries?.map((item) => item.href)).not.toContain(
      'META-INF/signatures.xml',
    )
  })

  it('rejects unsafe container paths and non-manifest relationship targets', () => {
    const unsafePath = bookToSpec(sourceBook(), { preserveDocumentXhtml: true })
    unsafePath.containerEntries = [
      { href: 'META-INF/../content.opf', bytes: new Uint8Array([1]) },
    ]
    expect(() => writeEpub(unsafePath)).toThrow(/clean archive path/)

    const invalidRelationship = bookToSpec(sourceBook(), {
      preserveDocumentXhtml: true,
    })
    invalidRelationship.chapters[0].fallbackHref =
      'META-INF/com.apple.ibooks.display-options.xml'
    expect(() => writeEpub(invalidRelationship)).toThrow(
      /fallback target .* is not among chapters or resources/,
    )
  })

  it('retains external stylesheets without requiring an archive resource', () => {
    const source = XHTML.replace(
      '</head>',
      '<link rel="stylesheet" href="https://example.com/theme.css"/></head>',
    )
    const book = parse(
      makeZip({
        mimetype: 'application/epub+zip',
        'META-INF/container.xml': CONTAINER_XML,
        'OEBPS/content.opf': OPF,
        'OEBPS/text/chapter.xhtml': source,
        'OEBPS/styles/book.css': '.lead {}',
        'OEBPS/images/diagram.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
        'OEBPS/images/diagram.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
        'OEBPS/media/chapter.smil': '<smil xmlns="http://www.w3.org/ns/SMIL"/>',
        'OEBPS/text/notes.xhtml': '<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>',
        'OEBPS/fonts/book.otf': new Uint8Array([9, 8, 7, 6]),
        'META-INF/encryption.xml': encryptionXml([
          {
            uri: 'OEBPS/fonts/book.otf',
            algorithm: 'http://www.idpf.org/2008/embedding',
          },
        ]),
      }),
    )
    const spec = bookToSpec(book)
    expect(spec.chapters[0].cssHrefs).toEqual([
      'OEBPS/styles/book.css',
      'https://example.com/theme.css',
    ])
    expect(() => writeEpub(spec)).not.toThrow()
  })
})
