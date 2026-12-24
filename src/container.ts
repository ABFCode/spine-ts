// Port of container.go + the zip layer (Go's zip.Reader/indexZipFiles/openZipPath),
// backed by fflate.
import { strFromU8 } from 'fflate'
import { canonicalEntryPath, posixClean } from './util'
import { parseXmlLenient, elementsByLocal, attr } from './minidom'
import { readCentralDirectory, readEntry, type ZipEntry } from './zip'
import type { WarningCode } from './types'
import { SpineError } from './errors'

// Manual UTF-16 decode (surrogate pairs survive as code units) — no
// TextDecoder, which minimal runtimes like Hermes lack. Odd-length input
// drops the trailing half code unit (lenient; callers with a warning channel
// should check parity themselves).
export function decodeUtf16(b: Uint8Array, littleEndian: boolean, start: number): string {
  const units: number[] = []
  let s = ''
  for (let i = start; i + 1 < b.length; i += 2) {
    units.push(littleEndian ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1])
    if (units.length >= 4096) {
      s += String.fromCharCode.apply(null, units)
      units.length = 0
    }
  }
  if (units.length > 0) s += String.fromCharCode.apply(null, units)
  return s
}

/** Where a page's `<meta>` names its encoding: start, end. */
export function metaCharset(source: string): [number, number] | undefined {
  const head = source.slice(0, 2048).toLowerCase()
  for (let at = head.indexOf('<meta'); at !== -1; at = head.indexOf('<meta', at + 1)) {
    const end = head.indexOf('>', at)
    const found = /charset\s*=\s*["']?([\w.:-]+)/.exec(head.slice(at, end === -1 ? undefined : end))
    if (!found) continue
    const stop = at + found.index + found[0].length
    return [stop - found[1].length, stop]
  }
  return undefined
}

/** The older encoding a file names, when it is not UTF-8 as EPUB requires. */
function legacyDecoder(b: Uint8Array): TextDecoder | undefined {
  if (typeof TextDecoder !== 'function') return undefined
  let head = ''
  for (let i = 0; i < 2048 && i < b.length; i++) head += String.fromCharCode(b[i])
  const meta = metaCharset(head)
  const label =
    /^\s*<\?xml\s[^>]*\sencoding\s*=\s*["']([\w.:-]+)/i.exec(head)?.[1] ??
    (meta && head.slice(...meta)) ??
    /^@charset "([\w.:-]+)"/i.exec(head)?.[1]
  if (label === undefined || /^utf/i.test(label)) return undefined
  try {
    return new TextDecoder(label)
  } catch {
    return undefined // a name nobody knows
  }
}

/** Decode file bytes to text: by its byte-order mark, as UTF-8, or in the older
 *  encoding it names. */
export function decodeText(b: Uint8Array): string {
  if (b.length >= 2) {
    if (b[0] === 0xff && b[1] === 0xfe) return decodeUtf16(b, true, 2)
    if (b[0] === 0xfe && b[1] === 0xff) return decodeUtf16(b, false, 2)
  }
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) {
    return strFromU8(b.subarray(3))
  }
  const text = strFromU8(b)
  return text.includes('\ufffd') ? (legacyDecoder(b)?.decode(b) ?? text) : text
}

/** Is this file in an older encoding that it names? Many name one they do not use. */
export function isLegacyEncoded(b: Uint8Array): boolean {
  return legacyDecoder(b) !== undefined && strFromU8(b).includes('\ufffd')
}

/**
 * EPUB archive with clean-path lookup and lazy decompression: the
 * constructor only indexes the central directory; entries are inflated on
 * access. Text is kept for the next reader; bytes are inflated afresh each
 * time, because the caller owns them and may transfer or change them.
 */
export class Archive {
  readonly names: string[] = []
  private data: Uint8Array
  private maxInflatedBytes?: number
  /** clean path -> central directory entry */
  private entryByClean = new Map<string, ZipEntry>()
  /** canonical href path -> entry, for names an href spells differently */
  private entryByCanonical = new Map<string, ZipEntry>()
  /** decompressed bytes of entries read as text; never handed out */
  private textBytes = new Map<ZipEntry, Uint8Array<ArrayBuffer>>()

  constructor(bytes: Uint8Array, maxInflatedBytes?: number) {
    if (!bytes || bytes.byteLength === 0) throw new SpineError('empty_input', 'empty input')
    this.data = bytes
    this.maxInflatedBytes = maxInflatedBytes
    for (const entry of readCentralDirectory(bytes)) {
      if (entry.name.endsWith('/')) continue // directory entries
      this.names.push(entry.name)
      const key = this.key(entry.name)
      if (!this.entryByClean.has(key)) this.entryByClean.set(key, entry)
      const canonical = canonicalEntryPath(entry.name)
      if (!this.entryByCanonical.has(canonical)) this.entryByCanonical.set(canonical, entry)
    }
  }

  // The exact name wins; then the percent-decoded one. Both directions occur:
  // `my%20pic.png` for the entry `my pic.png` (correct), and packagers that
  // store the escaped name itself.
  private entry(p: string): ZipEntry | undefined {
    return this.entryByClean.get(this.key(p)) ?? this.entryByCanonical.get(canonicalEntryPath(p))
  }

  private key(p: string): string {
    return posixClean(p.replace(/^\//, ''))
  }

  has(p: string): boolean {
    return this.entry(p) !== undefined
  }

  /** The size in the archive: unlike the declared full size, it is real. */
  compressedSize(p: string): number {
    return this.entry(p)?.compressedSize ?? 0
  }

  bytes(p: string): Uint8Array<ArrayBuffer> | undefined {
    const entry = this.entry(p)
    if (entry === undefined) return undefined
    const cached = this.textBytes.get(entry)
    return cached ? new Uint8Array(cached) : readEntry(this.data, entry, this.maxInflatedBytes)
  }

  text(p: string): string | undefined {
    const entry = this.entry(p)
    if (entry === undefined) return undefined
    const b = this.textBytes.get(entry) ?? readEntry(this.data, entry, this.maxInflatedBytes)
    if (b === undefined) return undefined
    this.textBytes.set(entry, b)
    return decodeText(b)
  }
}

const CONTAINER_PATH = 'META-INF/container.xml'

/** Port of parseContainer — returns cleaned OPF rootfile paths. */
export function parseContainer(
  archive: Archive,
  warn?: (code: WarningCode, message: string, path: string) => void,
): string[] {
  const xml = archive.text(CONTAINER_PATH)
  if (xml === undefined) throw new SpineError('missing_container', 'missing container')
  const { root, errors } = parseXmlLenient(xml)
  if (!root) {
    throw new SpineError('malformed_container', `malformed container.xml: ${errors[0] ?? 'no root'}`)
  }
  if (errors.length > 0) {
    warn?.('container', `malformed XML recovered: ${errors[0]}`, CONTAINER_PATH)
  }
  const paths: string[] = []
  for (const rf of elementsByLocal(root, 'rootfile')) {
    const full = attr(rf, 'full-path')
    if (!full) continue
    paths.push(posixClean(full.replace(/^\//, '')))
  }
  if (paths.length === 0) throw new SpineError('no_rootfile', 'no rootfile found')
  return paths
}

/** Port of findOPFs — scan the archive for *.opf (fallback path). */
export function findOpfs(archive: Archive): string[] {
  return archive.names.filter((n) => n.toLowerCase().endsWith('.opf'))
}
