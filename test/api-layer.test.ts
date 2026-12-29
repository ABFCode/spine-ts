import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { openBook } from '../src/api/openBook'
import { readIdentifier, writeIdentifier } from '../src/api/metadata'
import { XhtmlWriter } from '../src/api/xhtml'
import { writeEpub } from '../src/write/index'
import type { Block, TextBlock } from '../src/api/types'
import type { EpubSpec } from '../src/write/index'

const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`
const pages = (bodies: string[], more: Partial<EpubSpec> = {}) =>
  openBook(writeEpub({ metadata: { title: 'T', language: 'en' }, chapters: bodies.map((body, i) => ({ title: `Page ${i}`, href: `p${i}.xhtml`, content: { xhtml: page(body) } })), ...more }))
const moby = openBook(new Uint8Array(readFileSync('test/fixtures/moby-dick.epub')))
/** The bytes of a book with one file gone: its name in the archive is another. */
function without(bytes: Uint8Array, name: string): Uint8Array {
  const copy = new Uint8Array(bytes)
  const wanted = new TextEncoder().encode(name)
  for (let i = 0; i + wanted.length < copy.length; i++) {
    const isHeader = (at: number, signature: number[]) => signature.every((byte, n) => copy[at + n] === byte)
    if (wanted.every((byte, n) => copy[i + n] === byte) && (isHeader(i - 30, [80, 75, 3, 4]) || isHeader(i - 46, [80, 75, 1, 2]))) copy[i] = 122
  }
  return copy
}

describe('metadata', () => {
  it('has one shape', () => {
    const book = pages(['<p>a</p>'], {
      metadata: {
        title: 'Main', titles: [{ value: 'Main', type: 'main' }, { value: 'Less', type: 'subtitle' }], language: 'fr', languages: ['fr', 'la'],
        authors: [{ name: 'Ann B', fileAs: 'B, Ann', role: 'aut' }, { name: 'Ill C', role: 'ill' }], contributors: [{ name: 'Tr D', role: 'trl' }],
        identifiers: [{ value: 'urn:uuid:3b9f6d2e-5c1a-4e8f-9f10-000000000001' }, { value: '978-0-306-40615-7', scheme: 'ISBN' }, { value: 'x7', scheme: 'SHOP' }],
        subjects: ['Sea', 'Whales'], publisher: 'P', date: '1851', modified: '2020-01-02T00:00:00Z', description: 'D', rights: 'R', series: { name: 'S', index: 2 },
        dublinCore: { source: ['print'] }, properties: { 'schema:accessMode': ['textual', 'visual'] },
      },
    })
    expect(book.metadata).toEqual({
      title: 'Main', subtitle: 'Less', language: 'fr', authors: [{ name: 'Ann B', sortAs: 'B, Ann' }], contributors: [{ name: 'Ill C', role: 'ill' }, { name: 'Tr D', role: 'trl' }],
      identifiers: [{ value: '3b9f6d2e-5c1a-4e8f-9f10-000000000001', scheme: 'uuid' }, { value: '978-0-306-40615-7', scheme: 'isbn' }, { value: 'x7', scheme: 'SHOP' }],
      subjects: ['Sea', 'Whales'], publisher: 'P', published: '1851', modified: '2020-01-02T00:00:00Z', description: 'D', rights: 'R', series: { name: 'S', position: '2' },
      other: { 'dc:source': ['print'], 'dc:language': ['la'], 'schema:accessMode': ['textual', 'visual'] },
    })
    expect(JSON.parse(JSON.stringify(book.metadata))).toEqual(book.metadata)
    expect([book.format, book.pageDirection]).toEqual(['epub', 'default'])
  })

  it('knows identifiers however they are written', () => {
    for (const [value, scheme, wanted] of [
      ['urn:isbn:9780306406157', '', { value: '9780306406157', scheme: 'isbn' }],
      ['ISBN 0-306-40615-2', '', { value: '0-306-40615-2', scheme: 'isbn' }],
      ['9780306406157', '15', { value: '9780306406157', scheme: 'isbn' }],
      ['9780306406157', '', { value: '9780306406157', scheme: 'isbn' }],
      ['9780306406158', '', { value: '9780306406158' }], // the last digit is wrong
      ['https://doi.org/10.1000/182', '', { value: '10.1000/182', scheme: 'doi' }],
      ['3B9F6D2E-5C1A-4E8F-9F10-000000000001', 'calibre', { value: '3B9F6D2E-5C1A-4E8F-9F10-000000000001', scheme: 'uuid' }],
      ['http://www.gutenberg.org/2701', 'URI', { value: 'http://www.gutenberg.org/2701', scheme: 'URI' }],
    ] as const) {
      expect(readIdentifier(value, scheme)).toEqual(wanted)
      const { value: again, scheme: said = '' } = writeIdentifier(wanted)
      expect(readIdentifier(again, said)).toEqual(wanted)
    }
  })
})

describe('the EPUB below', () => {
  it('has the files, and where the text of each stands', () => {
    const { epub } = moby
    expect(epub.version).toMatch(/^[23]\.0$/)
    expect(epub.documents.length).toBeGreaterThan(5)
    expect(epub.documents.map((document) => moby.text(document)).filter(Boolean).join('\n\n')).toBe(moby.text(moby.span))
    expect(epub.documentAt(epub.documents[3].start)).toBe(epub.documents[3])
    expect(epub.files.some(({ mediaType }) => mediaType === 'text/css')).toBe(true)
    expect(epub.toc.length).toBeGreaterThan(10)
    expect(epub.source(epub.documents[2].href)).toContain('<body')
  })

  it('has every element of the package, with what refines it', () => {
    const book = pages(['<p>a</p>'], { metadata: { title: 'T', language: 'en', authors: [{ name: 'A', fileAs: 'B', role: 'aut' }] } })
    const creator = book.epub.metadataElements.find(({ name }) => name === 'dc:creator')!
    expect(creator.value).toBe('A')
    expect(creator.refinements.map(({ attributes, value }) => [attributes.property, value])).toEqual(expect.arrayContaining([['role', 'aut'], ['file-as', 'B']]))
    expect(book.epub.metadataElements.filter(({ attributes }) => attributes.refines)).toEqual([])
  })

  it('gives what stands inside an element', () => {
    const book = pages(['<p class="x">A <span class="sc">Storm</span></p><ul><li>b <i>c</i></li></ul><table><caption>d</caption><tr><td><b>e</b></td><td>f<table><tr><td>g</td></tr></table></td></tr></table><figure><img src="i.png"/><figcaption>h <u>i</u></figcaption></figure><div>j<p>k</p></div>'])
    const inside = (book.leafBlocks(book.span).filter((block) => 'inlines' in block) as TextBlock[]).map((block) => book.epub.innerHtml(block))
    expect(inside).toEqual(['A <span class="sc">Storm</span>', 'b <i>c</i>', 'd', '<b>e</b>', 'f', 'g', 'h <u>i</u>', 'j', 'k'])
  })
})

describe('check', () => {
  it('finds nothing wrong with a sound book', () => {
    expect(moby.check().filter(({ severity }) => severity === 'lost')).toEqual([])
    expect(moby.check()).toBe(moby.check())
  })

  it('says what is lost, and what does not show', () => {
    const png = new Uint8Array([137, 80, 78, 71])
    const bytes = writeEpub({ metadata: { title: 'T' }, resources: [{ href: 'i.png', bytes: png }, { href: 's.css', bytes: new TextEncoder().encode('p{}') }], chapters: [{ title: 'A', href: 'a.xhtml', content: { xhtml: page('<p><img src="i.png" alt=""/></p><p><video src="v.mp4"></video>x</p>') } }, { title: 'B', href: 'b.xhtml', content: { text: 'b' } }] })
    const book = openBook(without(without(without(bytes, 'b.xhtml'), 'i.png'), 's.css'))
    expect(book.check().map(({ code, severity, href }) => [code, severity, href])).toEqual([
      ['text_lost', 'lost', 'b.xhtml'],
      ['file_lost', 'lost', 'i.png'],
      ['file_lost', 'info', 's.css'],
      ['cannot_show', 'info', 'a.xhtml'],
    ])
    expect(book.check()[0].at).toBe(book.epub.documents[1].start)
  })
})

describe('blocks written as XHTML', () => {
  const strip = (value: unknown): unknown =>
    Array.isArray(value) ? value.map(strip) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).filter(([name]) => name !== 'start' && name !== 'end').map(([name, inner]) => [name, strip(inner)])) : value
  const again = (blocks: readonly Block[], href = 'p0.xhtml') => pages([new XhtmlWriter({ baseHref: href }).blocks(blocks)]).blocks(pages(['']).span)

  it('read as the same blocks again', () => {
    for (const body of [
      '<h2 id="a">a</h2><p id="b" class="c" lang="fr" dir="ltr" style="color:red">d<br/>e <em>f</em><a href="p0.xhtml#b">g</a><sup>2</sup></p><hr/>',
      '<ol start="4"><li>a</li><li value="9"><p>b</p><p>c</p><ul><li>d</li></ul></li></ol><ul class="x"><li id="i">e</li></ul>',
      '<blockquote id="q"><p>a</p><blockquote><h3>b</h3></blockquote></blockquote><pre>\n a\n  b</pre>',
      '<table id="t"><caption>a</caption><tr><th colspan="2">b</th></tr><tr><td>c</td><td></td></tr></table><table><tr><td><a id="m"/><a id="n"/>d</td></tr></table>',
      '<figure id="f"><img src="i.png" alt="&quot;x&quot; &amp; y"/><figcaption>a <strong>b</strong></figcaption></figure>',
      '<p>a<a epub:type="noteref" href="p0.xhtml#n">1</a></p><aside epub:type="footnote" id="n"><p>b</p><p>c</p></aside><aside epub:type="footnote" id="o"><p>d</p></aside>',
    ]) {
      const book = pages([body])
      const blocks = book.blocks(book.span)
      const same = again(blocks)
      expect(strip(same)).toEqual(strip(blocks))
    }
  })

  it('are XHTML 1 for EPUB2', () => {
    const book = pages(['<figure><img src="i.png" alt=""/><figcaption>a</figcaption></figure><aside epub:type="footnote"><p>b</p></aside>'])
    expect(new XhtmlWriter({ baseHref: 'text/a.xhtml', isEpub2: true }).blocks(book.blocks(book.span))).toBe('<div><img src="../i.png" alt=""/><p>a</p></div>\n<p>b</p>')
  })
})
