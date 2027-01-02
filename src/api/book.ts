// What an app sees of a book that was read. Made by `openBook` and `openKindle`.
import type { Bookmark } from './bookmark'
import type { EpubPackage } from './epub'
import type { Metadata } from './metadata'
import type { Passage, PassageOptions } from './passages'
import type { Place, Span } from './place'
import type { Match, SearchOptions } from './search'
import type { Block, BookFile, Chapter, HtmlOptions, LeafBlock, Problem, TextOptions } from './types'

export interface Book {
  readonly format: 'epub' | 'kindle'
  readonly metadata: Metadata
  /** 'rtl': pages turn as in manga and Hebrew books. */
  readonly pageDirection: 'ltr' | 'rtl' | 'default'
  /** The whole book, from the first letter to the last. */
  readonly span: Span
  /** The contents list, all levels in one list, in order: parts, chapters, sections. Text that no entry leads to is in it too, with the title '': what stands
   *  before the first entry, and at the end files outside the reading order, such as notes. No book says which entry people call "Chapter 3": go by `title`, not by number.
   *  A book without a contents list has the headings in its pages instead, and one with neither has a chapter for each file, with the title ''.
   *  Chapters that the list leaves out, as those of a novel in a collection, stand below its entry if their titles count: “Chapter 1”, “II.”. To find them, very long entries are read.
   *  Made without reading the other pages: `whole`, `own`, and `role` of a chapter read what they need when they are asked for. */
  readonly chapters: readonly Chapter[]

  /** The content of a block, a passage, `chapter.whole`, or any other span: as a tree, as on the page. A block that begins or ends outside is cut. */
  blocks(span: Span): readonly Block[]
  /** The content of a span without the lists, quotes, and tables around it: paragraphs, headings, figures, and the like in order, and every caption. */
  leafBlocks(span: Span): readonly LeafBlock[]
  /** The content of a span as plain text. */
  text(span: Span, options?: TextOptions): string
  /** The content of a span as HTML to show on a screen; for a new book use `blocks`. Safe: no scripts, no ids or styles of the book, and only web, mail, and book addresses.
   *  Each leaf block has its place in `data-place`, and `data-note` if it is of a note. A link inside the book has its address in `data-href`, and `data-note-link` if it is the number of a note. */
  html(span: Span, options?: HtmlOptions): string
  /** Pieces for search and AI. None has text of two chapters. */
  passages(options?: PassageOptions): readonly Passage[]
  /** Where these words stand one after another, whatever their case, accents, quotation marks, and white space. Within one leaf block. All, if `limit` does not say otherwise. None for ''. */
  search(words: string, options?: SearchOptions): readonly Match[]

  /** What a link of the book leads to: the block or blocks of the element with its `#id`; if that is part of a paragraph or shows nothing,
   *  the block it stands in, or the next that shows something. Without an `#id` it is the whole file. If the file
   *  has no such id, it is a span with nothing in it, at the start of the file.
   *  Undefined: no such file, or a web address. */
  targetOf(href: string): Span | undefined
  /** The whole leaf block that a place is in: the paragraph around a search hit. Undefined behind the last one of a file. */
  blockAt(place: Place): LeafBlock | undefined
  /** The innermost one, out of `chapters`. Of several that begin at one place, the one with the text. */
  chapterAt(place: Place): Chapter
  /** The page of the printed book that a place is on, such as '12' or 'xiv', if the EPUB knows; of a span over several, '12–13'. */
  printedPageAt(at: Place | Span): string | undefined
  /** From 0 to 1. */
  progressAt(place: Place): number
  placeAt(progress: number): Place

  /** The words of a place or span, to store and find again: as exact as a place in the same file, and also in another edition or by a later Spine. Of a word or two,
   *  what stands around them has to be there too. */
  bookmark(at: Place | Span): Bookmark
  /** Undefined if its words are not there, or are among other words: `book.placeAt(bookmark.progress)` is near. */
  locate(bookmark: Bookmark): Span | undefined

  /** A picture, style, or font: a new copy each time. */
  file(href: string): BookFile | undefined
  cover(): BookFile | undefined

  /** False: a part of the file is missing, as after a download that stopped, or pages that the book lists are not in it. Known at once, without reading the book.
   *  True does not say that nothing is damaged: for that, and for what is missing, see `check()`. */
  readonly isComplete: boolean
  /** Reads the whole book, once, and gives all that is wrong with it. `[]`: nothing. */
  check(): readonly Problem[]
  /** The EPUB itself. Of a Kindle book, the one that Spine made of it. */
  readonly epub: EpubPackage
}
