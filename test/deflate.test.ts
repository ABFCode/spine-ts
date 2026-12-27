// The packer of the writer, against the unpackers of zlib and of fflate.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { inflateSync, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { Code, deflate, Packer } from '../src/write/deflate'

/** Numbers below `n`, the same each time. */
const random = (seed: number) => (n: number) => (seed = (seed * 48271) % 2147483647) % n
const isSame = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.compare(a, b) === 0
const survives = (data: Uint8Array, level?: number) => {
  const packed = deflate(data, level)
  return isSame(inflateRawSync(packed), data) && isSame(inflateSync(packed, { out: new Uint8Array(data.length) }), data)
}
const LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9]
const pages = Object.values(unzipSync(readFileSync(join(__dirname, 'fixtures/alice.epub'))))
const [LONG] = pages.filter(({ length }) => length > 10_000)

describe('a code', () => {
  /** The lengths for such frequencies, of which none may be above `max`. */
  const lengthsFor = (frequencies: readonly number[], max: number) => {
    const code = new Code(frequencies.length, max)
    code.frequency.set(frequencies)
    code.build()
    return code
  }
  /** 1 if every row of bits means something, and only one thing. */
  const sum = (lengths: Uint8Array) => lengths.reduce((total, length) => total + (length > 0 ? 2 ** -length : 0), 0)

  it('has no length above what the format allows, where the frequencies ask for more', () => {
    const uneven = [1, 1]
    while (uneven.length < 30) uneven.push(uneven.at(-1)! + uneven.at(-2)!)
    for (const [size, max] of [[30, 15], [19, 7], [9, 7]]) {
      const { lengths } = lengthsFor(uneven.slice(0, size), max)
      expect(Math.max(...lengths)).toBe(max)
      expect(Math.min(...lengths)).toBeGreaterThan(0)
      expect(sum(lengths)).toBe(1)
      for (let i = 1; i < size; i++) expect(lengths[i]).toBeLessThanOrEqual(lengths[i - 1]) // the rarer, the longer
    }
  })

  it('is complete, in the order of the format, and near the least that is possible', () => {
    const r = random(29)
    for (let round = 0; round < 500; round++) {
      const size = 2 + r(285)
      const [max, spread] = [size > 19 ? 15 : 7, 1 + r(14)]
      const frequencies = Array.from({ length: size }, () => (r(3) ? 1 + (r(2 ** spread) >> r(spread + 1)) : 0))
      frequencies[0] = frequencies[1] = 1
      const code = lengthsFor(frequencies, max)
      expect(sum(code.lengths)).toBe(1)
      code.lengths.forEach((length, i) => expect(length > 0).toBe(frequencies[i] > 0))
      const total = frequencies.reduce((a, b) => a + b, 0)
      const least = frequencies.reduce((bits, n) => bits + (n > 0 ? n * Math.log2(total / n) : 0), 0)
      expect(code.cost(() => 0)).toBeLessThan(least + total * 1.01 + 1)
      // codes of one length follow each other, and shorter ones come first
      const inOrder = [...code.lengths.keys()].filter((i) => code.lengths[i] > 0).sort((a, b) => code.lengths[a] - code.lengths[b] || a - b)
      let last = -1
      for (const i of inOrder) {
        const bits = parseInt(code.codes[i].toString(2).padStart(code.lengths[i], '0').split('').reverse().join(''), 2) * 2 ** (15 - code.lengths[i])
        expect(bits).toBeGreaterThan(last)
        last = bits
      }
    }
  })
})

describe('what is packed', () => {
  it('comes out as it was, at every level', () => {
    for (const page of pages) for (const level of LEVELS) expect(survives(page, level)).toBe(true)
  })

  it('may be of any length, also none', () => {
    const r = random(3)
    for (let length = 0; length < 300; length += length < 20 ? 1 : 37) {
      for (const data of [new Uint8Array(length), Uint8Array.from({ length }, () => r(256)), Uint8Array.from({ length }, () => r(2))]) expect(survives(data)).toBe(true)
    }
  })

  it('may repeat itself from near, from as far as the format allows, and from further', () => {
    const r = random(9)
    for (const distance of [1, 2, 3, 4, 257, 32_766, 32_767, 32_768, 32_769, 40_000]) {
      const data = Uint8Array.from({ length: distance }, () => r(256))
      const twice = new Uint8Array(distance * 2 + 300)
      for (let i = 0; i < twice.length; i++) twice[i] = data[i % distance]
      for (const level of [1, 6, 9]) expect(survives(twice, level)).toBe(true)
    }
  })

  it('may have letters so uneven that their codes would be too long', () => {
    const counts = [1, 1]
    while (counts.length < 22) counts.push(counts.at(-1)! + counts.at(-2)!)
    const data = counts.flatMap((count, letter) => Array<number>(count).fill(letter * 11))
    const r = random(5)
    for (let i = data.length - 1; i > 0; i--) {
      const other = r(i + 1)
      ;[data[i], data[other]] = [data[other], data[i]]
    }
    expect(survives(Uint8Array.from(data))).toBe(true)
  })

  it('may have matches that keep getting longer over the end of a block', () => {
    const r = random(71)
    expect(survives(Uint8Array.from({ length: 200_000 }, () => r(3)))).toBe(true)
  })

  it('gets hardly larger where it cannot get smaller', () => {
    const r = random(7)
    const noise = Uint8Array.from({ length: 200_000 }, () => r(256))
    expect(survives(noise)).toBe(true)
    expect(deflate(noise).length).toBeLessThan(noise.length + 100)
  })
})

it('text gets about as small as with zlib, and smaller with each level', () => {
  const sizes = LEVELS.map((level) => pages.reduce((sum, page) => sum + deflate(page, level).length, 0))
  const zlib = pages.reduce((sum, page) => sum + deflateRawSync(page).length, 0)
  expect(sizes[5] / zlib).toBeLessThan(1.03)
  for (let i = 1; i < sizes.length; i++) expect(sizes[i]).toBeLessThanOrEqual(sizes[i - 1])
})

it('is packed the same in every version, unless that is meant to change', () => {
  // a change here is no fault, but makes other books of the same spec
  const r = random(13)
  const uneven = Uint8Array.from({ length: 90_000 }, () => r(1 + r(200)))
  const small = pages.filter(({ length }) => length < 3000)
  const shapes = LEVELS.map((level) => createHash('sha1').update(Buffer.concat([...pages, uneven, ...small].map((data) => deflate(data, level)))).digest('hex').slice(0, 10))
  expect(shapes).toMatchInlineSnapshot(`
    [
      "f890bdb523",
      "46366d453f",
      "278c8c304a",
      "a2a7b53002",
      "97f9712595",
      "3aadc9ef06",
      "3a32d145ef",
      "4100ba019a",
      "95d7556949",
    ]
  `)
})

it('places start again before their numbers are too large, as in a server that runs for long', () => {
  for (const left of [0, 1, 5000, 60_000, 300_000]) {
    const packer = new Packer()
    packer.pack(LONG, 6)
    Object.assign(packer, { place: 0x7fff0000 - left }) // 2 GB later
    for (let i = 0; i < 12; i++) for (const page of [LONG, pages[i % pages.length]]) expect(isSame(packer.pack(page, 6), deflate(page))).toBe(true)
  }
})

it('no large memory is kept after a large file, and an error leaves nothing behind', () => {
  const packer = new Packer()
  packer.pack(new Uint8Array(5_000_000), 6)
  expect((packer as unknown as { out: Uint8Array }).out.length).toBeLessThan(2_000_000)
  const broken = new Proxy(LONG, { get: (data, key) => (key === '9000' ? expect.unreachable('read') : key === 'length' ? data.length : Reflect.get(data, key)) })
  expect(() => packer.pack(broken, 6)).toThrow()
  expect(isSame(packer.pack(LONG, 6), deflate(LONG))).toBe(true)
})

it('the result does not depend on what was packed before', () => {
  const first = deflate(LONG)
  for (const other of [new Uint8Array(70_000).fill(7), LONG.subarray(5, 900), LONG]) deflate(other)
  expect(isSame(deflate(LONG), first)).toBe(true)
})
