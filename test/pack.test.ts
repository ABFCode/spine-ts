// Rewriting a book does not pack again what is still the same.
import { strFromU8, unzipSync, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from '../src'
import { bookToSpec, writeEpub, type EpubSpec } from '../src/write'
import { crc32, pack } from '../src/write/pack'
import { readCentralDirectory } from '../src/zip'
import { CONTAINER_XML } from './helpers'

afterEach(() => vi.unstubAllGlobals())

const page = (words: string) => `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title></head><body><p>${words}</p></body></html>`
const CSS = 'p { margin: 0 }\n'.repeat(50)
const files = {
  mimetype: 'application/epub+zip',
  'META-INF/container.xml': CONTAINER_XML,
  'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="i">urn:x</dc:identifier><dc:title>T</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2020-01-01T00:00:00Z</meta></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="b" href="b.xhtml" media-type="application/xhtml+xml"/><item id="c" href="é.css" media-type="text/css"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>`,
  'OEBPS/a.xhtml': page(Array.from({ length: 400 }, (_, i) => `road ${(i * 7919) % 997} hill`).join(' ')),
  'OEBPS/b.xhtml': page('Two.<br>'.repeat(100)), // has to be repaired
  'OEBPS/é.css': CSS,
}
/** Packed as no other tool here does, so that it can be known again. */
const zipOf = (level: 0 | 1) => zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, [new TextEncoder().encode(text), { level }]])))
const source = zipOf(1)

/** Each file as it is packed. */
const packedOf = (zip: Uint8Array) =>
  Object.fromEntries(readCentralDirectory(zip).map(({ name, offset, compressedSize, method }) => {
    const view = new DataView(zip.buffer, zip.byteOffset)
    const start = offset + 30 + view.getUint16(offset + 26, true) + view.getUint16(offset + 28, true)
    return [name, { method, bytes: Buffer.from(zip.subarray(start, start + compressedSize)).toString('hex') }]
  }))
const specOf = (zip: Uint8Array = source): EpubSpec => bookToSpec(parse(zip))
const textOf = (zip: Uint8Array, name: string) => strFromU8(unzipSync(zip)[name])

describe('a rewritten book', () => {
  it('has what did not change as it was packed, and the rest packed anew', () => {
    const [was, is] = [packedOf(source), packedOf(writeEpub(specOf()))]
    for (const name of ['OEBPS/a.xhtml', 'OEBPS/é.css']) expect(is[name]).toEqual(was[name])
    expect(is['OEBPS/b.xhtml'].bytes).not.toBe(was['OEBPS/b.xhtml'].bytes)
    expect(is.mimetype.method).toBe(0)
  })

  it('says of every file what is true, in both of its headers', () => {
    const zip = writeEpub(specOf())
    const view = new DataView(zip.buffer)
    const contents = unzipSync(zip)
    expect(textOf(zip, 'OEBPS/a.xhtml')).toBe(files['OEBPS/a.xhtml'])
    expect(textOf(zip, 'OEBPS/é.css')).toBe(CSS)
    for (const { name, offset, crc, declaredSize, compressedSize, method } of readCentralDirectory(zip)) {
      expect([crc, declaredSize]).toEqual([crc32(contents[name]), contents[name].length])
      expect([view.getUint16(offset + 8, true), view.getUint32(offset + 14, true), view.getUint32(offset + 18, true), view.getUint32(offset + 22, true)]).toEqual([method, crc, compressedSize, declaredSize])
    }
  })

  it('has the bytes that the app gives, also where it changed those of the book in place', () => {
    const spec = specOf()
    const css = spec.resources!.find(({ href }) => href === 'OEBPS/é.css')!.bytes!
    css[0] = 113
    const zip = writeEpub(spec)
    expect(textOf(zip, 'OEBPS/é.css')).toBe('q' + CSS.slice(1))
    expect(textOf(zip, 'OEBPS/a.xhtml')).toBe(files['OEBPS/a.xhtml'])
  })

  it('is packed anew where a level is asked for', () => {
    const [was, best, none] = [packedOf(source), packedOf(writeEpub(specOf(), { compressionLevel: 9 })), packedOf(writeEpub(specOf(), { compressionLevel: 0 }))]
    expect(best['OEBPS/a.xhtml'].bytes.length).toBeLessThan(was['OEBPS/a.xhtml'].bytes.length)
    expect(none['OEBPS/a.xhtml'].method).toBe(0)
  })

  it('is the same without the checksum of the runtime, as in a browser', () => {
    const usual = writeEpub(specOf())
    vi.stubGlobal('process', { ...process, getBuiltinModule: undefined })
    expect(Buffer.compare(writeEpub(specOf()), usual)).toBe(0)
  })

  it('does not take over a wrong checksum, or a file that was not packed', () => {
    const wrong = source.slice()
    const [entry] = readCentralDirectory(wrong).filter(({ name }) => name === 'OEBPS/a.xhtml')
    const at = Buffer.from(wrong).lastIndexOf('OEBPS/a.xhtml') - 46
    new DataView(wrong.buffer).setUint32(at + 16, entry.crc ^ 1, true)
    const zip = writeEpub(specOf(wrong))
    expect(readCentralDirectory(zip).find(({ name }) => name === 'OEBPS/a.xhtml')!.crc).toBe(entry.crc)
    const stored = writeEpub(specOf(zipOf(0)))
    expect(packedOf(stored)['OEBPS/é.css'].method).toBe(8)
    expect(textOf(stored, 'OEBPS/é.css')).toBe(CSS)
  })
})

it('crc32 is that of zip files', () => {
  expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926) // the value every description gives
  expect(crc32(new Uint8Array())).toBe(0)
})

describe('a picture that is new', () => {
  /** Bytes that no packing makes smaller, and always the same. */
  const noise = (length: number) => {
    let seed = 7
    return Uint8Array.from({ length }, () => (seed = (seed * 48271) % 2147483647) >> 8)
  }
  const methodOf = (href: string, bytes: Uint8Array, options = {}) => {
    const zip = writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'A', content: { text: 'a' } }], resources: [{ href, bytes }] }, options)
    expect(Buffer.compare(unzipSync(zip)[href], bytes)).toBe(0)
    return packedOf(zip)[href].method
  }

  it('is stored where packing saves nothing, and only there', () => {
    expect(methodOf('a.jpg', noise(50_000))).toBe(0)
    expect(methodOf('a.jpg', new Uint8Array(50_000))).toBe(8) // some hold their picture as it is
    expect(methodOf('a.css', noise(50_000))).toBe(8)
    expect(methodOf('a.jpg', noise(5000))).toBe(8) // too small to try
  })

  it('is packed where a level is asked for', () => {
    expect(methodOf('a.jpg', noise(50_000), { compressionLevel: 6 })).toBe(8)
  })
})

it('more files than the usual form of a zip can count are written as well', () => {
  const zip = pack(Array.from({ length: 65_540 }, (_, i) => [`${i}.txt`, new Uint8Array(1), 0] as const))
  expect(readCentralDirectory(zip)).toHaveLength(65_540)
})
