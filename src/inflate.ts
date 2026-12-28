// Unpacks the files of a zip (DEFLATE, RFC 1951), where the runtime has no unpacker of
// its own that answers at once, as in browsers; and wherever a file may be damaged or made to
// do harm, since this one stops at the limit, not after it.

const MAX_BITS = 15
/** Codes up to this long are found with one look, longer ones with two. */
const ROOT = 10

/** What a code means, in one number: the bits it takes (4), how many more bits belong to
 *  it (4), what kind it is (2), and its letter, length, distance, or second table (22). */
const [LETTER, COPY, END, SECOND] = [0, 1, 2, 3]
const entryOf = (value: number, kind: number, extra: number): number => (value << 10) | (kind << 8) | (extra << 4)

function meanings(first: number, count: number, extraOf: (code: number) => number): number[] {
  const list: number[] = []
  for (let code = 0, value = first; code < count; value += 1 << extraOf(code++)) list.push(entryOf(value, COPY, extraOf(code)))
  return list
}
const LENGTHS = [...meanings(3, 28, (code) => (code < 8 ? 0 : (code >> 2) - 1)), entryOf(258, COPY, 0)]
const DISTANCES = meanings(1, 30, (code) => (code < 4 ? 0 : (code >> 1) - 1))
/** Of letters, the end of a block, and lengths. */
const SYMBOLS = Int32Array.from([...Array.from({ length: 256 }, (_, letter) => entryOf(letter, LETTER, 0)), entryOf(0, END, 0), ...LENGTHS])
const FAR = Int32Array.from(DISTANCES)
const PLAIN = Int32Array.from({ length: 19 }, (_, symbol) => entryOf(symbol, LETTER, 0))
/** In this order the lengths of the codes for code lengths are written. */
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]

class Damaged extends Error {}
const fail = (): never => {
  throw new Damaged('damaged')
}

/** A table to look up codes by the next bits. 0 stands for bits that are no code. */
class Table {
  readonly entries: Int32Array
  private count = new Uint16Array(MAX_BITS + 1)
  private next = new Uint16Array(MAX_BITS + 2)
  constructor(private symbols: Int32Array, readonly root: number, room: number) {
    this.entries = new Int32Array(room)
  }

  /** False if some rows of bits would be no code, which zlib refuses, though it need not do harm. */
  build(lengths: Uint8Array, from: number, size: number): boolean {
    const { entries, symbols, root, count, next } = this
    count.fill(0)
    for (let i = 0; i < size; i++) count[lengths[from + i]]++
    count[0] = 0
    let room = 1
    for (let length = 1; length <= MAX_BITS; length++) {
      room = room * 2 - count[length]
      if (room < 0) fail() // more codes than there can be
      next[length + 1] = (next[length] + count[length]) << 1
    }
    entries.fill(0, 0, 1 << root)
    let free = 1 << root // where the next second table goes
    for (let i = 0; i < size; i++) {
      const length = lengths[from + i]
      if (length === 0) continue
      if (i >= symbols.length) continue // reserved: an error only where it is used
      let code = next[length]++
      let reversed = 0
      for (let bit = 0; bit < length; bit++, code >>= 1) reversed = (reversed << 1) | (code & 1)
      if (length <= root) for (let at = reversed; at < 1 << root; at += 1 << length) entries[at] = symbols[i] | length
      else {
        const first = reversed & ((1 << root) - 1)
        if (entries[first] === 0) {
          entries[first] = entryOf(free, SECOND, 0) | root
          entries.fill(0, free, (free += 1 << (MAX_BITS - root)))
        }
        const second = entries[first] >> 10
        for (let at = reversed >> root; at < 1 << (MAX_BITS - root); at += 1 << (length - root)) entries[second + at] = symbols[i] | (length - root)
      }
    }
    next.fill(0)
    return room === 0
  }
  /** Has it no code, or one of a single bit? Then it cannot be without gaps. */
  get isTiny(): boolean {
    return this.count.every((count, length) => count === 0 || (length === 1 && count === 1))
  }
}

/** What a block needs; made once, and used by all. */
interface Tools {
  letters: Table
  distances: Table
  lengths: Table
  /** Those of blocks that have no codes of their own. */
  usualLetters: Table
  usualDistances: Table
}
let tools: Tools | undefined
function toolsOf(): Tools {
  if (tools) return tools
  const table = (symbols: Int32Array, root = ROOT) => new Table(symbols, root, (1 << root) + symbols.length * (1 << (MAX_BITS - root)))
  tools = { letters: table(SYMBOLS), distances: table(FAR), lengths: new Table(PLAIN, 7, 1 << 7), usualLetters: table(SYMBOLS), usualDistances: table(FAR) }
  tools.usualLetters.build(Uint8Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)), 0, 288)
  tools.usualDistances.build(new Uint8Array(32).fill(5), 0, 32)
  return tools
}

class Unpacker {
  private at = 0
  private hold = 0
  private have = 0
  private out: Uint8Array<ArrayBuffer>
  private written = 0
  /** Does it keep to all rules, also those that only strict readers know? */
  private isStrict = true
  constructor(private data: Uint8Array, private limit: number, size: number) {
    this.out = new Uint8Array(Math.min(limit, size))
  }

  run(): Uint8Array<ArrayBuffer> {
    const { letters, distances, usualLetters, usualDistances } = toolsOf()
    for (let isLast = false; !isLast; ) {
      isLast = this.take(1) === 1
      const kind = this.take(2)
      if (kind === 0) this.copyStored()
      else if (kind === 1) this.readBlock(usualLetters, usualDistances)
      else if (kind === 2) {
        this.readCodes()
        this.readBlock(letters, distances)
      } else fail()
    }
    return this.written === this.out.length ? this.out : this.out.slice(0, this.written)
  }
  get isWell(): boolean {
    return this.isStrict && this.at === this.data.length
  }

  private take(count: number): number {
    while (this.have < count) {
      if (this.at >= this.data.length) fail()
      this.hold |= this.data[this.at++] << this.have
      this.have += 8
    }
    const value = this.hold & ((1 << count) - 1)
    this.hold >>>= count
    this.have -= count
    return value
  }

  /** Room for so many more bytes. */
  private grow(count: number): void {
    const needed = this.written + count
    if (needed > this.limit) fail()
    if (needed <= this.out.length) return
    const larger = new Uint8Array(Math.min(this.limit, Math.max(needed, this.out.length * 2, 1024)))
    larger.set(this.out.subarray(0, this.written))
    this.out = larger
  }

  private copyStored(): void {
    this.hold = this.have = 0 // the rest of the byte; no more is ever held here
    const { data } = this
    const size = data[this.at] | (data[this.at + 1] << 8)
    const check = data[this.at + 2] | (data[this.at + 3] << 8)
    this.at += 4
    if (this.at + size > data.length || (size ^ check) !== 0xffff) fail()
    this.grow(size)
    this.out.set(data.subarray(this.at, this.at + size), this.written)
    this.at += size
    this.written += size
  }

  /** The codes of a block are told by their lengths, which have a code themselves. */
  private readCodes(): void {
    const { letters, distances, lengths: table } = toolsOf()
    const letterCount = this.take(5) + 257
    const distanceCount = this.take(5) + 1
    const own = new Uint8Array(19)
    for (let i = 0, count = this.take(4) + 4; i < count; i++) own[ORDER[i]] = this.take(3)
    if (!table.build(own, 0, 19) || letterCount > 286 || distanceCount > 30) this.isStrict = false
    const lengths = new Uint8Array(letterCount + distanceCount)
    for (let i = 0; i < lengths.length; ) {
      while (this.have < 7 && this.at < this.data.length) {
        this.hold |= this.data[this.at++] << this.have
        this.have += 8
      }
      const entry = table.entries[this.hold & 127]
      if (entry === 0 || (entry & 15) > this.have) fail()
      this.take(entry & 15)
      const symbol = entry >> 10
      if (symbol < 16) {
        lengths[i++] = symbol
        continue
      }
      if (symbol === 16 && i === 0) fail()
      const value = symbol === 16 ? lengths[i - 1] : 0
      const run = symbol === 16 ? 3 + this.take(2) : symbol === 17 ? 3 + this.take(3) : 11 + this.take(7)
      if (i + run > lengths.length) fail()
      lengths.fill(value, i, (i += run))
    }
    if (!letters.build(lengths, 0, letterCount) && !letters.isTiny) this.isStrict = false
    if (!distances.build(lengths, letterCount, distanceCount) && !distances.isTiny) this.isStrict = false
  }

  /** `take`, written out each time: this is nearly all of the work. */
  private readBlock({ entries: letters }: Table, { entries: distances }: Table): void {
    const { data } = this
    const size = data.length
    const mask = (1 << ROOT) - 1
    let { at, hold, have, out, written } = this
    let room = out.length
    for (;;) {
      // at least 16 bits: a code has 15 at most. Behind the end stand zeros, but not for long:
      // they may be a letter, again and again.
      if (have < 16) {
        if (at > size + 4) fail()
        hold |= ((at < size ? data[at] : 0) | (at + 1 < size ? data[at + 1] << 8 : 0)) << have
        at += 2
        have += 16
      }
      let entry = letters[hold & mask]
      if ((entry & 0x300) === SECOND << 8) {
        hold >>>= ROOT
        have -= ROOT
        entry = letters[(entry >> 10) + (hold & 31)]
      }
      if (entry === 0) fail()
      hold >>>= entry & 15
      have -= entry & 15
      const kind = entry & 0x300
      if (kind === LETTER << 8) {
        if (written === room) {
          this.written = written
          this.grow(1)
          out = this.out
          room = out.length
        }
        out[written++] = entry >> 10
        continue
      }
      if (kind === END << 8) break
      if (have < 16) {
        hold |= ((at < size ? data[at] : 0) | (at + 1 < size ? data[at + 1] << 8 : 0)) << have
        at += 2
        have += 16
      }
      let extra = (entry >> 4) & 15
      const length = (entry >> 10) + (hold & ((1 << extra) - 1))
      hold >>>= extra
      have -= extra
      if (have < 16) {
        hold |= ((at < size ? data[at] : 0) | (at + 1 < size ? data[at + 1] << 8 : 0)) << have
        at += 2
        have += 16
      }
      entry = distances[hold & mask]
      if ((entry & 0x300) === SECOND << 8) {
        hold >>>= ROOT
        have -= ROOT
        entry = distances[(entry >> 10) + (hold & 31)]
      }
      if (entry === 0) fail()
      hold >>>= entry & 15
      have -= entry & 15
      if (have < 16) {
        hold |= ((at < size ? data[at] : 0) | (at + 1 < size ? data[at + 1] << 8 : 0)) << have
        at += 2
        have += 16
      }
      extra = (entry >> 4) & 15
      const distance = (entry >> 10) + (hold & ((1 << extra) - 1))
      hold >>>= extra
      have -= extra
      if (distance > written || at > size + 4) fail() // here too: matches may find enough bits each time
      if (written + length > room) {
        this.written = written
        this.grow(length)
        out = this.out
        room = out.length
      }
      for (let from = written - distance, end = written + length; written < end; ) out[written++] = out[from++]
    }
    // whole bytes that were not used go back
    at -= have >> 3
    if (at > size) fail()
    this.at = at
    this.have = have & 7
    this.hold = hold & ((1 << this.have) - 1)
    this.written = written
  }
}

/** The file, or undefined if it is damaged or larger than `limit`. `size`: what it is
 *  said to be, which makes it quicker if true. */
export function inflate(data: Uint8Array, limit: number, size = data.length * 4): Uint8Array<ArrayBuffer> | undefined {
  return unpack(new Unpacker(data, limit, size))
}

/** Is `packed` these bytes, in a form that every reader takes, and nothing behind them? */
export function isPackedFrom(packed: Uint8Array, bytes: Uint8Array): boolean {
  const unpacker = new Unpacker(packed, bytes.length, bytes.length)
  const own = unpack(unpacker)
  return own !== undefined && unpacker.isWell && isSame(own, bytes)
}

export function isSame(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  return i === a.length
}

function unpack(unpacker: Unpacker): Uint8Array<ArrayBuffer> | undefined {
  try {
    return unpacker.run()
  } catch (e) {
    if (e instanceof Damaged) return undefined
    throw e
  }
}
