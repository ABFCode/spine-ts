// The indexes of a Kindle file: tables whose rows hold numbered fields, such as
// the contents list, or how the pages of a KF8 book are put together.
import { ascii, NONE, u16, u32, type PalmDatabase } from './palm'

export interface IndexEntry {
  label: Uint8Array
  /** The numbers of each field. */
  tags: Map<number, number[]>
}
export interface KindleIndex {
  entries: IndexEntry[]
  /** A text the entries refer to by its place. */
  string(place: number): Uint8Array | undefined
}

interface Field {
  tag: number
  /** Numbers in one value. */
  size: number
  mask: number
  isEnd: boolean
}

/** Seven bits a byte; the highest bit marks the last. */
function readNumber(r: Uint8Array, at: number): [value: number, next: number] {
  let value = 0
  for (let i = at; i < r.length && i < at + 5; i++) {
    value = value * 128 + (r[i] & 0x7f)
    if ((r[i] & 0x80) !== 0) return [value, i + 1]
  }
  return [value, Math.min(r.length, at + 5)]
}

const bitsIn = (mask: number): number => {
  let count = 0
  for (let m = mask; m !== 0; m >>= 1) count += m & 1
  return count
}

/** Far above any real book: the largest index has an entry for each piece of the text. */
const MAX_ENTRIES = 500_000
const MAX_FIELDS = 64
const MAX_NUMBERS = 4096
/** All texts that entries refer to, in bytes: many may share the place of a long one. */
const MAX_STRINGS = 16 * 1024 * 1024

export function readIndex(db: PalmDatabase, at: number): KindleIndex | undefined {
  if (at >= NONE) return undefined
  const head = db.record(at)
  if (ascii(head, 0, 4) !== 'INDX') return undefined
  const tagx = u32(head, 4)
  if (ascii(head, tagx, tagx + 4) !== 'TAGX') return undefined
  const fields: Field[] = []
  const controlBytes = Math.max(1, u32(head, tagx + 8))
  for (let i = tagx + 12; i + 4 <= Math.min(tagx + u32(head, tagx + 4), head.length) && fields.length < MAX_FIELDS; i += 4) {
    fields.push({ tag: head[i], size: head[i + 1], mask: head[i + 2], isEnd: head[i + 3] === 1 })
  }

  const records = u32(head, 24)
  const strings = u32(head, 52)
  const entries: IndexEntry[] = []
  for (let k = 1; k <= records && at + k < db.count && entries.length < MAX_ENTRIES; k++) {
    const r = db.record(at + k)
    const list = u32(r, 20)
    if (ascii(r, 0, 4) !== 'INDX' || ascii(r, list, list + 4) !== 'IDXT') continue
    const count = Math.min(u32(r, 24), (r.length - list - 4) >> 1)
    let last = 0 // entries follow each other
    for (let i = 0; i < count && entries.length < MAX_ENTRIES; i++) {
      const start = u16(r, list + 4 + i * 2)
      const end = i + 1 < count ? u16(r, list + 6 + i * 2) : list
      if (start < last || start >= end || end > r.length) continue
      entries.push(readEntry(r.subarray(start, end), fields, controlBytes))
      last = end
    }
  }
  let left = MAX_STRINGS
  return {
    entries,
    string(place) {
      const r = db.record(at + records + 1 + Math.floor(place / 0x10000))
      if (strings !== NONE && Math.floor(place / 0x10000) >= strings) return undefined
      const [length, from] = readNumber(r, place % 0x10000)
      if (from + length > r.length || length > left) return undefined
      left -= length
      return r.subarray(from, from + length)
    },
  }
}

function readEntry(r: Uint8Array, fields: readonly Field[], controlBytes: number): IndexEntry {
  const labelEnd = 1 + r[0]
  const tags = new Map<number, number[]>()
  let control = labelEnd
  let at = labelEnd + controlBytes
  // first how much there is of each field, then the numbers themselves
  const parts: { field: Field; count?: number; bytes?: number }[] = []
  for (const field of fields) {
    if (field.isEnd) {
      control++
      continue
    }
    let value = (r[control] ?? 0) & field.mask
    if (value === 0) continue
    if (value === field.mask && bitsIn(field.mask) > 1) {
      const [bytes, next] = readNumber(r, at)
      parts.push({ field, bytes })
      at = next
      continue
    }
    for (let mask = field.mask; (mask & 1) === 0; mask >>= 1) value >>= 1
    parts.push({ field, count: value })
  }
  for (const { field, count, bytes } of parts) {
    const numbers = tags.get(field.tag) ?? []
    const end = bytes === undefined ? r.length : Math.min(r.length, at + bytes)
    const wanted = count === undefined ? MAX_NUMBERS : count * field.size
    while (at < end && numbers.length < wanted) {
      const [value, next] = readNumber(r, at)
      numbers.push(value)
      at = next
    }
    tags.set(field.tag, numbers)
  }
  return { label: r.subarray(1, Math.min(labelEnd, r.length)), tags }
}
