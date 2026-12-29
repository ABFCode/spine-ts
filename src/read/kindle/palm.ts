// The container of Kindle and Mobipocket files: a Palm database, whose records
// hold a header, the text in compressed pieces, indexes, and pictures.
import { SpineError } from '../../errors'

export const u16 = (b: Uint8Array, at: number): number => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0)
export const u32 = (b: Uint8Array, at: number): number => u16(b, at) * 0x10000 + u16(b, at + 2)
/** Latin-1, for names and marks. */
export const ascii = (b: Uint8Array, from: number, to: number): string => {
  let s = ''
  for (let i = from; i < to && i < b.length; i++) s += String.fromCharCode(b[i])
  return s
}
/** "No such record" */
export const NONE = 0xffffffff

const unsupported = (what: string): never => {
  throw new SpineError('unsupported_format', what)
}

export class PalmDatabase {
  readonly type: string
  /** Up to 31 bytes, where the title of a plain text stands. */
  readonly name: string
  private offsets: number[] = []
  /** Records of it are behind the end of the file. */
  readonly isCutOff: boolean

  constructor(private data: Uint8Array) {
    if (data.length === 0) throw new SpineError('empty_input', 'empty input')
    const start = ascii(data, 0, 8)
    if (start.startsWith('PK')) unsupported('this is a zip archive, such as an EPUB: see openBook')
    if (start.startsWith('CONT') || start.startsWith('\xeaDRMION')) unsupported('KFX files are not supported')
    if (start.startsWith('TPZ')) unsupported('Topaz files are not supported')
    this.type = ascii(data, 60, 68)
    this.name = ascii(data, 0, 31).split('\0')[0]
    const count = u16(data, 76)
    if (this.type !== 'BOOKMOBI' && this.type !== 'TEXtREAd') unsupported('not a Kindle or Mobipocket file')
    if (data.length < 78 + count * 8 || count === 0) throw new SpineError('malformed_container', 'this Kindle file is cut off before its text')
    this.isCutOff = u32(data, 78 + (count - 1) * 8) > data.length
    // In a damaged file the offsets may run backwards or past the end. Kept in order,
    // no part of the file is in two records, so none is read more than once.
    for (let i = 0, last = 0; i < count; i++) this.offsets.push((last = Math.max(last, Math.min(u32(data, 78 + i * 8), data.length))))
  }

  get count(): number {
    return this.offsets.length
  }

  /** A view of one record; empty if there is none. */
  record(index: number): Uint8Array {
    const from = this.offsets[index]
    if (from === undefined) return this.data.subarray(0, 0)
    return this.data.subarray(from, this.offsets[index + 1] ?? this.data.length)
  }
}
