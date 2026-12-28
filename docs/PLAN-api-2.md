# Plan: the API for 1.0, second design

A plan. Nothing of it is built. The declarations are in [PLAN-api-2.d.ts](PLAN-api-2.d.ts); they
type-check, with fifteen uses. After 1.0 a change that breaks apps needs a 2.0, so this is the time.

## Why not only new names

Twelve apps were built by newcomers from the docs alone. The same things went wrong again and again:

- `spec.chapters` are files, `book.chapters()` are chapters. In 439 real books 72% of the chapters begin
  in the middle of a file.
- A chapter that is added also needs an address and an entry in the contents list, or its text ends up in
  the chapter before.
- Every app works out by itself where a block, a link, a search hit, or a marked sentence is.
- Lost text is easy to miss.

Two library designers who never saw Spine were asked for the best such API. Both hid the files, used one
kind of place for everything, and changed books through an object that keeps contents and text together.

## The ideas

1. **Chapters for everyone, files for those who ask.** `book` speaks of chapters, `book.epub` has the files.
2. **One place, one span.** A `Place` is a text that can be stored, compared, and sorted, exact to the letter.
   Chapters, passages, hits, links, and blocks are all a `Span` of two places, and `read` and `text` take any.
3. **A letter is a letter.** It counts the same in a place, in `toText(block)`, and in the page that `toHtml` makes.
4. **A bookmark is words.** It is found again after an update of Spine and in a corrected edition.
5. **Content is a tree**, as on the page: lists have items, items have blocks.
6. **Loss is visible.** A `missing` block stands where text is missing, and `check()` says all that is wrong.
7. **One way to a file.** A new book is a plain object. An existing one is changed through a `Draft`. `writeEpub`
   takes both, and gives the bytes and the problems.
8. **One shape of metadata**, for reading and writing.

## Before and after

### Show a chapter, with its places

```ts
// 0.26
const { start, end } = book.chapters()[3]
for (let i = start.spineIndex; i <= end.spineIndex && i < book.spine.length; i++) {
  const first = i === start.spineIndex ? start.blockIndex : 0
  const blocks = book.blocks(i).slice(first, i === end.spineIndex ? end.blockIndex : undefined)
  renderBlocks(blocks, section(i), { first, pictureUrl, onLink }) // 144 lines to copy from the guide
}

// next
article.innerHTML = toHtml(book.read(chapter), { imageUrl })
```

### Highlight a sentence, and show it next year

```ts
// 0.26: 60 lines to copy, exact for one version of Spine

// next
const span = spanOfSelection(getSelection().getRangeAt(0))
if (span) save(book.bookmark(span))
const found = book.locate(saved) // undefined if its words are gone; `saved.progress` says about where
article.innerHTML = toHtml(book.read(chapter), { imageUrl, marks: found ? [found] : [] })
```

### Search, with a citation

```ts
// 0.26: write it yourself

// next
for (const hit of book.search('white whale')) show(book.chapterAt(hit.start).title, book.printedPageAt(hit.start), hit)
```

### Passages for an AI

```ts
// 0.26: characters only; a passage may have two chapters; overlap, chapter, and page by hand
book.chunks({ mode: 'size', maxChars: 1500, splitAtChapters: true })

// next
book.passages({ maxSize: 500, measure: countTokens, overlap: 50 })
```

### Change a book

```ts
// 0.26
const spec = bookToSpec(book)
const href = 'text/chapter-43.xhtml'
spec.chapters.push({ title: 'Chapter 43', href, content: { text }, cssHrefs: ['styles/book.css'] })
spec.toc?.push({ label: 'Chapter 43', href })
writeEpub(spec) // and no way to put it into the middle of a file

// next
const draft = editBook(book)
draft.addChapter({ title: 'Chapter 43', content: { text } }, { after: chapter })
draft.renameChapter(other, 'The Storm')
draft.metadata.title = 'Annotated'
const { bytes, problems } = writeEpub(draft)
```

### Translate a book, with its look

```ts
// 0.26: rebuild every page, and lose the look

// next
draft.setLanguage('fr')
for (const block of leafBlocks(book.read(book.span))) {
  const html = book.epub.innerHtml(block)
  if (html) draft.setInnerHtml(block, await translate(html))
}
```

### A new book

```ts
// 0.26
writeEpub({ metadata: { title: 'T' }, resources: [{ href: 'styles/book.css', bytes }],
  chapters: [{ title: 'One', content: [heading, ...blocks], cssHrefs: ['styles/book.css'] }] })

// next: the title is written above the text, and links go by a name
writeEpub({ metadata: { title: 'T', authors: ['A'] }, css, chapters: [
  { title: 'One', id: 'one', content: { text } },
  { title: 'Two', content: { html: '<p>As in <a href="#one">One</a>.</p>' } },
] })
```

### A text file that grows

```ts
// 0.26: take the stored list, and look behind its last line for new chapters by hand

// next
const chapters = findChapters(text, { previous: stored })
```

## What goes away, and why

| gone | because |
| --- | --- |
| `spine`, `spineIndex`, `blocks(i)`, `pageInfo(i)` | `read(span)`; the files are in `book.epub.documents` |
| `Position`, `comparePositions`, `indexAt`, `textRange` | `Place`: `a < b` compares two |
| `chunks`, `mode`, `splitAtChapters`, `Chunk.id` | `passages`; a passage never has two chapters. No app stores the ids |
| `EpubSpec`, `bookToSpec`, `resources`, `cssHrefs`, and 20 fields of a chapter | `NewBook` and `Draft` |
| `WriteMetadata` and 6 more types | one `Metadata` |
| two layers of metadata (`title` and `titles`) | one value each; `other` and `book.epub.metadata` have the rest |
| `cellParts`, `tablesAt`, `level` of lists and quotations | the tree |
| `book.warnings`, `onWarning` | problems are a result, not a callback: `check()`, and `problems` of what is written |
| `tokenize`, `walkHtml`, `relativizeHref`, `mediaTypeFromHref`, `resolvePath`, `BUILTIN_RULES`, … | parts of the machine |
| pictures as `[image]` and lines as `---` in the text | read aloud in 292 and 180 of 439 books; ask for them if wanted |

The names are about as many as today. What an app has to know is less: ten functions do nearly all.

## What was tried

| | result |
| --- | --- |
| a chapter put into the middle of a file, 212 books | 421 of 421 listed; the rest of the text the same in 420; EPUBCheck finds nothing new in 18 |
| a chapter taken out | 275 of 275 where the file can be cut there; the other third needs its blocks made anew |
| places | 400,000 pairs in the right order; 2,640 spans exact |
| stored quotations found again, also in a changed book | 2,636 of 2,640; the others stand twice |
| letters: place, text, and page | the same at 12,464 of 12,464 points; 2 of 3,136 blocks differ as a whole, to be looked at |

**Reviews.** Four of the second draft: a judge of APIs, an engineer who would have to build it, six demanding apps written
against the types, and three real apps. One of the third, which refused to sign it and wrote what the fourth should be.

**Tried cold.** Developers got the declarations and nothing else, and kept what they wrote first. This is harder than with docs
and examples, and the two rounds are not quite alike: in the second they read the comments first.

| 12 tasks each | right at once | stopped by the compiler | wrong without a sign | impossible |
| --- | --- | --- | --- | --- |
| front-end, third draft | 7 | 1 | 4 | 0 |
| front-end, fourth draft | 6 | 2 | 4 | 0 |
| back-end and AI, third draft | 1 | 0 | 10 | 1 |
| back-end and AI, fourth draft | 3 | 0 | 9 | 0 |

So the fourth was hardly better. This one, the fifth, takes away the causes they named, and has **not** been tried cold yet:

- a guess that looked like a hit (`isExact`) is gone: a span is where the words stand, or there is none
- chapters are the whole book, with files outside the reading order at the end
- from a selection to a span, and from a place to its element, by two functions (`/dom`)
- how much is lost, as a share; notes are marked; the last lines that could be lost or doubled in a text file are not

Some of what is left is no fault of the API: that a book cut from another needs an identifier of its own, or that `chapters()[2]`
is the copyright page. That is for the guide.

## What it costs

**Building.** In this order, each step leaves the library working, the riskiest first:

1. **Parser**: note for each block where it stands in the source and in which list, item, or quotation. The flat
   blocks stay as they are, which the present tests prove. *This is the step that can fail.*
2. **Draft**: add, rename, move, remove, replace, on what `bookToSpec` does today. Proof: the 212 books, EPUBCheck, and
   chapters whose begin and end stand in different elements.
3. **Places**: `read`, `text`, `targetOf`, `bookmark`, `locate` next to the old functions, and tested against them.
4. **The tree**, `toHtml`, and writing from it. The large break: most tests know the flat blocks.
5. **Passages and search.** Never over the limit costs about six times the text through the counter.
6. **Metadata, `book.epub`, problems.**
7. **Out with the old, docs, guide.**

The cold test is made again after steps 3 and 5, with the real thing, and once more at the end with docs. What still misleads is
changed then, before 1.0.

**Speed** must stay: `chapters()` reads the files that the contents list names, as today (War and Peace: 65 ms).

**The apps** change once. Of three, one needs a few lines, two get much shorter. The work is in what they have stored:
places from before this change have to be found by their words. For old chapters of one app that works for 93%.
Blocks stored as JSON are read again, as after each update.

## Left out on purpose

Adding is free after 1.0, taking away is not:

- async functions; `openBookAsync` can come
- merging two books, landmarks and page lists in a `Draft`, a page written whole as content
- a key for passages; blocks in table cells beyond one paragraph (the shape allows them)
- finding notes that a book does not mark

## To decide

1. **All of it, or only the eight changes?** All of it is a new surface: every app changes, and it needs real use before 1.0.
   The eight changes are small, and leave files, positions, and the two lists as they are.
2. **`openBook` for `parse`, `passages` for `chunks`.** These two only get a clearer name. The first stands beside `openKindle`; the
   second is no longer cut across chapters.
3. **What goes first.** What the newcomers found is fixed already, and can go out as 0.27 with the present API. This would be 0.28.
