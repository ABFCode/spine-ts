// Kindle files, read as any other book.
import { readBook } from '../book'
import { kindleToSpec } from '../read/kindle/kindleToSpec'
import type { Warning } from '../types'
import { writeEpub } from '../write/writeEpub'
import { asNewErrors } from './errors'
import type { Book } from './book'
import { BookReader, bytesIn, checkOpenOptions, detectFormat, type OpenOptions } from './openBook'
import type { Problem } from './types'

/** Reads a Kindle or Mobipocket file. Throws a `SpineError` if there is no book to read, whatever else is wrong is in `check()`. */
export function openKindle(bytes: Uint8Array | ArrayBuffer, options: OpenOptions = {}): Book {
  checkOpenOptions(options)
  const given = bytesIn(bytes, 'openKindle')
  const known: Problem[] = []
  const onWarning = ({ code, message }: Warning) => {
    const isLost = /missing|damaged|cannot decode/.test(message)
    const kind = code === 'lossy_decoding' ? 'decoding' : code === 'resource' ? 'file_lost' : code !== 'content' ? 'markup' : message.includes('limit') ? 'too_large' : 'text_lost'
    known.push({ code: kind, severity: isLost ? 'lost' : 'repaired', message })
  }
  return asNewErrors(() => {
    const spec = kindleToSpec(given, { onWarning, isCutAtLimit: true, ...(options.maxTextBytes && { maxInflatedBytes: options.maxTextBytes }) })
    const book = readBook(writeEpub(spec, { compressionLevel: 0 }), { blockAttributes: true, ...(options.maxUnpackedFileBytes && { maxInflatedBytes: options.maxUnpackedFileBytes }) }, true)
    // a file without a list has the headings in its pages, as an EPUB without one
    const headings = spec.toc ? [] : book.deriveTocFromHeadings()
    if (headings.length > 0) book.toc = headings
    return new BookReader(book, 'kindle', known)
  }, (code) => (code === 'unsupported_format' && detectFormat(given) === 'unknown' ? 'not_a_book' : undefined))
}

