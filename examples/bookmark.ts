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
  const all = book.spine.map((_, i) => i)
  // the page of that name, then all: the pages may be cut in another way, under the old names
  for (const pages of page >= 0 ? [[page], all] : [all]) {
    let best: Position | undefined
    let distance = Infinity
    for (const spineIndex of text === '' ? [] : pages) {
      const blocks = book.blocks(spineIndex)
      blocks.forEach((_, blockIndex) => {
        if (textAt(book, { spineIndex, blockIndex }) !== text) return
        const away = Math.abs(blockIndex / blocks.length - part) // "* * *" is there many times
        if (away < distance) [best, distance] = [{ spineIndex, blockIndex }, away]
      })
    }
    if (best) return best
  }
  const spineIndex = Math.max(page, 0)
  const last = Math.max(book.blocks(spineIndex).length - 1, 0)
  return { spineIndex, blockIndex: Math.min(Math.round(part * (last + 1)), last) }
}
