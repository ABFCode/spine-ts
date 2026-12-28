// Found by a review of writing with invented books.
import { describe, it, expect } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { parse } from '../src/index'
import type { Block, Warning } from '../src/types'
import { blocksToXhtml, bookToSpec, writeEpub, type BookToSpecOptions, type EpubSpec } from '../src/write'
import { CONTAINER_XML, makeZip } from './helpers'

const X1 = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">'
const page = (body: string, head = '', doctype = '<!DOCTYPE html>') => `${doctype}<html xmlns="http://www.w3.org/1999/xhtml"><head><title>P</title>${head}</head><body>${body}</body></html>`
const p = (text: string): Block => ({ kind: 'paragraph', inlines: [{ kind: 'text', text }], anchors: [] })

function source(o: { version?: string; toc?: string[]; pages?: Record<string, string>; files?: Record<string, string | Uint8Array>; manifest?: string } = {}) {
  const pages = o.pages ?? { a: page('<p>Alpha</p>'), b: page('<p>Beta</p>') }
  const v3 = o.version !== '2.0'
  const names = Object.keys(pages)
  return makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="${o.version ?? '3.0'}" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language></metadata><manifest>${v3 ? '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>' : ''}${names.map((n) => `<item id="${n}" href="${n}.xhtml" media-type="application/xhtml+xml"/>`).join('')}${o.manifest ?? ''}</manifest><spine>${names.map((n) => `<itemref idref="${n}"/>`).join('')}</spine></package>`,
    ...(v3 ? { 'OEBPS/nav.xhtml': page(`<nav xmlns:epub="http://www.idpf.org/2007/ops" epub:type="toc"><ol>${(o.toc ?? names).map((n) => `<li><a href="${n}.xhtml">${n.toUpperCase()}</a></li>`).join('')}</ol></nav>`) } : {}),
    ...Object.fromEntries(names.map((n) => [`OEBPS/${n}.xhtml`, pages[n]])),
    ...o.files,
  })
}
const REBUILD: BookToSpecOptions = { documents: 'rebuild' }

function write(spec: EpubSpec) {
  const warnings: Warning[] = []
  const bytes = writeEpub(spec, { onWarning: (w) => warnings.push(w) })
  const files = Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, data]) => [name, strFromU8(data)]))
  const book = parse(bytes)
  return { files, book, messages: warnings.map((w) => w.message), opf: files[book.rootfilePath] }
}
const book = (chapters: EpubSpec['chapters'], more: Partial<EpubSpec> = {}): EpubSpec => ({ metadata: { title: 'T' }, chapters, ...more })

describe('writing', () => {
  it('writes only the meta elements HTML5 has', () => {
    const head = '<meta http-equiv="Content-Type" content="application/xhtml+xml; charset=utf-8"/><meta http-equiv="Content-Style-Type" content="text/css"/><meta name="DC.x" content="y" scheme="z"/><meta name="old" value="v"/>'
    const spec = bookToSpec(parse(source({ version: '2.0', pages: { a: page('<p>x</p>', head, X1) } })), REBUILD)
    const v3 = write({ ...spec, target: 'epub3' }).files['OEBPS/a.xhtml']
    expect(v3).toContain('<meta http-equiv="content-type" content="text/html; charset=utf-8"/>'.replace('content-type', 'Content-Type'))
    expect(v3).not.toMatch(/Style-Type|scheme|"old"/)
    expect(write(spec).files['OEBPS/a.xhtml']).toContain('scheme="z"')
  })

  it('writes XHTML 1 without what it lacks', () => {
    const html = write(book([
      { title: 'A', content: [{ kind: 'list_item', ordered: true, listIndex: 2, inlines: [{ kind: 'text', text: 'two' }] }, { kind: 'table', table: { rows: [{ cells: [] }] } }] },
      { title: 'B', content: { text: '' } },
    ], { target: 'epub2' })).files
    expect(html['text/ch00001.xhtml']).not.toMatch(/start=|<tr>|<table/)
    expect(html['text/ch00002.xhtml']).toContain('<div></div>')
  })

  it('always has a contents list', () => {
    const spec = bookToSpec(parse(source({ toc: ['a'] })))
    spec.chapters.shift()
    const removed = write(spec)
    expect(removed.book.toc.map((e) => e.href)).toEqual(['OEBPS/b.xhtml'])
    expect(removed.messages.join()).toContain('no entry left')
    const hidden = write(book([{ title: 'One', content: [p('x')], excludeFromToc: true }, { title: 'Two', content: [p('y')], excludeFromToc: true }]))
    expect(hidden.book.toc.map((e) => e.label)).toEqual(['One'])
    expect(write(book([{ title: ' ', href: 'the_start.xhtml', content: [p('x')] }])).files['nav.xhtml']).toContain('>the start</a>')
    expect(write(book([{ title: '', content: [p('x')] }])).files['text/ch00001.xhtml']).toContain('<title>T</title>')
  })

  it('keeps list items without numbers in one list', () => {
    const item = (text: string, ordered: boolean): Block => ({ kind: 'list_item', ordered, inlines: [{ kind: 'text', text }] })
    expect(blocksToXhtml(['a', 'b', 'c'].map((t) => item(t, true)), { bodyOnly: true, prettyPrint: false })).toBe('<ol><li>a</li><li>b</li><li>c</li></ol>')
    expect(blocksToXhtml(['a', 'b'].map((t) => item(t, false)), { bodyOnly: true, prettyPrint: false })).toBe('<ul><li>a</li><li>b</li></ul>')
  })

  it('gives an added chapter a free name', () => {
    const own = write(book([{ title: 'One', content: [p('1')] }, { title: 'Two', content: [p('2')] }]))
    const spec = bookToSpec(own.book)
    spec.chapters.splice(1, 0, { title: 'New', content: [p('n')] })
    expect(write(spec).book.chapters({ granularity: 'spine' }).map((c) => c.text)).toEqual(['1', 'n', '2'])
  })

  it('removes a stylesheet that is taken out', () => {
    const css = { manifest: '<item id="s" href="s.css" media-type="text/css"/>', files: { 'OEBPS/s.css': 'p{}' } }
    const spec = bookToSpec(parse(source({ pages: { a: page('<p>x</p>', '<link rel="stylesheet" type="text/css" href="s.css"/><link rel="icon" href="i.png"/>') }, ...css })), REBUILD)
    expect(spec.chapters[0].cssHrefs).toEqual(['OEBPS/s.css'])
    expect(write(spec).files['OEBPS/a.xhtml']).toContain('href="s.css"')
    spec.chapters[0].cssHrefs = []
    expect(write(spec).files['OEBPS/a.xhtml']).not.toContain('s.css')
  })

  it('writes CSS that XHTML must escape, and reads it back', () => {
    const css = 'p::before { content: "Q&A <" } a > b {}'
    const { files, book: written } = write(book([{ title: 'A', content: [p('x')], inlineStyles: [{ css }] }]))
    expect(files['text/ch00001.xhtml']).toContain('content: "Q&amp;A &lt;" } a > b')
    expect(bookToSpec(written, REBUILD).chapters[0].inlineStyles![0].css).toBe(css)
    const cdata = bookToSpec(parse(source({ pages: { a: page('<p>x</p>', '<style>/*<![CDATA[*/ a > b {} /*]]>*/</style>') } })), REBUILD)
    expect(cdata.chapters[0].inlineStyles![0].css).toBe('/**/ a > b {} /**/')
  })

  it('says so when kept pages do not fit the target', () => {
    const v2 = bookToSpec(parse(source({ version: '2.0', pages: { a: page('<p>x</p>', '', X1) } })))
    expect(write({ ...v2, target: undefined }).messages.join()).toContain('1 page(s) are XHTML 1')
    expect(write(v2).messages).toEqual([])
    const v3 = bookToSpec(parse(source()))
    expect(write({ ...v3, target: 'epub2' }).messages.join()).toContain('2 page(s) are HTML5')
    expect(write(v3).messages).toEqual([])
  })

  it('writes an XHTML fragment as it is', () => {
    const xhtml = '<p class="note">Hi <span class="x">there</span></p><svg xmlns="http://www.w3.org/2000/svg"><text>t</text></svg><aside epub:type="footnote">n</aside>'
    const { files, opf, messages } = write(book([{ title: 'A', content: { xhtml }, language: 'fr' }]))
    expect(files['text/ch00001.xhtml']).toContain(xhtml)
    expect(files['text/ch00001.xhtml']).toContain('lang="fr"')
    expect(opf).toContain('properties="svg"')
    expect(messages).toEqual([])
    const broken = write(book([{ title: 'A', content: { xhtml: '<p class="note">Hi <br> <math><mi>x</mi></math>' } }]))
    expect(broken.files['text/ch00001.xhtml']).toContain('<p class="note">')
    expect(broken.messages[0]).toContain('rebuilt from its blocks, without math')
  })

  it('escapes every percent sign of a name', () => {
    const { opf, book: written } = write(book([{ title: 'A', href: 'a%41.xhtml', content: [p('x')] }]))
    expect(opf).toContain('href="a%2541.xhtml"')
    expect(written.chapters()[0].text).toBe('x')
  })

  it('looks at the bytes of a cover without a type', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2])
    expect(write(book([{ title: 'A', content: [p('x')] }], { cover: { bytes: png } })).book.cover()).toMatchObject({ href: 'images/cover.png', mediaType: 'image/png' })
  })

  it('reports names that clash, dropped landmarks, and missing encrypted files', () => {
    const chapter = (href: string) => ({ title: href, href, content: [p('x')] })
    const { messages, files } = write(book([chapter('Text/A.xhtml'), chapter('text/a.xhtml')], {
      landmarks: [{ label: 'K', href: 'text/a.xhtml', epubType: 'kobo:start' }, { label: 'S', href: 'text/a.xhtml' }, { label: 'S2', href: 'text/a.xhtml' }],
      encryptionXml: new TextEncoder().encode('<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData><CipherData><CipherReference URI="fonts/gone.otf"/></CipherData></EncryptedData></encryption>'),
    }))
    expect(messages.join('\n')).toMatch(/differ only in case[\s\S]*fonts\/gone\.otf/)
    expect(messages.join('\n')).toContain('kobo:start')
    expect(files['nav.xhtml'].match(/epub:type="bodymatter"/g)).toHaveLength(1)
  })
})

// What developers who had only the docs ran into, in December 2026.
describe('writing, for a newcomer', () => {
  const styles = [{ href: 'styles/book.css', bytes: new Uint8Array([0x70]) }]

  it('says so when no page uses the stylesheet', () => {
    const chapter = { title: 'A', content: [p('x')] }
    expect(write(book([chapter], { resources: styles })).messages).toEqual([expect.stringContaining('cssHrefs')])
    expect(write(book([chapter, { ...chapter, cssHrefs: ['styles/book.css'] }], { resources: styles })).messages).toEqual([])
    expect(write(book([{ ...chapter, inlineStyles: [{ css: '@import "../styles/book.css";' }] }], { resources: styles })).messages).toEqual([])
    expect(write(book([{ title: 'A', content: { xhtml: page('<p>x</p>') } }], { resources: styles })).messages).toEqual([])
  })

  it('says which pages of a damaged book are lost', () => {
    const file = source()
    const at = Buffer.from(file).indexOf('OEBPS/b.xhtml') + 'OEBPS/b.xhtml'.length
    file.fill(0xff, at, at + 20) // where the packed page begins
    for (const documents of ['repair', 'rebuild', 'keep'] as const) {
      const warnings: Warning[] = []
      const spec = bookToSpec(parse(file), { documents, onWarning: (w) => warnings.push(w) })
      expect(warnings, documents).toEqual([{ code: 'content', path: 'OEBPS/b.xhtml', message: expect.stringContaining('empty in the new book') }])
      expect(write(spec).book.blocks(0)).toHaveLength(1)
    }
  })

  it('makes the contents list from the chapters when that of the book is taken out', () => {
    const spec = bookToSpec(parse(source({ toc: ['b'] })))
    expect(spec.chapters.map(({ title, excludeFromToc }) => [title, excludeFromToc])).toEqual([['Section 1', true], ['B', false]])
    delete spec.toc
    spec.chapters.push({ title: 'New', content: [p('y')] })
    expect(write(spec).book.toc.map(({ label }) => label)).toEqual(['B', 'New'])
  })
})
