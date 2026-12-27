// Regressions from the December 2026 review: content that silently vanished,
// ran together, or landed in the wrong chapter.
import { describe, it, expect } from 'vitest'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { parse } from '../src/book'
import { blocksToText } from '../src/chunk'
import { decodeHrefPath, resolvePath } from '../src/util'
import { encodeHref } from '../src/write/escape'
import { bookToSpec } from '../src/write/fromBook'
import { writeEpub } from '../src/write/writeEpub'
import { blocksToXhtml } from '../src/write/xhtmlWriter'
import { parseXhtmlBlocks } from '../src/xhtml'
import type { Inline } from '../src/types'

const page = (body: string, title = 't') =>
  `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${title}</title></head><body>${body}</body></html>`

interface Item { name: string; href?: string; body: string | Uint8Array; type?: string }

/** `name` is the zip entry, `href` how the manifest spells it. Items without a type are chapters. */
function epub(items: Item[], toc = '', extra: Record<string, string> = {}): Uint8Array {
  const all: Item[] = [...items, { name: 'nav.xhtml', body: page(`<nav epub:type="toc"><ol>${toc}</ol></nav>`), type: 'nav' }]
  const manifest = all.map((item, i) => {
    const type = item.type === undefined || item.type === 'nav' ? 'application/xhtml+xml' : item.type
    return `<item id="i${i}" href="${item.href ?? item.name}" media-type="${type}"${item.type === 'nav' ? ' properties="nav"' : ''}/>`
  })
  const spine = items.map((item, i) => (item.type === undefined ? `<itemref idref="i${i}"/>` : ''))
  const files: Record<string, Uint8Array> = {
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="OPS/p.opf"/></rootfiles></container>'),
    'OPS/p.opf': strToU8(
      `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title></metadata><manifest>${manifest.join('')}</manifest><spine>${spine.join('')}</spine></package>`,
    ),
  }
  for (const item of all) files[`OPS/${item.name}`] = typeof item.body === 'string' ? strToU8(item.body) : item.body
  for (const [name, text] of Object.entries(extra)) files[name] = strToU8(text)
  return zipSync(files)
}

const text = (body: string) => blocksToText(parseXhtmlBlocks(page(body)))
const kinds = (body: string) => parseXhtmlBlocks(page(body)).map((b) => b.kind)
const plain = (inlines?: Inline[]) => (inlines ?? []).map((i) => i.text ?? '').join('')

describe('characters whose lowercase form is longer', () => {
  it.each(['İ', 'İSTİKLAL MARŞI', 'İİİİİİİİİİİİİİİİİİİİ'])('a title of %s does not swallow the chapter', (title) => {
    const book = parse(epub([{ name: 'c.xhtml', body: page('<h1>Bir</h1><p>Merhaba.</p>', title) }]))
    expect(book.chapters().map((c) => c.text)).toEqual(['Bir\n\nMerhaba.'])
  })

  it('matches the end tag in any case, but only the whole name', () => {
    expect(blocksToText(parseXhtmlBlocks('<html><head><title>İ</titles></TITLE></head><body><p>x</p></body></html>'))).toBe('x')
  })

  it('keeps body text around an inline SVG title intact', () => {
    expect(text('<p>İİİİ</p><svg><title>map</title></svg><p>After.</p>')).toBe('İİİİ\n\nmap\n\nAfter.')
  })
})

describe('percent-encoded hrefs', () => {
  const png = new Uint8Array([1, 2, 3])
  const book = () =>
    parse(
      epub(
        [
          { name: 'Chapter 1.xhtml', href: 'Chapter%201.xhtml', body: page('<h1 id="章1">One</h1><p>First.</p><p><img src="my%20pic.png" alt=""/> <a href="B%C3%B6l%C3%BCm.xhtml#s">next</a></p>') },
          { name: 'Bölüm.xhtml', href: 'B%C3%B6l%C3%BCm.xhtml', body: page('<p id="s">Second.</p>') },
          { name: 'my pic.png', href: 'my%20pic.png', body: png, type: 'image/png' },
        ],
        '<li><a href="Chapter%201.xhtml#%E7%AB%A01">One</a></li><li><a href="B%C3%B6l%C3%BCm.xhtml">Two</a></li>',
      ),
    )

  it('finds the chapters, contents targets, links and images', () => {
    const b = book()
    expect(b.chapters().map((c) => [c.title, c.text])).toEqual([
      ['One', 'One\n\nFirst.\n\n[image] next'],
      ['Two', 'Second.'],
    ])
    expect(b.warnings.map((w) => w.message)).toEqual([expect.stringContaining('names no cover')])
    const inlines = b.blocks(0)[2].inlines!
    expect(b.openResource(inlines[0].src!)).toEqual(png)
    expect(b.resolveAnchor(inlines.at(-1)!.href!)).toMatchObject({ spineIndex: 1, blockIndex: 0 })
    expect(b.resolveAnchor(b.toc[0].href)).toMatchObject({ spineIndex: 0, blockIndex: 0, id: '章1' })
  })

  it('accepts the raw href as well', () => {
    expect(book().openResource('OPS/my%20pic.png')).toEqual(png)
  })

  it('survives a rewrite, with escaped references', () => {
    const bytes = writeEpub(bookToSpec(book()))
    const again = parse(bytes)
    expect(again.chapters().map((c) => c.text)).toEqual(book().chapters().map((c) => c.text))
    expect(again.openResource('OPS/my pic.png')).toEqual(png)
    const opf = again.openTextResource(again.rootfilePath)
    expect(opf).toContain('href="Chapter%201.xhtml"')
  })

  it('finds entries whose stored name is itself escaped, or holds a "#"', () => {
    const b = parse(
      epub([
        { name: 'a%20b.xhtml', body: page('<p>Escaped name.</p>') },
        { name: 'No #1.xhtml', href: 'No%20%231.xhtml', body: page('<p>Hash name.</p>') },
        { name: '100%.xhtml', body: page('<p>Bare percent.</p>') },
      ]),
    )
    const texts = ['Escaped name.', 'Hash name.', 'Bare percent.']
    expect(b.chapters().map((c) => c.text)).toEqual(texts)
    const bytes = writeEpub(bookToSpec(b))
    expect(Object.keys(unzipSync(bytes))).toContain('OPS/No #1.xhtml')
    expect(parse(bytes).chapters().map((c) => c.text)).toEqual(texts)
  })

  it('still recognizes an encrypted chapter', () => {
    const encryption = '<encryption><EncryptedData><EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/><CipherData><CipherReference URI="OPS/Chapter%201.xhtml"/></CipherData></EncryptedData></encryption>'
    const bytes = epub([{ name: 'Chapter 1.xhtml', href: 'Chapter%201.xhtml', body: page('<p>x</p>') }], '', { 'META-INF/encryption.xml': encryption })
    expect(() => parse(bytes)).toThrow(expect.objectContaining({ code: 'drm_encrypted' }))
  })

  it('never decodes a path into a URL scheme, query or fragment', () => {
    expect(resolvePath('OPS', 'javascript%3Aalert(1)')).toBe('OPS/javascript%3Aalert(1)')
    expect(resolvePath('', 'javascript%3aalert(1)')).toBe('javascript%3Aalert(1)')
    expect(decodeHrefPath('a%23b%3Fc%2Fd%20e')).toBe('a%23b%3Fc%2Fd e')
    expect(decodeHrefPath('bad%E9%20escape')).toBe('bad%E9%20escape')
    expect(resolvePath('OPS/text', '%2e%2e/a.xhtml')).toBe('OPS/a.xhtml')
  })

  it('escapes only what markup needs', () => {
    expect(encodeHref('a b/100%/ç"|.xhtml#frag ment')).toBe('a%20b/100%25/ç%22%7C.xhtml#frag ment')
    expect(encodeHref('No %231.xhtml')).toBe('No%20%231.xhtml')
    expect(encodeHref('https://x.test/a b')).toBe('https://x.test/a b')
  })
})

describe('block boundaries', () => {
  it.each([
    ['adjacent divs', '<div>One.</div><div>Two.</div>', 'One.\n\nTwo.'],
    ['a div after loose text', 'One.<div>Two.</div>three', 'One.\n\nTwo.\n\nthree'],
    ['definition lists', '<dl><dt>Term</dt><dd>Definition</dd></dl>', 'Term\n\nDefinition'],
    ['unclosed paragraphs', '<p>One.<p>Two.', 'One.\n\nTwo.'],
    ['nested lists', '<ul><li>Fruit<ul><li>Apple</li></ul></li><li>Nut</li></ul>', '- Fruit\n\n- Apple\n\n- Nut'],
    ['a quote between text', '<div>Intro<blockquote>Quote</blockquote>after</div>', 'Intro\n\nQuote\n\nafter'],
    ['paragraphs in a cell', '<table><tr><td><p>One</p>\n<p>Two</p></td><td><ul><li>x</li><li>y</li></ul></td></tr></table>', 'One\nTwo\tx\ny'],
    ['paragraphs in a caption', '<figure><img src="a"/><figcaption><p>Fig 1</p><p>Desc</p></figcaption></figure>', 'Fig 1\nDesc'],
    ['divs in a heading', '<h1><div>Chapter 1</div><div>Dawn</div></h1>', 'Chapter 1\nDawn'],
    ['divs in pre', '<pre><div>  a</div><div>  b</div></pre>', '  a\n  b'],
    ['a table caption', '<table><caption>Table 3. Rainfall</caption><tr><td>a</td><td>b</td></tr></table>', 'Table 3. Rainfall\na\tb'],
  ])('%s', (_name, body, expected) => {
    expect(text(body)).toBe(expected)
  })

  it('keeps one table when its cells hold blocks', () => {
    expect(kinds('<table><tr><td><h3>H</h3><hr/><pre>x</pre><figure><img src="a"/></figure></td></tr></table><p>z</p>')).toEqual(['table', 'paragraph'])
  })

  it('leaves code listings and quotes in a figure as blocks beside the caption', () => {
    const blocks = parseXhtmlBlocks(page('<figure id="f"><pre>  if (x)\n    y()</pre><figcaption>Example 1</figcaption></figure>'))
    expect(blocks.map((b) => b.kind)).toEqual(['pre', 'figure'])
    expect(blocks[0]).toMatchObject({ anchors: ['f'], inlines: [{ text: '  if (x)\n    y()' }] })
    expect(plain(blocks[1].figure!.caption)).toBe('Example 1')
    expect(kinds('<figure><blockquote><p>Q</p></blockquote><figcaption>Author</figcaption></figure>')).toEqual(['blockquote', 'figure'])
  })

  it('does not let a stray figcaption absorb the rest of the document', () => {
    expect(kinds('<figcaption>Lone</figcaption><p>Body</p>')).toEqual(['figure', 'paragraph'])
  })
})

describe('ids and list items', () => {
  it('puts div text in the chapter it belongs to', () => {
    const body = page('<h2 id="c1">One</h2><div>First.</div><div>Last of one.</div><h2 id="c2">Two</h2><div>Second.</div>')
    const book = parse(epub([{ name: 'c.xhtml', body }], '<li><a href="c.xhtml#c1">One</a></li><li><a href="c.xhtml#c2">Two</a></li>'))
    expect(book.chapters().map((c) => c.text)).toEqual(['One\n\nFirst.\n\nLast of one.', 'Two\n\nSecond.'])
  })

  it('attaches a heading id to the heading, not to a stray line break before it', () => {
    const blocks = parseXhtmlBlocks(page('<br/><h2 id="c7">Seven</h2>'))
    expect(blocks.find((b) => b.anchors?.includes('c7'))?.kind).toBe('heading')
  })

  it('resolves a footnote written as <li><p> to its text', () => {
    const body = page('<p><a epub:type="noteref" href="#fn1">1</a></p><ol><li id="fn1" epub:type="footnote"><p>The note.</p><p>More.</p></li></ol>')
    const book = parse(epub([{ name: 'c.xhtml', body }]))
    const at = book.resolveAnchor('OPS/c.xhtml#fn1')!
    expect(book.blocks(0)[at.blockIndex]).toMatchObject({ kind: 'list_item', epubType: 'footnote', inlines: [{ text: 'The note.' }] })
    expect(kinds('<ul><li><p>a</p></li><li><div>b</div></li></ul>')).toEqual(['list_item', 'list_item'])
  })

  it('moves the id of an item that only wraps a block onto that block', () => {
    expect(parseXhtmlBlocks(page('<ul><li id="x"><h3>H</h3></li></ul>'))).toMatchObject([{ kind: 'heading', anchors: ['x'] }])
  })
})

describe('writer', () => {
  it('round-trips table captions, with and without extra ids', () => {
    const body = '<table id="t"><caption><a id="u"></a>Cap <em>x</em></caption><tr><td><p>1</p><p>2</p></td></tr></table>'
    const blocks = parseXhtmlBlocks(page(body))
    const xhtml = blocksToXhtml(blocks)
    expect(xhtml).toContain('<caption><a id="u"></a>Cap <em>x</em></caption>')
    expect(parseXhtmlBlocks(xhtml)).toEqual(blocks)
  })
})
