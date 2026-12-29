// What real Kindle files do that the other tests do not show: found by changing the
// reader in small ways and seeing which real books came out different.
import { zlibSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isSpineError, type Warning } from '../src'
import { kindleToBook, kindleToEpub, kindleToSpec, type KindleOptions } from '../src/read/kindle'
import { ByteSink } from '../src/read/kindle/compression'
import { isWellFormed } from '../src/write/wellFormed'
import type { TocEntrySpec } from '../src/write/model'
import { be, bytesOf, codes, headerRecord, huffmanRecords, indexRecords, linkTo, newBook, oldBook, palmFile, stringTable, type HeaderFields, type Row } from './kindle-file'

afterEach(() => vi.unstubAllGlobals())

const BREAK = '<mbp:pagebreak/>'
const GIF = bytesOf('GIF89a', [1, 0, 1, 0, 0, 0, 0, 59])
const filepos = (place: number): string => String(place).padStart(10, '0')

/** Parts of a text in which the link `[1]` leads to where `{1}` stands, and the place of each. */
function linked(parts: string[], link: (place: number) => string): { parts: string[]; places: Record<string, number> } {
  const places: Record<string, number> = {}
  let at = 0
  for (const part of parts) {
    part.replace(/\[\d\]/g, link(0)).split(/\{(\d)\}/).forEach((piece, i) => {
      if (i % 2) places[piece] = at
      else at += piece.length
    })
  }
  return { parts: parts.map((part) => part.replace(/\{\d\}/g, '').replace(/\[(\d)\]/g, (_, name: string) => link(places[name]))), places }
}

interface Listed { label?: string; at: string; above?: number; kind?: string }
/** An index with names, of places in the text: the contents list, or the guide of the newer format. */
function listOf(entries: Listed[], rowOf: (entry: Listed, name: number[]) => Row, tags: [number, number][]): Uint8Array[] {
  const { record, places } = stringTable(['', 'the wrong name', ...entries.map(({ label = '' }) => label)])
  return indexRecords(tags, entries.map((entry, i) => rowOf(entry, entry.label === undefined ? [] : [places[i + 2]])), record)
}
const above = (entry: Listed): Row['values'] => (entry.above === undefined ? {} : { 21: [entry.above] })
const named = (name: number[], tag: number): Row['values'] => (name.length > 0 ? { [tag]: name } : {})

interface Extras { toc?: Listed[]; pictures?: Uint8Array[]; fields?: HeaderFields }
/** A book of the older format. */
function older(html: string, { toc, pictures = [], fields }: Extras = {}): Uint8Array {
  const { parts, places } = linked([html], filepos)
  const list = toc ? listOf(toc, (entry, name) => ({ values: { 1: [places[entry.at]], ...named(name, 3), ...above(entry) } }), [[1, 1], [3, 1], [21, 1]]) : []
  return oldBook(parts[0], { ...(toc ? { ncx: 2 } : {}), firstImage: 2 + list.length, ...fields }, [...list, ...pictures])
}
/** A book of the newer format; what the guide names has its kind as the label. */
function newer(pages: string[], { toc, pictures = [], fields, guide, flows }: Extras & { guide?: Listed[]; flows?: string[] } = {}): Uint8Array {
  const { parts, places } = linked(pages, linkTo)
  const list = toc ? listOf(toc, (entry, name) => ({ values: { ...named(name, 3), 6: [0, places[entry.at]], ...above(entry) } }), [[3, 1], [6, 2], [21, 1]]) : []
  const kinds = guide ? listOf(guide, (entry, name) => ({ label: entry.kind, values: { ...named(name, 1), 6: [0, places[entry.at]] } }), [[1, 1], [6, 2]]) : []
  const file = newBook(parts, { flows, others: [...list, ...kinds, ...pictures], fields: { ...(toc ? { ncx: 7 } : {}), firstImage: 7 + list.length + kinds.length, ...fields } })
  // the header of the builder has no field for the guide: it stands at 260
  if (guide) file.set(be(7 + list.length), new DataView(file.buffer).getUint32(78) + 260)
  return file
}
const html = (body: string, head = '') => `<html><head>${head}</head><body>${body}</body></html>`

const pagesOf = (file: Uint8Array, options?: KindleOptions): string[] =>
  kindleToSpec(file, options).chapters.map(({ content }) => {
    if (Array.isArray(content) || !('xhtml' in content)) throw new Error('this page is not XHTML')
    return content.xhtml.replace(/>\n/g, '>')
  })
/** Pages of the newer format, from their bodies to what is in the body of the EPUB. */
const bodiesOf = (file: Uint8Array): string[] => pagesOf(file).map((page) => /<body>(.*)<\/body>/s.exec(page)![1])
const body = (source: string, extras?: Extras): string => bodiesOf(newer([html(source)], extras))[0]
const titlesOf = (file: Uint8Array): (string | undefined)[] => kindleToSpec(file).chapters.map(({ title }) => title)
const listOfToc = (entries: readonly TocEntrySpec[] = []): unknown[] => entries.map(({ label, href, children }) => (children?.length ? [label, href, listOfToc(children)] : [label, href]))
const tocOf = (file: Uint8Array) => listOfToc(kindleToSpec(file).toc)
const landmarksOf = (file: Uint8Array) => kindleToSpec(file).landmarks?.map(({ label, href, epubType }) => [label, href, epubType])
const errorOf = (run: () => unknown): { code: string; message: string } => {
  try {
    run()
  } catch (e) {
    if (isSpineError(e)) return { code: e.code, message: e.message }
    throw e
  }
  return { code: 'none', message: '' }
}
const warningsOf = (file: Uint8Array, options: KindleOptions = {}): Warning[] => {
  const warnings: Warning[] = []
  kindleToEpub(file, { ...options, onWarning: (warning) => warnings.push(warning) })
  return warnings
}

describe('the text of a Kindle file', () => {
  it('grows by doubling, so that long texts are not copied for every byte', () => {
    const sink = new ByteSink(1e6, 4)
    const buffers = new Set<ArrayBufferLike>()
    for (let i = 0; i < 4096; i++) {
      sink.append(Uint8Array.of(i % 251))
      buffers.add(sink.bytes().buffer)
    }
    expect(buffers.size).toBeLessThan(15)
    expect(sink.bytes()).toEqual(Uint8Array.from({ length: 4096 }, (_, i) => i % 251))
  })

  it('may have any number of Huffman records', () => {
    const file = oldBook(Array.from({ length: 6 }, () => bytesOf(codes(1))), { compression: 17480, huff: [7, 2] }, huffmanRecords([{ text: '' }, { text: 'word '.repeat(819) }]))
    expect(pagesOf(file)[0].match(/word/g)).toHaveLength(6 * 819)
  })

  it('has nothing for the bits that fill the last byte of a Huffman record', () => {
    // 0x7f begins a code of 16 bits, of which only 8 are there; with zeros behind them it would be the last phrase
    const phrases = Array.from({ length: 384 }, (_, i) => ({ text: i === 0 ? '<p>' : `word${i}` }))
    expect(pagesOf(oldBook(bytesOf(codes(0, 1), [0x7f]), { compression: 17480, huff: [2, 2] }, huffmanRecords(phrases)))).toEqual(['<p>word1</p>'])
  })

  it('refuses phrases that are made of phrases without end', () => {
    const chain = Array.from({ length: 100 }, (_, i) => ({ text: codes(i + 1), isCodes: true }))
    const { code, message } = errorOf(() => kindleToSpec(oldBook(bytesOf(codes(0)), { compression: 17480, huff: [2, 2] }, huffmanRecords([...chain, { text: 'a' }]))))
    expect([code, message]).toEqual(['malformed_container', expect.stringContaining('dictionary')])
  })
})

describe('the header', () => {
  it('has its last field right up to its end', () => {
    // most older files have a header of 232 bytes, which ends with the place of the contents list
    const file = older(`<p>a</p>${BREAK}{1}<p>b</p>`, { toc: [{ label: 'Second', at: '1' }] })
    file.set(be(232), new DataView(file.buffer).getUint32(78) + 20)
    expect(tocOf(file)).toEqual([['Second', 'text/part0002.xhtml#place24']])
  })

  it('of the oldest files ends early, and what is behind it is something else', () => {
    const file = oldBook('<p>a</p>', { ncx: 1, trailing: 3, exth: [[503, 'Not the title']] })
    file.set(be(100), new DataView(file.buffer).getUint32(78) + 20)
    const { chapters, toc, metadata } = kindleToSpec(file)
    expect([chapters.map(({ content }) => content), toc, metadata.title]).toEqual([[{ xhtml: '<p>a</p>\n' }], undefined, 'A Small Book'])
  })

  it('that is cut off, or encrypted without a mark, has its own error', () => {
    expect(errorOf(() => kindleToSpec(palmFile([bytesOf(be(1, 2)), bytesOf('a')])))).toEqual({ code: 'malformed_container', message: expect.stringContaining('header') })
    const encrypted = errorOf(() => kindleToSpec(palmFile([bytesOf(be(1, 2), be(0, 2), be(1), be(1, 2), be(4096, 2), be(2, 2), be(0, 2)), bytesOf('a')])))
    expect(encrypted).toEqual({ code: 'drm_encrypted', message: expect.stringContaining('encrypted') })
  })

  it('of a second book that is no newer one leaves the first', () => {
    const second = [headerRecord(), bytesOf('<p>second</p>')]
    expect(pagesOf(oldBook('<p>first</p>', { exth: [[121, be(2)]] }, second))).toEqual(['<p>first</p>'])
  })
})

describe('what is no Kindle file, or an argument of another kind', () => {
  it.each([
    ['a zip archive', bytesOf('PK\x03\x04'), 'EPUB'],
    ['KFX', bytesOf('CONT\x02'), 'KFX'],
    ['KFX with DRM', bytesOf([0xea], 'DRMION'), 'KFX'],
    ['Topaz', bytesOf('TPZ0'), 'Topaz'],
    ['anything else', bytesOf('hello'), 'not a Kindle'],
  ])('is told apart: %s', (_, start, words) => {
    expect(errorOf(() => kindleToSpec(bytesOf(start, new Uint8Array(200))))).toEqual({ code: 'unsupported_format', message: expect.stringContaining(words) })
  })

  it('is named by the message', () => {
    const file = oldBook('<p>a</p>')
    const messageOf = (bytes: unknown, options?: object) => errorOf(() => kindleToSpec(bytes as Uint8Array, options as KindleOptions)).message
    expect(messageOf('text')).toContain('Uint8Array')
    expect(messageOf(new Uint16Array(4))).toContain('Uint8Array')
    expect(messageOf(new Uint8Array())).toContain('empty')
    expect(messageOf(file, { maxInflatedBytes: '5' })).toContain('maxInflatedBytes')
    expect(messageOf(file, { decode: 'utf-8' })).toContain('decode')
  })

  it('has no text', () => {
    for (const text of ['', '<p> </p>', `<html><head><title>a</title></head><body>${BREAK}</body></html>`]) {
      expect(errorOf(() => kindleToSpec(oldBook(text)))).toEqual({ code: 'no_spine', message: expect.stringContaining('no text') })
    }
    expect(errorOf(() => kindleToSpec(older('<p>{1}</p>', { toc: [{ at: '1' }] }))).code).toBe('no_spine')
  })
})

describe('letters', () => {
  const russian = (codepage: number) => oldBook(bytesOf('<p>a ', [0xcf, 0xf0, 0xe8], '</p>'), { codepage })

  it('are read in other code pages, also those of the title', () => {
    const file = oldBook(bytesOf('<p>', [0xcf, 0xf0, 0xe8], '</p>'), { codepage: 1251, exth: [[503, [0xcf, 0xf0, 0xe8]]] })
    expect([pagesOf(file), kindleToSpec(file).metadata.title, warningsOf(file)]).toEqual([['<p>При</p>'], 'При', []])
  })

  it('are decoded by the caller where the platform cannot', () => {
    // no decoders at all, or not this one
    const none = class { constructor() { throw new RangeError('unknown encoding') } }
    for (const platform of [undefined, none]) {
      vi.stubGlobal('TextDecoder', platform)
      expect(warningsOf(russian(1251))).toEqual([{ code: 'lossy_decoding', message: expect.stringContaining('1251'), path: '' }])
      expect(pagesOf(russian(1251))[0]).toMatch(/^<p>a .../)
      const calls: [unknown, string][] = []
      const options: KindleOptions = { decode: (bytes, encoding) => (calls.push([bytes, encoding]), `${bytes.length} bytes`) }
      expect(warningsOf(russian(1251), options)).toEqual([])
      expect(calls.length).toBeGreaterThan(1)
      expect(calls.every(([bytes, encoding]) => bytes instanceof Uint8Array && encoding === 'windows-1251')).toBe(true)
      vi.unstubAllGlobals()
    }
  })

  it('of the usual code pages are never left to the caller, and need no warning', () => {
    const decode = () => { throw new Error('not needed') }
    for (const codepage of [1252, 28591]) expect(pagesOf(russian(codepage), { decode })).toEqual(['<p>a Ïðè</p>'])
    expect(pagesOf(oldBook('<p>Ïðè</p>'), { decode })).toEqual(['<p>Ïðè</p>'])
    expect(warningsOf(russian(28591))).toEqual([])
  })

  it('of plain text stand on lines that end in any way', () => {
    const file = palmFile([bytesOf(be(1, 2), be(0, 2), be(20), be(1, 2), be(4096, 2), be(0)), bytesOf('One\rTwo\r\nThree\nFour')], { type: 'TEXtREAd' })
    expect(pagesOf(file)).toEqual(['<p>One</p><p>Two</p><p>Three</p><p>Four</p>'])
  })
})

describe('metadata', () => {
  const metadataOf = (exth: HeaderFields['exth'], fields: HeaderFields = {}) => kindleToSpec(oldBook('<p>a</p>', { exth, ...fields })).metadata

  it('has all that the file says', () => {
    expect(metadataOf([[101, 'Hill Press'], [103, 'About a hill.'], [105, 'Hills ; Roads '], [108, 'calibre (6.0) [https://example.org]'], [108, 'Bo Li'], [109, 'Free'], [112, 'example:1'], [112, 'example:2']])).toMatchObject({
      publisher: 'Hill Press', description: 'About a hill.', subjects: ['Hills', 'Roads'], rights: 'Free',
      contributors: [{ name: 'calibre (6.0) [https://example.org]', role: 'bkp' }, 'Bo Li'],
      dublinCore: { source: ['example:1', 'example:2'] },
    })
    const bare = metadataOf([])
    for (const name of ['publisher', 'description', 'subjects', 'contributors', 'rights', 'dublinCore', 'identifiers', 'date']) expect(bare).not.toHaveProperty(name)
  })

  it('has the whole title of a plain text, whatever bytes its letters end in', () => {
    const file = palmFile([headerRecord({ textLength: 4, codepage: 65001 }), bytesOf('Text')], { type: 'TEXtREAd' })
    file.fill(0, 0, 32)
    file.set(new TextEncoder().encode('La Verità'))
    expect(kindleToSpec(file).metadata.title).toBe('La Verità')
  })

  it('names each number once, and only a store number as one', () => {
    expect(metadataOf([[113, 'B00ABCDEFG'], [104, '9780000000002'], [104, '9780000000002']]).identifiers).toHaveLength(2)
    for (const other of ['3f2504e0-4f89', 'XB00ABCDEFG', 'B00ABCDEFGH']) expect(metadataOf([[113, other]]).identifiers).toEqual([{ value: other }])
  })

  it('turns names round that are sorted by the last, also with initials or in capitals', () => {
    const authors = (name: string) => metadataOf([[100, name]]).authors
    expect(authors('Van Dale, Ursula K.')).toEqual([{ name: 'Ursula K. Van Dale', fileAs: 'Van Dale, Ursula K.' }])
    expect(authors('Van Dale, U. Kay')).toEqual([{ name: 'U. Kay Van Dale', fileAs: 'Van Dale, U. Kay' }])
    expect(authors('WALKER, ANN')).toEqual([{ name: 'ANN WALKER', fileAs: 'WALKER, ANN' }])
    for (const name of ['Smith, PhD', 'Smith, Ph.D.', 'Smith, Ph. D.', 'Smith, MD', 'Smith, M.D.', 'Smith, M. D.']) expect(authors(name)).toEqual([name])
    expect(authors('Smith, Ira Junior Inc')).toEqual([{ name: 'Ira Junior Inc Smith', fileAs: 'Smith, Ira Junior Inc' }])
  })

  it('cuts a long title at its end, not at its first emoji', () => {
    expect(metadataOf([[503, `\u{1F600}${'a'.repeat(2000)}`]]).title).toBe(`\u{1F600}${'a'.repeat(998)}`)
    expect(metadataOf([], { title: ' A &amp; B ' }).title).toBe('A & B')
  })

  it('has no language where the file names none', () => {
    for (const locale of [0, 0x3ff]) expect(metadataOf([], { locale }).language).toBe('und')
    expect(metadataOf([[524, 'pt _BR']]).language).toBe('pt-BR')
  })

  it('says that pages are fixed, also without their size', () => {
    const { metadata, fixedLayout } = kindleToSpec(oldBook('<p>a</p>', { exth: [[122, 'true']] }))
    expect([metadata.properties, fixedLayout]).toEqual([{ 'rendition:layout': 'pre-paginated' }, undefined])
    const flowing = kindleToSpec(oldBook('<p>a</p>', { exth: [[122, 'false'], [307, '800x1200']] }))
    expect([flowing.metadata.properties, flowing.fixedLayout]).toEqual([undefined, undefined])
  })
})

describe('pictures and fonts', () => {
  const styled = html('<p>a</p>', '<link rel="stylesheet" href="kindle:flow:0001?mime=text/css"/>')
  const css = '@font-face { src: url(kindle:embed:0001) } @font-face { src: url(kindle:embed:0002) }'
  const font = bytesOf('OTTO', Array.from({ length: 2996 }, (_, i) => i % 7))
  interface Packed { size?: number; flags?: number; start?: number; key?: number[]; keyStart?: number; data?: Uint8Array }
  const packed = ({ size = font.length, flags = 0, start, key = [], keyStart = 24, data = font }: Packed) => bytesOf('FONT', be(size), be(flags), be(start ?? 24 + key.length), be(key.length), be(keyStart), key, data)
  const fontsOf = (fonts: Uint8Array[], options?: KindleOptions) => kindleToSpec(newer([styled], { flows: [css], pictures: fonts }), options).resources!.filter(({ mediaType }) => mediaType?.startsWith('font/')).map(({ bytes }) => bytes)

  it('may be WebP, which other files of its kind are not', () => {
    const webp = bytesOf('RIFF', be(20), 'WEBPVP8 ', new Uint8Array(12))
    const { resources } = kindleToSpec(older('<p><img recindex="00001"/></p>', { pictures: [webp] }))
    expect(resources).toEqual([{ href: 'images/00001.webp', mediaType: 'image/webp', bytes: webp }])
    for (const other of [bytesOf('RIFF', be(20), 'WAVEfmt '), bytesOf('LIST', be(20), 'WEBPVP8 ')]) expect(kindleToSpec(older('<p>a<img recindex="00001"/></p>', { pictures: [other] })).resources).toEqual([])
  })

  it('come out whole, packed or not, mixed with a key or not', () => {
    const key = [5, 6, 7]
    const mixed = (bytes: Uint8Array) => bytes.map((byte, i) => (i < 1040 ? byte ^ key[i % 3] : byte))
    for (const record of [
      packed({}),
      packed({ flags: 1, data: zlibSync(font) }),
      packed({ flags: 2, key, data: mixed(font) }),
      packed({ flags: 3, key, data: mixed(zlibSync(font)) }),
      packed({ key }), // a key, but nothing is mixed with it
      packed({ flags: 2 }), // no key
      bytesOf(packed({ flags: 2, key: [], start: 24, data: font }).fill(0, 16, 20)), // the same, said by its length
    ]) expect(fontsOf([record])).toEqual([font])
    // the key may stand behind the font: its length and place say where
    const last = bytesOf('FONT', be(font.length), be(2), be(24), be(3), be(24 + font.length), mixed(bytesOf(font, key)))
    last.set(key, 24 + font.length)
    expect(fontsOf([last])[0]!.slice(0, font.length)).toEqual(font)
  })

  it('are left out with a warning where they are damaged', () => {
    for (const record of [packed({ start: 5000 }), packed({ flags: 1, data: zlibSync(font).slice(0, 20) }), packed({ data: bytesOf('no font') })]) {
      const warnings: Warning[] = []
      expect(fontsOf([record, packed({})], { onWarning: (warning) => warnings.push(warning) })).toEqual([font])
      expect(warnings).toEqual([{ code: 'resource', message: 'picture or font 1 is missing or damaged', path: '' }])
    }
  })

  it('may take together what the limit allows, and no more', () => {
    const two = [packed({}), packed({ flags: 1, data: zlibSync(font) })]
    for (const fonts of [two, [...two].reverse(), [packed({ size: 5 }), packed({ size: 5 })]]) { // of what is not packed, the size it has counts
      expect(fontsOf(fonts, { maxInflatedBytes: 6000 })).toEqual([font, font])
      expect(fontsOf(fonts, { maxInflatedBytes: 5999 })).toEqual([font])
    }
  })

  it('that are missing are told of once, and only to who listens', () => {
    const file = older('<p>a<img recindex="00007"/><img recindex="00007"/></p>')
    expect(warningsOf(file)).toHaveLength(1)
    expect(pagesOf(file, { maxInflatedBytes: 5000 })).toEqual(['<p>a</p>'])
  })
})

describe('the older format', () => {
  const page = (source: string, extras?: Extras) => pagesOf(older(source, extras))[0]

  it.each([
    ['a word', '<p>one {1}two</p>', '<p>one <a id="PLACE"></a>two</p>'],
    ['a letter behind an entity', '<p>R&amp;{1}D</p>', '<p>R&amp;<a id="PLACE"></a>D</p>'],
    ['an entity', '<p>R{1}&amp;D</p>', '<p>R<a id="PLACE"></a>&amp;D</p>'],
    ['a word between signs', '<p>a & {1}b&amp;c</p>', '<p>a &amp; <a id="PLACE"></a>b&amp;c</p>'],
    ['a word behind a `<` that is no tag', '<p>if a< {1}b, c</p>', '<p>if a&lt; <a id="PLACE"></a>b, c</p>'],
    ['a tag', '<p>one</p>{1}<h2>two</h2>', '<p>one</p><h2 id="PLACE">two</h2>'],
    ['the middle of a tag', '<p>one</p><h2 {1}class="x">two</h2>', '<p>one</p><h2 id="PLACE" class="x">two</h2>'],
    ['the second of two comments', '<p>one</p><!-- a --><!-- <p>b {1}--><p>two</p>', '<p>one</p><p id="PLACE">two</p>'],
  ])('leads a link to %s', (_, source, result) => {
    // the number of the place is no matter, but it is the same in the link
    expect(page(`<p><a filepos=[1]>go</a></p>${source}`).replace(/(place\d+)(.*)\1/, 'PLACE$2PLACE')).toBe(`<p><a href="#PLACE">go</a></p>${result}`)
  })

  it('leads links to places that do not rise, on any page', () => {
    const [first, second] = pagesOf(older(`<p><a filepos=[2]>two</a> <a filepos=[1]>one</a></p><p>{1}one</p>${BREAK}<p>and {2}two</p>`))
    expect(first).toMatch(/^<p><a href="part0002\.xhtml#place(\d+)">two<\/a> <a href="#place(\d+)">one<\/a><\/p><p><a id="place\2"><\/a>one<\/p>$/)
    expect(second).toBe(`<p>and <a id="${/#(place\d+)/.exec(first)![1]}"></a>two</p>`)
  })

  it('leads a name that several pages have to the first of them', () => {
    expect(pagesOf(older(`<p><a href="#x">go</a></p>${BREAK}<p id="x">a</p>${BREAK}<p id="x">b</p>`))[0]).toBe('<p><a href="part0002.xhtml#x">go</a></p>')
  })

  it('leaves the names at the end of a page on it, but for a place just above a break', () => {
    expect(pagesOf(older(`<p>one</p><a name="end"></a>{1}${BREAK}<p>two <a filepos=[1]>go</a></p>`))).toEqual(['<p>one</p><a id="end"></a>', expect.stringMatching(/^<p id="(place\d+)">two <a href="#\1">go<\/a><\/p>$/)])
    expect(pagesOf(older(`<body><p>one <a filepos=[1]>go</a></p>{1}</body>`))[0]).toMatch(/^<p>one <a href="#(place\d+)">go<\/a><\/p><a id="\1"><\/a>$/)
  })

  it('has no blank pages, but those with a picture', () => {
    expect(pagesOf(older(`${BREAK}<p></p><p></p>${BREAK}<p>one</p>${BREAK}<p></p>${BREAK}<p>two</p>${BREAK}<p><img recindex="00001"/></p>`, { pictures: [GIF] }))).toEqual(['<p>one</p>', '<p>two</p>', '<p><img src="../images/00001.gif" alt=""/></p>'])
  })

  it.each([
    ['a style and an old attribute', '<p style="color: red; " align="right">a</p>', '<p style="text-align: right; color: red">a</p>'],
    ['a style without an end, too', '<p style="color: red" align="right">a</p>', '<p style="text-align: right; color: red">a</p>'],
    ['the indent of any block of text', '<div width="12">a</div><blockquote width="1.5em">b</blockquote><h2 height=".5in">c</h2>', '<div style="text-indent: 12px">a</div><blockquote style="text-indent: 1.5em">b</blockquote><h2 style="margin-top: 0.5in">c</h2>'],
    ['but not that of a cell, which is its width', '<table><tr><td width="50">a</td></tr></table>', '<table><tr><td>a</td></tr></table>'],
    ['no lengths that are none', '<p width="10%">a</p><p width="-1em">b</p><p width="x5">c</p>', '<p>a</p><p style="text-indent: -1em">b</p><p>c</p>'],
    ['sizes from 1 to 7, and steps from 3', '<p><font size="5">a</font><font size="-1">b</font><font size="+9">c</font><font size="big">d</font><font size="0">e</font></p>', '<p><span style="font-size: x-large">a</span><span style="font-size: small">b</span><span style="font-size: xx-large">c</span><span>d</span><span style="font-size: x-small">e</span></p>'],
    ['colors by name or number', '<p><font color="red">a</font><font color="#f00">b</font><font color="1 2">c</font></p>', '<p><span style="color: red">a</span><span style="color: #f00">b</span><span>c</span></p>'],
    ['large text', '<p><big>a</big></p>', '<p><span style="font-size: large">a</span></p>'],
    ['classes', '<p class="x"><span class="y">a</span></p>', '<p class="x"><span class="y">a</span></p>'],
    ['a table in the middle', '<table align="center"><tr><td>a</td></tr></table>', '<table style="margin-left: auto; margin-right: auto"><tr><td>a</td></tr></table>'],
    ['cells without a row where they stand', '<table><thead><th>a</th></thead><tbody><td>b</td></tbody></table>', '<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>b</td></tr></tbody></table>'],
    ['numbers of lists, and only numbers', '<ol start="10"><li value="12">a</li></ol><ol start="1a"><li value="a1">b</li><li value="1a">b</li></ol><ol start="-1"><li>c</li></ol>', '<ol start="10"><li value="12">a</li></ol><ol><li>b</li><li>b</li></ol><ol start="-1"><li>c</li></ol>'],
    ['numbers on items only where the list has them', '<ul><li value="5">a</li></ul>', '<ul><li>a</li></ul>'],
    ['cells that span others', '<table><tr><th colspan="12">a</th><td colspan="0">b</td><td rowspan="2x">c</td></tr></table>', '<table><tr><th colspan="12">a</th><td>b</td><td>c</td></tr></table>'],
    ['blocks by their new names', '<section align="center">a</section>b', '<div style="text-align: center">a</div>b'],
    ['the words of tags it does not know', '<p>a <blink>b</blink> c</p>', '<p>a b c</p>'],
    ['nothing between the parts of a list', '<ul>\n <li>a</li>\n <li>b</li>\n</ul>', '<ul><li>a</li><li>b</li></ul>'],
    ['nothing of what is not shown', '<p>a</p><style>p { x: y }</style><p>b</p><title>c</title><p>d</p>', '<p>a</p><p>b</p><p>d</p>'],
    ['a name around a word', '<p><a name="x">a</a> b</p>', '<p><a id="x"></a>a b</p>'],
    ['a name on a break', '<p><a name="x"></a><br/>a</p>', '<p><a id="x"></a><br/>a</p>'],
  ])('keeps %s', (_, source, result) => {
    expect(page(source)).toBe(result)
  })

  it.each([
    ['ends bold text with its paragraph', '<p><b>a</p><p>b</p>', '<p><b>a</b></p><p>b</p>'],
    ['goes on with bold text around paragraphs', '<b><p>a</p><p>b</p></b><p>c</p>', '<p><b>a</b></p><p><b>b</b></p><p>c</p>'],
    ['ends bold text that began twice where it ends twice', '<b><b><p>a</p></b>b</b>c', '<p><b>a</b></p><b>b</b>c'],
    ['does not end one mark by another', '<p><b>a</i>b</b>c</p>', '<p><b>ab</b>c</p>'],
    ['ends a link where the next begins', '<p><a href="https://a.example/">a<a href="https://b.example/">b</a> c</p>', '<p><a href="https://a.example/">a</a><a href="https://b.example/">b</a> c</p>'],
    ['ends a title where the next begins', '<h1>a<h2>b</h2><p>c</p>', '<h1>a</h1><h2>b</h2><p>c</p>'],
    ['has the paragraphs of a title as its lines', '<h1><p>a</p><p>b</p></h1><p>c</p>', '<h1>a<br/>b</h1><p>c</p>'],
    ['has no rule in a title, and none in a paragraph', '<h1>a<hr/>b</h1><p>c<hr/>d', '<h1>a<br/>b</h1><p>c</p><hr/>d'],
    ['has a rule of a table in a cell', '<table><hr/></table>a', '<table><tr><td><hr/></td></tr></table>a'],
    ['has a paragraph of a list in an item', '<ul><p>a</p></ul>', '<ul><li><p>a</p></li></ul>'],
    ['ends the caption of a table where its cells begin', '<table><caption>a<td>b</table>', '<table><caption>a</caption><tr><td>b</td></tr></table>'],
    ['has a table in a cell of another', '<table><tr><td>a<table><tr><td>b</td></tr></table>c</td><td>d</td></tr></table>', '<table><tr><td>a<table><tr><td>b</td></tr></table>c</td><td>d</td></tr></table>'],
  ])('%s', (_, source, result) => {
    expect(page(source)).toBe(result)
  })

  it('keeps a link around very many marks', () => {
    const marks = Array.from({ length: 30 }, (_, i) => `<font color="#0000${10 + i}">`).join('')
    expect(page(`<p><a href="https://example.org/">${marks}a</a></p>`)).toMatch(/^<p><a href="https:\/\/example\.org\/">(<span style="color: #0000\d\d">){10,20}a(<\/span>)+<\/a><\/p>$/)
  })

  it('has titles of a length that a list can show, and passes over one that is a picture', () => {
    expect(titlesOf(older('<h1><img recindex="00001"/></h1><h2>One</h2>', { pictures: [GIF] }))).toEqual(['One'])
    expect(titlesOf(older(`<h1>${'a'.repeat(5000)}</h1>`))).toEqual(['a'.repeat(1000)])
  })

  it('ends a title that was never closed after some lines', () => {
    const lines = Array.from({ length: 20 }, (_, i) => `<p>Line ${i + 1} of the text, which goes on for a while.</p>`).join('')
    expect(page(`<h2>Title</h2><h2>${lines}`)).toMatch(/^<h2>Title<\/h2><h2>.*<\/h2>(<p>Line \d+ of the text, which goes on for a while\.<\/p>){10,}$/)
    expect(page(`<h2>Title${'<p>a'.repeat(30)}`)).toMatch(/^<h2>Title(<br\/>a)+<\/h2>(<p>a<\/p>){10,}$/)
  })

  it('goes on behind a break with what is open around it, but not with what is open in a paragraph', () => {
    expect(pagesOf(older(`<center><b><p>one</p>${BREAK}<p>two</p></b></center><p>three</p>`))).toEqual(['<div style="text-align: center"><p><b>one</b></p></div>', '<div style="text-align: center"><p><b>two</b></p></div><p>three</p>'])
    expect(pagesOf(older(`<p><b>one${BREAK}two</p>`))).toEqual(['<p><b>one</b></p>', 'two'])
  })

  it('shows a picture in its link, as large as it says', () => {
    expect(page('<p><a href="https://example.org/"><img recindex="00001" alt="a hill" width="120" height="80"/></a></p>', { pictures: [GIF] })).toBe('<p><a href="https://example.org/"><img src="../images/00001.gif" alt="a hill" width="120" height="80"/></a></p>')
    expect(page('<p><img recindex="00001" width="50%" height="auto"/></p>', { pictures: [GIF] })).toBe('<p><img src="../images/00001.gif" alt=""/></p>')
    expect(page('<p>a<img recindex="00009"/>b</p>')).toBe('<p>ab</p>')
  })
})

describe('an old attribute that holds something else', () => {
  it.each([
    ['older', (source: string) => pagesOf(older(source))[0], ['<p align="left">a</p>', '<p width="5px">a</p>', '<p><font color="red">a</font></p>', '<p><font size="5">a</font></p>']],
    ['newer', (source: string) => body(source), [
      '<p align="left">a</p>', '<p width="5px">a</p>', '<h2 height="5px">a</h2>', '<p><font color="red">a</font></p>', '<p>a<br clear="left"/></p>', '<p><img src="https://example.org/a.png" align="left"/></p>',
      '<table><tr valign="top"><td>a</td></tr></table>', '<table bgcolor="#fff"><tr><td>a</td></tr></table>',
    ]],
  ])('writes no CSS of its own: the %s format', (_, write, sources) => {
    for (const source of sources) {
      const value = /(?<=(?:align|width|height|color|size|clear)=")[^"]*/
      expect(write(source)).toContain(' style="')
      for (const other of ['$&; x: y', 'x: y; $&']) expect(write(source.replace(value, other))).not.toContain('style')
    }
  })
})

/** The two formats have the same rules for what a list or the guide says. */
describe.each([
  ['older', (pages: string[], extras?: Extras) => older(pages.join(BREAK), extras), 'filepos=[N]'],
  ['newer', (pages: string[], extras?: Extras) => newer(pages.map((page) => html(page)), extras), 'href="[N]"'],
] as const)('the contents list of the %s format', (_, make, link) => {
  const to = (n: number, words: string) => `<a ${link.replace('N', String(n))}>${words}</a>`
  const story = (paragraphs: number) => `<p>${'The road went on over the hill and nobody spoke of it. '.repeat(20)}</p>`.repeat(paragraphs)
  const file = (parts: string) => expect.stringMatching(new RegExp(`^text/part000${parts}\\.xhtml(#place\\d+)?$`))

  it('names pages by the first entry that leads to them', () => {
    const book = make([`<p>{1}one</p><p>x</p><p>{2}part</p>`, '<p>{3}two</p>', '<p>three</p>'], { toc: [{ label: 'One', at: '1' }, { label: 'A Part', at: '2', above: 0 }, { label: 'Two', at: '3' }] })
    expect(tocOf(book)).toEqual([['One', file('1'), [['A Part', file('1')]]], ['Two', file('2')]])
    expect(titlesOf(book)).toEqual(['One', 'Two', 'Section 3'])
  })

  it('names a page by its first heading with words', () => {
    const page = '<h1>{1}<img src="kindle:embed:0001" recindex="00001"/></h1><h2>Two</h2>'
    expect(tocOf(make([page], { toc: [{ at: '1' }], pictures: [GIF] }))).toEqual([['Two', file('1')]])
  })

  it('names an entry without a name by the heading of its page, or its number', () => {
    expect(tocOf(make(['<h1>{1}Start</h1>', '<p>{2}a</p>'], { toc: [{ at: '1' }, { at: '2' }] }))).toEqual([['Start', file('1')], ['Section 2', file('2')]])
  })

  it('is made of the headings where there is none, without the pages that have none', () => {
    const book = make([`<p>front</p>`, `<p>front</p><h1 class="x">The <b>First</b>\n  Way <img src="kindle:embed:0001" recindex="00001"/></h1>${story(80)}`, `<h2>Two</h2>${story(80)}`], { pictures: [GIF] })
    const { toc, chapters } = kindleToSpec(book)
    expect(toc).toBeUndefined()
    expect(chapters.map(({ title, excludeFromToc = false }) => [title, excludeFromToc])).toEqual([['Section 1', true], ['The First Way', false], ['Two', false]])
    expect(kindleToBook(book).toc.map(({ label }) => label)).toEqual(['The First Way', 'Two'])
  })

  it('of a long book without headings is left to who looks for the chapters', () => {
    const book = make([1, 2, 3, 4].map((n) => `<p>Chapter ${n}</p>${story(40)}`))
    expect(warningsOf(book)).toEqual([])
    expect(kindleToBook(book).toc.map(({ label }) => label)).toEqual(['A Small Book'])
    expect(kindleToBook(book).chapters().map(({ title }) => title)).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3', 'Chapter 4'])
  })
})

describe('the guide of the older format', () => {
  const make = (references: string, pages: string[], extras?: Extras) => older(`<html><head><guide>${references}</guide></head><body>${pages.join(BREAK)}</body></html>`, extras)

  it('names places by their kind in EPUB', () => {
    const references = `<reference type="Cover" title="The &quot;Cover&quot;" filepos=[1] /><reference title='Begin' type='text' filepos='[2]'/><reference type="title-page" filepos=[1]><reference type="toc" title="List" filepos=[1] /><reference type="other.maps" title="Maps" filepos=[1] /><reference title="Nothing" filepos=[1] /><reference type="notes" title="Gone" filepos=0099999999 /><reference type="index" title="No place" />`
    const [first, second] = [expect.stringMatching(/^text\/part0001\.xhtml#place\d+$/), expect.stringMatching(/^text\/part0002\.xhtml#place\d+$/)]
    expect(landmarksOf(make(references, ['{1}<p>a</p>', '{2}<p>b</p>']))).toEqual([['The "Cover"', first, 'cover'], ['Begin', second, 'bodymatter'], ['title-page', first, 'titlepage']])
  })

  const contents = '<reference type="toc" title="Contents" filepos=[1] />'
  it('leads to the page of contents, whose links make the list', () => {
    const page = `{1}<p>Contents</p><p><a filepos=[2]>1.</a> <a filepos=[2]>\n The  Start </a></p><p><a filepos=[3]> </a><a href="#gone">Gone</a> <a href="#end">The End</a></p><p><a href="https://example.org/">Shop</a></p>`
    expect(tocOf(make(contents, [page, '{2}<p>a</p>', '{3}<p>b</p><p id="end">c</p>']))).toEqual([['1. The Start', expect.stringMatching(/^text\/part0002\.xhtml#place\d+$/)], ['The End', 'text/part0003.xhtml#end']])
  })

  it('is not asked where one link is no list, or where the file has its own', () => {
    expect(kindleToSpec(make(contents, ['{1}<p><a filepos=[2]>One</a></p>', '{2}<h1>Start</h1>'])).toc).toBeUndefined()
    const both = make(contents, ['{1}<p><a filepos=[2]>One</a> <a filepos=[3]>Two</a></p>', '{2}<p>a</p>', '{3}<p>b</p>'], { toc: [{ label: 'Its own', at: '2' }] })
    expect(tocOf(both)).toEqual([['Its own', expect.stringContaining('part0002')]])
  })
})

describe('the guide of the newer format', () => {
  it('is not needed: a page has the name of its large heading, not of a small one above', () => {
    expect(titlesOf(newer([html('<h4>by Bo Li</h4><h2>Three</h2>'), html('<h3>Four</h3>'), html('<h1><img src="kindle:embed:0001"/></h1>'), html('<h4>Small</h4>')], { pictures: [GIF] }))).toEqual(['Three', 'Four', 'Section 3', 'Section 4'])
  })

  const contents = [{ kind: 'toc', label: 'Contents', at: '1' }]

  it('names places by their kind in EPUB', () => {
    const guide = [{ kind: 'cover', label: 'The &quot;Cover&quot;', at: '1' }, { kind: 'text', at: '2' }, { kind: 'acknowledgements', label: 'Thanks', at: '2' }, { kind: 'toc', label: 'List', at: '1' }, { kind: 'other.maps', label: 'Maps', at: '1' }]
    expect(landmarksOf(newer([html('<p>{1}a</p>'), html('<p>x</p><p>{2}b</p>')], { guide }))).toEqual([['The "Cover"', 'text/part0001.xhtml', 'cover'], ['text', expect.stringMatching(/^text\/part0002\.xhtml#place\d+$/), 'bodymatter'], ['Thanks', expect.stringMatching(/^text\/part0002\.xhtml#place\d+$/), 'acknowledgments']])
  })

  it('leads to the page of contents, also one with the first chapter on it', () => {
    const page = html('<p>{1}<a href="[2]">One</a></p><p><a href="[3]">Two</a></p><p><a href="https://example.org/part0001.xhtml">Shop</a> <a href="#one">Again</a></p>{2}<h1 id="one">One</h1>')
    expect(tocOf(newer([page, html('{3}<p>b</p>')], { guide: contents }))).toEqual([['One', 'text/part0001.xhtml#one'], ['Two', 'text/part0002.xhtml'], ['Again', 'text/part0001.xhtml#one']])
  })

  it('is not asked where the file has its own list, and may lead to a damaged page', () => {
    const page = '<p>{1}<a href="[2]">One</a> <a href="[3]">Two</a></p>'
    const rest = [html('<h1>{2}a</h1>'), html('<h1>{3}b</h1>')]
    expect(tocOf(newer([html(page), ...rest], { guide: contents, toc: [{ label: 'Its own', at: '2' }] }))).toEqual([['Its own', 'text/part0002.xhtml']])
    expect(titlesOf(newer([html(`${page}<b><i>x</b></i>`), ...rest], { guide: contents })).slice(1)).toEqual(['a', 'b'])
  })
})

describe('the pages of the newer format', () => {
  /** Pages of a frame and the pieces that go into it, each as [start, pieces, end]. */
  const inPieces = (pages: [string, string[], string][]): Uint8Array => {
    let at = 0
    const [skeletons, fragments]: [Row[], Row[]] = [[], []]
    for (const [start, pieces, end] of pages) {
      skeletons.push({ values: { 1: [pieces.length], 6: [at, start.length + end.length] } })
      let place = at + start.length
      for (const piece of pieces) {
        fragments.push({ label: filepos(place), values: { 6: [0, piece.length] } })
        place += piece.length
      }
      at = place + end.length
    }
    return palmFile([headerRecord({ version: 8, skeletons: 2, fragments: 4 }), bytesOf(pages.map(([start, pieces, end]) => start + end + pieces.join('')).join('')), ...indexRecords([[1, 1], [6, 2]], skeletons), ...indexRecords([[6, 2]], fragments)])
  }

  it('have their pieces between their own words, on every page', () => {
    const page = (n: number): [string, string[], string] => [`<html><body><p>start ${n}</p>`, [`<p>one ${n}</p>`, `<p>two ${n}</p>`], `<p>end ${n}</p></body></html>`]
    expect(bodiesOf(inPieces([page(1), page(2), page(3)]))).toEqual([1, 2, 3].map((n) => `<p>start ${n}</p><p>one ${n}</p><p>two ${n}</p><p>end ${n}</p>`))
  })

  it('may be many and long', () => {
    const words = 'word '.repeat(20_000)
    expect(bodiesOf(inPieces(Array.from({ length: 5 }, () => ['<html><body><p>', [words], '</p></body></html>'])))).toEqual(Array.from({ length: 5 }, () => `<p>${words}</p>`))
  })

  it('are one page where the file does not say how they are cut', () => {
    const file = newer([html('<p>a <a href="[1]">go</a></p><p>x</p>{1}<p id="b">b</p>')], { fields: { skeletons: undefined, flows: undefined } })
    expect(bodiesOf(file)).toEqual(['<p>a <a href="part0001.xhtml#b">go</a></p><p>x</p><p id="b">b</p>'])
    // a table of parts that names none is as good as no table
    expect(bodiesOf(palmFile([headerRecord({ version: 8, flows: 2 }), bytesOf(html('<p>a</p>')), bytesOf('FDST', be(12), be(0))]))).toEqual(['<p>a</p>'])
  })

  it.each([
    ['the start of a page has no id', '<body class="x">\n\n<div>\n{1}<h1>a</h1><p>b</p></div></body>', '', '<h1>a</h1><p>b</p>'],
    ['a paragraph behind a picture has one', '<body><p><img src="https://example.org/a.png" alt=""/></p>{1}<p>b</p></body>', '#place', '/></p><p id="place'],
    ['an element with an id keeps it', '<body><p>a</p>{1}<p class="x" id="note">b</p></body>', '#note', '<p class="x" id="note">b</p>'],
    ['an id may stand in single quotes', "<body><p>a</p>{1}<p id='note'>b</p></body>", '#note', '<p id="note">b</p>'],
    ['an id that was there before is no use', '<body><p id="note">a</p>{1}<p class="x" id="note" title="y">b</p></body>', '#place', '<p id="note">a</p><p class="x" id="place'],
    ['a word in a paragraph gets an id of its own', '<body><p>a {1}b</p></body>', '#place', '<p>a <a id="place'],
  ])('are where links lead: %s', (_, second, id, words) => {
    const [first, page] = pagesOf(newer([html('<p><a href="[1]">go</a></p>'), `<html><head><title>t</title></head>${second}</html>`]))
    const href = /href="part0002\.xhtml([^"]*)"/.exec(first)![1]
    expect(href.replace(/\d+$/, '')).toBe(id)
    expect(page).toContain(words)
    if (href !== '') expect(page.split(`id="${href.slice(1)}"`)).toHaveLength(2)
  })

  it('are where links lead that do not rise', () => {
    const [body] = bodiesOf(newer([html('<p><a href="[2]">two</a> <a href="[1]">one</a></p>{1}<p>one</p>{2}<p>two</p>')]))
    expect(body).toMatch(/^<p><a href="part0001\.xhtml#(place\d+)">two<\/a> <a href="part0001\.xhtml#(place\d+)">one<\/a><\/p><p id="\2">one<\/p><p id="\1">two<\/p>$/)
  })

  it('give a place a name that is not taken', () => {
    // the first paragraph has the very name that the place of the second would get
    const at = (name: string) => linked([html('<p><a href="[1]">go</a></p>'), html(`<p id="${name}">a</p>{1}<p>b</p>`)], linkTo).places[1] - html(`<p><a href="${linkTo(0)}">go</a></p>`).length
    const name = `place${at('place00')}`
    const [first, second] = bodiesOf(newer([html('<p><a href="[1]">go</a></p>'), html(`<p id="${name}">a</p>{1}<p>b</p>`)]))
    const id = /#([^"]*)"/.exec(first)![1]
    expect(id).not.toBe(name)
    expect(second).toBe(`<p id="${name}">a</p><p id="${id}">b</p>`)
  })

  it('that are damaged keep their pictures, links, and the places of both', () => {
    const file = newer([html('<p><a href="[1]">go</a></p>'), html('<p class="x"><b><i>x</b></i></p><p><img src="kindle:embed:0001" alt="a hill"/></p>{1}<p>there</p>')], { pictures: [GIF] })
    const book = kindleToBook(file)
    const link = book.blocks(0)[0].inlines!.find(({ kind }) => kind === 'link')!
    expect(book.resolveAnchor(link.href!)).toMatchObject({ spineIndex: 1, blockIndex: 2 })
    expect(book.blocks(1)[1].inlines![0]).toMatchObject({ kind: 'image', src: 'images/00001.gif', alt: 'a hill' })
    expect(book.openTextResource('text/part0002.xhtml')).toContain('<p class="x">')
  })
})

describe('a page of the newer format', () => {
  const page = (source: string) => pagesOf(newer([source]))[0]
  const START = '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml">'

  it('has all that an EPUB page needs, and what it had', () => {
    expect(page('<html><body><p>a</p></body></html>')).toBe(`${START}<head><title>A Small Book</title></head><body><p>a</p></body></html>`)
    expect(page('<html lang="fr"><head><title> My &amp; Page </title></head><body class="x"><p>a</p></body></html>')).toBe(`${START.slice(0, -1)} lang="fr"><head><title>My &amp; Page</title></head><body class="x"><p>a</p></body></html>`)
    expect(page('<html><body><p epub:type="toc">a</p></body></html>')).toContain('xmlns:epub="http://www.idpf.org/2007/ops"')
  })

  it('has its head as it was, whatever space is in it', () => {
    const xhtml = page('<html>\n<head>\n  <title>T</title>\n  <meta name="author" content="A"/>\n  <meta name="empty"/>\n  <style type="text/css">p > a { color: red }</style>\n</head>\n<body>\n<p>a</p>\n</body>\n</html>')
    expect(xhtml.match(/<(?:head|body|title|meta|style|p)\b[^>]*>/g)).toEqual(['<head>', '<meta name="author" content="A"/>', '<style type="text/css">', '<title>', '<body>', '<p>'])
    expect(xhtml).toMatch(/<style type="text\/css">p (?:>|&gt;) a \{ color: red \}<\/style>/)
    expect(xhtml.indexOf('</head>')).toBeLessThan(xhtml.indexOf('<body>'))
  })

  it.each([
    ['words above it', ' the end \n<html><body><p>a</p></body></html>', '<p>the end</p><p>a</p>'],
    ['space above it', '\n\n<html><body><p>a</p></body></html>', '<p>a</p>'],
    ['a head without end or body', '<html><head/><p>a</p></html>', '<p>a</p>'],
    ['a second head without anything', '<html><head></head><head/><body><p>a</p></body></html>', '<p>a</p>'],
    ['words behind a stylesheet', '<html><head><style>p { x: y }</style></head>words</html>', 'words'],
    ['a root only in a comment', '<!-- <html> -->words', '<p>words</p>'],
  ])('keeps its words with %s', (_, source, result) => {
    const xhtml = page(source)
    expect(/<body>(.*)<\/body>/s.exec(xhtml)![1]).toBe(result)
    expect(isWellFormed(xhtml, false)).toBe(true)
  })

  it('has a head around what belongs there', () => {
    expect(page('<html><meta name="author" content="A"/><body><p>a</p></body></html>')).toContain('><head><meta name="author" content="A"/><title>A Small Book</title></head><body>')
  })

  it('of a fixed size says so once, and by its own size where it has one', () => {
    const own = '<meta name="Viewport" content="width=600, height=900"/>'
    const pages = pagesOf(newer([html('a'), html('b', own)], { fields: { exth: [[122, 'true'], [307, '800x1200']] } }))
    expect(pages.map((page) => page.match(/<meta[^>]*>/g))).toEqual([['<meta name="viewport" content="width=800, height=1200"/>'], [own]])
  })

  it('says once that it is UTF-8, in any letters', () => {
    expect(page('<html><head><meta http-equiv="CONTENT-TYPE" content="text/html; charset=windows-1252"/><title>T</title></head><body>a</body></html>')).toContain('<head><meta charset="utf-8"/><title>T</title></head>')
  })

  it('has every stylesheet, also the twelfth', () => {
    const file = newer([html('<p>a</p>', '<link rel="stylesheet" href="kindle:flow:000C?mime=text/css"/><link rel="stylesheet" href="kindle:flow:00VV?mime=text/css"/><link rel="stylesheet"/>')], { flows: Array.from({ length: 12 }, (_, i) => `p { margin: ${i + 1}px }`) })
    expect(pagesOf(file)[0].match(/<link[^>]*>/g)).toEqual(['<link rel="stylesheet" href="../styles/style12.css"/>'])
    expect(kindleToBook(file).openTextResource('styles/style12.css')).toBe('p { margin: 12px }')
  })

  it.each([
    ['pictures and tables that float', '<table align="RIGHT"><tr><td>a</td></tr></table><p><img src="https://example.org/a.png" align="left"/></p>', '<table style="float: right"><tr><td>a</td></tr></table><p><img src="https://example.org/a.png" style="float: left"/></p>'],
    ['the place of text in cells', '<table><tr valign="top"><td valign="middle" align="char">a</td><td valign="x" align="justify">b</td></tr></table>', '<table><tr style="vertical-align: top"><td style="vertical-align: middle">a</td><td style="text-align: justify">b</td></tr></table>'],
    ['breaks below what floats', '<p>a<br clear="left"/>b<br clear="none"/>c</p>', '<p>a<br style="clear: left"/>b<br/>c</p>'],
    ['sizes, as CSS where no attribute has them', '<table width="100%"><tr><td width="50">a</td><th height="1.5em">b</th><td width="10*">c</td></tr></table><hr width="12.25pt"/>', '<table style="width: 100%"><tr><td style="width: 50px">a</td><th style="height: 1.5em">b</th><td>c</td></tr></table><hr style="width: 12.25pt"/>'],
    ['the size of a picture', '<p><img src="https://example.org/a.png" width="120" height="80"/><img src="https://example.org/b.png" width="50%" height="auto"/></p>', '<p><img src="https://example.org/a.png" width="120" height="80"/><img src="https://example.org/b.png" style="width: 50%"/></p>'],
    ['the lines of a table, of which there are some or none', '<table border="3"><tr><td>a</td></tr></table><table border="0"><tr><td>b</td></tr></table><table border=""><tr><td>c</td></tr></table>', '<table border="1"><tr><td>a</td></tr></table><table><tr><td>b</td></tr></table><table border=""><tr><td>c</td></tr></table>'],
    ['the space and colors of cells', '<table cellspacing="0" bgcolor="#FFF"><tr bgcolor="silver"><td bgcolor="#a1b2c3" nowrap="nowrap">a</td><td bgcolor="1,2,3">b</td></tr></table>', '<table style="border-spacing: 0; background-color: #fff"><tr style="background-color: silver"><td style="background-color: #a1b2c3; white-space: nowrap">a</td><td>b</td></tr></table>'],
    ['the size, color, and face of letters', '<p><font size="5" color="red" face=" Arial; &quot;x&quot; ">a</font><font face="">b</font><font>c</font></p>', '<p><span style="color: red; font-size: x-large; font-family: Arial x">a</span><span>b</span><span>c</span></p>'],
    ['a style it had, which counts more', '<p align="center" style="margin: 0;">a</p>', '<p style="text-align: center; margin: 0">a</p>'],
    ['sizes that are steps from the usual one', '<p><font size="+1">a</font><font size="-1">b</font><font size="+9">c</font><font size="x">d</font></p>', '<p><span style="font-size: large">a</span><span style="font-size: small">b</span><span style="font-size: xx-large">c</span><span>d</span></p>'],
    ['a table in the middle', '<table align="center"><tr><td>a</td></tr></table>', '<table style="margin-left: auto; margin-right: auto"><tr><td>a</td></tr></table>'],
    ['the place of a picture in its line', '<p>a<img src="https://example.org/a.png" align="middle"/></p>', '<p>a<img src="https://example.org/a.png" style="vertical-align: middle"/></p>'],
    ['only what is not of others in `epub:type`', '<p epub:type=" toc   z3998:x  index ">a</p><p epub:type="z3998:x">b</p>', '<p epub:type="toc index">a</p><p>b</p>'],
    ['the parts of a table', '<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>b</td></tr></tbody></table>', '<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>b</td></tr></tbody></table>'],
    ['a link target of a word processor', '<p><o:p id="x">a</o:p><o:p>b</o:p></p>', '<p><a id="x"></a>ab</p>'],
    ['marks in marks', '<div><span><b>a</b></span></div>', '<div><span><b>a</b></span></div>'],
    ['that a linked picture has no border', '<p><a href="https://example.org/"><img src="https://example.org/a.png" border="0"/></a></p>', '<p><a href="https://example.org/"><img src="https://example.org/a.png" border="0"/></a></p>'],
    // HTML has none but "0"
    ['the border of a picture', '<p><img src="https://example.org/a.png" border="2"/><img src="https://example.org/b.png" border="x"/></p>', '<p><img src="https://example.org/a.png" style="border: 2px solid"/><img src="https://example.org/b.png"/></p>'],
    ['marks around blocks as blocks', '<div>a<br/><span class="x"><p>b</p></span></div>', '<div>a<br/><div class="x"><p>b</p></div></div>'],
  ])('keeps %s', (_, source, result) => {
    expect(body(source)).toBe(result)
  })

  it('keeps a drawing without the pictures in it that are missing', () => {
    const drawing = (images: string) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1 1">${images}<text>a</text></svg>`
    const [good, gone] = ['<image xlink:href="kindle:embed:0001"></image>', '<image xlink:href="kindle:embed:0009"></image>']
    for (const images of [good + gone, gone + good, gone.replace('></image>', '/>') + good]) {
      expect(body(drawing(images), { pictures: [GIF] })).toBe(drawing('<image xlink:href="../images/00001.gif"></image>'))
    }
  })

  it('has the words for a picture that is missing, if there are any', () => {
    expect(kindleToBook(newer([html('<p>a<img src="kindle:embed:0009"/>b</p><p>c<img src="kindle:embed:0009" alt="a hill"/></p>')])).blocks(0).map(({ inlines }) => inlines!.map(({ text }) => text).join('').replace(/\s+/g, ' ').trim())).toEqual(['a b', 'c a hill'])
  })
})
