// The zip around the files of a book. What came out of another archive and is still the
// same goes in as it was packed there: most of the time of a rewrite was packing it again.
import { SpineError } from '../errors'
import { encodeUtf8 } from '../utf8'
import { findZlib, originFinder } from '../zip'
import { deflate } from './deflate'

let tables: Uint32Array[] | undefined
/** The checksum of zip files, four bytes at a time. */
export function crc32(data: Uint8Array): number {
  if (!tables) {
    tables = [Uint32Array.from({ length: 256 }, (_, n) => {
      for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
      return n
    })]
    for (let k = 1; k < 4; k++) tables.push(tables[k - 1].map((n) => tables![0][n & 255] ^ (n >>> 8)))
  }
  const [one, two, three, four] = tables
  let crc = -1
  let i = 0
  for (const end = data.length - 3; i < end; i += 4) {
    crc ^= data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24)
    crc = four[crc & 255] ^ three[(crc >>> 8) & 255] ^ two[(crc >>> 16) & 255] ^ one[crc >>> 24]
  }
  for (; i < data.length; i++) crc = one[(crc ^ data[i]) & 255] ^ (crc >>> 8)
  return ~crc >>> 0
}

/** `level` undefined: 6 for what has to be packed. */
export type FileToPack = readonly [name: string, bytes: Uint8Array, level: number | undefined]

/** These are packed inside. */
const IS_PACKED = /\.(?:jpe?g|png|gif|webp|mp3|m4a|mp4|ogg|opus|woff2?)$/i
const SAMPLE = 8192
/** Would packing such a file save next to nothing? A piece from its middle tells: half
 *  the time for all pictures of a book, which then take some 1% more room. */
function isDense(bytes: Uint8Array): boolean {
  if (bytes.length < SAMPLE * 3) return false
  const from = (bytes.length - SAMPLE) >> 1
  return deflate(bytes.subarray(from, from + SAMPLE)).length > SAMPLE * 0.99
}
/** Midnight on 2000-01-01, in the form of zip files: content, not clock, defines an epub. */
const DATE = (20 << 25) | (1 << 21) | (1 << 16)
const LOCAL = 30
const CENTRAL = 46
const END = 22
const MAX_SIZE = 0xfffffffe
/** The packer counts places in 31 bits. */
const MAX_PACKED = 1024 * 1024 * 1024
const tooLarge = (): never => {
  throw new SpineError('invalid_spec', 'invalid epub spec: the book is larger than 4 GB')
}

/** A zip of these files, in this order; of two with one name, the last. */
export function pack(files: readonly FileToPack[]): Uint8Array<ArrayBuffer> {
  const byName = new Map(files.map((file) => [file[0], file]))
  const checksum = findZlib()?.crc32 ?? crc32
  const originOf = originFinder()
  let size = END
  const entries = Array.from(byName.values(), ([name, bytes, level]) => {
    const crc = checksum(bytes)
    const packed = level === undefined ? originOf(bytes) : undefined
    const isStored = !packed && (level === 0 || bytes.length > MAX_PACKED || (level === undefined && IS_PACKED.test(name) && isDense(bytes)))
    const method = isStored ? 0 : 8
    const data = packed ?? (isStored ? bytes : deflate(bytes, level))
    const id = encodeUtf8(name)
    if (bytes.length > MAX_SIZE) tooLarge()
    size += LOCAL + CENTRAL + id.length * 2 + data.length
    return { id, isUnicode: id.length !== name.length, method, crc, data, size: bytes.length, at: 0 }
  })

  const isMany = entries.length >= 0xffff // the usual end cannot count them
  if (isMany) size += 76
  if (size > MAX_SIZE) tooLarge()
  const zip = new Uint8Array(size)
  const view = new DataView(zip.buffer)
  let at = 0
  const u16 = (value: number) => {
    view.setUint16(at, value, true)
    at += 2
  }
  const u32 = (value: number) => {
    view.setUint32(at, value, true)
    at += 4
  }
  const put = (bytes: Uint8Array) => {
    zip.set(bytes, at)
    at += bytes.length
  }
  /** What both headers of a file have. */
  const about = ({ id, isUnicode, method, crc, data, size }: (typeof entries)[number]) => {
    u16(20)
    u16(isUnicode ? 0x800 : 0)
    u16(method)
    u32(DATE)
    u32(crc)
    u32(data.length)
    u32(size)
    u16(id.length)
    u16(0)
  }
  for (const entry of entries) {
    entry.at = at
    u32(0x04034b50)
    about(entry)
    put(entry.id)
    put(entry.data)
  }
  const start = at
  for (const entry of entries) {
    u32(0x02014b50)
    u16(20)
    about(entry)
    at += 10 // no comment, and nothing about disks and files
    u32(entry.at)
    put(entry.id)
  }
  const length = at - start
  if (isMany) {
    const end = at
    u32(0x06064b50) // zip64: the end again, with room for larger numbers
    u32(44)
    at += 4
    u16(45)
    u16(45)
    at += 8
    for (const value of [entries.length, entries.length, length, start]) {
      u32(value)
      at += 4
    }
    u32(0x07064b50) // and where that is
    at += 4
    u32(end)
    at += 4
    u32(1)
  }
  u32(0x06054b50)
  u32(0)
  u16(Math.min(entries.length, 0xffff))
  u16(Math.min(entries.length, 0xffff))
  u32(length)
  u32(start)
  return zip
}
