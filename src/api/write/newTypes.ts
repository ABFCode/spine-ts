// The types of what is written: a new book, and what is put into a book that was read.
import type { Identifier, Metadata, Person } from '../metadata'
import type { ChapterRole, Problem } from '../types'
import type { NewBlock } from '../xhtml'

export interface WrittenEpub {
  readonly bytes: Uint8Array<ArrayBuffer>
  /** What could not be written as asked. */
  readonly problems: readonly Problem[]
}

export interface NewBook {
  metadata: NewMetadata
  /** In reading order. */
  chapters: readonly NewChapter[]
  cover?: NewImage | undefined
  /** The text of a stylesheet, for every chapter. */
  css?: string | undefined
  /** Pictures, styles, fonts. Content and styles name them by `href`. */
  files?: readonly NewFile[] | undefined
  pageDirection?: 'ltr' | 'rtl' | undefined
  /** Pages laid out like print, all of this size. */
  fixedLayout?: { width: number; height: number } | undefined
  version?: '2' | '3' | undefined
}

export interface NewMetadata {
  title: string
  authors?: readonly (string | Person)[] | undefined
  contributors?: readonly Person[] | undefined
  language?: string | undefined
  subjects?: readonly string[] | undefined
  /** Without one, the book gets one made of what is in it, which any correction changes. */
  identifiers?: readonly Identifier[] | undefined
  subtitle?: string | undefined
  publisher?: string | undefined
  published?: string | undefined
  description?: string | undefined
  rights?: string | undefined
  /** Default 2000-01-01, so that the same book gives the same bytes. */
  modified?: string | undefined
  series?: Metadata['series']
  other?: Metadata['other'] | undefined
}

export interface NewChapter {
  /** In the contents list, and as the heading above the content. '': in neither. */
  title: string
  /** May be `{ text: '' }`, of a part that only holds chapters. */
  content: Content
  /** 0 at the top, and at most one more than the chapter before. */
  depth?: number | undefined
  /** Whether the title stands above the content. Default true, unless the content begins with a heading that says the same. */
  showTitle?: boolean | undefined
  /** For links to it: `#storm`, from any chapter. */
  id?: string | undefined
  role?: ChapterRole | undefined
  language?: string | undefined
  dir?: 'ltr' | 'rtl' | undefined
  /** By `href`, besides `css`. */
  stylesheets?: readonly string[] | undefined
  pageSide?: 'left' | 'right' | 'center' | undefined
}

export type OneOf<T> = { [K in keyof T]: { [P in K]: T[P] } & { [P in Exclude<keyof T, K>]?: never } }[keyof T]

export type Content = OneOf<{
  /** An empty line between paragraphs. */
  text: string
  /** What stands inside a page, as sloppy as on the web. `href="#storm"` leads to what has that id, in any new chapter or in the book that is changed;
   *  other addresses count from the top of the book, such as `images/map.png`. A link to nothing becomes plain text, and a problem says so. */
  html: string
  blocks: readonly NewBlock[]
}>

export interface NewImage {
  bytes: Uint8Array | ArrayBuffer
  mediaType?: string | undefined
}

export interface NewFile {
  href: string
  bytes: Uint8Array | ArrayBuffer
  mediaType?: string | undefined
}
