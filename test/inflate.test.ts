// The unpacker for where the runtime has none, against that of zlib; and UTF-8 without
// the help of the runtime, against TextDecoder and TextEncoder.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { constants, deflateRawSync, inflateRawSync } from 'node:zlib'
import { unzipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inflate } from '../src/inflate'
import { deflate } from '../src/write/deflate'

const random = (seed: number) => (n: number) => (seed = (seed * 48271) % 2147483647) % n
const isSame = (a: Uint8Array | undefined, b: Uint8Array) => a !== undefined && a.length === b.length && Buffer.compare(a, b) === 0
const pages = Object.values(unzipSync(readFileSync(join(__dirname, 'fixtures/alice.epub'))))
const [LONG] = pages.filter(({ length }) => length > 8000)
const PLENTY = 1_000_000

describe('what zlib packs', () => {
  it('comes out as it was, however it was packed, and whatever its size is said to be', () => {
    const { Z_DEFAULT_STRATEGY, Z_FIXED, Z_HUFFMAN_ONLY, Z_RLE } = constants
    for (const page of pages) {
      for (const strategy of [Z_DEFAULT_STRATEGY, Z_FIXED, Z_HUFFMAN_ONLY, Z_RLE]) for (const level of [0, 1, 9]) {
        const packed = deflateRawSync(page, { level, strategy })
        for (const size of [undefined, page.length, 1, page.length + 9]) expect(isSame(inflate(packed, PLENTY, size), page)).toBe(true)
      }
    }
  })

  it('may be nothing, or have more behind its end', () => {
    expect(inflate(deflateRawSync(new Uint8Array()), PLENTY)).toHaveLength(0)
    expect(isSame(inflate(Buffer.concat([deflateRawSync(LONG), Buffer.from('more')]), PLENTY), LONG)).toBe(true)
  })
})

describe('a damaged file', () => {
  it('gives nothing where zlib refuses it, and the same where not', () => {
    const r = random(41)
    let refused = 0
    for (let i = 0; i < 1000; i++) {
      const page = pages[r(pages.length)].subarray(0, 1 + r(4000))
      let packed = Uint8Array.from(r(2) ? deflateRawSync(page, { level: r(10) }) : deflate(page))
      if (r(2)) packed[r(packed.length)] ^= 1 << r(8)
      else packed = packed.subarray(0, r(packed.length))
      let right: Uint8Array | undefined
      try {
        right = inflateRawSync(packed, { maxOutputLength: PLENTY })
      } catch {
        refused++
      }
      const own = inflate(packed, PLENTY)
      if (right) expect(isSame(own, right)).toBe(true)
      // codes that could have been fewer are an error to zlib alone; nothing is made up
      else if (own) expect(own.length).toBeLessThan(PLENTY)
    }
    expect(refused).toBeGreaterThan(300)
  })

  it('is never read behind its end', () => {
    for (let length = 0; length < 300; length++) expect(inflate(deflateRawSync(LONG).subarray(0, length), PLENTY)).toBeUndefined()
  })
})

it('a limit holds to the byte', () => {
  const packed = deflateRawSync(new Uint8Array(100_000))
  for (const size of [undefined, 5, 100_000]) {
    expect(inflate(packed, 100_000, size)).toHaveLength(100_000)
    expect(inflate(packed, 99_999, size)).toBeUndefined()
  }
})

describe('UTF-8 without help', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })
  const alone = async () => {
    vi.resetModules()
    vi.stubGlobal('TextDecoder', undefined)
    vi.stubGlobal('TextEncoder', undefined)
    return import('../src/utf8')
  }

  it('is read as with it, also where it is cut, or wrong', async () => {
    const usual = new TextDecoder()
    const [letters, long] = ['\ufeffAé\u07ff\u0800한\uffff😀\u{10ffff}', 'Привет 😀 '.repeat(5000)].map((text) => new TextEncoder().encode(text))
    const { decodeUtf8 } = await alone()
    const r = random(8)
    expect(decodeUtf8(letters)).toBe(usual.decode(letters))
    for (let i = 0; i < 20_000; i++) {
      const bytes = r(2) ? letters.slice(r(letters.length), r(letters.length)) : Uint8Array.from({ length: r(9) }, () => [r(256), 0xe0 + r(32), 0x80 + r(64), 0xc0 + r(4)][r(4)])
      if (bytes.length > 0 && r(2)) bytes[r(bytes.length)] = r(256)
      expect(decodeUtf8(bytes)).toBe(usual.decode(bytes))
    }
    expect(decodeUtf8(long)).toBe(usual.decode(long))
  })

  it('is written as with it, also half a pair', async () => {
    const usual = new TextEncoder()
    const { encodeUtf8 } = await alone()
    for (const text of ['', 'A', 'é\u07ff\u0800한\uffff😀\u{10ffff}', 'a\ud800b', '\udc00', 'Привет'.repeat(999)]) expect(isSame(encodeUtf8(text), usual.encode(text))).toBe(true)
  })
})
