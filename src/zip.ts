// Minimal zip central-directory reader. The archive is indexed exactly once
// (O(entries)), and each entry inflates directly from its recorded offset —
// unlike repeated unzipSync(filter) calls, which rescan the whole directory
// per access and turn many-file books quadratic. fflate is used only for
// the DEFLATE bitstream itself.
import { inflateSync, strFromU8 } from 'fflate'
import { SpineError } from './errors'

export interface ZipEntry {
  name: string
  offset: number
  compressedSize: number
  method: number
}

// No TextDecoder: Hermes (React Native) and other minimal runtimes lack it,
// and "runs anywhere" is the brand. strFromU8 (fflate) has its own fallback.
function decodeLatin1(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 4096) {
    s += String.fromCharCode.apply(null, b.subarray(i, i + 4096) as unknown as number[])
  }
  return s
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
    const flags = u16(data, p + 8)
    const method = u16(data, p + 10)
    let compressedSize = u32(data, p + 20)
    const uncompressedRaw = u32(data, p + 24)
    const nameLen = u16(data, p + 28)
    const extraLen = u16(data, p + 30)
    const commentLen = u16(data, p + 32)
    let offset = u32(data, p + 42)

    const nameBytes = data.subarray(p + 46, p + 46 + nameLen)
    const name = flags & 0x0800 ? strFromU8(nameBytes) : decodeLatin1(nameBytes)

    if (compressedSize === 0xffffffff || offset === 0xffffffff) {
      // zip64 extended-information extra field: values appear in a fixed
      // order, present only for header fields set to the sentinel
      let e = p + 46 + nameLen
      const eEnd = e + extraLen
      while (e + 4 <= eEnd) {
        const id = u16(data, e)
        const size = u16(data, e + 2)
        if (id === 0x0001) {
          let q = e + 4
          if (uncompressedRaw === 0xffffffff) q += 8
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

    entries.push({ name, offset, compressedSize, method })
    p += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

/** Inflate one entry from its local header. Undefined for unsupported/corrupt entries. */
export function readEntry(data: Uint8Array, entry: ZipEntry): Uint8Array | undefined {
  const p = entry.offset
  if (p + 30 > data.length || u32(data, p) !== LOCAL_SIG) return undefined
  const nameLen = u16(data, p + 26)
  const extraLen = u16(data, p + 28)
  const start = p + 30 + nameLen + extraLen
  if (start + entry.compressedSize > data.length) return undefined
  const raw = data.subarray(start, start + entry.compressedSize)
  if (entry.method === 0) return raw.slice()
  if (entry.method === 8) {
    try {
      return inflateSync(raw)
    } catch {
      return undefined
    }
  }
  return undefined
}
