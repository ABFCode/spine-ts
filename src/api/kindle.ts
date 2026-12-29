// Kindle files, read as any other book.
import { readBook } from '../book'
import { kindleToSpec } from '../read/kindle/kindleToSpec'
import type { Warning } from '../types'
import { writeEpub } from '../write/writeEpub'
import { asNewErrors } from './errors'
import type { Book } from './book'
import { BookReader, bytesIn, checkOpenOptions, type OpenOptions } from './openBook'
import type { Problem } from './types'

/** Reads a Kindle or Mobipocket file. Throws a `SpineError` if there is no book to read, whatever else is wrong is in `check()`. */
export function openKindle(bytes: Uint8Array | ArrayBuffer, options: OpenOptions = {}): Book {
  checkOpenOptions(options)
  const given = bytesIn(bytes, 'openKindle')
  if (given[0] === 0x50 && given[1] === 0x4b) asNewErrors.wrongFormat('this is no Kindle file but a zip archive, such as an EPUB: see openBook')
  const known: Problem[] = []
  const onWarning = ({ code, message }: Warning) => {
    const isLost = /missing|damaged|cannot decode/.test(message)
    known.push({ code: code === 'lossy_decoding' ? 'decoding' : code === 'resource' ? 'file_lost' : 'markup', severity: isLost ? 'lost' : 'repaired', message })
  }
  return asNewErrors(() => {
    const epub = writeEpub(kindleToSpec(given, { onWarning, ...(options.maxTextLength && { maxInflatedBytes: options.maxTextLength }) }), { compressionLevel: 0 })
    return new BookReader(readBook(epub, { blockAttributes: true, ...(options.maxUnpackedFileBytes && { maxInflatedBytes: options.maxUnpackedFileBytes }) }, true), 'kindle', known)
  })
}

