// The three ways text records are compressed: not at all, PalmDOC's LZ77, and
// Huffman codes for the phrases of a dictionary.
import { isSpineError, SpineError } from '../../errors'
import type { KindleHeader } from './header'
import { ascii, u16, u32, type PalmDatabase } from './palm'

/** Bytes that grow, up to a limit. */
export class ByteSink {
  private data: Uint8Array
  length = 0
  constructor(private limit: number, size = 65536, private tooLarge = () => new SpineError('invalid_input', `the text is larger than the limit of ${limit} bytes`)) {
    this.data = new Uint8Array(size)
  }

  reserve(more: number): void {
    const needed = this.length + more
    if (needed > this.limit) throw this.tooLarge()
    if (needed > this.data.length) this.grow(needed)
  }

  private grow(needed: number): void {
    const grown = new Uint8Array(Math.max(needed, this.data.length * 2))
    grown.set(this.data.subarray(0, this.length))
    this.data = grown
  }

  append(bytes: Uint8Array): void {
    this.reserve(bytes.length)
    this.data.set(bytes, this.length)
    this.length += bytes.length
  }

  /** Let `write` put up to `most` bytes at `at`. It gives the place behind them. */
  fill(most: number, write: (data: Uint8Array, at: number) => number): void {
    if (this.length + most > this.data.length) this.grow(this.length + most)
    const end = write(this.data, this.length)
    if (end > this.limit) throw this.tooLarge()
    this.length = end
  }

  bytes(): Uint8Array {
    return this.data.subarray(0, this.length)
  }
}

export function unpackPalmDoc(record: Uint8Array, out: ByteSink): void {
  // two bytes stand for ten at most
  out.fill((record.length + 1) * 5, (data, start) => {
    let at = start
    for (let i = 0; i < record.length; ) {
      const c = record[i++]
      if (c >= 1 && c <= 8) {
        for (const end = Math.min(i + c, record.length); i < end; ) data[at++] = record[i++]
      } else if (c < 0x80) data[at++] = c
      else if (c >= 0xc0) {
        data[at++] = 0x20
        data[at++] = c ^ 0x80
      } else {
        const pair = ((c << 8) | (record[i++] ?? 0)) & 0x3fff
        const distance = pair >> 3
        if (distance === 0 || at - distance < start) continue // damaged: leads out of the record
        // repeats what was written `distance` bytes ago; the two may overlap
        for (const end = at + (pair & 7) + 3; at < end; at++) data[at] = data[at - distance]
      }
    }
    return at
  })
}

interface Phrase {
  bytes: Uint8Array
  /** Its bytes are text, not codes for other phrases. */
  isText: boolean
}

/** Phrases may be made of phrases; none of a real book goes this deep. */
const MAX_DEPTH = 32
/** All phrases of a dictionary that are made of others, in bytes; real ones have a few MB. */
const MAX_PHRASES = 64 * 1024 * 1024

export class HuffmanReader {
  /** By the first 8 bits: length, whether that decides it, and the highest code. */
  private short: { length: number; isFinal: boolean; max: number }[] = []
  private min: number[] = [0]
  private max: number[] = [0]
  private phrases: Phrase[] = []

  private left = MAX_PHRASES

  constructor(records: readonly Uint8Array[]) {
    const [huff, ...dictionaries] = records
    if (!huff || ascii(huff, 0, 4) !== 'HUFF') throw new SpineError('malformed_container', 'the Huffman table of this Kindle file is missing')
    const [table, limits] = [u32(huff, 8), u32(huff, 12)]
    const highest = (max: number, length: number) => (max + 1) * 2 ** (32 - length) - 1
    for (let i = 0; i < 256; i++) {
      const value = u32(huff, table + i * 4)
      const length = value & 0x1f
      this.short.push({ length, isFinal: (value & 0x80) !== 0, max: highest(value >>> 8, length) })
    }
    for (let length = 1; length <= 32; length++) {
      this.min.push(u32(huff, limits + (length - 1) * 8) * 2 ** (32 - length))
      this.max.push(highest(u32(huff, limits + (length - 1) * 8 + 4), length))
    }
    for (const record of dictionaries) {
      if (ascii(record, 0, 4) !== 'CDIC') continue
      const [total, bits] = [u32(record, 8), u32(record, 12)]
      const count = Math.min(2 ** Math.min(bits, 16), total - this.phrases.length, (record.length - 16) >> 1)
      for (let i = 0; i < count; i++) {
        const at = 16 + u16(record, 16 + i * 2)
        const size = u16(record, at)
        this.phrases.push({ bytes: record.subarray(at + 2, at + 2 + (size & 0x7fff)), isText: (size & 0x8000) !== 0 })
      }
    }
  }

  unpack(record: Uint8Array, out: ByteSink, depth = 0): void {
    if (depth > MAX_DEPTH) throw new SpineError('malformed_container', 'the dictionary of this Kindle file refers to itself')
    const bits = record.length * 8
    for (let at = 0; at < bits; ) {
      const byte = at >> 3
      const shift = at & 7
      // the next 32 bits; past the end there are zeros
      const code = ((u32(record, byte) * 2 ** shift) % 0x100000000) + ((record[byte + 4] ?? 0) >> (8 - shift))
      const short = this.short[code >>> 24]
      let { length, max } = short
      if (length === 0) return
      if (!short.isFinal) {
        while (length < 32 && code < this.min[length]) length++
        max = this.max[length]
      }
      at += length
      if (at > bits) return
      const phrase = this.phrases[Math.floor((max - code) / 2 ** (32 - length))]
      if (!phrase) return
      if (!phrase.isText) {
        const text = new ByteSink(this.left, 64, () => new SpineError('malformed_container', 'the dictionary of this Kindle file is larger than any book needs'))
        phrase.isText = true // while it is read, so that it cannot hold itself
        const codes = phrase.bytes
        phrase.bytes = codes.subarray(0, 0)
        this.unpack(codes, text, depth + 1)
        phrase.bytes = text.bytes()
        this.left -= text.length
      }
      out.append(phrase.bytes)
    }
  }
}

/** A text record without what is appended to it: indexes, and the rest of a
 *  character that the record would cut in two. */
function textOf(record: Uint8Array, trailing: number): Uint8Array {
  let end = record.length
  for (let flags = trailing >> 1; flags !== 0; flags >>= 1) {
    if ((flags & 1) === 0) continue
    // the length stands at the end, its last bytes first
    let size = 0
    for (let i = Math.max(0, end - 4); i < end; i++) {
      if ((record[i] & 0x80) !== 0) size = 0
      size = size * 128 + (record[i] & 0x7f)
    }
    end = Math.max(0, end - size)
  }
  if ((trailing & 1) !== 0 && end > 0) end = Math.max(0, end - (record[end - 1] & 3) - 1)
  return record.subarray(0, end)
}

/** A text record holds 4096 bytes before compression, and a character more. */
const MAX_RECORD = 16384

/** All text of a book, in one piece. `onLimit`: told when there is more than the limit allows, which else throws. */
export function readText(db: PalmDatabase, header: KindleHeader, limit: number, onLimit?: () => void): Uint8Array {
  const out = new ByteSink(limit)
  const { base, compression, huffRecord, huffCount } = header
  let unpack = (record: Uint8Array): void => out.append(record)
  if (compression === 2) unpack = (record) => unpackPalmDoc(record, out)
  else if (compression === 17480) {
    const records = Array.from({ length: Math.min(huffCount, db.count) }, (_, i) => db.record(base + huffRecord + i))
    const reader = new HuffmanReader(records)
    unpack = (record) => reader.unpack(record, out)
  } else if (compression !== 1) throw new SpineError('unsupported_format', `the text of this Kindle file is compressed in an unknown way (${compression})`)
  for (let i = 1; i <= header.textRecords && base + i < db.count; i++) {
    const before = out.length
    try {
      unpack(textOf(db.record(base + i), header.trailing))
    } catch (error) {
      if (!onLimit || !isSpineError(error, 'invalid_input')) throw error
      onLimit()
      return out.bytes()
    }
    if (compression === 17480 && out.length - before > MAX_RECORD) throw new SpineError('malformed_container', 'the text of this Kindle file is larger than its records can hold')
  }
  return out.bytes()
}
