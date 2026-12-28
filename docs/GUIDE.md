# Guide: building with Spine

The [API reference](API.md) says what each function does. This page shows how they fit
together. The programs at the start of each section are files in
[`examples/`](https://github.com/ABFCode/spine-ts/tree/main/examples), which the tests run:
copy them and change what you like.

- [A reader](#a-reader): blocks on the screen, chapters, links, notes, highlights, and a worker
- [Bookmarks that last](#bookmarks-that-last)
- [Search and retrieval](#search-and-retrieval)
- [Changing a book](#changing-a-book)
- [From .txt files to a book](#from-txt-files-to-a-book)
- [Keeping what you read](#keeping-what-you-read)
- [Errors in plain words](#errors-in-plain-words)

## A reader

A book is shown page by page: `book.blocks(i)` for each `i` of `book.spine`. Blocks are flat.
The items of a list, nested lists too, follow each other with a `level`, and each paragraph
of a quotation is a block of its own. What an item has besides its first paragraph (more
paragraphs, code, a table) stands after it, outside of the list. Build the contents list from `book.toc`, whose entries
may be nested or lead into the middle of a page; use `book.chapters()` when you want the text
of chapters.

```ts
// Blocks → elements of a page. Nothing of the book is used as HTML, so no script of
// a book can run; links and pictures are the two things left to check.
import { cellParts, isExternalHref, type Block, type Inline, type PageInfo, type Table } from '@abfcode/spine'

export interface RenderOptions {
  /** The language and direction of the page: `book.pageInfo(i)`, or the book's. */
  page?: PageInfo
  /** A URL for a picture of the book, such as that of a `Blob` of `openResource(src)`. */
  pictureUrl: (src: string) => string | undefined
  /** A link inside the book was clicked: go to `book.resolveAnchor(href)`, or show the
   *  note if the `epubType` of the link has the word `noteref`. */
  onLink: (href: string, link: Inline) => void
  /** Where on its page the first block stands, if these are a part of a page. Default 0. */
  first?: number
}

/** Shows a page in `parent`, in place of what is there. Each block becomes an element with
 *  `data-block`, its index on the page, to scroll to. */
export function renderBlocks(blocks: readonly Block[], parent: HTMLElement, options: RenderOptions): void {
  const doc = parent.ownerDocument
  parent.replaceChildren()
  parent.lang = options.page?.language ?? ''
  parent.dir = options.page?.dir ?? ''

  // open lists and quotations, by their level
  let nest: { kind: Block['kind']; ordered: boolean | undefined; element: HTMLElement }[] = []

  const container = (block: Block): HTMLElement => {
    const { kind, ordered } = block
    if (kind !== 'list_item' && kind !== 'blockquote') {
      nest = []
      return parent
    }
    if (nest[0]?.kind !== kind) nest = []
    const level = Math.min(block.level ?? 1, 20)
    nest.length = Math.min(nest.length, level)
    if (nest.length === level && !nest[level - 1]?.ordered !== !ordered) nest.length--
    let element = nest[level - 1]?.element
    while (!element || nest.length < level) {
      element = doc.createElement(kind === 'blockquote' ? 'blockquote' : ordered ? 'ol' : 'ul')
      const outer = nest[nest.length - 1]?.element
      const holder = kind === 'list_item' ? (outer?.lastElementChild ?? outer) : outer
      ;(holder ?? parent).append(element)
      nest.push({ kind, ordered, element })
    }
    return element
  }

  blocks.forEach((block, index) => {
    const element = blockElement(block, doc, options)
    element.dataset.block = String((options.first ?? 0) + index)
    if (block.attrs?.lang) element.lang = block.attrs.lang // with { blockAttributes: true }
    if (block.attrs?.dir) element.dir = block.attrs.dir
    // many Hebrew and Arabic books say it only in their stylesheet: go by the first letter
    else if (!options.page?.dir) element.dir = 'auto'
    container(block).append(element)
  })
}

function blockElement(block: Block, doc: Document, options: RenderOptions): HTMLElement {
  const make = (tag: string, inlines: readonly Inline[] = block.inlines ?? []) => {
    const element = doc.createElement(tag)
    addInlines(inlines, element, options)
    return element
  }
  switch (block.kind) {
    case 'heading': return make(`h${Math.min(Math.max(block.level ?? 1, 1), 6)}`)
    case 'list_item': {
      const item = make('li') as HTMLLIElement
      // each says its number: lists begin again, go on after a paragraph, or count down
      if (block.ordered && block.listIndex !== undefined) item.value = block.listIndex
      return item
    }
    case 'pre': return make('pre')
    case 'hr': return doc.createElement('hr')
    case 'table': {
      const table = tableElement(block.table ?? { rows: [] }, doc, options)
      if (block.inlines?.length) table.prepend(make('caption'))
      return table
    }
    case 'figure': {
      const figure = make('figure', block.figure?.images)
      if (block.figure?.caption.length) figure.append(make('figcaption', block.figure.caption))
      return figure
    }
    default: return make('p') // paragraphs, quoted ones, and kinds of later versions
  }
}

function tableElement(table: Table, doc: Document, options: RenderOptions): HTMLElement {
  const element = doc.createElement('table')
  for (const row of table.rows) {
    const tr = element.appendChild(doc.createElement('tr'))
    for (const cell of row.cells) {
      const td = tr.appendChild(doc.createElement(cell.header ? 'th' : 'td')) as HTMLTableCellElement
      if (cell.colspan) td.colSpan = cell.colspan
      if (cell.rowspan) td.rowSpan = cell.rowspan
      for (const part of cellParts(cell)) {
        if (Array.isArray(part)) addInlines(part, td, options)
        else td.append(tableElement(part, doc, options))
      }
    }
  }
  return element
}

function addInlines(inlines: readonly Inline[], parent: HTMLElement, options: RenderOptions): void {
  const doc = parent.ownerDocument
  let link: { href: string; element: HTMLElement } | undefined
  for (const inline of inlines) {
    // one link with emphasis in it comes as several inlines
    if (inline.href !== link?.href) {
      link = inline.href ? { href: inline.href, element: linkElement(inline.href, inline, doc, options) } : undefined
      if (link) parent.append(link.element)
    }
    let holder = link?.element ?? parent
    for (const [flag, tag] of [['strong', 'strong'], ['emph', 'em'], ['code', 'code'], ['sub', 'sub'], ['sup', 'sup']] as const) {
      if (inline[flag]) holder = holder.appendChild(doc.createElement(tag))
    }
    if (inline.kind === 'image') {
      // a picture from the web would tell its owner who reads the book, and when
      const url = inline.src && !isExternalHref(inline.src) ? options.pictureUrl(inline.src) : undefined
      if (url) holder.append(Object.assign(doc.createElement('img'), { src: url, alt: inline.alt ?? '' }))
      else holder.append(inline.alt ?? '')
    } else if (inline.text === '\n' && parent.tagName !== 'PRE') holder.append(doc.createElement('br'))
    else holder.append(inline.text ?? '') // spaces are part of the texts: nothing goes between them
  }
}

function linkElement(href: string, inline: Inline, doc: Document, options: RenderOptions): HTMLElement {
  const link = doc.createElement('a')
  if (!isExternalHref(href)) {
    link.href = '#'
    link.addEventListener('click', (event) => {
      event.preventDefault()
      options.onLink(href, inline)
    })
  } else if (/^(?:https?|mailto):/i.test(href)) {
    link.href = href
    link.rel = 'noopener noreferrer'
    link.target = '_blank'
  } // any other, such as javascript:, stays without an address
  return link
}
```

```ts
const pictures = new Map<string, string>()
const pictureUrl = (src: string) => {
  if (!pictures.has(src)) {
    const bytes = book.openResource(src)
    if (bytes) pictures.set(src, URL.createObjectURL(new Blob([bytes], { type: mediaTypeFromHref(src) })))
  }
  return pictures.get(src)
}
const goTo = (href: string) => {
  const at = book.resolveAnchor(href)
  if (at) show(at.spineIndex, at.blockIndex) // then scroll to its [data-block="…"]
}
const page = { language: book.metadata.language, ...book.pageInfo(i) }
renderBlocks(book.blocks(i), article, { page, pictureUrl, onLink: goTo })
```

**Chapter by chapter.** A page may hold several chapters, and a chapter several pages. Show the
part of each page that belongs to the chapter, and say with `first` where it stands there, so
that `data-block` stays the `blockIndex` of a `Position`:

```ts
const { start, end } = book.chapters()[c]
article.replaceChildren()
for (let i = start.spineIndex; i <= end.spineIndex && i < book.spine.length; i++) {
  const first = i === start.spineIndex ? start.blockIndex : 0
  const blocks = book.blocks(i).slice(first, i === end.spineIndex ? end.blockIndex : undefined)
  if (blocks.length === 0) continue
  const section = article.appendChild(document.createElement('section'))
  section.dataset.page = String(i) // the spineIndex
  renderBlocks(blocks, section, { first, page: book.pageInfo(i), pictureUrl, onLink: goTo })
}
```

`indexAt(chapters, at)` is the chapter to show for a link that leads to `at`.

The page has your styles, not those of the book. A few pages have `linear: false` in
`book.spine`, such as notes or answers: show one when a link leads to it. When the book is
closed, give the pictures back with `URL.revokeObjectURL`.

**Direction.** `book.pageInfo(i)` has what a page says of all its text; set it on the element
around the page. Many Hebrew and Arabic books say the direction only in their stylesheet, and
then it has none: the code above lets the browser go by the first letter of each block.
`book.pageProgression` is something else: which way the pages turn. It is `'rtl'` for many Japanese
books as well, whose lines may run from left to right. `blockAttributes: true` gives each block
its own `lang` and `dir`, or those of an element around it.

**Notes.** A link with the word `noteref` in its `epubType` leads to a note. Show the block
that `resolveAnchor(href)` finds, if the result has an `id`. If that block has an `epubType`,
those after it with the same one and no `anchors` belong to the note as well:

```ts
const onLink = (href: string, link: Inline) => {
  const at = book.resolveAnchor(href)
  if (!at) return
  if (!at.id || !link.epubType?.split(' ').includes('noteref')) return show(at.spineIndex, at.blockIndex)
  const [first, ...rest] = book.blocks(at.spineIndex).slice(at.blockIndex)
  const next = rest.findIndex((block) => !first.epubType || block.epubType !== first.epubType || block.anchors?.length)
  popUp([first, ...(next < 0 ? rest : rest.slice(0, next))])
}
```

**Highlights.** This keeps what a reader marked, and finds it again at any size of the window:

```ts
// What a reader marked, as page, block, and letter, so that it can be stored and shown again
// at any size. Works on the elements that render.ts makes; where several pages are shown at
// once, each stands in an element with its number in `data-page`.

export interface Point {
  /** `data-page`, or null where only one page is shown. */
  page: number | null
  /** `data-block` */
  block: number
  /** Letters of the block before this place. */
  letter: number
}
export interface Mark {
  from: Point
  to: Point
  text: string
}

/** The selection of the reader: `markOf(getSelection()!.getRangeAt(0))`. */
export function markOf(range: Range): Mark | undefined {
  const from = pointOf(range.startContainer, range.startOffset)
  const to = pointOf(range.endContainer, range.endOffset)
  return from && to && !range.collapsed ? { from, to, text: range.toString() } : undefined
}

function pointOf(node: Node, offset: number): Point | undefined {
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement
  const block = element?.closest<HTMLElement>('[data-block]')
  if (!block) return undefined
  const before = block.ownerDocument.createRange()
  before.selectNodeContents(block)
  before.setEnd(node, offset)
  const page = block.closest<HTMLElement>('[data-page]')?.dataset.page
  return { page: page === undefined ? null : Number(page), block: Number(block.dataset.block), letter: before.toString().length }
}

/** Where a mark is now, inside of `shown`. */
export function rangeOf({ from, to }: Mark, shown: HTMLElement): Range | undefined {
  const [start, end] = [placeOf(from, shown, true), placeOf(to, shown, false)]
  if (!start || !end) return undefined
  const range = shown.ownerDocument.createRange()
  range.setStart(...start)
  range.setEnd(...end)
  return range
}

function placeOf({ page, block, letter }: Point, shown: HTMLElement, isStart: boolean): [Node, number] | undefined {
  const element = shown.querySelector(`${page === null ? '' : `[data-page="${page}"] `}[data-block="${block}"]`)
  if (!element) return undefined
  const texts = shown.ownerDocument.createTreeWalker(element, 4) // text nodes
  let left = letter
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const { length } = node.nodeValue ?? ''
    // between two texts, a mark starts in the second and ends in the first
    if (left < length || (left === length && !isStart)) return [node, left]
    left -= length
  }
  return undefined
}
```

The letters are those on the screen. In `blockToText` a line break counts as one more, and a picture as
the letters of its `alt`, so an offset of the one does not fit the other: to mark a found sentence, look for its words in the `textContent` of
the block.

Where you show one page at a time, store its `spineIndex` with it. To color it without a change to the page, use
`CSS.highlights.set('marks', new Highlight(range))` and `::highlight(marks)`. Like a `Position`,
a mark is exact for one version of Spine: keep a [bookmark](#bookmarks-that-last) of its block and
its `text` too, and look for the text there after an update.

**What a book can do to you.** Nothing of it becomes HTML in the code above, so no script
runs. Two things are left, and the code takes care of both: links with other schemes than you
expect, and pictures from the web, which tell their owner who reads the book. `level` is at most
100; the code nests up to 20.

**In a worker.** A `Book` sent to another thread arrives without its functions, but everything
that they return can be sent. Keep it
in the worker, and ask it:

```ts
// worker.ts
import { blockInlines, isExternalHref, isSpineError, mediaTypeFromHref, parse, type Book } from '@abfcode/spine'

let book: Book
self.onmessage = ({ data }) => {
  try {
    if (data.open) {
      book = parse(data.open)
      postMessage({ toc: book.toc, metadata: book.metadata, pages: book.spine.length })
    }
    if (data.page !== undefined) {
      const blocks = book.blocks(data.page) // first: the warnings grow as pages are read
      const warnings = book.warnings.filter(({ path }) => path === book.spine[data.page]?.href)
      // `pictureUrl` of the renderer cannot wait, so the pictures come with the page
      const pictures = new Map<string, Blob>()
      for (const { src } of blockInlines(blocks)) {
        const bytes = src && !isExternalHref(src) && !pictures.has(src) ? book.openResource(src) : undefined
        if (src && bytes) pictures.set(src, new Blob([bytes], { type: mediaTypeFromHref(src) }))
      }
      postMessage({ page: data.page, blocks, pictures, info: book.pageInfo(data.page), warnings })
    }
    if (data.find) postMessage({ find: data.find, at: book.resolveAnchor(data.find) })
  } catch (error) {
    // an error loses its `code` on the way, so send that
    postMessage({ error: isSpineError(error) ? error.code : String(error) })
  }
}
```

## Bookmarks that last

A `Position` is exact for one version of Spine. A later one may read a book better and count
its blocks in another way, so a stored position needs the `VERSION` it is from. Text lasts
longer:

```ts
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
```

To know a book again when it is opened a second time, take a hash of its bytes. The identifier
in `metadata` is not enough: many books have none of their own, or share it with others.

## Search and retrieval

```ts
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
```

Give the search engine `before + ' ' + text`, and show `text`; a word found only in `before` is
at the end of the passage above. To show the place in the book,
use `book.blocksInRange(start, end)`. Pieces of one long paragraph have the same range;
`textRange` says which block of the page they are from, and which part of its text.

**Tokens.** Limits are characters (`string.length`), as Spine knows no tokenizer. English has
about four to a token, other languages fewer, so a limit guessed that way is passed now and then.
To count tokens, fill the passages yourself from small chunks:

```ts
const chapters = book.chapters()
const passages: { chapter: number; size: number; chunks: Chunk[] }[] = []
for (const chunk of book.chunks({ maxChars: 400 })) { // a paragraph each, or a part of one
  const size = countTokens(chunk.text)
  const chapter = indexAt(chapters, chunk.start)
  const last = passages.at(-1)
  if (last?.chapter === chapter && last.size + size <= 256) {
    last.chunks.push(chunk)
    last.size += size
  } else passages.push({ chapter, size, chunks: [chunk] })
}
```

A chunk that is larger than the limit by itself makes a passage of its own, so choose a `maxChars` that no
text of yours can exceed the limit with: in Chinese a character can be a token, or two. Chunks with
the same `textRange.blockIndex` are pieces of one paragraph: join those with a space, others with
an empty line. If you add the end of the passage before to each, take its tokens off the limit.

**A new edition.** The `id` of a chunk is made from its text, its place in the book, and the title and
identifier of the book. So a new title, or one more page at the front, changes the ids of all
chunks, though their text is the same; and in two editions with one title and identifier,
the same ids stand for the same passages. To compute only what is new, use a hash of the text as
the key of an embedding.

For words only, leave out what is no text: `{ imagePlaceholder: '', includeListMarkers: false,
includeHorizontalRules: false }`. Numbers of notes stay where they are in the text
(`realised?43`, where 43 is the number of the note), as links with the type `noteref`. To drop them, take the text from the blocks:

```ts
const plain = (block: Block) => blockToText({ ...block, inlines: block.inlines?.filter((inline) => !inline.epubType?.includes('noteref')) })
```

Store `VERSION` with an index, and make it again when that changes. See
[Keeping what you read](#keeping-what-you-read).

## Changing a book

`bookToSpec(book)` gives everything in the book as plain data, and `writeEpub(spec)` makes it a
file again. Both tell you of problems only if you ask:

```ts
const onWarning = ({ message, path }: Warning) => console.warn(path, message)
const edited = writeEpub(bookToSpec(book, { onWarning }), { onWarning })
```

Pages, stylesheets, and pictures stay byte for byte as they were, except that a page that no
reader accepts is repaired, an old doctype in an EPUB3 book becomes `<!DOCTYPE html>`, and a page
in another encoding becomes UTF-8. These are made anew each time:

- the package file, with new ids; it stands beside the contents page if all files of the book are
  in that folder, else at the top
- the contents page and the NCX, from `spec.toc`, `spec.landmarks`, and `spec.pageList`. Their
  labels are plain text, under the heading "Contents" and without the stylesheet of the source

`spec.chapters` are the pages of the reading order, one for each of `book.spine`, unless a page
is named there twice. **In a Kindle file they are pages too, not chapters.** The chapters are
the entries of `spec.toc`, which lead to places in them, such as `text/part0003.xhtml#place8850`.

| to change | do |
| --- | --- |
| the title | `spec.metadata.title = '…'` |
| a subtitle (EPUB3) | `spec.metadata.titles?.push({ value: '…', type: 'subtitle' })` |
| the ISBN | `(spec.metadata.identifiers ??= []).push({ value: '978…', scheme: 'ISBN' })` |
| the description, to nothing | `delete spec.metadata.description; delete spec.metadata.descriptions` |
| the cover | `spec.cover = { bytes, mediaType: 'image/jpeg' }` |
| the cover, to nothing | `delete spec.cover; delete spec.coverHref`. A reader may then take the first picture of the book, as `parse` does with a warning |
| a new chapter | see below |
| a chapter's name | the `label` of its entry in `spec.toc`, and `title` of the chapter. The heading in the text stays: it is content |
| the order | move the pages in `spec.chapters`, and the entries in `spec.toc` |

A new chapter needs a path that no other file has, and an entry in the contents list:

```ts
const href = 'text/chapter-43.xhtml'
spec.chapters.push({ title: 'Chapter 43', href, content: { text }, cssHrefs: ['styles/book.css'] })
spec.toc?.push({ label: 'Chapter 43', href })
```

The HTML of a page as it is in the book is `book.openTextResource(book.spine[i].href)`.
`blocksToXhtml(book.blocks(i))` makes clean HTML of it instead, without the classes of the book.

If you remove a page, `writeEpub` drops the entries that lead to it. Links to it on other pages
stay, since kept pages are never edited: there is a warning for each, and EPUBCheck calls them
errors. To edit the text of a page, change its
bytes, or have it as blocks with `documents: 'rebuild'`, which loses inline classes, wrappers, and
the sizes of pictures.

**A page from HTML.** What a Markdown library makes is HTML, and an EPUB page is XML: `<br/>`, not
`<br>`. markdown-it has the option `xhtmlOut`. Other fragments are rebuilt from their blocks, and
the warning says why. Inside a fragment, `src` and `href` start from the page
(`../images/map.png`), as in any HTML; everywhere else in a spec they start from the top of the
archive (`images/map.png`).

**Notes that pop up** come from blocks with `epubType: 'footnote'` and an id in `anchors`, and a
link to it with `epubType: 'noteref'`:

```ts
const content: Block[] = [
  { kind: 'paragraph', inlines: [{ kind: 'text', text: 'A claim.' }, { kind: 'link', text: '1', href: 'text/one.xhtml#n1', epubType: 'noteref' }] },
  { kind: 'paragraph', epubType: 'footnote', anchors: ['n1'], inlines: [{ kind: 'text', text: 'Its source.' }] },
]
writeEpub({ metadata: { title: '…' }, chapters: [{ title: 'One', href: 'text/one.xhtml', content }] })
```

The chapter needs the `href` that the link names. The note also stays where it is on the page. To
have reading apps show it only on a click, give the chapter as `{ xhtml }` with the note in an
`<aside epub:type="footnote" id="n1">`. EPUB2 has no such types: there the note is a
plain paragraph.

## From .txt files to a book

`findChapters` lists the chapters, a person corrects the list, and the same text with that list
makes the book:

```js
import { readFileSync, writeFileSync } from 'node:fs'
import { findChapters, textToSpec } from '@abfcode/spine/text'
import { writeEpub } from '@abfcode/spine/write'

const text = readFileSync('story.txt') // the bytes; { encoding: 'gb18030' } for old Chinese files
const onWarning = ({ code, message }) => code !== 'chapter_break' && console.warn(message)

const chapters = findChapters(text, { onWarning })
chapters[2].title = 'The Bridge' // another name
chapters[5].include = false // no chapter: its line stays in the text
chapters.push({ title: 'The Inn', line: 394, lines: 0 }) // one more, that starts before line 394
writeFileSync('chapters.json', JSON.stringify(chapters)) // for the next time

const metadata = {
  title: 'The Lantern Road',
  authors: ['A. Writer'],
  language: 'en',
  description: 'A courier walks a road that should not exist.',
  series: { name: 'Lanterns', index: 1 },
  identifier: { value: 'urn:uuid:…' }, // stays the same when the text changes
}
const spec = textToSpec(text, { metadata, chapters, onWarning })
spec.cover = { bytes: readFileSync('cover.jpg'), mediaType: 'image/jpeg' }
spec.resources = [{ href: 'styles/book.css', bytes: readFileSync('book.css') }]
for (const chapter of spec.chapters) chapter.cssHrefs = ['styles/book.css']
writeFileSync('story.epub', writeEpub(spec, { onWarning }))
```

**When the text has grown.** A stored list knows nothing of new chapters: their text would stand
at the end of the last one it has. Look for them behind it:

```js
const stored = JSON.parse(readFileSync('chapters.json', 'utf8'))
const last = (part) => Math.max(0, ...stored.filter((c) => (c.part ?? 0) === part).map(({ line }) => line))
const chapters = [...stored, ...findChapters(text).filter(({ part, line }) => line > last(part))]
```

**Several files** are one book: `textToSpec([{ name: '01.txt', bytes }, { name: '02.txt', bytes }])`, in
the order you give.

- Without an `identifier` of yours the book gets one that is made from all that is in it. It is
  another one after each correction, and a reading app may then take it for another book.
- A chapter's `content` is a list of blocks to look through and change, such as to drop notes of the
  author. What stands above the first chapter is `{ text }`; `textToParagraphBlocks(text)` of the
  writer makes blocks of it.
- Lines that belong together are joined, on a title page as well. `lineBreaks: 'preserve'` keeps them.
- A row of `* * *` stays a paragraph.
- In a spec that you write yourself, the `title` of a chapter goes into the contents list, not onto the page:
  begin its `content` with a heading. `textToSpec` does.

## Keeping what you read

Keep the file, if you can: a later version of Spine may read it better. What else to store:

| what | how long it holds |
| --- | --- |
| the file, or a hash of its bytes to know it again | always |
| a [bookmark](#bookmarks-that-last): the path of the page and some of its text | always, for that file |
| `metadata.identifiers` of the book itself | always; but other books may have the same, or none |
| an identifier `urn:spine:…` that `writeEpub` made | the same content gives the same one in all versions with one major number |
| blocks, metadata, contents, chapters, as JSON | the shape holds in all versions with one major number; what is in it, for one `VERSION` |
| `Position`, `textRange`, `Chunk.id`, `TocItem.id`, and letters counted in a text | one `VERSION` |

So store `VERSION` with all of the last two rows, and read the file again when it changes. The text of stored
blocks can change as well, since `blocksToText` of a later version may write a table in another way:
store the text too if you count its letters.

`JSON.stringify(book)` is not what you want: `manifest` is a `Map`, which JSON does not know, and
the pages are not in it. Store what the functions return:

```ts
const record = {
  spineVersion: VERSION,
  metadata: book.metadata,
  toc: book.toc,
  pages: book.spine.map(({ href }, i) => ({ href, ...book.pageInfo(i), blocks: book.blocks(i) })),
  chapters: book.chapters().map(({ text, ...chapter }) => chapter),
  warnings: book.warnings, // last: they grow while the pages are read
}
```

**Files from strangers.** `maxInflatedBytes` is the most that one file in an EPUB may unpack to. A page
above it comes out empty, with a `content` warning. All text of a book together may have as many
characters as that limit, or 268 million if that is more; pages after that are empty in the same
way. Kindle files have one text, and throw `invalid_input` above theirs. All of Spine is
synchronous, so to stop a file that takes too long, or too much memory, read it in a worker that
you can end.

## Errors in plain words

| `code` | what to tell people |
| --- | --- |
| `drm_encrypted` | This book is protected, and only the app of its shop can open it. |
| `unsupported_format` | This is a Kindle file. (See below.) |
| `invalid_zip` | This file is damaged or incomplete; download it again. (A file that does not begin with `PK` was never an EPUB.) |
| `empty_input` | This file is empty. |
| `no_spine` | This file is not a book, or nothing in it can be read. (A `.docx` ends here.) |
| `invalid_input`, `no_rootfile` | (A mistake in your code, not in the file; the message names it. But of a Kindle file: its text is larger than `maxInflatedBytes`.) |
| any other | This file is damaged, and nothing in it can be read. |

A file may have any name, so go by its bytes:

```ts
const kind = String.fromCharCode(...bytes.subarray(60, 68))
const book = kind === 'BOOKMOBI' || kind === 'TEXtREAd' ? kindleToBook(bytes) : parse(bytes)
```

A book that opened may still lack something. `book.warnings` has a `spine` warning at once if
pages are not in the file, and `content` warnings for pages that turn out damaged once they are
read. A page without blocks and with such a warning is lost text; tell people so. When you write such
a book again, `onWarning` of `bookToSpec` names each page and file that is lost.

A text file is any file without a better name for it: nothing in it says that it is one, and
`textToBook` makes a book of whatever you give it.
