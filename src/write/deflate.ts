// Packs files for a zip (DEFLATE, RFC 1951), in about half the time of a general library:
// books are many small texts, so memory is kept between them, and matches start at four
// letters. The same input always gives the same output, whatever was packed before.

const WINDOW = 32768
const MASK = WINDOW - 1
const HASH_SHIFT = 32 - 14
const MAX_MATCH = 258
/** A block has codes of its own, for this many letters and matches at most. */
const MAX_TOKENS = 32768
const END_OF_BLOCK = 256
/** The most memory for a result that waits for the next file. */
const KEPT = 1024 * 1024

/** By level: how many earlier places to try, from which length to try fewer, up to which
 *  to look one letter further, and which is good enough. */
const EFFORT: readonly (readonly [chain: number, good: number, lazy: number, nice: number])[] = [
  [0, 0, 0, 0], [2, 8, 1, 16], [4, 8, 1, 32], [4, 8, 8, 32], [4, 8, 16, 32], [6, 8, 16, 48], [8, 8, 16, 64], [16, 8, 32, 128], [48, 16, 64, 258], [128, 32, 258, 258],
]

/** The codes for lengths and distances: where each begins, and how many more bits say
 *  how far beyond. */
function ranges(first: number, count: number, extraOf: (code: number) => number): { base: Int32Array; extra: Uint8Array } {
  const extra = Uint8Array.from({ length: count }, (_, code) => extraOf(code))
  const base = new Int32Array(count)
  for (let code = 0, at = first; code < count; at += 1 << extra[code++]) base[code] = at
  return { base, extra }
}
const LENGTHS = ranges(3, 29, (code) => (code < 8 || code === 28 ? 0 : (code >> 2) - 1))
LENGTHS.base[28] = MAX_MATCH // it has a code of its own
const DISTANCES = ranges(1, 30, (code) => (code < 4 ? 0 : (code >> 1) - 1))
const codeIn = ({ base }: { base: Int32Array }, value: number): number => {
  let code = base.length - 1
  while (base[code] > value) code--
  return code
}
const LENGTH_CODE = Uint8Array.from({ length: MAX_MATCH + 1 }, (_, length) => (length < 3 ? 0 : codeIn(LENGTHS, length)))
/** Up to 256 one by one, above by 128. */
const DISTANCE_CODE = Uint8Array.from({ length: 512 }, (_, i) => codeIn(DISTANCES, i < 256 ? i + 1 : ((i - 256) << 7) + 1))
const distanceCode = (distance: number): number => DISTANCE_CODE[distance <= 256 ? distance - 1 : 256 + ((distance - 1) >> 7)]
const REVERSED = Uint8Array.from({ length: 256 }, (_, byte) => parseInt(byte.toString(2).padStart(8, '0').split('').reverse().join(''), 2))
/** In this order the lengths of the codes for code lengths are written. */
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
const RUN_BITS = [2, 3, 7] // of 16, 17 and 18

/** A Huffman code for a block. */
export class Code {
  readonly frequency: Int32Array
  readonly lengths: Uint8Array
  readonly codes: Uint16Array
  constructor(readonly size: number, private max: number) {
    this.frequency = new Int32Array(size)
    this.lengths = new Uint8Array(size)
    this.codes = new Uint16Array(size)
  }

  /** Short codes for what is frequent. */
  build(): void {
    const { size, max, frequency, lengths, codes } = this
    lengths.fill(0)
    const used: number[] = []
    for (let symbol = 0; symbol < size; symbol++) if (frequency[symbol] > 0) used.push(frequency[symbol] * 512 + symbol)
    const count = new Int32Array(max + 1) // of codes, by length
    if (used.length < 2) count[1] = used.length
    else {
      used.sort((a, b) => a - b)
      // join the two rarest until one is left
      const total = used.length
      const weight = used.map((key) => Math.floor(key / 512))
      const parent: number[] = []
      for (let leaf = 0, node = total; weight.length < 2 * total - 1; ) {
        let sum = 0
        for (let k = 0; k < 2; k++) {
          const next = leaf < total && (node >= weight.length || weight[leaf] <= weight[node]) ? leaf++ : node++
          sum += weight[next]
          parent[next] = weight.length
        }
        weight.push(sum)
      }
      const depth: number[] = []
      depth[weight.length - 1] = 0
      for (let i = weight.length - 2; i >= 0; i--) {
        depth[i] = depth[parent[i]] + 1
        if (i < total) count[Math.min(depth[i], max)]++
      }
      // cut at the longest length allowed, others have to give way
      let room = -(2 ** max)
      for (let length = 1; length <= max; length++) room += count[length] * 2 ** (max - length)
      for (; room > 0; room--) {
        let length = max - 1
        while (count[length] === 0) length--
        count[length]--
        count[length + 1] += 2
        count[max]--
      }
    }
    for (let length = max, i = 0; length > 0; length--) for (let k = count[length]; k > 0; k--) lengths[used[i++] % 512] = length

    const next = new Int32Array(max + 2)
    for (let length = 1; length <= max; length++) next[length + 1] = (next[length] + count[length]) << 1
    for (let symbol = 0; symbol < size; symbol++) {
      const length = lengths[symbol]
      if (length === 0) continue
      const code = next[length]++
      codes[symbol] = ((REVERSED[code & 255] << 8) | REVERSED[code >> 8]) >>> (16 - length) // the first bit is the lowest
    }
  }

  /** The bits that all of it takes. */
  cost(extraOf: (symbol: number) => number): number {
    return this.lengths.reduce((sum, length, symbol) => sum + this.frequency[symbol] * (length + extraOf(symbol)), 0)
  }
}

export class Packer {
  /** The last place with these four letters, and for each place the one before it. Places
   *  count on from file to file, so that nothing has to be cleared. */
  private head = new Int32Array(1 << (32 - HASH_SHIFT))
  private previous = new Int32Array(WINDOW)
  private place = 1
  /** Letters, and matches as length and distance. */
  private tokens = new Int32Array(MAX_TOKENS + MAX_MATCH) // a block ends behind a match, and each letter may begin a longer one
  private letters = new Code(286, 15)
  private distances = new Code(30, 15)
  private lengthCode = new Code(19, 7)
  private out = new Uint8Array(65536)
  private at = 0
  private bits = 0
  private bitCount = 0

  pack(data: Uint8Array, level: number): Uint8Array {
    const size = data.length
    if (size === 0) return Uint8Array.of(3, 0)
    if (this.place + size > 0x7fff0000) {
      this.head.fill(0)
      this.place = 1
    }
    const room = size + (size >> 3) + 1024
    if (this.out.length < room) this.out = new Uint8Array(room)
    // an error may end a file early: nothing of it may count for the next
    this.letters.frequency.fill(0)
    this.distances.frequency.fill(0)
    this.at = this.bits = this.bitCount = 0

    const { head, previous, tokens, letters, distances } = this
    const [chain, good, lazy, nice] = EFFORT[level]
    const start = this.place
    this.place += size + WINDOW
    const lastWord = size - 4
    let count = 0 // of tokens
    let from = 0 // of the block
    let held = 0 // the length of a match that begins at the letter before
    let heldDistance = 0
    let word = (data[0] << 8) | (data[1] << 16) | (data[2] << 24) // the next four letters, but for the last
    // no functions in here: what they share would be slower to reach
    const [letterFrequency, distanceFrequency] = [letters.frequency, distances.frequency]

    for (let i = 0; i < size; ) {
      let length = 3 // to be beaten
      let distance = 0
      if (i <= lastWord) {
        word = (word >>> 8) | (data[i + 3] << 24)
        const hash = Math.imul(word, 0x9e3779b1) >>> HASH_SHIFT
        const here = start + i
        let place = head[hash]
        previous[here & MASK] = place
        head[hash] = here
        const floor = i > MASK ? here - MASK : start
        if (held < lazy && place >= floor) {
          const max = Math.min(MAX_MATCH, size - i)
          if (held > length) length = held
          let tries = held >= good ? chain >> 2 : chain
          const first = data[i]
          const second = data[i + 1]
          let end = data[i + length]
          let beforeEnd = data[i + length - 1]
          do {
            const other = place - start
            // most of them fail where the best so far ends
            if (data[other + length] === end && data[other + length - 1] === beforeEnd && data[other] === first && data[other + 1] === second) {
              let same = 2
              while (same < max && data[other + same] === data[i + same]) same++
              if (same > length) {
                length = same
                distance = i - other
                if (same >= nice || same === max) break
                end = data[i + same]
                beforeEnd = data[i + same - 1]
              }
            }
            place = previous[place & MASK]
          } while (place >= floor && --tries > 0)
        }
      }
      if (held > 0 && distance === 0) {
        // nothing longer begins here: the match goes in, and its places can be found
        tokens[count++] = (held << 16) | heldDistance
        letterFrequency[257 + LENGTH_CODE[held]]++
        distanceFrequency[distanceCode(heldDistance)]++
        const end = i - 1 + held
        for (let k = i + 1, last = Math.min(end, lastWord + 1); k < last; k++) {
          word = (word >>> 8) | (data[k + 3] << 24)
          const hash = Math.imul(word, 0x9e3779b1) >>> HASH_SHIFT
          previous[(start + k) & MASK] = head[hash]
          head[hash] = start + k
        }
        i = end
        held = 0
      } else {
        // one letter goes in: this one, or that before a longer match
        if (held > 0 || distance === 0) {
          const letter = data[held > 0 ? i - 1 : i]
          tokens[count++] = letter
          letterFrequency[letter]++
        }
        held = distance > 0 ? length : 0
        heldDistance = distance
        i++
      }
      if (count >= MAX_TOKENS && held === 0 && i < size) {
        this.writeBlock(data.subarray(from, i), count, false)
        from = i
        count = 0
      }
    }
    // no match is held here: each is longer than one letter, so another letter followed
    this.writeBlock(data.subarray(from), count, true)
    this.endByte()
    const packed = this.out.slice(0, this.at)
    if (this.out.length > KEPT) this.out = new Uint8Array(65536)
    return packed
  }

  /** Writes `data`, the text of the first `count` tokens, and forgets them. */
  private writeBlock(data: Uint8Array, count: number, isLast: boolean): void {
    const { letters, distances, lengthCode } = this
    letters.frequency[END_OF_BLOCK] = 1
    letters.build()
    distances.build()
    const letterCount = Math.max(257, lastUsed(letters.lengths) + 1)
    const distanceCount = Math.max(1, lastUsed(distances.lengths) + 1)

    // the codes are told by their lengths, which have a code themselves
    const runs = runsOf([...letters.lengths.subarray(0, letterCount), ...distances.lengths.subarray(0, distanceCount)])
    lengthCode.frequency.fill(0)
    for (const { symbol } of runs) lengthCode.frequency[symbol]++
    lengthCode.build()
    let orderCount = ORDER.length
    while (orderCount > 4 && lengthCode.lengths[ORDER[orderCount - 1]] === 0) orderCount--

    const cost =
      17 + orderCount * 3 + lengthCode.cost((symbol) => RUN_BITS[symbol - 16] ?? 0) +
      letters.cost((symbol) => LENGTHS.extra[symbol - 257] ?? 0) + distances.cost((symbol) => DISTANCES.extra[symbol])
    if (cost > (data.length + 5) * 8) this.store(data, isLast)
    else {
      this.put(isLast ? 5 : 4, 3)
      this.put(letterCount - 257, 5)
      this.put(distanceCount - 1, 5)
      this.put(orderCount - 4, 4)
      for (let i = 0; i < orderCount; i++) this.put(lengthCode.lengths[ORDER[i]], 3)
      for (const { symbol, extra } of runs) {
        this.put(lengthCode.codes[symbol], lengthCode.lengths[symbol])
        if (symbol > 15) this.put(extra, RUN_BITS[symbol - 16])
      }
      this.writeTokens(count)
      this.put(letters.codes[END_OF_BLOCK], letters.lengths[END_OF_BLOCK])
    }
    letters.frequency.fill(0)
    distances.frequency.fill(0)
  }

  /** For what does not get smaller. */
  private store(data: Uint8Array, isLast: boolean): void {
    for (let from = 0; from < data.length; from += 65535) {
      const piece = data.subarray(from, from + 65535)
      this.put(isLast && from + piece.length === data.length ? 1 : 0, 3)
      this.endByte()
      for (const half of [piece.length, ~piece.length]) {
        this.out[this.at++] = half
        this.out[this.at++] = half >> 8
      }
      this.out.set(piece, this.at)
      this.at += piece.length
    }
  }

  /** `put`, written out each time: this is nearly all of the file. */
  private writeTokens(count: number): void {
    const { out, tokens } = this
    const [letterCodes, letterLengths] = [this.letters.codes, this.letters.lengths]
    const [distanceCodes, distanceLengths] = [this.distances.codes, this.distances.lengths]
    let { at, bits, bitCount } = this
    for (let i = 0; i < count; i++) {
      const token = tokens[i]
      if (token < 256) {
        bits |= letterCodes[token] << bitCount
        bitCount += letterLengths[token]
        if (bitCount >= 16) {
          out[at++] = bits
          out[at++] = bits >> 8
          bits >>>= 16
          bitCount -= 16
        }
        continue
      }
      const length = token >>> 16
      const code = LENGTH_CODE[length]
      bits |= letterCodes[257 + code] << bitCount
      bitCount += letterLengths[257 + code]
      if (bitCount >= 16) {
        out[at++] = bits
        out[at++] = bits >> 8
        bits >>>= 16
        bitCount -= 16
      }
      bits |= (length - LENGTHS.base[code]) << bitCount
      bitCount += LENGTHS.extra[code]
      if (bitCount >= 16) {
        out[at++] = bits
        out[at++] = bits >> 8
        bits >>>= 16
        bitCount -= 16
      }
      const distance = token & 65535
      const far = distanceCode(distance)
      bits |= distanceCodes[far] << bitCount
      bitCount += distanceLengths[far]
      if (bitCount >= 16) {
        out[at++] = bits
        out[at++] = bits >> 8
        bits >>>= 16
        bitCount -= 16
      }
      bits |= (distance - DISTANCES.base[far]) << bitCount
      bitCount += DISTANCES.extra[far]
      if (bitCount >= 16) {
        out[at++] = bits
        out[at++] = bits >> 8
        bits >>>= 16
        bitCount -= 16
      }
    }
    this.at = at
    this.bits = bits
    this.bitCount = bitCount
  }

  private put(value: number, length: number): void {
    this.bits |= value << this.bitCount
    this.bitCount += length
    if (this.bitCount < 16) return
    this.out[this.at++] = this.bits
    this.out[this.at++] = this.bits >> 8
    this.bits >>>= 16
    this.bitCount -= 16
  }

  /** What follows begins with a byte of its own. */
  private endByte(): void {
    for (; this.bitCount > 0; this.bitCount -= 8) {
      this.out[this.at++] = this.bits
      this.bits >>>= 8
    }
    this.bits = this.bitCount = 0
  }
}

function lastUsed(lengths: Uint8Array): number {
  let i = lengths.length - 1
  while (i > 0 && lengths[i] === 0) i--
  return i
}

/** Runs of equal lengths are written as 16 (the last again), 17 or 18 (zeros). */
function runsOf(lengths: readonly number[]): { symbol: number; extra: number }[] {
  const runs: { symbol: number; extra: number }[] = []
  for (let i = 0; i < lengths.length; ) {
    const length = lengths[i]
    let left = 1
    while (lengths[i + left] === length) left++
    i += left
    if (length > 0) {
      runs.push({ symbol: length, extra: 0 })
      left--
    }
    const [symbol, most, least] = length > 0 ? [16, 6, 3] : left > 10 ? [18, 138, 11] : [17, 10, 3]
    for (; left >= least; left -= Math.min(left, most)) runs.push({ symbol, extra: Math.min(left, most) - least })
    for (; left > 0; left--) runs.push({ symbol: length, extra: 0 })
  }
  return runs
}

let packer: Packer | undefined
/** `level`: 1 (fast) to 9 (small). */
export function deflate(data: Uint8Array, level = 6): Uint8Array {
  packer ??= new Packer()
  return packer.pack(data, level)
}
