// A place in a book that a later version of Spine finds again. A `Position` counts
// blocks, and a version that reads a book better may count them in another way.
import { blockToText, type Book, type Position } from '@abfcode/spine'

export interface Bookmark {
  /** The page, as a file in the book. */
  href: string
  /** How the text at this place begins. */
  text: string
  /** How far into the page it is, from 0 to 1. */
  part: number
}

const LENGTH = 80
const textAt = (book: Book, { spineIndex, blockIndex }: Position): string => {
  const block = book.blocks(spineIndex)[blockIndex]
  return block ? blockToText(block, { includeListMarkers: false }).replace(/\s+/g, ' ').slice(0, LENGTH) : ''
}

export function makeBookmark(book: Book, at: Position): Bookmark {
  const count = book.blocks(at.spineIndex).length
  return { href: book.spine[at.spineIndex]?.href ?? '', text: textAt(book, at), part: count ? at.blockIndex / count : 0 }
}

export function findBookmark(book: Book, { href, text, part }: Bookmark): Position {
  const page = book.spine.findIndex((item) => item.href === href)
  const pages = page >= 0 ? [page] : book.spine.map((_, i) => i) // the pages are cut in another way
  let best: Position | undefined
  let distance = Infinity
  for (const spineIndex of pages) {
    const blocks = book.blocks(spineIndex)
    blocks.forEach((_, blockIndex) => {
      if (text === '' || textAt(book, { spineIndex, blockIndex }) !== text) return
      const away = Math.abs(blockIndex / blocks.length - part) // "* * *" is there many times
      if (away < distance) [best, distance] = [{ spineIndex, blockIndex }, away]
    })
  }
  const spineIndex = Math.max(page, 0)
  return best ?? { spineIndex, blockIndex: Math.floor(part * book.blocks(spineIndex).length) }
}
