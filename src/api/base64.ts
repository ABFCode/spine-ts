const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** For `data:` addresses. Browsers and Node have ways of their own, but no way in common yet. */
export function base64(bytes: Uint8Array): string {
  const parts: string[] = []
  // in pieces, since one long string of single letters is slow to make
  for (let from = 0; from < bytes.length; from += 0x6000) {
    let text = ''
    const to = Math.min(bytes.length, from + 0x6000)
    for (let i = from; i < to; i += 3) {
      const three = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
      text += LETTERS[three >> 18] + LETTERS[(three >> 12) & 63] + (i + 1 < to ? LETTERS[(three >> 6) & 63] : '=') + (i + 2 < to ? LETTERS[three & 63] : '=')
    }
    parts.push(text)
  }
  return parts.join('')
}
