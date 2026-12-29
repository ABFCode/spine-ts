// A book in another language, with its look, its links, and its pictures.
import { openBook, type TextBlock } from '@abfcode/spine'
import { editBook, writeEpub, type WrittenEpub } from '@abfcode/spine/write'

/** `translate` gets HTML such as `A <em>storm</em> came.` and gives the same with its tags. */
export async function translateBook(bytes: Uint8Array, language: string, translate: (html: string[]) => Promise<string[]>): Promise<WrittenEpub> {
  const book = openBook(bytes)
  const draft = editBook(book)
  draft.setLanguage(language)

  const blocks = book.leafBlocks(book.span).filter((block): block is TextBlock => 'inlines' in block && block.kind !== 'pre' && book.text(block).trim() !== '')
  for (let i = 0; i < blocks.length; i += 20) {
    const some = blocks.slice(i, i + 20) // in groups, so that a model sees what stands around
    const translated = await translate(some.map((block) => book.epub.innerHtml(block)))
    some.forEach((block, k) => draft.setInnerHtml(block, translated[k]))
  }

  // titles in the contents list, and the heading of a chapter follows its title only if nobody changed it
  const listed = book.chapters.filter(({ title }) => title !== '')
  const titles = await translate(listed.map(({ title }) => title))
  listed.forEach((chapter, i) => draft.renameChapter(chapter, titles[i]))
  draft.metadata.title = (await translate([book.metadata.title]))[0]
  return writeEpub(draft)
}
