// Zero-setup runtime smoke test against the built dist. Runs unchanged on
// Node, Bun, and Deno (node: specifiers) — CI executes it on all three to
// back the "runs anywhere" claim with actual runs.
import { readFileSync } from 'node:fs'
import { detectFormat, isSpineError, openBook, VERSION } from '../dist/index.js'
import { editBook, writeEpub } from '../dist/write.js'
import { bookFromText, decodeText } from '../dist/text.js'
import { openKindle } from '../dist/kindle.js'

const read = (path) => new Uint8Array(readFileSync(new URL(`../test/${path}`, import.meta.url)))
const check = (what, is, wanted) => {
  if (is === wanted) return
  console.error(`SMOKE FAIL: ${what}: ${JSON.stringify(is)} and not ${JSON.stringify(wanted)}`)
  globalThis.process?.exit?.(1)
  throw new Error(what)
}

const book = openBook(read('fixtures/moby-dick.epub'))
const { chapters } = book
check('title', book.metadata.title, 'Moby Dick; Or, The Whale')
check('chapters', chapters.length, 148)
check('chapter text', book.text(chapters[8].own).startsWith('CHAPTER 1. Loomings.'), true)
check('problems', JSON.stringify(book.check()), '[]')
check('search', book.search('call me ishmael').length, 1)
check('html', book.html(chapters[8].own).includes('Loomings'), true)
check('passages', book.passages({ maxSize: 2000 }).length > 500, true)
check('version', typeof VERSION, 'string')

const written = openBook(writeEpub({ metadata: { title: 'Runtime' }, chapters: [{ title: 'Only', content: { text: 'Written and read everywhere.' } }] }).bytes)
check('written title', written.metadata.title, 'Runtime')
check('written text', written.text(written.span), 'Only\n\nWritten and read everywhere.')
const draft = editBook(book)
draft.metadata.title = 'Changed'
check('changed book', openBook(writeEpub(draft).bytes).metadata.title, 'Changed')

// text: chapters found, and UTF-16 without a TextDecoder
const source = 'Chapter 1\n\nTaken in everywhere.\n\nChapter 2\n\nStill taken in.'
const utf16 = Uint8Array.from([0xff, 0xfe, ...[...source].flatMap((c) => [c.charCodeAt(0) & 0xff, c.charCodeAt(0) >> 8])])
const ingested = openBook(writeEpub(bookFromText(decodeText(utf16).text, { metadata: { title: 'Text' } })).bytes)
check('text chapters', ingested.chapters.map(({ title }) => title).join(), 'Chapter 1,Chapter 2')
check('text body', ingested.text(ingested.chapters[1].own).includes('Still taken in.'), true)

// Kindle files, of the older and the newer format
for (const name of ['older.mobi', 'newer.azw3']) {
  const bytes = read(`fixtures-kindle/${name}`)
  check(`${name} format`, detectFormat(bytes), 'kindle')
  const kindle = openKindle(bytes)
  check(`${name} title`, kindle.metadata.title, 'The Hill Road')
  check(`${name} chapters`, kindle.chapters.length, 4)
  try {
    openBook(bytes)
  } catch (error) {
    check('error', isSpineError(error, 'wrong_format'), true)
  }
}

console.log(`smoke OK (spine ${VERSION}): "${book.metadata.title}", ${chapters.length} chapters; writing, changing, text, and Kindle files OK`)
