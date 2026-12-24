import { describe, it, expect } from 'vitest'
import { parse } from '../src/index'
import { decodeText } from '../src/container'
import { bookToSpec, writeEpub } from '../src/write'
import { CONTAINER_XML, makeZip } from './helpers'

const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0))
const join = (...parts: (string | number[])[]) => Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...ascii(p)] : p)))
const PRIVET = [0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2] // Привет in windows-1251
const HTML = '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>P</title>'

const epub = (page: Uint8Array, version = '3.0') =>
  makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="${version}" unique-identifier="uid"><metadata><dc:title>T</dc:title><dc:identifier id="uid">x</dc:identifier><dc:language>ru</dc:language></metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>`,
    'OEBPS/c.xhtml': page,
  })

describe('pages in an older encoding', () => {
  it.each<[string, Uint8Array, string]>([
    ['the XML declaration', join('<?xml version="1.0" encoding="windows-1251"?><p>', PRIVET, '</p>'), 'Привет'],
    ['a meta charset', join('<html><head><meta charset="windows-1251"/></head><p>', PRIVET, '</p></html>'), 'Привет'],
    ['a meta content type', join('<html><head><meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS"/></head><p>', [0x93, 0xfa, 0x96, 0x7b], '</p></html>'), '日本'],
    ['a stylesheet', join('@charset "iso-8859-1"; /* caf', [0xe9], ' */'), 'café'],
  ])('reads the one named by %s', (_, bytes, text) => expect(decodeText(bytes)).toContain(text))

  it('trusts UTF-8 over a wrong name, and does not guess', () => {
    const utf8 = new TextEncoder().encode('<?xml version="1.0" encoding="iso-8859-1"?><p>Привет</p>')
    expect(decodeText(utf8)).toContain('Привет')
    expect(decodeText(join('<p>caf', [0xe9], '</p>'))).toContain('caf\ufffd')
    expect(decodeText(join('<?xml version="1.0" encoding="x-nobody"?><p>', [0xe9], '</p>'))).toContain('\ufffd')
    expect(decodeText(join('<?xml version="1.0" encoding="utf-8"?><p>', [0xe9], '</p>'))).toContain('\ufffd')
  })

  it('keeps UTF-8 that has a flaw or a real U+FFFD, whatever it names', () => {
    const utf8 = (s: string) => [...new TextEncoder().encode(s)]
    const head = '<?xml version="1.0" encoding="iso-8859-1"?><p>'
    expect(decodeText(join(head, utf8('Привет café \ufffd naïve'), '</p>'))).toContain('Привет café \ufffd naïve')
    expect(decodeText(join(head, utf8('Привет '), [0xe9], '</p>'))).toContain('Привет \ufffd')
    expect(decodeText(join(head, 'caf', [0xe9], '</p>'))).toContain('café')
  })

  it('changes the name in the right place after letters that grow when lowercased', () => {
    const page = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>İçindekiler</title><meta name="description" content="On the charset=latin1 problem"/><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"/></head><body><p>x</p></body></html>`
    const out = parse(writeEpub(bookToSpec(parse(epub(new TextEncoder().encode(page)))))).openTextResource('OEBPS/c.xhtml')
    expect(out).toBe(page.replace(/<!DOCTYPE[^>]*>/, '<!DOCTYPE html>').replace('charset=UTF-8', 'charset=utf-8'))
  })

  it('keeps a page that names an older encoding but does not use it', () => {
    const page = ascii(`${HTML}<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1"/></head><body><p>plain</p></body></html>`)
    expect(parse(writeEpub(bookToSpec(parse(epub(page))))).openResource('OEBPS/c.xhtml')).toEqual(page)
  })

  it.each(['3.0', '2.0'])('writes them as UTF-8 and changes nothing else (EPUB %s)', (version) => {
    const page = (encoding: string, charset: string) => [`<?xml version="1.0" encoding="${encoding}"?>\n${HTML}<meta http-equiv="Content-Type" content="text/html; charset=${charset}"/></head><body class="x"><p>`, '</p></body></html>']
    const [before, after] = page('windows-1251', 'windows-1251')
    const book = parse(epub(join(before, PRIVET, after), version))
    expect(book.chapters()[0].text).toBe('Привет')
    const again = parse(writeEpub(bookToSpec(book)))
    expect(new TextDecoder('utf-8', { fatal: true }).decode(again.openResource('OEBPS/c.xhtml'))).toBe(page('UTF-8', 'utf-8').join('Привет'))
  })
})
