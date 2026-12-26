// Small Kindle files, built byte by byte, for what no program would write: old
// codings, damaged tables, and files made to do harm.

export const bytesOf = (...parts: (string | number[] | Uint8Array)[]): Uint8Array =>
  Uint8Array.from(parts.flatMap((part) => (typeof part === 'string' ? [...new TextEncoder().encode(part)] : [...part])))
export const be = (value: number, size: 1 | 2 | 4 = 4): number[] => Array.from({ length: size }, (_, i) => Math.floor(value / 256 ** (size - 1 - i)) % 256)

/** A Palm database of these records. `offsets` overrides where they are said to start. */
export function palmFile(records: Uint8Array[], options: { type?: string; offsets?: number[] } = {}): Uint8Array {
  const start = 78 + records.length * 8 + 2
  let at = start
  const table = records.flatMap((record, i) => {
    const entry = [...be(options.offsets?.[i] ?? at), ...be(i)]
    at += record.length
    return entry
  })
  const out = new Uint8Array(at)
  out.set(bytesOf('small_book', new Uint8Array(50), options.type ?? 'BOOKMOBI', new Uint8Array(8), be(records.length, 2), table))
  at = start
  for (const record of records) {
    out.set(record, at)
    at += record.length
  }
  return out
}

export interface HeaderFields {
  compression?: number
  encryption?: number
  textLength?: number
  textRecords?: number
  codepage?: number
  version?: number
  title?: string
  locale?: number
  trailing?: number
  firstImage?: number
  huff?: [record: number, count: number]
  ncx?: number
  /** Only of the newer format. */
  flows?: number
  fragments?: number
  skeletons?: number
  exth?: [type: number, value: string | number[] | Uint8Array][]
}

const NONE = 0xffffffff

export function headerRecord(fields: HeaderFields = {}): Uint8Array {
  const title = bytesOf(fields.title ?? 'A Small Book')
  const exth = (fields.exth ?? []).flatMap(([type, value]) => {
    const data = bytesOf(value)
    return [...be(type), ...be(data.length + 8), ...data]
  })
  const block = fields.exth ? [...bytesOf('EXTH'), ...be(exth.length + 12), ...be(fields.exth.length), ...exth] : []
  const r = new Uint8Array(280 + block.length + title.length)
  const put = (at: number, value: number, size: 2 | 4 = 4) => r.set(be(value, size), at)
  put(0, fields.compression ?? 1, 2)
  put(4, fields.textLength ?? 0)
  put(8, fields.textRecords ?? 1, 2)
  put(10, 4096, 2)
  put(12, fields.encryption ?? 0, 2)
  r.set(bytesOf('MOBI'), 16)
  put(20, 264)
  put(24, 2)
  put(28, fields.codepage ?? 65001)
  put(36, fields.version ?? 6)
  put(84, 280 + block.length)
  put(88, title.length)
  put(92, fields.locale ?? 9)
  put(108, fields.firstImage ?? NONE)
  put(112, fields.huff?.[0] ?? NONE)
  put(116, fields.huff?.[1] ?? 0)
  put(128, fields.exth ? 0x40 : 0)
  put(192, fields.flows ?? NONE)
  put(242, fields.trailing ?? 0, 2)
  put(244, fields.ncx ?? NONE)
  put(248, fields.fragments ?? NONE)
  put(252, fields.skeletons ?? NONE)
  put(260, NONE)
  r.set(block, 280)
  r.set(title, 280 + block.length)
  return r
}

/** An older book: its header, its text in one record or several, then other records. */
export function oldBook(text: string | Uint8Array | Uint8Array[], fields: HeaderFields = {}, others: Uint8Array[] = []): Uint8Array {
  const records = Array.isArray(text) ? text : [bytesOf(text)]
  return palmFile([headerRecord({ textRecords: records.length, ...fields }), ...records, ...others])
}

const number = (value: number): number[] => {
  const digits = [(value % 128) | 0x80]
  for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) digits.unshift(rest % 128)
  return digits
}

export interface Row {
  label?: string
  /** By tag, in the order of `tags`. */
  values: Record<number, number[]>
}

/** An index of one record, with its texts in another. `tags`: how many numbers each has. */
export function indexRecords(tags: [tag: number, size: number][], rows: Row[], strings: Uint8Array = new Uint8Array()): Uint8Array[] {
  const tagx = [...bytesOf('TAGX'), ...be(12 + (tags.length + 1) * 4), ...be(1), ...tags.flatMap(([tag, size], i) => [tag, size, 1 << i, 0]), 0, 0, 0, 1]
  const head = new Uint8Array(192 + tagx.length)
  head.set(bytesOf('INDX', be(192)))
  head.set(be(1), 24)
  head.set(be(strings.length > 0 ? 1 : 0), 52)
  head.set(tagx, 192)
  const places: number[] = []
  const body: number[] = []
  for (const { label = '', values } of rows) {
    places.push(192 + body.length)
    const control = tags.reduce((bits, [tag], i) => (values[tag] ? bits | (1 << i) : bits), 0)
    body.push(label.length, ...bytesOf(label), control, ...tags.flatMap(([tag]) => (values[tag] ?? []).flatMap(number)))
  }
  const data = new Uint8Array(192 + body.length + 4 + places.length * 2)
  data.set(bytesOf('INDX'))
  data.set(be(192 + body.length), 20)
  data.set(be(rows.length), 24)
  data.set(body, 192)
  data.set(bytesOf('IDXT', places.flatMap((place) => be(place, 2))), 192 + body.length)
  return strings.length > 0 ? [head, data, strings] : [head, data]
}

/** Texts for an index, and the place of each. */
export function stringTable(texts: string[]): { record: Uint8Array; places: number[] } {
  const places: number[] = []
  const data: number[] = []
  for (const text of texts) {
    places.push(data.length)
    const bytes = bytesOf(text)
    data.push(...number(bytes.length), ...bytes)
  }
  return { record: Uint8Array.from(data), places }
}

/** A Huffman table with codes of 8 bits for the first 128 phrases, and of 16 for the rest. */
export function huffmanRecords(phrases: { text: string | number[]; isCodes?: boolean }[]): Uint8Array[] {
  // By the first byte: 128 to 255 are codes themselves, the highest is phrase 0; below
  // them stand the long ones, which the reader finds by trying lengths from 9 on.
  const short = Array.from({ length: 256 }, (_, byte) => be(byte >= 128 ? (255 << 8) | 0x80 | 8 : 9)).flat()
  const limits = Array.from({ length: 32 }, (_, i) => (i + 1 === 16 ? [...be(0), ...be(0x807f)] : [...be(2 ** i), ...be(2 ** (i + 1) - 1)])).flat()
  const huff = bytesOf('HUFF', be(24), be(24), be(24 + 1024), new Uint8Array(8), short, limits)
  const offsets: number[] = []
  const data: number[] = []
  for (const { text, isCodes } of phrases) {
    offsets.push(phrases.length * 2 + data.length)
    const bytes = bytesOf(text)
    data.push(...be(bytes.length | (isCodes ? 0 : 0x8000), 2), ...bytes)
  }
  return [huff, bytesOf('CDIC', be(16), be(phrases.length), be(10), offsets.flatMap((offset) => be(offset, 2)), data)]
}
/** The text that gives these phrases, by their number. */
export const codes = (...numbers: number[]): number[] => numbers.flatMap((n) => (n < 128 ? [255 - n] : be(0x807f - n, 2)))

/** A newer book of pages that need no pieces, with stylesheets and drawings, then other records. */
export function newBook(pages: string[], options: { flows?: string[]; others?: Uint8Array[]; fields?: HeaderFields; order?: number[] } = {}): Uint8Array {
  let at = 0
  const starts = pages.map((page) => (at += bytesOf(page).length) - bytesOf(page).length)
  const rows = (options.order ?? pages.map((_, i) => i)).map((i) => ({ label: `SKEL${i}`, values: { 1: [0], 6: [starts[i], bytesOf(pages[i]).length] } }))
  const parts: [number, number][] = [[0, at]]
  for (const flow of options.flows ?? []) parts.push([at, (at += bytesOf(flow).length)])
  const skeletons = indexRecords([[1, 1], [6, 2]], rows)
  // one piece, of nothing, at the start of the text: links count from there
  const fragments = indexRecords([[6, 2]], [{ label: '0000000000', values: { 6: [0, 0] } }])
  const fdst = bytesOf('FDST', be(12), be(parts.length), parts.flatMap(([from, to]) => [...be(from), ...be(to)]))
  const header = headerRecord({ version: 8, skeletons: 2, fragments: 4, flows: 6, firstImage: 7, ...options.fields })
  return palmFile([header, bytesOf(pages.join('') + (options.flows ?? []).join('')), ...skeletons, ...fragments, fdst, ...(options.others ?? [])])
}
/** A link to a place in the text of `newBook`. */
export const linkTo = (place: number): string => `kindle:pos:fid:0000:off:${place.toString(32).toUpperCase().padStart(10, '0')}`
