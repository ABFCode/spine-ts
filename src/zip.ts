// Minimal zip central-directory reader. The archive is indexed exactly once
// (O(entries)), and each entry inflates directly from its recorded offset —
// unlike repeated unzipSync(filter) calls, which rescan the whole directory
// per access and turn many-file books quadratic. fflate is used only for
// the DEFLATE bitstream itself.
import { Inflate, inflateSync, strFromU8 } from 'fflate'
import { SpineError } from './errors'

export interface ZipEntry {
  name: string
  offset: number
  compressedSize: number
  method: number
  /** As the archive says: 0 if it does not, and it may be wrong. */
  declaredSize: number
  /** The checksum that the archive gives the unpacked file. */
  crc: number
}

// Hard per-entry inflated-output ceiling. Well above any real EPUB entry
// (whole-book XHTML, embedded fonts, cover images) yet far below OOM: an
// entry that inflates past this is a DEFLATE bomb and is rejected. We do NOT
// trust the central directory's declared uncompressed size for this bound —
// it is 0 for streaming/data-descriptor zips and attacker-controlled in a
// forged one — so the cap is enforced on the actual output stream instead.
export const MAX_INFLATED_BYTES = 256 * 1024 * 1024

// DEFLATE cannot expand its input further than this (258 bytes per 2 bits).
const MAX_DEFLATE_RATIO = 1032

// No TextDecoder: Hermes (React Native) and other minimal runtimes lack it,
// and "runs anywhere" is the brand. strFromU8 (fflate) has its own fallback.
function decodeLatin1(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 4096) {
    s += String.fromCharCode.apply(null, b.subarray(i, i + 4096) as unknown as number[])
  }
  return s
}

// Entry names are UTF-8 in any valid EPUB, but some zip tools forget to set
// the flag that says so. Bytes that are not UTF-8 are read as Latin-1.
function decodeName(b: Uint8Array): string {
  try {
    const name = strFromU8(b)
    if (!name.includes('\ufffd')) return name
  } catch {
    // fflate's own decoder, used without a TextDecoder, throws on a cut-off sequence
  }
  return decodeLatin1(b)
}

function u16(b: Uint8Array, o: number): number {
  return b[o] | (b[o + 1] << 8)
}

function u32(b: Uint8Array, o: number): number {
  // avoid signed bitwise overflow for values >= 2^31
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 0x1000000
}

function u64(b: Uint8Array, o: number): number {
  return u32(b, o) + u32(b, o + 4) * 0x100000000
}

const EOCD_SIG = 0x06054b50
const EOCD64_LOCATOR_SIG = 0x07064b50
const EOCD64_SIG = 0x06064b50
const CENTRAL_SIG = 0x02014b50
const LOCAL_SIG = 0x04034b50

/** Parse the central directory. Throws SpineError('invalid_zip') when absent. */
export function readCentralDirectory(data: Uint8Array): ZipEntry[] {
  const n = data.length
  const MIN_EOCD = 22
  if (n > 68 && /^(?:BOOKMOBI|TEXtREAd)$/.test(String.fromCharCode(...data.subarray(60, 68)))) {
    throw new SpineError('unsupported_format', 'this is a Kindle file; read it with kindleToBook of @abfcode/spine/kindle')
  }
  if (n < MIN_EOCD) throw new SpineError('invalid_zip', 'invalid zip: input too small')

  // EOCD sits within the last 64KB+22 bytes (trailing comment allowed)
  let eocd = -1
  const scanStart = Math.max(0, n - 65557)
  for (let i = n - MIN_EOCD; i >= scanStart; i--) {
    if (u32(data, i) === EOCD_SIG) {
      eocd = i
      break
    }
  }
  if (eocd === -1) {
    throw new SpineError('invalid_zip', 'invalid zip: end-of-central-directory not found')
  }

  let count = u16(data, eocd + 10)
  let cdOffset = u32(data, eocd + 16)
  if (count === 0xffff || cdOffset === 0xffffffff) {
    // zip64: the locator sits 20 bytes before the EOCD
    const loc = eocd - 20
    if (loc >= 0 && u32(data, loc) === EOCD64_LOCATOR_SIG) {
      const z64 = u64(data, loc + 8)
      if (z64 + 56 <= n && u32(data, z64) === EOCD64_SIG) {
        count = u64(data, z64 + 32)
        cdOffset = u64(data, z64 + 48)
      }
    }
  }

  const entries: ZipEntry[] = []
  let p = cdOffset
  for (let k = 0; k < count; k++) {
    if (p + 46 > n || u32(data, p) !== CENTRAL_SIG) break
    const method = u16(data, p + 10)
    let compressedSize = u32(data, p + 20)
    const crc = u32(data, p + 16)
    const uncompressedRaw = u32(data, p + 24)
    const nameLen = u16(data, p + 28)
    const extraLen = u16(data, p + 30)
    const commentLen = u16(data, p + 32)
    let offset = u32(data, p + 42)

    const nameBytes = data.subarray(p + 46, p + 46 + nameLen)
    const name = decodeName(nameBytes)

    if (compressedSize === 0xffffffff || offset === 0xffffffff || uncompressedRaw === 0xffffffff) {
      // zip64 extended-information extra field: values appear in a fixed
      // order, present only for header fields set to the sentinel
      let e = p + 46 + nameLen
      const eEnd = e + extraLen
      while (e + 4 <= eEnd) {
        const id = u16(data, e)
        const size = u16(data, e + 2)
        if (id === 0x0001) {
          let q = e + 4
          if (uncompressedRaw === 0xffffffff) q += 8 // uncompressed size (unused)
          if (compressedSize === 0xffffffff) {
            compressedSize = u64(data, q)
            q += 8
          }
          if (offset === 0xffffffff) offset = u64(data, q)
          break
        }
        e += 4 + size
      }
    }

    entries.push({ name, offset, compressedSize, method, declaredSize: uncompressedRaw, crc })
    p += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

type NativeInflate = (raw: Uint8Array, options: { maxOutputLength: number; chunkSize: number }) => Uint8Array

/** That of Node, Bun and Deno, three times as fast. Asked for at run time: an
 *  import would break browsers. */
export function findZlib(): { inflateRawSync?: NativeInflate; crc32?(data: Uint8Array): number } | undefined {
  try {
    const { process } = globalThis as { process?: { getBuiltinModule?(name: string): ReturnType<typeof findZlib> } }
    return process?.getBuiltinModule?.('node:zlib')
  } catch {
    return undefined
  }
}
let nativeInflate: NativeInflate | null | undefined

/** Archives with an entry that is not what it says, for which there is only the careful
 *  way. After a failure the runtime holds on to a buffer until the program next waits
 *  for something, and reading a book never does: thousands of damaged entries would fill
 *  the memory. One must be enough, and one try for each of them. */
const damaged = new WeakSet<Uint8Array>()
/** So much is held by that one. */
const MAX_CHUNK = 1024 * 1024

/** The quick way, for an entry that is as large as it says: one buffer of the
 *  right size instead of one that grows. Undefined if it is not, or is damaged. */
function inflateExactly(data: Uint8Array, raw: Uint8Array, size: number, maxInflated: number): Uint8Array<ArrayBuffer> | undefined {
  if (damaged.has(data) || size === 0 || size > maxInflated || size > raw.length * MAX_DEFLATE_RATIO) return undefined
  const native = (nativeInflate ??= findZlib()?.inflateRawSync ?? null)
  // fflate goes through all of a bomb, whatever the size of the buffer
  if (!native && raw.length * MAX_DEFLATE_RATIO > maxInflated) return undefined
  const room = size + 1 // the byte too many shows when there is more
  try {
    const out = native ? native(raw, { maxOutputLength: room, chunkSize: Math.min(MAX_CHUNK, Math.max(64, room)) }) : inflateSync(raw, { out: new Uint8Array(room) })
    if (out.length === size) return new Uint8Array(out)
  } catch {
    // the careful way says what is wrong with it
  }
  damaged.add(data)
  return undefined
}

/** Where the bytes of an entry lie in the archive, as they were packed. */
function packedBytes(data: Uint8Array, { offset: p, compressedSize }: ZipEntry): Uint8Array | undefined {
  if (p + 30 > data.length || u32(data, p) !== LOCAL_SIG) return undefined
  const start = p + 30 + u16(data, p + 26) + u16(data, p + 28)
  return start + compressedSize > data.length ? undefined : data.subarray(start, start + compressedSize)
}

/** Files as they were packed in the archive they came from, by their unpacked bytes. */
const origins = new WeakMap<Uint8Array, { packed: Uint8Array; crc: number }>()
/** A writer need not pack again what is still the same: `crc` tells. */
export const originOf = (bytes: Uint8Array): { packed: Uint8Array; crc: number } | undefined => origins.get(bytes)
export function rememberOrigin(bytes: Uint8Array, data: Uint8Array, entry: ZipEntry): void {
  const packed = entry.method === 8 ? packedBytes(data, entry) : undefined
  if (packed) origins.set(bytes, { packed, crc: entry.crc })
}

/** Inflate one entry from its local header. Undefined for unsupported/corrupt
 *  entries (including a DEFLATE bomb that overruns `maxInflated`, default the
 *  256 MiB module cap). */
export function readEntry(
  data: Uint8Array,
  entry: ZipEntry,
  maxInflated: number = MAX_INFLATED_BYTES,
): Uint8Array<ArrayBuffer> | undefined {
  const raw = packedBytes(data, entry)
  if (!raw) return undefined
  if (entry.method === 0) return new Uint8Array(raw) // not slice(): a Buffer's is a view
  if (entry.method !== 8) return undefined
  const exact = inflateExactly(data, raw, entry.declaredSize, maxInflated)
  if (exact) return exact
  // Streaming inflation with a hard output cap: unbounded inflation turns a
  // DEFLATE bomb (a small entry expanding toward gigabytes) into a memory
  // attack. The cap is enforced on the actual decompressed stream — no
  // reliance on the (untrustworthy) declared size. fflate expands everything
  // it is given before calling back, so an entry large enough to overrun is
  // fed in slices and abandoned after the one that does.
  const slice =
    raw.length * MAX_DEFLATE_RATIO <= maxInflated
      ? raw.length
      : Math.min(65536, Math.max(4096, Math.floor(maxInflated / MAX_DEFLATE_RATIO)))
  const parts: Uint8Array<ArrayBuffer>[] = []
  let total = 0
  let overflow = false
  try {
    const inflate = new Inflate((chunk) => {
      total += chunk.length
      if (total > maxInflated) {
        overflow = true
        return
      }
      // fflate's typings predate generic typed arrays; its chunks are
      // freshly allocated (ArrayBuffer-backed).
      parts.push(chunk as Uint8Array<ArrayBuffer>)
    })
    let at = 0
    do {
      inflate.push(raw.subarray(at, at + slice), at + slice >= raw.length)
      at += slice
    } while (at < raw.length && !overflow)
  } catch {
    return undefined // corrupt bitstream
  }
  if (overflow) return undefined // DEFLATE bomb: over the cap, treated as corrupt
  if (parts.length === 1) return parts[0]
  const out = new Uint8Array(total)
  let o = 0
  for (const part of parts) {
    out.set(part, o)
    o += part.length
  }
  return out
}
