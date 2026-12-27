// UTF-8, also where the runtime has no TextDecoder, such as older React Native. There
// this does the same: a letter that is cut off or wrong becomes U+FFFD.
const decoder = typeof TextDecoder === 'function' ? new TextDecoder() : undefined
const encoder = typeof TextEncoder === 'function' ? new TextEncoder() : undefined

/** Without its byte-order mark, if it has one. */
export function decodeUtf8(bytes: Uint8Array): string {
  if (decoder) return decoder.decode(bytes)
  let text = ''
  let units: number[] = []
  for (let i = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0; i < bytes.length; ) {
    const first = bytes[i++]
    let code = first
    if (first > 127) {
      const more = first >= 0xc2 && first < 0xe0 ? 1 : first >= 0xe0 && first < 0xf0 ? 2 : first >= 0xf0 && first < 0xf5 ? 3 : 0
      // some second bytes would make a letter too long, half a pair, or beyond the last
      let [low, high] = [first === 0xe0 ? 0xa0 : first === 0xf0 ? 0x90 : 0x80, first === 0xed ? 0x9f : first === 0xf4 ? 0x8f : 0xbf]
      code = first & (0x3f >> more)
      let left = more
      for (; left > 0 && bytes[i] >= low && bytes[i] <= high; left--) {
        code = (code << 6) | (bytes[i++] & 0x3f)
        ;[low, high] = [0x80, 0xbf]
      }
      if (more === 0 || left > 0) code = 0xfffd
    }
    if (code > 0xffff) units.push(0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff))
    else units.push(code)
    if (units.length > 4000) {
      text += String.fromCharCode(...units)
      units = []
    }
  }
  return text + String.fromCharCode(...units)
}

export function encodeUtf8(text: string): Uint8Array<ArrayBuffer> {
  if (encoder) return encoder.encode(text)
  const bytes = new Uint8Array(text.length * 3)
  let at = 0
  for (const letter of text) {
    let code = letter.codePointAt(0)!
    if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd // half a pair
    if (code < 0x80) bytes[at++] = code
    else {
      const more = code < 0x800 ? 1 : code < 0x10000 ? 2 : 3
      bytes[at++] = [0, 0xc0, 0xe0, 0xf0][more] | (code >> (6 * more))
      for (let k = more - 1; k >= 0; k--) bytes[at++] = 0x80 | ((code >> (6 * k)) & 0x3f)
    }
  }
  return bytes.slice(0, at)
}
