// Pictures and fonts. The text refers to them by their place among the records.
import { unzlibSync } from 'fflate'
import { ascii, NONE, u32, type PalmDatabase } from './palm'

export interface KindleResource {
  bytes: Uint8Array
  mediaType: string
  extension: string
}

const TYPES: readonly (readonly [start: string, mediaType: string, extension: string])[] = [
  ['\xff\xd8\xff', 'image/jpeg', 'jpg'],
  ['\x89PNG', 'image/png', 'png'],
  ['GIF8', 'image/gif', 'gif'],
  ['BM', 'image/bmp', 'bmp'],
  ['\0\x01\0\0', 'font/ttf', 'ttf'],
  ['true', 'font/ttf', 'ttf'],
  ['OTTO', 'font/otf', 'otf'],
  ['wOFF', 'font/woff', 'woff'],
]
/** A font of Asian letters may be this large, and no larger. */
const MAX_FONT = 64 * 1024 * 1024
/** Compression cannot do better. */
const MAX_RATIO = 1032

export function sniff(bytes: Uint8Array): KindleResource | undefined {
  const start = ascii(bytes, 0, 4)
  for (const [mark, mediaType, extension] of TYPES) if (start.startsWith(mark)) return { bytes, mediaType, extension }
  if (start === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return { bytes, mediaType: 'image/webp', extension: 'webp' }
  return undefined
}

/** Fonts are packed, and their start is mixed with a key. */
function readFont(r: Uint8Array, limit: number, spend: (bytes: number) => void): Uint8Array | undefined {
  const [size, flags, start, keyLength, keyStart] = [u32(r, 4), u32(r, 8), u32(r, 12), u32(r, 16), u32(r, 20)]
  if (size > limit || start >= r.length || r.length - start > limit) return undefined
  const data = r.slice(start)
  if ((flags & 2) !== 0 && keyLength > 0 && keyStart + keyLength <= r.length) {
    for (let i = 0; i < Math.min(1040, data.length); i++) data[i] ^= r[keyStart + (i % keyLength)]
  }
  if ((flags & 1) !== 0 && size > data.length * MAX_RATIO) return undefined
  spend((flags & 1) === 0 ? data.length : size) // whatever it turns out to be
  if ((flags & 1) === 0) return data
  try {
    const font = unzlibSync(data, { out: new Uint8Array(size) })
    return font.length < size ? font.slice() : font
  } catch {
    return undefined
  }
}

/** Resource `index`, counted from 1 as in the text. A font of more than `limit` bytes is left out;
 *  `spend` hears what each takes. */
export function readResource(db: PalmDatabase, first: number, index: number, limit: number, spend: (bytes: number) => void): KindleResource | undefined {
  if (first >= NONE || index < 1) return undefined
  const r = db.record(first + index - 1)
  if (ascii(r, 0, 4) === 'FONT') {
    const font = readFont(r, Math.min(limit, MAX_FONT), spend)
    return font && sniff(font)
  }
  const found = sniff(r)
  return found && { ...found, bytes: r.slice() }
}
