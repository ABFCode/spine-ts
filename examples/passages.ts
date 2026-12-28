// Passages of a book for search and retrieval: each with its chapter, its page, and
// some text of the one before it.
import { comparePositions, flattenToc, indexAt, type Book, type Chunk } from '@abfcode/spine'

export interface Passage extends Chunk {
  chapter: string
  /** The number of the printed page, if the book has them. */
  page: string | undefined
  /** The end of the passage before, in the same chapter. */
  before: string
}

export function passagesOf(book: Book, maxChars = 1500, overlap = 200): Passage[] {
  const chapters = book.chapters()
  const chunks = book.chunks({ mode: 'size', maxChars, splitAtChapters: true, text: { imagePlaceholder: '' } })
  // where each printed page starts, in the order of the text
  const pages = flattenToc(book.pageList)
    .flatMap(({ label, href }) => {
      const start = book.resolveAnchor(href)
      return start && (start.id || !href.includes('#')) ? [{ label, start }] : []
    })
    .sort((a, b) => comparePositions(a.start, b.start))
  let turned = 0
  let above: { chapter: number; text: string } | undefined

  return chunks.map((chunk) => {
    const chapter = indexAt(chapters, chunk.start)
    while (turned < pages.length && comparePositions(pages[turned].start, chunk.start) <= 0) turned++
    // whole words of the end of the last passage
    const last = above?.chapter === chapter ? above.text : ''
    const before = last.length > overlap ? last.slice(last.length - overlap).replace(/^\S*\s+/, '') : last
    above = { chapter, text: chunk.text }
    return { ...chunk, chapter: chapters[chapter]?.title ?? '', page: pages[turned - 1]?.label, before }
  })
}
