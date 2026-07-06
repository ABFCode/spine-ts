import { describe, it, expect } from 'vitest'
import { parse, isSpineError, SpineError } from '../src/index'
import { decodeEntities } from '../src/entities'
import { parseXmlLenient, textOf, elementsByLocal } from '../src/minidom'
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

  it('recovers a structurally broken OPF (unclosed tags) and warns', () => {
    const book = parse(simpleEpub({ 'OEBPS/content.opf': '<package><metadata><dc:title>Broken' }))
    expect(book.warnings.some((w) => w.code === 'opf' && w.message.includes('recovered'))).toBe(true)
    // the lenient parser still extracts what is there
    expect(book.metadata.title).toBe('Broken')
    // empty manifest/spine fall back to the archive scan
    expect(book.spine.length).toBe(1)
    expect(book.blocks(0).length).toBeGreaterThan(0)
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

  it('decodeEntities handles the malformations XML forbids', () => {
    expect(decodeEntities('a & b', false, true)).toBe('a & b') // raw & stays literal
    expect(decodeEntities('a &amp; b', false, true)).toBe('a & b')
    expect(decodeEntities('a &#169; b', false, true)).toBe('a © b')
    expect(decodeEntities('a &#x2014; b', false, true)).toBe('a — b')
    expect(decodeEntities('a &mdash; b', false, true)).toBe('a — b')
    expect(decodeEntities('a &bogusref; b', false, true)).toBe('a &bogusref; b')
  })

  it('parseXmlLenient reports what it recovered from', () => {
    const clean = parseXmlLenient('<a><b>x</b></a>')
    expect(clean.errors).toEqual([])
    expect(textOf(elementsByLocal(clean.root!, 'b')[0])).toBe('x')
    expect(parseXmlLenient('<a><b>x</a>').errors.some((e) => e.includes('mismatched'))).toBe(true)
    expect(parseXmlLenient('<a><b>x').errors.some((e) => e.includes('unclosed'))).toBe(true)
    expect(parseXmlLenient('<a>x & y</a>').errors).toContain('raw ampersand')
    expect(parseXmlLenient('<a>x &mdash; y</a>').errors).toContain('non-XML named entity')
    expect(parseXmlLenient('').root).toBeNull()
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

describe('unknown named entities', () => {
  it('leaves them literal and surfaces an entity warning', () => {
    const chapter = CHAPTER1.replace('Hello world', 'Hello &mopf;orld &ThickSpace; here')
    const book = parse(simpleEpub({ 'OEBPS/chapter1.xhtml': chapter }))
    const text = book
      .blocks(0)
      .flatMap((b) => b.inlines ?? [])
      .map((i) => i.text ?? '')
      .join('')
    expect(text).toContain('&mopf;orld')
    const warning = book.warnings.find((w) => w.code === 'entity')
    expect(warning).toBeDefined()
    expect(warning!.message).toContain('&mopf;')
    expect(warning!.message).toContain('&ThickSpace;')
  })

  it('does not warn for supported or numeric references', () => {
    const chapter = CHAPTER1.replace('Hello world', 'A &mdash; B &#8212; C &amp; D')
    const book = parse(simpleEpub({ 'OEBPS/chapter1.xhtml': chapter }))
    book.blocks(0)
    expect(book.warnings.some((w) => w.code === 'entity')).toBe(false)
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
