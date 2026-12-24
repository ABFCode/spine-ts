import { describe, it, expect } from 'vitest'
import { parse } from '../src/index'
import { makeZip, CHAPTER1 } from './helpers'

const CH = (title: string, heading: string) => `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>${title}</title></head>
<body><h1>${heading}</h1><p>Body text for ${heading}.</p></body></html>`

describe('no-container fallback', () => {
  it('scans the archive, infers a spine, and derives metadata + TOC', () => {
    const book = parse(
      makeZip({
        'a/ch1.xhtml': CH('My Recovered Book', 'First Part'),
        'a/ch2.xhtml': CH('ignored', 'Second Part'),
        'notes.txt': 'not html',
      }),
    )
    expect(book.warnings.some((w) => w.code === 'container')).toBe(true)
    expect(book.spine.map((s) => s.href)).toEqual(['a/ch1.xhtml', 'a/ch2.xhtml'])
    expect(book.metadata.title).toBe('My Recovered Book')
    expect(book.toc.map((t) => t.label)).toEqual(['First Part', 'Second Part'])
    expect(book.blocks(1).length).toBeGreaterThan(0)
  })

  it('throws no_spine when nothing parseable exists', () => {
    expect(() => parse(makeZip({ 'readme.txt': 'hi' }))).toThrowError('no spine content found')
  })
})

describe('multiple rootfiles', () => {
  const containerTwo = `<?xml version="1.0"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
  <rootfiles>
    <rootfile full-path="tiny.opf" media-type="application/oebps-package+xml"/>
    <rootfile full-path="big.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`

  const opfFor = (title: string, chapters: string[]) => `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0">
  <metadata><dc:title>${title}</dc:title></metadata>
  <manifest>${chapters.map((c, i) => `<item id="c${i}" href="${c}" media-type="application/xhtml+xml"/>`).join('')}</manifest>
  <spine>${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine>
</package>`

  it('selects the rootfile with the larger spine', () => {
    const book = parse(
      makeZip({
        'META-INF/container.xml': containerTwo,
        'tiny.opf': opfFor('Tiny', ['ch1.xhtml']),
        'big.opf': opfFor('Big', ['ch1.xhtml', 'ch2.xhtml']),
        'ch1.xhtml': CHAPTER1,
        'ch2.xhtml': CHAPTER1,
      }),
    )
    expect(book.metadata.title).toBe('Big')
    expect(book.spine.length).toBe(2)
  })
})

describe('anchor resolution end-to-end', () => {
  const chapterWithAnchor = `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title></head>
<body><h1 id="top">Head</h1><p id="mark">Target paragraph.</p></body></html>`

  const opf = `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0">
  <metadata><dc:title>Anchors</dc:title></metadata>
  <manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>
  <spine><itemref idref="c1"/></spine>
</package>`

  it('resolveAnchor finds ids and documents, and says which it found', () => {
    const book = parse(
      makeZip({
        'META-INF/container.xml': `<?xml version="1.0"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
  <rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
        'content.opf': opf,
        'ch1.xhtml': chapterWithAnchor,
      }),
    )
    const mark = { href: 'ch1.xhtml', spineIndex: 0, blockIndex: 1, id: 'mark' }
    expect(book.resolveAnchor('ch1.xhtml#mark')).toEqual(mark)
    expect(book.resolveAnchor('#mark')).toEqual(mark)
    // like a browser: an unknown fragment leads to the top of the document
    const top = { href: 'ch1.xhtml', spineIndex: 0, blockIndex: 0 }
    expect(book.resolveAnchor('ch1.xhtml')).toEqual(top)
    expect(book.resolveAnchor('ch1.xhtml#nope')).toEqual(top)
    for (const nowhere of ['gone.xhtml#mark', '#nope', '#', '', 'https://x.test/ch1.xhtml#mark']) {
      expect(book.resolveAnchor(nowhere), nowhere).toBeUndefined()
    }
  })
})
