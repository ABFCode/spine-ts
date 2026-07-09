// @abfcode/spine/write — EPUB writing/serialization. Subpath entry point;
// importing the parser alone never loads this module.
export { writeEpub } from './writeEpub'
export { blocksToXhtml, relativizeHref, textToParagraphBlocks } from './xhtmlWriter'
export type { XhtmlWriterOptions } from './xhtmlWriter'
export { bookToSpec } from './fromBook'
export type { BookToSpecOptions } from './fromBook'
export type {
  EpubSpec,
  WriteMetadata,
  WriteMetaValue,
  WriteTitle,
  WritePerson,
  WriteIdentifier,
  WriteCollection,
  ChapterSpec,
  ChapterContent,
  ResourceSpec,
  CoverSpec,
  TocEntrySpec,
  WriteOptions,
} from './model'
