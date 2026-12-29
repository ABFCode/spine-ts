// Everything that an app may ask of a book, for damaged and hostile ones: nothing of it may throw or hang.
import type { Book } from '../src/api/openBook'

export function exerciseBook(book: Book): void {
  for (const { own, whole } of book.chapters.slice(0, 20)) {
    book.text(own)
    book.html(own)
    book.leafBlocks(whole).slice(0, 5).forEach((block) => book.locate(JSON.parse(JSON.stringify(book.bookmark(block.start)))))
  }
  book.passages({ maxSize: 2000 })
  book.search('the', { limit: 5 })
  book.cover()
  for (const progress of [0, 0.5, 1]) {
    const place = book.placeAt(progress)
    book.progressAt(place)
    book.chapterAt(place)
    book.printedPageAt(place)
  }
  book.check()
  JSON.stringify([book.metadata, book.chapters, book.epub.documents, book.epub.files, book.epub.toc])
}
