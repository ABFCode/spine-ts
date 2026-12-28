// Kindle files made to do harm, and real ones with bytes changed: each is read, or
// refused with a typed error, in time and memory that its size justifies.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { zlibSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import { isSpineError } from '../src'
import { inflate } from '../src/inflate'
import { kindleToBook, kindleToSpec } from '../src/read/kindle'
import { be, bytesOf, codes, headerRecord, huffmanRecords, indexRecords, newBook as pagesFile, oldBook, palmFile, stringTable, type Row } from './kindle-file'

// counted, not replaced
vi.mock('../src/inflate', { spy: true })
// the limits below measure; this one is for machines with other work
vi.setConfig({ testTimeout: 30_000 })

/** 'read', or the code of the typed error. */
const outcome = (file: Uint8Array): string => {
  try {
    const book = kindleToBook(file)
    book.chapters()
    return 'read'
  } catch (e) {
    if (isSpineError(e)) return e.code
    throw e
  }
}
/** Far above what these take, and far below what they took when they did harm. */
const quickly = (file: Uint8Array): string => {
  const start = performance.now()
  const result = outcome(file)
  const took = performance.now() - start
  expect(took).toBeLessThan(10_000)
  return result
}

const newBook = (text: string, skeletons: Row[], fragments: Row[], flows: [number, number][] = [[0, text.length]]) => {
  const [s, f] = [indexRecords([[1, 1], [6, 2]], skeletons), indexRecords([[6, 2]], fragments)]
  const fdst = bytesOf('FDST', be(12), be(flows.length), flows.flatMap(([from, to]) => [...be(from), ...be(to)]))
  return palmFile([headerRecord({ version: 8, skeletons: 2, fragments: 2 + s.length, flows: 2 + s.length + f.length }), bytesOf(text), ...s, ...f, fdst])
}
const row = (label: string, ...lengths: number[]): Row => ({ label, values: { 6: lengths } })

describe('hostile Kindle files', () => {
  it('with records that overlap', () => {
    const count = 30_000
    const start = 78 + (count + 1) * 8 + 2
    const text = bytesOf('<p>a</p>', new Uint8Array(1_000_000).fill(0x80))
    const records = [headerRecord({ textRecords: count, compression: 2 }), text, ...Array.from({ length: count - 1 }, () => new Uint8Array())]
    const offsets = records.map((_, i) => (i === 0 ? start : i % 2 ? start + records[0].length : start + records[0].length + text.length))
    expect(quickly(palmFile(records, { offsets }))).toBe('read')
  })

  it('with a dictionary that refers to itself, or doubles at each step', () => {
    const itself = huffmanRecords([{ text: codes(0, 0, 1), isCodes: true }, { text: 'a' }])
    expect(quickly(oldBook(bytesOf(codes(0, 1)), { compression: 17480, huff: [2, 2] }, itself))).toBe('read')
    const doubling = huffmanRecords([{ text: 'abcdefgh' }, ...Array.from({ length: 31 }, (_, i) => ({ text: codes(i, i), isCodes: true }))])
    expect(quickly(oldBook(bytesOf(codes(31)), { compression: 17480, huff: [2, 2] }, doubling))).toBe('malformed_container')
  })

  it.each([
    ['blocks without end', '<div>'.repeat(100_000) + 'a'],
    ['blocks that end before they begin', 'a' + '</div>'.repeat(300_000)],
    ['blocks in a title', '<h1>' + 'a<p>'.repeat(100_000)],
    ['inline tags without end', '<b><i>'.repeat(100_000) + 'a'],
    ['tables without end', '<table><tr><td>'.repeat(50_000) + 'a'],
    ['page breaks', 'a' + '<mbp:pagebreak/>'.repeat(200_000)],
    ['blank pages with ids', '<a name="x1"></a>'.repeat(50_000) + '<p></p><mbp:pagebreak/>'.repeat(50_000) + 'a'],
    ['ids without text', Array.from({ length: 100_000 }, (_, i) => `<a name="n${i}"></a>`).join('') + '<p></p>'.repeat(100_000) + 'a'],
    ['tags that do not end', 'a' + '<a <img <reference '.repeat(100_000)],
    ['links to every place', Array.from({ length: 60_000 }, (_, i) => `<a filepos=${i * 20}>a`).join('')],
    ['links into a text without tags', 'word '.repeat(400_000) + Array.from({ length: 50_000 }, (_, i) => `<a filepos=${i * 30}>`).join('') + 'a'],
    ['spaces', '<p>a' + ' '.repeat(3_000_000) + '<p>b'],
  ])('with %s', (_, html) => {
    expect(quickly(oldBook(html))).toBe('read')
  })

  it.each([
    ['page', '<div class="CLASS">' + 'a<mbp:pagebreak/>'.repeat(20_000)],
    ['paragraph', '<font class="CLASS">' + '<p>a'.repeat(50_000)],
  ])('with a large attribute that every %s repeats', (_, html) => {
    expect(quickly(oldBook(html.replace('CLASS', 'x'.repeat(100_000))))).toBe('malformed_container')
  })

  it('with a small text record that unpacks to a large one', () => {
    const file = oldBook([bytesOf(codes(0, 0))], { compression: 17480, huff: [2, 2] }, huffmanRecords([{ text: 'a'.repeat(30_000) }]))
    expect(quickly(file)).toBe('malformed_container')
  })

  it.each([
    ['a length', (n: number) => oldBook(`<p height="${'1'.repeat(n)}x">x</p>`)],
    ['a length and spaces', (n: number) => oldBook(`<p height="1${' '.repeat(n)}x">x</p>`)],
    ['a style', (n: number) => oldBook(`<p align="left" style="a${' '.repeat(n)}b">x</p>`)],
    ['a style of the newer format', (n: number) => pagesFile([`<html><body><p align="left" style="a${' '.repeat(n)}b">x</p></body></html>`])],
    ['a subject', (n: number) => oldBook('<p>a</p>', { exth: [[105, `a${' '.repeat(n)}b`]] })],
    ['a name', (n: number) => oldBook('<p>a</p>', { exth: [[100, `a,${' '.repeat(n)}b,c`]] })],
  ])('with an endless %s', (_, file) => {
    expect(quickly(file(1_000_000))).toBe('read')
  })

  it('with a long title or id that everything repeats', () => {
    const pages = Array.from({ length: 3000 }, () => '<html><body>a</body></html>')
    expect(quickly(pagesFile(pages, { fields: { exth: [[503, 'T'.repeat(200_000)]] } }))).toBe('read')
    const spec = kindleToSpec(pagesFile([`<html><body><p>a</p><p id="${'i'.repeat(4000)}">b</p><a href="kindle:pos:fid:0000:off:000000000M">c</a></body></html>`]))
    expect(JSON.stringify(spec.chapters)).toMatch(/href=\\"part0001.xhtml#place\d+\\"/)
  })

  it('with fonts that claim to be large', () => {
    const packed = zlibSync(bytesOf([0, 1, 0, 0], new Uint8Array(20)))
    const fonts = (size: number) => Array.from({ length: 30 }, () => bytesOf('FONT', be(size), be(1), be(24), be(0), be(24), packed))
    const css = fonts(0).map((_, i) => `@font-face{src:url(kindle:embed:${(i + 1).toString(32).toUpperCase().padStart(4, '0')})}`).join('')
    const held = (size: number) => {
      const { resources = [] } = kindleToSpec(pagesFile(['<html><head><link rel="stylesheet" href="kindle:flow:0001"/></head><body>a</body></html>'], { flows: [css], others: fonts(size) }))
      return resources.reduce((sum, { bytes }) => sum + (bytes?.buffer.byteLength ?? 0), 0)
    }
    expect(held(64 * 1024 * 1024)).toBeLessThan(10_000)
    expect(held(1000)).toBeLessThan(10_000) // each keeps its own bytes and no more
  })

  it('with packed records that are no fonts', () => {
    const packed = zlibSync(new Uint8Array(8_000_000))
    const others = Array.from({ length: 12 }, () => bytesOf('FONT', be(8_000_000), be(1), be(24), be(0), be(24), packed))
    const css = others.map((_, i) => `@font-face{src:url(kindle:embed:${(i + 1).toString(32).toUpperCase().padStart(4, '0')})}`).join('')
    const file = pagesFile(['<html><head><link rel="stylesheet" href="kindle:flow:0001"/></head><body>a</body></html>'], { flows: [css], others })
    // each is charged with what it unpacks to, so the limit ends it
    const unpacked = (options?: Parameters<typeof kindleToSpec>[1]) => {
      vi.mocked(inflate).mockClear()
      kindleToSpec(file, options)
      return vi.mocked(inflate).mock.calls.length
    }
    expect(unpacked()).toBe(8) // of 12: the limit is 64 MiB unless said
    expect(unpacked({ maxInflatedBytes: 10_000_000 })).toBe(1)
  })

  it('with thousands of values, or a long one', () => {
    const { metadata } = kindleToSpec(oldBook('<p>a</p>', { exth: [...Array.from({ length: 3000 }, (_, i): [number, string] => [100, `A${i}`]), [103, 'x'.repeat(300_000)]] }))
    expect(metadata.authors).toHaveLength(1000)
    expect(metadata.description!.length).toBeLessThanOrEqual(100_000)
  })

  it('with a contents list of great depth, or whose entries share a long label', () => {
    const { record, places } = stringTable(['a', 'b'.repeat(60_000)])
    const chain = Array.from({ length: 5000 }, (_, i): Row => ({ values: i === 0 ? { 1: [0], 3: [places[0]] } : { 1: [0], 3: [places[0]], 21: [i - 1] } }))
    const tags: [number, number][] = [[1, 1], [3, 1], [21, 1]]
    expect(quickly(oldBook('<p>a</p>', { ncx: 2 }, indexRecords(tags, chain, record)))).toBe('read')
    const same = Array.from({ length: 6000 }, (): Row => ({ values: { 1: [0], 3: [places[1]] } }))
    expect(quickly(oldBook('<p>a</p>', { ncx: 2 }, indexRecords(tags, same, record)))).toBe('read')
  })

  it('with pages that are each the whole text', () => {
    const text = '<p>text</p>'.repeat(100_000)
    const pages = Array.from({ length: 3000 }, (_, i) => ({ label: `S${i}`, values: { 1: [0], 6: [0, text.length] } }))
    expect(quickly(newBook(text, pages, []))).toBe('malformed_container')
  })

  it('with pieces that all go inside the page', () => {
    const [frame, count] = ['<html><body>' + '<p>text</p>'.repeat(50_000) + '</body></html>', 4000]
    const pieces = Array.from({ length: count }, () => row('20', 0, 1))
    expect(quickly(newBook(frame + 'a'.repeat(count), [{ label: 'S', values: { 1: [count], 6: [0, frame.length] } }], pieces))).toBe('read')
  })

  it('with parts of the text that overlap, and stylesheets that lead from one to the next', () => {
    const text = '<html><head><link href="kindle:flow:0001?mime=text/css"/></head><body>a</body></html>'
    const imports = Array.from({ length: 5000 }, (_, i) => `@import url(kindle:flow:${(i + 2).toString(32).toUpperCase().padStart(4, '0')});`)
    let at = text.length
    const flows: [number, number][] = [[0, at], ...imports.map((css): [number, number] => [at, (at += css.length)])]
    expect(quickly(newBook(text + imports.join(''), [{ label: 'S', values: { 1: [0], 6: [0, text.length] } }], [], flows))).toBe('read')
    const large = text + ' '.repeat(1_000_000)
    expect(quickly(newBook(large, [{ label: 'S', values: { 1: [0], 6: [0, text.length] } }], [], Array.from({ length: 5000 }, () => [0, large.length])))).toBe('read')
  })

  it.each([
    ['tags that do not end', '<body <a <img <link <meta '.repeat(50_000)],
    ['attributes', `<p ${Array.from({ length: 100_000 }, (_, i) => `a${i}="b"`).join(' ')}>a</p>`],
    ['blocks without end', '<div>'.repeat(200_000) + 'a'],
    ['spaces', ' '.repeat(3_000_000) + 'a'],
    ['links', '<a href="kindle:pos:fid:0000:off:000000000A">a</a>'.repeat(40_000)],
  ])('with a page of %s', (_, body) => {
    const frame = '<html><head></head><body></body></html>'
    expect(['read', 'malformed_container']).toContain(quickly(newBook(frame + body, [{ label: 'S', values: { 1: [1], 6: [0, frame.length] } }], [row('25', 0, body.length)])))
  })
})

describe('damaged Kindle files', () => {
  // the same numbers each time
  let seed = 20261226
  const random = (below: number): number => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
    return Math.floor((seed / 0x100000000) * below)
  }
  it.each(['older.mobi', 'both.mobi', 'newer.azw3'])('%s with bytes changed, cut off, or moved', (name) => {
    const file = new Uint8Array(readFileSync(join(__dirname, 'fixtures-kindle', name)))
    const headerAt = file[78] * 2 ** 24 + file[79] * 65536 + file[80] * 256 + file[81]
    const outcomes: Record<string, number> = {}
    for (let round = 0; round < 250; round++) {
      let damaged = file.slice()
      const kind = round % 5
      if (kind === 0) damaged = damaged.slice(0, random(file.length))
      else if (kind === 1) damaged.copyWithin(random(file.length), random(file.length), random(file.length))
      else {
        // most of what steers the reader is in the first records
        const [from, length] = kind === 2 ? [0, 700] : kind === 3 ? [headerAt, 300] : [0, file.length]
        for (let i = 0; i < 1 + random(8); i++) damaged[from + random(length)] = [0, 0xff, 0x80, random(256)][random(4)]
      }
      const result = outcome(damaged)
      outcomes[result] = (outcomes[result] ?? 0) + 1
    }
    expect(outcomes.read).toBeGreaterThan(50)
  })
})
