// Port of container.go + the zip layer (Go's zip.Reader/indexZipFiles/openZipPath),
// backed by fflate.
import { unzipSync, strFromU8 } from 'fflate'
import { posixClean } from './util'
import { parseXmlLenient, elementsByLocal, attr } from './minidom'
import { ErrEmptyInput, ErrMissingContainer, ErrNoRootfile, SpineError } from './errors'

/** Decode file bytes to text, honoring UTF-16/UTF-8 BOMs (default UTF-8). */
export function decodeText(b: Uint8Array): string {
  if (b.length >= 2) {
    if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b)
    if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b)
  }
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) {
    return strFromU8(b.subarray(3))
  }
  return strFromU8(b)
}

/**
 * EPUB archive with clean-path lookup and lazy decompression: the
 * constructor only indexes the central directory; entries are inflated on
 * first access and cached. Never-touched resources (typically images) stay
 * compressed in the original buffer.
 */
export class Archive {
  readonly names: string[] = []
  private data: Uint8Array
  /** clean path -> original zip entry name */
  private entryByClean = new Map<string, string>()
  /** clean path -> decompressed bytes */
  private cache = new Map<string, Uint8Array>()

  constructor(bytes: Uint8Array) {
    if (!bytes || bytes.byteLength === 0) throw ErrEmptyInput
    this.data = bytes
    try {
      unzipSync(bytes, {
        filter: (f) => {
          if (!f.name.endsWith('/')) this.names.push(f.name)
          return false // index only — nothing is inflated here
        },
      })
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e)
      throw new SpineError('invalid_zip', `invalid zip: ${detail}`, { cause: e })
    }
    for (const name of this.names) {
      const key = this.key(name)
      if (!this.entryByClean.has(key)) this.entryByClean.set(key, name)
    }
  }

  private key(p: string): string {
    return posixClean(p.replace(/^\//, ''))
  }

  has(p: string): boolean {
    return this.entryByClean.has(this.key(p))
  }

  bytes(p: string): Uint8Array | undefined {
    const key = this.key(p)
    const cached = this.cache.get(key)
    if (cached) return cached
    const entry = this.entryByClean.get(key)
    if (entry === undefined) return undefined
    let out: Uint8Array | undefined
    try {
      out = unzipSync(this.data, { filter: (f) => f.name === entry })[entry]
    } catch {
      return undefined
    }
    if (out) this.cache.set(key, out)
    return out
  }

  text(p: string): string | undefined {
    const b = this.bytes(p)
    return b === undefined ? undefined : decodeText(b)
  }
}

const CONTAINER_PATH = 'META-INF/container.xml'

/** Port of parseContainer — returns cleaned OPF rootfile paths. */
export function parseContainer(
  archive: Archive,
  warn?: (code: string, message: string, path: string) => void,
): string[] {
  const xml = archive.text(CONTAINER_PATH)
  if (xml === undefined) throw ErrMissingContainer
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
  if (paths.length === 0) throw ErrNoRootfile
  return paths
}

/** Port of findOPFs — scan the archive for *.opf (fallback path). */
export function findOpfs(archive: Archive): string[] {
  return archive.names.filter((n) => n.toLowerCase().endsWith('.opf'))
}
