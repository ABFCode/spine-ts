// The unpacker for where the runtime has none, against that of zlib; and UTF-8 without
// the help of the runtime, against TextDecoder and TextEncoder.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { constants, deflateRawSync, inflateRawSync } from 'node:zlib'
import { unzipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { inflate, isPackedFrom } from '../src/inflate'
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

  it('may have the longest codes that there are, of letters and of distances', () => {
    const r = random(17)
    /** One of `count`, each half as often as the one before. */
    const rare = (count: number) => {
      let k = 0
      while (k < count - 1 && r(2)) k++
      return k
    }
    const letters = Uint8Array.from({ length: 200_000 }, () => rare(20) * 11)
    const far = new Uint8Array(1_000_000)
    for (let i = 0; i < 33_000; i++) far[i] = r(256)
    for (let at = 33_000; at < far.length; ) {
      // the ranges of distances double: from the furthest, which most have, to the nearest
      const distance = (16_385 >> rare(14)) + r(9) + 12
      for (const end = Math.min(far.length, at + (r(2) ? 8 : 131) + r(100)); at < end; at++) far[at] = far[at - distance]
      if (at < far.length) far[at++] = r(256)
    }
    for (const data of [letters, far]) {
      for (const packed of [deflateRawSync(data), deflateRawSync(data, { level: 9, memLevel: 9 }), deflate(data), deflate(data, 9)]) {
        expect(isSame(inflate(packed, data.length), data)).toBe(true)
        expect(isSame(inflateRawSync(packed), data)).toBe(true)
      }
    }
  })

  it('may be nothing, or have more behind its end', () => {
    expect(inflate(deflateRawSync(new Uint8Array()), PLENTY)).toHaveLength(0)
    expect(isSame(inflate(Buffer.concat([deflateRawSync(LONG), Buffer.from('more')]), PLENTY), LONG)).toBe(true)
  })
})

it('a block may use its longest codes all the time, though no packer would', () => {
  const r = random(23)
  let bits = ''
  const put = (value: number, length: number) => (bits += value.toString(2).padStart(length, '0').split('').reverse().join(''))
  const putCode = (code: number, length: number) => (bits += code.toString(2).padStart(length, '0'))
  put(0b101, 3) // the last block, with codes of its own: 286 for letters and lengths, 30 for distances
  put(29, 5)
  put(29, 5)
  put(15, 4)
  for (const symbol of [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]) put(symbol < 16 ? 4 : 0, 3)
  for (let i = 0; i < 286; i++) putCode(i < 226 ? 8 : 9, 4)
  for (let i = 0; i < 30; i++) putCode(i < 15 ? i + 1 : i === 15 ? 15 : 0, 4)
  const putSymbol = (i: number) => (i < 226 ? putCode(i, 8) : putCode(452 + i - 226, 9))

  const data: number[] = []
  for (let i = 0; i < 300; i++) putSymbol((data[i] = r(256)))
  for (let i = 0; i < 2000; i++) {
    const [far, more, further] = [14 + r(2), r(32), r(64)]
    const [length, distance] = [131 + more, (far === 14 ? 129 : 193) + further]
    putSymbol(281)
    put(more, 5)
    putCode(far === 14 ? 0x7ffe : 0x7fff, 15)
    put(further, 6)
    for (let k = 0; k < length; k++) data.push(data[data.length - distance])
    if (r(2)) putSymbol((data[data.length] = r(256)))
  }
  putSymbol(256)
  const packed = Uint8Array.from(bits.match(/.{1,8}/g)!, (byte) => parseInt(byte.split('').reverse().join(''), 2))
  expect(isSame(inflateRawSync(packed), Uint8Array.from(data))).toBe(true) // it is a right one
  expect(isSame(inflate(packed, data.length), Uint8Array.from(data))).toBe(true)
})

describe('the tricky cases of zlib and Go', () => {
  const cases = JSON.parse(readFileSync(join(__dirname, 'fixtures-zip/tricky-deflate.json'), 'utf8')) as [name: string, packed: string, result: string | null][]
  // it names more codes than there are, but uses none of them; fflate read such files as well
  const harmless = ['Go: complete HCLenTree, complete HLitTree, too large HDistTree', 'Go: complete HCLenTree, complete HLitTree, empty HDistTree of excessive length 31']

  const longer = ['zlib: very common case', 'zlib: contiguous and wrap around window', 'zlib: copy direct from output', 'Go: complete HCLenTree, complete HLitTree, empty HDistTree, spanning repeater code']

  it.each(cases)('%s', (name, packed, result) => {
    for (const size of [undefined, 1, 1000]) {
      const own = inflate(Buffer.from(packed, 'hex'), PLENTY, size)
      // some have more bytes behind the end
      if (own) expect(isPackedFrom(Buffer.from(packed, 'hex'), own)).toBe(result !== null && !longer.includes(name))
      if (harmless.includes(name)) expect(own).toHaveLength(0)
      else if (result === null) expect(own).toBeUndefined()
      else if (result.startsWith('#')) expect(own).toHaveLength(Number(result.slice(1)))
      else expect(Buffer.from(own!).toString('hex')).toBe(result)
    }
  })
})

describe('a damaged file', () => {
  it('gives nothing where zlib refuses it, and the same where not', () => {
    const r = random(41)
    let refused = 0
    for (let i = 0; i < 600; i++) {
      const page = pages[r(pages.length)].subarray(0, 1 + r(4000))
      let packed = Uint8Array.from(r(2) ? deflateRawSync(page, { level: r(10) }) : deflate(page))
      if (r(2)) packed[r(packed.length)] ^= 1 << r(8)
      else packed = packed.subarray(0, r(packed.length))
      let right: Uint8Array | undefined
      let used = -1
      try {
        const { buffer, engine } = inflateRawSync(packed, { maxOutputLength: 100_000, info: true }) as unknown as { buffer: Uint8Array; engine: { bytesWritten: number } }
        ;[right, used] = [buffer, engine.bytesWritten]
      } catch {
        refused++
      }
      const own = inflate(packed, 100_000)
      if (right) expect(isSame(own, right)).toBe(true)
      // codes that could have been fewer are an error to zlib alone, and never taken over
      if (own) expect(isPackedFrom(packed, own)).toBe(used === packed.length)
    }
    expect(refused).toBeGreaterThan(200)
  })

  it('is never read behind its end', () => {
    for (const options of [{}, { level: 0 }, { strategy: constants.Z_FIXED }, { strategy: constants.Z_HUFFMAN_ONLY }]) {
      const packed = deflateRawSync(LONG, options)
      for (let cut = 1; cut < 40; cut++) {
        expect(inflate(packed.subarray(0, cut), PLENTY)).toBeUndefined()
        expect(inflate(packed.subarray(0, packed.length - cut), PLENTY)).toBeUndefined()
        expect(inflate(packed.subarray(0, packed.length - cut), PLENTY, LONG.length)).toBeUndefined()
      }
    }
  })

  it('takes no more room than it has letters, also if what is missing could be read as more of them', () => {
    // where the bits 0000… are a letter, a cut file would go on up to the limit
    const letters = deflateRawSync(LONG.subarray(0, 3000).map((letter, i) => (i % 7 ? 0 : letter)), { strategy: constants.Z_HUFFMAN_ONLY })
    const matches = deflateRawSync(new Uint8Array(3000))
    let largest = 0
    const Plain = Uint8Array
    vi.stubGlobal('Uint8Array', class extends Plain {
      constructor(...args: [number]) {
        super(...args)
        if (typeof args[0] === 'number') largest = Math.max(largest, args[0])
      }
    })
    try {
      for (const packed of [letters, matches]) for (let cut = 1; cut < packed.length; cut++) expect(inflate(packed.subarray(0, cut), 1_000_000)).toBeUndefined()
    } finally {
      vi.unstubAllGlobals()
    }
    expect(largest).toBeLessThan(50_000)
  })

  it('is refused if a part that is not packed has a wrong length', () => {
    const stored = (...bytes: number[]) => inflate(Uint8Array.from([1, ...bytes]), PLENTY)
    expect(stored(2, 0, 0xfd, 0xff, 65, 66)).toEqual(Uint8Array.of(65, 66))
    expect(stored(2, 0, 0xfc, 0xff, 65, 66)).toBeUndefined()
    expect(stored(2, 0, 0xfd, 0xff, 65)).toBeUndefined()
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
    for (const text of ['', 'A', '\u007f\u0080é\u07ff\u0800한\uffff\u{10000}😀\u{10ffff}', 'a\ud800b', '\udc00', '\udfff', 'Привет'.repeat(999)]) expect(isSame(encodeUtf8(text), usual.encode(text))).toBe(true)
  })
})
