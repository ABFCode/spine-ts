// Record 0: how the text is stored, where everything is, and the metadata.
import { SpineError } from '../../errors'
import type { Charset } from './text'
import { ascii, NONE, u16, u32, type PalmDatabase } from './palm'

export interface KindleHeader {
  /** Record that this header is in; the indexes below count from it. */
  base: number
  compression: number
  /** Bytes of text before compression, as the file claims. */
  textLength: number
  textRecords: number
  /** 1252 or 65001 (UTF-8) */
  codepage: number
  charset: Charset
  version: number
  title: Uint8Array
  locale: number
  firstImage: number
  huffRecord: number
  huffCount: number
  /** Which bytes at the end of a text record are not text. */
  trailing: number
  ncx: number
  /** KF8: */
  flows: number
  fragments: number
  skeletons: number
  guide: number
  /** Metadata by its number; a number may repeat. */
  exth: Map<number, Uint8Array[]>
}

export function readHeader(db: PalmDatabase, base: number): KindleHeader {
  const r = db.record(base)
  if (r.length < 16) throw new SpineError('malformed_container', 'the header record is missing or cut off')
  const isMobi = ascii(r, 16, 20) === 'MOBI'
  // in plain Palm texts it is a part of the place where someone stopped reading
  if ((isMobi || db.type === 'BOOKMOBI') && u16(r, 12) !== 0) throw new SpineError('drm_encrypted', 'the text of this Kindle file is encrypted')
  const length = isMobi ? u32(r, 20) : 0
  // Fields past the end of a short header belong to something else.
  const at = (offset: number, missing = NONE) => (offset + 4 <= 16 + length && offset + 4 <= r.length ? u32(r, offset) : missing)
  const version = at(36, 1)
  const isKf8 = version === 8
  const nameAt = at(84, 0)
  return {
    base,
    compression: u16(r, 0),
    textLength: u32(r, 4),
    textRecords: u16(r, 8),
    codepage: at(28, 1252),
    charset: { codepage: at(28, 1252) },
    version,
    title: isMobi ? r.subarray(nameAt, nameAt + Math.min(at(88, 0), 4096)) : r.subarray(0, 0),
    locale: at(92, 0),
    firstImage: at(108),
    huffRecord: at(112),
    huffCount: at(116, 0),
    trailing: length >= 228 && r.length >= 244 ? u16(r, 242) : 0,
    ncx: at(244),
    flows: isKf8 ? at(192) : NONE,
    fragments: isKf8 ? at(248) : NONE,
    skeletons: isKf8 ? at(252) : NONE,
    guide: isKf8 ? at(260) : NONE,
    exth: isMobi && (at(128, 0) & 0x40) !== 0 ? readExth(r, 16 + length) : new Map(),
  }
}

function readExth(r: Uint8Array, start: number): Map<number, Uint8Array[]> {
  const found = new Map<number, Uint8Array[]>()
  if (ascii(r, start, start + 4) !== 'EXTH') return found
  const count = u32(r, start + 8)
  for (let i = 0, at = start + 12; i < count && at + 8 <= r.length; i++) {
    const length = u32(r, at + 4)
    if (length < 8) break
    const type = u32(r, at)
    const values = found.get(type)
    const value = r.subarray(at + 8, at + length)
    if (values) values.push(value)
    else found.set(type, [value])
    at += length
  }
  return found
}
