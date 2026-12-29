// @abfcode/spine — reads ebooks, by chapters and places in the text.
export { VERSION } from './version'
export { detectFormat, openBook } from './api/openBook'
export type { OpenOptions } from './api/openBook'
export type { Book } from './api/book'
export { isPlace, offsetIn, spanIn } from './api/place'
export type { Place, Span } from './api/place'
export { isSpineError } from './api/errors'
export type { ErrorCode, SpineError } from './api/errors'
export type { Bookmark } from './api/bookmark'
export type { Match, SearchOptions } from './api/search'
export type { Passage, PassageOptions } from './api/passages'
export type { Identifier, Metadata, Person } from './api/metadata'
export type { EpubDocument, EpubFile, EpubPackage, MetadataElement, TocEntry } from './api/epub'
export type {
  Block, BlockBase, BlockQuote, BookFile, Chapter, ChapterRole, Figure, Heading, HtmlOptions, ImageInline, Inline, InlineBase, LeafBlock, List, ListItem, Missing,
  Paragraph, Preformatted, Problem, ProblemCode, Rule, Table, TableCell, TableRow, TextBlock, TextInline, TextOptions,
} from './api/types'
