// Found by a second review, mostly in the fixes for the first one.
import { describe, it, expect } from 'vitest'
import { parse, SpineError } from '../src/index'
import { Archive } from '../src/container'
import { bookToSpec, writeEpub, type ChapterContent, type EpubSpec, type WriteOptions } from '../src/write'
import { CONTAINER_XML, makeZip } from './helpers'

const page = (body: string, head = '<title>P</title>', doctype = '') => `${doctype}<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head>${head}</head><body>${body}</body></html>`
const book = (xhtml: string, o: { nav?: string; manifest?: string; spine?: string } = {}) =>
  parse(makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/><item id="n" href="n.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine>${o.spine ?? '<itemref idref="c"/>'}</spine></package>`,
    'OEBPS/c.xhtml': xhtml,
    'OEBPS/n.xhtml': page(`<nav epub:type="toc"><ol>${o.nav ?? '<li><a href="c.xhtml">C</a></li>'}</ol></nav>`, undefined, '<!DOCTYPE html>'),
  }))
const range = (n: number) => Array.from({ length: n }, (_, i) => i)
const texts = (body: string) => book(page(body)).blocks(0).map((b) => (b.inlines ?? []).map((i) => i.text).join(''))

describe('reading', () => {
  it('keeps an id at the end of a heading with the heading', () => {
    const b = book(page('<h2>Chapter One<a id="c1"/></h2><p>Text one.</p><h2>Chapter Two<a id="c2"></a></h2><p>Text two.</p>'), {
      nav: '<li><a href="c.xhtml#c1">One</a></li><li><a href="c.xhtml#c2">Two</a></li>',
    })
    expect(b.chapters().map((c) => [c.title, c.text])).toEqual([['One', 'Chapter One\n\nText one.'], ['Two', 'Chapter Two\n\nText two.']])
    expect(b.resolveAnchor('OEBPS/c.xhtml#c2')).toMatchObject({ blockIndex: 2 })
  })

  it('makes no block for an id that moves on, and keeps ids of frames', () => {
    const b = book(page('<p>Some text.<a id="f1"/></p><p></p><div><a id="z"/></div><p>after</p><iframe id="fr" src="x.html"></iframe><p>last<a id="end"/></p><p></p>'))
    expect(b.blocks(0).map((x) => x.anchors)).toEqual([[], ['f1', 'z'], ['fr', 'end']])
  })

  it('stays in the head while something hidden is open', () => {
    expect(book(page('<p>Hello</p>', '<noscript><div>js off</div></noscript><title>My Title</title>')).blocks(0)).toHaveLength(1)
  })

  it('reads the standard declarations of XML, and warns of no entity that is defined', () => {
    const b = book(page('<p>Tom &amp; Jerry &lt; &pub;&nbsp;&copy;</p>', undefined, '<!DOCTYPE html [<!ENTITY amp "&#38;#38;"><!ENTITY lt "&#38;#60;"><!ENTITY pub "Acme"><!ENTITY nbsp "&#38;#160;">]>'))
    expect(b.blocks(0)[0].inlines![0].text!.replace('\u00a0', ' ')).toBe('Tom & Jerry < Acme ©')
    expect(b.warnings).toEqual([])
  })

  it('numbers a reversed list from its explicit values', () => {
    expect(book(page('<ol reversed=""><li value="10">a</li><li>b</li><li value=" 5">c</li></ol>')).blocks(0).map((x) => x.listIndex)).toEqual([10, 9, 5])
  })

  it('keeps words in brackets that begin like an element', () => {
    expect(texts('<p>He became an <S Rank> hunter.</p><p>She cast <A Rank Skill: Fire> at him.</p><p><B Rank> is <b>strong</b>.</p><p><Time Stop> ended.</p><p><I am the one></p><p><A Class></p>')).toEqual([
      'He became an <S Rank> hunter.', 'She cast <A Rank Skill: Fire> at him.', '<B Rank> is strong.', '<Time Stop> ended.', '<I am the one>', '<A Class>',
    ])
    for (const phrase of ['Head Hunter', 'Select Target', 'Li Family Sword Art', 'Option 1', 'Table of Ranks', 'Link Start', 'Sub Class', 'Time Span', 'Title Name', 'Body Type', 'Map Size']) {
      expect(texts(`<ul><li>x</li></ul><p>You saw <${phrase}>.</p><p>next</p>`)).toEqual(['x', `You saw <${phrase}>.`, 'next'])
    }
    expect(texts('<UL COMPACT><LI>x</LI></UL><HR NOSHADE><P CLASS>y</P><p class>z</p><TABLE BORDER><TR><TD NOWRAP>t</TD></TR></TABLE>').join('|')).toBe('x||y|z|')
    expect(texts('<p>before</p><pagebreak title=""/><p>a <tooltip data="">tip</tooltip> b</p>')).toEqual(['before', 'a tip b'])
  })

  it('takes old HTML in capitals for what it is', () => {
    expect(book(page('<TABLE SUMMARY=""><TR><TD>c</TD></TR></TABLE>')).blocks(0).map((x) => x.kind)).toEqual(['table'])
    expect(texts('<FORM><INPUT REQUIRED></FORM><P>x</P><Div Hidden>a</Div><Font Color="" Face="">c</Font> <B Class>d</B>').join('|')).toBe('x|a|c d')
  })

  it('knows epub:type under each prefix that names it', () => {
    for (const names of ['xmlns:ops="http://www.idpf.org/2007/ops" xmlns:epub="http://www.idpf.org/2007/ops"', 'xmlns:ops="http://www.idpf.org/2007/ops"']) {
      const b = book(`<html ${names}><body><aside epub:type="footnote"><p>n</p></aside><aside ops:type="endnote"><p>m</p></aside></body></html>`)
      expect(b.blocks(0).map((x) => x.epubType)).toEqual(['footnote', 'endnote'])
    }
  })

  it('numbers a reversed list that is never closed', () => {
    expect(book('<html><body><ol reversed=""><li>a<li>b</body></html>').blocks(0).map((x) => x.listIndex)).toEqual([2, 1])
  })

  it('passes ids over many empty blocks in linear time', () => {
    const start = performance.now()
    const b = book(page(`<p>x${range(20_000).map((i) => `<a id="i${i}"/>`).join('')}</p>${'<p></p>'.repeat(20_000)}<p>y</p>`))
    expect(b.blocks(0).map((x) => x.anchors!.length)).toEqual([0, 20_000])
    expect(performance.now() - start).toBeLessThan(1000)
  })

  it('limits one file, and all text together, apart', () => {
    const files = Object.fromEntries([0, 1, 2, 3, 4].map((i) => [`p${i}`, 'a'.repeat(40_000)]))
    const read = (archive: Archive) => archive.names.filter((name) => archive.text(name) !== undefined).length
    expect(read(new Archive(makeZip(files), 100_000))).toBe(5)
    expect(read(new Archive(makeZip(files), 30_000))).toBe(0)
    expect(read(new Archive(makeZip(files), undefined, 100_000))).toBe(2)
  })
})

describe('writing', () => {
  const written = (content: ChapterContent, options: WriteOptions = {}, more: Partial<EpubSpec> = {}) => {
    const warnings: string[] = []
    const b = parse(writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'A', content }], ...more, options: { onWarning: (w) => warnings.push(w.message), ...options } }))
    return { xhtml: b.openTextResource(b.spine[0].href)!, properties: [...b.manifest.values()].find((i) => i.path === b.spine[0].href)!.properties, warnings }
  }

  it('declares the prefix a fragment uses, and rebuilds HTML5 for EPUB2', () => {
    for (const xhtml of ["<section epub:type='chapter'><p>Hi</p></section>", '<section\nepub:type = "chapter"><p>Hi</p></section>']) {
      const page3 = written({ xhtml })
      expect(page3.xhtml).toContain('xmlns:epub=')
      expect(page3.xhtml).toContain(xhtml)
      expect(page3.warnings).toEqual([])
      const page2 = written({ xhtml }, { target: 'epub2' })
      expect(page2.xhtml).toContain('<p>Hi</p>')
      expect(page2.xhtml).not.toMatch(/epub:|section/)
      expect(page2.warnings.join()).toContain('rebuilt from its blocks')
    }
    expect(written({ xhtml: '<div class="a"><p>Hi</p></div>' }, { target: 'epub2' }).xhtml).toContain('<div class="a">')
  })

  it('keeps in an EPUB2 page only what XHTML 1 has', () => {
    const { xhtml, warnings } = written({ xhtml: '<h1 id="one" data-sourcepos="1:1-1:5">One</h1><p role="doc-epigraph">A <u>plain</u> line.</p>' }, { target: 'epub2' })
    expect(xhtml).toContain('<h1 id="one">One</h1>')
    expect(xhtml).toContain('<p>A plain line.</p>')
    expect(warnings.join()).toContain('rebuilt from its blocks')
    const drawing = '<p class="a"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg> <a href="https://x.test/" title="t">b</a></p>'
    expect(written({ xhtml: drawing }, { target: 'epub2' }).xhtml).toContain(drawing)
  })

  it('takes null beside the content that is given', () => {
    const content = { xhtml: null, text: 'hello', xhtmlBytes: null } as unknown as ChapterContent
    expect(written(content).xhtml).toContain('<p>hello</p>')
  })

  it('declares what a page in bytes loads from elsewhere', () => {
    const xhtmlBytes = new TextEncoder().encode(page('<audio src="https://example.org/a.mp3"/>'))
    expect(written({ xhtmlBytes }, {}, { resources: [{ href: 'https://example.org/a.mp3', mediaType: 'audio/mpeg' }] }).properties).toEqual(['remote-resources'])
  })

  it('nests no body, and keeps a fragment with named entities', () => {
    expect(written({ xhtml: '<body class="x"><p>Hi</p></body>' }).xhtml.match(/<body/g)).toHaveLength(1)
    const { xhtml, warnings } = written({ xhtml: '<p><span class="s">a&nbsp;b &amp;lt; &eacute;</span></p>' })
    expect(xhtml).toContain('<span class="s">a\u00a0b &amp;lt; é</span>')
    expect(warnings).toEqual([])
  })

  it('declares what a page loads from elsewhere', () => {
    const more = { resources: [{ href: 'https://example.com/a.mp3', mediaType: 'audio/mpeg' }] }
    expect(written({ xhtml: '<p>Hi</p><audio src="https://example.com/a.mp3" controls="controls"></audio>' }, {}, more).properties).toEqual(['remote-resources'])
    expect(written({ xhtml: '<p><a href="https://example.com/">Hi</a></p>' }).properties).toEqual([])
  })

  it('warns when an EPUB3 book with its contents page in the reading order becomes EPUB2', () => {
    const warnings: string[] = []
    const spec = bookToSpec(book(page('<p>x</p>', undefined, '<!DOCTYPE html>'), { spine: '<itemref idref="n"/><itemref idref="c"/>' }))
    writeEpub({ ...spec, options: { target: 'epub2', onWarning: (w) => warnings.push(w.message) } })
    expect(warnings.join()).toContain('EPUB2 needs XHTML 1.1')
  })

  it('takes null for a field that is absent', () => {
    const plain: EpubSpec = { metadata: { title: 'T', authors: [{ name: 'A' }] }, chapters: [{ title: 'A', content: { text: 'x' } }] }
    const nulls = JSON.parse('{"metadata":{"title":"T","publisher":null,"languages":null,"authors":[{"name":"A","role":null}]},"chapters":[{"title":"A","content":{"text":"x"},"href":null,"dir":null,"tocChildren":null}],"resources":null,"cover":null,"toc":null,"navHref":null,"options":null}') as EpubSpec
    expect(writeEpub(nulls)).toEqual(writeEpub(plain))
  })

  it.each([
    ['metadata.identifier', { identifier: 'urn:isbn:9780000000001' }],
    ['metadata.languages', { languages: [{ value: 'en' }] }],
    ['metadata.identifiers[0]', { identifiers: ['x'] }],
    ['metadata.series.name', { series: {} }],
    ['metadata.collections[0]', { collections: ['x'] }],
  ])('refuses the wrong shape of %s', (field, metadata) => {
    const spec = { metadata: { title: 'T', ...metadata }, chapters: [{ title: 'A', content: { text: 'x' } }] } as unknown as EpubSpec
    expect(() => writeEpub(spec)).toThrow(SpineError)
    expect(() => writeEpub(spec)).toThrow(field)
  })

  it('keeps the CSS of a CDATA section', () => {
    const css = 'p::before { content: "&amp;lt; ]"; }'
    const b = book(page('<p>x<br></p>', `<style>/*<![CDATA[*/ ${css} /*]]>*/</style><style>a::before { content: "&amp;lt;"; }</style>`))
    expect(bookToSpec(b, { preserveDocumentXhtml: false }).chapters[0].inlineStyles!.map((s) => s.css)).toEqual([`/**/ ${css} /**/`, 'a::before { content: "&lt;"; }'])
  })

  it('has no viewport warning when each page brings its own', () => {
    const spec = { metadata: { title: 'T', properties: { 'rendition:layout': 'pre-paginated' } }, options: {} }
    expect(written({ xhtml: page('<p>x</p>') }, {}, spec as Partial<EpubSpec>).warnings.join()).not.toContain('viewport')
    expect(written({ text: 'x' }, {}, spec as Partial<EpubSpec>).warnings.join()).toContain('viewport')
  })
})
