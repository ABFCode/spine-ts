// @abfcode/spine/text — plain-text ingestion: txt/md rips → EpubSpec → EPUB → Book.
// Reconstructive input spoke (docs/PLAN-text-ingestion.md): textToSpec is the
// primary artifact; textToEpub/textToBook are derivations through the writer
// round-trip so the displayed Book and the written file can never disagree.
import { parse, type Book } from '../../book'
import { writeEpub } from '../../write/writeEpub'
import { textToSpec, type TextIngestOptions } from './textToSpec'
import type { TextInput } from './input'

export { textToSpec }
export { findChapters } from './findChapters'
export type { ChapterChoice, FoundChapter } from './chapters'
export type { TextIngestOptions, ChapterMode } from './textToSpec'
export { BUILTIN_RULES, MD_HEADING_RULE } from './rules'
export type { HeadingRule } from './rules'
export type { Segment } from './split'
export type { TextInput, TextPart } from './input'
// TextIngestOptions.onWarning is typed with these — name them from this subpath
export type { Warning, WarningCode } from '../../types'

/** Ingest text and write it straight to EPUB bytes. */
export function textToEpub(input: TextInput, opts?: TextIngestOptions): Uint8Array<ArrayBuffer> {
  return writeEpub(textToSpec(input, opts))
}

/** Ingest text into a parsed Book (via the writeEpub → parse round-trip).
 *  The intermediate zip never leaves memory, so it defaults to stored
 *  (level 0) instead of the writer's DEFLATE level 6 — compressing bytes
 *  that are inflated microseconds later is pure waste on large novels. An
 *  explicit opts.write.compressionLevel still wins. */
export function textToBook(input: TextInput, opts?: TextIngestOptions): Book {
  return parse(textToEpub(input, { ...opts, write: { compressionLevel: 0, ...opts?.write } }))
}
