# Guide: building with Spine

The [API reference](API.md) says what each function does. This page shows how they fit
together. The three programs here are files in
[`examples/`](https://github.com/ABFCode/spine-ts/tree/main/examples), which the tests run:
copy them and change what you like.

- [A reader](#a-reader): blocks on the screen, links, notes, and a worker
- [Bookmarks that last](#bookmarks-that-last)
- [Search and retrieval](#search-and-retrieval)
- [Changing a book](#changing-a-book)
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
  /** A link inside the book was clicked: go to `book.resolveAnchor(href)`. */
  onLink: (href: string) => void
}

/** Shows a page in `parent`, in place of what is there. Each block becomes an element with
 *  `data-block`, its index, to scroll to. */
export function renderBlocks(blocks: readonly Block[], parent: HTMLElement, options: RenderOptions): void {
  const doc = parent.ownerDocument
  parent.replaceChildren()
  parent.lang = options.page?.language ?? ''
  parent.dir = options.page?.dir ?? ''

  // open lists and quotations, by their level
  let nest: { kind: Block['kind']; ordered?: boolean; element: HTMLElement }[] = []

  const container = (block: Block): HTMLElement => {
    const { kind, ordered } = block
    if (kind !== 'list_item' && kind !== 'blockquote') {
      nest = []
      return parent
    }
    if (nest[0]?.kind !== kind) nest = []
    const level = Math.min(block.level ?? 1, 20)
    nest.length = Math.min(nest.length, level)
    if (nest.length === level && !nest[level - 1].ordered !== !ordered) nest.length--
    while (nest.length < level) {
      const element = doc.createElement(kind === 'blockquote' ? 'blockquote' : ordered ? 'ol' : 'ul')
      const outer = nest[nest.length - 1]?.element
      const holder = kind === 'list_item' ? (outer?.lastElementChild ?? outer) : outer
      ;(holder ?? parent).append(element)
      nest.push({ kind, ordered, element })
    }
    return nest[level - 1].element
  }

  blocks.forEach((block, index) => {
    const element = blockElement(block, doc, options)
    element.dataset.block = String(index)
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
      link = inline.href ? { href: inline.href, element: linkElement(inline.href, doc, options) } : undefined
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

function linkElement(href: string, doc: Document, options: RenderOptions): HTMLElement {
  const link = doc.createElement('a')
  if (!isExternalHref(href)) {
    link.href = '#'
    link.addEventListener('click', (event) => {
      event.preventDefault()
      options.onLink(href)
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
  if (at) show(at.spineIndex, at.blockIndex) // then scroll to [data-block="…"]
}
const page = { language: book.metadata.language, ...book.pageInfo(i) }
renderBlocks(book.blocks(i), article, { page, pictureUrl, onLink: goTo })
```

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
that `resolveAnchor(href)` finds, if the result has an `id`, and those after it with the same
`epubType` and no `anchors`.

**What a book can do to you.** Nothing of it becomes HTML in the code above, so no script
runs. Two things are left, and the code takes care of both: links with other schemes than you
expect, and pictures from the web, which tell their owner who reads the book. `level` is at most
100; the code nests up to 20.

**In a worker.** A `Book` sent to another thread arrives without its functions, but everything
that they return can be sent. Keep it
in the worker, and ask it:

```ts
// worker.ts
import { isSpineError, parse, type Book } from '@abfcode/spine'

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
      postMessage({ page: data.page, blocks, info: book.pageInfo(data.page), warnings })
    }
    if (data.find) postMessage({ find: data.find, at: book.resolveAnchor(data.find) })
    if (data.picture) postMessage({ picture: data.picture, bytes: book.openResource(data.picture) })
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
  return { spineIndex, blockIndex: Math.round(part * book.blocks(spineIndex).length) }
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
  page?: string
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
    const before = last.length > overlap ? last.slice(-overlap).replace(/^\S*\s+/, '') : last
    above = { chapter, text: chunk.text }
    return { ...chunk, chapter: chapters[chapter]?.title ?? '', page: pages[turned - 1]?.label, before }
  })
}
```

Give the search engine `before + ' ' + text`, and show `text`. To show the place in the book,
use `book.blocksInRange(start, end)`. Pieces of one long paragraph have the same range;
`textRange` says which block of the page they are from, and which part of its text.

For words only, leave out what is no text: `{ imagePlaceholder: '', includeListMarkers: false,
includeHorizontalRules: false }`. Numbers of notes stay where they are in the text
(`realised?43`, where 43 is the number of the note), as links with the type `noteref`. To drop them, take the text from the blocks:

```ts
const plain = (block: Block) => blockToText({ ...block, inlines: block.inlines?.filter((inline) => !inline.epubType?.includes('noteref')) })
```

Store `VERSION` with an index, and make it again when that changes.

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
| a chapter's name | the `label` of its entry in `spec.toc`, and `title` of the chapter. The heading in the text stays: it is content |
| the order | move the pages in `spec.chapters`, and the entries in `spec.toc` |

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

## Errors in plain words

| `code` | what to tell people |
| --- | --- |
| `drm_encrypted` | This book is protected, and only the app of its shop can open it. |
| `unsupported_format` | This is a Kindle file. (See below.) |
| `invalid_zip` | This file is damaged or incomplete; download it again. (A file that does not begin with `PK` was never an EPUB.) |
| `empty_input` | This file is empty. |
| `no_spine` | This file is not a book, or nothing in it can be read. (A `.docx` ends here.) |
| `invalid_input`, `no_rootfile` | (A mistake in your code, not in the file; the message names it.) |
| any other | This file is damaged, and nothing in it can be read. |

A file may have any name, so go by its bytes:

```ts
const kind = String.fromCharCode(...bytes.subarray(60, 68))
const book = kind === 'BOOKMOBI' || kind === 'TEXtREAd' ? kindleToBook(bytes) : parse(bytes)
```

A book that opened may still lack something. `book.warnings` has a `spine` warning at once if
pages are not in the file, and `content` warnings for pages that turn out damaged once they are
read. A page without blocks and with such a warning is lost text; tell people so.
