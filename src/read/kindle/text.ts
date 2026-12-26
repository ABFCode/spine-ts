// From the bytes of a Kindle file to characters. Places in the text are counted
// in bytes, so the text is first worked on with one character for each byte.
import { decodeUtf8 } from '../../container'
import { invalidInput } from '../../errors'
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

/** How the text of a file is encoded: the number of its code page, and the caller's
 *  decoder for one that the platform does not know. */
export interface Charset {
  codepage: number
  decode?: (bytes: Uint8Array, encoding: string) => string
}

/** Can the letters be read, or only those of English? */
export function canDecode({ codepage, decode }: Charset): boolean {
  if (codepage === 1252 || codepage === 65001 || codepage === 28591 || decode) return true
  const label = LABELS[codepage]
  if (!label || typeof TextDecoder !== 'function') return false
  try {
    return new TextDecoder(label) !== undefined
  } catch {
    return false
  }
}

export function decode(text: Uint8Array | string, { codepage, decode: custom }: Charset): string {
  if (custom && codepage !== 1252 && codepage !== 65001 && codepage !== 28591) {
    const decoded: unknown = custom(typeof text === 'string' ? bytesOf(text) : text, LABELS[codepage] ?? `cp${codepage}`)
    return typeof decoded === 'string' ? stripIllegalXml(decoded) : invalidInput('decode must return a string')
  }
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

/** No tag is longer; what seems to be does not end. */
const MAX_TAG = 10_000

/** Asked for places in rising order, says where the tag or comment starts that a place
 *  is in, or -1 for a place in the text. */
export function tagFinder(source: string): (place: number) => number {
  const lastEnd = source.lastIndexOf('>')
  const lastComment = source.lastIndexOf('-->')
  const stop = /[>"']/g
  /** Past the end of what starts at `<`. */
  const endOf = (open: number): number => {
    if (source.startsWith('<!--', open)) return lastComment > open ? source.indexOf('-->', open + 4) + 3 : open + 1
    if (open > lastEnd || !/[a-z/!?]/i.test(source[open + 1] ?? '')) return open + 1
    stop.lastIndex = open
    for (let match = stop.exec(source); match && match.index - open < MAX_TAG; match = stop.exec(source)) {
      if (match[0] === '>') return match.index + 1
      if (source[match.index - 1] !== '=') continue
      const close = source.slice(match.index + 1, match.index + MAX_TAG).indexOf(match[0])
      if (close < 0) break
      stop.lastIndex = match.index + close + 2
    }
    // a quote that does not end: the next `>` does
    const close = source.slice(open, open + MAX_TAG).indexOf('>')
    return close < 0 ? open + 1 : open + close + 1
  }
  let [open, end, next] = [-1, 0, source.indexOf('<')]
  return (place) => {
    while (next >= 0 && next <= place) {
      open = next
      end = endOf(open)
      next = source.indexOf('<', Math.max(end, open + 1))
    }
    return open === place || end > place ? open : -1
  }
}
