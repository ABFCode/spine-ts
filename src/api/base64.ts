import { decodeUtf8 } from '../utf8'

const LETTERS = Uint8Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', (letter) => letter.charCodeAt(0))
const FILL = 0x3d // =

/** What Node, Bun, and Deno have. */
interface Builtin {
  Buffer?: { from?(bytes: ArrayBufferLike, offset: number, length: number): { toString(encoding: 'base64'): string } }
}

/** For `data:` addresses. Newer runtimes do it by themselves, many times as fast. */
export function base64(bytes: Uint8Array): string {
  const { toBase64 } = bytes as { toBase64?(): string }
  if (typeof toBase64 === 'function') return toBase64.call(bytes)
  const { Buffer } = globalThis as Builtin
  return typeof Buffer?.from === 'function' ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64') : ownBase64(bytes)
}

/** The letters as bytes first: one long string of single letters is slow to make. */
export function ownBase64(bytes: Uint8Array): string {
  const { length } = bytes
  const letters = new Uint8Array(Math.ceil(length / 3) * 4)
  let to = 0
  for (let i = 0; i < length; i += 3) {
    const three = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2] // what is behind the end counts as 0
    letters[to++] = LETTERS[three >> 18]
    letters[to++] = LETTERS[(three >> 12) & 63]
    letters[to++] = i + 1 < length ? LETTERS[(three >> 6) & 63] : FILL
    letters[to++] = i + 2 < length ? LETTERS[three & 63] : FILL
  }
  return decodeUtf8(letters)
}
