// Port of container.go + the zip layer (Go's zip.Reader/indexZipFiles/openZipPath).
import { canonicalEntryPath, posixClean } from './util'
import { parseXmlLenient, elementsByLocal, attr } from './minidom'
import { crc32 } from './crc32'
import { findZlib, hasHole, isCutOff, MAX_INFLATED_BYTES, readCentralDirectory, readEntry, rememberOrigin, type ZipEntry } from './zip'
import { decodeUtf8 } from './utf8'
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
  // offsets into the source itself: lowercasing makes 'İ' longer
  const head = source.slice(0, 2048)
  const metas = /<meta\s/gi
  for (let meta = metas.exec(head); meta; meta = metas.exec(head)) {
    const end = head.indexOf('>', meta.index)
    const tag = head.slice(meta.index, end === -1 ? undefined : end)
    if (!/^<meta\s+charset\s*=/i.test(tag) && !/http-equiv\s*=\s*["']?content-type/i.test(tag)) continue
    const found = /charset\s*=\s*["']?([\w.:-]+)/i.exec(tag)
    if (!found) continue
    const stop = meta.index + found.index + found[0].length
    return [stop - found[1].length, stop]
  }
  return undefined
}

/** The older encoding a file names, when it is not UTF-8 as EPUB requires. */
function legacyDecoder(b: Uint8Array): TextDecoder | undefined {
  if (typeof TextDecoder !== 'function') return undefined
  const head = String.fromCharCode.apply(null, b.subarray(0, 2048) as unknown as number[])
  const meta = metaCharset(head)
  const label =
    /^\s*<\?xml\s[^>]*\sencoding\s*=\s*["']([\w.:-]+)/i.exec(head)?.[1] ??
    (meta && head.slice(...meta)) ??
    /^@charset "([\w.:-]+)"/i.exec(head)?.[1]
  if (label === undefined || /^(?:utf|(?:cs)?unicode|ucs|iso-10646|x-user)/i.test(label)) return undefined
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
  // XML in UTF-16 without a mark starts with `<` and a zero byte
  if (b.length >= 4 && b[0] === 0x3c && b[1] === 0 && b[3] === 0) return decodeUtf16(b, true, 0)
  if (b.length >= 4 && b[0] === 0 && b[1] === 0x3c && b[2] === 0) return decodeUtf16(b, false, 0)
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) {
    return decodeUtf8(b.subarray(3))
  }
  const text = decodeUtf8(b)
  return isUtf8(b, text) ? text : (legacyDecoder(b)?.decode(b) ?? text)
}

/** Many pages name an older encoding but are UTF-8, some with a flaw or with
 *  a real U+FFFD left by an earlier conversion. In another encoding, few
 *  letters beyond ASCII make sense as UTF-8. */
function isUtf8(b: Uint8Array, text: string): boolean {
  if (!text.includes('\ufffd')) return true
  let flaws = text.split('\ufffd').length - 1
  for (let i = b.indexOf(0xef); i !== -1; i = b.indexOf(0xef, i + 1)) if (b[i + 1] === 0xbf && b[i + 2] === 0xbd) flaws--
  if (flaws === 0) return true
  let letters = 0
  for (const c of text) if (c > '\u007f' && c !== '\ufffd') letters++
  return letters > flaws
}

/** Is this file in an older encoding that it names? Many name one they do not use. */
export function isLegacyEncoded(b: Uint8Array): boolean {
  return !isUtf8(b, decodeUtf8(b)) && legacyDecoder(b) !== undefined
}

/**
 * EPUB archive with clean-path lookup and lazy decompression: the
 * constructor only indexes the central directory; entries are inflated on
 * access. Text is kept for the next reader, until its blocks are made; bytes are inflated afresh each
 * time, because the caller owns them and may transfer or change them.
 */
export class Archive {
  readonly names: string[] = []
  /** The end of the archive is missing, and files with it. */
  readonly isCutOff: boolean
  /** Nothing is missing, as far as that shows without unpacking anything. */
  get isWhole(): boolean {
    return !this.isCutOff && !hasHole(this.data, this.entries)
  }
  private data: Uint8Array
  private maxInflatedBytes?: number
  /** clean path -> central directory entry */
  private entryByClean = new Map<string, ZipEntry>()
  private entries: ZipEntry[] = []
  /** Has any name a character that an href writes differently? */
  private hasEscapes = false
  /** canonical href path -> entry, for names an href spells differently; made
   *  when a name is not found */
  private entryByCanonical?: Map<string, ZipEntry>
  /** the same with composed letters, made when a name is not found */
  private entryByComposed?: Map<string, ZipEntry>
  /** decompressed bytes of entries read as text; never handed out */
  private textBytes = new Map<ZipEntry, Uint8Array<ArrayBuffer>>()
  /** All text read so far, also what is no longer kept: blocks are made from it. */
  private textTotal = 0
  private counted = new Set<ZipEntry>()

  /** @param maxText for all text of a book together, since it is kept */
  constructor(bytes: Uint8Array, maxInflatedBytes?: number, private maxText = Math.max(MAX_INFLATED_BYTES, maxInflatedBytes ?? 0)) {
    if (!bytes || bytes.byteLength === 0) throw new SpineError('empty_input', 'empty input')
    this.data = bytes
    this.maxInflatedBytes = maxInflatedBytes
    const entries = readCentralDirectory(bytes)
    this.isCutOff = isCutOff(bytes)
    // old Windows tools write `OEBPS\\ch1.xhtml`
    const names = new Set(entries.map(({ name }) => name))
    for (const entry of entries) {
      if (!entry.name.includes('\\')) continue
      this.entryByClean.set(this.key(entry.name), entry) // `a%5Cb.xhtml` names it so
      const name = entry.name.replace(/\\/g, '/')
      if (!names.has(name)) entry.name = name
    }
    for (const entry of entries) {
      if (entry.name.endsWith('/')) continue // directory entries
      this.names.push(entry.name)
      this.entries.push(entry)
      this.hasEscapes ||= /[%#?:]/.test(entry.name)
      const key = this.key(entry.name)
      if (!this.entryByClean.has(key)) this.entryByClean.set(key, entry)
    }
  }

  // The exact name wins; then the percent-decoded one. Both directions occur:
  // `my%20pic.png` for the entry `my pic.png` (correct), and packagers that
  // store the escaped name itself.
  private entry(p: string): ZipEntry | undefined {
    const key = this.key(p)
    const exact = this.entryByClean.get(key)
    if (exact) return exact
    const canonical = canonicalEntryPath(p)
    if (canonical === key && !this.hasEscapes) return this.composed(p) // no name is spelled in two ways
    return this.byCanonical().get(canonical) ?? this.composed(p)
  }

  private byCanonical(): Map<string, ZipEntry> {
    if (!this.entryByCanonical) {
      this.entryByCanonical = new Map()
      for (const entry of this.entries) {
        const canonical = canonicalEntryPath(entry.name)
        if (!this.entryByCanonical.has(canonical)) this.entryByCanonical.set(canonical, entry)
      }
    }
    return this.entryByCanonical
  }

  /** macOS writes `é` as two characters in the names of files, and an href as one. */
  private composed(p: string): ZipEntry | undefined {
    const canonical = canonicalEntryPath(p)
    if (!/[^\0-\x7f]/.test(canonical)) return undefined
    this.entryByComposed ??= new Map([...this.byCanonical()].reverse().map(([name, entry]) => [name.normalize('NFC'), entry]))
    return this.entryByComposed.get(canonical.normalize('NFC'))
  }

  private key(p: string): string {
    return posixClean(p.replace(/^\//, ''))
  }

  has(p: string): boolean {
    return this.entry(p) !== undefined
  }

  /** The same for all names of one file, whether spelled or listed differently. */
  identity(p: string): number | string {
    return this.entry(p)?.offset ?? p
  }

  /** The size in the archive: unlike the declared full size, it is real. */
  compressedSize(p: string): number {
    return this.entry(p)?.compressedSize ?? 0
  }

  bytes(p: string): Uint8Array<ArrayBuffer> | undefined {
    const entry = this.entry(p)
    if (entry === undefined) return undefined
    const cached = this.textBytes.get(entry)
    const bytes = cached ? new Uint8Array(cached) : readEntry(this.data, entry, this.maxInflatedBytes)
    if (bytes) rememberOrigin(bytes, this.data, entry)
    return bytes
  }

  text(p: string): string | undefined {
    const entry = this.entry(p)
    if (entry === undefined) return undefined
    let b = this.textBytes.get(entry)
    if (!b) {
      const isNew = !this.counted.has(entry)
      if (isNew && this.textTotal > this.maxText) return undefined
      b = readEntry(this.data, entry, this.maxInflatedBytes)
      if (b === undefined) return undefined
      if (isNew) {
        this.textTotal += b.length
        if (this.textTotal > this.maxText) return undefined
        this.counted.add(entry)
      }
      this.textBytes.set(entry, b)
    }
    return decodeText(b)
  }

  /** Why a file that is asked for does not come. */
  whyLost(p: string): 'missing' | 'too_large' | 'damaged' {
    const entry = this.entry(p)
    if (entry === undefined) return 'missing'
    const isTooLarge = entry.declaredSize > (this.maxInflatedBytes ?? MAX_INFLATED_BYTES) || (!this.counted.has(entry) && this.textTotal > this.maxText)
    return isTooLarge ? 'too_large' : 'damaged'
  }

  /** Are the bytes of a file those that were packed? A file that unpacks may still have wrong letters. */
  isIntact(p: string): boolean {
    const entry = this.entry(p)
    const bytes = entry && (this.textBytes.get(entry) ?? readEntry(this.data, entry, this.maxInflatedBytes))
    return !bytes || entry.crc === 0 || (findZlib()?.crc32 ?? crc32)(bytes) === entry.crc
  }

  /** Nobody is likely to read this text again; who does, waits a little longer. */
  release(p: string): void {
    const entry = this.entry(p)
    if (entry) this.textBytes.delete(entry)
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
