// The passages of a book as records for a vector database, each with what a citation needs.
import type { Book, Place } from '@abfcode/spine'

export interface PassageRecord {
  bookId: string
  /** Its key within the book: records sort as the text does. */
  start: Place
  end: Place
  /** To show, and to cite. */
  text: string
  /** To embed: with the title of its chapter, and the end of the passage before. */
  input: string
  chapter: string
  printedPage: string | null
}

/** `countTokens`: that of the model which reads them. */
export function recordsOf(book: Book, bookId: string, countTokens: (text: string) => number, maxTokens = 400): PassageRecord[] {
  const records: PassageRecord[] = []
  // a title counts too: 40 tokens are kept for it
  for (const { start, end, text, overlapText, path } of book.passages({ maxSize: maxTokens - 40, measure: countTokens, overlap: 40 })) {
    // no need to find indexes and copyright pages
    const { role } = book.chapterAt(start)
    if (role === 'index' || role === 'copyright' || role === 'contents') continue
    const chapter = path.join(' › ')
    records.push({ bookId, start, end, text, input: `${chapter}\n\n${overlapText}${text}`, chapter, printedPage: book.printedPageAt(start) ?? null })
  }
  return records
}

/** After a new edition, or a new Spine: only what has changed is embedded again. Write all records anew, though: the same words may stand at another place. */
export function toEmbed(records: readonly PassageRecord[], stored: ReadonlySet<string>): PassageRecord[] {
  return records.filter(({ input }) => !stored.has(input))
}
