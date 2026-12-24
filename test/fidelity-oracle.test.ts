// The relationship oracle is intentionally independent of Spine. These
// fixtures are authored as raw ZIP/XML and negative controls mutate the raw
// source directly, proving the oracle turns red for each class of loss.
import { describe, expect, it } from 'vitest'
import { parse } from '../src/book'
import { bookToSpec, writeEpub } from '../src/write'
import {
  compareEpubFidelity,
  fingerprintEpub,
  formatFidelityDiff,
} from '../scripts/epub-fingerprint.mjs'
import { CONTAINER_XML, encryptionXml, makeZip } from './helpers'

const OPF = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid" prefix="audit: https://example.test/audit#" xml:lang="ko" dir="rtl">
  <metadata>
    <dc:identifier id="uid">fidelity-oracle</dc:identifier>
    <dc:title>Fidelity oracle</dc:title>
    <dc:language>ko</dc:language>
    <meta property="dcterms:modified">2026-07-16T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="chapter" href="text/chapter.xhtml" media-type="application/xhtml+xml" properties="rendition:layout-pre-paginated" media-overlay="overlay"/>
    <item id="css" href="styles/book.css" media-type="text/css"/>
    <item id="cover" href="images/cover.png" media-type="image/png" fallback="fallback"/>
    <item id="fallback" href="images/cover.jpg" media-type="image/jpeg"/>
    <item id="overlay" href="media/chapter.smil" media-type="application/smil+xml"/>
    <item id="font" href="fonts/book.otf" media-type="font/otf"/>
  </manifest>
  <spine><itemref idref="chapter" properties="page-spread-right"/></spine>
</package>`

const XHTML = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="ko" dir="rtl" data-publisher="fixture">
<head data-head="preserved">
  <title>독립 오라클</title>
  <meta name="generator" content="independent fixture" id="generator-meta"/>
  <meta name="viewport" content="width=device-width"/>
  <style id="inline-theme" media="screen">.lead { font-weight: 700 }</style>
  <link id="cover-icon" rel="icon" type="image/png" href="../images/cover.png"/>
  <link rel="alternate stylesheet" media="screen" title="Night" href="../styles/book.css"/>
</head>
<body class="reader-theme"><p id="lead" class="lead"><a id="page-1" href="#page-1"></a><a href="#note">본문</a><a href="#tail">끝</a></p><p id="note">주</p><a id="tail"/></body>
</html>`

function source(overrides: Record<string, string | Uint8Array> = {}) {
  return makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'META-INF/encryption.xml': encryptionXml([
      { uri: 'OEBPS/fonts/book.otf', algorithm: 'http://www.idpf.org/2008/embedding' },
    ]),
    'META-INF/com.apple.ibooks.display-options.xml': '<display_options/>',
    'OEBPS/content.opf': OPF,
    'OEBPS/text/chapter.xhtml': XHTML,
    'OEBPS/styles/book.css': '.lead { color: rgb(12, 34, 56) }',
    'OEBPS/images/cover.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    'OEBPS/images/cover.jpg': new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    'OEBPS/media/chapter.smil': '<smil xmlns="http://www.w3.org/ns/SMIL"/>',
    'OEBPS/fonts/book.otf': new Uint8Array([1, 2, 3, 4]),
    ...overrides,
  })
}

function diffCodes(before: Uint8Array, after: Uint8Array) {
  return compareEpubFidelity(fingerprintEpub(before), fingerprintEpub(after)).map(
    (diff) => diff.code,
  )
}

describe('independent EPUB fidelity oracle', () => {
  it('accepts the rebuilding parse -> bookToSpec -> write pipeline', () => {
    const input = source()
    const book = parse(input)
    const spec = bookToSpec(book, { preserveDocumentXhtml: false })

    // Every head/body feature in this fixture has an explicit normalized
    // representation; raw passthrough is not hiding a missing mapping.
    expect(Array.isArray(spec.chapters[0].content)).toBe(true)
    const output = writeEpub(spec)
    const diffs = compareEpubFidelity(fingerprintEpub(input), fingerprintEpub(output))
    expect(diffs.map(formatFidelityDiff)).toEqual([])
  })

  it('knows a file by its name however an href spells it', () => {
    const book = (href: string, bytes: number[]) =>
      source({
        'OEBPS/content.opf': OPF.replace('</manifest>', `<item id="x" href="${href}" media-type="image/png"/></manifest>`),
        'OEBPS/a b%é.png': new Uint8Array(bytes),
      })
    expect(diffCodes(book('a b%25é.png', [1]), book('a%20b%25%C3%A9.png', [1]))).toEqual([])
    expect(diffCodes(book('a%20b%25é.png', [1]), book('a%20b%25é.png', [2]))).toContain('resource.bytes')
  })

  it('detects a removed document link', () => {
    const mutated = source({
      'OEBPS/text/chapter.xhtml': XHTML.replace(
        '<link rel="alternate stylesheet" media="screen" title="Night" href="../styles/book.css"/>',
        '',
      ),
    })
    expect(diffCodes(source(), mutated)).toContain('document.link')
  })

  it('detects removed head metadata and body attributes', () => {
    const mutated = source({
      'OEBPS/text/chapter.xhtml': XHTML
        .replace('  <meta name="generator" content="independent fixture" id="generator-meta"/>\n', '')
        .replace(' class="reader-theme"', ''),
    })
    const codes = diffCodes(source(), mutated)
    expect(codes).toContain('document.meta')
    expect(codes).toContain('document.bodyAttribute')
  })

  it('detects document title, root, and head attribute loss', () => {
    const mutated = source({
      'OEBPS/text/chapter.xhtml': XHTML
        .replace('<title>독립 오라클</title>', '<title>Changed</title>')
        .replace(' data-publisher="fixture"', '')
        .replace(' data-head="preserved"', ''),
    })
    const codes = diffCodes(source(), mutated)
    expect(codes).toContain('document.title')
    expect(codes).toContain('document.rootAttribute')
    expect(codes).toContain('document.headAttribute')
  })

  it('detects package version and unrefined metadata-property loss', () => {
    const mutatedOpf = OPF
      .replace('version="3.0"', 'version="2.0"')
      .replace('    <meta property="dcterms:modified">2026-07-16T00:00:00Z</meta>\n', '')
    const codes = diffCodes(source(), source({ 'OEBPS/content.opf': mutatedOpf }))
    expect(codes).toContain('package.version')
    expect(codes).toContain('package.metadataProperty')
  })

  it('detects removed OPF fallback and spine relationships', () => {
    const mutatedOpf = OPF
      .replace(' fallback="fallback"', '')
      .replace(' properties="page-spread-right"', '')
    const codes = diffCodes(source(), source({ 'OEBPS/content.opf': mutatedOpf }))
    expect(codes).toContain('manifest.fallback')
    expect(codes).toContain('spine')
  })

  it('detects changed resource bytes and encryption relationships', () => {
    const mutated = source({
      'OEBPS/styles/book.css': '.lead { color: red }',
      'META-INF/encryption.xml': encryptionXml([]),
    })
    const codes = diffCodes(source(), mutated)
    expect(codes).toContain('resource.bytes')
    expect(codes).toContain('encryption.relationship')
  })

  it('detects a lost trailing anchor target', () => {
    const mutated = source({
      'OEBPS/text/chapter.xhtml': XHTML.replace('<a id="tail"/>', ''),
    })
    expect(diffCodes(source(), mutated)).toContain('document.id')
  })
})
