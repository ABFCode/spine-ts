// The way from the bytes of a file to its pages: archive, encoding, package, contents
// lists, and blocks. Rare forms that files really have, and damage that must stay small.
import { deflateRawSync } from 'node:zlib'
import { zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { blockInlines, parse, type Block, type Inline, type TocItem } from './engine'
import { Archive, decodeText, isLegacyEncoded, parseContainer } from '../src/container'
import { parseXmlLenient } from '../src/minidom'
import { parseOpf, resolveCover } from '../src/opf'
import { parseToc, resolveNcxPath } from '../src/toc'
import { tokenize } from '../src/tokenizer'
import { decodeFragment } from '../src/util'
import { parseXhtmlBlocks, type BlockParserOptions } from '../src/xhtml'
import { readCentralDirectory, readEntry } from '../src/zip'
import { CONTAINER_XML, encryptionXml, makeZip, simpleEpub, simpleOpf, utf16Bytes } from './helpers'

const bytes = (...parts: (string | number[])[]) => Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...Buffer.from(p)] : p)))
const codeOf = (work: () => unknown) => {
  try {
    work()
  } catch (e) {
    const { code, message } = e as { code?: string; message: string }
    return { code, message }
  }
  return undefined
}

// ── zip ─────────────────────────────────────────────────────────────────────

const WIDE = 0xffffffff
/** `value` in `size` bytes, lowest first. */
const le = (size: number, value: number) => Array.from({ length: size }, (_, i) => Math.floor(value / 256 ** i) % 256)

type Field = 'full' | 'packed' | 'at'
interface Entry {
  name?: string | number[]
  text?: string
  /** The numbers that stand in the zip64 field, not in the header. */
  wide?: Field[]
  /** Other extra fields, before the zip64 one. */
  before?: number[]
  comment?: string
  /** In place of the true ones. */
  claims?: Partial<Record<Field, number>>
}

/** A zip of deflated files, written by hand from the format's description (APPNOTE.TXT 4.3). */
function zipOf(entries: Entry[], { comment = '', count = entries.length, at, zip64, record = true }: { comment?: string; count?: number; at?: number; zip64?: boolean; record?: boolean } = {}): Uint8Array {
  const out: number[] = []
  const central: number[] = []
  for (const { name = 'a.xhtml', text = 'Text.', wide = [], before = [], comment = '', claims } of entries) {
    const [id, packed] = [bytes(name), deflateRawSync(text)]
    const is = { full: Buffer.byteLength(text), packed: packed.length, at: out.length, ...claims }
    const field = (['full', 'packed', 'at'] as const).filter((f) => wide.includes(f)).flatMap((f) => le(8, is[f]))
    const extra = [...before, ...(field.length > 0 ? [...le(2, 1), ...le(2, field.length), ...field] : [])]
    const head = (f: Field) => le(4, wide.includes(f) ? WIDE : is[f])
    // a time stamp that only the copy of the header in front of the file has, as Info-ZIP writes it
    const stamp = [...le(2, 0x5455), ...le(2, 5), 1, 0, 0, 0, 0]
    out.push(...le(4, 0x04034b50), ...le(2, 45), ...le(2, 0), ...le(2, 8), ...le(8, 0), ...le(4, packed.length), ...le(4, is.full), ...le(2, id.length), ...le(2, stamp.length), ...id, ...stamp, ...packed)
    central.push(...le(4, 0x02014b50), ...le(2, 45), ...le(2, 45), ...le(2, 0), ...le(2, 8), ...le(8, 0), ...head('packed'), ...head('full'), ...le(2, id.length), ...le(2, extra.length), ...le(2, comment.length), ...le(8, 0), ...head('at'), ...id, ...extra, ...bytes(comment))
  }
  const start = out.length
  out.push(...central)
  if (zip64) {
    const end64 = out.length
    if (!record) out.push(...le(56, 0))
    else out.push(...le(4, 0x06064b50), ...le(8, 44), ...le(2, 45), ...le(2, 45), ...le(8, 0), ...le(8, entries.length), ...le(8, entries.length), ...le(8, central.length), ...le(8, start))
    out.push(...le(4, 0x07064b50), ...le(4, 0), ...le(8, end64), ...le(4, 1))
  }
  out.push(...le(4, 0x06054b50), ...le(4, 0), ...le(2, count), ...le(2, count), ...le(4, central.length), ...le(4, at ?? start), ...le(2, comment.length), ...bytes(comment))
  return Uint8Array.from(out)
}
const textsOf = (data: Uint8Array) => readCentralDirectory(data).map((entry) => Buffer.from(readEntry(data, entry) ?? 'missing').toString())

describe('a zip64 archive', () => {
  const two: Entry[] = [{ name: 'a.xhtml', text: 'First page.' }, { name: 'b.xhtml', text: 'Second.' }]

  it.each([
    ['how many files there are', { count: 0xffff }],
    ['where the list of files is', { at: WIDE }],
    ['both', { count: 0xffff, at: WIDE }],
  ])('says in its own end record %s', (_, old) => {
    expect(textsOf(zipOf(two, { zip64: true, ...old }))).toEqual(['First page.', 'Second.'])
  })

  it('can hold more files than the old end record can count', () => {
    const files = 65_537
    const entry = Buffer.from([...le(4, 0x02014b50), ...le(24, 0), ...le(2, 1), ...le(16, 0), 97])
    const list = Buffer.alloc(files * entry.length, entry)
    const end = [...le(4, 0x06064b50), ...le(8, 44), ...le(12, 0), ...le(8, files), ...le(8, files), ...le(8, list.length), ...le(8, 0), ...le(4, 0x07064b50), ...le(4, 0), ...le(8, list.length), ...le(4, 1)]
    const old = [...le(4, 0x06054b50), ...le(4, 0), ...le(2, 0xffff), ...le(2, 0xffff), ...le(4, WIDE), ...le(4, 0), ...le(2, 0)]
    expect(readCentralDirectory(Buffer.concat([list, Buffer.from([...end, ...old])]))).toHaveLength(files)
  })

  it.each<[Field[]]>([[['full']], [['packed']], [['at']], [['full', 'packed']], [['full', 'at']], [['packed', 'at']], [['full', 'packed', 'at']]])('keeps %j of a file in the extra field, in the fixed order', (wide) => {
    const files = two.map((file) => ({ ...file, wide }))
    expect(textsOf(zipOf(files))).toEqual(['First page.', 'Second.'])
    // after a time stamp and an empty field, with a comment on the file
    const before = [...le(2, 0x5455), ...le(2, 5), 1, 1, 0, 8, 0, ...le(2, 0x9999), ...le(2, 0)]
    expect(textsOf(zipOf(files.map((file) => ({ ...file, before, comment: 'note' })), { zip64: true, at: WIDE }))).toEqual(['First page.', 'Second.'])
  })

  it('gives sizes and places beyond 4 GB as they are', () => {
    const [entry] = readCentralDirectory(zipOf([{ wide: ['full', 'packed', 'at'], claims: { packed: 5 * 2 ** 30 + 7, at: 6 * 2 ** 32 + 9 } }]))
    expect(entry).toMatchObject({ compressedSize: 5 * 2 ** 30 + 7, offset: 6 * 2 ** 32 + 9 })
  })

  it('is read by its old end record where the new one is not where it should be', () => {
    expect(textsOf(zipOf(two, { count: 0xffff, zip64: true, record: false }))).toEqual(['First page.', 'Second.'])
    expect(textsOf(zipOf(two, { count: 0xffff }))).toEqual(['First page.', 'Second.'])
  })

  it('loses only the file whose field is missing', () => {
    const data = zipOf(two)
    const at = Buffer.from(data).indexOf(Buffer.from(le(4, 0x02014b50)))
    data.set(le(4, WIDE), at + 20)
    expect(textsOf(data)).toEqual(['missing', 'Second.'])
  })
})

describe('an archive', () => {
  it('may have other bytes in front of it, and behind it', () => {
    const zip = zipOf([{ name: 'a.xhtml', text: 'One' }, { name: 'b.xhtml', text: 'Two' }])
    const both = new Uint8Array([...bytes('HTTP/1.1 200 OK\r\n\r\n'), ...zip, ...bytes('\r\n')])
    const read = (data: Uint8Array) => readCentralDirectory(data).map((entry) => [entry.name, Buffer.from(readEntry(data, entry)!).toString()])
    expect(read(both)).toEqual([['a.xhtml', 'One'], ['b.xhtml', 'Two']])
    expect(read(both)).toEqual(read(zip))
    // with numbers for large archives, of which the end says where it is itself
    const large = zipOf([{ name: 'a.xhtml', text: 'One' }, { name: 'b.xhtml', text: 'Two' }], { count: 0xffff, at: WIDE, zip64: true })
    expect(read(new Uint8Array([0, ...large]))).toEqual(read(zip))
    // also where the usual end would do, says only one of them, or the end has more to tell
    const two = [{ name: 'a.xhtml', text: 'One' }, { name: 'b.xhtml', text: 'Two' }]
    const usual = zipOf(two, { zip64: true })
    const sizeOnly = usual.slice()
    sizeOnly.set(le(4, WIDE), usual.length - 10)
    const end = Buffer.from(usual).lastIndexOf(Buffer.from(le(4, 0x07064b50)))
    const longer = new Uint8Array([...usual.subarray(0, end), 1, 2, 3, 4, 5, 6, ...usual.subarray(end)])
    longer.set(le(8, 50), end - 52)
    for (const zip64 of [usual, sizeOnly, longer]) for (const front of [[], [0], [9, 9, 9, 9]]) expect(read(new Uint8Array([...front, ...zip64]))).toEqual(read(zip))
  })

  it('is not taken for a moved one because of what stands behind its list', () => {
    // 76 bytes of end records, as long as the first of its files, which the list names last
    const b = { name: 'b'.repeat(30), text: 'Two' }
    for (let length = 25; length < 40; length++) {
      const zip = zipOf([{ name: 'a'.repeat(length), text: 'One' }, b], { zip64: true })
      const list = Buffer.from(zip).indexOf(Buffer.from(le(4, 0x02014b50)))
      const second = list + 46 + length
      const turned = new Uint8Array([...zip.subarray(0, list), ...zip.subarray(second, second + 76), ...zip.subarray(list, second), ...zip.subarray(second + 76)])
      expect(textsOf(turned)).toEqual(['Two', 'One'])
    }
  })

  it('may have other bytes in front of it, and in its place what looks like a list of files', () => {
    const zip = zipSync({ a: [Uint8Array.of(0x50, 0x4b, 1, 2), { level: 0 }] })
    expect(textsOf(new Uint8Array([0, 0, 0, 0, ...zip]))).toEqual(['PK\x01\x02'])
  })

  it('may have the sign for a wrong letter in a name', () => {
    expect(new Archive(zipOf([{ name: '\ufffd.css' }])).names).toEqual(['\ufffd.css'])
  })

  it('may end in a comment, as long as the format allows', () => {
    for (const length of [1, 65_535]) expect(textsOf(zipOf([{}], { comment: 'c'.repeat(length) }))).toEqual(['Text.'])
  })

  it('may be empty', () => expect(readCentralDirectory(zipOf([]))).toEqual([]))

  it('that is none is refused, with a message', () => {
    for (const data of [bytes('PK'), bytes('x'.repeat(500))]) expect(codeOf(() => parse(data))).toEqual({ code: 'invalid_zip', message: expect.stringMatching(/zip/) })
    expect(codeOf(() => parse(new Uint8Array()))).toEqual({ code: 'empty_input', message: expect.stringMatching(/empty/) })
  })

  it('reads files whose names are not UTF-8', () => {
    const archive = new Archive(zipOf([{ name: [...bytes('caf', [0xe9], '.xhtml')], text: 'Coffee.' }, { name: 'b.xhtml' }]))
    expect(archive.names).toEqual([expect.stringMatching(/^caf[^\ufffd]\.xhtml$/), 'b.xhtml'])
    expect(archive.text(archive.names[0])).toBe('Coffee.')
  })

  it('has nothing to give for an entry that is damaged or packed in another way', () => {
    const data = makeZip({ 'a.txt': 'x'.repeat(200) })
    const [entry] = readCentralDirectory(data)
    expect(readEntry(data, entry)).toHaveLength(200)
    expect(readEntry(data, { ...entry, method: 12 })).toBeUndefined() // bzip2
    expect(readEntry(new Uint8Array(100), { ...entry, method: 0 })).toBeUndefined() // no file starts there
    expect(readEntry(data, { ...entry, method: 0, compressedSize: data.length })).toBeUndefined() // not a part of it
  })

  it('lists files, not folders', () => {
    const archive = new Archive(makeZip({ 'OEBPS/': new Uint8Array(), 'OEBPS/a.xhtml': 'a', '/b.xhtml': 'b' }))
    expect(archive.names).toEqual(['OEBPS/a.xhtml', '/b.xhtml'])
    expect(archive.has('OEBPS')).toBe(false)
  })

  it('tells a name with a backslash from the one with a slash, if it has both', () => {
    const archive = new Archive(makeZip({ 'a\\b.xhtml': 'back', 'a/b.xhtml': 'slash' }))
    expect(archive.text('a/b.xhtml')).toBe('slash')
    expect(archive.text('a%5Cb.xhtml')).toBe('back')
  })

  it('finds names with `?`, `#` and `:`, escaped in either case', () => {
    const archive = new Archive(makeZip({ 'why?.xhtml': '1', 'a:b.xhtml': '2', 'no #1.xhtml': '3' }))
    expect(['why%3F.xhtml', 'why%3f.xhtml', 'a%3Ab.xhtml', 'a%3ab.xhtml', 'no%20%231.xhtml'].map((name) => archive.text(name))).toEqual(['1', '1', '2', '2', '3'])
  })
})

// ── encodings ───────────────────────────────────────────────────────────────

describe('the encoding of a file', () => {
  it('is that of the bytes where the name can only be wrong', () => {
    for (const name of ['ISO-10646-UCS-2', 'csUnicode', 'unicode', 'UTF-16']) expect(decodeText(bytes(`<?xml version="1.0" encoding="${name}"?><p>One caf`, [0xe9], '</p>'))).toContain('<p>One caf')
  })

  it('is UTF-16 by its mark, however long the file', () => {
    const text = '<p>Ünïcode 😀</p>'.repeat(12_000)
    for (const length of [0, 4095, 4096, 4097, text.length]) for (const endian of ['le', 'be'] as const) expect(decodeText(utf16Bytes(text.slice(0, length), endian))).toBe(text.slice(0, length))
  })

  it('is not UTF-16 by half a mark', () => {
    expect(decodeText(bytes([0xff], 'AB'))).toBe('\ufffdAB')
    expect(decodeText(bytes([0xfe], 'AB'))).toBe('\ufffdAB')
  })

  it('is UTF-8 also where the first letter looks like its mark', () => {
    for (const text of ['ﻀ', '＿', 'ﬁn']) expect(decodeText(bytes(text))).toBe(text) // EF BB 80, EF BC BF, EF AC 81
    expect(decodeText(bytes([0xef, 0xbb, 0xbf], 'One'))).toBe('One')
  })

  const [cyrillic, inUtf8] = [[0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2], 'Привет'] // the first is windows-1251
  it.each([
    ['an XML declaration with spaces', '<?xml version = "1.0" encoding = "windows-1251" ?><p>'],
    ['a meta with spaces', '<html><meta \n charset = "windows-1251" /><p>'],
    ['a content type with spaces', "<META HTTP-EQUIV = 'Content-Type' CONTENT = 'text/html; charset = windows-1251'><p>"],
    ['one without quotes', '<meta http-equiv=Content-Type content=text/html;charset=windows-1251><p>'],
    ['the second meta, where the first names none', '<meta http-equiv="Content-Type" content="text/html"/><meta charset="windows-1251"/><p>'],
    ['the meta, not a declaration that is only spoken of', '<html><!-- <?xml version="1.0" encoding="utf-8"?> --><meta charset="windows-1251"/><p>'],
  ])('is read from %s', (_, head) => expect(decodeText(bytes(head, cyrillic))).toContain(`<p>${inUtf8}`))

  it('is named by a stylesheet only in its first bytes', () => {
    expect(decodeText(bytes('@charset "windows-1251"; /* ', cyrillic, ' */'))).toContain(inUtf8)
    expect(decodeText(bytes('/* */ @charset "windows-1251"; /* ', cyrillic, ' */'))).not.toContain(inUtf8)
  })

  it('is UTF-8, whatever the file names, where its only odd letter is a real U+FFFD', () => {
    expect(decodeText(bytes('<?xml version="1.0" encoding="iso-8859-1"?><p>a \ufffd b</p>'))).toContain('<p>a \ufffd b</p>')
  })

  it('is the one it names, where some of its letters look like UTF-8', () => {
    const page = (encoding: string, ...letters: number[]) => decodeText(bytes(`<?xml version="1.0" encoding="${encoding}"?><p>`, letters, '</p>'))
    expect(page('iso-8859-1', 0x6e, 0x61, 0xef, 0x76, 0x65)).toContain('<p>naïve</p>') // EF also begins U+FFFD
    expect(page('windows-1251', 0xab, 0xd1, 0xd1, 0xd1, 0xd0, 0xbb)).toContain('<p>«СССР»</p>') // D0 BB is `л` in UTF-8
  })

  it('counts as an old one only where the file names it and uses it', () => {
    expect(isLegacyEncoded(bytes('<?xml version="1.0" encoding="windows-1251"?><p>', cyrillic))).toBe(true)
    expect(isLegacyEncoded(bytes('<?xml version="1.0" encoding="windows-1251"?><p>', inUtf8))).toBe(false)
    expect(isLegacyEncoded(bytes('<p>', cyrillic))).toBe(false)
  })
})

// ── container, encryption ───────────────────────────────────────────────────

describe('container.xml', () => {
  const read = (xml?: string) => () => parseContainer(new Archive(makeZip({ x: 'x', ...(xml !== undefined && { 'META-INF/container.xml': xml }) })))

  it('that is of no use is refused with a code and a reason', () => {
    expect(codeOf(read())).toEqual({ code: 'missing_container', message: expect.stringMatching(/container/) })
    expect(codeOf(read(''))).toEqual({ code: 'malformed_container', message: expect.stringMatching(/container\.xml.*root/) })
    expect(codeOf(read('<container><rootfiles><rootfile/></rootfiles></container>'))).toEqual({ code: 'no_rootfile', message: expect.stringMatching(/rootfile/) })
  })

  it('that is damaged is read, with a warning that says how', () => {
    const { metadata, warnings } = parse(simpleEpub({ 'META-INF/container.xml': CONTAINER_XML.replace('</rootfiles>', '') }))
    expect(metadata.title).toBe('Test Book')
    expect(warnings).toEqual([{ code: 'container', path: 'META-INF/container.xml', message: expect.stringMatching(/rootfiles|container/) }])
    expect(read('<container><rootfiles><rootfile full-path="/a//b.opf"/></container>')()).toEqual(['a/b.opf']) // without anyone to warn
  })
})

describe('encryption.xml', () => {
  const book = (xml: string) => parse(simpleEpub({ 'META-INF/encryption.xml': xml }))
  const aes = 'http://www.w3.org/2001/04/xmlenc#aes128-cbc'

  it('without a file in it says nothing', () => {
    for (const xml of ['', '<encryption/>', encryptionXml([{ uri: '', algorithm: aes }])]) expect(book(xml).warnings).toEqual([])
  })

  it('names a page of the book in any way that a path is written', () => {
    for (const uri of ['OEBPS/chapter1.xhtml', '/OEBPS/chapter1.xhtml', 'OEBPS/./chapter%31.xhtml']) expect(codeOf(() => book(encryptionXml([{ uri, algorithm: aes }])))?.code).toBe('drm_encrypted')
  })
})

// ── XML ─────────────────────────────────────────────────────────────────────

describe('the lenient XML reader', () => {
  it('has nothing to say about references that XML knows', () => {
    expect(parseXmlLenient('<a>b</a>').errors).toEqual([])
    expect(parseXmlLenient('<a b="&quot;">&amp; &#233; &#xE9;</a>').errors).toEqual([])
  })

  it.each([
    ['a control character', '<a>\u0001</a>', /control/],
    ['a bare ampersand', '<a>b & c</a>', /ampersand/],
    ['an HTML name', '<a>b&nbsp;c</a>', /entity/],
    ['a second root', '<a/><b/>', /root/],
    ['no root', 'words', /root/],
  ])('says what it met: %s', (_, xml, message) => expect(parseXmlLenient(xml).errors).toEqual([expect.stringMatching(message)]))
})

describe('a doctype with declarations', () => {
  const text = (page: string) => [...blockInlines(parseXhtmlBlocks(page))].map((i) => i.text).join('')
  const body = '<html><body><p>'

  it('is no part of the text, also when it defines nothing to fill in', () => {
    expect(text(`<!DOCTYPE html [ <!ATTLIST p x CDATA #IMPLIED> ]>${body}Text</p></body></html>`)).toBe('Text')
  })

  it('that never ends does not hide the page, or keep the reader busy', () => {
    expect(text(`<!DOCTYPE html [ <!-- never closed ><html><body><p>Text</p></body></html>`)).toBe('Text')
  })

  it('may define names that begin or end like those of XML', () => {
    const define = ['ltd', 'stamp', 'amp'].map((name) => `<!ENTITY ${name} "[${name}]">`).join('')
    expect(text(`<!DOCTYPE html [${define}]>${body}A &amp; B &ltd; &stamp;</p></body></html>`)).toBe('A & B [ltd] [stamp]')
  })

  it('may quote and space its declarations as XML allows', () => {
    const page = `<!DOCTYPE html [ <!-- it's ] here --> <!ENTITY  a  'one' > <!ENTITY b "]"\n> ]>\n${body}&a;&b;</p></body></html>`
    expect(text(page)).toBe('one]')
  })
})

describe('markup', () => {
  it('may be read while other markup is', () => {
    const seen: string[] = []
    tokenize('<!--a--><b>x', { startTag: (name) => seen.push(name), endTag() {}, text: (text) => seen.push(text), comment: () => tokenize('<!--a longer one-->', { startTag() {}, endTag() {}, text() {} }) })
    expect(seen).toEqual(['b', 'x'])
  })

  const events = (source: string, cdata?: boolean) => {
    const out: string[] = []
    tokenize(source, { startTag: (name, attrs) => void out.push(`<${name}${Object.entries(attrs).map(([k, v]) => ` ${k}=${v}`).join('')}>`), endTag: (name) => void out.push(`</${name}>`), text: (text) => void out.push(text), comment: (text) => void out.push(`!${text}`) }, { cdata })
    return out
  }

  it.each(['SYSTEM "about:legacy-compat"', 'PUBLIC "-//W3C//DTD XHTML 1.1//EN"', 'PUBLIC "-//W3C//DTD XHTML 1.1//EN" "xhtml11.dtd"', 'SYSTEM "x" and more', "PUBLIC '' ''"])('starts after the doctype %s, with or without a space at its end', (doctype) => {
    for (const end of ['>', ' >', '\n >']) expect(events(`<!DOCTYPE html ${doctype}${end}<p>One`)).toEqual(['<p>', 'One'])
  })

  it('has CDATA as text just as it stands in XHTML, and as no text in HTML', () => {
    expect(events('a<![CDATA[<b> &amp; c]]>d', true)).toEqual(['a', '<b> &amp; c', 'd'])
    expect(events('a<![CDATA[<b>', true)).toEqual(['a', '<b>'])
    expect(events('a<![CDATA[b]]>d')).toEqual(['a', '![CDATA[b]]', 'd'])
  })

  it('ends raw text only at its own end tag', () => {
    expect(events('<style>a</styles>b</STYLE\n>c')).toEqual(['<style>', 'a</styles>b', '</style>', 'c'])
    expect(events('<script>a</script/>c')).toEqual(['<script>', 'a', '</script>', 'c'])
    expect(events('<p>a<textarea>b &amp; <i>')).toEqual(['<p>', 'a', '<textarea>', 'b & <i>'])
  })

  it('may have spaces around the `=` of an attribute', () => {
    expect(events('<p id = "a" class =b\ndir= c>')).toEqual(['<p id=a class=b dir=c>'])
  })
})

// ── package ─────────────────────────────────────────────────────────────────

const opfOf = (metadata: string, { attributes = '', rest = '' } = {}) =>
  parseOpf(`<package xmlns:opf="http://www.idpf.org/2007/opf" ${attributes}><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">${metadata}</metadata>${rest}</package>`)!
const metadataOf = (xml: string) => opfOf(xml).metadata
const entry = (value: string, more = {}) => ({ id: '', value, language: '', type: '', fileAs: '', role: '', refinements: [], ...more })

describe('metadata', () => {
  it('that a book does not give is empty', () => {
    const { metadata, ...data } = opfOf('')
    expect(data).toMatchObject({ version: '', packagePrefix: '', packageLanguage: '', packageDir: '', uniqueIdentifier: '', spineToc: '', coverId: '', pageProgression: 'default' })
    expect(metadata).toMatchObject({ title: '', language: '', publisher: '', date: '', description: '', rights: '' })
    expect(opfOf('<dc:identifier id="a">1</dc:identifier>', { attributes: 'unique-identifier="b"' }).uniqueIdentifier).toBe('')
  })

  it('has every field of an entry, and only what the book says in it', () => {
    const { titles, creators, subjects } = metadataOf('<dc:title>\n  A\n  Title </dc:title><dc:creator>Ann</dc:creator><dc:subject xml:lang="en">Sea</dc:subject>')
    expect(titles).toEqual([entry('A Title')])
    expect(creators).toEqual([entry('Ann')])
    expect(subjects).toEqual([entry('Sea', { language: 'en' })])
  })

  it('takes the name to sort by and the role from the attributes of EPUB 2', () => {
    const xml = (name: string) => `<dc:${name} opf:file-as="Writer, Ann" opf:role="ill">Ann Writer</dc:${name}>`
    const { creators, contributors } = metadataOf(xml('creator') + xml('contributor'))
    expect([creators, contributors]).toEqual(Array(2).fill([entry('Ann Writer', { fileAs: 'Writer, Ann', role: 'ill' })]))
  })

  it('has other roles only where there are several', () => {
    const refine = (id: string, property: string, value: string) => `<meta refines="#${id}" property="${property}">${value}</meta>`
    const { creators, contributors } = metadataOf(
      `<dc:creator id="a">A</dc:creator>${refine('a', 'role', 'ill')}${refine('a', 'role', 'aut')}${refine('a', 'display-seq', ' 12 ')}<dc:creator id="b">B</dc:creator>${refine('b', 'role', 'edt')}` +
        `<dc:contributor id="c">C</dc:contributor>${refine('c', 'file-as', 'C.')}`,
    )
    expect(creators).toEqual([entry('A', { id: 'a', role: 'aut', otherRoles: ['ill'], displaySeq: 12 }), entry('B', { id: 'b', role: 'edt' })])
    expect(contributors).toEqual([entry('C', { id: 'c', fileAs: 'C.' })])
  })

  it('knows what is said about an entry of any kind', () => {
    const names = ['title', 'creator', 'contributor', 'subject', 'publisher', 'date', 'description', 'rights', 'source']
    const m = metadataOf(names.map((name) => `<dc:${name} id="${name}">x</dc:${name}><meta refines="#${name}" property="alternate-script" xml:lang="ja">y</meta>`).join(''))
    const all = [m.titles, m.creators, m.contributors, m.subjects, m.publishers, m.dates, m.descriptions, m.rightsEntries, m.dublinCore.source].flat()
    expect(all.map(({ id, refinements }) => [id, refinements])).toEqual(names.map((name) => [name, [{ property: 'alternate-script', value: 'y', language: 'ja' }]]))
  })

  it('leaves out elements with nothing in them', () => {
    const empty = ['title', 'creator', 'contributor', 'subject', 'language', 'identifier', 'publisher', 'date', 'description', 'rights', 'source'].map((name) => `<dc:${name}> </dc:${name}>`).join('')
    const nothing = metadataOf(`${empty}<meta property="belongs-to-collection"/><meta property="schema:accessMode"/>`)
    expect(nothing).toEqual(metadataOf(''))
    expect(metadataOf('<meta property="dcterms:modified">2020-01-01T00:00:00Z</meta><meta property="dcterms:modified"/>').modified).toBe('2020-01-01T00:00:00Z')
    expect(metadataOf('<dc:creator id="a">A</dc:creator><meta refines="#a" property="alternate-script"/>').creators).toEqual([entry('A', { id: 'a' })])
  })

  it('keeps the lines of a description, but not the space around it', () => {
    expect(metadataOf('<dc:description>\n One.\n\n Two. \n</dc:description><dc:rights> All.\n None. </dc:rights>')).toMatchObject({ description: 'One.\n\n Two.', rights: 'All.\n None.' })
  })

  it('takes the date of publication for the date, else one without a label', () => {
    const date = (event: string, value: string) => `<dc:date${event && ` opf:event="${event}"`}>${value}</dc:date>`
    expect(metadataOf(date('modification', '2020') + date('', '2001')).date).toBe('2001')
    expect(metadataOf(date('creation', '1999') + date('', '2000') + date('issued', '2001')).date).toBe('2001')
    expect(metadataOf(date('modification', '2020')).date).toBe('2020')
  })

  it('has the kind of an identifier, and whose code it is only if the book says', () => {
    const { identifiers } = metadataOf(
      '<dc:identifier id="a">1</dc:identifier><meta refines="#a" property="identifier-type" scheme="onix:codelist5">15</meta><meta refines="#a" property="schema:url">x</meta>' +
        '<dc:identifier id="b">2</dc:identifier><meta refines="#b" property="identifier-type">DOI</meta><dc:identifier id="c" opf:scheme="ISBN">3</dc:identifier><meta refines="#c" property="schema:url">x</meta>',
    )
    expect(identifiers).toEqual([{ id: 'a', value: '1', scheme: '15', authority: 'onix:codelist5' }, { id: 'b', value: '2', scheme: 'DOI' }, { id: 'c', value: '3', scheme: 'ISBN' }])
  })

  it('shares only short words between entries that wrongly have one id', () => {
    const twice = (name: string, property: string, value: string) => `<dc:${name} id="x">A</dc:${name}><dc:${name} id="x">B</dc:${name}><meta refines="#x" property="${property}">${value}</meta>`
    const long = 'x'.repeat(5000)
    expect(metadataOf(twice('creator', 'role', 'ill')).creators.map((c) => c.role)).toEqual(['ill', 'ill'])
    expect(metadataOf(twice('creator', 'role', long)).creators.map((c) => c.role)).toEqual([long, ''])
    expect(metadataOf(twice('title', 'title-type', 'subtitle')).titles.map((t) => t.type)).toEqual(['subtitle', 'subtitle'])
    expect(metadataOf(twice('title', 'title-type', long)).titles.map((t) => t.type)).toEqual([long, ''])
    expect(metadataOf(twice('creator', 'file-as', 'A.')).creators.map((c) => c.role)).toEqual(['', ''])
  })
})

describe('a series', () => {
  const collection = (id: string, name: string, more = '') => `<meta property="belongs-to-collection" id="${id}">${name}</meta>${more}`
  const type = (id: string, value: string) => `<meta refines="#${id}" property="collection-type">${value}</meta>`

  it('is a collection that says so, or that does not say what it is', () => {
    expect(metadataOf(collection('a', 'Box', type('a', 'set')))).toMatchObject({ collections: [{ name: 'Box', type: 'set' }] })
    expect(metadataOf(collection('a', 'Box', type('a', 'set'))).series).toBeUndefined()
    expect(metadataOf(collection('a', 'Box', type('a', 'set')) + collection('b', 'Saga')).series).toEqual({ name: 'Saga', index: '' })
    expect(metadataOf(collection('b', 'Saga') + collection('a', 'Tales', type('a', 'series'))).series).toEqual({ name: 'Tales', index: '' })
  })

  it('has a place in it only if the book says so, from calibre too', () => {
    expect(metadataOf('<meta name="calibre:series" content="Saga"/>').series).toEqual({ name: 'Saga', index: '' })
    expect(metadataOf('<meta name="calibre:series" content="Saga"/><meta name="calibre:series_index" content="2"/>').series).toEqual({ name: 'Saga', index: '2' })
  })

  it('lists what else is said about the collection, if anything', () => {
    const { collections } = metadataOf(collection('a', 'Saga', `${type('a', 'series')}<meta refines="#a" property="group-position">3</meta>`) + collection('b', 'Box', '<meta refines="#b" property="dcterms:identifier">7</meta>'))
    expect(collections).toEqual([{ id: 'a', name: 'Saga', type: 'series', position: '3' }, { id: 'b', name: 'Box', type: '', position: '', refinements: [{ property: 'dcterms:identifier', value: '7' }] }])
  })
})

describe('the package', () => {
  it('has a direction of text and one of pages, when it names one that there is', () => {
    const read = (dir: string) => {
      const { packageDir, pageProgression } = opfOf('', { attributes: `dir="${dir}"`, rest: `<spine page-progression-direction="${dir}"/>` })
      return [packageDir, pageProgression]
    }
    expect(['ltr', 'rtl', 'auto', 'default', 'up'].map(read)).toEqual([['ltr', 'ltr'], ['rtl', 'rtl'], ['auto', 'default'], ['', 'default'], ['', 'default']])
  })

  it('has links with all that they say', () => {
    const { links, refinedProperties } = metadataOf('<link rel="record" href="r.xml" media-type="application/marc" properties="onix  xmp"/><link rel="alternate" href="b"/><meta id="m" property="schema:accessMode">textual</meta>')
    expect(links).toEqual([{ rel: 'record', href: 'r.xml', mediaType: 'application/marc', properties: ['onix', 'xmp'] }, { rel: 'alternate', href: 'b', mediaType: '', properties: [] }])
    expect(refinedProperties).toBeUndefined()
  })

  it('may have spaces around its ids and paths', () => {
    const { manifest, spine, spineToc } = opfOf('', {
      rest: '<manifest><item id=" a " href=" a.xhtml\n" media-type="application/xhtml+xml" fallback=" b " media-overlay=" c " properties=" svg\n  scripted "/></manifest><spine toc=" n "><itemref idref=" a " properties=" page-spread-left  x "/></spine>',
    })
    expect([...manifest]).toEqual([['a', { id: 'a', href: '', rawHref: 'a.xhtml', mediaType: 'application/xhtml+xml', properties: ['svg', 'scripted'], fallbackId: 'b', mediaOverlayId: 'c' }]])
    expect(spine).toEqual([{ idRef: 'a', href: '', linear: true, properties: ['page-spread-left', 'x'] }])
    expect(spineToc).toBe('n')
  })

  it('leaves out of the manifest and the reading order what has no id', () => {
    const { manifest, spine } = opfOf('', { rest: '<manifest><item href="a.xhtml"/><note id="x"/></manifest><spine><itemref/><note idref="x"/></spine>' })
    expect([manifest.size, spine]).toEqual([0, []])
  })

  it('may name its cover by id or by path, and has none if it names what is not there', () => {
    const { manifest } = opfOf('', { rest: '<manifest><item id="p" href="p.xhtml" media-type="application/xhtml+xml"/><item id="i" href="i.jpg" media-type="image/jpeg"/><item id="j" href="j.png"/></manifest>' })
    for (const item of manifest.values()) item.href = item.rawHref
    expect(['i', 'i.jpg', 'j', 'p', 'nothing', ''].map((name) => resolveCover(manifest, name))).toEqual(['i.jpg', 'i.jpg', 'j.png', '', '', ''])
  })

  it('gives landmarks by the guide of EPUB 2, each with an id of its own', () => {
    const guide = '<guide><reference type="cover" title="Front" href="chapter1.xhtml"/><reference type="text" href="chapter1.xhtml#a"/><reference type="toc"/><note href="x"/></guide></package>'
    const { landmarks } = parse(simpleEpub({ 'OEBPS/content.opf': simpleOpf().replace('</package>', guide) }))
    expect(landmarks).toMatchObject([{ label: 'Front', href: 'OEBPS/chapter1.xhtml', epubType: 'cover' }, { label: 'text', href: 'OEBPS/chapter1.xhtml#a', epubType: 'bodymatter' }])
    expect(new Set(landmarks.map(({ id }) => id).filter((id) => /^id_\w+$/.test(id))).size).toBe(2)
  })
})

// ── contents ────────────────────────────────────────────────────────────────

describe('a contents list', () => {
  const tocOf = (text: string, path = 'n/nav.xhtml') => parseToc(new Archive(makeZip({ [path]: text })), path)
  const nav = (list: string, attributes = 'epub:type="toc"', after = '') => tocOf(`<html><body><nav ${attributes}>${list}</nav>${after}</body></html>`)
  const point = (label: string, more = '') => `<navPoint>${label && `<navLabel><text>${label}</text></navLabel>`}${more}</navPoint>`
  const ncx = (points: string) => tocOf(`<ncx><navMap>${points}</navMap></ncx>`, 'n/toc.ncx').toc
  const labels = (items: TocItem[]): unknown[] => items.map(({ label, children }) => (children.length > 0 ? [label, labels(children)] : label))

  it('gives every entry an id of its own that stays, in each list and level', () => {
    const list = '<ol><li><a href="a.xhtml">* * *</a><ol><li><a href="a.xhtml">* * *</a></li></ol></li><li><a href="a.xhtml">* * *</a></li></ol>'
    const read = () => tocOf(`<html><body>${['toc', 'landmarks', 'page-list'].map((type) => `<nav epub:type="${type}">${list}</nav>`).join('')}</body></html>`)
    const { toc, landmarks, pageList } = read()
    expect(read()).toEqual({ toc, landmarks, pageList })
    for (const items of [toc, landmarks, pageList]) {
      const ids = [items[0].id, items[0].children[0].id, items[1].id]
      expect(new Set(ids).size).toBe(3)
      for (const id of ids) expect(id).toMatch(/^id_[0-9a-f]{14}$/)
    }
    // the same entry has the same id, whichever list it is in
    expect(landmarks).toEqual(toc)
    expect(pageList).toEqual(toc)
  })

  it('leads to places in its own page, and in others from its folder', () => {
    expect(nav('<ol><li><a href="#one">1</a></li><li><a href=" ../a.xhtml#">2</a></li></ol>').toc.map((item) => item.href)).toEqual(['n/nav.xhtml#one', 'a.xhtml#'])
  })

  it('is known by its role where it has no type, and other lists are not taken for one', () => {
    const list = '<ol><li><a href="a.xhtml">One</a></li></ol>'
    expect(labels(nav(list, 'role="DOC-TOC"').toc)).toEqual(['One'])
    for (const attributes of ['', 'role="navigation"', 'epub:type="loi"', 'epub:type="lot" role="navigation"']) expect(nav(list, attributes)).toEqual({ toc: [], landmarks: [], pageList: [] })
    expect(labels(nav(list, 'epub:type="x \n toc"', list).toc)).toEqual(['One']) // the one after it is no part of it
    expect(nav(list, 'epub:type="page-list"')).toMatchObject({ toc: [], pageList: [{ label: 'One' }] })
  })

  it('has labels in one line, without what stands beside the link', () => {
    const list =
      '<ul><li><a href="a.xhtml">One<br/>The Start</a> (page 3)</li><li><span>Part<br/>Two</span><ul><li><a href="b.xhtml">B</a></li></ul></li><li><span>Alone</span></li>' +
      '<li><a href="c.xhtml"><img src="c.png" title="Cover"/></a></li><li><a href="d.xhtml"><img src="d.png"/></a></li><li><a>Nowhere</a></li><li><a href="e.xhtml">Last</a></li></ul>'
    const { toc } = nav(list)
    expect(labels(toc)).toEqual(['One The Start', ['Part Two', ['B']], 'Alone', 'Cover', '', 'Nowhere', 'Last'])
    expect(toc.map(({ href }) => href)).toEqual(['n/a.xhtml', '', '', 'n/c.xhtml', 'n/d.xhtml', '', 'n/e.xhtml'])
  })

  it('of EPUB 2 keeps every entry that has a name, a place or entries in it', () => {
    const items = ncx(point('Named') + point('', '<content src=" a.xhtml "/>') + point('', point('Inner')) + point(''))
    expect(labels(items)).toEqual(['Named', '', ['', ['Inner']]])
    expect(items.map(({ href }) => href)).toEqual(['', 'n/a.xhtml', ''])
    expect(new Set(items.map(({ id }) => id).filter((id) => /^id_/.test(id))).size).toBe(3)
  })

  it('of EPUB 2 is found by its type or by its name, and known by its content', () => {
    const { manifest } = opfOf('', { rest: '<manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xml" media-type="Application/x-dtbncx+xml"/></manifest>' })
    for (const item of manifest.values()) item.href = item.rawHref
    expect(resolveNcxPath(manifest, '')).toBe('b.xml')
    manifest.get('b')!.mediaType = 'text/xml'
    expect(resolveNcxPath(manifest, '')).toBe('')
    manifest.get('b')!.href = 'B.NCX'
    expect(resolveNcxPath(manifest, '')).toBe('B.NCX')
    expect(labels(tocOf(`<NCX><navMap>${point('One')}</navMap></NCX>`, 'toc.xml').toc)).toEqual(['One'])
  })

  it('that is missing or damaged leads to a warning that names the file and the reason', () => {
    const book = (text?: string) =>
      parse(simpleEpub({ 'OEBPS/content.opf': simpleOpf().replace('</manifest>', '<item id="n" href="toc.ncx" media-type="application/x-dtbncx+xml"/></manifest>'), ...(text !== undefined && { 'OEBPS/toc.ncx': text }) })).warnings.filter((w) => w.code === 'toc')
    const warning = (message: RegExp) => expect.objectContaining({ path: 'OEBPS/toc.ncx', message: expect.stringMatching(message) })
    expect(book()).toContainEqual(warning(/not found.*OEBPS\/toc\.ncx/))
    expect(book('')).toContainEqual(warning(/malformed NCX.*root/))
    expect(book(`<ncx><navMap>${point('A & B')}</navMap></ncx>`)).toEqual([warning(/NCX.*ampersand/)])
    expect(labels(ncx(point('A & B')))).toEqual(['A & B']) // without anyone to warn
  })

  it('has places whose names are not escaped as they should be', () => {
    const book = parse(simpleEpub({ 'OEBPS/chapter1.xhtml': '<html><body><p>One</p><p id="100%">Two</p><p id="é">Three</p></body></html>' }))
    expect(['100%', '%C3%A9', 'é'].map((id) => book.resolveAnchor(`OEBPS/chapter1.xhtml#${id}`)?.blockIndex)).toEqual([1, 2, 2])
    expect(['100%', '%C3%A9'].map(decodeFragment)).toEqual(['100%', 'é'])
  })
})

// ── blocks ──────────────────────────────────────────────────────────────────

const page = (body: string) => `<html><head><title>T</title></head><body>${body}</body></html>`
const blocksOf = (body: string, options?: BlockParserOptions): Block[] => parseXhtmlBlocks(page(body), options)
const said = (inlines: Inline[] | undefined) => (inlines ?? []).map((i) => (i.kind === 'image' ? `[${i.alt}]` : i.text)).join('')
/** Kind and text of each block. */
const outline = (body: string) => blocksOf(body).map((b) => `${b.kind}: ${said(b.figure ? [...b.figure.images, ...b.figure.caption] : b.inlines)}`)
const cellsOf = (block: Block) => block.table!.rows.map((row) => row.cells.map((cell) => said(cell.inlines)))

describe('blocks', () => {
  it('are not made of nothing', () => {
    expect(outline('<p></p><p> </p><p><b></b></p><div></div><h1> </h1><p> One</p>')).toEqual(['paragraph: One'])
  })

  it('keep a link without words, or with a space for them, at either end', () => {
    const links = (body: string) => [...blockInlines(blocksOf(body))].flatMap((i) => i.href ?? [])
    expect(links('<p><a href="a.xhtml"></a> One <a href="b.xhtml"></a></p>')).toEqual(['a.xhtml', 'b.xhtml'])
    expect(links('<p><a href="a.xhtml"> </a>One</p>')).toEqual(['a.xhtml'])
  })

  it('have words with a name but no target as text', () => {
    expect(blocksOf('<p><a name="x">Word</a></p>')).toEqual([{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Word' }], anchors: ['x'] }])
    expect([...blockInlines(blocksOf('<p><a name="x"><img src="a.png" alt="A"/></a></p>'))]).toEqual([{ kind: 'image', src: 'a.png', alt: 'A' }])
  })

  it('are made for a link that stands between them, words or not', () => {
    expect(blocksOf('<p>One</p><a href="b.xhtml"></a><p>Two</p>')[1]).toEqual({ kind: 'paragraph', inlines: [{ kind: 'link', text: '', href: 'b.xhtml' }], anchors: [] })
  })

  it.each(['b', 'i', 'code', 'sub', 'sup'])('style only what is inside <%s>', (tag) => {
    const flag = { b: 'strong', i: 'emph' }[tag] ?? tag
    expect(blocksOf(`<p><${tag}>x</${tag}> y</p>`)[0].inlines).toEqual([{ kind: 'text', text: 'x', [flag]: true }, { kind: 'text', text: ' y' }])
    expect(blocksOf(`<p>x<${tag}/> y</p>`)[0].inlines).toEqual([{ kind: 'text', text: 'x y' }]) // XHTML for an empty one
    expect(blocksOf(`<p>w</${tag}> <${tag}>x</${tag}></p>`)[0].inlines).toEqual([{ kind: 'text', text: 'w ' }, { kind: 'text', text: 'x', [flag]: true }])
  })

  it('count headings to six, and quotes from one after a stray end tag', () => {
    expect(blocksOf('<h1>a</h1><h6>b</h6>').map((b) => b.level)).toEqual([1, 6])
    expect(blocksOf('</blockquote><blockquote><p>a</p></blockquote><p>b</p>').map((b) => [b.kind, b.level])).toEqual([['blockquote', 1], ['paragraph', undefined]])
    expect(outline('</pre><pre>a  b</pre><p>c  d</p>')).toEqual(['pre: a  b', 'paragraph: c d'])
  })

  it('number lists as they say', () => {
    const numbers = (list: string) => blocksOf(list).map((b) => b.listIndex)
    expect(numbers('<ol start="10"><li>a</li><li>b</li><li value=" 21 ">c</li><li>d</li></ol>')).toEqual([10, 11, 21, 22])
    expect(numbers('<ol start="-1"><li>a</li><li value="x">b</li></ol>')).toEqual([-1, 0])
  })

  it('go on after a heading that was never closed', () => {
    expect(outline('<h1>Title<p>One</p><p>Two</p>')).toEqual(['heading: Title', 'paragraph: One', 'paragraph: Two'])
    expect(outline('<h1>One <div>Two</div></h1>')).toEqual(['heading: One\nTwo'])
  })

  it('keep the spaces of <pre> at the end of a line, and its own line ends', () => {
    expect(outline('<pre>a  <div>b</div><div>c</div><p>d</p></pre>')).toEqual(['pre: a  \nb\nc\nd'])
  })

  it('leave out what is not shown, and only that', () => {
    expect(outline('<noscript><img src="a.png" alt="x"/><p>No</p></noscript></style><style id="s">p {}</style><p>One</p>')).toEqual(['paragraph: One'])
    expect(blocksOf('<style id="s">p {}</style><iframe id="v">No</iframe><p>One</p>')[0].anchors).toEqual(['v'])
    expect([...blockInlines(parseXhtmlBlocks('<html><head><title>T</title></head>One <b>two</b></html>'))].map((i) => i.text)).toEqual(['One ', 'two'])
    expect([...blockInlines(parseXhtmlBlocks('<html><head><title>T</title><body>One</body></html>'))].map((i) => i.text)).toEqual(['One'])
  })

  it('have the words under ruby signs, not the readings', () => {
    expect(outline('<p><ruby><rb>漢<rt>かん<rb>字<rt>じ</ruby>です</p>')).toEqual(['paragraph: 漢字です'])
    expect(outline('<p><ruby>漢<rt><b>か</b><i>ん</i></rt></ruby>字</p>')).toEqual(['paragraph: 漢字'])
    expect(outline('<p></ruby><ruby>漢<rt>かん</rt></ruby>字</p>')).toEqual(['paragraph: 漢字'])
    expect(outline('<p><ruby><ruby>漢<rt>かん</rt></ruby><rt>Han</rt></ruby>字</p>')).toEqual(['paragraph: 漢字'])
    // what looks like a reading, but has nothing to belong to, is shown
    expect(outline('<p><ruby>漢<rt>かん</rt></ruby> a<rt>b</rt></p>')).toEqual(['paragraph: 漢 ab'])
  })
})

describe('ids', () => {
  it('at the end of a page are all kept, by the block before them or an empty one', () => {
    const last = parseXhtmlBlocks('<p>One<a id="x"></a></p><a id="y"></a>')
    expect(last.map(({ anchors }) => anchors)).toEqual([['x'], ['y']])
  })

  it('of code without words mark what follows, as those of other marks do', () => {
    const of = (tag: string) => parseXhtmlBlocks(`<p>a</p><${tag} id="q"></${tag}><p>b</p>`)
    expect(of('code')).toEqual(of('span'))
  })

  const anchorsOf = (body: string) => blocksOf(body).map((b) => [said(b.inlines), b.anchors])

  it('that end a paragraph mark the next one, whatever space follows them', () => {
    expect(anchorsOf('<p>One<a id="x"></a> </p><p>Two</p>')).toEqual([['One', []], ['Two', ['x']]])
  })

  it('in a paragraph of their own have a block, and no block is without anything', () => {
    for (const body of ['<p>One</p><p><a id="x"></a></p><p>Two</p>', '<p><a id="x"></a></p><p>Two</p>']) {
      const blocks = anchorsOf(body)
      expect(blocks.flatMap(([, ids]) => ids)).toEqual(['x'])
      expect(blocks.filter(([text, ids]) => text === '' && ids!.length === 0)).toEqual([])
    }
  })

  it('at the end of a page are found, each once', () => {
    expect(blocksOf('<p>One</p><a id="end"></a>').at(-1)).toEqual({ kind: 'paragraph', inlines: [], anchors: ['end'] })
    expect(anchorsOf('<p>One<a id="x"></a></p><a id="y"></a><a id="z"></a>')).toEqual([['One', ['x']], ['', ['y', 'z']]])
  })
})

describe('epub:type', () => {
  const typesOf = (body: string) => blocksOf(body).map((b) => b.epubType)

  it('of a paragraph in a list item is that of the item, but not of a link in it', () => {
    expect(typesOf('<ol><li><p epub:type="footnote">a</p></li></ol>')).toEqual(['footnote'])
    expect(typesOf('<ol><li>a <a epub:type="noteref" href="#n">1</a></li></ol>')).toEqual([undefined])
    expect(typesOf('<h1><div epub:type="subtitle">a</div></h1>')).toEqual([undefined])
  })

  it('of an element without content ends with it', () => {
    expect(typesOf('<hr epub:type="pagebreak"><p>a</p>')).toEqual([undefined, undefined])
    expect(typesOf('<span epub:type="pagebreak"/><p>a</p>')).toEqual([undefined])
  })
})

describe('attributes of blocks', () => {
  const attrsOf = (body: string) => blocksOf(body, { blockAttributes: true }).map((b) => b.attrs)

  it('are those of the item, or of its paragraph if it has none', () => {
    expect(attrsOf('<ul><li><p class="b">a</p></li></ul>')).toEqual([{ class: 'b' }])
    for (const [name, value] of [['class', 'a'], ['style', 'color:red'], ['lang', 'fr'], ['dir', 'rtl']]) expect(attrsOf(`<ul><li ${name}="${value}"><p class="b">a</p></li></ul>`)).toEqual([{ [name]: value }])
    expect(attrsOf('<h1 class="a"><p class="b">a</p></h1>')).toEqual([{ class: 'a' }])
    expect(attrsOf('<h1><p class="b">a</p></h1>')).toEqual([undefined])
  })

  it('are there for text as it stands, tables and figures', () => {
    expect(attrsOf('<pre class="a">x</pre><table class="b"><tr><td>x</td></tr></table><figure class="c"><img src="a.png"/><figure class="d"><img src="b.png"/></figure></figure>')).toEqual(['a', 'b', 'c', 'd'].map((name) => ({ class: name })))
  })

  it('have the language and direction of the list around them, and no longer than it lasts', () => {
    for (const tag of ['ul', 'ol']) {
      expect(attrsOf(`<${tag} xml:lang="fr"><li>un</li></${tag}><p>a</p>`)).toEqual([{ lang: 'fr' }, undefined])
      expect(attrsOf(`<${tag} lang="ar" dir="rtl" class="x"><li>un</li></${tag}><p>a</p>`)).toEqual([{ lang: 'ar', dir: 'rtl' }, undefined])
    }
  })
})

describe('tables', () => {
  it('keep the lines of a <pre> in a cell as they are', () => {
    const cell = (source: string) => parseXhtmlBlocks(`<table><tr><td>${source}</td></tr></table>`)[0].table!.rows[0].cells[0].inlines.map(({ text }) => text).join('')
    expect(cell('<pre>  a\n    b</pre>')).toBe('  a\n    b')
    expect(cell(' <p> a </p> ')).toBe('a')
  })

  it('know the cells that are headings, and how far they reach', () => {
    const [{ table }] = blocksOf('<table><tr><th colspan="12">a</th><td rowspan="2">b</td><td colspan="1" rowspan="x">c</td></tr></table>')
    expect(table!.rows[0].cells.map(({ header, colspan, rowspan }) => [header, colspan, rowspan])).toEqual([[true, 12, undefined], [false, undefined, 2], [false, undefined, undefined]])
  })

  it('have cells without the space between and around them', () => {
    expect(cellsOf(blocksOf('<table><tr> <th> a </th> <td> b </td> </tr></table>')[0])).toEqual([['a', 'b']])
  })

  it('have as their text the caption, and what stands beside it on lines of its own', () => {
    expect(outline('<table><caption> A </caption><tr><td>x</td></tr></table>')).toEqual(['table: A'])
    expect(outline('<table>One<caption>A</caption>Two<tr><td>x</td></tr></table>')).toEqual(['table: One\nA\nTwo'])
  })

  it('may leave out the tags of rows', () => {
    expect(cellsOf(blocksOf('<table><td>a</td><th>b</th></table>')[0])).toEqual([['a', 'b']])
    expect(cellsOf(blocksOf('<table><tr><td>a</td></tr><td>b</td></table>')[0])).toEqual([['a'], ['b']])
  })

  it('in a cell stand where they do, and the text around them has no loose spaces', () => {
    for (const row of ['<tr><td>x</td></tr>', '<td>x</td>']) {
      const [{ table }] = blocksOf(`<table><tr><td>a <table>${row}</table> <b>b</b> </td></tr></table>`)
      const [cell] = table!.rows[0].cells
      expect(cell.inlines).toEqual([{ kind: 'text', text: 'a' }, { kind: 'text', text: '\n' }, { kind: 'text', text: 'b', strong: true }])
      expect(cell.tablesAt).toEqual([1])
      expect(said(cell.tables![0].rows[0].cells[0].inlines)).toBe('x')
    }
  })

  it('keep figures and their captions in the cell', () => {
    const blocks = blocksOf('<table><tr><td><figure><img src="a.png" alt="A"/><figcaption>Cap</figcaption></figure></td><td>b<figcaption>c</figcaption></td></tr></table><p>d</p>')
    expect(cellsOf(blocks[0])).toEqual([['[A]\nCap', 'b\nc']])
    expect(blocks.map((b) => b.kind)).toEqual(['table', 'paragraph'])
  })
})

describe('figures', () => {
  it('have a caption that ends with them, closed or not', () => {
    expect(blocksOf('<figure><figcaption>A</figure><figure><img src="b.png" alt="B"/> <figcaption>C</figcaption></figure>').map((b) => [said(b.figure!.images), said(b.figure!.caption)])).toEqual([['', 'A'], ['[B]', 'C']])
  })

  it('are one with their caption, above or below, and with loose words', () => {
    const figures = (body: string) => blocksOf(body).map((b) => [b.kind, b.figure?.images.length, b.figure?.caption.map((i) => i.text)])
    expect(figures('<figure><figcaption> A<br/>B </figcaption><img src="a.png"/></figure>')).toEqual([['figure', 1, ['A', '\n', 'B']]])
    expect(figures('<figure><img src="a.png"/>One<figcaption>A</figcaption>Two</figure>').map(([, images, caption]) => [images, (caption as string[]).join('')])).toEqual([[1, 'One\nA\nTwo']])
  })

  it('end where they end', () => {
    expect(outline('<figure><img src="a.png" alt="A"/></figure>Loose words')).toEqual(['figure: [A]', 'paragraph: Loose words'])
  })

  it('go on after a quote, text or table in them, which are blocks like any other', () => {
    expect(outline('<figure><img src="a.png" alt="A"/><blockquote>Quote</blockquote><img src="b.png" alt="B"/></figure><p>Two</p>')).toEqual(['figure: [A]', 'blockquote: Quote', 'figure: [B]', 'paragraph: Two'])
    expect(outline('<figure><pre>x  y</pre><img src="b.png" alt="B"/></figure>')).toEqual(['pre: x  y', 'figure: [B]'])
    expect(blocksOf('<figure><table><tr><td>a</td></tr></table><figcaption>Cap</figcaption></figure>').map((b) => [b.kind, said(b.figure?.caption)])).toEqual([['table', ''], ['figure', 'Cap']])
  })
})

describe('drawings', () => {
  it('have labels that stand apart from each other and from the text, and from nothing else', () => {
    const said = (drawing: string) => outline(`<p>a <svg>${drawing}</svg>.</p>`)
    expect(said('<title>T</title>')).toEqual(['paragraph: a T.'])
    expect(said('<title>T</title><desc>D</desc>')).toEqual(['paragraph: a T D.'])
    expect(said('<title>T</title><text>x</text><desc>D</desc>')).toEqual(['paragraph: a T x D.'])
    expect(said('<text>on</text><text>e</text>')).toEqual(['paragraph: a one.'])
    expect(outline('<pre>a<svg><title>T</title></svg>\nb</pre>')).toEqual(['pre: aT\nb'])
  })

  const alts = (body: string) => [...blockInlines(blocksOf(body))].map((i) => (i.kind === 'image' ? [i.src, i.alt] : i.text))

  it('describe their own picture, with other drawings in them or after them', () => {
    expect(alts('<svg aria-label="Map"><svg></svg><image href="a.png"/></svg><svg><title>Plan</title><image xlink:href="b.png"/></svg>')).toEqual([['a.png', 'Map'], ['b.png', 'Plan']])
  })

  it('may have several pictures, each with its own words', () => {
    expect(alts('<svg><image href="a.png"><title>A</title></image><image href="b.png"><desc>B</desc></image><image href="c.png"/><title>All</title></svg>')).toEqual([['a.png', 'All. A'], ['b.png', 'B'], ['c.png', '']])
  })

  it('have pictures only where they show one', () => {
    expect(alts('<svg><defs><image href="d.png"/></defs><use href="icons.svg#a"/><image href="#b"/><image href=" "/><image href="a.png"/></svg>')).toEqual([['a.png', '']])
  })

  it('say their words once, and nothing where there are none', () => {
    expect(alts('<svg><title>Map</title><image href="a.png"/><foreignObject><div>Legend</div></foreignObject></svg>')).toEqual([['a.png', 'Map'], 'Legend'])
    expect(alts('<svg><image href="a.png"/><desc>Map</desc><text>North</text></svg>')).toEqual([['a.png', 'Map'], 'North'])
    expect(outline('<svg><title>Map</title><text>North</text></svg>')).toEqual([expect.stringMatching(/^paragraph: Map\s*North$/)])
    expect(blocksOf('<svg><title> </title></svg>')).toEqual([])
  })

  it('may be pictures without a source', () => expect(alts('<p><img alt="Lost"/></p>')).toEqual([['', 'Lost']]))
})
