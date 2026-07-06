import { describe, it, expect } from 'vitest'
import { parse, isSpineError, SpineError } from '../src/index'
import { sanitizeXml } from '../src/dom'
import {
  simpleEpub,
  simpleOpf,
  makeZip,
  utf16Bytes,
  encryptionXml,
  CONTAINER_XML,
  CHAPTER1,
} from './helpers'

function errorCode(fn: () => unknown): string {
  try {
    fn()
  } catch (e) {
    if (isSpineError(e)) return e.code
    throw e
  }
  return ''
}

describe('input validation', () => {
  it('throws empty_input on empty bytes', () => {
    expect(errorCode(() => parse(new Uint8Array(0)))).toBe('empty_input')
  })

  it('throws invalid_zip on garbage bytes', () => {
    expect(errorCode(() => parse(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])))).toBe('invalid_zip')
  })

  it('parses the synthetic epub cleanly', () => {
    const book = parse(simpleEpub())
    expect(book.metadata.title).toBe('Test Book')
    expect(book.spine.length).toBe(1)
    expect(book.warnings).toEqual([])
  })
})

describe('malformed XML recovery', () => {
  it('recovers an OPF with a raw ampersand', () => {
    const book = parse(simpleEpub({ 'OEBPS/content.opf': simpleOpf('AT&T Stories') }))
    expect(book.metadata.title).toBe('AT&T Stories')
    expect(book.warnings.some((w) => w.code === 'opf' && w.message.includes('recovered'))).toBe(true)
  })

  it('recovers an OPF with HTML-only entities', () => {
    const book = parse(simpleEpub({ 'OEBPS/content.opf': simpleOpf('War &mdash; Peace') }))
    expect(book.metadata.title).toBe('War — Peace')
  })

  it('falls back to archive scan when the OPF is structurally broken', () => {
    const book = parse(simpleEpub({ 'OEBPS/content.opf': '<package><metadata><dc:title>Broken' }))
    expect(book.warnings.some((w) => w.code === 'opf')).toBe(true)
    // fallback manifest/spine still finds the chapter
    expect(book.spine.length).toBe(1)
    expect(book.blocks(0).length).toBeGreaterThan(0)
    // fillMissingMetadata pulls the title from the first document
    expect(book.metadata.title).toBe('Ch1')
  })

  it('falls back to heading-derived TOC when the NCX is malformed', () => {
    const opf = simpleOpf().replace(
      '<item id="c1"',
      '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/><item id="c1"',
    ).replace('<spine>', '<spine toc="ncx">')
    const book = parse(simpleEpub({ 'OEBPS/content.opf': opf, 'OEBPS/toc.ncx': '<ncx><navMap><navPoint>' }))
    expect(book.warnings.some((w) => w.code === 'toc')).toBe(true)
    expect(book.toc.length).toBe(1)
    expect(book.toc[0].label).toBe('Chapter One')
  })

  it('sanitizeXml fixes ampersands and entities but keeps valid references', () => {
    expect(sanitizeXml('a & b')).toBe('a &amp; b')
    expect(sanitizeXml('a &amp; b')).toBe('a &amp; b')
    expect(sanitizeXml('a &#169; b')).toBe('a &#169; b')
    expect(sanitizeXml('a &#x2014; b')).toBe('a &#x2014; b')
    expect(sanitizeXml('a &mdash; b')).toBe('a &#8212; b')
    expect(sanitizeXml('a &bogusref; b')).toBe('a &amp;bogusref; b')
  })
})

describe('text encodings', () => {
  it('decodes UTF-16LE content documents', () => {
    const book = parse(simpleEpub({ 'OEBPS/chapter1.xhtml': utf16Bytes(CHAPTER1, 'le') }))
    const text = book
      .blocks(0)
      .flatMap((b) => b.inlines ?? [])
      .map((i) => i.text ?? '')
      .join('')
    expect(text).toContain('Hello world with flair here.')
  })

  it('decodes UTF-16BE content documents', () => {
    const book = parse(simpleEpub({ 'OEBPS/chapter1.xhtml': utf16Bytes(CHAPTER1, 'be') }))
    expect(book.blocks(0).length).toBeGreaterThan(0)
  })

  it('strips a UTF-8 BOM before XML parsing', () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf])
    const container = new Uint8Array([...bom, ...new TextEncoder().encode(CONTAINER_XML)])
    const book = parse(simpleEpub({ 'META-INF/container.xml': container }))
    expect(book.metadata.title).toBe('Test Book')
    expect(book.warnings).toEqual([])
  })
})

describe('DRM detection', () => {
  const AES = 'http://www.w3.org/2001/04/xmlenc#aes128-cbc'

  it('throws drm_encrypted when spine content is encrypted', () => {
    const epub = simpleEpub({
      'META-INF/encryption.xml': encryptionXml([{ uri: 'OEBPS/chapter1.xhtml', algorithm: AES }]),
    })
    let caught: unknown
    try {
      parse(epub)
    } catch (e) {
      caught = e
    }
    expect(caught).toBeInstanceOf(SpineError)
    expect(isSpineError(caught, 'drm_encrypted')).toBe(true)
  })

  it('ignores font obfuscation', () => {
    const epub = simpleEpub({
      'META-INF/encryption.xml': encryptionXml([
        { uri: 'OEBPS/fonts/serif.otf', algorithm: 'http://www.idpf.org/2008/embedding' },
      ]),
    })
    const book = parse(epub)
    expect(book.metadata.title).toBe('Test Book')
    expect(book.warnings.some((w) => w.code === 'drm')).toBe(false)
  })

  it('warns (but parses) when only non-spine resources are encrypted', () => {
    const epub = simpleEpub({
      'META-INF/encryption.xml': encryptionXml([{ uri: 'OEBPS/images/map.png', algorithm: AES }]),
    })
    const book = parse(epub)
    expect(book.metadata.title).toBe('Test Book')
    expect(book.warnings.some((w) => w.code === 'drm')).toBe(true)
  })
})
