// Regressions from the December 2026 review: rewriting a readable book must
// neither throw, nor lose its identity, nor turn valid markup invalid.
import { describe, it, expect } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { parse } from '../src/book'
import { bookToSpec, type BookToSpecOptions } from '../src/write/fromBook'
import type { EpubSpec } from '../src/write/model'
import { writeEpub } from '../src/write/writeEpub'
import { blocksToXhtml, relativizeHref } from '../src/write/xhtmlWriter'
import { textToEpub } from '../src/read/text'
import { parseXhtmlBlocks } from '../src/xhtml'
import type { Warning } from '../src/types'
import { CONTAINER_XML, makeZip } from './helpers'

const X = 'application/xhtml+xml'
const LEGACY = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">'
const page = (body: string, head = '', doctype = '<!DOCTYPE html>', bodyAttrs = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>${doctype}<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>T</title>${head}</head><body${bodyAttrs}>${body}</body></html>`
const item = (id: string, href: string, type = X, rest = '') =>
  `<item id="${id}" href="${href}" media-type="${type}" ${rest}/>`
const link = (href: string, label: string, rest = '') => `<li><a href="${href}" ${rest}>${label}</a></li>`
const navPage = (toc: string, more = '') => page(`<nav epub:type="toc" id="toc"><ol>${toc}</ol></nav>${more}`)

interface Source {
  manifest?: string
  spine?: string
  files?: Record<string, string | Uint8Array>
  metadata?: string
  version?: string
}

/** Two chapters and a nav below OEBPS/, plus whatever the case adds. */
function source({ manifest = '', spine = '<itemref idref="c1"/><itemref idref="c2"/>', files = {}, metadata, version = '3.0' }: Source = {}) {
  return makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="${version}" unique-identifier="uid"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">${metadata ?? '<dc:identifier id="uid">urn:uuid:own</dc:identifier>'}<dc:title>Book</dc:title><dc:language>en</dc:language></metadata><manifest>${item('nav', 'nav.xhtml', X, 'properties="nav"')}${item('c1', 'c1.xhtml')}${item('c2', 'c2.xhtml')}${manifest}</manifest><spine>${spine}</spine></package>`,
    'OEBPS/nav.xhtml': navPage(link('c1.xhtml', 'One') + link('c2.xhtml', 'Two')),
    'OEBPS/c1.xhtml': page('<h1>One</h1><p>First.</p>'),
    'OEBPS/c2.xhtml': page('<h1>Two</h1><p>Second.</p>'),
    ...files,
  })
}

function rewrite(bytes: Uint8Array, edit?: (spec: EpubSpec) => void, opts?: BookToSpecOptions) {
  const warnings: Warning[] = []
  const onWarning = (w: Warning) => warnings.push(w)
  const spec = bookToSpec(parse(bytes), { ...opts, onWarning })
  spec.options = { ...spec.options, onWarning }
  edit?.(spec)
  const bytesOut = writeEpub(spec)
  const files = Object.fromEntries(Object.entries(unzipSync(bytesOut)).map(([k, v]) => [k, strFromU8(v)]))
  return { files, opf: files['content.opf'], book: parse(bytesOut), messages: warnings.map((w) => w.message) }
}

const count = (text: string, needle: string) => text.split(needle).length - 1

describe('the contents page', () => {
  it('stays a chapter when it is in the spine, beside one generated nav', () => {
    const { opf, files, book } = rewrite(source({ spine: '<itemref idref="nav"/><itemref idref="c1"/><itemref idref="c2"/>' }))
    expect(count(opf, 'properties="nav"')).toBe(1)
    expect(book.spine.map((s) => s.href)).toEqual(['OEBPS/nav.xhtml', 'OEBPS/c1.xhtml', 'OEBPS/c2.xhtml'])
    expect(files['nav.xhtml']).toContain('href="OEBPS/c1.xhtml"')
  })

  it('gives way when a chapter occupies its default path', () => {
    const spec: EpubSpec = {
      metadata: { title: 'T' },
      chapters: [{ title: 'Contents', href: 'nav.xhtml', content: { text: 'x' } }],
      resources: [{ href: 'toc.ncx', bytes: new Uint8Array([1]), mediaType: 'text/plain' }],
    }
    const names = Object.keys(unzipSync(writeEpub(spec)))
    expect(names).toEqual(expect.arrayContaining(['nav.xhtml', 'nav-1.xhtml', 'toc.ncx', 'toc-1.ncx']))
    expect(parse(writeEpub(spec)).toc).toMatchObject([{ label: 'Contents', href: 'nav.xhtml' }])
  })

  it('is regenerated in place, so links to it still work', () => {
    const { files, messages } = rewrite(
      source({ files: { 'OEBPS/c1.xhtml': page('<p><a href="nav.xhtml#toc">Contents</a></p>') } }),
    )
    expect(files['OEBPS/nav.xhtml']).toContain('<nav epub:type="toc" id="toc">')
    expect(files['OEBPS/nav.xhtml']).toContain('href="c1.xhtml"')
    expect(files['OEBPS/c1.xhtml']).toContain('href="nav.xhtml#toc"')
    expect(messages).toEqual([])
  })

  it('keeps landmark types, the page list, and unlinked headings, twice over', () => {
    const nav = navPage(
      `<li><span>Part <em>One</em></span><ol>${link('c1.xhtml', 'One')}</ol></li>${link('c2.xhtml', 'Two')}`,
      `<nav epub:type="landmarks"><ol>${link('c1.xhtml', 'Cover', 'epub:type="cover"')}${link('nav.xhtml', 'Contents', 'epub:type="toc"')}</ol></nav>` +
        `<nav epub:type="page-list"><ol>${link('c1.xhtml', '1')}</ol></nav>`,
    )
    const first = writeEpub(bookToSpec(parse(source({ files: { 'OEBPS/nav.xhtml': nav } }))))
    for (const bytes of [first, writeEpub(bookToSpec(parse(first)))]) {
      const book = parse(bytes)
      expect(book.landmarks.map((l) => [l.epubType, l.href])).toEqual([['cover', 'OEBPS/c1.xhtml'], ['toc', 'OEBPS/nav.xhtml']])
      expect(book.pageList.map((l) => l.label)).toEqual(['1'])
      // an NCX has no unlinked entries: the heading opens its first chapter
      expect(book.toc).toMatchObject([{ label: 'Part One', href: 'OEBPS/c1.xhtml', children: [{ label: 'One' }] }, { label: 'Two' }])
    }
    expect(strFromU8(unzipSync(first)['OEBPS/nav.xhtml'])).toContain('<span>Part One</span>')
  })

  it('lists the chapters when no contents entry works', () => {
    const files = { 'OEBPS/nav.xhtml': navPage(link('gone.xhtml', 'Gone')) }
    expect(rewrite(source({ files })).book.toc.map((t) => [t.label, t.href])).toEqual([
      ['Section 1', 'OEBPS/c1.xhtml'],
      ['Section 2', 'OEBPS/c2.xhtml'],
    ])
  })

  it('stands in for an empty NCX', () => {
    const ncx = '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap/></ncx>'
    const bytes = source({ manifest: item('ncx', 'toc.ncx', 'application/x-dtbncx+xml'), files: { 'OEBPS/toc.ncx': ncx } })
    const withToc = unzipSync(bytes)
    const opf = strFromU8(withToc['OEBPS/content.opf']).replace('<spine>', '<spine toc="ncx">')
    expect(parse(makeZip({ ...withToc, 'OEBPS/content.opf': opf })).toc.map((t) => t.label)).toEqual(['One', 'Two'])
  })
})

describe('links and ids', () => {
  it('keeps a link from a document to itself', () => {
    expect(relativizeHref('text/ch1.xhtml', 'text/ch1.xhtml')).toBe('ch1.xhtml')
    const { files } = rewrite(source({ files: { 'OEBPS/c1.xhtml': page('<p><a href="c1.xhtml">Top</a></p>') } }))
    expect(files['OEBPS/c1.xhtml']).toContain('<a href="c1.xhtml">Top</a>')
  })

  it('writes an id once when name repeats it', () => {
    const { files } = rewrite(source({ files: { 'OEBPS/c1.xhtml': page('<p><a id="x" name="x"></a>One</p>') } }))
    expect(count(files['OEBPS/c1.xhtml'], '"x"')).toBe(1)
  })

  it('declares the epub namespace exactly when it is used', () => {
    const nested = '<table><tr><td><table><tr><td><a epub:type="noteref" href="#n">1</a></td></tr></table></td></tr></table>'
    expect(blocksToXhtml(parseXhtmlBlocks(page(nested)))).toContain('xmlns:epub')
    expect(blocksToXhtml([], { target: 'epub2', epubPrefix: 'a: http://a.test/' })).not.toContain('epub:')
  })

  it('drops contents entries for a removed chapter and reports remaining links', () => {
    const { files, book, messages } = rewrite(
      source({ files: { 'OEBPS/c1.xhtml': page('<p><a href="c2.xhtml">next</a> <a href="c2.xhtml#x">again</a></p>') } }),
      (spec) => spec.chapters.splice(1, 1),
    )
    expect(book.toc.map((t) => t.label)).toEqual(['One'])
    expect(files['OEBPS/nav.xhtml']).not.toContain('c2.xhtml')
    expect(messages).toEqual([
      'contents entry "Two" points to OEBPS/c2.xhtml, which is not in the book',
      '"One" links to OEBPS/c2.xhtml, which is not in the book',
    ])
  })
})

describe('identity and metadata', () => {
  const ids = '<dc:identifier>urn:isbn:9780000000002</dc:identifier><dc:identifier id="uid">urn:uuid:own</dc:identifier>'

  it('keeps the package identifier, which obfuscated fonts are keyed to', () => {
    const bytes = source({ metadata: ids })
    expect(parse(bytes).uniqueIdentifier).toBe('urn:uuid:own')
    const { opf, book } = rewrite(bytes)
    expect(opf).toContain('<dc:identifier id="uid">urn:uuid:own</dc:identifier>')
    expect(book.uniqueIdentifier).toBe('urn:uuid:own')
    expect(book.metadata.identifiers).toHaveLength(2)
  })

  it('carries every metadata field through a rewrite', () => {
    const refine = (id: string, property: string, value: string) => `<meta refines="#${id}" property="${property}">${value}</meta>`
    const metadata =
      ids +
      '<dc:title id="t2" xml:lang="fr">Sous-titre</dc:title>' + refine('t2', 'title-type', 'subtitle') + refine('t2', 'file-as', 'Sous') + refine('t2', 'display-seq', '2') +
      '<dc:creator id="a" xml:lang="ja">Author</dc:creator>' + refine('a', 'role', 'aut') + refine('a', 'file-as', 'Author, An') + refine('a', 'display-seq', '1') + refine('a', 'alternate-script', 'X') +
      '<dc:contributor id="b">Editor</dc:contributor>' + refine('b', 'role', 'edt') +
      '<dc:language>fr</dc:language>' +
      '<dc:publisher id="p" xml:lang="en">Pub</dc:publisher>' + refine('p', 'file-as', 'Pub, The') + '<dc:publisher>Second</dc:publisher>' +
      '<dc:date>2001-02-03</dc:date>' +
      '<dc:description xml:lang="en">About</dc:description><dc:description>More</dc:description>' +
      '<dc:subject>Sea</dc:subject><dc:subject>Whales</dc:subject>' +
      '<dc:rights>CC0</dc:rights><dc:rights>Again</dc:rights>' +
      '<meta property="belongs-to-collection" id="s">Saga</meta>' + refine('s', 'collection-type', 'series') + refine('s', 'group-position', '2.5') +
      '<meta property="belongs-to-collection" id="u">Box</meta>' + refine('u', 'collection-type', 'set') +
      '<meta property="schema:accessMode">textual</meta><meta property="schema:accessMode">visual</meta>' +
      '<meta property="dcterms:modified">2020-01-01T00:00:00Z</meta>'
    const bytes = source({ metadata })
    // ids are regenerated; everything else must hold
    const plain = (value: unknown) => JSON.parse(JSON.stringify(value, (key, v) => (key === 'id' ? undefined : v)))
    const before = parse(bytes).metadata
    const after = rewrite(bytes).book.metadata
    before.identifiers.reverse() // the package's own comes first
    expect(plain(after)).toEqual(plain(before))
    expect(before).toMatchObject({ series: 'Saga', seriesIndex: '2.5', languages: ['fr', 'en'], publisher: 'Pub', pubDate: '2001-02-03' })
    expect(before.creators[0]).toMatchObject({ role: 'aut', fileAs: 'Author, An', language: 'ja', displaySeq: 1 })
  })

  it('carries the reading direction, and only when the source has one', () => {
    const rtl = unzipSync(source())
    const opf = strFromU8(rtl['OEBPS/content.opf']).replace('<spine>', '<spine page-progression-direction="rtl">')
    expect(rewrite(makeZip({ ...rtl, 'OEBPS/content.opf': opf })).book.pageProgression).toBe('rtl')
    expect(rewrite(source()).opf).not.toContain('page-progression-direction')
  })

  it('does not sort a renamed book under its old title', () => {
    const metadata = `${ids}<meta refines="#t" property="file-as">Old, The</meta><dc:title id="t">The Old</dc:title>`
    const { opf } = rewrite(source({ metadata }), (spec) => { spec.metadata.title = 'New' })
    expect(opf).toContain('>New<')
    expect(opf).not.toContain('Old, The')
  })

  it('editing the spec leaves the parsed book alone', () => {
    const book = parse(source({ metadata: `${ids}<meta property="schema:accessMode">textual</meta>` }))
    const spec = bookToSpec(book)
    spec.metadata.languages!.push('fr')
    ;(spec.metadata.properties!['schema:accessMode'] as string[]).push('visual')
    expect(book.metadata.languages).toEqual(['en'])
    expect(book.metadata.properties['schema:accessMode']).toEqual(['textual'])
  })
})

describe('characters XML cannot contain', () => {
  // eslint-disable-next-line no-control-regex
  const illegal = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/

  it('are removed everywhere, from text files too', () => {
    const outputs = [
      textToEpub('Chapter 1\r\n\r\nHello.\r\n\x1a'),
      writeEpub({
        metadata: { title: 'A\u000bB', description: '\u0000d' },
        chapters: [{
          title: 'C\u001b1', documentTitle: '\ufffex', bodyAttributes: { class: 'a\u0001b' }, inlineStyles: [{ css: 'p{}\u0002' }],
          content: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'a 😀 stays\u0003' }] }],
        }],
      }),
    ]
    for (const bytes of outputs) {
      for (const [name, data] of Object.entries(unzipSync(bytes))) expect(illegal.test(strFromU8(data)), name).toBe(false)
    }
    expect(parse(outputs[1]).chapters()[0].text).toBe('a 😀 stays')
    expect(parse(outputs[1]).metadata.title).toBe('AB')
  })
})

describe('readable but sloppy books', () => {
  const css = (href: string) => `<link rel="stylesheet" type="text/css" href="${href}"/>`

  it('drops links to missing files and adds files the manifest forgot', () => {
    const { files, opf, messages } = rewrite(
      source({
        files: {
          'OEBPS/c1.xhtml': page('<p>x <img src="pic.png" alt=""/></p>', css('gone.css') + css('kept.css')),
          'OEBPS/kept.css': 'p{}',
          'OEBPS/pic.png': new Uint8Array([1]),
        },
      }),
    )
    expect(files['OEBPS/c1.xhtml']).not.toContain('gone.css')
    expect(files['OEBPS/c1.xhtml']).toContain('href="kept.css"')
    expect(opf).toContain('href="OEBPS/kept.css" media-type="text/css"')
    expect(opf).toContain('href="OEBPS/pic.png" media-type="image/png"')
    expect(messages).toEqual([
      'OEBPS/pic.png is used by OEBPS/c1.xhtml but missing from the manifest; added',
      'OEBPS/c1.xhtml links OEBPS/gone.css, which is not in the archive; dropped',
      'OEBPS/kept.css is used by OEBPS/c1.xhtml but missing from the manifest; added',
    ])
  })

  it('survives a cover swap that removes the image documents use as an icon', () => {
    const { files, book, messages } = rewrite(
      source({
        manifest: item('cover', 'old.jpg', 'image/jpeg', 'properties="cover-image"'),
        files: { 'OEBPS/old.jpg': new Uint8Array([1]), 'OEBPS/c1.xhtml': page('<p>x</p>', '<link rel="icon" href="old.jpg"/>') },
      }),
      (spec) => {
        spec.resources = spec.resources!.filter((r) => r.href !== spec.cover!.href)
        spec.cover = { bytes: new Uint8Array([2, 3]), mediaType: 'image/jpeg' }
      },
    )
    expect(files['OEBPS/c1.xhtml']).not.toContain('old.jpg')
    expect(book.cover()?.bytes).toEqual(new Uint8Array([2, 3]))
    expect(messages).toEqual(['chapter "One" head link OEBPS/old.jpg is not among chapters or resources; dropped'])
  })

  it('collapses repeated manifest and spine entries', () => {
    const png = { 'OEBPS/i.png': new Uint8Array([1]) }
    const { opf, book, messages } = rewrite(
      source({
        manifest: item('a', 'i.png', 'image/png') + item('b', 'i.png', 'image/png'),
        spine: '<itemref idref="c1"/><itemref idref="c2"/><itemref idref="c1"/>',
        files: png,
      }),
    )
    expect(count(opf, 'i.png')).toBe(1)
    expect(book.spine).toHaveLength(2)
    expect(messages).toEqual(['OEBPS/c1.xhtml is listed twice in the reading order; kept once'])
  })

  it('drops relationships whose target is missing, and archive housekeeping files', () => {
    const { opf, messages } = rewrite(
      source({
        manifest: item('d', 'd.xml', 'application/xml', 'fallback="gone"') + item('gone', 'gone.png', 'image/png') + item('m', '../mimetype', 'text/plain'),
        files: { 'OEBPS/d.xml': '<a/>' },
      }),
    )
    expect(opf).not.toContain('fallback=')
    expect(opf).not.toContain('"mimetype"')
    expect(messages).toEqual(['fallback OEBPS/gone.png of OEBPS/d.xml is not in the archive; dropped'])
  })

  it('accepts unusual document types in the spine', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><title>Map</title></svg>'
    const { files, opf, book } = rewrite(
      source({
        manifest: item('s', 'map.svg', 'image/svg+xml') + item('x', 'c3.xml'),
        spine: '<itemref idref="c1"/><itemref idref="s"/><itemref idref="x"/>',
        files: { 'OEBPS/map.svg': svg, 'OEBPS/c3.xml': page('<p>Third.</p>') },
      }),
    )
    expect(files['OEBPS/map.svg']).toBe(svg)
    expect(opf).toContain('href="OEBPS/map.svg" media-type="image/svg+xml"')
    expect(opf).toContain(`href="OEBPS/c3.xml" media-type="${X}"`)
    expect(book.chapters({ granularity: 'spine' }).at(-1)!.text).toBe('Third.')
  })

  it('declares SVG and MathML in documents it keeps whole', () => {
    const body = '<p>x</p><svg xmlns="http://www.w3.org/2000/svg"/><math xmlns="http://www.w3.org/1998/Math/MathML"/>'
    expect(rewrite(source({ files: { 'OEBPS/c1.xhtml': page(body) } })).opf).toContain('properties="svg mathml"')
  })

  it('ignores an attribute name that is only a stray quote', () => {
    const { files } = rewrite(source({ files: { 'OEBPS/c1.xhtml': page('<p>x</p>', '', undefined, ' class="k""') } }))
    expect(files['OEBPS/c1.xhtml']).toContain('<body class="k">')
  })

  it('declares the encoding it writes', () => {
    const head = '<meta http-equiv="Content-Type" content="text/html; charset=windows-1252"/><meta charset="iso-8859-1"/>'
    const { files } = rewrite(source({ files: { 'OEBPS/c1.xhtml': page('<p>x</p>', head) } }))
    expect(files['OEBPS/c1.xhtml']).toContain('content="text/html; charset=utf-8"')
    expect(files['OEBPS/c1.xhtml']).toContain('charset="utf-8"')
    expect(files['OEBPS/c1.xhtml']).not.toMatch(/1252|8859/)
    const right = '<meta http-equiv="content-type" content="application/xhtml+xml; charset=UTF-8"/>'
    expect(rewrite(source({ files: { 'OEBPS/c1.xhtml': page('<p>x</p>', right) } })).files['OEBPS/c1.xhtml']).toContain(right)
  })

  it('keeps an inline SVG cover page in an EPUB2 book', () => {
    const cover = page('<div><svg xmlns="http://www.w3.org/2000/svg"><image/></svg></div>', '', LEGACY)
    const files = { 'OEBPS/c1.xhtml': cover }
    expect(rewrite(source({ version: '2.0', files })).files['OEBPS/c1.xhtml']).toBe(cover)
    const broken = { 'OEBPS/c1.xhtml': cover.replace('</div>', '') }
    expect(rewrite(source({ version: '2.0', files: broken })).files['OEBPS/c1.xhtml']).not.toContain('<svg')
  })

  it('stays strict about specs written by hand', () => {
    const chapter = { title: 'A', content: { text: 'x' } }
    const metadata = { title: 'T' }
    expect(() => writeEpub({ metadata, chapters: [{ ...chapter, cssHrefs: ['gone.css'] }] })).toThrow(/not among resources/)
    expect(() => writeEpub({ metadata, chapters: [{ ...chapter, href: 'a.txt' }] })).toThrow(/must end in/)
    expect(() => writeEpub({ metadata, chapters: [{ ...chapter, mediaType: 'image/svg+xml' }] })).toThrow(/needs its source/)
    expect(() => writeEpub({ metadata, chapters: [chapter], navHref: '../nav.xhtml' })).toThrow(/clean archive path/)
    expect(() => writeEpub({ metadata, chapters: [chapter], navHref: 'nav.txt' })).toThrow(/navHref must end in/)
  })
})
