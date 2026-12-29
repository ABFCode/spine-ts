// Minimal zip central-directory reader. The archive is indexed exactly once
// (O(entries)), and each entry inflates directly from its recorded offset —
// unlike repeated unzipSync(filter) calls, which rescan the whole directory
// per access and turn many-file books quadratic.
import { SpineError } from './errors'
import { inflate, isPackedFrom, isSame } from './inflate'
import { decodeUtf8, encodeUtf8 } from './utf8'

export interface ZipEntry {
  name: string
  offset: number
  compressedSize: number
  method: number
  /** As the archive says: 0 if it does not, and it may be wrong. */
  declaredSize: number
  /** Checksum of the unpacked bytes, as the archive says. */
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
  const name = decodeUtf8(b)
  if (!name.includes('\ufffd')) return name
  return encodeUtf8(name).every((byte, i) => byte === b[i]) ? name : decodeLatin1(b) // it may be in the name itself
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
    throw new SpineError('unsupported_format', 'this is a Kindle file: see openKindle of @abfcode/spine/kindle')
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
    const entries = readLocals(data)
    if (entries.length > 0) return entries
    throw new SpineError('invalid_zip', 'invalid zip: end-of-central-directory not found')
  }

  let count = u16(data, eocd + 10)
  let at = u32(data, eocd + 16)
  let size = u32(data, eocd + 12)
  let end = eocd // of the list of files
  const zip64 = findZip64(data, eocd - 20)
  if (zip64 >= 0) {
    end = zip64
    if (count === 0xffff || at === 0xffffffff || size === 0xffffffff) {
      count = u64(data, zip64 + 32)
      size = u64(data, zip64 + 40)
      at = u64(data, zip64 + 48)
    }
  }

  const entries = findList(data, at, size, count, end)
  if (entries.length >= count) return entries
  // the list itself has a hole
  const others = readLocals(data)
  return others.length > entries.length ? others : entries
}

function findList(data: Uint8Array, at: number, size: number, count: number, end: number): ZipEntry[] {
  const entries = readList(data, at, count, 0)
  // Bytes in front of the archive, such as those of a program that unpacks it, move all of it.
  // Then no file is where the list says, and what stands in the place of the list may look like one.
  const isRight = (list: ZipEntry[]) => list.length > 0 && u32(data, list[0].offset) === LOCAL_SIG
  // Bytes that are missing move what is behind them the other way.
  if (end - size === at || end < size || isRight(entries)) return entries
  const others = readList(data, end - size, count, end - size - at)
  return isRight(others) || entries.length === 0 ? others : entries
}

/** The files of an archive whose list is lost, as when a download stopped: those that are there in full. */
function readLocals(data: Uint8Array): ZipEntry[] {
  const entries: ZipEntry[] = []
  const nextLocal = (from: number): number => {
    for (let at = data.indexOf(0x50, from); at !== -1 && at + 4 <= data.length; at = data.indexOf(0x50, at + 1)) if (u32(data, at) === LOCAL_SIG) return at
    return -1
  }
  let p = 0
  while (p + 30 <= data.length && u32(data, p) === LOCAL_SIG) {
    const nameLen = u16(data, p + 26)
    const start = p + 30 + nameLen + u16(data, p + 28)
    let [crc, compressedSize, declaredSize] = [u32(data, p + 14), u32(data, p + 18), u32(data, p + 22)]
    let next = start + compressedSize
    if (u16(data, p + 6) & 8 && compressedSize === 0) {
      // the sizes stand behind the file
      next = nextLocal(start)
      if (next < start + 12) break
      ;[crc, compressedSize, declaredSize] = [u32(data, next - 12), u32(data, next - 8), u32(data, next - 4)]
      if (compressedSize !== next - 12 - start && compressedSize !== next - 16 - start) compressedSize = next - 12 - start
    }
    if (next > data.length) break
    entries.push({ name: decodeName(data.subarray(p + 30, p + 30 + nameLen)), offset: p, compressedSize, method: u16(data, p + 8), declaredSize, crc })
    p = next
  }
  return entries
}

/** Has the archive its list of files, or was it cut off? */
export const isCutOff = (data: Uint8Array): boolean => {
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) if (u32(data, i) === EOCD_SIG) return false
  return true
}

/** Is a piece missing in the middle? Then a file is not where it should be, or longer than the room it has. Reads only where each begins. */
export function hasHole(data: Uint8Array, entries: readonly ZipEntry[]): boolean {
  const starts = [...new Set(entries.map(({ offset }) => offset))].sort((a, b) => a - b)
  const next = new Map(starts.map((start, i) => [start, starts[i + 1] ?? data.length]))
  return entries.some(({ offset: p, compressedSize }) => p + 30 > data.length || u32(data, p) !== LOCAL_SIG || p + 30 + u16(data, p + 26) + u16(data, p + 28) + compressedSize > next.get(p)!)
}

/** Where the end record of a large archive is, if the locator at `at` tells of one, or -1. */
function findZip64(data: Uint8Array, at: number): number {
  if (at < 0 || u32(data, at) !== EOCD64_LOCATOR_SIG) return -1
  // it ends where the locator begins, also if the archive has moved
  const isRecord = (p: number) => u32(data, p) === EOCD64_SIG && p + 12 + u64(data, p + 4) === at
  const said = u64(data, at + 8)
  if (isRecord(said)) return said
  for (let p = at - 56; p >= Math.max(0, at - 65536); p--) if (isRecord(p)) return p
  return said + 56 <= data.length && u32(data, said) === EOCD64_SIG ? said : -1
}

/** The files from the list at `p`, of an archive that begins `moved` bytes later than it says. */
function readList(data: Uint8Array, p: number, count: number, moved: number): ZipEntry[] {
  const n = data.length
  const entries: ZipEntry[] = []
  for (let k = 0; k < count; k++) {
    if (p + 46 > n || u32(data, p) !== CENTRAL_SIG) break
    const method = u16(data, p + 10)
    const crc = u32(data, p + 16)
    let compressedSize = u32(data, p + 20)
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

    // where bytes are missing in the middle, the files before are where they should be
    if (moved !== 0 && u32(data, offset + moved) !== LOCAL_SIG && u32(data, offset) === LOCAL_SIG) offset -= moved
    entries.push({ name, offset: offset + moved, compressedSize, method, declaredSize: uncompressedRaw, crc })
    p += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

type NativeInflate = (raw: Uint8Array, options: { maxOutputLength: number; chunkSize: number; info?: boolean }) => Uint8Array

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

/** Where the bytes of an entry lie in the archive, as they were packed. */
function packedBytes(data: Uint8Array, { offset: p, compressedSize }: ZipEntry): Uint8Array | undefined {
  if (p + 30 > data.length || u32(data, p) !== LOCAL_SIG) return undefined
  const start = p + 30 + u16(data, p + 26) + u16(data, p + 28)
  return start + compressedSize > data.length ? undefined : data.subarray(start, start + compressedSize)
}

/** Files as they were packed in the archive they came from, by their unpacked bytes. A copy:
 *  what is made of a book has to stay right when the app uses the memory of the source for
 *  something else, or hands it to a worker. */
const origins = new WeakMap<Uint8Array, Uint8Array>()
/** Gives bytes as they were packed, if they still are what they were, and packed in a way
 *  that strict readers take too, with nothing behind the end. Made anew for each book:
 *  after a failure, the runtime is asked no more, as it holds on to memory (see `damaged`). */
export function originFinder(): (bytes: Uint8Array) => Uint8Array | undefined {
  let native = findZlib()?.inflateRawSync
  return (bytes) => {
    const packed = origins.get(bytes)
    if (!packed) return undefined
    if (native && bytes.length > 0) {
      try {
        const { buffer, engine } = native(packed, { maxOutputLength: bytes.length, chunkSize: Math.min(MAX_CHUNK, Math.max(64, bytes.length + 1)), info: true }) as unknown as { buffer?: Uint8Array; engine?: { bytesWritten?: number } }
        if (buffer && engine?.bytesWritten !== undefined) return engine.bytesWritten === packed.length && isSame(buffer, bytes) ? packed : undefined
      } catch {
        // the careful way decides, which gives the same answer
      }
      native = undefined
    }
    return isPackedFrom(packed, bytes) ? packed : undefined
  }
}
/** Pages and pictures are smaller; what is not, takes little time to look at again. */
const MAX_ORIGIN = 8 * 1024 * 1024
export function rememberOrigin(bytes: Uint8Array, data: Uint8Array, entry: ZipEntry): void {
  // a file that says it is packed larger than it is would fill the memory with what lies behind it
  const isKept = entry.method === 8 && entry.compressedSize <= Math.min(MAX_ORIGIN, bytes.length + 64)
  const packed = isKept ? packedBytes(data, entry) : undefined
  if (packed) origins.set(bytes, new Uint8Array(packed))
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
  if (entry.method === 0) return raw.length > maxInflated ? undefined : new Uint8Array(raw) // not slice(): a Buffer's is a view
  if (entry.method !== 8) return undefined
  const size = entry.declaredSize
  const native = (nativeInflate ??= findZlib()?.inflateRawSync ?? null)
  if (native && !damaged.has(data) && size > 0 && size <= maxInflated && size <= raw.length * MAX_DEFLATE_RATIO) {
    const room = size + 1 // the byte too many shows when there is more
    try {
      const out = native(raw, { maxOutputLength: room, chunkSize: Math.min(MAX_CHUNK, Math.max(64, room)) })
      if (out.length === size) return new Uint8Array(out)
    } catch {
      // the careful way decides
    }
    damaged.add(data)
  }
  // The said size only helps: this stops at the limit, whatever a file says of itself.
  // Without that, a small one that expands toward gigabytes would fill the memory.
  return inflate(raw, maxInflated, size > 0 && size <= raw.length * 32 ? size : undefined)
}
