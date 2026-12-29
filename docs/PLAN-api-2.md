# Plan: the API for 1.0, second design

This is how the API of 1.0 came to be. It is built: the [reference](API.md) says what there is, and the [guide](GUIDE.md) how to use it.
After 1.0 a change that breaks apps needs a 2.0, so it was the time.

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
   Passages, hits, links, and blocks are all a `Span` of two places; `blocks`, `text`, and `html` take any.
3. **A chapter has two spans, and you choose.** `whole` is all of it, with the sections or chapters below. `own` stops where
   the first of them begins, so that the `own` of all chapters are the book once. `book.text(chapter)` does not compile.
4. **A letter is a letter.** It counts the same in a place, in `book.text(block)`, and in the page that `book.html` makes.
5. **A bookmark is words.** It is found again after an update of Spine and in a corrected edition.
6. **Content is a tree**, as on the page: lists have items, items have blocks.
7. **Loss is visible.** A `missing` block stands where text is missing, and `check()` says all that is wrong.
8. **One way to a file.** A new book is a plain object. An existing one is changed through a `Draft`. `writeEpub`
   takes both, and gives the bytes and the problems.
9. **One shape of metadata**, for reading and writing.
10. **All starts from the book.** What can be asked of a book is a method of it, not a function to be found somewhere.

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
article.innerHTML = book.html(chapter.whole) // with its pictures
```

### Highlight a sentence, and show it next year

```ts
// 0.26: 60 lines to copy, exact for one version of Spine

// next
const span = spanOfRange(getSelection().getRangeAt(0))
if (span) save(book.bookmark(span))
const found = book.locate(saved) // undefined if its words are gone; `saved.progress` says about where
article.innerHTML = book.html(chapter.whole, { marks: found ? [found] : [] })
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
for (const block of book.leafBlocks(book.span)) {
  if ('inlines' in block) draft.setInnerHtml(block, await translate(book.epub.innerHtml(block)))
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
| `spine`, `spineIndex`, `blocks(i)`, `pageInfo(i)` | `blocks(span)`; the files are in `book.epub.documents` |
| `Position`, `comparePositions`, `indexAt`, `textRange` | `Place`: `a < b` compares two |
| `chunks`, `mode`, `splitAtChapters`, `Chunk.id` | `passages`; a passage never has two chapters. No app stores the ids |
| `EpubSpec`, `bookToSpec`, `resources`, `cssHrefs`, and 20 fields of a chapter | `NewBook` and `Draft` |
| `WriteMetadata` and 6 more types | one `Metadata` |
| two layers of metadata (`title` and `titles`) | one value each; `other` and `book.epub.metadataElements` have the rest |
| `cellParts`, `tablesAt`, `level` of lists and quotations | the tree |
| `book.warnings`, `onWarning` | problems are a result, not a callback: `check()`, and `problems` of what is written |
| `tokenize`, `walkHtml`, `relativizeHref`, `mediaTypeFromHref`, `resolvePath`, `BUILTIN_RULES`, … | parts of the machine |
| switching repairs off, the choice among several package files, `compressionLevel` | none of the apps uses them; what is left out can come later, what is in can never go |
| pictures as `[image]` and lines as `---` in the text | read aloud in 292 and 180 of 439 books; ask for them if wanted |

The names are not fewer than today. What an app has to know is less: ten methods of `book` do nearly all.

## The last pass: what the books on API design say

- *When in doubt, leave it out: you can always add, but you can never remove.* And: *if it's hard to name, that's generally
  a bad sign* ([Bloch](https://www.cin.ufpe.br/~if669/files/MaterialDeEnsino/Referencias/api-design-oopsla-2006.pdf)). So `withSubchapters`, `isOutsideReadingOrder`, `lostShare`, `parentIndex`, `movePlace` went,
  with what they stood for.
- Programmers were 2 to 11 times faster at putting objects together when the object they start from had the method
  ([Stylos and Myers](https://www.cs.cmu.edu/~NatProg/papers/FSE2008-p105-stylos.pdf)). So `toHtml(book.read(span))` became `book.html(span)`.
- *The same name for the same concept, and different names for different concepts*, and few of them
  ([Blanchette](https://wwwbroy.in.tum.de/~blanchet/api-design.pdf)). So chapters are one flat list with a depth in every place: read, new, and found in a text.
- Readium finds places again by [the words before, at, and after](https://readium.org/architecture/models/locators) them, as `Bookmark` does.

**Flat or nested chapters?** Twenty-one developers (AI models, each new to it) wrote for three versions what is asked for every day, such as a sidebar, an audio book, the
text of one chapter for an AI. A small model of each version ran their code on real books. (Nesting is well defined: in 200 of 439 books
chapters stand below others, always directly behind them. But in 57 of the 200 one entry holds more than 90% of the text.)

| | work described | everyday requests | the same, declarations without comments |
| --- | --- | --- | --- |
| a chapter is its own text only, flat list | 41 of 42 | 30 of 30 | 30 of 30, but each developer calls `text(chapter)` misleading |
| a chapter is all of its text, nested | 40 of 42 | 30 of 30 | 30 of 30, but each developer calls `chapters` misleading: only the top level |
| flat list, `whole` and `own` | | | 30 of 30; one says "nothing misled me", one asks "`own`: own what?" |

So the results do not tell them apart, the complaints do. The third has the fewest names, and is what is planned.

## What was tried

| | result |
| --- | --- |
| a chapter put into the middle of a file, 212 books | 421 of 421 listed; the rest of the text the same in 420; EPUBCheck finds nothing new in 18 |
| a chapter taken out | 275 of 275 where the file can be cut there; the other third needs its blocks made anew |
| places | 400,000 pairs in the right order; 2,640 spans exact |
| stored quotations found again, also in a changed book | 2,636 of 2,640; the others stand twice |
| letters: place, text, and page | the same at 12,464 of 12,464 points; 2 of 3,136 blocks differ as a whole, to be looked at |

**Reviews.** The last one, of the declarations here, had six changes it called necessary; all are made. Before that, four of the second draft: a judge of APIs, an engineer who would have to build it, six demanding apps written
against the types, and three real apps. One of the third, which refused to sign it and wrote what the fourth should be.

**Tried cold.** Developers (AI models too) got the declarations and nothing else, no docs and no example, and kept what they wrote first.
The first round had less time with the comments than the others.

| 12 tasks each: draft 3, 4, 5, last | right at once | stopped by the compiler | wrong without a sign | impossible |
| --- | --- | --- | --- | --- |
| front-end | 7, 6, 5, **9** | 1, 2, 2, 0 | 4, 4, 5, **3** | 0, 0, 0, 0 |
| back-end and AI | 1, 3, 4, **5** | 0, 0, 1, 0 | 10, 9, 7, **6** | 1, 0, 0, 1 |

One try for each draft and side, judged by the one who wrote the code: the direction counts, not the number. What was still wrong in the last:

- "The third chapter": no book says which entry people call that. Only the title helps.
- Two books in one: the look of the second is lost. The largest gap; a method for that can come later.
- How much of the text is lost, as a share: impossible since `lostShare` went. No app asks for it; it can come back.
- The rest were slips, and sentences that could be read in two ways. Those are put right in the declarations here, and not tried again.

## What it costs

**Building.** In this order, each step leaves the library working, the riskiest first:

1. **Parser**: note for each block where it stands in the source and in which list, item, or quotation. The flat
   blocks stay as they are, which the present tests prove. *This is the step that can fail.*
2. **Draft**: add, rename, move, remove, replace, on what `bookToSpec` does today. Proof: the 212 books, EPUBCheck, and
   chapters whose begin and end stand in different elements.
3. **Places**: `blocks`, `text`, `targetOf`, `bookmark`, `locate` next to the old functions, and tested against them.
4. **The tree**, `html`, and writing from it. The large break: most tests know the flat blocks.
5. **Passages and search.** Never over the limit costs about six times the text through the counter.
6. **Metadata, `book.epub`, problems.**
7. **Out with the old, docs, guide.**

The cold test is made again after steps 3 and 5, with the real thing, and once more at the end with docs. What still misleads is
changed then, before 1.0.

**Speed** must stay: `chapters` reads the files that the contents list names, as today (War and Peace: 65 ms).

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
