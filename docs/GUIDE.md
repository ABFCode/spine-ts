# Guide: building with Spine

How the parts fit together, by what you want to build. The [API reference](API.md) says all of each call.
The longer programs are files in [`examples/`](https://github.com/ABFCode/spine-ts/tree/main/examples), which the tests run: copy
them and change what you like.

- [First steps](#first-steps)
- [A reader](#a-reader), also [in a worker](#in-a-worker)
- [Search and AI](#search-and-ai)
- [Reading aloud](#reading-aloud)
- [Changing a book](#changing-a-book): [translating](#translating), [a serial that grows](#a-serial-that-grows)
- [Making a book](#making-a-book)
- [Text files](#text-files), [Kindle files](#kindle-files)
- [What to store](#what-to-store)
- [Damaged books, and errors in plain words](#damaged-books-and-errors-in-plain-words)
- [Speed and memory](#speed-and-memory)
- [Coming from 0.x](#coming-from-0x)

## First steps

```ts
import { openBook } from '@abfcode/spine'

const book = openBook(bytes) // of `readFileSync(path)`, or `await file.arrayBuffer()` in a browser

book.metadata.title // 'Moby Dick; Or, The Whale'
book.metadata.authors.map(({ name }) => name).join(', ')

for (const chapter of book.chapters) {
  console.log('  '.repeat(chapter.depth) + chapter.title, book.text(chapter.own).length)
}
```

Three words are all there is to it:

- A **place** is a point in the text, to the letter. It is a string, so that `a < b` says which comes first.
- A **span** is all from one place, `start`, up to another, `end`. Blocks, passages, search hits, and what links
  lead to are spans, and `book.text`, `book.html`, `book.blocks`, and `book.leafBlocks` take any of them. `book.span` is the whole book.
- A **chapter** is an entry of the contents list, and has two spans. `whole` is all of it, with the chapters below: take it to show or send *one*
  chapter. `own` ends where the first chapter below begins: take it to go through *all* of them, so that nothing comes twice.

```ts
book.text(chapter.whole) // Part One with its twelve chapters
book.text(chapter.own) // Part One: only its heading, as the rest is in the chapters below
```

`book.chapters` has everything: also covers, title pages, and text that the contents list leaves out, with the title `''`. `chapter.role` tells most of them:

```ts
const story = book.chapters.filter(({ role }) => !['cover', 'title', 'contents', 'copyright', 'index'].includes(role ?? ''))
```

Blocks are a tree, as on the page, with everything that Spine knows of the text. For most uses the leaves are simpler: paragraphs, headings, pictures, wherever they stand.

```ts
for (const block of book.leafBlocks(chapter.whole)) {
  if (block.kind === 'heading') console.log('#'.repeat(block.level), book.text(block))
  else if (block.kind === 'figure') console.log(block.images.map(({ src, alt }) => `${alt}: ${src}`)) // book.file(src) has the bytes
  else if (block.kind === 'missing') console.log(block.problem.message) // text that is lost: a damaged file
  else if ('inlines' in block) console.log(book.text(block))
}
```

## A reader

`book.html(span)` gives HTML that is safe to put into your page. It has no styles of the book: those are yours. Every block has
its place in `data-place`, and `@abfcode/spine/dom` goes from a selection to a span and back.

```ts
// A reader for the browser: chapters, links, notes, highlights, and the place where someone stopped.
import { isPlace, type Book, type Bookmark, type Chapter, type Place } from '@abfcode/spine'
import { elementAt, spanOfRange } from '@abfcode/spine/dom'

export class Reader {
  /** To store as JSON, with the book. */
  readonly highlights: Bookmark[] = []
  chapter: Chapter

  /** `page`: the element that chapters go into. `showNote` gets the HTML of a note whose number was clicked. */
  constructor(readonly book: Book, readonly page: HTMLElement, private readonly showNote: (html: string) => void) {
    this.chapter = book.chapters[0]
    page.addEventListener('click', (event) => this.click(event))
  }

  /** Shows the chapter of a place, and scrolls to it: `goTo(chapter.own.start)`, `goTo(hit.start)`. */
  goTo(place: Place): void {
    this.chapter = this.book.chapterAt(place)
    // the words of a highlight may be gone from a new edition
    const marks = this.highlights.flatMap((highlight) => this.book.locate(highlight) ?? [])
    this.page.innerHTML = this.book.html(this.chapter.own, { marks })
    elementAt(this.page, place)?.scrollIntoView()
  }

  /** The next chapter, or the one before with -1. */
  turn(by: 1 | -1 = 1): void {
    const next = this.book.chapters[this.book.chapters.indexOf(this.chapter) + by]
    if (next) this.goTo(next.own.start)
  }

  private click(event: Event): void {
    const link = (event.target as Element).closest<HTMLElement>('[data-href]')
    const target = link && this.book.targetOf(link.dataset.href!)
    if (!target) return // no link, or one that the browser follows
    event.preventDefault()
    if (link.dataset.note !== undefined) this.showNote(this.book.html(target))
    else this.goTo(target.start)
  }

  /** Keeps what is selected. */
  highlight(selection: Selection | null = getSelection()): void {
    const span = selection?.rangeCount ? spanOfRange(selection.getRangeAt(0)) : undefined
    if (!span) return
    this.highlights.push(this.book.bookmark(span))
    this.goTo(span.start)
  }

  /** Where the top of the window is: store it, and `open` there the next time. */
  position(): Bookmark {
    const blocks = [...this.page.querySelectorAll<HTMLElement>('[data-place]')]
    const top = blocks.find((block) => block.getBoundingClientRect().bottom > 0)?.dataset.place
    return this.book.bookmark(isPlace(top) ? top : this.chapter.own.start)
  }

  open(position: Bookmark): void {
    this.goTo(this.book.locate(position)?.start ?? this.book.placeAt(position.progress))
  }
}
```

- Offer a contents list from `book.chapters`: `title`, `depth`, and `goTo(chapter.own.start)`.
- For languages from right to left, `book.html` sets `dir` where the book says it. `book.pageDirection` says which way pages turn.
- Pictures are part of the HTML, as `data:` addresses. To load them one by one, give `imageUrl`, and make the address from `book.file(src)`:

```ts
const urls = new Map<string, string>()
const imageUrl = (src: string) => {
  const file = urls.has(src) ? undefined : book.file(src)
  if (file) urls.set(src, URL.createObjectURL(new Blob([file.bytes], { type: file.mediaType })))
  return urls.get(src) // revoke them when the book is closed
}
article.innerHTML = book.html(chapter.own, { imageUrl })
```

- How far someone is: `book.progressAt(place)`, from 0 to 1; and `book.placeAt(0.42)` for a slider. `book.printedPageAt(place)` is the page of the printed book, if the EPUB has them.

### In a worker

Large books take long enough to feel on a phone. A `Book` cannot leave the worker that opened it, but all that it gives can:

```ts
// worker.ts
import { isSpineError, openBook, type Book } from '@abfcode/spine'

let book: Book
onmessage = ({ data }: MessageEvent<{ id: number; open?: ArrayBuffer; chapter?: number }>) => {
  try {
    if (data.open) book = openBook(data.open)
    const answer = data.chapter === undefined
      ? { metadata: book.metadata, chapters: book.chapters.map(({ title, depth }) => ({ title, depth })) }
      : book.html(book.chapters[data.chapter].own)
    postMessage({ id: data.id, answer })
  } catch (error) {
    // an error loses its code on the way
    postMessage({ id: data.id, error: isSpineError(error) ? error.code : 'unknown' })
  }
}
```

Copying a whole chapter object also works, but makes it look up where it begins and ends, which reads its pages.

## Search and AI

```ts
for (const hit of book.search('white whale', { limit: 50 })) {
  const { title } = book.chapterAt(hit.start)
  show(title, `${hit.before}[${hit.text}]${hit.after}`, book.printedPageAt(hit.start))
}
article.innerHTML = book.html(chapter.own, { marks: book.search('white whale', { span: chapter.own }) })
```

For many books in one index, and for models, there are passages: whole paragraphs where they fit, cut at a sentence where not, and never
text of two chapters.

```ts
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

/** After a new edition, or a new Spine: only what has changed is embedded again. */
export function toEmbed(records: readonly PassageRecord[], stored: ReadonlySet<string>): PassageRecord[] {
  return records.filter(({ input }) => !stored.has(input))
}
```

- `measure` is the counter of your model, such as `(text) => tokenizer.encode(text).length`. Without it, sizes are characters.
- `book.text(span, { headingMarkers: true, listMarkers: true })` gives a model the shape of the text, and passages take the same options.
- To give a model a whole chapter, `book.text(chapter.whole)` is all of it.

## Reading aloud

A sentence is a span too, so that the page can show what is being read:

```ts
import { offsetIn, spanIn } from '@abfcode/spine'

const sentences = new Intl.Segmenter(book.metadata.language || 'en', { granularity: 'sentence' })
for (const block of book.leafBlocks(chapter.whole)) {
  if (!('inlines' in block) || block.isNote) continue
  for (const { segment, index } of sentences.segment(book.text(block))) {
    const span = spanIn(block, index, index + segment.trimEnd().length)
    article.innerHTML = book.html(chapter.own, { marks: [span] })
    await speak(segment) // for the word that a voice is at: spanIn(block, index + event.charIndex, …)
  }
}
```

`offsetIn(block, place)` goes the other way: from a place, such as that of a click, to a letter of the block.

## Changing a book

`editBook` gives a draft. You name chapters, spans, and blocks of the book as it was read; the book itself stays as it is.
Pages that you do not touch stay byte for byte, and links and the contents list follow what moves.

```ts
import { editBook, writeEpub } from '@abfcode/spine/write'

const draft = editBook(book)
draft.metadata.title = 'Annotated'
draft.metadata.series = { name: 'The Sea', position: '2' }
draft.setCover({ bytes: jpeg })

draft.renameChapter(chapter, 'The Storm')
draft.moveChapter(chapter, { before: other })
draft.addChapter({ title: 'Afterword', content: { text: 'It was long ago.\n\nNobody remembers.' } })
for (const one of book.chapters) if (one.role === 'copyright') draft.removeChapter(one)

for (const block of book.leafBlocks(book.span)) {
  if (!('inlines' in block)) continue
  const html = book.epub.innerHtml(block) // as it stands in the page: The <i>Pequod</i> sailed.
  if (html.includes('teh')) draft.setInnerHtml(block, html.replaceAll('teh', 'the'))
}

const { bytes: changed, problems } = writeEpub(draft) // problems: what could not be done as asked
```

`draft.replace(span, content)`, `insert`, and `remove` work on whole blocks, and take what a new chapter takes: text, HTML, or blocks.
To write every page anew in one clean form, without the look of the book, use `editBook(book, { pages: 'plain' })`.

### Translating

```ts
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
```

### A serial that grows

```ts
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
```

## Making a book

```ts
import { writeEpub } from '@abfcode/spine/write'

const { bytes, problems } = writeEpub({
  metadata: { title: 'My Book', authors: ['A. Writer'], language: 'en', identifiers: [{ value: 'my-book-1' }] },
  cover: { bytes: jpeg },
  css: 'p { text-indent: 1em; margin: 0 }',
  files: [{ href: 'images/map.png', bytes: png }],
  chapters: [
    { title: 'Part One', id: 'part', content: { text: '' } },
    { title: 'The Storm', depth: 1, content: { text: 'It began at night.\n\nNobody slept.' } },
    { title: 'The Map', depth: 1, content: { html: '<p>See <a href="#part">the start</a>.</p><img src="images/map.png" alt="A map">' } },
  ],
})
```

The title stands in the contents list and above the text. HTML may be as sloppy as on the web, but scripts and styles in it stay in: give only what you trust.
Always give an identifier that stays, or a reader app takes each new version for another book.

To make a new book out of parts of others, use their blocks. Links and pictures have the addresses of the old book, so take the files along:

```ts
const parts = book.chapters.filter(({ role }) => role === undefined)
writeEpub({
  metadata: { title: 'Selected Stories', identifiers: [{ value: 'selection-1' }] },
  chapters: parts.map((part) => ({ title: part.title, showTitle: false, content: { blocks: book.blocks(part.own) } })),
  files: book.epub.files.filter(({ mediaType }) => mediaType.startsWith('image/')).flatMap(({ href }) => book.file(href) ?? []),
})
```

## Text files

```ts
import { bookFromText, decodeText, findChapters } from '@abfcode/spine/text'

const { text, problems } = decodeText(bytes) // UTF-8 and UTF-16; for others: { encoding: 'gb18030' }
const chapters = findChapters(text)
```

Show this list before you make the book: no program finds every chapter of every text. Each entry has a title, its line, and the first words below; people can
rename one, set `isChapter: false` where it is none, or add `{ title, line }`. Nothing of the text is ever lost by it.

```ts
const corrected = chapters.map((one) => (one.title.startsWith('Chapter 9') ? { ...one, title: 'The End' } : one))
const made = bookFromText(text, { chapters: corrected, metadata: { title: 'My Rip', identifiers: [{ value: 'rip-1' }] } })
const epub = writeEpub({ ...made, cover: { bytes: jpeg } }).bytes
```

When the text grows, keep the corrections: `findChapters(longer, { previous: corrected })`. A file for each chapter is
`findChapters([{ name, text }, …], { splitAt: 'texts' })`. For poems, `bookFromText(text, { lineBreaks: 'keep' })`.

## Kindle files

```ts
import { openKindle } from '@abfcode/spine/kindle'

const format = detectFormat(bytes) // whatever the file is called
const any = format === 'kindle' ? openKindle(bytes) : openBook(bytes)
const asEpub = writeEpub(editBook(any)).bytes
```

## What to store

| what | how | how long it holds |
| --- | --- | --- |
| a highlight, a note, where someone stopped | `book.bookmark(span)` | in every version of Spine, and in a corrected edition while its words are there |
| the key of a passage, a position to sort by | the place, `passage.start` | for the same file, while `isPlace(it)` is true |
| anything made from the text, such as embeddings | with `VERSION` and a hash of the file | make it anew when either changes; compare texts to redo only what is different |

```ts
const span = book.locate(stored) // undefined if the words are gone
const near = span?.start ?? book.placeAt(stored.progress)
```

## Damaged books, and errors in plain words

Many real books have something wrong with them. They are read as well as they can be, and `check()` says what is wrong. `lost` is worth telling people:

```ts
const lost = book.check().filter(({ severity }) => severity === 'lost')
if (lost.length > 0) warn(`${lost.length} parts of this book could not be read.`)
```

Only a file without a book in it throws. For the person who chose it:

```ts
import { isSpineError, openBook, type ErrorCode } from '@abfcode/spine'

const words: Partial<Record<ErrorCode, string>> = {
  empty: 'This file is empty. Was the download complete?',
  not_a_book: 'This is not an ebook that this app can read.',
  wrong_format: 'This kind of Kindle or EPUB file cannot be read here.',
  damaged: 'This book is damaged. Try to download it again.',
  no_text: 'There is nothing to read in this book.',
  protected: 'This book is copy-protected by its shop, and only opens in the app of that shop.',
}
try {
  openBook(bytes)
} catch (error) {
  if (!isSpineError(error)) throw error
  warn(words[error.code as ErrorCode] ?? 'This book cannot be opened.')
}
```

For books from strangers on a server, lower the limits: `openBook(bytes, { maxUnpackedFileBytes: 20e6, maxTextLength: 20e6 })`. What is above them is missing, with a problem that says so.

## Speed and memory

- `openBook` reads the lists of the book, not its text: a library of a thousand books shows titles and covers in a second or two.
- Pages are read when you first ask for something on them, and kept. `book.text(book.span)`, `search`, `passages`, and `check` read all of them.
- A book holds its bytes and all pages that were read. Let go of it when you are done, and open it again later: that is cheap.
- Do not write on `bytes`, or transfer them to a worker, while the book is in use.

## Coming from 0.x

1.0 has a new API. It gives the same text; most code gets shorter.

| 0.x | 1.0 |
| --- | --- |
| `parse(bytes)` | `openBook(bytes)` |
| `book.chapters()`, `chapter.text` | `book.chapters`, `book.text(chapter.own)` |
| `chapter.parent` | `chapter.path`, `chapter.depth` |
| `book.blocks(i)` | `book.blocks(book.epub.documents[i])`, or by chapter |
| `list_item` and `blockquote` blocks with a `level` | the tree of `book.blocks`, or `book.leafBlocks` |
| `blockToText(block)`, `blocksToText(blocks)` | `book.text(block)`, `book.text(span)` |
| `book.chunks({ mode: 'size', maxChars })` | `book.passages({ maxSize })` |
| `{ spineIndex, blockIndex }`, `comparePositions`, `indexAt` | a `Place`, `a < b`, `book.chapterAt(place)` |
| `book.resolveAnchor(href)` | `book.targetOf(href)` |
| `book.openResource(href)`, `openTextResource(href)` | `book.file(href)`, `book.epub.source(href)` |
| `book.warnings`, `onWarning` | `book.check()`, `problems` of `writeEpub` |
| `book.toc`, `spine`, `manifest`, `pageList`, `landmarks` | `book.epub.toc`, `documents`, `files`, `printedPages`, `landmarks` |
| `metadata.authors` (names) | `metadata.authors` (`{ name, sortAs, role }`) |
| `bookToSpec(book)`, then change `spec` | `editBook(book)`, then its methods |
| `writeEpub(spec)` gives bytes | `writeEpub(book)` gives `{ bytes, problems }` |
| `textToBook(bytes)`, `textToEpub(bytes)` | `bookFromText(decodeText(bytes).text)`, then `writeEpub` |
| `kindleToBook(bytes)`, `kindleToEpub(bytes)` | `openKindle(bytes)`, then `writeEpub(editBook(book))` |
| codes `invalid_zip`, `drm_encrypted`, `no_spine`, … | `not_a_book`, `protected`, `no_text`, … |

Positions that you have stored are of another kind. Turn them into bookmarks once: open the book with 0.27, take the text of the block, and
look for it with `book.search(text.slice(0, 80))` in 1.0.
