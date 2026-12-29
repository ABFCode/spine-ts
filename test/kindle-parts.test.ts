// The parts of the Kindle reader on their own, against small encoders written for
// these tests: what whole files made by one tool do not show.
import { describe, expect, it } from 'vitest'
import { isSpineError } from './engine'
import { ByteSink, HuffmanReader, readText, unpackPalmDoc } from '../src/read/kindle/compression'
import type { KindleHeader } from '../src/read/kindle/header'
import { readIndex } from '../src/read/kindle/indx'
import { headingOf } from '../src/read/kindle/kindleToSpec'
import type { PalmDatabase } from '../src/read/kindle/palm'
import { be, bytesOf } from './kindle-file'

const text = (bytes: Uint8Array | undefined) => bytes && String.fromCharCode(...bytes)
const database = (...records: Uint8Array[]) => ({ count: records.length, record: (i: number) => records[i] ?? new Uint8Array() }) as unknown as PalmDatabase
const messageOf = (run: () => unknown): string => {
  try {
    run()
  } catch (e) {
    if (isSpineError(e)) return e.message
    throw e
  }
  return ''
}

describe('Huffman codes', () => {
  /** A table with a code of each length for the phrases in turn, longest last. */
  function tableOf(phrases: { text: string; length: number }[]) {
    const codes: { code: number; length: number }[] = []
    let code = 0
    let length = 0
    const [min, max] = [new Array<number>(33).fill(0), new Array<number>(33).fill(0)]
    phrases.forEach((phrase, i) => {
      code = i === 0 ? 2 ** phrase.length - 1 : code * 2 ** (phrase.length - length) - 1
      length = phrase.length
      codes.push({ code, length })
    })
    for (let n = 1; n <= 32; n++) {
      const last = codes.filter((c) => c.length <= n).length - 1
      min[n] = last === -1 ? 2 ** n : codes[last].code * 2 ** (n - codes[last].length)
      const own = codes.findIndex((c) => c.length === n)
      max[n] = own === -1 ? 0 : codes[own].code + own // counts on from the shorter codes
    }
    const short = Array.from({ length: 256 }, (_, byte) => {
      const c = codes.find(({ code, length }) => length <= 8 && byte >> (8 - length) === code)
      return be(c ? max[c.length] * 256 + 0x80 + c.length : 9)
    }).flat()
    const limits = Array.from({ length: 32 }, (_, i) => [...be(min[i + 1]), ...be(max[i + 1])]).flat()
    const huff = bytesOf('HUFF', be(24), be(24), be(24 + 1024), new Uint8Array(8), short, limits)
    // in two dictionaries, as large books have them
    const dictionary = (part: typeof phrases, bits: number) => {
      const data: number[] = []
      const offsets = part.map(({ text }) => {
        data.push(...be(text.length | 0x8000, 2), ...bytesOf(text))
        return part.length * 2 + data.length - text.length - 2
      })
      return bytesOf('CDIC', be(16), be(phrases.length), be(bits), offsets.flatMap((offset) => be(offset, 2)), data)
    }
    const bits = Math.ceil(Math.log2(phrases.length)) - 1
    const records = [huff, dictionary(phrases.slice(0, 2 ** bits), bits), dictionary(phrases.slice(2 ** bits), bits)]
    const pack = (numbers: number[]) => {
      const all = numbers.map((n) => codes[n].code.toString(2).padStart(codes[n].length, '0')).join('')
      return Uint8Array.from(all.padEnd(Math.ceil(all.length / 8) * 8, '0').match(/.{8}/g)!, (byte) => parseInt(byte, 2))
    }
    return { records, pack }
  }
  const lengths = [2, 3, 3, 4, 5, 6, 7, 8, 8, 9, 10, 10, 11, 12, 13, 14, 15, 16, 17, 18, 24, 27, 29, 30]
  const phrases = lengths.map((length, i) => ({ length, text: `${String.fromCharCode(97 + i)}${'-'.repeat(i % 3)}` }))
  const { records, pack } = tableOf(phrases)
  const unpack = (record: Uint8Array) => {
    const out = new ByteSink(1e6)
    new HuffmanReader(records).unpack(record, out)
    return text(out.bytes())
  }

  it('of every length, one after the other at any bit', () => {
    let seed = 7
    for (let round = 0; round < 50; round++) {
      const numbers = Array.from({ length: 40 }, () => (seed = (seed * 48271) % 2147483647) % phrases.length)
      // what fills the last byte may say one more short phrase, but never less
      expect(unpack(pack(numbers))).toMatch(new RegExp(`^${numbers.map((n) => phrases[n].text).join('')}`))
    }
  })

  it('of a file without a table are refused', () => {
    expect(messageOf(() => new HuffmanReader([]))).toContain('Huffman table')
    expect(messageOf(() => new HuffmanReader(records.slice(1)))).toContain('Huffman table')
  })
})

describe('PalmDOC', () => {
  const unpack = (record: Uint8Array, before = '') => {
    const out = new ByteSink(1e6, 4)
    out.append(bytesOf(before))
    unpackPalmDoc(record, out)
    return text(out.bytes())!.slice(before.length)
  }
  const repeat = (distance: number, length: number) => be(0x8000 | (distance << 3) | (length - 3), 2)

  it('repeats what is there, also while it is written', () => {
    expect(unpack(bytesOf('ab', repeat(2, 7), '.'))).toBe('ababababa.')
    expect(unpack(bytesOf('abcdef', repeat(6, 3), repeat(1, 10)))).toBe('abcdefabccccccccccc')
  })

  it('reads runs of bytes, zeros, and letters with a space before them', () => {
    expect(unpack(bytesOf([3, 0xe2, 0x80, 0x94, 0, 0x7f, 0xc0 | 0x21, 9]))).toBe('\xe2\x80\x94\0\x7f a\t')
  })

  it('has room for what little says much', () => {
    expect(unpack(bytesOf('a', ...Array.from({ length: 500 }, () => repeat(1, 10))))).toBe('a'.repeat(5001))
    expect(unpack(bytesOf(...Array.from({ length: 500 }, () => [0xe1])))).toBe(' a'.repeat(500))
  })

  it('takes nothing from the record before', () => {
    expect(unpack(bytesOf('ab', repeat(5, 3), 'c'), 'before')).toBe('abc')
    expect(unpack(bytesOf('ab', repeat(0, 3), 'c'))).toBe('abc')
  })
})

describe('text records', () => {
  const header = (fields: Partial<KindleHeader>) => ({ base: 0, compression: 1, textRecords: 9, trailing: 0, huffRecord: 0, huffCount: 0, ...fields }) as KindleHeader

  it('end before what is appended to them', () => {
    // two entries of 2 and 130 bytes, whose lengths stand at their ends, then a cut character
    const extra = [...new Array<number>(128).fill(0x41), 0x81, 0x02]
    const record = bytesOf('text', [0xc3, 1], extra, [0x55, 0x82])
    expect(text(readText(database(new Uint8Array(), record), header({ trailing: 7 }), 100))).toBe('text')
    expect(text(readText(database(new Uint8Array(), bytesOf('text', [0])), header({ trailing: 1 }), 100))).toBe('text')
  })

  it('may be as long as the limit, and no longer', () => {
    const db = database(new Uint8Array(), bytesOf('12345'), bytesOf('67890'))
    expect(text(readText(db, header({}), 10))).toBe('1234567890')
    expect(messageOf(() => readText(db, header({}), 9))).toContain('limit of 9 bytes')
    expect(text(readText(db, header({ textRecords: 1 }), 10))).toBe('12345')
    expect(messageOf(() => readText(db, header({ compression: 3 }), 10))).toContain('unknown way (3)')
  })
})

describe('an index', () => {
  const number = (value: number): number[] => {
    const digits = [(value % 128) | 0x80]
    for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) digits.unshift(rest % 128)
    return digits
  }
  /** Fields as [tag, size, mask, isEnd]. */
  const headOf = (fields: number[][], records: number, strings: number, controlBytes = 1) =>
    bytesOf('INDX', be(56), new Uint8Array(16), be(records), new Uint8Array(24), be(strings), 'TAGX', be(12 + fields.length * 4), be(controlBytes), ...fields)
  const recordOf = (rows: number[][]) => {
    const places: number[] = []
    const data: number[] = []
    for (const row of rows) {
      places.push(56 + data.length)
      data.push(...row)
    }
    return bytesOf('INDX', new Uint8Array(16), be(56 + data.length), be(rows.length), new Uint8Array(28), data, 'IDXT', ...places.map((place) => be(place, 2)))
  }
  const row = (label: string, ...rest: number[][]) => [label.length, ...bytesOf(label), ...rest.flat()]
  const END = [0, 0, 0, 1]

  it('has rows in several records, and numbers of any size', () => {
    const fields = [[1, 1, 1, 0], [6, 2, 2, 0], END]
    const values = [0, 127, 128, 16383, 16384, 0x7fffffff]
    const rows = values.map((value, i) => row(`r${i}`, [3], number(value), number(i), number(value)))
    const index = readIndex(database(headOf(fields, 2, 0), recordOf(rows.slice(0, 4)), recordOf(rows.slice(4))), 0)!
    expect(index.entries.map(({ label }) => text(label))).toEqual(values.map((_, i) => `r${i}`))
    expect(index.entries.map(({ tags }) => [tags.get(1), tags.get(6)])).toEqual(values.map((value, i) => [[value], [i, value]]))
  })

  it('says how many values a field has, by a count or by their bytes', () => {
    // a mask of two bits counts to 2, and 3 there means that their length in bytes follows
    const fields = [[5, 1, 12, 0], [7, 1, 1, 0], END]
    const entries = readIndex(database(headOf(fields, 1, 0), recordOf([
      row('a', [0b0101], number(300), number(9)),
      row('b', [0b1001], number(300), number(301), number(9)),
      row('c', [0b1101], number(5), number(300), number(301), number(4), number(9)),
      row('d', [0b0000]),
    ])), 0)!.entries
    expect(entries.map(({ tags }) => [tags.get(5), tags.get(7)])).toEqual([[[300], [9]], [[300, 301], [9]], [[300, 301, 4], [9]], [undefined, undefined]])
  })

  it('may have more than one byte of marks', () => {
    const fields = [[1, 1, 1, 0], END, [2, 1, 1, 0], END]
    const entries = readIndex(database(headOf(fields, 1, 0, 2), recordOf([row('a', [1, 1], number(300), number(400)), row('b', [0, 1], number(500)), row('c', [1, 0], number(600))])), 0)!.entries
    expect(entries.map(({ tags }) => [tags.get(1), tags.get(2)])).toEqual([[[300], [400]], [undefined, [500]], [[600], undefined]])
  })

  it('has texts in records behind the rows, found by their place', () => {
    const strings = [bytesOf(number(5), 'first', number(200), 'x'.repeat(200)), bytesOf([0], number(6), 'second'), bytesOf(number(5), 'other')]
    const index = readIndex(database(headOf([[3, 1, 1, 0]], 1, 2), recordOf([row('a', [1], number(0))]), ...strings), 0)!
    expect([0, 6, 0x10001].map((place) => text(index.string(place)))).toEqual(['first', 'x'.repeat(200), 'second'])
    expect(index.string(0x20000)).toBeUndefined() // the record of something else
    expect(index.string(200)).toBeUndefined() // past the end
  })

  it('is missing where there is none, and leaves out rows that overlap or lead nowhere', () => {
    const head = headOf([[1, 1, 1, 0]], 1, 0)
    expect(readIndex(database(head), 0xffffffff)).toBeUndefined()
    expect(readIndex(database(bytesOf('TEXT')), 0)).toBeUndefined()
    expect(readIndex(database(bytesOf('INDX', be(8), 'NONE')), 0)).toBeUndefined()
    const record = recordOf([row('a', [1], number(1)), row('b', [1], number(2)), row('c', [1], number(3))])
    record.set(be(56, 2), record.length - 2) // "c" begins where "a" does
    expect(readIndex(database(head, record), 0)!.entries.map(({ label }) => text(label))).toEqual(['a'])
  })
})

describe('the heading of a page', () => {
  const page = (top: string) => `<html><body>${top}${'<p>It was a dark and stormy night.</p>'.repeat(20)}<h2>Below</h2></body></html>`

  it('is the first one with words', () => {
    expect(headingOf(page('<h1 class="a">The  <i>Storm</i></h1>'))).toBe('The Storm')
    expect(headingOf(page('<h1><img src="a.png"/></h1>'))).toBe('Below')
    expect(headingOf(page('<h1><img src="a.png"/></h1><h2>The Storm</h2>'))).toBe('The Storm')
    expect(headingOf(page('<h5>Small</h5>'))).toBe('Below')
    expect(headingOf(page(''))).toBe('Below')
  })

  it('is whole where its tags are not in order', () => {
    // what the page as a whole says, without the short way
    const whole = (top: string) => headingOf(`<h2></h2>${page(top)}`)
    for (const top of ['<h1>One<h2>Two</h2></h1>', '<h1>One</h2> Two</h1>', '<h1>One', '</h1><h1>One</h1>', '<h2>One <b>Two</h2> Three</b>', '<h1>One</h1 class="a"> Two', '<h1>One</h1', '<!-- <h1>No</h1> --><h1>One</h1>', '<p>a<h1>One</h1></p>']) {
      expect(headingOf(page(top)), top).toBe(whole(top))
    }
  })
})
