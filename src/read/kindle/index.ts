// @abfcode/spine/kindle — Kindle and Mobipocket files → EpubSpec → EPUB → Book.
// Like text import, everything goes through the spec and the writer, so that the
// Book shown and the file written can never disagree.
import { parse, type Book } from '../../book'
import type { WriteOptions } from '../../write/model'
import { writeEpub } from '../../write/writeEpub'
import { kindleToSpec, type KindleOptions } from './kindleToSpec'

export { kindleToSpec }
export type { KindleOptions }
export type { Warning, WarningCode } from '../../types'

/** Turn a Kindle file into the bytes of an EPUB. Also takes the options of
 *  `writeEpub`; to change the book on the way, use `kindleToSpec`. */
export function kindleToEpub(bytes: Uint8Array | ArrayBuffer, options?: KindleOptions & WriteOptions): Uint8Array<ArrayBuffer> {
  return writeEpub(kindleToSpec(bytes, options), options)
}

/** Read a Kindle file as a `Book`, the same that the EPUB would give. */
export function kindleToBook(bytes: Uint8Array | ArrayBuffer, options?: KindleOptions): Book {
  // the archive never leaves memory, so compressing it would be wasted
  return parse(kindleToEpub(bytes, { ...options, compressionLevel: 0 }))
}
