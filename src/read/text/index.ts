// @abfcode/spine/text — plain-text ingestion: txt/md rips → EpubSpec → EPUB → Book.
// Reconstructive input spoke (docs/PLAN-text-ingestion.md): textToSpec is the
// primary artifact; textToEpub/textToBook are derivations through the writer
// round-trip so the displayed Book and the written file can never disagree.
import { parse, type Book } from '../../book'
import type { WriteOptions } from '../../write/model'
import { writeEpub } from '../../write/writeEpub'
import { textToSpec, type TextIngestOptions } from './textToSpec'
import type { TextInput } from './input'

export { textToSpec }
export { findChapters } from './findChapters'
export type { ChapterChoice, FoundChapter } from './chapters'
export type { TextIngestOptions, ChapterMode } from './textToSpec'
export { BUILTIN_RULES, MD_HEADING_RULE } from './rules'
export type { HeadingRule } from './rules'
export type { TextInput, TextPart } from './input'
// TextIngestOptions.onWarning is typed with these — name them from this subpath
export type { Warning, WarningCode } from '../../types'

/** Turn text into the bytes of an EPUB. Also takes the options of `writeEpub`;
 *  for a cover, or another EPUB version, use `textToSpec` and `writeEpub`. */
export function textToEpub(input: TextInput, opts?: TextIngestOptions & WriteOptions): Uint8Array<ArrayBuffer> {
  return writeEpub(textToSpec(input, opts), opts)
}

/** Turn text into a `Book`, the same that the EPUB would give. */
export function textToBook(input: TextInput, opts?: TextIngestOptions): Book {
  // the archive never leaves memory, so compressing it would be wasted
  return parse(textToEpub(input, { ...opts, compressionLevel: 0 }))
}
