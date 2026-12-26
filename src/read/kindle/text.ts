// From the bytes of a Kindle file to characters. Places in the text are counted
// in bytes, so the text is first worked on with one character for each byte.
import { decodeUtf8 } from '../../container'
import { stripIllegalXml } from '../../write/escape'

const CP1252 = '€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ'

export function latin1(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192) as unknown as number[])
  return s
}

const bytesOf = (s: string): Uint8Array => {
  const bytes = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i)
  return bytes
}

/** Names of the code pages that are not one of the two usual ones. */
const LABELS: Record<number, string> = { 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 1250: 'windows-1250', 1251: 'windows-1251', 1253: 'windows-1253', 1254: 'windows-1254', 1255: 'windows-1255', 1256: 'windows-1256', 1257: 'windows-1257', 1258: 'windows-1258', 874: 'windows-874', 10000: 'macintosh', 10007: 'x-mac-cyrillic', 20866: 'koi8-r', 21866: 'koi8-u', 28592: 'iso-8859-2', 28595: 'iso-8859-5', 28597: 'iso-8859-7', 51932: 'euc-jp' }
export const isKnownCodepage = (codepage: number): boolean => codepage === 1252 || codepage === 65001 || codepage === 28591 || codepage in LABELS

export function decode(text: Uint8Array | string, codepage: number): string {
  if (codepage === 65001) return stripIllegalXml(decodeUtf8(typeof text === 'string' ? bytesOf(text) : text))
  const label = LABELS[codepage]
  if (label && typeof TextDecoder === 'function') {
    try {
      return stripIllegalXml(new TextDecoder(label).decode(typeof text === 'string' ? bytesOf(text) : text))
    } catch {
      // a platform without it reads the letters of English at least
    }
  }
  const s = typeof text === 'string' ? text : latin1(text)
  return stripIllegalXml(s.replace(/[\x80-\x9f]/g, (c) => CP1252[c.charCodeAt(0) - 0x80]))
}

/** The start of the character or entity that a place in the text is in. */
export function startOfCharacter(source: string, place: number, codepage: number): number {
  let at = place
  for (let i = 0; i < 3 && codepage === 65001 && (source.charCodeAt(at) & 0xc0) === 0x80; i++) at--
  const near = Math.max(0, at - 11)
  const open = source.slice(near, at).lastIndexOf('&')
  const entity = open < 0 ? null : /^&#?\w{1,10};/.exec(source.slice(near + open, near + open + 13))
  return entity && near + open + entity[0].length > at ? near + open : at
}

/** Asked for places in rising order, says where the tag starts that a place is in,
 *  or -1 for a place in the text. */
export function tagFinder(source: string): (place: number) => number {
  let [open, close, next] = [-1, -1, source.indexOf('<')]
  return (place) => {
    while (next >= 0 && next <= place) [open, next] = [next, source.indexOf('<', next + 1)]
    if (open < 0 || open === place) return open
    if (close < open) close = source.indexOf('>', open)
    if (close < 0) close = source.length // and no later tag ends either
    return close >= place && close < source.length ? open : -1
  }
}
