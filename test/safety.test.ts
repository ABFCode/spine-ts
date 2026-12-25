// Regressions from the December 2026 review: hostile, damaged, and merely odd
// input must stay within its limits and fail in the documented way.
import { deflateRawSync } from 'node:zlib'
import { describe, it, expect } from 'vitest'
import { Inflate, strToU8, zipSync } from 'fflate'
import { parse } from '../src/book'
import { parseXmlLenient, elementsByLocal, textOf } from '../src/minidom'
import { blocksToText } from '../src/chunk'
import { parseXhtmlBlocks } from '../src/xhtml'
import { bookToSpec } from '../src/write/fromBook'
import { writeEpub } from '../src/write/writeEpub'
import { CONTAINER_XML, makeZip } from './helpers'

const MB = 1024 * 1024
const page = (body: string) => `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`
const opf = ({ metadata = '', manifest = '', spine = '<itemref idref="c"/>' } = {}) =>
  `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Real Title</dc:title><dc:creator>Author</dc:creator>${metadata}</metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/>${manifest}</manifest><spine>${spine}</spine></package>`
const files = (extra: Record<string, string | Uint8Array> = {}) => ({
  mimetype: 'application/epub+zip',
  'META-INF/container.xml': CONTAINER_XML,
  'OEBPS/content.opf': opf(),
  'OEBPS/c.xhtml': page('<p>Text.</p>'),
  ...extra,
})
const without = (name: string, extra = {}) => {
  const all: Record<string, string | Uint8Array> = files(extra)
  delete all[name]
  return makeZip(all)
}

describe('the inflation cap', () => {
  /** A one-entry stored zip relabelled as DEFLATE, so the entry is `raw`. */
  const deflated = (raw: Uint8Array) => {
    const zip = makeZip(files())
    const stored = zipSync({ 'OEBPS/bomb.bin': raw }, { level: 0 })
    const view = new DataView(stored.buffer)
    view.setUint16(8, 8, true)
    const central = view.getUint32(stored.length - 22 + 16, true)
    view.setUint16(central + 10, 8, true)
    expect(zip.length).toBeGreaterThan(0)
    return stored
  }

  it('stops while inflating, not after', async () => {
    const { readCentralDirectory, readEntry } = await import('../src/zip')
    const zip = deflated(new Uint8Array(deflateRawSync(Buffer.alloc(64 * MB))))
    let expanded = 0
    const push = Inflate.prototype.push
    Inflate.prototype.push = function (this: Inflate, chunk: Uint8Array, final?: boolean) {
      const { ondata } = this
      this.ondata = (data, last) => {
        expanded += data.length
        ondata(data, last)
      }
      push.call(this, chunk, final)
      this.ondata = ondata
    }
    try {
      expect(readEntry(zip, readCentralDirectory(zip)[0], MB)).toBeUndefined()
    } finally {
      Inflate.prototype.push = push
    }
    expect(expanded).toBeGreaterThan(MB)
    expect(expanded).toBeLessThan(8 * MB)
  })

  it('returns identical bytes whether or not the entry was fed in slices', async () => {
    const { readCentralDirectory, readEntry } = await import('../src/zip')
    const data = new Uint8Array(3 * MB)
    for (let i = 0, x = 1; i < data.length; i++) data[i] = (x = (x * 48271) % 2147483647) & 63
    const zip = deflated(new Uint8Array(deflateRawSync(data)))
    const [entry] = readCentralDirectory(zip)
    for (const cap of [3 * MB, 16 * MB, undefined]) {
      expect(Buffer.from(readEntry(zip, entry, cap)!).equals(Buffer.from(data)), String(cap)).toBe(true)
    }
    expect(readEntry(zip, entry, 3 * MB - 1)).toBeUndefined()
  })
})

describe('bytes belong to the caller', () => {
  const image = new Uint8Array(1000).map((_, i) => i & 255)
  const source = (level: 0 | 6) =>
    zipSync(
      Object.fromEntries(
        Object.entries(
          files({
            'OEBPS/content.opf': opf({ manifest: '<item id="i" href="i.png" media-type="image/png" properties="cover-image"/>' }),
            'OEBPS/i.png': image,
          }),
        ).map(([name, data]) => [name, typeof data === 'string' ? strToU8(data) : data]),
      ),
      { level },
    )

  it.each([
    ['stored, Buffer input', Buffer.from(source(0))],
    ['deflated, Uint8Array input', source(6)],
  ])('%s: transferring them affects nothing else', (_name, input) => {
    const book = parse(input)
    for (const get of [() => book.cover()!.bytes, () => book.openResource('OEBPS/i.png')!, () => book.openResource('OEBPS/c.xhtml')!]) {
      const before = Array.from(get())
      const mine = get()
      expect(mine.buffer.byteLength).toBe(mine.length)
      structuredClone(mine, { transfer: [mine.buffer] })
      expect(Array.from(get())).toEqual(before)
    }
    expect(book.chapters()[0].text).toBe('Text.')
    const again = book.openResource('OEBPS/c.xhtml')!
    again.fill(0)
    expect(book.openTextResource('OEBPS/c.xhtml')).toContain('Text.')
    expect(input.length).toBeGreaterThan(0)
  })
})

describe('chunk options', () => {
  it('are all part of the cache key', () => {
    const bytes = makeZip(files({ 'OEBPS/c.xhtml': page('<p>see <img src="i.png"/></p>') }))
    const book = parse(bytes)
    expect(book.chunks({ mode: 'paragraph' })[0].text).toBe('see [image]')
    expect(book.chunks({ mode: 'paragraph', text: { imagePlaceholder: '' } })[0].text).toBe('see')
    expect(book.chunks({ mode: 'paragraph' })).toBe(book.chunks({ mode: 'paragraph', text: {} }))
  })
})

describe('damaged packages', () => {
  it.each(['oebps/content.opf', 'OEBPS\\content.opf', 'gone.opf'])('a container naming %s still finds the OPF', (path) => {
    const book = parse(makeZip(files({ 'META-INF/container.xml': CONTAINER_XML.replace('OEBPS/content.opf', path) })))
    expect(book.metadata.title).toBe('Real Title')
    expect(book.metadata.authors).toEqual(['Author'])
    expect(book.rootfilePath).toBe('OEBPS/content.opf')
    expect(book.warnings).toMatchObject([{ code: 'container' }])
  })

  it('recovers the text, with warnings, when there is no OPF at all', () => {
    const book = parse(without('OEBPS/content.opf'))
    expect(book.chapters().map((c) => c.text)).toEqual(['Text.'])
    expect(book.warnings.length).toBeGreaterThan(0)
  })

  it.each([
    ['a missing OPF and no documents', { mimetype: 'x', 'META-INF/container.xml': CONTAINER_XML }],
    ['an OPF without documents', { 'META-INF/container.xml': CONTAINER_XML, 'OEBPS/content.opf': '<package><metadata/></package>' }],
    ['a garbage OPF', { 'META-INF/container.xml': CONTAINER_XML, 'OEBPS/content.opf': 'garbage' }],
  ])('throws no_spine for %s', (_name, contents) => {
    expect(() => parse(makeZip(contents))).toThrow(expect.objectContaining({ code: 'no_spine' }))
  })

  it('infers the order when no spine entry resolves', () => {
    const book = parse(makeZip(files({ 'OEBPS/content.opf': opf({ spine: '<itemref idref="nope"/>' }) })))
    expect(book.chapters().map((c) => c.text)).toEqual(['Text.'])
    expect(book.warnings).toContainEqual(expect.objectContaining({ code: 'spine' }))
  })

  it('leaves the spine alone when inference is off', () => {
    const bytes = makeZip(files({ 'OEBPS/content.opf': opf({ spine: '' }) }))
    const fallbacks = { scanArchive: true, inferSpine: false, generateToc: true, generateMetadata: true }
    expect(parse(bytes, { fallbacks }).spine).toEqual([])
  })

  it('refuses a forced OPF that does not exist', () => {
    expect(() => parse(makeZip(files()), { rootfilePath: 'nope.opf' })).toThrow(expect.objectContaining({ code: 'no_rootfile' }))
    expect(parse(makeZip(files()), { rootfilePath: 'OEBPS/content.opf' }).metadata.title).toBe('Real Title')
  })

  it('reads UTF-8 entry names whose flag is missing, and true Latin-1 ones', () => {
    const name = 'OEBPS/Bölüm.xhtml'
    const bytes = makeZip({
      'META-INF/container.xml': CONTAINER_XML,
      'OEBPS/content.opf': opf().replace('c.xhtml', 'Bölüm.xhtml'),
      [name]: page('<p>Text.</p>'),
    })
    const view = new DataView(bytes.buffer)
    for (let i = 0; i + 4 < bytes.length; i++) {
      const signature = view.getUint32(i, true)
      if (signature === 0x04034b50) view.setUint16(i + 6, 0, true)
      if (signature === 0x02014b50) view.setUint16(i + 8, 0, true)
    }
    expect(parse(bytes).entryNames()).toContain(name)
    expect(parse(bytes).chapters()[0].text).toBe('Text.')
    const latin = zipSync({ 'cafX.txt': strToU8('x') })
    latin.forEach((b, i) => { if (b === 88) latin[i] = 0xe9 })
    expect(() => parse(latin)).toThrow(expect.objectContaining({ code: 'no_spine' }))
  })
})

describe('names that exist on every object', () => {
  const NAMES = ['constructor', 'toString', '__proto__', 'hasOwnProperty']

  it.each(NAMES)('<meta property="%s"> is ordinary metadata', (name) => {
    const bytes = makeZip(files({ 'OEBPS/content.opf': opf({ metadata: `<meta property="${name}">v</meta>` }) }))
    const book = parse(bytes)
    expect(Object.entries(book.metadata.properties)).toEqual([[name, ['v']]])
    expect(() => writeEpub(bookToSpec(book))).not.toThrow()
  })

  it.each(NAMES)('&%s; is an unknown entity', (name) => {
    const book = parse(makeZip(files({ 'OEBPS/c.xhtml': page(`<p>a &${name}; b</p>`) })))
    expect(book.chapters()[0].text).toBe(`a &${name}; b`)
  })
})

describe('depth and size', () => {
  const nested = (n: number) => '<a>'.repeat(n) + 'x' + '</a>'.repeat(n)

  it('reads metadata nested deeper than the call stack', () => {
    const { root } = parseXmlLenient(nested(50000))
    expect(textOf(root!)).toBe('x')
    expect(elementsByLocal(root!, 'a')).toHaveLength(50000)
    const book = parse(makeZip(files({ 'OEBPS/content.opf': opf({ metadata: `<dc:subject>${nested(50000)}</dc:subject>` }), 'META-INF/encryption.xml': nested(50000) })))
    expect(book.metadata.subjects[0].value).toBe('x')
  })

  it('keeps document order in text and descendants', () => {
    const { root } = parseXmlLenient('<r>1<a>2<b>3</b></a><a>4</a></r>')
    expect(textOf(root!)).toBe('1234')
    expect(elementsByLocal(root!, 'a').map(textOf)).toEqual(['23', '4'])
  })

  it('recovers from mismatched and stray end tags as before', () => {
    const { root, errors } = parseXmlLenient('<r><a><b>x</a></b><a>y</a></r>')
    expect(root!.children.map((c) => c.name)).toEqual(['a', 'a'])
    expect(errors).toEqual(['mismatched end tag: a', 'stray end tag: b'])
  })

  it('does not search the whole stack for every stray end tag', () => {
    const start = performance.now()
    parseXmlLenient('<a>'.repeat(100000) + '</b>'.repeat(100000))
    expect(performance.now() - start).toBeLessThan(5000) // was over a minute
  })

  it('reads and writes absurdly nested tables without losing text', () => {
    const blocks = parseXhtmlBlocks(page('<table><tr><td>x'.repeat(5000) + '</td></tr></table>'.repeat(5000) + '<p>after</p>'))
    expect(blocks.map((b) => b.kind)).toEqual(['table', 'paragraph'])
    expect(blocksToText(blocks).match(/x/g)).toHaveLength(5000)
  })
})
