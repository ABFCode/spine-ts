// What a written EPUB must hold. The files that are compared whole were written by hand,
// from EPUB 3.3, OPF 2.0.1, the NCX of EPUB2, and XHTML 1.1; EPUBCheck finds nothing in them.
import { unzipSync, strFromU8, strToU8 } from 'fflate'
import { describe, expect, it } from 'vitest'
import { isSpineError, parse } from './engine'
import type { Block, Inline, Table, TableCell, Warning } from '../src/types'
import { blocksToXhtml, bookToSpec, writeEpub, type ChapterSpec, type EpubSpec, type WriteMetadata, type WriteOptions } from '../src/write'
import { withHtml5Doctype } from '../src/write/documentMetadata'
import { textToParagraphBlocks } from '../src/write/xhtmlWriter'
import { isWellFormed } from '../src/write/wellFormed'
import { collectWarnings, encryptionXml, simpleEpub, simpleOpf } from './helpers'

const PNG = strToU8('\x89PNG\r\n\x1a\n', true)
const t = (text: string, more: Partial<Inline> = {}): Inline => ({ kind: 'text', text, ...more })
const p = (text: string, more: Partial<Block> = {}): Block => ({ kind: 'paragraph', inlines: [t(text)], anchors: [], ...more })
const li = (text: string, more: Partial<Block> = {}): Block => p(text, { kind: 'list_item', ...more })
const book = (more: Partial<EpubSpec> = {}, metadata: Partial<WriteMetadata> = {}): EpubSpec => ({
  metadata: { title: 'Small', identifier: { value: 'urn:x:small' }, ...metadata },
  chapters: [{ title: 'One', content: { text: 'Hello.' } }],
  ...more,
})
const withPage = (page: Partial<ChapterSpec>, more: Partial<EpubSpec> = {}) => book({ chapters: [{ title: 'One', content: { text: 'Hello.' }, ...page }], ...more })

function write(spec: EpubSpec, options?: WriteOptions) {
  const { warnings, onWarning } = collectWarnings()
  const bytes = writeEpub(spec, { onWarning, ...options })
  const files = Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, data]) => [name, strFromU8(data)]))
  return { bytes, files, warnings, names: Object.keys(files), opf: files['content.opf'], nav: files['nav.xhtml'], ncx: files['toc.ncx'], page: files['text/ch00001.xhtml'] }
}
const body = (blocks: Block[], options = {}) => blocksToXhtml(blocks, { bodyOnly: true, prettyPrint: false, ...options })
const oneLine = (file: string) => file.replace(/\n\s*/g, '')

const DAWN: Block[] = [
  { kind: 'heading', level: 1, inlines: [t('Dawn'), t('\n'), t('& after')], anchors: ['top', 'old'] },
  p('Bonjour', { epubType: 'epigraph', attrs: { lang: 'fr', class: 'x', dir: 'ltr', style: 'color: red' } }),
  { kind: 'paragraph', inlines: [t('See '), { kind: 'link', text: 'here', href: 'text/dawn.xhtml#top' }, t(' or '), { kind: 'image', src: 'images/sea.png', alt: 'Sea', href: 'text/noon.xhtml' }], anchors: [] },
  { kind: 'hr', inlines: [], anchors: [] },
  { kind: 'pre', inlines: [t('a\n  b')], anchors: [] },
  { kind: 'table', inlines: [], anchors: [], table: { rows: [{ cells: [{ inlines: [t('Wide')], header: true, colspan: 2 }] }, { cells: [{ inlines: [t('l')], header: false, rowspan: 1 }, { inlines: [t('r')], header: false }] }] } },
  { kind: 'figure', inlines: [], anchors: [], figure: { images: [{ kind: 'image', src: 'images/sea.png', alt: 'Sea' }], caption: [t('The'), t('\n'), t('sea')] } },
  { kind: 'figure', inlines: [], anchors: [], figure: { images: [{ kind: 'image', src: 'images/sea.png' }], caption: [] } },
  li('three', { ordered: true, listIndex: 3 }),
  li('four', { ordered: true, listIndex: 4 }),
  p('Said', { kind: 'blockquote' }),
  p('and done', { kind: 'blockquote' }),
]

/** One book with nearly everything a spec can say. */
const RICH: EpubSpec = {
  metadata: {
    title: 'Salt & Smoke',
    titles: [
      { value: 'Salt & Smoke', type: 'main', language: 'en', displaySeq: 1, refinements: [{ property: 'alternate-script', value: 'Sel', language: 'fr' }] },
      { value: 'A Tale', type: 'subtitle', displaySeq: 2 },
    ],
    authors: [{ name: 'Ann Ash', role: 'aut', otherRoles: ['ill'], fileAs: 'Ash, Ann', language: 'en', displaySeq: 1 }, 'Ben Birch'],
    contributors: [{ name: 'Cy Cole', role: 'edt' }],
    language: 'en',
    languages: ['en', 'fr'],
    identifiers: [{ value: 'urn:isbn:9780000000002' }, { value: 'A-15', scheme: '15', authority: 'onix:codelist5' }],
    publishers: [{ value: 'Old Mill', language: 'en' }],
    dates: ['2020', { value: '2021-02', type: 'modification' }],
    description: 'Short & plain',
    subjects: ['Sea', 'Fire'],
    rights: 'Free',
    dublinCore: { source: ['urn:isbn:9780000000019'] },
    modified: '2024-05-06T07:08:09Z',
    series: { name: 'Elements', index: 2 },
    collections: [{ name: 'Elements', type: 'series', position: '2' }, { name: 'Box', type: 'set', position: '1' }],
    pageProgression: 'ltr',
    properties: { 'schema:accessMode': ['textual', 'visual'], 'dcterms:conformsTo': 'EPUB Accessibility 1.1 - WCAG 2.1 Level AA', 'media:duration': '0:00:05' },
    refinedProperties: [{ property: 'dcterms:conformsTo', value: 'EPUB Accessibility 1.1 - WCAG 2.1 Level AA', refinements: [{ property: 'a11y:certifiedBy', value: 'Dee', refinements: [{ property: 'a11y:certifierCredential', value: 'Gold' }] }] }],
    links: [{ rel: 'record', href: 'https://x.test/r.xml', mediaType: 'application/xml', properties: ['onix', 'ex:checked'], refinements: [{ property: 'ex:note', value: 'late' }] }],
    namedMeta: [{ name: 'maker', content: 'hand' }],
  },
  packagePrefix: 'ex: https://example.test/vocab#',
  packageLanguage: 'en',
  packageDir: 'ltr',
  chapters: [
    {
      title: 'Dawn', href: 'text/dawn.xhtml', content: DAWN,
      epubPrefix: 'ex: https://example.test/vocab#',
      bodyAttributes: { class: 'day' },
      headMetadata: [{ name: 'generator', content: 'hand' }, { name: 'old', attributes: { value: 'x' } }],
      headLinks: [{ rel: 'icon', type: 'image/png', href: 'images/sea.png' }],
      cssHrefs: ['styles/book.css'],
      inlineStyles: [{ css: 'a > b { color: red }', type: 'text/css', media: 'print' }],
      mediaOverlayHref: 'text/dawn.smil',
      manifestProperties: ['ex:one', 'ex:two'],
      spineProperties: ['page-spread-right', 'rendition:layout-reflowable'],
      tocChildren: [{ title: 'Noon', href: 'text/noon.xhtml', content: { text: 'High.' }, linear: false }],
    },
    { title: 'Night', href: 'text/night.xhtml', content: { text: 'Dark.' }, language: 'fr' },
  ],
  resources: [
    { href: 'text/dawn.smil', mediaType: 'application/smil+xml', bytes: strToU8('<smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body><par><text src="dawn.xhtml#top"/></par></body></smil>'), refinements: [{ property: 'media:duration', value: '0:00:05' }] },
    { href: 'styles/book.css', bytes: strToU8('p { margin: 0 }') },
    { href: 'images/sea.png', bytes: PNG },
  ],
  cover: { bytes: PNG },
  toc: [
    { label: 'Part', href: '', children: [{ label: 'Dawn', href: 'text/dawn.xhtml', children: [{ label: 'Noon', href: 'text/noon.xhtml' }] }] },
    { label: 'Night', href: 'text/night.xhtml' },
  ],
  landmarks: [{ label: 'Start', href: 'text/dawn.xhtml' }, { label: 'Rights', href: 'text/night.xhtml', epubType: 'copyright-page' }],
  pageList: [{ label: 'iv', href: 'text/dawn.xhtml#top' }, { label: '11', href: 'text/noon.xhtml' }, { label: '2', href: 'text/night.xhtml' }, { label: '2', href: 'text/night.xhtml' }, { label: 'A-1', href: 'text/night.xhtml' }],
}

const OPF3 = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid" prefix="ex: https://example.test/vocab#" xml:lang="en" dir="ltr">
  <metadata>
    <dc:identifier id="uid">urn:isbn:9780000000002</dc:identifier>
    <dc:identifier id="ident1">A-15</dc:identifier>
    <meta refines="#ident1" property="identifier-type" scheme="onix:codelist5">15</meta>
    <dc:title id="title1" xml:lang="en">Salt &amp; Smoke</dc:title>
    <meta refines="#title1" property="title-type">main</meta>
    <meta refines="#title1" property="display-seq">1</meta>
    <meta refines="#title1" property="alternate-script" xml:lang="fr">Sel</meta>
    <dc:title id="title2">A Tale</dc:title>
    <meta refines="#title2" property="title-type">subtitle</meta>
    <meta refines="#title2" property="display-seq">2</meta>
    <dc:creator id="creator1" xml:lang="en">Ann Ash</dc:creator>
    <meta refines="#creator1" property="role" scheme="marc:relators">aut</meta>
    <meta refines="#creator1" property="role" scheme="marc:relators">ill</meta>
    <meta refines="#creator1" property="file-as">Ash, Ann</meta>
    <meta refines="#creator1" property="display-seq">1</meta>
    <dc:creator id="creator2">Ben Birch</dc:creator>
    <dc:contributor id="contributor1">Cy Cole</dc:contributor>
    <meta refines="#contributor1" property="role" scheme="marc:relators">edt</meta>
    <dc:language>en</dc:language>
    <dc:language>fr</dc:language>
    <dc:publisher id="publisher1" xml:lang="en">Old Mill</dc:publisher>
    <dc:date id="date1">2020</dc:date>
    <meta property="dcterms:date" id="date2">2021-02</meta>
    <meta refines="#date2" property="dcterms:type">modification</meta>
    <dc:description id="description1">Short &amp; plain</dc:description>
    <dc:subject id="subject1">Sea</dc:subject>
    <dc:subject id="subject2">Fire</dc:subject>
    <dc:rights id="rights1">Free</dc:rights>
    <dc:source id="source1">urn:isbn:9780000000019</dc:source>
    <meta property="dcterms:modified">2024-05-06T07:08:09Z</meta>
    <meta property="belongs-to-collection" id="collection1">Elements</meta>
    <meta refines="#collection1" property="collection-type">series</meta>
    <meta refines="#collection1" property="group-position">2</meta>
    <meta property="belongs-to-collection" id="collection2">Box</meta>
    <meta refines="#collection2" property="collection-type">set</meta>
    <meta refines="#collection2" property="group-position">1</meta>
    <meta name="calibre:series" content="Elements"/>
    <meta name="calibre:series_index" content="2"/>
    <meta property="schema:accessMode">textual</meta>
    <meta property="schema:accessMode">visual</meta>
    <meta property="dcterms:conformsTo" id="property2">EPUB Accessibility 1.1 - WCAG 2.1 Level AA</meta>
    <meta refines="#property2" property="a11y:certifiedBy" id="about3">Dee</meta>
    <meta refines="#about3" property="a11y:certifierCredential">Gold</meta>
    <meta property="media:duration">0:00:05</meta>
    <meta name="maker" content="hand"/>
    <meta name="cover" content="cover-image"/>
    <link rel="record" href="https://x.test/r.xml" media-type="application/xml" properties="onix ex:checked" id="link4"/>
    <meta refines="#link4" property="ex:note">late</meta>
    <meta refines="#res1" property="media:duration">0:00:05</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="ch1" href="text/dawn.xhtml" media-type="application/xhtml+xml" properties="ex:one ex:two" media-overlay="res1"/>
    <item id="ch2" href="text/noon.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="text/night.xhtml" media-type="application/xhtml+xml"/>
    <item id="res1" href="text/dawn.smil" media-type="application/smil+xml"/>
    <item id="res2" href="styles/book.css" media-type="text/css"/>
    <item id="res3" href="images/sea.png" media-type="image/png"/>
    <item id="cover-image" href="images/cover.png" media-type="image/png" properties="cover-image"/>
  </manifest>
  <spine toc="ncx" page-progression-direction="ltr">
    <itemref idref="ch1" properties="page-spread-right rendition:layout-reflowable"/>
    <itemref idref="ch2" linear="no"/>
    <itemref idref="ch3"/>
  </spine>
</package>
`

// no refinements, no properties, no nav: OPF 2 has attributes, a guide, and the NCX
const OPF2 = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="uid">
  <metadata>
    <dc:identifier id="uid">urn:isbn:9780000000002</dc:identifier>
    <dc:identifier id="ident1" opf:scheme="15">A-15</dc:identifier>
    <dc:title id="title1" xml:lang="en">Salt &amp; Smoke</dc:title>
    <dc:title id="title2">A Tale</dc:title>
    <dc:creator id="creator1" xml:lang="en" opf:file-as="Ash, Ann" opf:role="aut">Ann Ash</dc:creator>
    <dc:creator id="creator2">Ben Birch</dc:creator>
    <dc:contributor id="contributor1" opf:role="edt">Cy Cole</dc:contributor>
    <dc:language>en</dc:language>
    <dc:language>fr</dc:language>
    <dc:publisher id="publisher1" xml:lang="en">Old Mill</dc:publisher>
    <dc:date id="date1">2020</dc:date>
    <dc:date id="date2" opf:event="modification">2021-02</dc:date>
    <dc:description id="description1">Short &amp; plain</dc:description>
    <dc:subject id="subject1">Sea</dc:subject>
    <dc:subject id="subject2">Fire</dc:subject>
    <dc:rights id="rights1">Free</dc:rights>
    <dc:source id="source1">urn:isbn:9780000000019</dc:source>
    <meta name="calibre:series" content="Elements"/>
    <meta name="calibre:series_index" content="2"/>
    <meta name="maker" content="hand"/>
    <meta name="cover" content="cover-image"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="ch1" href="text/dawn.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/noon.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="text/night.xhtml" media-type="application/xhtml+xml"/>
    <item id="res1" href="text/dawn.smil" media-type="application/smil+xml"/>
    <item id="res2" href="styles/book.css" media-type="text/css"/>
    <item id="res3" href="images/sea.png" media-type="image/png"/>
    <item id="cover-image" href="images/cover.png" media-type="image/png"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="ch1"/>
    <itemref idref="ch2" linear="no"/>
    <itemref idref="ch3"/>
  </spine>
  <guide>
    <reference type="text" title="Start" href="text/dawn.xhtml"/>
    <reference type="copyright-page" title="Rights" href="text/night.xhtml"/>
  </guide>
</package>
`

const NAV = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en">
<head>
<title>Salt &amp; Smoke</title>
</head>
<body>
<nav epub:type="toc" id="toc">
<h1>Contents</h1>
<ol>
  <li><span>Part</span>
  <ol>
    <li><a href="text/dawn.xhtml">Dawn</a>
    <ol>
      <li><a href="text/noon.xhtml">Noon</a></li>
    </ol>
    </li>
  </ol>
  </li>
  <li><a href="text/night.xhtml">Night</a></li>
</ol>
</nav>
<nav epub:type="landmarks" hidden="">
<h1>Landmarks</h1>
<ol>
  <li><a epub:type="bodymatter" href="text/dawn.xhtml">Start</a></li>
  <li><a epub:type="copyright-page" href="text/night.xhtml">Rights</a></li>
</ol>
</nav>
<nav epub:type="page-list" hidden="">
<h1>Pages</h1>
<ol>
  <li><a href="text/dawn.xhtml#top">iv</a></li>
  <li><a href="text/noon.xhtml">11</a></li>
  <li><a href="text/night.xhtml">2</a></li>
  <li><a href="text/night.xhtml">2</a></li>
  <li><a href="text/night.xhtml">A-1</a></li>
</ol>
</nav>
</body>
</html>
`

// `depth` counts the levels, `value` is a number that no other page has, and an entry
// without a place of its own leads where its first child does
const NCX = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head>
<meta name="dtb:uid" content="urn:isbn:9780000000002"/>
<meta name="dtb:depth" content="3"/>
<meta name="dtb:totalPageCount" content="5"/>
<meta name="dtb:maxPageNumber" content="11"/>
</head>
<docTitle><text>Salt &amp; Smoke</text></docTitle>
<navMap>
<navPoint id="np1">
  <navLabel><text>Part</text></navLabel>
  <content src="text/dawn.xhtml"/>
  <navPoint id="np2">
    <navLabel><text>Dawn</text></navLabel>
    <content src="text/dawn.xhtml"/>
    <navPoint id="np3">
      <navLabel><text>Noon</text></navLabel>
      <content src="text/noon.xhtml"/>
    </navPoint>
  </navPoint>
</navPoint>
<navPoint id="np4">
  <navLabel><text>Night</text></navLabel>
  <content src="text/night.xhtml"/>
</navPoint>
</navMap>
<pageList>
<navLabel><text>Pages</text></navLabel>
<pageTarget id="page1" type="front"><navLabel><text>iv</text></navLabel><content src="text/dawn.xhtml#top"/></pageTarget>
<pageTarget id="page2" type="normal" value="11"><navLabel><text>11</text></navLabel><content src="text/noon.xhtml"/></pageTarget>
<pageTarget id="page3" type="normal" value="2"><navLabel><text>2</text></navLabel><content src="text/night.xhtml"/></pageTarget>
<pageTarget id="page4" type="special"><navLabel><text>2</text></navLabel><content src="text/night.xhtml"/></pageTarget>
<pageTarget id="page5" type="special"><navLabel><text>A-1</text></navLabel><content src="text/night.xhtml"/></pageTarget>
</pageList>
</ncx>
`

const DAWN3 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en" xml:lang="en" epub:prefix="ex: https://example.test/vocab#">
<head>
<title>Dawn</title>
<meta name="generator" content="hand"/>
<style type="text/css" media="print">a > b { color: red }</style>
<link rel="icon" type="image/png" href="../images/sea.png"/>
<link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body class="day">
<h1 id="top"><a id="old"></a>Dawn<br/>&amp; after</h1>
<p epub:type="epigraph" class="x" lang="fr" xml:lang="fr" dir="ltr" style="color: red">Bonjour</p>
<p>See <a href="#top">here</a> or <a href="noon.xhtml"><img src="../images/sea.png" alt="Sea"/></a></p>
<hr/>
<pre>a
  b</pre>
<table><tr><th colspan="2">Wide</th></tr><tr><td rowspan="1">l</td><td>r</td></tr></table>
<figure><img src="../images/sea.png" alt="Sea"/><figcaption>The<br/>sea</figcaption></figure>
<figure><img src="../images/sea.png" alt=""/></figure>
<ol start="3">
<li>three</li>
<li>four</li>
</ol>
<blockquote>
<p>Said</p>
<p>and done</p>
</blockquote>
</body>
</html>
`

const DAWN2 = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" lang="en" xml:lang="en">
<head>
<title>Dawn</title>
<meta name="generator" content="hand"/>
<style type="text/css" media="print">a > b { color: red }</style>
<link rel="icon" type="image/png" href="../images/sea.png"/>
<link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body class="day">
<h1 id="top"><a id="old"></a>Dawn<br/>&amp; after</h1>
<p class="x" lang="fr" xml:lang="fr" dir="ltr" style="color: red">Bonjour</p>
<p>See <a href="#top">here</a> or <a href="noon.xhtml"><img src="../images/sea.png" alt="Sea"/></a></p>
<hr/>
<pre>a
  b</pre>
<table><tr><th colspan="2">Wide</th></tr><tr><td rowspan="1">l</td><td>r</td></tr></table>
<div><img src="../images/sea.png" alt="Sea"/><br/><span class="figcaption">The<br/>sea</span></div>
<div><img src="../images/sea.png" alt=""/></div>
<ul style="list-style-type:none">
<li>3. three</li>
<li>4. four</li>
</ul>
<blockquote>
<p>Said</p>
<p>and done</p>
</blockquote>
</body>
</html>
`

describe('a book with everything', () => {
  const written = () => write(RICH)
  const old = () => write({ ...RICH, target: 'epub2', packageLanguage: undefined, packageDir: undefined, chapters: RICH.chapters.map((c, i) => (i === 0 ? { ...c, headMetadata: c.headMetadata?.slice(0, 1) } : c)) })

  it('has the package, contents, and pages that EPUB 3 asks for, and the NCX for older readers', () => {
    const both = written()
    expect(both.opf).toBe(OPF3)
    expect(both.nav).toBe(NAV)
    expect(both.ncx).toBe(NCX)
    expect(both.files['text/dawn.xhtml']).toBe(DAWN3)
    expect(both.files['text/night.xhtml']).toContain(' lang="fr" xml:lang="fr">')
    expect(both.warnings).toEqual([])
  })

  it('has as EPUB 2 what that knows, and nothing else', () => {
    const { opf, ncx, files, warnings } = old()
    expect(opf).toBe(OPF2)
    expect(ncx).toBe(NCX)
    expect(files['text/dawn.xhtml']).toBe(DAWN2)
    expect(warnings).toEqual([{ code: 'metadata', path: '', message: 'EPUB2 has no place for metadata.modified, metadata.links, metadata.collections, metadata.pageProgression, metadata.properties, titles.type, otherRoles, displaySeq, refinements, mediaOverlayHref, spineProperties, epubPrefix, packagePrefix; left out' }])
  })

  it('has the files of its version only, with the mimetype first', () => {
    const files = ['images/cover.png', 'images/sea.png', 'styles/book.css', 'text/dawn.smil']
    const pages = ['text/dawn.xhtml', 'text/noon.xhtml', 'text/night.xhtml']
    expect(written().names).toEqual(['mimetype', 'META-INF/container.xml', 'content.opf', 'nav.xhtml', 'toc.ncx', ...pages, ...files])
    expect(old().names).toEqual(['mimetype', 'META-INF/container.xml', 'content.opf', 'toc.ncx', ...pages, ...files])
  })

  it('comes out the same, byte for byte, when it is read and written again', () => {
    for (const { bytes } of [written(), old()]) {
      const { warnings, onWarning } = collectWarnings()
      const again = write(bookToSpec(parse(bytes), { onWarning }))
      expect(again.files).toEqual(write(bookToSpec(parse(again.bytes))).files)
      expect(again.bytes).toEqual(bytes)
      expect([...warnings, ...again.warnings]).toEqual([])
    }
  })

  it('says the same without line breaks with prettyPrint off', () => {
    const both = written()
    const { files } = write(RICH, { prettyPrint: false })
    for (const name of ['content.opf', 'nav.xhtml', 'toc.ncx', 'text/noon.xhtml']) expect(files[name]).toBe(oneLine(both.files[name]))
    expect(files['text/dawn.xhtml'].replace('a\n  b', 'ab')).toBe(oneLine(DAWN3))
  })
})

describe('a book with next to nothing', () => {
  const make = () => write(book({ target: 'epub3' }))

  it('says no more than it has to', () => {
    const small = make()
    expect(small.opf).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid">
  <metadata>
    <dc:identifier id="uid">urn:x:small</dc:identifier>
    <dc:title id="title1">Small</dc:title>
    <meta refines="#title1" property="title-type">main</meta>
    <dc:language>und</dc:language>
    <meta property="dcterms:modified">2000-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="text/ch00001.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
  </spine>
</package>
`)
    expect(small.nav).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="und" xml:lang="und">
<head>
<title>Small</title>
</head>
<body>
<nav epub:type="toc" id="toc">
<h1>Contents</h1>
<ol>
  <li><a href="text/ch00001.xhtml">One</a></li>
</ol>
</nav>
</body>
</html>
`)
    expect(small.page).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" lang="und" xml:lang="und">
<head>
<title>One</title>
</head>
<body>
<p>Hello.</p>
</body>
</html>
`)
    expect(small.names).toEqual(['mimetype', 'META-INF/container.xml', 'content.opf', 'nav.xhtml', 'text/ch00001.xhtml'])
    expect(small.warnings).toEqual([])
  })

  it('needs no page list or guide', () => {
    const { opf, ncx, page } = write(book({ target: 'epub2' }))
    expect(page).toContain('<head>\n<title>One</title>\n</head>')
    expect(ncx).toContain('<meta name="dtb:depth" content="1"/>\n<meta name="dtb:totalPageCount" content="0"/>\n<meta name="dtb:maxPageNumber" content="0"/>\n')
    expect(ncx).toMatch(/<\/navMap>\n<\/ncx>\n$/)
    expect(opf).toMatch(/<\/spine>\n<\/package>\n$/)
  })

  it('begins with the word that tells what the file is, stored as it is, and a fixed date', () => {
    const { bytes, files } = make()
    // local header: method at 8, time and date at 10, name at 30 (OCF 4.2)
    expect(strFromU8(bytes.subarray(30, 58), true)).toBe('mimetypeapplication/epub+zip')
    expect([...bytes.subarray(8, 14)]).toEqual([0, 0, 0, 0, 0x21, 0x28]) // 2000-01-01 00:00
    expect(files['META-INF/container.xml']).toContain('<rootfile full-path="content.opf" media-type="application/oebps-package+xml"/>')
  })
})

describe('the package file', () => {
  it('names the parts of an EPUB 2 book with the words of its guide, or as `other`', () => {
    const types = ['titlepage', 'acknowledgments', 'cover', 'loi', 'loa', 'other.map', 'constructor']
    const { opf } = write(book({ target: 'epub2', landmarks: types.map((epubType) => ({ label: epubType, epubType, href: 'text/ch00001.xhtml' })) }))
    expect([...opf.matchAll(/<reference type="([^"]*)"/g)].map((m) => m[1])).toEqual(['title-page', 'acknowledgements', 'cover', 'loi', 'other.loa', 'other.map', 'other.constructor'])
  })

  it('refines a statement by a link, and that link by more; an empty one has nothing to refine', () => {
    const { opf } = write(book({}, {
      authors: [{ name: 'Ann', refinements: [
        { property: 'voicing', value: '', href: 'https://x.test/a?b&c', mediaType: 'audio/mpeg', refinements: [{ property: 'ex:from', value: 'here' }] },
        { property: 'ex:none', value: '', refinements: [{ property: 'ex:lost', value: 'x' }] },
      ] }],
    }))
    const id = /<link refines="#creator1" rel="voicing" href="https:\/\/x\.test\/a\?b&amp;c" media-type="audio\/mpeg" id="(\w+)"\/>/.exec(opf)![1]
    expect(opf).toContain(`<meta refines="#${id}" property="ex:from">here</meta>`)
    expect(opf).not.toMatch(/ex:none|ex:lost/)
  })

  it('never uses an id twice, and refines only what is there', () => {
    const more = [{ property: 'ex:a', value: '1', refinements: [{ property: 'ex:b', value: '2' }] }]
    const { opf } = write(book({
      chapters: [{ title: 'One', content: { text: 'a' }, refinements: more }, { title: 'Two', content: { text: 'b' }, refinements: more }],
      resources: [{ href: 'a.css', bytes: PNG, refinements: more }, ...['a', 'b'].map((name) => ({ href: `https://x.test/${name}`, mediaType: 'audio/mpeg', refinements: more }))],
      cover: { bytes: PNG },
    }, { authors: [{ name: 'A', refinements: more }], identifiers: [{ value: 'urn:x:small' }, { value: 'b' }], links: [{ rel: 'record', href: 'https://x.test', refinements: more }], properties: { 'ex:p': 'v' }, refinedProperties: [{ property: 'ex:p', value: 'v', refinements: more }] }))
    const ids = [...opf.matchAll(/ id="([^"]*)"/g)].map((m) => m[1])
    const refined = [...opf.matchAll(/ refines="#([^"]*)"/g)].map((m) => m[1])
    expect(new Set(ids).size).toBe(ids.length)
    expect(refined.filter((id) => !ids.includes(id))).toEqual([])
    expect(refined).toEqual(expect.arrayContaining(['ch1', 'ch2', 'res1', 'remote1', 'remote2']))
    expect(ids.every((id) => /^[a-z][\w-]*$/.test(id))).toBe(true)
  })

  it('says what a publisher did and where it stands, and what a date means, but no type of anything else', () => {
    const metadata = { publishers: [{ value: 'P', role: 'pbl', type: 'x', displaySeq: 2 }], dates: [{ value: '2020', type: 'issued' }] }
    expect(write(book({}, metadata)).opf).toContain(`
    <dc:publisher id="publisher1">P</dc:publisher>
    <meta refines="#publisher1" property="role" scheme="marc:relators">pbl</meta>
    <meta refines="#publisher1" property="display-seq">2</meta>
    <dc:date id="date1">2020</dc:date>
    <meta refines="#date1" property="dcterms:type">issued</meta>
`)
    expect(write(book({ target: 'epub2' }, { publishers: [{ value: 'P', type: 'x' }] })).opf).toContain('<dc:publisher id="publisher1">P</dc:publisher>')
  })

  it('keeps another identifier of the same value, and leaves an empty one out', () => {
    const identifiers = [{ value: 'x1', scheme: 'a' }, { value: 'x1', scheme: 'b' }, { value: ' ' }]
    const { opf } = write(book({ target: 'epub2' }, { identifier: { value: 'x1', scheme: 'b' }, identifiers }))
    expect(opf.match(/<dc:identifier.*/g)).toEqual(['<dc:identifier id="uid" opf:scheme="b">x1</dc:identifier>', '<dc:identifier id="ident1" opf:scheme="a">x1</dc:identifier>'])
    const values = parse(writeEpub(book({}, { identifier: { value: 'x1', scheme: 'b' }, identifiers: [{ value: 'x2', scheme: 'b' }, { value: 'x1' }] }))).metadata.identifiers.map((i) => i.value)
    expect(values).toEqual(['x1', 'x2'])
  })

  it('gives each of two equal properties the refinements of its own', () => {
    const { metadata } = parse(writeEpub(book({}, {
      properties: { 'dcterms:conformsTo': ['A', 'A'] },
      refinedProperties: ['First', 'Second'].map((value) => ({ property: 'dcterms:conformsTo', value: 'A', refinements: [{ property: 'a11y:certifiedBy', value }] })),
    })))
    expect(metadata.refinedProperties?.map((entry) => entry.refinements[0].value)).toEqual(['First', 'Second'])
  })

  it('lists files outside the book, which may stand in for others, and those of an unknown kind', () => {
    const { opf } = write(book({ resources: [
      { href: 'https://x.test/a.mp3?b&c', mediaType: 'audio/mpeg', properties: ['ex:one', 'ex:two'] },
      { href: 'https://x.test/b', mediaType: 'audio/ogg' },
      { href: 'data.zzz', bytes: PNG, fallbackHref: 'https://x.test/b' },
    ] }))
    expect(opf).toContain('<item id="remote1" href="https://x.test/a.mp3?b&amp;c" media-type="audio/mpeg" properties="ex:one ex:two"/>')
    expect(opf).toContain('<item id="remote2" href="https://x.test/b" media-type="audio/ogg"/>')
    expect(opf).toContain('<item id="res1" href="data.zzz" media-type="application/octet-stream" fallback="remote2"/>')
  })

  it('gives a drawing in the reading order a page to fall back on, and files their properties once', () => {
    const { opf } = write(book({
      chapters: [{ title: 'Map', href: 'map.svg', mediaType: 'image/svg+xml', content: { bytes: strToU8('<svg xmlns="http://www.w3.org/2000/svg"/>') }, fallbackHref: 'map.xhtml' }, { title: 'Map', href: 'map.xhtml', content: { text: 'a' } }],
      resources: [{ href: 'a.css', bytes: PNG, properties: ['ex:a', 'ex:b'] }, { href: 'b.png', bytes: PNG, properties: ['cover-image'] }],
      cover: { href: 'b.png' },
    }))
    expect(opf).toContain('<item id="ch1" href="map.svg" media-type="image/svg+xml" fallback="ch2"/>')
    expect(opf).toContain('<item id="res1" href="a.css" media-type="text/css" properties="ex:a ex:b"/>')
    expect(opf).toContain('<item id="cover-image" href="b.png" media-type="image/png" properties="cover-image"/>')
  })

  it('has no word of a property without a value', () => {
    expect(write(book({}, { properties: { 'ex:a': undefined as unknown as string, 'ex:b': [] } })).opf).not.toContain('ex:')
  })
})

describe('the metadata of a spec', () => {
  const opfOf = (metadata: Partial<WriteMetadata>) => write(book({}, metadata)).opf
  const titles = (metadata: Partial<WriteMetadata>) => parse(writeEpub(book({}, metadata))).metadata.titles.map(({ value, type, fileAs }) => [value, type, fileAs])

  it('puts a new title in the place of the main one, without the sort key of the old', () => {
    expect(titles({ title: 'New', titles: [{ value: 'Sub', type: 'subtitle' }, { value: 'The Old', type: 'main', fileAs: 'Old, The' }] })).toEqual([['Sub', 'subtitle', ''], ['New', 'main', '']])
    expect(titles({ title: 'New', titles: [{ value: 'Sub', type: 'subtitle' }, { value: 'Old' }] })).toEqual([['Sub', 'subtitle', ''], ['New', '', '']])
  })

  it('puts a title before a list that has only other kinds', () => {
    expect(titles({ title: 'New', titles: [{ value: 'Sub', type: 'subtitle' }] })).toEqual([['New', 'main', ''], ['Sub', 'subtitle', '']])
  })

  it('writes a series as a collection too, with its place if it has one', () => {
    expect(opfOf({ series: { name: 'S', index: 0 } })).toMatch(/id="collection1">S<\/meta>\n.*collection-type">series<\/meta>\n.*group-position">0<\/meta>\n.*"calibre:series" content="S"\/>\n.*calibre:series_index" content="0"/)
    expect(opfOf({ series: { name: 'S' } })).not.toMatch(/group-position|series_index/)
    expect(opfOf({ series: { name: 'S', index: 1, alsoCalibre: false } })).not.toContain('calibre')
  })

  it('adds a series to other collections, but not a second time', () => {
    const names = (collections: WriteMetadata['collections'], series = { name: 'S', index: 3 }) =>
      [...opfOf({ series, collections }).matchAll(/id="collection\d">(.*)<|(collection-type|group-position)">(.*)</g)].map((m) => m[1] ?? m[3])
    expect(names([{ name: 'Box', type: 'set' }])).toEqual(['Box', 'set', 'S', 'series', '3'])
    expect(names([{ name: 'S', type: 'set' }])).toEqual(['S', 'set', 'S', 'series', '3'])
    expect(names([{ name: 'S' }])).toEqual(['S'])
    expect(names([{ name: 'S' }, { name: 'Box', type: 'set' }])).toEqual(['S', 'Box', 'set'])
    expect(names([{ name: 'S', type: 'series', position: '2' }])).toEqual(['S', 'series', '3'])
    expect(opfOf({ series: { name: 'S' }, collections: [{ name: 'Box' }] })).not.toContain('group-position')
  })

  it('writes accessibility under the names of schema.org, after what is there', () => {
    const opf = opfOf({
      properties: { 'schema:accessMode': 'auditory' },
      accessibility: { feature: ['index'], mode: 'textual', modeSufficient: ['textual', 'textual,visual'], hazard: ['none'], summary: 'Fine.' },
    })
    expect([...opf.matchAll(/property="schema:(\w+)">([^<]*)/g)].map((m) => [m[1], m[2]])).toEqual([
      ['accessMode', 'auditory'], ['accessMode', 'textual'], ['accessibilityFeature', 'index'],
      ['accessModeSufficient', 'textual'], ['accessModeSufficient', 'textual,visual'], ['accessibilityHazard', 'none'], ['accessibilitySummary', 'Fine.'],
    ])
    expect(opfOf({ accessibility: { feature: [] } })).not.toContain('schema:')
  })

  it('takes an empty list like none', () => {
    const simple = { description: 'D', publisher: 'P', date: '2020', rights: 'R', language: 'en', series: { name: 'S' } }
    expect(opfOf({ ...simple, titles: [], descriptions: [], publishers: [], dates: [], rightsEntries: [], languages: [], collections: [] })).toBe(opfOf(simple))
  })

  it('takes a time of any zone, and warns of what is no date', () => {
    expect(opfOf({ modified: '2024-01-01T01:00:00.5+02:00' })).toContain('dcterms:modified">2023-12-31T23:00:00Z<')
    const { opf, warnings } = write(book({}, { modified: 'May 5, 2020', date: '5/2020' }))
    expect(opf).toContain('dcterms:modified">2000-01-01T00:00:00Z<')
    expect(warnings).toEqual([
      { code: 'metadata', path: '', message: 'modified is not a date: "May 5, 2020"; wrote 2000-01-01T00:00:00Z' },
      { code: 'metadata', path: '', message: 'date is not in the form 2026, 2026-12, or 2026-12-24: "5/2020"' },
    ])
    for (const modified of ['2020-05-05 10:00', '2020-05-05T25:00Z', '2020-02-30']) expect(opfOf({ modified })).toContain('dcterms:modified">2000-01-01T00:00:00Z<')
    const messages = write(book({ target: 'epub2' }, { modified: 'May', dates: ['2020-02', { value: '5/2020' }] })).warnings.map((w) => w.message)
    expect(messages).toEqual([expect.stringMatching(/^date is not/), 'EPUB2 has no place for metadata.modified; left out'])
  })

  it('leaves out of EPUB 2 what only people have there, and what a package has not, and says so', () => {
    const { opf, warnings } = write(book({ target: 'epub2', packageLanguage: 'fr', packageDir: 'rtl' }, { titles: [{ value: 'The T', fileAs: 'T, The' }], publishers: [{ value: 'P', role: 'pbl' }], authors: [{ name: 'Bo Li', fileAs: 'Li, Bo', role: 'aut' }] }))
    expect(opf.match(/ opf:[a-z-]+="[^"]*"/g)?.sort()).toEqual([' opf:file-as="Li, Bo"', ' opf:role="aut"'])
    expect(/<package[^>]*>/.exec(opf)?.[0]).not.toMatch(/ (?:xml:lang|dir)=/)
    expect(warnings).toMatchObject([{ message: 'EPUB2 has no place for fileAs of other than people, role of other than people, packageLanguage, packageDir; left out' }])
    // the language of the book says the same
    expect(write(book({ target: 'epub2', packageLanguage: 'fr' }, { language: 'fr', authors: [{ name: 'Bo Li', fileAs: 'Li, Bo', role: 'aut' }] })).warnings).toEqual([])
  })

  it('names what EPUB 2 has no place for, and only that', () => {
    const page = { title: 'One', content: { text: 'a' } }
    const lost = (metadata: Partial<WriteMetadata>, more: Partial<EpubSpec> = {}) => write(book({ target: 'epub2', ...more }, metadata)).warnings.map((w) => /place for (.*); left out$/.exec(w.message)?.[1])
    const cases: [string | undefined, Partial<WriteMetadata>, Partial<EpubSpec>?][] = [
      ['metadata.series', { series: { name: 'S', alsoCalibre: false } }],
      [undefined, { series: { name: 'S', index: 1 }, collections: [{ name: 'S', type: 'series' }] }],
      ['metadata.collections', { collections: [{ name: 'Box' }] }],
      ['metadata.pageProgression', { pageProgression: 'rtl' }],
      [undefined, { pageProgression: 'default' }],
      [undefined, { properties: { 'ex:a': undefined as unknown as string } }, { chapters: [{ ...page, spineProperties: undefined, epubPrefix: undefined }] }],
      [undefined, { links: [], properties: {}, titles: [{ value: 'Small', type: 'main' }], authors: ['Ann', { name: 'Ben', otherRoles: [] }] }],
      ['metadata.accessibility', { accessibility: { summary: 'x' } }],
      [undefined, { accessibility: {} }],
      ['displaySeq', { authors: [{ name: 'A', displaySeq: 1 }] }],
      ['refinements', { dublinCore: { type: [{ value: 'a', refinements: [{ property: 'p', value: 'v' }] }] } }],
      ['refinements', {}, { chapters: [{ ...page, tocChildren: [{ ...page, refinements: [{ property: 'p', value: 'v' }] }] }] }],
      ['spineProperties', {}, { chapters: [page, { ...page, spineProperties: ['page-spread-left'] }] }],
      ['epubPrefix', {}, { chapters: [page, { ...page, epubPrefix: 'a: b' }] }],
      ['fixedLayout', {}, { fixedLayout: { width: 1, height: 1 } }],
    ]
    for (const [name, metadata, more] of cases) expect(lost(metadata, more), name).toEqual(name ? [name] : [])
  })
})

describe('the identifier of a book without one', () => {
  const make = (value: number, more: Partial<EpubSpec> = {}): EpubSpec => book({
    chapters: [{ title: 'A', content: { bytes: strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><head><title>A</title></head><body><p>a</p></body></html>') } }, { title: 'B', content: { text: 'b' } }],
    resources: Array.from({ length: 64 }, (_, i) => ({ href: `f${i}.bin`, bytes: Uint8Array.of(value, i, i * 7, i * 13) })).concat({ href: 'a.css', bytes: Uint8Array.of(1) }),
    ...more,
  }, { identifier: undefined, authors: ['A'], contributors: ['B'], publisher: 'C', date: '2020', description: 'D', subjects: ['E'], rights: 'F', languages: ['en'], language: 'en', series: { name: 'S' }, pageProgression: 'ltr', namedMeta: [], links: [] })
  const idOf = (spec: EpubSpec) => parse(writeEpub(spec)).uniqueIdentifier

  // docs/API.md promises it for all versions of a MAJOR: after a change here, readers take the book for another one
  it('stays the same from version to version', () => {
    expect(idOf(make(7))).toBe('urn:spine:19e1dc280e9443')
  })

  it('does not depend on the order of the fields, but on every file', () => {
    const spec = make(7)
    expect(idOf({ ...spec, metadata: Object.fromEntries(Object.entries(spec.metadata).reverse()) as unknown as WriteMetadata })).toBe(idOf(spec))
    expect(idOf(make(8))).not.toBe(idOf(spec))
  })
})

describe('the contents list', () => {
  it('takes in the chapters below one that is left out', () => {
    const { nav } = write(book({ chapters: [{ title: 'Hidden', content: { text: 'a' }, excludeFromToc: true, tocChildren: [{ title: 'Seen', content: { text: 'b' } }] }] }))
    expect(oneLine(nav)).toContain('<ol><li><a href="text/ch00002.xhtml">Seen</a></li></ol>')
  })

  it('is made from the chapters if it is empty, and has the start if all are left out', () => {
    const chapters = ['A', 'B'].map((title) => ({ title, content: { text: title }, excludeFromToc: true }))
    const labels = (spec: EpubSpec) => parse(writeEpub(spec)).toc.map((e) => e.label)
    expect(labels(book({ chapters, toc: [] }))).toEqual(['A', 'B'])
    expect(labels(book({ chapters }))).toEqual(['A'])
    expect(labels(book({ chapters, toc: [{ label: 'B', href: 'text/ch00002.xhtml' }] }))).toEqual(['B'])
    expect(write(book({ chapters })).warnings.map((w) => w.code)).toEqual(['toc'])
  })

  it('has something to click on for every entry', () => {
    const { nav } = write(book({ chapters: [{ title: ' ', href: 'text/the_end.xhtml', content: { text: 'a' } }], toc: [{ label: ' ', href: '', children: [{ label: '', href: 'text/the_end.xhtml' }] }] }))
    expect(nav).toContain('<span>Untitled</span>')
    expect(nav).toContain('<a href="text/the_end.xhtml">the end</a>')
  })

  it('has headings without a place in EPUB 2 too', () => {
    const { ncx, warnings } = write(book({ target: 'epub2', toc: [{ label: 'Part', href: '', children: [{ label: 'One', href: 'text/ch00001.xhtml' }] }] }))
    expect(ncx).toContain('<navLabel><text>Part</text></navLabel>')
    expect(warnings).toEqual([])
  })

  it('says which names it has of its own, the first three; a page with several entries may use any', () => {
    const chapters = ['A', 'B', 'C', 'D', 'E'].map((title) => ({ title, content: { text: title } }))
    const entry = (label: string, i: number) => ({ label, href: `text/ch0000${i + 1}.xhtml` })
    const { warnings } = write(book({ chapters, toc: [entry('A', 0), { ...entry('Later', 0), href: 'text/ch00001.xhtml#x' }, ...['b', 'c', 'd', 'e'].map((label, i) => entry(label, i + 1))] }))
    expect(warnings).toEqual([{ code: 'toc', path: '', message: 'the contents list has names of its own for 4 chapter(s): "b" for "B", "c" for "C", "d" for "D". To rename a chapter there, change the label in toc' }])
    expect(write(withPage({ title: ' A ' }, { toc: [entry('A', 0)] })).warnings).toEqual([])
    expect(write(book({ chapters: chapters.slice(0, 2), toc: [entry('A', 0)] })).warnings).toEqual([{ code: 'toc', path: 'text/ch00002.xhtml', message: '"B" is not in the contents list; add it to toc, or set excludeFromToc' }])
  })

  it('leaves out what leads nowhere, as do the landmarks and page list, and says so', () => {
    const list = [{ label: ' One ', href: 'text/ch00001.xhtml' }, { label: 'Gone', href: 'gone.xhtml#x' }]
    const { nav, warnings } = write(book({ toc: list, landmarks: list, pageList: list }))
    expect(nav).not.toContain('Gone')
    expect(warnings).toEqual(['contents', 'landmark', 'page list'].map((kind) => ({ code: 'toc', path: 'gone.xhtml', message: `${kind} entry "Gone" points to gone.xhtml, which is not in the book` })))
  })

  it('has headings that say something; landmarks and pages have none', () => {
    const group = (label: string) => [{ label, href: '', children: [{ label: 'One', href: 'text/ch00001.xhtml' }] }]
    const { nav } = write(book({ toc: group(''), landmarks: group('Parts'), pageList: group('Pages') }))
    expect(nav).not.toMatch(/<span>/)
    expect(nav.match(/<li>/g)).toHaveLength(3)
  })
})

describe('landmarks and page numbers', () => {
  const at = 'text/ch00001.xhtml'

  it('lists a place once for each type', () => {
    const { nav } = write(book({ landmarks: [{ label: 'Start', href: at }, { label: 'Text', href: at, epubType: 'bodymatter' }, { label: 'Cover', href: at, epubType: 'cover' }] }))
    expect(nav.match(/epub:type="\w+" href/g)).toEqual(['epub:type="bodymatter" href', 'epub:type="cover" href'])
  })

  it('declares the vocabularies it uses, and leaves out types of unknown ones', () => {
    const { nav, warnings } = write(book({ packagePrefix: 'ex:\n  https://e.test/ my: https://m.test/', landmarks: ['ex:a', 'ibooks:reader-start-page', 'no:b'].map((epubType) => ({ label: epubType, epubType, href: at })) }))
    expect(nav).toContain(' epub:prefix="ex: https://e.test/ ibooks: http://vocabulary.itunes.apple.com/rdf/ibooks/vocabulary-extensions-1.0/" ')
    expect(nav).not.toContain('no:b')
    expect(warnings).toEqual([{ code: 'toc', path: '', message: 'landmark type "no:b" has a prefix the package does not declare; dropped' }])
    const broken = write(book({ packagePrefix: 'nox https://e.test/ ex:', landmarks: ['ex:a', 'no:b'].map((epubType) => ({ label: epubType, epubType, href: at })) }))
    expect(broken.nav).not.toContain('landmarks')
  })

  it('gives a page of the NCX a number only if its label is one', () => {
    const { ncx } = write(book({ pageList: ['XII', 'page 5', '5b', 'v-2', 'A-iv', '007', '12345678901234567890'].map((label) => ({ label, href: at })) }))
    expect([...ncx.matchAll(/<pageTarget id="page\d" (.*?)>/g)].map((m) => m[1])).toEqual(['type="front"', 'type="special"', 'type="special"', 'type="special"', 'type="special"', 'type="normal" value="7"', 'type="special"'])
    expect(ncx).toContain('<meta name="dtb:maxPageNumber" content="7"/>')
  })
})

describe('the page of a chapter', () => {
  it('keeps the meta elements that act on a page, and no others of their kind', () => {
    const kinds = ['default-style', 'refresh', 'X-UA-Compatible', 'content-security-policy', 'Content-Style-Type', 'pragma']
    const { page } = write(withPage({ headMetadata: kinds.map((httpEquiv) => ({ httpEquiv, content: 'x' })) }))
    expect(page.match(/<meta.*/g)).toEqual(kinds.slice(0, 4).map((kind) => `<meta http-equiv="${kind}" content="x"/>`))
  })

  it('keeps of a meta element what HTML5 knows of it, and drops one that says nothing', () => {
    const { page } = write(withPage({ headMetadata: [{ property: 'og:title', content: 'x', scheme: 's', attributes: { id: 'a', lang: 'en', 'data-long': '1', language: 'x', xlang: 'x' } }, { name: 'x', attributes: { id: 'b' } }] }))
    expect(page.match(/<meta.*/g)).toEqual(['<meta property="og:title" content="x" id="a" lang="en" data-long="1"/>'])
  })

  it('has the title of the chapter, or else of the book', () => {
    expect(write(withPage({ title: ' Dusk ' })).page).toContain('<title>Dusk</title>')
    expect(write(withPage({ title: ' ' })).page).toContain('<title>Small</title>')
  })

  it('has something in its body in EPUB 2, and letters for the names that XML does not know', () => {
    expect(write(withPage({ content: { xhtml: ' ' } }, { target: 'epub2' })).page).toContain('<body>\n<div></div>\n</body>')
    expect(write(withPage({ content: { xhtml: '<p>a&nbsp;&copy;&amp;&lt;</p>' } })).page).toContain('<p>a\u00a0©&amp;&lt;</p>')
  })

  it('leaves the charset out of XHTML 1.1, which has no such attribute', () => {
    const { page } = write(withPage({ headMetadata: [{ attributes: { charset: 'utf-8' } }, { name: 'a', content: 'b' }] }, { target: 'epub2' }))
    expect(page.match(/<meta.*/g)).toEqual(['<meta name="a" content="b"/>'])
  })

  it('links a stylesheet once, and keeps several styles in order', () => {
    const { page } = write(withPage({
      cssHrefs: ['a.css', 'b.css', 'a.css'], headLinks: [{ rel: 'alternate  stylesheet', title: 'Night', href: 'b.css' }, { rel: 'preload', href: 'a.css' }],
      inlineStyles: [{ css: 'a{}', title: 'Day' }, { css: 'b{}', attributes: { id: 's' } }],
    }, { resources: ['a.css', 'b.css'].map((href) => ({ href, bytes: PNG })) }))
    expect(page).toContain(`<style title="Day">a{}</style>
<style id="s">b{}</style>
<link rel="alternate  stylesheet" title="Night" href="../b.css"/>
<link rel="preload" href="../a.css"/>
<link rel="stylesheet" type="text/css" href="../a.css"/>
</head>`)
  })

  it('keeps `xml:space`, the one attribute with a prefix that needs none declared', () => {
    expect(write(withPage({ htmlAttributes: { 'xml:space': 'preserve' } })).page).toMatch(/<html [^>]*xml:space="preserve">/)
    expect(blocksToXhtml([], { htmlAttributes: { 'xml:space': 'preserve' } })).toContain(' xml:space="preserve"')
  })

  it('has a size in a book of fixed layout, where the pages without one get 1200x1600', () => {
    const { files, warnings } = write(book({ chapters: ['A', 'B'].map((title, i) => ({ title, content: { text: title }, viewport: i === 0 ? 'width=5, height=6' : undefined })) }, { properties: { 'rendition:layout': 'pre-paginated' } }))
    expect(files['text/ch00001.xhtml']).toContain('<meta name="viewport" content="width=5, height=6"/>')
    expect(files['text/ch00002.xhtml']).toContain('<meta name="viewport" content="width=1200, height=1600"/>')
    expect(warnings).toEqual([{ code: 'viewport', path: '', message: 'pre-paginated layout without fixedLayout; the pages get a viewport of 1200x1600' }])
  })
})

describe('blocks as XHTML', () => {
  it('are a page of their own without any option', () => {
    expect(blocksToXhtml([p('a'), p('b')], { inlineStyles: [{ css: 'a{}' }], cssHrefs: ['x/a.css'] })).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
<title></title>
<style>a{}</style>
<link rel="stylesheet" type="text/css" href="x/a.css"/>
</head>
<body>
<p>a</p>
<p>b</p>
</body>
</html>
`)
  })

  it('have nothing around them that nobody asked for', () => {
    const epub2 = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">'
    expect(blocksToXhtml([p('a')], { target: 'epub2', prettyPrint: false })).toBe(`<?xml version="1.0" encoding="UTF-8"?>${epub2}<html xmlns="http://www.w3.org/1999/xhtml"><head><title></title></head><body><p>a</p></body></html>`)
    expect(blocksToXhtml([], { target: 'epub2', headMetadata: [{ name: 'a', content: 'b' }] })).toContain('<meta name="a" content="b"/>')
    expect(blocksToXhtml([], { prettyPrint: false, inlineStyles: [{ css: 'a{}' }, { css: 'b{}' }] })).toContain('<head><title></title><style>a{}</style><style>b{}</style></head>')
  })

  it('keep to the levels and lists of HTML', () => {
    const heading = (level: number) => p('a', { kind: 'heading', level })
    expect(body([heading(-2), heading(9)])).toBe('<h1>a</h1><h6>a</h6>')
    expect(body([li('a', { ordered: true }), li('b', { listIndex: 3 })])).toBe('<ol><li>a</li></ol><ul><li>b</li></ul>')
    expect(body([li('a', { ordered: true }), li('b')])).toBe('<ol><li>a</li></ol><ul><li>b</li></ul>')
  })

  it('break lines in items and captions, and leave them as they are in `pre`', () => {
    const inlines = [t('a'), t('\n'), t('b')]
    expect(body([li('', { inlines }), p('', { kind: 'pre', inlines })])).toBe('<ul><li>a<br/>b</li></ul><pre>a\nb</pre>')
    expect(body([p('', { kind: 'table', inlines, table: { rows: [] } })])).toBe('<table><caption>a<br/>b</caption></table>')
    expect(body([p('', { kind: 'figure', inlines: [], figure: { images: [], caption: [t('a')] } })], { target: 'epub2' })).toBe('<div><span class="figcaption">a</span></div>')
  })

  it('escape what XML would take for its own, and leave out what it cannot hold', () => {
    const image = (alt: string) => body([p('', { inlines: [{ kind: 'image', src: 'a.png', alt }] })])
    expect(image('"')).toBe('<p><img src="a.png" alt="&quot;"/></p>')
    expect(image('a > b & <c>\u0001')).toBe('<p><img src="a.png" alt="a &gt; b &amp; &lt;c&gt;"/></p>')
    expect(blocksToXhtml([], { inlineStyles: [{ css: 'a::after { content: "]]>&<" }' }] })).toContain('<style>a::after { content: "]]&gt;&amp;&lt;" }</style>')
    expect(body([p('', { inlines: [{ kind: 'link', text: 'a', href: 'a\tb.xhtml#c' }] })], { baseHref: 'a.xhtml' })).toBe('<p><a href="a%09b.xhtml#c">a</a></p>')
  })

  it('lead from a page to a file that has the name of its folder', () => {
    expect(body([p('', { inlines: [{ kind: 'link', text: 'a', href: 'text' }] })], { baseHref: 'text/a.xhtml' })).toBe('<p><a href="../text">a</a></p>')
  })

  it('may leave out what they do not have', () => {
    expect(body([{ kind: 'paragraph' }, { kind: 'paragraph', inlines: [{ kind: 'text' }, { kind: 'image', src: 'a.png' }] }])).toBe('<p></p><p><img src="a.png" alt=""/></p>')
    expect(body([{ kind: 'table', anchors: ['a', 'b'] }, { kind: 'figure', anchors: ['c', 'd'] }])).toBe('<table id="a"><caption><a id="b"></a></caption></table><figure id="c"><a id="d"></a></figure>')
    expect(body([{ kind: 'table' }])).toBe('<table></table>')
  })

  it('put a type on an element around its blocks, but do not cut a list or quotation in two for it', () => {
    const x = { epubType: 'x' }
    expect(body([p('a'), li('b', x), p('c', x)])).toBe('<p>a</p><section epub:type="x"><ul><li>b</li></ul><p>c</p></section>')
    expect(body([li('a'), li('b', x), p('c', x)])).toBe('<ul><li>a</li><li epub:type="x">b</li></ul><p epub:type="x">c</p>')
    expect(body([p('a', x), li('b', x), li('c')])).toBe('<p epub:type="x">a</p><ul><li epub:type="x">b</li><li>c</li></ul>')
    expect(body([p('a', x), p('b', x)], { prettyPrint: true })).toBe('<section epub:type="x">\n<p>a</p>\n<p>b</p>\n</section>')
  })

  it('keep the paragraphs of a note together, and notes with an id apart', () => {
    const note = { epubType: 'footnote' }
    expect(body([{ ...p('a', note), anchors: undefined }, { ...p('b', note), anchors: undefined }, p('c', { ...note, anchors: ['n2'] }), p('d', note)]))
      .toBe('<div epub:type="footnote"><p>a</p><p>b</p></div><div id="n2" epub:type="footnote"><p>c</p><p>d</p></div>')
  })

  it('have in EPUB 2 no table without rows, only its caption', () => {
    const table = (caption?: string): Block => ({ kind: 'table', inlines: caption ? [t(caption)] : [], anchors: ['t'], table: { rows: [] } })
    expect(body([table('Sums')], { target: 'epub2' })).toBe('<div id="t">Sums</div>')
  })

  it('go on with a list of EPUB 2 only if its numbers go on', () => {
    const one = li('a', { ordered: true, listIndex: 1 })
    const list = (next: number) => body([one, p('x'), li('b', { ordered: true, listIndex: next })], { target: 'epub2' })
    expect(list(2)).toBe('<ol><li>a<p>x</p></li><li>b</li></ol>')
    expect(list(7)).toBe('<ol><li>a</li></ol><p>x</p><ul style="list-style-type:none"><li>7. b</li></ul>')
  })

  it('come back as they were from cells with tables between lines', () => {
    const inner: Table = { rows: [{ cells: [{ inlines: [t('in')], header: false }] }] }
    const cells: TableCell[] = [
      { inlines: [t('a'), t('\n'), t('b')], header: false, tables: [inner], tablesAt: [1] },
      { inlines: [t('b')], header: false, tables: [inner], tablesAt: [0] },
      { inlines: [t('a'), t('\n'), t('b')], header: false, tables: [inner], tablesAt: [2] },
    ]
    const blocks: Block[] = [{ kind: 'table', inlines: [], anchors: [], table: { rows: [{ cells }] } }]
    expect(body([{ kind: 'table', table: { rows: [{ cells: [{ inlines: [t('a'), t('b')], header: false, tables: [inner], tablesAt: [1] }] }] } }])).toContain('<td>a<table><tr><td>in</td></tr></table>b</td>')
    const [table] = parse(writeEpub(withPage({ content: blocks }))).blocks(0)
    expect(table.table?.rows[0].cells.map((c) => [c.inlines.map((i) => i.text), c.tablesAt])).toEqual(cells.map((c) => [c.inlines.map((i) => i.text), c.tablesAt]))
  })

  it('refuse attributes that would break the page, or stand there twice', () => {
    const refuses = (options: Partial<ChapterSpec>, message: string) => {
      const refusal = expect.objectContaining({ code: 'invalid_spec', message: expect.stringContaining(message) })
      if (!options.headMetadata) expect(() => blocksToXhtml([], { ...options, target: 'epub2' })).toThrow(refusal)
      expect(() => writeEpub(withPage(options, { resources: [{ href: 'a', bytes: PNG }] }))).toThrow(refusal)
    }
    refuses({ htmlAttributes: { 'a:b': 'x' } }, 'not safe XML: a:b')
    refuses({ bodyAttributes: { 'a b': 'x' } }, 'not safe XML: a b')
    refuses({ bodyAttributes: { xmlns: 'x' } }, 'not safe XML: xmlns')
    for (const name of ['lang', 'xml:lang', 'dir', 'epub:prefix']) refuses({ htmlAttributes: { [name]: 'x' } }, name)
    for (const name of ['name', 'property', 'http-equiv', 'content', 'refines', 'scheme']) refuses({ headMetadata: [{ content: 'a', attributes: { [name]: 'x' } }] }, name)
    for (const name of ['href', 'rel', 'media', 'type', 'title']) refuses({ headLinks: [{ href: 'a', attributes: { [name]: 'x' } }] }, name)
    for (const name of ['media', 'type', 'title']) refuses({ inlineStyles: [{ css: '', attributes: { [name]: 'x' } }] }, name)
  })
})

describe('a page of EPUB 2', () => {
  it('has no table or figure without content', () => {
    const empty: Block[] = [{ kind: 'table' }, { kind: 'table', table: { rows: [] } }, { kind: 'figure', anchors: ['f'] }]
    expect(body(empty, { target: 'epub2' })).toBe('<div id="f"></div>')
    // links lead to it
    expect(body([{ kind: 'table', anchors: ['t'] }], { target: 'epub2' })).toBe('<div id="t"></div>')
    expect(body([{ kind: 'table', inlines: [t('Words')], anchors: ['x'] }], { target: 'epub2' })).toBe('<div id="x">Words</div>')
  })

  it('has only the meta elements that XHTML 1.1 knows', () => {
    const headMetadata: ChapterSpec['headMetadata'] = [{ name: 'a', content: 'b', scheme: 'c' }, { name: 'x', attributes: { value: 'y' } }, { property: 'og:title', content: 'z' }, { httpEquiv: 'refresh', content: '5', attributes: { media: 'all' } }]
    expect(blocksToXhtml([], { target: 'epub2', headMetadata }).match(/<meta[^>]*>/g)).toEqual(['<meta name="a" content="b" scheme="c"/>', '<meta http-equiv="refresh" content="5"/>'])
  })
})

describe('plain text', () => {
  const lines = (text: string) => textToParagraphBlocks(text).map((block) => block.inlines?.[0].text)

  it('keeps the hard spaces of a line that was wrapped', () => {
    expect(lines('The rose\n\u00a0\u00a0is red')).toEqual(['The rose \u00a0\u00a0is red'])
  })

  it('joins the lines of Chinese prose without a space, whatever ends them', () => {
    const [first, second] = ['山'.repeat(20), '水'.repeat(12)]
    for (const end of ['\n', '\r\n', '\r']) expect(lines(first + end + second)).toEqual([first + second])
  })

  it('leaves the lines of a Chinese poem apart, long or short', () => {
    for (const end of ['\n', '\r']) expect(lines(`春眠不觉晓${end}处处闻啼鸟`)).toEqual(['春眠不觉晓 处处闻啼鸟'])
    const verse = ['山'.repeat(20) + '，' + '水'.repeat(4) + '。', '花'.repeat(20) + '，' + '月'.repeat(4) + '。']
    expect(lines(verse.join('\n') + '\n')).toEqual([verse.join(' ')])
    expect(lines('好。山水\n花月风云')).toEqual(['好。山水 花月风云'])
  })

  it('counts a Latin letter as half a Chinese one: a short line with a long name is short', () => {
    expect(lines('Shakespeare in Love 山水\n花月')).toEqual(['Shakespeare in Love 山水 花月'])
    expect(lines('Alexander the 山水\n花月')).toEqual(['Alexander the 山水 花月'])
  })
})

describe('a page given as XHTML', () => {
  it('is not said to lack links that nobody asked for', () => {
    const xhtml = '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title><link rel="stylesheet" href="../a.css"/><link rel="icon" href="../i.png"/></head><body><p>a</p></body></html>'
    const { warnings } = write(withPage({ content: { xhtml }, cssHrefs: ['a.css'] }, { resources: [{ href: 'a.css', bytes: PNG }, { href: 'i.png', bytes: PNG }] }))
    expect(warnings).toEqual([])
  })

  const whole = (inside: string, head = '') => `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>P</title>${head}</head><body>${inside}</body></html>`
  const messages = (page: Partial<ChapterSpec>, more: Partial<EpubSpec> = {}) => write(withPage(page, more)).warnings.map((w) => w.message)

  it('stands in EPUB 2 as it is if XHTML 1.1 has all of it', () => {
    const xhtml = '<p><map id="m"><area alt="a" nohref="nohref"/></map><object name="o"><param name="a" value="b"/></object></p><div><svg xmlns="http://www.w3.org/2000/svg"><g><g></g></g><g></g></svg></div>'
    const { page, warnings } = write(withPage({ content: { xhtml } }, { target: 'epub2' }))
    expect(page).toContain(`<body>\n${xhtml}\n</body>`)
    expect(warnings).toEqual([])
  })

  it('is rebuilt for EPUB 2 if not, and the warning names the first such thing', () => {
    const why = (xhtml: string) => /\(EPUB2 has no (.*?)\)/.exec(messages({ content: { xhtml } }, { target: 'epub2' })[0])?.[1]
    expect(why('<p name="x">a</p>')).toBe('name on <p>')
    expect(why('<p><map id="m" data-x="1"><area alt="a"/></map></p>')).toBe('data-x on <map>')
    expect(why('<div><svg xmlns="http://www.w3.org/2000/svg"><g/></svg></div><section>a</section>')).toBe('<section>')
  })

  it('is rebuilt if it cannot stand in a page, without what blocks cannot hold', () => {
    expect(write(withPage({ content: { xhtml: '<body><p>a</p></body>' } })).warnings).toEqual([{ code: 'content', path: 'text/ch00001.xhtml', message: 'the XHTML of "One" cannot be used as it is (it has a head or body without <html>); rebuilt from its blocks' }])
    expect(messages({ content: { xhtml: '<p>a<br>b</p><math></math><svg></svg>' } })).toEqual([expect.stringMatching(/rebuilt from its blocks, without \w+, \w+$/)])
  })

  it('that is whole is judged by its body, and stays as it is', () => {
    const epub2 = (inside: string) => messages({ content: { xhtml: whole(inside, '<meta charset="utf-8"/>') } }, { target: 'epub2' })
    expect(epub2('<p>a</p>')).toEqual([])
    expect(messages({ content: { xhtml: whole('<section>a</section>') } })).toEqual([])
    expect(epub2('<section>a</section>')).toEqual(["1 page(s) are HTML5 and stay as they are, but EPUB2 needs XHTML 1.1: keep the target of the source, or rebuild them (documents: 'rebuild')"])
    const xhtml1 = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">${whole('<p>a</p>')}`
    expect(write(withPage({ content: { xhtml: xhtml1 } })).warnings).toEqual([{ code: 'content', path: 'text/ch00001.xhtml', message: "1 page(s) are XHTML 1 and stay as they are, but EPUB3 needs HTML5: keep the target of the source, or rebuild them (documents: 'rebuild')" }])
  })

  it('counts as XHTML 1 by its doctype, even a damaged one', () => {
    for (const rest of ['PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN"', 'XHTML 1.1', 'PUBLIC "-//W3C//DTD XHTML 1.1//EN" "x" [ a']) {
      expect(messages({ content: { xhtml: `<!DOCTYPE html ${rest}>${whole('<p>a</p>')}` } }), rest).toEqual([expect.stringContaining('page(s) are XHTML 1 and')])
    }
  })

  it('is judged by the rules of XML', () => {
    const good = ['\ufeff<?xml version="1.0"?><a/>', '<!DOCTYPE a [<!ENTITY b "]">]><a/>', '<a>&#x10FFFF;</a>', '<a xmlns:xml="http://www.w3.org/XML/1998/namespace"/>', '<a xmlns:b="c"><b:d/></a>']
    const bad = [
      '<a>', '<a/>\ufeff', '<!DOCTYPE a b]><a/>', '<a/><![CDATA[b]]>', '<a><?xml version="1.0"?></a>', '<a></ a>', '<a b="', '<a>&#0;</a>',
      '<a xmlns:xmlns="b"/>', '<a xmlns:b="http://www.w3.org/XML/1998/namespace"/>', '<a><b xmlns:c="d"></b><c:e/></a>',
    ]
    expect(good.filter((source) => !isWellFormed(source, false))).toEqual([])
    expect(bad.filter((source) => isWellFormed(source, false))).toEqual([])
  })

  it('raises no doubts about the HTML5 pages of an EPUB 2 book that was read', () => {
    for (const doctype of ['', '<!DOCTYPE html>']) expect(messages({ content: { bytes: strToU8(doctype + whole('<section>a</section>')) } }, { target: 'epub2' })).toEqual([])
  })

  it('says which fields of its chapter have no effect', () => {
    const head = '<link rel="stylesheet" type="text/css" href="../a.css"/><link rel="icon" href="../i.png"/>'
    const content = { xhtml: whole('<p>a</p>', head) }
    const styled = { xhtml: whole('<p>a</p>', head.slice(0, head.indexOf('/>') + 2)) }
    const resources = ['a.css', 'b.css', 'i.png'].map((href) => ({ href, bytes: PNG }))
    const links = [{ rel: 'stylesheet', type: 'text/css', href: 'a.css' }, { rel: 'icon', href: 'i.png' }]
    const idle = (page: Partial<ChapterSpec>) => messages({ content, ...page }, { resources }).map((m) => /^(.*) of "One" (\w+) no effect/.exec(m)?.slice(1))
    expect(idle({ cssHrefs: ['a.css'], headLinks: links, documentTitle: 'P' })).toEqual([])
    expect(idle({ headLinks: links })).toEqual([])
    expect(idle({ headLinks: [links[0], { ...links[1], title: 'New' }] })).toEqual([['headLinks', 'has']])
    expect(idle({ documentTitle: ' P ', language: '' })).toEqual([])
    expect(idle({ content: styled, cssHrefs: ['a.css'] })).toEqual([])
    expect(idle({ content: styled, cssHrefs: ['gone.css'] })).toEqual([['cssHrefs', 'has']])
    for (const one of links) expect(idle({ headLinks: [one] })).toEqual([['headLinks', 'has']])
    expect(idle({ cssHrefs: ['b.css'], headLinks: links.slice(1), language: 'fr' })).toEqual([['language, cssHrefs', 'have']])
    expect(write(withPage({ content, language: 'fr' }, { resources })).warnings).toMatchObject([{ code: 'content', path: 'text/ch00001.xhtml' }])
  })

  it('needs a size of its own in a fixed layout', () => {
    const page = { content: { xhtml: whole('<p>a</p>') } }
    expect(write(withPage(page, { fixedLayout: { width: 5, height: 6 } })).warnings).toEqual([{ code: 'viewport', path: 'text/ch00001.xhtml', message: '"One" has no viewport, which every page of a fixed layout needs' }])
    expect(messages(page, { target: 'epub2', fixedLayout: { width: 5, height: 6 } })).toEqual(['EPUB2 has no place for fixedLayout; left out'])
  })

  it('declares drawings, formulas, scripts, and forms, but a drawing by itself is none of them', () => {
    const declared = (content: ChapterSpec['content'], mediaType?: string) => / id="ch1".*?(?: properties="([^"]*)")?\/>/.exec(write(withPage({ href: 'a.svg', mediaType: mediaType ?? 'application/xhtml+xml', content })).opf)?.[1]
    expect(declared({ xhtml: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' })).toBe('svg')
    expect(declared({ xhtml: '<math xmlns="http://www.w3.org/1998/Math/MathML"></math>' })).toBe('mathml')
    expect(declared({ xhtml: '<form></form><script></script>' })).toBe('scripted')
    expect(declared({ bytes: strToU8('<svg xmlns="http://www.w3.org/2000/svg"></svg>') })).toBe('svg')
    expect(declared({ xhtml: '<p><img alt="" src="a//b.png"/></p>' })).toBeUndefined()
    for (const url of ['https://x.test/a.png', 'http://x.test/a.png', '//x.test/a.png']) expect(declared({ xhtml: `<p><img alt="" src="${url}"/></p>` })).toBe('remote-resources')
    expect(declared({ bytes: strToU8('<svg xmlns="http://www.w3.org/2000/svg"></svg>') }, 'image/svg+xml')).toBeUndefined()
  })
})

describe('a book that was read', () => {
  const reread = (metadata: string) => {
    const { warnings, onWarning } = collectWarnings()
    const { opf } = write(bookToSpec(parse(simpleEpub({ 'OEBPS/content.opf': simpleOpf().replace('<dc:language>en</dc:language>', metadata) })), { onWarning }))
    return { opf, warnings }
  }

  it('loses links to files of its own, as a warning says, and keeps the others', () => {
    const { opf, warnings } = reread('<link rel="record" href="own.xml"/><link rel="record" href="https://x.test/a.xml" media-type="application/xml" properties="onix"/>')
    expect(opf.match(/<link.*/g)).toEqual(['<link rel="record" href="https://x.test/a.xml" media-type="application/xml" properties="onix"/>'])
    expect(warnings).toEqual([{ code: 'metadata', path: expect.stringMatching(/own\.xml$/), message: expect.stringContaining('is a file inside the book; dropped') }])
  })

  it('gives a spec whose simple fields say what its lists do, and nothing that it does not say', () => {
    const { metadata } = bookToSpec(parse(writeEpub(RICH)))
    expect(metadata).toMatchObject({ title: 'Salt & Smoke', publisher: 'Old Mill', date: '2020', description: 'Short & plain', rights: 'Free', language: 'en', series: { name: 'Elements', index: '2' } })
    const said = Object.entries(bookToSpec(parse(writeEpub(book()))).metadata).filter(([, value]) => value !== undefined && String(value) !== '')
    expect(said.map(([name]) => name).sort()).toEqual(['identifiers', 'language', 'languages', 'modified', 'title', 'titles'])
  })

  it('keeps the date it goes by before the others', () => {
    const { opf } = reread('<dc:date xmlns:opf="http://www.idpf.org/2007/opf" opf:event="modification">2021</dc:date><dc:date xmlns:opf="http://www.idpf.org/2007/opf" opf:event="publication">2019</dc:date>')
    expect(opf).toMatch(/<dc:date id="date1">2019<\/dc:date>[^]*<meta property="dcterms:date" id="date2">2021<\/meta>/)
  })

  it('does not become an English one if it names no language', () => {
    expect(reread('').opf).toContain('<dc:language>und</dc:language>')
  })

  it('keeps a series without a number, and a collection without a place', () => {
    const { opf } = reread('<dc:language>en</dc:language><meta property="belongs-to-collection" id="c">S</meta><meta refines="#c" property="collection-type">series</meta>')
    expect(opf).toContain('<meta name="calibre:series" content="S"/>')
    expect(opf).not.toMatch(/series_index|group-position/)
  })
})

describe('the files of a book', () => {
  it('are named by the writer around the names the author chose', () => {
    const chapters = [{}, {}, { href: 'text/ch00001.xhtml' }, { href: 'text/ch00003.xhtml' }].map((c, i) => ({ title: `${i}`, content: { text: 'a' }, ...c }))
    expect(new Set(write(book({ chapters, resources: [{ href: 'text/ch00004.xhtml', bytes: PNG }] })).names).size).toBe(10)
    expect(write(withPage({ href: 'a.htm' }, { navHref: 'b.HTM' })).names).toEqual(expect.arrayContaining(['a.htm', 'b.HTM']))
  })

  it('may have the names that an archive can hold and every reader can open', () => {
    const one = (href: string) => () => writeEpub(book({ resources: [{ href, bytes: PNG }] }))
    for (const href of ['x1', 'a b.css', '100%.css', 'part%3Aone.css', 'a...css', '..a/b.css', `${'long'.repeat(40)}.css`, 'é.css']) expect(one(href), href).not.toThrow()
    const cases = {
      'must be a clean archive path': ['a\\b.css', 'a?b.css', 'a#b.css', 'a\u0001.css', 'a\u007f.css', '/a.css', '..', '../a.css', 'a//b.css', './a.css', 'a/../b.css', 'a/', '%2e%2E/a.css', 'a/%2e'],
      'must be inside the archive': ['https://x.test/a.css', 'C%3A/a.css'],
      'cannot use the reserved META-INF directory': ['META-INF/a.css', 'meta%2Dinf/a.css'],
      'is escaped twice': ['a%252Fb.css'],
      'has half a character': ['\ud800.css', 'a\udc00b.css'],
      'is owned by writeEpub': ['mimetype', 'content.opf', 'content%2Eopf'],
      'needs a real file name': ['7', '12', '__proto__'],
      'is too long': ['a/'.repeat(80) + 'a.css', `${'a'.repeat(5000)}.css`],
    }
    for (const [problem, hrefs] of Object.entries(cases)) {
      for (const href of hrefs) expect(one(href), href).toThrow(`invalid epub spec: resource path ${problem}: `)
    }
  })

  it('are reported where EPUB does not allow a character in them', () => {
    const { warnings } = write(book({ resources: ['a*b.bin', 'a|b.bin', 'q%3Fb.bin', 'x/a%3Ab.bin', 'end.', 'fine (1), ok!.bin'].map((href) => ({ href, bytes: PNG })) }))
    expect(warnings.map(({ code, path }) => [code, path])).toEqual(['a*b.bin', 'a|b.bin', 'q?b.bin', 'x/a:b.bin', 'end.'].map((path) => ['resource', path]))
  })

  it('are the same if a reader opens them by the same name', () => {
    const two = (...hrefs: string[]) => () => writeEpub(book({ resources: hrefs.map((href) => ({ href, bytes: PNG })) }))
    for (const pair of [['a b.css', 'a%20b.css'], ['a%2fb.css', 'a%2Fb.css'], ['é.css', '%C3%A9.css']]) expect(two(...pair)).toThrow('duplicate archive path')
    for (const pair of [['a%2fb.css', 'ab.css'], ['a%2fb.css', 'a/b.css']]) expect(two(...pair)).not.toThrow()
  })

  it('give way to those the author named, as does the contents page', () => {
    const chapters = ['nav.xhtml', 'nav-1.xhtml'].map((href) => ({ title: href, href, content: { text: 'a' } }))
    expect(write(book({ chapters })).names).toEqual(['mimetype', 'META-INF/container.xml', 'content.opf', 'nav-2.xhtml', 'toc.ncx', 'nav.xhtml', 'nav-1.xhtml'])
  })

  it('stay in one folder with the package if they are, unless there is no contents page to stand beside', () => {
    const at = (more: Partial<EpubSpec>) => write(withPage({ href: 'OEBPS/a.xhtml' }, { navHref: 'OEBPS/nav.xhtml', cover: { bytes: PNG }, ...more })).names.slice(2)
    expect(at({})).toEqual(['OEBPS/content.opf', 'OEBPS/nav.xhtml', 'OEBPS/toc.ncx', 'OEBPS/a.xhtml', 'OEBPS/images/cover.png'])
    expect(at({ resources: [{ href: 'a.css', bytes: PNG }] })).toEqual(['content.opf', 'OEBPS/nav.xhtml', 'toc.ncx', 'OEBPS/a.xhtml', 'a.css', 'images/cover.png'])
    expect(at({ target: 'epub2' })).toEqual(['content.opf', 'toc.ncx', 'OEBPS/a.xhtml', 'images/cover.png'])
  })

  it('are as small as asked for', () => {
    const sizes = [0, 1, 9].map((compressionLevel) => writeEpub(withPage({ content: [p('one two three '.repeat(99) + '1234567890'.repeat(99) + 'two one '.repeat(99))] }), { compressionLevel }).length)
    expect(sizes).toEqual([...new Set(sizes)].sort((a, b) => b - a))
  })

  it('give the same bytes in whatever order those for META-INF are given', () => {
    const entries = ['c', 'a', 'b'].map((name) => ({ href: `META-INF/${name}.xml`, bytes: strToU8(name) }))
    const { bytes } = write(book({ containerEntries: entries }))
    expect(write(book({ containerEntries: entries.reverse() })).bytes).toEqual(bytes)
  })

  it('stand in the archive by name, whatever their order in the spec', () => {
    const three = (folder: string) => ['c', 'a', 'b'].map((name) => ({ href: `${folder}/${name}.xml`, bytes: PNG }))
    const { names } = write(book({ containerEntries: three('META-INF'), resources: three('x') }))
    expect(names.filter((name) => /\/\w\.xml/.test(name))).toEqual(['META-INF', 'x'].flatMap((folder) => ['a', 'b', 'c'].map((name) => `${folder}/${name}.xml`)))
  })

  it('are checked against the list of encrypted ones', () => {
    const spec = book({ resources: [{ href: 'fonts/a.otf', bytes: PNG }] })
    const obfuscated = (uri: string) => strToU8(encryptionXml([{ uri, algorithm: 'http://www.idpf.org/2008/embedding' }]))
    expect(write({ ...spec, encryptionXml: obfuscated('fonts/a.otf') }).warnings).toEqual([])
    expect(write({ ...spec, encryptionXml: obfuscated('fonts/b.otf') }).warnings).toEqual([{ code: 'resource', path: 'fonts/b.otf', message: 'encryption.xml names fonts/b.otf, which is not in the book' }])
    expect(write({ ...spec, encryptionXml: strToU8(' ') }).warnings).toEqual([])
  })

  it('include the pictures and pages that a chapter names, or a warning says which is missing', () => {
    const inlines: Inline[] = [{ kind: 'image', src: 'a.png', alt: '' }, { kind: 'link', text: 'x', href: 'b.xhtml#c' }, { kind: 'link', text: 'x', href: '#d' }]
    expect(write(withPage({ content: [p('', { inlines })] })).warnings).toEqual([
      { code: 'resource', path: 'text/ch00001.xhtml', message: 'image a.png referenced by "One" is not among the files of the book' },
      { code: 'content', path: 'text/ch00001.xhtml', message: '"One" links to b.xhtml, which is not in the book' },
    ])
  })

  it('that differ only in case are reported', () => {
    expect(write(book({ resources: ['a.bin', 'A.bin'].map((href) => ({ href, bytes: PNG })) })).warnings).toEqual([{ code: 'resource', path: 'A.bin', message: 'a.bin and A.bin differ only in case or accents; some readers open the wrong one' }])
  })

  it('do without an icon that is gone, but not without a stylesheet', () => {
    const { page, warnings } = write(withPage({ headLinks: [{ rel: 'icon', href: 'gone.png' }, { href: 'lost.txt' }, { rel: 'help', href: 'https://x.test/' }, { rel: 'help', href: '#top' }, { rel: 'contents', href: 'nav.xhtml' }] }))
    expect(page.match(/<link.*/g)).toEqual(['<link rel="help" href="https://x.test/"/>', '<link rel="help" href="#top"/>', '<link rel="contents" href="../nav.xhtml"/>'])
    expect(warnings.map(({ code, path }) => [code, path])).toEqual([['resource', 'text/ch00001.xhtml'], ['resource', 'text/ch00001.xhtml']])
    expect(warnings[0].message).toBe('chapter "One" head link gone.png is not among chapters or resources; dropped')
  })
})

describe('the cover', () => {
  const cover = (bytes: string, more: Partial<EpubSpec> = {}, given = {}) => {
    const { opf, warnings } = write(book({ ...more, cover: { bytes: strToU8(bytes, true), ...given } }))
    const [, href, type] = /<item id="cover-image" href="([^"]*)" media-type="([^"]*)" properties="cover-image"\/>/.exec(opf)!
    return { href, type, warnings }
  }

  it('is known by its first bytes', () => {
    const kinds = { png: '\x89PNG\r\n', gif: 'GIF89a', webp: 'RIFF\x10\0\0\0WEBPVP8 ', jpg: '\xff\xd8\xff\xe0', svg: '<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>' }
    for (const [name, bytes] of Object.entries(kinds)) {
      const type = { jpg: 'image/jpeg', svg: 'image/svg+xml' }[name] ?? `image/${name}`
      expect(cover(bytes)).toEqual({ href: `images/cover.${name}`, type, warnings: [] })
    }
  })

  it('counts as a JPEG with a warning if they say nothing', () => {
    for (const bytes of ['RIFF\x10\0\0\0WAVEfmt ', 'xxxxxxxxWEBP', 'BM']) {
      expect(cover(bytes)).toEqual({ href: 'images/cover.jpg', type: 'image/jpeg', warnings: [{ code: 'resource', path: '', message: 'the cover is no kind of picture Spine knows; written as a JPEG. Give it a mediaType' }] })
    }
    expect(cover('BM', { coverHref: 'art/old' })).toMatchObject({ href: 'art/old', type: 'image/jpeg' })
  })

  it('goes where the old one was, unless something else is there now', () => {
    const png = '\x89PNG'
    expect(cover(png, { coverHref: 'art/old.png' }).href).toBe('art/old.png')
    expect(cover(png, { coverHref: 'art/old.png', resources: [{ href: 'art/old.png', bytes: PNG }] })).toMatchObject({ href: 'art/old.png', warnings: [{ code: 'resource', path: 'art/old.png', message: 'cover replaces resource at art/old.png' }] })
    expect(cover(png, { coverHref: 'art/old', resources: [{ href: 'art/old', mediaType: 'text/css', bytes: PNG }] }).href).toBe('images/cover.png')
    expect(cover(png, { coverHref: 'art/old', resources: [{ href: 'art/old', bytes: PNG }] }).href).toBe('images/cover.png')
  })

  it('may contradict its name, which a warning says; a name without an ending says nothing', () => {
    const replaced = (href: string) => cover('\x89PNG', { resources: [{ href, mediaType: 'image/jpeg', bytes: PNG }] }, { href }).warnings.map((w) => w.message)
    expect(replaced('a.jpg')).toEqual(['cover replaces resource at a.jpg; the name says image/jpeg, the picture is image/png'])
    expect(replaced('a')).toEqual(['cover replaces resource at a'])
  })
})

it('an old doctype is replaced as a whole, also behind letters that get longer in lower case', () => {
  const page = (doctype: string) => `<!-- İİİ -->${doctype}<html></html>`
  expect(withHtml5Doctype(page('<!DOCTYPE html PUBLIC "x" "y">'))).toBe(page('<!DOCTYPE html>'))
})

describe('a spec that cannot make a book', () => {
  // `unknown`: these come from outside TypeScript
  const thrown = (spec: unknown, options?: unknown): string => {
    try { writeEpub(spec as EpubSpec, options as WriteOptions) } catch (e) { return isSpineError(e) ? `${e.code}: ${e.message}` : String(e) }
    return 'nothing'
  }
  const chapter = (more: object) => ({ ...book(), chapters: [{ title: 'One', content: { text: 'a' }, ...more }] })
  const meta = (more: object) => ({ ...book(), metadata: { title: 'T', ...more } })
  const nested = (levels: number, wrap: (inner: object[]) => object): object[] => (levels === 0 ? [] : [wrap(nested(levels - 1, wrap))])
  const headings = (levels: number) => nested(levels, (children) => ({ label: 'a', href: '', children }))
  const refined = (levels: number) => nested(levels, (refinements) => ({ property: 'p', value: 'v', refinements }))

  it('is refused with the name of the field and what it takes', () => {
    const block = (more: object) => chapter({ content: [{ kind: 'paragraph', ...more }] })
    const cell = (more: object) => block({ kind: 'table', table: { rows: [{ cells: [more] }] } })
    const cases: [unknown, string][] = [
      [null, 'spec must be an object'],
      [{ chapters: [] }, 'metadata must be an object'],
      [meta({ title: 1 }), 'metadata.title must be a string'],
      [meta({ language: 1 }), 'metadata.language must be a string'],
      [meta({ authors: 'Ann' }), 'metadata.authors must be an array'],
      [meta({ authors: [{}] }), 'metadata.authors[0].name must be a string'],
      [meta({ contributors: [{ name: 'A', role: 1 }] }), 'metadata.contributors[0].role must be a string'],
      [meta({ subjects: [1] }), 'metadata.subjects[0] must be an object'],
      [meta({ titles: ['A'] }), 'metadata.titles[0] must be an object'],
      [meta({ titles: [{ value: 'A', displaySeq: 1.5 }] }), 'metadata.titles[0].displaySeq must be a whole number'],
      [meta({ authors: [{ name: 'A', otherRoles: [1] }] }), 'metadata.authors[0].otherRoles must be an array of strings'],
      [meta({ authors: [{ name: 'A', refinements: [{ property: 'x' }] }] }), 'metadata.authors[0].refinements[0].value must be a string'],
      [meta({ authors: [{ name: 'A', refinements: [{ property: 'x', value: 'y', scheme: 1 }] }] }), 'metadata.authors[0].refinements[0].scheme must be a string'],
      [meta({ authors: [{ name: 'A', refinements: refined(21) }] }), `metadata.authors[0].refinements${'[0].refinements'.repeat(21)} must be refinements at most 20 levels deep`],
      [meta({ dublinCore: [] }), 'metadata.dublinCore must be an object'],
      [meta({ dublinCore: { source: [{}] } }), 'metadata.dublinCore.source[0].value must be a string'],
      [meta({ links: [{ rel: 'x' }] }), 'metadata.links[0].href must be a string'],
      [meta({ namedMeta: [{ name: 'x' }] }), 'metadata.namedMeta[0].content must be a string'],
      [meta({ refinedProperties: [{ property: 'x' }] }), 'metadata.refinedProperties[0].value must be a string'],
      [meta({ properties: { a: ['b', 1] } }), 'metadata.properties.a must be a string or an array of strings'],
      [meta({ identifier: {} }), 'metadata.identifier.value must be a string'],
      [meta({ identifier: { value: 'a', scheme: 1 } }), 'metadata.identifier.scheme must be a string'],
      [meta({ series: { name: 'S', index: NaN } }), 'metadata.series.index must be a string or a number'],
      [meta({ series: { name: 'S', alsoCalibre: 'no' } }), 'metadata.series.alsoCalibre must be true or false'],
      [meta({ pageProgression: 'up' }), "metadata.pageProgression must be 'ltr' or 'rtl' or 'default'"],
      [meta({ accessibility: [] }), 'metadata.accessibility must be an object'],
      [meta({ accessibility: { hazard: [1] } }), 'metadata.accessibility.hazard must be an array of strings'],
      [chapter({ title: 1 }), 'chapters[0].title must be a string'],
      [chapter({ dir: 'up' }), "chapters[0].dir must be 'ltr' or 'rtl' or 'auto'"],
      [chapter({ linear: 'no' }), 'chapters[0].linear must be true or false'],
      [chapter({ content: 'text' }), 'chapters[0].content must be blocks, { text }, { xhtml }, or { bytes }'],
      [chapter({ content: undefined }), 'chapters[0].content must be blocks, { text }, { xhtml }, or { bytes }'],
      [chapter({ cssHrefs: 'a.css' }), 'chapters[0].cssHrefs must be an array'],
      [chapter({ headLinks: [{}] }), 'chapters[0].headLinks[0].href must be a string'],
      [chapter({ inlineStyles: [{}] }), 'chapters[0].inlineStyles[0].css must be a string'],
      [chapter({ headMetadata: [{ name: 1 }] }), 'chapters[0].headMetadata[0].name must be a string'],
      [chapter({ headMetadata: [{ attributes: { a: 1 } }] }), 'chapters[0].headMetadata[0].attributes.a must be a string'],
      [chapter({ htmlAttributes: { a: 1 } }), 'chapters[0].htmlAttributes.a must be a string'],
      [chapter({ tocChildren: [{ title: 1 }] }), 'chapters[0].tocChildren[0].title must be a string'],
      [chapter({ tocChildren: nested(99, (tocChildren) => ({ title: 'A', content: { text: 'a' }, tocChildren })) }), `chapters${'[0].tocChildren'.repeat(100)} must be nested less than 100 levels deep`],
      [block({ kind: 1 }), 'chapters[0].content[0].kind must be a string'],
      [block({ inlines: [{ text: 1 }] }), 'chapters[0].content[0].inlines[0].text must be a string'],
      [block({ anchors: [1] }), 'chapters[0].content[0].anchors must be an array of strings'],
      [block({ attrs: { lang: 1 } }), 'chapters[0].content[0].attrs.lang must be a string'],
      [block({ kind: 'figure', figure: { caption: [] } }), 'chapters[0].content[0].figure.images must be an array'],
      [block({ kind: 'figure', figure: { images: [] } }), 'chapters[0].content[0].figure.caption must be an array'],
      [block({ kind: 'table', table: {} }), 'chapters[0].content[0].table.rows must be an array'],
      [block({ kind: 'table', table: { rows: [{}] } }), 'chapters[0].content[0].table.rows[0].cells must be an array'],
      [cell({}), 'chapters[0].content[0].table.rows[0].cells[0].inlines must be an array'],
      [cell({ inlines: [], tables: [{}] }), 'chapters[0].content[0].table.rows[0].cells[0].tables[0].rows must be an array'],
      [cell({ inlines: [], tablesAt: 0 }), 'chapters[0].content[0].table.rows[0].cells[0].tablesAt must be an array'],
      [{ ...book(), resources: [{}] }, 'resources[0].href must be a string'],
      [{ ...book(), resources: [{ href: 'a', bytes: 'text' }] }, 'resources[0].bytes must be a Uint8Array'],
      [{ ...book(), containerEntries: [{ href: 'META-INF/a' }] }, 'containerEntries[0].bytes must be a Uint8Array'],
      [{ ...book(), cover: { bytes: 'text' } }, 'cover.bytes must be a Uint8Array'],
      [{ ...book(), encryptionXml: '<x/>' }, 'encryptionXml must be a Uint8Array'],
      [{ ...book(), navHref: 1 }, 'spec.navHref must be a string'],
      [{ ...book(), toc: [{ href: 'a' }] }, 'toc[0].label must be a string'],
      [{ ...book(), pageList: [{ label: 'a' }] }, 'pageList[0].href must be a string'],
      [{ ...book(), landmarks: [{ label: 'a', href: 'b', epubType: 1 }] }, 'landmarks[0].epubType must be a string'],
      [{ ...book(), toc: headings(100) }, `toc${'[0].children'.repeat(100)} must be nested less than 100 levels deep`],
      [{ ...book(), target: 'epub1' }, "target must be 'epub3+ncx' or 'epub3' or 'epub2'"],
      [{ ...book(), packageDir: 'up' }, "packageDir must be 'ltr' or 'rtl' or 'auto'"],
      ...[{ width: 5 }, { width: '5', height: 6 }, { width: 5, height: 0 }, { width: Infinity, height: 6 }].map((fixedLayout): [unknown, string] => [{ ...book(), fixedLayout }, 'fixedLayout must be a width and a height in numbers']),
    ]
    for (const [spec, message] of cases) expect(thrown(spec)).toBe(`invalid_spec: invalid epub spec: ${message}`)
    expect(thrown(meta({ authors: [{ name: 'A', refinements: refined(20) }] }))).toBe('nothing')
    expect(thrown({ ...book(), toc: headings(99) })).toBe('nothing')
    for (const packageDir of ['ltr', 'rtl', 'auto'] as const) expect(write(book({ packageDir })).opf).toContain(` dir="${packageDir}">`)
  })

  it('is refused for a number in the place of anything else, wherever it stands', () => {
    const refinement = () => ({ property: 'p', value: 'v', language: 'l', scheme: 's', href: 'h', mediaType: 'm' })
    const more = { language: 'l', fileAs: 'f', role: 'r', type: 't', scheme: 's', refinements: [refinement()] }
    const cell = { inlines: [{ text: 't' }], tables: [{ rows: [{ cells: [{ inlines: [{ text: 't' }] }] }] }] }
    const lists = (names: string[], entry: object) => Object.fromEntries(names.map((name) => [name, [structuredClone(entry)]]))
    const full = {
      metadata: {
        title: 't', language: 'l', publisher: 'p', date: 'd', modified: 'm', description: 'd', rights: 'r', languages: ['l'], properties: { a: ['b'] }, dublinCore: { type: [{ value: 'v' }] },
        ...lists(['authors', 'contributors', 'collections'], { name: 'n', position: '1', ...more }),
        ...lists(['titles', 'identifiers', 'publishers', 'dates', 'descriptions', 'subjects', 'rightsEntries'], { value: 'v', ...more }),
        links: [{ rel: 'r', href: 'h', mediaType: 'm', properties: ['p'], refinements: [refinement()] }], namedMeta: [{ name: 'n', content: 'c' }],
        refinedProperties: [{ property: 'p', value: 'v', refinements: [refinement()] }],
      },
      chapters: [{
        title: 't', href: 'h', mediaType: 'm', language: 'l', documentTitle: 'd', epubPrefix: 'e', viewport: 'v', linear: true, excludeFromToc: true,
        cssHrefs: ['c'], manifestProperties: ['m'], spineProperties: ['s'], htmlAttributes: { a: 'b' }, headAttributes: { a: 'b' }, bodyAttributes: { a: 'b' },
        headLinks: [{ href: 'h' }], headMetadata: [{ name: 'n', attributes: { a: 'b' } }], inlineStyles: [{ css: 'c' }], refinements: [refinement()],
        content: [
          { kind: 'paragraph', epubType: 'e', anchors: ['a'], inlines: [{ text: 't', href: 'h', src: 's', alt: 'a', title: 't', epubType: 'e' }] },
          { kind: 'table', table: { rows: [{ cells: [cell] }] } }, { kind: 'figure', figure: { images: [{ alt: 'a' }], caption: [{ text: 't' }] } },
        ],
      }],
      resources: [{ href: 'h', mediaType: 'm', fallbackHref: 'f', mediaOverlayHref: 'o', properties: ['p'], refinements: [refinement()] }],
      cover: { href: 'h', mediaType: 'm' }, fixedLayout: { width: 5, height: 6 },
      toc: [{ label: 'l', href: 'h', epubType: 'e', children: [{ label: 'l', href: 'h' }] }],
      navHref: 'n', coverHref: 'c', packagePrefix: 'p', packageLanguage: 'l',
    }
    const refusals = (at: string, holder: Record<string, unknown>, key: string): [string, string][] => {
      const value = holder[key]
      holder[key] = 1
      const said = /^invalid_spec: invalid epub spec: (.*) must be /.exec(thrown(full))?.[1] ?? 'nothing'
      holder[key] = value
      if (typeof value === 'number') return [] // 1 is one
      const inside = typeof value === 'object' && value !== null ? Object.keys(value).flatMap((name) => refusals(Array.isArray(value) ? `${at}[${name}]` : `${at}.${name}`, value as Record<string, unknown>, name)) : []
      return [[at, said], ...inside]
    }
    for (const key of Object.keys(full)) {
      for (const [at, said] of refusals(key, full, key)) {
        // a list of plain texts is refused as a whole, and what stands alone in the spec is named with it
        expect([at, at.replace(/\[\d+\]$/, ''), `spec.${at}`]).toContain(said)
      }
    }
  })

  it('may have `null` for what it leaves out, as JSON of other languages does', () => {
    const chapters = [{ title: 'A', content: { text: 'a' } }, { title: 'B', content: [p('b')] }]
    const authors = [{ name: 'Ann' }, { name: 'Ben' }]
    const metadata = { title: 'Small', authors, identifier: { value: 'x' } }
    const nulls = { metadata: { ...metadata, authors: [{ ...authors[0], fileAs: null, role: null }, authors[1]], language: null, dates: null }, chapters: [chapters[0], { ...chapters[1], href: null, tocChildren: null }], cover: null, toc: null }
    expect(writeEpub(nulls as unknown as EpubSpec)).toEqual(writeEpub({ metadata, chapters }))
    for (const list of ['chapters', 'resources', 'containerEntries']) expect(() => writeEpub({ metadata, chapters, [list]: [,] } as unknown as EpubSpec), list).toThrow(`invalid epub spec: ${list}[0] must be an object`)
    expect(() => writeEpub({ metadata, chapters: [{ title: 'A', content: [,] as unknown as Block[] }] })).toThrow('chapters[0].content[0] must be an object')
    // a gap in a list stays one
    const gap = [, { name: 'Ann', role: null }] as unknown as typeof authors
    expect(writeEpub({ metadata: { title: 'T', authors: gap }, chapters })).toEqual(writeEpub({ metadata: { title: 'T', authors: [, { name: 'Ann' }] as typeof authors }, chapters }))
  })

  it('is refused if its parts do not fit together', () => {
    const files = (href: string) => ({ ...book(), containerEntries: [{ href, bytes: PNG }] })
    const cases: [unknown, string][] = [
      [meta({ title: ' ' }), 'metadata.title is required'],
      [{ ...book(), chapters: [] }, 'at least one chapter is required'],
      [chapter({ htmlAttributes: { 'xlink:href': 'a' } }), 'html attribute name is not safe XML: xlink:href'],
      [chapter({ bodyAttributes: { xmlns: 'a' } }), 'body attribute name is not safe XML: xmlns'],
      [chapter({ headAttributes: { 'a b': 'a' } }), 'head attribute name is not safe XML: a b'],
      [chapter({ htmlAttributes: { DIR: 'ltr' } }), 'html attribute DIR is managed by writeEpub'],
      [chapter({ headMetadata: [{ attributes: { content: 'a' } }] }), 'head meta attribute content is managed by writeEpub'],
      [chapter({ headLinks: [{ href: 'a', attributes: { rel: 'a' } }] }), 'head link attribute rel is managed by writeEpub'],
      [chapter({ inlineStyles: [{ css: '', attributes: { media: 'a' } }] }), 'head style attribute media is managed by writeEpub'],
      [chapter({ headLinks: [{ href: '' }] }), 'chapter "One" has a head link without href'],
      [chapter({ href: 'a.xhtml.txt' }), 'chapter href must end in .xhtml/.html/.htm: a.xhtml.txt'],
      [{ ...book(), navHref: 'a.xhtml.txt' }, 'navHref must end in .xhtml/.html/.htm: a.xhtml.txt'],
      [{ ...book(), navHref: '../nav.xhtml' }, 'nav path must be a clean archive path: ../nav.xhtml'],
      [{ ...book(), cover: { href: '../a.png' } }, 'cover path must be a clean archive path: ../a.png'],
      [{ ...book(), resources: [{ href: 'https://x.test/a', bytes: PNG }] }, 'resource path must be inside the archive: https://x.test/a'],
      [chapter({ href: 'https://x.test/a.xhtml' }), 'chapter path must be inside the archive: https://x.test/a.xhtml'],
      [chapter({ href: `${'a'.repeat(5000)}.xhtml` }), `chapter path is too long: ${'a'.repeat(80)}…`],
      [{ ...book(), resources: [{ href: '', bytes: PNG }] }, 'resource.href is required'],
      [{ ...book(), resources: [{ href: 'a.css' }] }, 'resource a.css has no bytes'],
      [{ ...book(), cover: {} }, 'cover needs bytes or an href referencing a resource'],
      [{ ...book(), cover: { bytes: PNG, href: '' } }, 'cover path must be a clean archive path: '],
      [{ ...book(), cover: { bytes: PNG, href: '../a.png' } }, 'cover path must be a clean archive path: ../a.png'],
      [files('a.xml'), 'container entry must be below META-INF and cannot replace container.xml: a.xml'],
      [files('META-INF/container.xml'), 'container entry path is owned by writeEpub: META-INF/container.xml'],
      [files('META-INF/Container.XML'), 'container entry must be below META-INF and cannot replace container.xml: META-INF/Container.XML'],
      [files('META-INF/encryption.xml'), 'use encryptionXml for META-INF/encryption.xml'],
      [files('META-INF/signatures.xml'), 'META-INF/signatures.xml cannot be authored because writeEpub does not create valid signatures/hashes'],
      [files('META-INF/manifest.xml'), 'META-INF/manifest.xml cannot be authored because writeEpub does not create valid signatures/hashes'],
    ]
    for (const [spec, message] of cases) expect(thrown(spec)).toBe(`invalid_spec: invalid epub spec: ${message}`)
    const entry = { href: 'META-INF/a.xml', bytes: PNG }
    expect(thrown({ ...book(), containerEntries: [entry, entry] })).toBe('duplicate_href: duplicate archive path: META-INF/a.xml')
  })

  it('is refused if a cover, stylesheet, fallback, or overlay is not in it', () => {
    expect(thrown({ ...book(), resources: [{ href: 'b.png', bytes: PNG }], cover: { href: 'a.png' } })).toBe('unresolved_reference: cover.href a.png is not among resources')
    expect(thrown(chapter({ cssHrefs: ['a.css'] }))).toBe('unresolved_reference: chapter "One" links stylesheet a.css which is not among resources')
    expect(thrown(chapter({ content: { xhtml: '<p>a</p>' }, cssHrefs: ['a.css'] }))).toMatch(/^unresolved_reference: /)
    expect(thrown(chapter({ headLinks: [{ rel: 'Stylesheet', href: 'a.css' }] }))).toBe('unresolved_reference: chapter "One" head link a.css is not among chapters or resources')
    expect(thrown(chapter({ fallbackHref: 'a' }))).toBe('unresolved_reference: fallback target a is not among chapters or resources')
    expect(thrown(chapter({ mediaOverlayHref: 'a' }))).toBe('unresolved_reference: media-overlay target a is not among chapters or resources')
  })

  it('or options that cannot be, are refused as well', () => {
    const refused = (options: unknown) => thrown(book(), options)
    expect(refused(1)).toBe('invalid_input: write options: must be an object')
    for (const compressionLevel of [-1, 10, 1.5]) expect(refused({ compressionLevel })).toBe(`invalid_input: write options: compressionLevel must be 0 to 9, got ${compressionLevel}`)
    expect(refused({ prettyPrint: 'no' })).toBe('invalid_input: write options: prettyPrint must be true or false')
    expect(refused({ onWarning: true })).toBe('invalid_input: write options: onWarning must be a function')
    const moved = { target: 'spec.target', fixedLayout: 'spec.fixedLayout', accessibility: 'spec.metadata.accessibility', deterministic: 'always on; metadata.modified sets a date' }
    for (const [name, now] of Object.entries(moved)) expect(refused({ [name]: {} })).toBe(`invalid_input: ${name} is now ${now}`)
    for (const compressionLevel of [0, 9]) expect(refused({ compressionLevel, prettyPrint: true })).toBe('nothing')
  })
})
