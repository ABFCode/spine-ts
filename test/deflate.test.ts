// The packer of the writer, against the unpackers of zlib and of fflate.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { inflateSync, unzipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { deflate } from '../src/write/deflate'

/** Numbers below `n`, the same each time. */
const random = (seed: number) => (n: number) => (seed = (seed * 48271) % 2147483647) % n
const isSame = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.compare(a, b) === 0
const survives = (data: Uint8Array, level?: number) => {
  const packed = deflate(data, level)
  return isSame(inflateRawSync(packed), data) && isSame(inflateSync(packed, { out: new Uint8Array(data.length) }), data)
}
const LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9]
const pages = Object.values(unzipSync(readFileSync(join(__dirname, 'fixtures/alice.epub'))))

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

it('the result does not depend on what was packed before', () => {
  const [page] = pages.filter(({ length }) => length > 10_000)
  const first = deflate(page)
  for (const other of [new Uint8Array(70_000).fill(7), page.subarray(5, 900), page]) deflate(other)
  expect(isSame(deflate(page), first)).toBe(true)
})
