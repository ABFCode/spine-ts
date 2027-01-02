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
- [Coming from 0.27 or earlier](#coming-from-027-or-earlier)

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
- A **chapter** is an entry of the contents list, and has two spans. `whole` is all of it, with the chapters below: take it for *one* chapter.
  `own` ends where the next entry of any level begins: take it to go through *all* of them, as a reader does that turns pages, so that nothing comes twice.

```ts
book.text(chapter.whole) // Part One with its twelve chapters
book.text(chapter.own) // Part One: only its heading, as the rest is in the chapters below
```

`book.chapters` has everything: also covers, title pages, and text that the contents list leaves out, with the title `''`. `chapter.role` tells most of them:

```ts
const story = book.chapters.filter(({ role }) => !['cover', 'title', 'contents', 'copyright', 'index'].includes(role ?? ''))
```

No role means only that nobody said what it is: often the story, but also a page of praise for the author.

Where the contents list leaves chapters out, as for a novel in a collection, they are found in the text if their titles count, and have the entry of the novel above them.
As a later Spine may find more, store a place as a `bookmark`, not as the number of a chapter.

Blocks are a tree, as on the page, with everything that Spine knows of the text. For most uses the leaves are simpler: paragraphs, headings, and figures, wherever they stand.

```ts
for (const block of book.leafBlocks(chapter.whole)) {
  if (block.kind === 'heading') console.log('#'.repeat(block.level), book.text(block))
  else if (block.kind === 'figure') console.log(block.images.map(({ src, alt }) => `${alt}: ${src}`)) // book.file(src) has the bytes
  else if (block.kind === 'missing') console.log(block.problem.message) // text that is lost: a damaged file
  else if ('inlines' in block) console.log(book.text(block))
}
```

A picture is a `figure` only where the book says so. Most stand in a paragraph, as one of its `inlines`:

```ts
const pictures = book.leafBlocks(book.span).flatMap((block) =>
  block.kind === 'figure' ? block.images : 'inlines' in block ? block.inlines.filter((inline) => inline.kind === 'image') : [])
```

## A reader

`book.html(span)` gives HTML that is safe to put into your page. It has no styles of the book: those are yours. Every block has
its place in `data-place`, and `@abfcode/spine/dom` goes from a selection to a span, and back from a span to a part of the page.

```ts
// A reader for the browser: chapters, links, notes, highlights in colours, and the place where someone stopped.
import type { Book, Bookmark, Chapter, Place, Span } from '@abfcode/spine'
import { elementAt, placeOfPoint, rangeOfSpan, spanOfRange } from '@abfcode/spine/dom'

export interface Highlight {
  words: Bookmark
  color: string
}

export class Reader {
  /** To store as JSON, with the book. */
  readonly highlights: Highlight[] = []
  chapter: Chapter

  /** `page`: the element that chapters go into. `showNote` gets the HTML of a note whose number was clicked. */
  constructor(readonly book: Book, readonly page: HTMLElement, private readonly showNote: (html: string) => void) {
    this.chapter = book.chapters[0]
    page.addEventListener('click', (event) => this.follow(event))
    // links inside the book have no address, so a browser does nothing on Enter
    page.addEventListener('keydown', (event) => event.key === 'Enter' && this.follow(event))
  }

  /** Shows the chapter of a place, and scrolls to it, to the line: `goTo(chapter.own.start)`, `goTo(hit.start)`. */
  goTo(place: Place): void {
    this.chapter = this.book.chapterAt(place)
    const marks: { span: Span; color: string }[] = []
    for (const { words, color } of this.highlights) {
      const span = this.book.locate(words) // its words may be gone from a new edition
      if (span) marks.push({ span, color })
    }
    this.page.innerHTML = this.book.html(this.chapter.own, { marks: marks.map(({ span }) => span) })
    // each mark says which of the list it is of: `0`, or `0 2` where two overlap
    for (const mark of this.page.querySelectorAll<HTMLElement>('mark')) mark.style.backgroundColor = marks[Number(mark.dataset.mark!.split(' ').pop())].color
    const line = rangeOfSpan(this.page, { start: place, end: place })?.startContainer
    // a picture has no line
    ;(line?.nodeType === 3 ? line.parentElement : elementAt(this.page, place))?.scrollIntoView()
  }

  /** The next chapter, or the one before with -1. */
  turn(by: 1 | -1 = 1): void {
    const { chapters } = this.book
    let at = chapters.indexOf(this.chapter) + by
    // a part may begin where its first chapter does, and has nothing of its own to show
    while (chapters[at] && chapters[at].own.start === chapters[at].own.end) at += by
    if (chapters[at]) this.goTo(chapters[at].own.start)
  }

  private follow(event: Event): void {
    const link = (event.target as Element).closest<HTMLElement>('[data-href]')
    const target = link && this.book.targetOf(link.dataset.href!)
    if (!target) return // no link, or one that the browser follows
    event.preventDefault()
    const note = link.dataset.noteLink === undefined ? '' : this.book.html(target) // '' if the book does not have it
    if (note) this.showNote(note)
    else this.goTo(target.start)
  }

  /** Keeps what is selected. */
  highlight(color: string, selection: Selection | null = getSelection()): void {
    const span = selection?.rangeCount ? spanOfRange(selection.getRangeAt(0)) : undefined
    if (!span) return
    this.highlights.push({ words: this.book.bookmark(span), color })
    this.goTo(span.start)
  }

  /** The first words that can be seen: store them, and `open` there the next time, whatever the size of the letters is then. */
  position(): Bookmark {
    const { left } = this.page.getBoundingClientRect()
    const top = document.caretPositionFromPoint?.(left + 20, 20)
    const place = top && this.page.contains(top.offsetNode) ? placeOfPoint(top.offsetNode, top.offset) : undefined
    return this.book.bookmark(place ?? this.chapter.own.start)
  }

  open(position: Bookmark): void {
    this.goTo(this.book.locate(position)?.start ?? this.book.placeAt(position.progress))
  }
}
```

- Offer a contents list from `book.chapters`: `title`, `depth`, and `goTo(chapter.own.start)`.
- Text from right to left says so in `dir`. `book.pageDirection` says which way pages turn.
- Links to the web open where your page is: to keep the reader open, set `target="_blank"` on `a[href]`.
- Notes on the page have `data-note`, to hide them or make them small, and their numbers in the text `data-note-link`.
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
const hits = book.search('white whale', { limit: 50 })
for (const hit of hits) {
  const { title } = book.chapterAt(hit.start)
  show(title, `${hit.before}[${hit.text}]${hit.after}`, book.printedPageAt(hit.start))
}
article.innerHTML = book.html(chapter.own, { marks: book.search('white whale', { span: chapter.own }) })
book.text(book.blockAt(hits[0].start)!) // the whole paragraph
```

`{ wholeWords: true }` does not find "hat" in "what". To cite what someone selected:

```ts
const cited = `${book.metadata.title}, ${book.chapterAt(span.start).title}, p. ${book.printedPageAt(span) ?? '?'}: “${book.text(span, { noteNumbers: false })}”` // p. 12–13, if it goes over two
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

/** After a new edition, or a new Spine: only what has changed is embedded again. Write all records anew, though: the same words may stand at another place. */
export function toEmbed(records: readonly PassageRecord[], stored: ReadonlySet<string>): PassageRecord[] {
  return records.filter(({ input }) => !stored.has(input))
}
```

- `measure` is the counter of your model, such as `(text) => tokenizer.encode(text).length`. Without it, sizes are characters.
- `book.text(span, { headingMarkers: true, listMarkers: true })` gives a model the shape of the text. `{ noteNumbers: false }` leaves out the "1" of "at night.1". Passages take the same options.
- To give a model a whole chapter, `book.text(chapter.whole)` is all of it.

## Reading aloud

A sentence is a span too, so that the page can show what is being read:

```ts
import { offsetIn, spanIn, type TextBlock } from '@abfcode/spine'

/** The text of a block, with spaces for the numbers of notes: "at night.1 Nobody" would be one sentence. The letters stand where they did. */
function spoken(block: TextBlock): string {
  return block.inlines.map((inline) => (inline.kind === 'image' ? '' : inline.isNoteLink ? ' '.repeat(inline.text.length) : inline.text)).join('')
}

for (const block of book.leafBlocks(chapter.whole)) {
  if (!('inlines' in block) || block.isNote) continue
  const sentences = new Intl.Segmenter(block.language ?? (book.metadata.language || 'en'), { granularity: 'sentence' })
  for (const { segment, index } of sentences.segment(spoken(block))) {
    if (segment.trim() === '') continue
    const span = spanIn(block, index, index + segment.trimEnd().length)
    article.innerHTML = book.html(chapter.own, { marks: [span] })
    await speak(segment) // for the word that a voice is at: spanIn(block, index + event.charIndex, …)
  }
}
```

`offsetIn(block, place)` goes the other way: from a place, such as that of a click, to a letter of the block.

## Changing a book

`editBook` gives a draft. You name chapters, spans, and blocks of the book as it was read; the book itself stays as it is.
Pages that you do not touch stay byte for byte. Links and the contents list follow what moves; the page of the contents list itself is made anew.
In a book with a recording that lights up the sentences as it reads them, that follows too.

```ts
import { editBook, writeEpub } from '@abfcode/spine/write'

const draft = editBook(book)
draft.metadata.title = 'Annotated'
draft.metadata.series = { name: 'The Sea', position: '2' }
draft.setCover({ bytes: jpeg })

draft.renameChapter(chapter, 'The Storm') // with '', its entry goes and its text joins the chapter before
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

`draft.replace(span, content)`, `insert`, and `remove` work on whole blocks, and take what a new chapter takes: text, HTML, or blocks. In
new content `href="#id"` leads to that id wherever it is, also in the old text. `book` stays as it was: what you changed is seen when you open the new file.
For a house style, `editBook(book, { pages: 'plain', css })` writes every page anew without the styles of the book and with yours; without `pages`, `css` comes on top of
the look of the book.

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

The title stands in the contents list and above the text. HTML may be as sloppy as on the web. Scripts and styles in it go into the book as they are, so give only what you trust.
Always give an identifier that stays, or a reader app takes each new version for another book.

To join books, or make a new one of parts, use `takeChapters`. It gives the chapters with their pictures, and links among them that work, whatever the names in each book:

```ts
import { takeChapters } from '@abfcode/spine/write'

const parts = books.map((one) => takeChapters(one, one.chapters.filter(({ role }) => !['cover', 'title', 'contents', 'copyright'].includes(role ?? ''))))
writeEpub({
  metadata: { title: 'Selected Stories', identifiers: [{ value: 'selection-1' }] },
  chapters: books.flatMap((one, i) => [
    { title: one.metadata.title, content: { text: '' } }, // a part for each book
    ...parts[i].chapters.map((part) => ({ ...part, depth: part.depth! + 1 })),
  ]),
  files: parts.flatMap(({ files }) => files),
})
```

To add them to a book instead: `for (const one of takeChapters(other).chapters) draft.addChapter(one)`, and `draft.setFile` for each of the files. The styles and printed
pages of a book are not taken along.

## Text files

```ts
import { bookFromText, decodeText, findChapters } from '@abfcode/spine/text'

const { text, problems } = decodeText(bytes) // UTF-8 or UTF-16. Any other has to be named: { encoding: 'gb18030' }
const chapters = findChapters(text)
```

Show this list before you make the book: no program finds every chapter of every text. Each entry has a title, its line, and the first words below. Those with
`isChapter: false`, such as the lines of a contents page, look like chapters and are none; `chapters.filter(({ isChapter }) => isChapter)` leaves them out. People can
rename one, change `isChapter`, or add `{ title, line }`. Nothing of the text is ever lost by it.

```ts
const corrected = chapters.map((one) => (one.title.startsWith('Chapter 9') ? { ...one, title: 'The End' } : one))
const made = bookFromText(text, { chapters: corrected, metadata: { title: 'My Rip', identifiers: [{ value: 'rip-1' }] } })
const epub = writeEpub({ ...made, cover: { bytes: jpeg } }).bytes
```

When the text grows, keep the corrections: store the whole list, and give it back with `findChapters(longer, { previous: corrected })`. A file for each chapter is
`findChapters([{ name, text }, …], { splitAt: 'texts' })`. For poems, `bookFromText(text, { lineBreaks: 'keep' })`.

## Kindle files

```ts
import { detectFormat, openBook } from '@abfcode/spine'
import { openKindle } from '@abfcode/spine/kindle'

const format = detectFormat(bytes) // whatever the file is called
const any = format === 'kindle' ? openKindle(bytes) : openBook(bytes)
const asEpub = writeEpub(editBook(any)).bytes
```

## What to store

| what | how | how long it holds |
| --- | --- | --- |
| a highlight, a note, where someone stopped | `book.bookmark(span)` | in every version of Spine, and in a corrected edition while its words are there; of only a word or two, most of what stands around them too |
| the key of a passage, a position to sort by | the place, `passage.start` | for the same file, while `isPlace(it)` is true |
| anything made from the text, such as embeddings | with `VERSION` and a hash of the file | make it anew when either changes; compare texts to redo only what is different |

```ts
const span = book.locate(stored) // undefined if the words are gone
const near = span?.start ?? book.placeAt(stored.progress)
```

## Damaged books, and errors in plain words

Many real books have something wrong with them. They are read as well as they can be. `book.isComplete` is false if a part of the file is missing, as after a
download that stopped: that is known as soon as the book is open. `check()` reads it all and says what is wrong. `lost` is worth telling people:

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

For books from strangers on a server, lower the limits: `openBook(bytes, { maxUnpackedFileBytes: 20e6, maxTextBytes: 20e6 })`. What is above them is missing, with a problem that says so.

## Speed and memory

- `openBook` reads the lists of the book, not its text: a library of a thousand books shows titles and covers in a second or two.
- Pages are read when you first ask for something on them, and kept. `book.text(book.span)`, `search`, `passages`, and `check` read all of them.
- A book holds its bytes and all pages that were read. Let go of it when you are done, and open it again later: that is cheap.
- Do not write on `bytes`, or transfer them to a worker, while the book is in use.

## Coming from 0.27 or earlier

0.28 has a new API, which is to be that of 1.0. It gives the same text; most code gets shorter.

| 0.27 | 0.28 |
| --- | --- |
| `parse(bytes)` | `openBook(bytes)` |
| `book.chapters()`, `chapter.text` | `book.chapters`, `book.text(chapter.own)`; what stands before the first entry has the title `''` |
| `chapters({ maxDepth: 1 })` | `book.chapters.filter(({ depth }) => depth === 0)`, and `whole` |
| `chapter.parent` | `chapter.path`, `chapter.depth` |
| `book.blocks(i)` | `book.blocks(book.epub.documents[i])`, or by chapter |
| `list_item` and `blockquote` blocks with a `level` | the tree of `book.blocks`, or `book.leafBlocks` |
| `blockToText(block)`, `blocksToText(blocks)` | `book.text(block)`, `book.text(span)`. Bullets, `---`, and `[image]` come only if you ask: `{ listMarkers: true, ruleText: '---', imageText: ({ alt }) => alt \|\| '[image]' }` |
| `emph`, `epubType: 'noteref'`, `kind: 'hr'`, `kind: 'link'` | `em`, `isNoteLink`, `kind: 'rule'`, any inline with an `href` |
| `render.ts` and `highlight.ts` of the old guide | `book.html(span, { marks })`, `spanOfRange` |
| `book.chunks({ mode: 'size', maxChars })` | `book.passages({ maxSize })`, where the overlap counts too; `start` is the key in place of `id`, and `book.epub.documentAt(start).href` the file |
| `{ spineIndex, blockIndex }`, `comparePositions`, `indexAt` | a `Place`, `a < b`, `book.chapterAt(place)` |
| `book.resolveAnchor(href)` | `book.targetOf(href)` |
| `book.openResource(href)`, `openTextResource(href)` | `book.file(href)`, `book.epub.source(href)` |
| `book.warnings`, `onWarning` | `book.check()`, `problems` of `writeEpub` |
| `book.toc`, `spine`, `manifest`, `pageList`, `landmarks` | `book.epub.toc`, `documents`, `files`, `printedPages`, `landmarks` |
| `metadata.authors` (names) | `metadata.authors` (`{ name, sortAs, role }`) |
| `bookToSpec(book)`, then change `spec` | `editBook(book)`, then its methods |
| `writeEpub(spec)` gives bytes | `writeEpub(draft)` and `writeEpub(newBook)` give `{ bytes, problems }` |
| `textToBook(bytes)`, `textToEpub(bytes)` | `bookFromText(decodeText(bytes).text)`, then `writeEpub` |
| `chapters: 'headings'`, `'per-part'`, `stripBoilerplate` | `findChapters(text, { splitAt: 'markdown' })`, `'texts'`, `removeGutenbergNotes` |
| `maxInflatedBytes` | `maxUnpackedFileBytes`, `maxTextBytes` |
| `kindleToBook(bytes)`, `kindleToEpub(bytes)` | `openKindle(bytes)`, then `writeEpub(editBook(book))` |
| code `invalid_zip` | `not_a_book`, or `damaged` for a book that ends too early |
| codes `drm_encrypted`, `no_spine`, `unsupported_format` | `protected`, `no_text`, `wrong_format` |

Positions that you have stored are of another kind. Turn them into bookmarks once. The old numbers still say where to look, and the text of the block, if you stored
it, whether that is right:

```ts
/** `{ spineIndex, blockIndex }` of 0.27: a table was one block, and a caption no block of its own. */
function placeOfOld(book: Book, spineIndex: number, blockIndex: number): Place | undefined {
  const document = book.epub.documents[spineIndex]
  const places: Place[] = []
  const add = (blocks: readonly Block[]) => {
    for (const block of blocks) {
      if (block.kind === 'list') block.items.forEach((item) => add(item.blocks))
      else if (block.kind === 'quote') add(block.blocks)
      else places.push(block.start)
    }
  }
  if (document) add(book.blocks(document))
  return places[blockIndex]
}
const place = placeOfOld(book, old.spineIndex, old.blockIndex)
if (place) save(book.bookmark(place))
```
