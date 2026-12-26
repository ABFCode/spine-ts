// @abfcode/spine/write — EPUB writing/serialization. Subpath entry point;
// importing the parser alone never loads this module.
export { writeEpub } from './writeEpub'
// the write surface is typed with Warning/WarningCode (WriteOptions.onWarning)
// — consumers of this subpath alone must be able to name them
export type { RefinedProperty, Refinement, Warning, WarningCode } from '../types'
export { blocksToXhtml, relativizeHref, textToParagraphBlocks } from './xhtmlWriter'
export type { XhtmlWriterOptions } from './xhtmlWriter'
export { bookToSpec } from './fromBook'
export type { BookToSpecOptions } from './fromBook'
export { extractDocumentMetadata } from './documentMetadata'
export type { DocumentMetadata } from './documentMetadata'
export type {
  EpubSpec,
  EpubTarget,
  WriteMetadata,
  WriteMetaValue,
  WriteTitle,
  WritePerson,
  WriteIdentifier,
  WriteCollection,
  WriteLink,
  DublinCoreElement,
  ChapterSpec,
  ChapterContent,
  InlineStyleSpec,
  DocumentLinkSpec,
  DocumentMetaSpec,
  ContainerEntrySpec,
  ResourceSpec,
  CoverSpec,
  TocEntrySpec,
  WriteOptions,
} from './model'
