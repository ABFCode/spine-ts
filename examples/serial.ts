// A serial that grows: new chapters go to the end of the book on the shelf.
import { openBook } from '@abfcode/spine'
import { editBook, writeEpub } from '@abfcode/spine/write'

export interface Post {
  title: string
  /** As it stands on the web page. */
  html: string
}

/** The first chapters make the book. `id` stays, so that reader apps know it when it grows. */
export function startSerial(id: string, title: string, author: string, posts: readonly Post[]): Uint8Array {
  return writeEpub({
    metadata: { title, authors: [author], language: 'en', identifiers: [{ value: id }] },
    chapters: posts.map((post) => ({ title: post.title, content: { html: post.html } })),
  }).bytes
}

/** Adds the posts that the book does not have. */
export function growSerial(bytes: Uint8Array, posts: readonly Post[]): Uint8Array {
  const book = openBook(bytes)
  const known = new Set(book.chapters.map(({ title }) => title))
  const added = posts.filter(({ title }) => !known.has(title))
  if (added.length === 0) return bytes
  const draft = editBook(book)
  for (const { title, html } of added) draft.addChapter({ title, content: { html } })
  draft.metadata.modified = new Date().toISOString()
  return writeEpub(draft).bytes
}
