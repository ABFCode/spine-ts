// Found by a second review of reading and rewriting, with invented and real books.
import { describe, expect, it } from 'vitest'
import { blocksToText, blockToText, parse, type Block } from './engine'
import { bookToSpec, writeEpub, type BookToSpecOptions, type EpubSpec } from '../src/write'
import { CONTAINER_XML, makeZip } from './helpers'

const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>P</title></head><body>${body}</body></html>`
interface Parts { version?: string; metadata?: string; manifest?: string; spine?: string; nav?: string; pages?: Record<string, string>; files?: Record<string, string | Uint8Array> }
function source({ version = '3.0', metadata = '', manifest = '', spine, nav, pages = { 'a.xhtml': '<p>a</p>' }, files = {} }: Parts = {}): Uint8Array {
  const names = Object.keys(pages)
  return makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" version="${version}" unique-identifier="uid"><metadata><dc:title>T</dc:title><dc:language>en</dc:language><dc:identifier id="uid">urn:x:1</dc:identifier>${metadata}</metadata><manifest>${names.map((name, i) => `<item id="p${i}" href="${name}" media-type="application/xhtml+xml"/>`).join('')}${nav === undefined ? '' : '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'}${manifest}</manifest><spine>${spine ?? names.map((_, i) => `<itemref idref="p${i}"/>`).join('')}</spine></package>`,
    ...(nav === undefined ? {} : { 'OEBPS/nav.xhtml': page(`<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc"><ol>${nav}</ol></nav>`) }),
    ...Object.fromEntries(names.map((name) => [`OEBPS/${name}`, page(pages[name])])),
    ...files,
  })
}
function rewrite(bytes: Uint8Array, options?: BookToSpecOptions) {
  const messages: string[] = []
  const onWarning = ({ message }: { message: string }) => messages.push(message)
  const written = writeEpub(bookToSpec(parse(bytes), { ...options, onWarning }), { onWarning })
  const book = parse(written)
  return { written, book, messages, opf: book.openTextResource(book.rootfilePath)! }
}
const body = (html: string, version?: string) => source({ version, pages: { 'a.xhtml': html } })
const textOf = (bytes: Uint8Array) => blocksToText(parse(bytes).blocks(0))
const rebuilt = (bytes: Uint8Array) => rewrite(bytes, { documents: 'rebuild' }).book.blocks(0)
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47])

describe('pages rebuilt from blocks', () => {
  it.each([
    ['what stands between two items', '<ol><li><p>one</p><p>more</p></li><li>two<ul><li>x</li></ul></li><li>three<pre>code</pre></li><li>four</li></ol>'],
    ['lists in lists', '<ol><li>one<ol><li><p>a</p><p>more</p></li><li>b</li></ol></li><li>two</li></ol>'],
  ])('keep the numbers of a list in EPUB2: %s', (_name, html) => {
    const bytes = body(html, '2.0')
    expect(blocksToText(rebuilt(bytes))).toBe(textOf(bytes))
    expect(rewrite(bytes, { documents: 'rebuild' }).book.openTextResource('OEBPS/a.xhtml')).not.toMatch(/start=|value=/)
  })

  it('write the number out in EPUB2 where a list cannot start with it', () => {
    expect(blocksToText(rebuilt(body('<ol start="5"><li>five</li><li>six</li></ol>', '2.0')))).toBe('- 5. five\n\n- 6. six')
    expect(blocksToText(rebuilt(body('<ol><li>one</li></ol><h2>Part</h2><ol start="2"><li>two</li></ol>', '2.0')))).toBe('1. one\n\nPart\n\n- 2. two')
    expect(blocksToText(rebuilt(body('<ol start="5"><li>five</li></ol>')))).toBe('5. five')
  })

  it.each(['<pre>1. e4 e5\n2. Nf3   Nc6</pre>', 'a<pre>x\ny</pre>b', '<pre>x\ny</pre><pre>z\n w</pre>', 'one<br/>two', '<pre>  so<a href="#a">[1]</a> it\n   goes</pre>', 'a<pre>x\n   y</pre>b', '<b>a</b><pre>x\n\ny</pre>', '<pre><b>bo\nld</b> <a href="#a">li\nnk</a></pre>'])('keep the lines of a table cell: %s', (cell) => {
    const bytes = body(`<table><tr><td>${cell}</td><td>next</td></tr></table>`)
    expect(blocksToText(rebuilt(bytes))).toBe(textOf(bytes))
  })

  it('keep a `<pre>` in a cell to its own lines', () => {
    const { book } = rewrite(body('<table><tr><td>some words<pre>a\n   b</pre><img src="i.png" alt=""/></td></tr></table>'), { documents: 'rebuild' })
    expect(book.openTextResource('OEBPS/a.xhtml')).toContain('<td>some words<pre>a\n   b</pre>')
  })

  it('keep the indent after a `<br/>` in the `<pre>` of a cell', () => {
    const bytes = body('<table><tr><td><pre>a<br/>   b</pre></td></tr></table>')
    expect(rebuilt(bytes)).toEqual(parse(bytes).blocks(0))
  })

  it('keep a figure of EPUB2 as one block', () => {
    const bytes = source({ version: '2.0', pages: { 'a.xhtml': '<p>before</p><figure><img src="i.png" alt="A map"/><figcaption>Figure 1</figcaption></figure><p>after</p>' }, manifest: '<item id="i" href="i.png" media-type="image/png"/>', files: { 'OEBPS/i.png': PNG } })
    expect(rebuilt(bytes).map((block) => blockToText(block))).toEqual(['before', 'A map\nFigure 1', 'after'])
  })

  it('hold blocks of a kind that is not known yet, and line breaks in a text', () => {
    const content = [{ kind: 'callout' as 'paragraph', inlines: [{ kind: 'text', text: 'new\nkind' }] }] as Block[]
    const book = parse(writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'A', content }] }))
    expect(blocksToText(book.blocks(0))).toBe('new\nkind')
  })
})

describe('metadata about metadata', () => {
  const metadata =
    '<meta property="dcterms:conformsTo" id="conf">EPUB Accessibility 1.1 - WCAG 2.1 Level AA</meta>' +
    '<meta property="a11y:certifiedBy" refines="#conf" id="by">Cert Org</meta><meta property="a11y:certifierCredential" refines="#by">Gold</meta>' +
    '<link rel="a11y:certifierReport" refines="#by" href="https://x.test/report" media-type="text/html"/>' +
    '<dc:creator id="c">Ann</dc:creator><link rel="schema:sameAs" refines="#c" href="https://x.test/ann"/>' +
    '<dc:identifier id="isbn">9780000000002</dc:identifier><meta property="identifier-type" refines="#isbn" scheme="onix:codelist5">15</meta>' +
    '<meta property="belongs-to-collection" id="col">Set</meta><meta property="collection-type" refines="#col">set</meta><meta property="dcterms:identifier" refines="#col">urn:x:set</meta>' +
    '<link rel="dcterms:conformsTo" href="https://x.test/a11y" id="link"/><meta property="a11y:certifiedBy" refines="#link">Other Org</meta>'

  it('is read, and stays in a rewritten book', () => {
    const { book, opf } = rewrite(source({ metadata }))
    for (const { metadata: read } of [parse(source({ metadata })), book]) {
      expect(read.refinedProperties).toEqual([{ property: 'dcterms:conformsTo', value: 'EPUB Accessibility 1.1 - WCAG 2.1 Level AA', refinements: [
        { property: 'a11y:certifiedBy', value: 'Cert Org', refinements: [{ property: 'a11y:certifierCredential', value: 'Gold' }, { property: 'a11y:certifierReport', value: '', href: 'https://x.test/report', mediaType: 'text/html' }] },
      ] }])
      expect(read.creators[0].refinements).toEqual([{ property: 'schema:sameAs', value: '', href: 'https://x.test/ann' }])
      expect(read.identifiers.at(-1)).toMatchObject({ scheme: '15', authority: 'onix:codelist5' })
      expect(read.collections[0]).toMatchObject({ type: 'set', refinements: [{ property: 'dcterms:identifier', value: 'urn:x:set' }] })
      expect(read.links[0].refinements).toEqual([{ property: 'a11y:certifiedBy', value: 'Other Org' }])
    }
    expect(opf).toMatch(/<meta property="dcterms:conformsTo" id="(\w+)">[^<]*<\/meta>\s*<meta refines="#\1" property="a11y:certifiedBy" id="(\w+)">Cert Org<\/meta>\s*<meta refines="#\2" property="a11y:certifierCredential">Gold/)
    // a value that was changed has none
    const spec = bookToSpec(book)
    spec.metadata.properties!['dcterms:conformsTo'] = 'other'
    expect(parse(writeEpub(spec)).metadata.refinedProperties).toBeUndefined()
  })

  it('is not followed in circles or without end', () => {
    const circle = '<meta property="a" id="a" refines="#b">1</meta><meta property="b" id="b" refines="#a">2</meta><meta property="c" id="c" refines="#c">3</meta>'
    const chain = '<meta property="top" id="r0">0</meta>' + Array.from({ length: 30_000 }, (_, i) => `<meta property="x" id="r${i + 1}" refines="#r${i}">v</meta>`).join('')
    const { metadata } = rewrite(source({ metadata: circle + chain })).book
    expect(JSON.stringify(metadata.refinedProperties).match(/"x"/g)!.length).toBeLessThan(12)
  })

  it('names what EPUB2 cannot hold', () => {
    const spec: EpubSpec = { ...bookToSpec(parse(source({ metadata })), { documents: 'rebuild' }), target: 'epub2' }
    const messages: string[] = []
    writeEpub(spec, { onWarning: ({ message }) => messages.push(message) })
    expect(messages.join()).toContain('refinements')
  })
})

it('writes many refined properties fast, each with its own', () => {
  const metadata = Array.from({ length: 40_000 }, (_, i) => `<meta property="x:p" id="i${i}">same</meta><meta property="x:n" refines="#i${i}">${i}</meta>`).join('')
  const start = performance.now()
  const { refinedProperties } = rewrite(source({ metadata })).book.metadata
  expect(performance.now() - start).toBeLessThan(5000)
  expect(refinedProperties!.map(({ refinements }) => refinements[0].value)).toEqual(Array.from({ length: 40_000 }, (_, i) => String(i)))
})

it('does not take a link for a name to sort by', () => {
  const metadata = '<dc:creator id="c">Ann B</dc:creator><meta refines="#c" property="file-as">B, Ann</meta><link refines="#c" rel="file-as" href="https://x.test/"/>'
  expect(rewrite(source({ metadata })).book.metadata.creators[0]).toMatchObject({ fileAs: 'B, Ann', refinements: [{ property: 'file-as', href: 'https://x.test/' }] })
})

describe('identifiers', () => {
  it('may have the value of the book’s own', () => {
    const metadata = '<dc:identifier opf:scheme="calibre">urn:x:1</dc:identifier><dc:identifier opf:scheme="ISBN">9780000000002</dc:identifier>'
    expect(rewrite(source({ metadata })).book.metadata.identifiers.map(({ value, scheme }) => [value, scheme])).toEqual([['urn:x:1', ''], ['urn:x:1', 'calibre'], ['9780000000002', 'ISBN']])
  })

  it('are not blank', () => {
    const make = (metadata: Partial<EpubSpec['metadata']>) => parse(writeEpub({ metadata: { title: 'T', ...metadata }, chapters: [{ title: 'A', content: { text: 'a' } }] })).uniqueIdentifier
    expect(make({ identifier: { value: ' ' } })).toMatch(/^urn:spine:/)
    expect(make({ identifiers: [{ value: '' }, { value: 'x' }] })).toBe('x')
  })
})

describe('entries that lead nowhere', () => {
  it('are left out of the contents list: other sites, and the contents page itself', () => {
    const nav = '<li><a href="a.xhtml">A</a></li><li><a href="nav.xhtml">Contents</a></li><li><a href="https://x.test/">Site</a></li>'
    const { book, messages } = rewrite(source({ nav }))
    expect(book.toc.map(({ href }) => href)).toEqual(['OEBPS/a.xhtml'])
    expect(messages).toEqual([expect.stringContaining('"Contents" points to OEBPS/nav.xhtml, which is not in the reading order'), expect.stringContaining('"Site" points to https://x.test/')])
  })
})

describe('paths', () => {
  it('of the manifest may name a place in the page', () => {
    const bytes = source({ pages: {}, manifest: '<item id="a" href="a.xhtml#start" media-type="application/xhtml+xml"/>', spine: '<itemref idref="a"/>', files: { 'OEBPS/a.xhtml': page('<p id="start">text</p>') } })
    expect(rewrite(bytes).book.spine.map(({ href }) => href)).toEqual(['OEBPS/a.xhtml'])
  })

  it('that cannot be written get another name', () => {
    const bytes = source({ nav: '<li><a href="../META-INF/a.xhtml#x">A</a></li>', pages: {}, manifest: '<item id="a" href="../META-INF/a.xhtml" media-type="application/xhtml+xml"/><item id="i" href="../7" media-type="image/png"/>', spine: '<itemref idref="a"/>', files: { 'META-INF/a.xhtml': page('<p id="x">text</p>'), 7: PNG } })
    const { book, messages } = rewrite(bytes)
    expect([blocksToText(book.blocks(0)), book.toc[0].href]).toEqual(['text', 'page-1.xhtml#x'])
    expect(messages).toEqual(['the path of META-INF/a.xhtml cannot use the reserved META-INF directory; the page is now page-1.xhtml', expect.stringContaining('rebuilt'), 'the path of 7 needs a real file name; left out'])
  })

  it('that changed are followed by the links of all pages', () => {
    const manifest = '<item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="../7" media-type="application/xhtml+xml"/><item id="c" href="../META-INF/c.png" media-type="image/png"/>'
    const files = { 'OEBPS/a.xhtml': page('<p><a href="../7#x">on</a></p>'), 7: page('<p id="x"><a href="#x">here</a> <a href="OEBPS/a.xhtml">back</a></p>'), 'META-INF/c.png': PNG }
    const { book, messages } = rewrite(source({ pages: {}, manifest, spine: '<itemref idref="a"/><itemref idref="b"/><itemref idref="c"/>', files }))
    expect(book.spine.map(({ href }) => href)).toEqual(['OEBPS/a.xhtml', 'page-1.xhtml', 'page-2.png'])
    expect([0, 1].flatMap((i) => book.blocks(i)).flatMap((block) => block.inlines ?? []).map(({ href }) => href).filter(Boolean)).toEqual(['page-1.xhtml#x', 'page-1.xhtml#x', 'OEBPS/a.xhtml'])
    expect(messages).toHaveLength(3)
  })

  it('are found however the letters are composed', () => {
    const bytes = source({ pages: {}, manifest: '<item id="a" href="caf\u00e9.xhtml" media-type="application/xhtml+xml"/>', spine: '<itemref idref="a"/>', files: { 'OEBPS/cafe\u0301.xhtml': page('<p>text</p>') } })
    expect(textOf(bytes)).toBe('text')
  })
})

describe('covers', () => {
  it('are pictures of the book', () => {
    for (const src of ['https://x.test/logo.png', 'gone.png', 'data:image/png;base64,AAAA']) expect(parse(body(`<p><img src="${src}" alt=""/></p>`)).metadata.coverHref).toBe('')
    const bytes = source({ pages: {}, manifest: '<item id="c" href="c.xhtml" media-type="application/xhtml+xml" properties="cover-image"/>', spine: '<itemref idref="c"/>', files: { 'OEBPS/c.xhtml': page('<p>c</p>') } })
    expect(parse(bytes).cover()).toBeUndefined()
  })

  it('are known at the first rewriting, also when the manifest forgot them', () => {
    const { written } = rewrite(source({ nav: '<li><a href="a.xhtml">A</a></li>', pages: { 'a.xhtml': '<p><img src="pic.png" alt=""/></p>' }, files: { 'OEBPS/pic.png': PNG } }))
    expect(rewrite(written).written).toEqual(written)
  })
})

describe('a package', () => {
  const opf = (title: string, pages: string[]) => `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0"><metadata><dc:title>${title}</dc:title></metadata><manifest>${pages.map((name) => `<item id="${name}" href="${name}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest><spine>${pages.map((name) => `<itemref idref="${name}"/>`).join('')}</spine></package>`

  it('is named when there are several', () => {
    const rootfile = (path: string) => `<rootfile full-path="${path}" media-type="application/oebps-package+xml"/>`
    const book = parse(makeZip({ 'META-INF/container.xml': CONTAINER_XML.replace(/<rootfile .*\/>/, rootfile('a.opf') + rootfile('b.opf')), 'a.opf': opf('A', ['x']), 'b.opf': opf('B', ['x', 'y']), 'x.xhtml': page('<p>x</p>'), 'y.xhtml': page('<p>y</p>') }))
    expect(book.metadata.title).toBe('B')
    expect(book.warnings.map(({ code, message }) => [code, message])).toEqual([['container', expect.stringContaining('read b.opf, not a.opf')]])
  })

  it('over the size limit is reported', () => {
    const book = parse(source({ metadata: `<dc:description>${'x'.repeat(5000)}</dc:description>` }), { maxInflatedBytes: 3000 })
    expect(book.warnings.map(({ message }) => message)).toContain('the package file cannot be read, or is over the size limit')
  })

  it('has pages in its reading order', () => {
    const { book, messages } = rewrite(source({ spine: '<itemref idref="p0" linear="no"/>' }))
    expect(book.spine[0].linear).toBe(true)
    expect(messages).toEqual([expect.stringContaining('linear="no"')])
  })
})

it('a spec shares nothing with its book', () => {
  const metadata = '<dc:creator id="c">Ann</dc:creator><meta refines="#c" property="role">aut</meta><meta refines="#c" property="role">ill</meta>'
  const book = parse(source({ metadata, spine: '<itemref idref="p0" properties="page-spread-left"/>' }))
  const before = JSON.stringify([book.metadata, book.spine])
  const { chapters, metadata: copy } = bookToSpec(book)
  chapters[0].spineProperties!.push('x')
  const [author] = copy.authors!
  if (typeof author === 'object') author.otherRoles!.push('trl')
  expect(JSON.stringify([book.metadata, book.spine])).toBe(before)
})

it('a page says that it is UTF-8, also when no letter needs it', () => {
  const old = `<?xml version="1.0" encoding="iso-8859-1"?>${page('<p>plain</p>')}`
  for (const name of ['iso-8859-1', 'UTF8']) expect(rewrite(source({ files: { 'OEBPS/a.xhtml': old.replace('iso-8859-1', name) } })).book.openTextResource('OEBPS/a.xhtml')).toBe(old.replace('iso-8859-1', 'UTF-8'))
})

describe('what no test had noticed', () => {
  it('reads the direction of the package, old wrappers, and the lines of a description', () => {
    const { metadata: read, packageDir } = parse(source({ metadata: '<x-metadata><dc:source>S</dc:source></x-metadata><dc:description>one\n  two</dc:description><dc:rights>a\nb</dc:rights><dc:publisher>P\n  Q</dc:publisher>' }).slice())
    expect([read.dublinCore.source[0].value, read.description, read.rights, read.publisher, packageDir]).toEqual(['S', 'one\n  two', 'a\nb', 'P Q', ''])
    const auto = (dir: string) => parse(makeZip({ 'META-INF/container.xml': CONTAINER_XML, 'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" dir="${dir}"><metadata/><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="a"/></spine></package>`, 'OEBPS/a.xhtml': page('<p>a</p>') })).packageDir
    expect(['auto', 'RTL', 'up'].map(auto)).toEqual(['auto', 'rtl', ''])
  })

  it('keeps every role of a subject or publisher', () => {
    const metadata = '<dc:publisher id="p">P</dc:publisher><meta refines="#p" property="role">pbl</meta><meta refines="#p" property="role">dst</meta>'
    expect(rewrite(source({ metadata })).book.metadata.publishers[0]).toMatchObject({ role: 'pbl', otherRoles: ['dst'] })
  })

  it('does not say of a rebuilt page that it needs what blocks cannot hold', () => {
    const files = { 'OEBPS/a.xhtml': page('<p>a</p>') }
    const bytes = source({ pages: {}, manifest: '<item id="a" href="a.xhtml" media-type="application/xhtml+xml" properties="remote-resources scripted"/>', spine: '<itemref idref="a"/>', files })
    expect(bookToSpec(parse(bytes), { documents: 'rebuild' }).chapters[0].manifestProperties).toEqual([])
    expect(bookToSpec(parse(bytes)).chapters[0].manifestProperties).toEqual(['remote-resources', 'scripted'])
  })

  it('keeps the entries below one that says nothing', () => {
    const book = parse(source({ nav: '<li><a href="a.xhtml">A</a></li>' }))
    book.toc.push({ id: 'x', label: '', href: '', children: [{ id: 'y', label: 'Below', href: 'OEBPS/a.xhtml', children: [] }] })
    expect(bookToSpec(book).toc!.map(({ label }) => label)).toEqual(['A', 'Below'])
  })
})
