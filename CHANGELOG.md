# Changelog

## 0.31.0 - 2027-01-02

No API changes, but some books get other chapters than before: more of them, and with their real titles. An app that remembers a place by the number of
its chapter should use a `bookmark` instead.

### Chapters that the contents list leaves out

- A very long entry of the contents list is looked into: a novel in a collection, or a part of a long book. If its chapters count (“Chapter 1”, “Two”, “III.”,
  “4 - A Name”), they stand one level below it, and the entry stays. If the entry is itself a chapter whose followers are not listed, they stand beside it.
- The same for a book without a contents list that a converter cut into files by size: it gets its chapters instead of those files.
- A number and a name in a plain paragraph is a title if such lines count up through the book.
- Each way to write a number is judged by itself, so the page numbers of a scanned book no longer hide its chapters. A number may be missing or misread.
- What may be scenes of a chapter, page numbers, years, verses, or the items of a list stays as it is, and so does a list that Spine wrote itself.
- `book.check()` says where this happened, with the code `contents`.
- Only entries that may have 100,000 letters or more are looked at. Opening a book and listing its chapters takes 10 to 20% longer on average, mostly in the
  books that have such entries.

## 0.30.0 - 2026-12-29

No API changes. The largest gains are in repeated lookups and large edits. Opening a book and reading all its text take about the same time as in 0.29.0.

### Reading

- `elementAt` and `rangeOfSpan` share an index of the blocks on a rendered page. It takes memory proportional to the number of blocks and refreshes when the page changes. In Chromium, 100 range lookups on a page of 1,000 blocks went from 49 ms to 0.3 ms.
- `search` within a span skips matches in unrelated blocks. With *War and Peace* in a single file and its search index ready, 100 paragraph searches for “the” went from 1.48 seconds to 1.2 ms.
- `passages` within a span starts at the requested chapter. Reading up to the start of the next file no longer uses up the text budget on that file.
- `printedPageAt` skips files without page labels. Rendering 1,000 highlights across paragraphs in *War and Peace* went from 258 ms to 21 ms.

### Editing and importing

- `findChapters` checks nearby matches first when carrying corrections to a revised text. Adding a preface to 3,000 chapters with similar first lines went from 13 seconds to 31 ms.
- `takeChapters` handles repeated picture names and ids faster. Extracting 1,500 illustrated chapters that reuse both went from 307 ms to 20 ms.
- Moving a chapter in a 3,000-chapter book and writing a book with 5,000 small files each took about half the time. Listing long runs of untitled pages is faster too.

## 0.29.0 - 2026-12-29

No code has to change. `metadata.other` has more in it than before, and an open book takes more memory once it is searched.

### What the first app that uses the new API ran into

- `book.isComplete` says at once, without reading the book, that a part of the file is missing or that pages it lists are not in it. `check()` says which.
- A series that is taken away is gone, also where a book has it twice or does not say what kind of collection it is.
- Whatever a book says more than once can be seen and changed: other titles, descriptions, rights, dates, and series stand in `metadata.other`.
- `isImplied` marks a list item that the book does not have, but only text right in the list.
- `targetOf` is quick also where links lead to many files in turn: 400 links into 20 long files take 0.2 seconds the first time and next to nothing then, and took 1.6 each time.
- To give an app all blocks takes 0.9 of the time of 0.28.0, where they were locked the slow way.

### What an app does again and again on an open book takes a small part of the time

- `locate` finds bookmarks whose place has moved, as in a new edition, in a hundredth of the time or less: a hundred highlights in War and Peace took
  6 seconds, and take 45 ms. In a book of one long file, `bookmark` and `locate` do not read the file anew for each.
- `search` keeps the words of the files that it has looked at: the second search takes about a thirtieth of the time. In verse, the first is five times as fast.
- `html` with its pictures inside takes an eighth of the time in Node, and a quarter in browsers.
- `takeChapters` takes a third of the time, and less in books of many chapters.
- For this an open book takes more memory once it is searched, or bookmarks that have moved are looked for: about as much as its text for each of the two.
- With `matchCase`, `search` finds the Greek end-sigma in all paragraphs, and not only in those without double spaces. All other results are the same.

## 0.28.0 - 2026-12-29

A new API, for 1.0. All that apps had to work out themselves is now asked of the book: the HTML of a chapter, search,
passages for AI, exact places, bookmarks that last, and changes that keep links and contents right. It was tried out by newcomers in
several rounds, and reviewed five times.

**Every app has to change with it.** The old API is gone. [Coming from 0.27 or earlier](docs/GUIDE.md#coming-from-027-or-earlier) has the old names beside the new ones, and
shows how stored positions become bookmarks. Passages that are stored, as for AI, are to be made anew. Who cannot change yet stays with 0.27.0.

This is meant to become 1.0 as it is, once apps have used it for a while.

### New

- `openBook` gives a `Book` of chapters, not of files. Each has two spans: `whole`, with the chapters below it, and `own`, without them.
- Places are strings, exact to the letter, that can be compared, sorted, and stored. `book.text`, `html`, `blocks`, and `leafBlocks` take any span of them.
- `book.html` gives safe HTML with pictures, places, links, and marks. `spanOfRange`, `rangeOfSpan`, and `placeOfPoint` of `@abfcode/spine/dom` go between a page and the book.
- `book.search` finds words whatever their case, accents, and quotation marks, also as whole words only.
- `book.passages` cuts by any measure, such as tokens, with overlap, at sentences, and never over the end of a chapter.
- `book.bookmark` and `book.locate` find words again in another edition, also between corrected ones, or say that they are gone.
- `book.printedPageAt` is exact: in 300 books with printed pages, four of five begin inside a paragraph.
- Blocks are a tree: lists have items, items have blocks, tables have cells with blocks. Lost text is a `missing` block.
- A `Book` never changes: the chapters, blocks, and lists that it gives you are locked, and `structuredClone(block)` is yours to change.
- Chapters have roles: cover, preface, notes, index, and others.
- `editBook` changes a book: chapters are added, renamed, moved, and removed, blocks replaced, and the pages stay as they are but for that. A stylesheet can be put on every page, over the look of the book or in place of it.
  Read-aloud audio stays with its text.
- `takeChapters` takes chapters out of books, with their pictures and working links, for another one.
- `findChapters(text, { previous })` keeps corrections when a text grows.
- What came through of a download that stopped is read, also when bytes are missing in the middle, and the rest told of. `check()` also compares the checksums of all files, and says when a Kindle
  file has less text than it should.
- `book.check()` and the `problems` of `writeEpub` say what is wrong, with a severity.
- A Kindle file without a contents list has a chapter for each heading, and not only for the first of each page.
- Text in UTF-16 is read also without a byte-order mark.

### Changed

- The list of chapters does not read the book: it takes a fifth of the time that it took to find where the entries of `book.toc` lead.
- To read all text takes up to 1.3 times as long as in 0.27.0, which did not make a tree or note languages. To write a book takes less time than before,
  to change one a tenth more. The parser is 65 KB minified and gzipped, and was 41, with HTML, search, passages, and bookmarks now in it.
- Errors have eight codes, each with something that an app can do about it.

### Gone

- `parse`, `bookToSpec`, `textToBook`, `kindleToEpub`, and all other names of 0.x, and with them the options that no app used: switching repairs off,
  the choice among package files, own rules for headings, and the compression level.

## 0.27.0 - 2026-12-28

Importing a text takes 84% of the time of 0.26.0, on 50 real texts, and `textToSpec` alone, which
does not write the book, 73%. Reading a Kindle file is a little faster too. The books made are the
same, of 300 texts in several shapes and modes.

Twelve apps were built by newcomers who had only the docs. What they ran into is fixed
or explained. No code has to change. Of 2,062 books, texts, and Kindle files, the texts and blocks are the
same as with 0.26.0. If you store the `start` of chunks, or where links lead, make those anew.

### Changed

- The tests that all lines of a text go through, and nearly all fail, say no sooner: for titles in
  capitals, and for chapters and prologues in other languages.
- A chunk starts at its first block with text. It started at an empty one above, which can be in the
  chapter before: 138 of the 2,854 chunks of Moby-Dick had the wrong chapter by `start`. Ids are the same.
- `resolveAnchor` gives the first block that shows something, not the empty line that has the id. In one
  book of nine, some links led to the chapter before the one they name; in Moby-Dick all 138 did.
- `bookToSpec` and `kindleToSpec` set `excludeFromToc` only on pages that the contents do not list. So
  `delete spec.toc` gives a list made from the chapters, not an empty one.
- `writeEpub` warns when no page uses a stylesheet of the book.
- Wrong values stand in quotes in messages: "must be a whole number from 1, got '1'".

### Fixed

- `bookToSpec` tells of each page and file that is damaged or over the size limit, and of pages that were put
  right or rebuilt. Half of a damaged book could be gone from the new one without a word.
- `isExternalHref` and `resolvePath` skip what browsers skip in an address. `java&#10;script:…` was
  taken for a link inside the book.
- A link without text has no `epubType: undefined` anymore, which JSON lost.
- `parse` refuses a `rootfilePath` that is no text, instead of a `TypeError`.

### Docs

- The guide shows how to show a chapter with its positions, keep highlights, fill passages by tokens, make a book
  from text files, add a chapter, and what of a book to store, and how long it holds.
- Its rule for notes showed the text below some of them, and its bookmarks could lead behind the last
  block of a page.

## 0.26.0 - 2026-12-27

No dependencies anymore, and faster in everything but opening a book. Measured on 70 real EPUBs and 45
texts and Kindle files, not only on the books of the benchmark:

| | time, of what 0.25.0 took |
| --- | --- |
| Rewrite a book | 38% |
| Load the package, in Node | 58% |
| Write a book from blocks | 82% |
| Import a Kindle file | 86% |
| Chunks | 87% |
| Import a text | 88% |
| Read all pages | 89% |

Of 2,062 books, texts, and Kindle files, all results are the same as with 0.25.0, and so are the files in
all books written. Only the zip around them differs. No book has to be parsed or written again. The
API stays as it is.

### Changed

- `fflate` is gone. Spine has an unzipper of its own for browsers and for damaged files, which stops
  at the limit to the byte, and a packer made for many small texts: it takes 60 to 70% of the time,
  and files get about 1% smaller.
- `writeEpub` does not pack again what is unchanged since `parse`: it stays as it was packed in the
  source. It is unpacked and compared first, so that bytes changed in place are written as they are now.
- So the zip of a rewritten book depends on how its source was packed. The spec that `parse` and
  `bookToSpec` gave and a copy of it, such as one by `structuredClone`, give the same files, but no
  longer always the same bytes. They do with a `compressionLevel`.
- A picture, sound, or font of which a sample does not get smaller is stored, not packed.
- Rewritten books are 0.5% smaller than from 0.25.0, on average. With a `compressionLevel` everything
  is packed anew, and always.
- `writeEpub` refuses a book of more than 4 GB, and the path of a file with half a character in it.

### Fixed

- A book with other bytes in front of it, such as those of a download that went wrong, can be read.
- A file whose name has the character `\ufffd` in it is found.
- A gap in the list of chapters, blocks, or files is refused as `invalid_spec`, no longer a `TypeError`.
- A page with the letter `İ` in front of its doctype is written with one doctype, no longer with half of
  a second.
- Where the runtime has no zlib, as in browsers, a file that is cut off counts as damaged, as in Node.
- `compressionLevel: null`, as JSON of other languages says it, is the same as none.

## 0.25.0 - 2026-12-27

Some 800 new tests, and the faults that writing them brought to light. They come from 26,000 small
deliberate mistakes in the source, one at a time: what no test noticed, but a real book did, has a test now.

Few results change. Compared with 0.24.0: the text or chapters of 1 of 1,412 EPUBs, the rewritten
files of 3, and a warning about one more; 20 of 350 Kindle files, of which 16 only have a table
back in the middle; and the chapters of 42 of 300 texts read without `stripBoilerplate`, whose
headings are now none of Project Gutenberg's. Parse stored books again, or keep what you stored
with the `VERSION` it came from. The API stays as it is.

### Fixed

Text import:

- Project Gutenberg's "\*\*\* START OF…" and "\*\*\* END OF…" were chapters in 42 of 300 texts read
  without `stripBoilerplate`. The headings of the license below the end are none either.
- The first part ("PART ONE") was lost below a contents list without a heading.
- Lines in capitals were chapters in a text that begins with its first title.
- `**Name** - Chapter 1: **Title**` lost the first and last of its asterisks, and only those.

Reading:

- Bold and the like that is never closed in a table cell or caption ends with it, as in browsers, and not
  with the page. An end tag in a cell does not end what is on around the table.
- An id at the very end of a page was lost if ids stood in front of it.
- A `<pre>` in a table cell keeps the indent of its first line.
- Labels in a drawing without a picture ran together, and with its text.
- An empty `<code id>` made an empty paragraph.
- A page that names a 16-bit encoding (`ISO-10646-UCS-2`, `csUnicode`), but is not in one, was garbage.
- A heading that is only a picture without words gave the title "[image]". A chapter now has the
  next heading or the file name, and an entry of `deriveTocFromHeadings` is "Untitled".
- The cover of a book that names none was not found if its address had a `#` or `?`.

Writing:

- EPUB2: no `opf:file-as` and `opf:role` but on people, and no language or direction of the package;
  a warning names them. No tables and figures without content, and no `<meta>` that XHTML 1.1 does
  not know, which had no effect.
- A repaired page without a title gets that of its chapter: EPUB does not allow an empty one.
- A warning for file names that EPUB does not allow, such as those with a `*`.
- A `<base>` that is no address counts as none.
- No warning about `headLinks` that nobody gave.
- `prettyPrint: false` leaves out the indent of the contents pages as well.
- A link in the head of a page follows a page that got another path.

Kindle files:

- `<font size="+1">` in the newer format was the smallest size, not one larger. Size 7 no longer
  grows with the text around it.
- Cells directly in `<thead>` or `<tbody>` stay there.
- Tables in the middle of the page stay there.
- In the newer format pictures keep their place in the line, and a border is CSS: EPUBCheck refuses
  the attribute.
- The style of an element counts more than its old attributes.
- A line across a heading is a line break, and lists may count from below zero.
- The name of a page is its first heading with words, not a picture above it.
- The title of a plain-text Kindle file was cut if a letter ended in the byte A0.

## 0.24.0 - 2026-12-27

Reading is on average more than twice as fast as in 0.23.0, and gives the same: of 2,062 books,
all blocks, chapters, chunks, ids, warnings, and rewritten files are identical. The API stays as
it is, there is no new dependency, and what you stored with 0.23.0 can stay: no book has to be
parsed or written again.

| | time, of what 0.23.0 took, on average | of what 0.12.0 took |
| --- | --- | --- |
| Open a book | 55% | 65% |
| Read all pages | 41% | 39% |
| Chapters | 43% | 43% |
| Chunks | 43% | 39% |
| Rewrite a book | 74% | 60% |
| Write a book from blocks | 91% | 95% |
| Import a text | 90% | 133%, but it finds the right chapters |
| Import a Kindle file | 95% | |

### Changed

- Files are unpacked by the unzipper of Node, Bun, or Deno where there is one, without an import,
  so that browsers are not affected.
- A book keeps less in memory: the unpacked bytes of a page go once its blocks are made. For a
  novel of 3,000 chapters that is 16 MB of 45.
- The NCX of a book that also has an EPUB3 contents page is read only if it has a page list. A
  flaw in one without is no longer a warning.

### For contributors

- `pnpm bench` works again (its options were gone from Vitest 5) and covers every task. New are
  `bench:compare`, against any published version, and `bench:others`, against other libraries.
- `pnpm verify:perf` compares with published releases. Before, it compared books with each other, and
  did not notice that everything had become slower since 0.12.0.

## 0.23.0 - 2026-12-27

Rewritten books work in web readers built on epub.js: write books again whose contents list
does not work there. Found by opening 2,078 books, before
and after rewriting, in KOReader, foliate-js, and epub.js, and by building four small apps
with nothing but the documentation.

The API only gains members, and few results change. Parse stored books again, or keep what
you stored with the `VERSION` it came from:

- The text and chunk ids of verse that is set in with no-break spaces: 72 of 1,418 EPUBs and
  16 of 350 Kindle files have some. Blocks, chapters, and positions stay as they were.
- Chapters of imported text, in 8 of 300 books.
- `book.warnings` says more, so an app that shows them shows new ones.

### Added

- A [guide](docs/GUIDE.md): a reader, bookmarks that last, search, and changing a book, with
  tested code in `examples/`. The package has it, and the API reference.
- `book.pageInfo(i)`: the language and direction that a page says for all its text. A page in
  Hebrew or Arabic whose package does not say so could not be known before.
- With `blockAttributes: true`, a block also has the `lang` and `dir` of an element around it.
- `chunks()`: `textRange` says from where in which block the piece of a long paragraph is, and
  `splitAtChapters` begins a chunk at each chapter.
- Warnings when a title or cover is taken from the first page because the book names none,
  and as soon as a book is opened when pages of it are not in the file.

### Changed

- `writeEpub` puts the package file and the NCX beside the contents page, where all files of
  the book are in that folder, and not at the top of the archive.
- `blocksToXhtml` writes blocks of one `epubType` in one `<section>`, and the blocks of a note in
  one `<div>` with its id, so that reading apps show all of a note. The type was on each block
  before.
- A new cover for a book without one goes into the folder of the book, not to the top.
- Text import: `lineBreaks: 'preserve'` keeps how far a line is set in, as no-break spaces.
- The warning for XHTML that has to be rebuilt says why.

### Fixed

- The contents list of a rewritten book did not work in epub.js, which many web readers use:
  of 1,428 books this broke 879. It finds the page of an entry only if the contents page and
  the package name it alike.
- Text import: a number and its title that the contents page of the book lists on two lines
  ("CHAPTER II", "The Farm") are one chapter, and not one without text and another; and the
  first chapter keeps its number.
- Text import takes no longer than in 0.21.0: the third that 0.22.0 added is gone.
- EPUBs made from Kindle files: of 350 books, 119 had messages from EPUBCheck, and now 23.
  Attributes of Kindle's own, numbers on the items of bullet lists, and blocks inside a
  `<span>` are put right, and `<font>` and `bgcolor` become CSS.
- Pages that are put right keep the `>` in their stylesheets. Some reading apps, such as
  KOReader, do not take `&gt;` for it.
- A cover whose media type is none (`media-type="cover"`) is found.
- In the text of verse, the first line of a block lost its indent and the others kept theirs.
  Now what all lines are set in by is left out, and the rest stays.
- Wrapped lines of Japanese are joined without a space also where one ends or begins with
  `ー`, `・`, `…`, or a dash.
- `extractDocumentMetadata` and the warnings of `writeEpub` know the pictures of a `srcset`.
- A target of EPUB2 for pages in HTML5, such as those of newer Kindle files, gives a warning.
- `level` is 100 at most: a page of 5,000 nested quotations made readers nest as many.

## 0.22.0 - 2026-12-26

Spine reads Kindle files. Text import names the chapters it finds, and finds more; chunks
are cut at better places; and a rewritten book keeps more of what it had.

The API only gains members, but results change. Parse stored books again, or keep what you
stored with the `VERSION` it came from:

- Texts and ids of chunks with a size.
- Titles and positions of the chapters of an imported text.
- Block positions in EPUB pages that have a picture inside a drawing, as many covers do.
- The error for a Kindle file given to `parse()`: `unsupported_format`, not `invalid_zip`.

Text import takes about a third longer than in 0.21.0, some 40 ms for a book.

In 300 random books kept aside for scoring, 82% of the main chapters (the top level of
the contents list, with 1,500 characters or more) are found, up from 77%, and 48% of all
entries of the contents list, up from 45%; 84% of the cuts are entries of that list, from
85%, as many lists leave out chapters that are found now. Of 59 web novels all are cut as
before.

Found by reading and rewriting 4,100 more EPUBs, none of them used in a test before: each
opens, every page has the text that a browser shows, and no text is lost by rewriting.

### Added

- Kindle files: `@abfcode/spine/kindle` reads the older Mobipocket format and the newer
  KF8 (`.mobi`, `.prc`, `.azw`, `.azw3`) with `kindleToBook`, `kindleToEpub`, and
  `kindleToSpec`. Text, structure, links, pictures, cover, contents list, and metadata
  come over, and of KF8 also stylesheets and fonts. Files with DRM throw `drm_encrypted`;
  KFX is not supported.
- The error code `unsupported_format`. `parse()` throws it, instead of `invalid_zip`, for
  a Kindle file, and says where to take it.
- The name below a chapter's number is part of its title: `CHAPTER I: The Mill`, where
  the title was `CHAPTER I`. A book must have such a name below most of its numbers.
- German numbers after nineteen (`Zwanzigstes Kapitel`, `Einundzwanzigstes Kapitel`).
- Pictures inside a drawing (`<svg><image xlink:href="…"/></svg>`), as most cover pages and
  many illustrations are made, are pictures like an `<img>`: in the blocks, in the text
  as their description or `[image]`, and as the cover of a book that names none. The
  `<title>`, `<desc>`, and `aria-label` of the drawing are the description; in a drawing
  without a picture they are text as before. Pages that had no blocks have one now, so
  positions stored for such books may shift.
- An EPUB whose contents list is of no use, and that has no other sign of its chapters, is
  cut at the lines that a contents page without links lists, where they come again in the
  same order. Of 208 such books in the sweep 34 have their chapters now.
- In a book without a useful contents list, chapters are also found where a converter ran
  their titles into the text ("CHAPTER ONE It was a cold morning…"), as in some old Kindle
  files. The numbers must count. In other languages than English they are digits or Roman
  numerals ("Kapitel IV").
- `tokenize` has the option `keepCase`.
- `KindleOptions.decode`, for the text of older files in encodings that the platform does
  not know. Without a decoder for such a file there is a `lossy_decoding` warning.
- What is said about a `<meta property>` or by a refining `<link>` is read, and stays in a
  rewritten book: who certified the accessibility of a book, or the web page of an author.
  All 400 Standard Ebooks of the test books lost some of it. See `metadata.refinedProperties`,
  `refinements` of links and collections, and `href` and `refinements` of a `Refinement`.
- `authority` of an identifier: the list that its `scheme` is from, such as
  `onix:codelist5` for `15`.

### Changed

- `chunks()` with a size cuts a long sentence after a comma, semicolon, colon, or dash, where
  it took the last space, or in Chinese and Japanese any character. In 300 random books,
  cuts of 300 characters in the middle of a phrase fell from 27% to under 4%. It also knows the
  full stops of Hindi, Urdu, Arabic, Amharic, Khmer, and Burmese, and does not take "Mr."
  or "p. 12" for the end of a sentence. In Chinese and Japanese the closing mark of what is
  said stays with it (「走吧。」). Texts and ids of such chunks change.
- Titles that only empty lines show count for more than lines in capitals, if there are
  more of them, and they name the stories of a collection whose parts are counted from I
  in each. Marks for bold and italics around a title are left out, but not from Markdown
  headings and the lines of your own rules.
- `bookToSpec` puts a broken page right instead of rebuilding it: it closes what was left
  open, drops end tags without a start, and escapes what has to be, so formulas, drawings,
  classes, and picture sizes stay. A page is still rebuilt from its blocks if it would not
  read exactly the same. Of 298 broken pages in the test books, 296 are put right.
- Text import: `chapters()` of an imported text gives the chapters that the import made or
  that you chose, and does not look for others in a long one (`chapters: 'none'` gave them
  all the same). The book holds the mark `<meta name="spine:chapters" content="settled"/>`.
- Text import: the items of a list, and what is said after a dash, are paragraphs of their
  own where the text begins a line for them; so are paragraphs shown by an indent only.
- Contents lists, landmarks, and page lists are written without entries that lead to other
  sites or to the generated contents page; EPUB allows neither. There is a `toc` warning.
- A book of several package files says so in a `container` warning, with the path it read.

### Fixed

- Pages rebuilt from blocks for EPUB2 keep the numbers of their lists, where they began
  again at 1 after a paragraph; a list that starts later has its numbers as text. A figure
  stays one block. The lines of a `<pre>` in a table cell stay, in EPUB3 too.
- An identifier with the same value as the book's own but another scheme is kept.
- `bookToSpec` gives a page at a path that cannot be written another name, which
  its links follow (all pages are rebuilt from blocks then), instead of
  `writeEpub` refusing the book, and puts the pages in the main reading order if none is
  (`linear="no"`). A page that names an old encoding but has only plain letters is marked
  as UTF-8. The spec shares no arrays with the book.
- `metadata.coverHref` is empty when the first picture is on another site or missing, and
  `cover()` never gives a page.
- A page is found when its name in the archive has accents as separate characters, as macOS
  writes them, and when the manifest names a place in it (`a.xhtml#start`).
- A block of a kind that `writeEpub` does not know is written as a paragraph; it was lost.
  Line breaks inside a text are written as `<br/>`. Blank identifiers count as none.
- Text import: the first of several `# Dawn`, `# Dusk` headings is a chapter, and no longer
  the title of the book, unless next to nothing stands between it and them. So is a sole
  `#` heading that stands below more than a few lines of text. `# Dedication`,
  `# Contents`, `# Notes`, and the like are never the title.
- Text import: a contents page with a long summary of "Chapter I" to "Chapter V" is not
  taken for the chapters of a text that heads them "I" to "V".
- Text import: web novels with one paragraph per line and an empty line now and then keep
  their paragraphs in Chinese, Japanese, Arabic, Hindi, and other scripts without capitals,
  if their sentences end with a mark.
  Wrapped lines of Chinese and Japanese are joined without a space; those of poems and
  lists of names are not.
- Text import, and `{ text }` chapters in `writeEpub`: no-break and other special spaces
  stay ("Quoi ?", "10 000"). The line ends U+0085, U+2028, and U+2029 end lines.
- Text import: a `#` comment in indented code is no heading, `# Title #` loses both marks,
  the line of `=====` below a heading is left out, a title of control characters counts as
  none, `metadata.titles` serves without a `title`, `Jean-Christophe 1.txt` keeps its hyphen,
  and the result shares no arrays with your options.
- The entries of a printed contents page that names each chapter, its page, and what
  happens in it are not taken for the chapters.
- Single words in angle brackets that a tool turned into elements ("one of the `<top>`, the
  queen") are part of the text, as phrases already were.
- A superscript or subscript that a page leaves open ends with its paragraph, as in a
  browser, and no longer holds for the rest of the page.
- Links, package paths, and names in the archive that are written with backslashes lead
  to their files. Such books could be read only in part, and not rewritten.

## 0.21.0 - 2026-12-25

Text import finds many more chapters. Nothing in the API changes, but the same text can
give more chapters than before, so positions stored by chapter number may shift when it
is imported again. EPUBs whose contents list works are cut as before.

### Added

- Text import finds titles that only the empty lines around them show, in any language:
  the rule `spacing`. In 144 random books kept aside for scoring, 49% of the entries of
  the contents list are found, up from 36%, and 84% of the cuts are right, up from 82%.
  No book lost a cut. Imports that joined such chapters, or missed some of them, have
  more chapters now; web novels are cut as before.
- Chapters in some forty more languages and scripts, among them Russian (`Глава 1`),
  Polish, Czech, Hungarian, Finnish, Greek, Turkish, Arabic, Persian, Hebrew, Hindi,
  Thai, Vietnamese, and Korean (`제1장`), with parts and acts of plays, and other Chinese
  and Japanese words for a chapter, such as `第五則`. Many of these are everyday words, so
  one counts only in a book that counts 1, 2, 3 with it, in digits, numerals, or words,
  and only where the other rules find next to nothing: books they cut stay as they were.
  Of 162 random books in 16 languages, 11 gained chapters and none lost any; the 670 test
  books and 21 web novels are cut as before. The rules are named `chapter-other` and,
  for prologues and the like, `front-back-other`.
- Catalan (`Capítol primer`) beside the other languages whose words are always believed.

### Fixed

- A Chinese title that stands at the start of its chapter's first paragraph is found in
  an EPUB whose contents list is of no use.

## 0.20.0 - 2026-12-24

The API is cleaned up for 1.0, so this release breaks more than usual. TypeScript points
at each place but one: `ManifestItem.href` is now the archive path, so look for that by
hand. Behind it are the fixes of a long bug hunt, tested on 670 store-bought and
converted books and 21 web novels.

### Breaking: names and shapes

| before | now |
| --- | --- |
| `writeEpub({ ...spec, options: { onWarning, prettyPrint, compressionLevel } })` | `writeEpub(spec, { onWarning, prettyPrint, compressionLevel })` |
| `spec.options.target`, `spec.options.fixedLayout` | `spec.target`, `spec.fixedLayout` |
| `spec.options.accessibility` | `spec.metadata.accessibility` |
| `options.deterministic` | gone: output always is; set `metadata.modified` for a real date |
| `bookToSpec(book, { preserveDocumentXhtml: false })`, `true` | `{ documents: 'rebuild' }`, `'keep'`; the default is `'repair'` |
| `textToEpub(text, { write: { compressionLevel } })` | `textToEpub(text, { compressionLevel })`; for `target`, use `textToSpec` |
| `metadata.pubDate` | `metadata.date` |
| `metadata.series`, `metadata.seriesIndex` | `metadata.series?.name`, `metadata.series?.index` |
| `metadata.rights` (list) | `metadata.rightsEntries`; `rights` is now the text of the first |
| `MetaValue.scheme` | `MetaValue.type` |
| `MetaValue.displaySeq`: 0 when absent | absent |
| `Identifier.scheme` (EPUB2), `Identifier.type` (EPUB3) | `Identifier.scheme` |
| `content: { xhtmlBytes }` | `content: { bytes }`, which may also be a picture |
| `cover: { href, mediaType }`, a text part with both `text` and `bytes` | refused by the types: a cover has `bytes` or names a resource, a part has one of the two |
| `refinements: { name: value }`, `properties` of written people, titles, and values | `refinements: [{ property, value, language?, scheme? }]` |
| `ManifestItem.path`, `ManifestItem.href` | `ManifestItem.href`, `ManifestItem.rawHref` |
| `cover().contentType`, `contentTypeFromHref` | `cover().mediaType`, `mediaTypeFromHref` |
| `ChapterPosition`, `TOCItem`, `FlatTOCItem`, `generateTOC` | `Position`, `TocItem`, `FlatTocItem`, `generateToc` |
| `chunkIndexAt(chunks, at)` | `indexAt(chunksOrChapters, at)` |
| `blocksToXhtml`: `documentTitle` beside `title`, `viewportContent` beside `viewport` | `title`, `viewport` (a size or a text) |

`extractStylesheetHrefs` (use `extractDocumentMetadata(…).stylesheetHrefs`),
`posixClean`, `posixDir`, `posixJoin`, `titleFromFilename`, `Segment`, and `Book.warn`
are no longer exported. `tokenize` and `walkHtml` stay, outside the stability contract.

### Breaking: behaviour

- A book is written with the language `und`, undetermined, unless you set
  `metadata.language`. It was `en`, for every imported text too.
- `metadata.identifier` takes the place of the first of `identifiers`, as other simple
  fields do. The old one stayed beside it.
- `metadata.series` gets a collection of its own among other `collections`. It was only
  in calibre's form, or nowhere with `alsoCalibre: false`.
- Titles taken from a heading are one line, also where the heading has a line break.
- `fixedLayout` alone makes a fixed-layout book. It only set the size of the pages.
- Values that were silently ignored are refused with `invalid_input` or `invalid_spec`:
  an unknown `mode`, `granularity`, or `titleSource`, a `compressionLevel` above 9,
  fractions in `maxChars`, a `maxDepth` that is no whole number from 1, a `level` outside
  1 to 6 in a heading rule, a `linear` that is no boolean, and any text option of the
  wrong kind.
- `MetaValue.refinements` holds only what has no field of its own, so no longer
  `file-as`, `role`, `display-seq`, or the type of a title or date.
- A container that names a missing package is `no_rootfile` when `scanArchive` is off.

### Added

- `onWarning` names the fields of a chapter that have no effect because its page is
  written as it is, chapters `spec.toc` leaves out or calls by another name, dates that
  are none, fields EPUB2 has no place for, a cover of an unknown type, and pages of a
  fixed layout without a viewport.
- `metadata.description` and `metadata.rights`, so reading and writing use the same names.
- Refinements that repeat, such as a name in Japanese and in Korean, are all kept, with
  their language.
- `parse` takes an `ArrayBuffer`. `blockInlines` and `comparePositions` are exported.
- `metadata.modified` takes any ISO date, such as `new Date().toISOString()`.
- The documentation lists what each warning code means, how to rename, add, and move
  chapters of a book, and says that text import is not a Markdown converter.

### Changed

- `chapters()` finds the chapters of a book whose contents list is of no use, such as
  one with the single entry "Start". 114 of the 670 books came out as one or two
  chapters although they have more than two files. Now 25 do: a converter cut them by
  size, with nothing that names a chapter. Books with a working list are cut as before.
  A `toc` warning says when a list was of no use, and whether chapters were found. Apps
  that call `chapters()` with the default options get new chapter lists for such books,
  so positions stored by chapter number shift.
- `卷二` and `漢書 卷二`, as in the Chinese classics, start a chapter. In text import the
  rule is named `cjk-volume` and needs three of them.
- Text import finds the chapters of serials, whose titles hold the number anywhere:
  `Title-342화(342/684)`, `Title - Chapter 569`, `**Chapter 12: X**`, `正文卷 第二章`,
  `134：X`. In 11 web novels set aside for scoring, 92% of the chapters are found, up
  from 45%, and 93% of the cuts are right, up from 75%. The rule is named `serial`.
- Text with one paragraph per line, as most web novels have it, keeps its paragraphs.
  Each chapter came out as a single one. Wrapped text is joined as before.
- An `{ xhtml }` fragment is written as it is. It was rebuilt from its blocks, which
  lost classes, spans and SVG without a word. A fragment that is not well-formed, or
  that is HTML5 in an EPUB2 book, is still rebuilt, and `onWarning` says so.
- An id on an empty element at the end of a paragraph belongs to the next block, where
  a reader lands. Chapters that start there no longer begin with that paragraph.
- An entry of the reading order that the manifest does not have is dropped with a
  warning. It was an empty page.
- `bookToSpec` puts plain stylesheets in `cssHrefs` only, so taking one out works. They
  stay in `headLinks` when one of them has a `media`, `title`, or other attribute.
- `writeEpub` always writes a contents list, as EPUB demands, and warns if it had to
  make one up.

### Fixed

- Words in angle brackets, such as `<Glory of Heaven>`, are read as text. They were
  taken for unknown elements and dropped: 41,000 characters in 8 of 1,170 books.
- `spec.cover = { bytes }` on a book read with `bookToSpec` also changes the cover page
  inside the book. It kept showing the old picture, which nearly every book has there.
- A page in an older encoding, such as Windows-1251 or Shift_JIS, is read in the
  encoding it names, and becomes UTF-8 when the book is rewritten. Its letters came
  out as `�`.
- Reading: a page whose `<head>` is never closed was empty; text with markup in titles,
  descriptions and contents entries came out in the wrong order; declarations inside a
  doctype left `]>` on the page, and their entities unread; CDATA sections were lost;
  archives with backslashes in their names were empty; spaces around an `href` or
  `idref` broke it; `epub:type` was missed under another prefix; `<ol>` with `start="0"`,
  a negative start, or `reversed` was numbered wrongly; UTF-16 without a mark was
  garbage; the frames and `epub:case` alternatives of a page were shown as text.
- `blockAttributes` also covers text that stands directly in a `<div>` or other container.
- The pieces of a long last paragraph share one range when empty blocks follow it.
- Text import: page numbers, sentences such as "Book I borrowed from her", and comments
  in code blocks were taken for chapters; words around a form feed or vertical tab were
  joined; a zero-width space hid a heading; leaving the first heading out of an edited
  list made the next one the book's title.
- A Project Gutenberg marker quoted in a story no longer cuts the book, and one that
  wraps is removed whole. Contents lists may have tabs, dashes or ellipses before the
  page numbers. An unknown `lineBreaks` is refused.
- Writing: books turned from EPUB2 into EPUB3 kept `<meta>` elements that EPUB3 forbids;
  EPUB2 pages built from blocks had empty bodies and rows and `start` attributes; list
  items without a `listIndex` became a list each; a chapter added without an `href`
  could clash with an existing one; CSS with `&` or `<` made the page unreadable; names
  with text such as `%41` were not found; an empty title made the book invalid; a cover
  without a `mediaType` was always called a JPEG.
- `writeEpub` refuses a spec of the wrong shape with `invalid_spec` and the name of the
  field. It failed with a `TypeError`, or wrote `undefined` into the book.
- Small hostile files could take minutes or all memory: a page named thousands of times,
  contents lists and folders of great depth, and long runs of the same element.
- `writeEpub` warns when kept pages do not fit the target, about landmarks it drops, names
  that differ only in case, and encrypted files that are gone.

## 0.19.0 - 2026-12-24

Rewriting a book leaves its sound pages exactly as they are. Until now every regular
test book came from Project Gutenberg. 435 others were added, among them comics,
right-to-left and vertical books, some thirty scripts, fixed layouts, scanned books,
InDesign books, and the W3C's own tests; and 3,498 full-size books were read and
rewritten once. This release fixes what they showed.

Of the 500 regular test books, 25 read with different text than in 0.18.0, each
because of a fix below, so positions stored for such books may shift. In 119 books
the contents list is the same but its entries have new ids: match stored entries by
`href`, not `id`.

### Changed

- `bookToSpec` keeps every sound document exactly as it is and rebuilds only broken
  ones. Rebuilding dropped wrapper elements, inline classes, and picture sizes: of
  583 sampled pages, 138 looked different after a rewrite. Now 2 of 3,386 do, and
  both were broken before. Pass `preserveDocumentXhtml: false` to get blocks for
  every chapter, as before. You need it to edit text, to change a chapter's
  language, title, or stylesheets, to move chapters between folders, or to write an
  EPUB2 book as EPUB3: on a kept page those edits have no effect or break its links.
- Where a book has both, the EPUB3 contents list is used, not the older NCX. Its
  entries often have no ids of their own, so `TOCItem.id` changes in most such books.
- A path that starts with `/` is resolved from the root of the book, and `..` stops
  there.
- A rewritten book whose source states no language is marked `und`, not `en`.

### Added

- `metadata.namedMeta`: `<meta name content>` entries, which calibre and Kindle tools
  use. Rewriting no longer drops them.
- `cellParts(cell)` and `tablesAt` on table cells: text and nested tables in order.
- `otherRoles` on people with several roles. Only the last was kept, so an author who
  is also the illustrator stopped being an author. `role` is now `aut` if that is one
  of them, else the first.

### Fixed

- A page that is a picture reads as a figure with that picture. Its bytes were read
  as text: millions of characters of garbage in a short comic.
- A page of a type nobody can read is shown as the fallback the book names, and keeps
  its file type when rewritten.
- Text after a table that sits inside a table cell no longer comes before it.
- A space after a non-breaking space is kept.
- A contents entry that is only a picture is named after it.
- A book without a title whose first page is missing can be rewritten.
- Rewriting no longer writes a page's own id twice, or a landmark for the contents
  page itself, unescaped `[` and `]` in links, a date label EPUB3 does not have, or
  Apple's landmark types undeclared, all of which are invalid; and it reports other versions of the book
  (such as braille) that it leaves out.

## 0.18.0 - 2026-12-23

Chapters in plain text are found far more reliably, and an app can show them for
correction before the book is made. Apart from stricter file names in the writer,
only `@abfcode/spine/text` changes; books made from the same text will have
different chapters than before. Reading and rewriting EPUBs gave identical results
to 0.17.0 in all 115 books compared.

### Added

- `findChapters(input, options)` lists the chapters `textToSpec` would cut and the
  lines it passed over, as plain JSON. Edit the list and pass it as `chapters`.
- Chapter words in French, Spanish, Italian, Portuguese, German, and Dutch; acts
  and scenes; roman numerals alone on a line.
- Warning code `headings_skipped`.

### Changed

- A book's contents page is read, and the titles it lists are found in the text.
  *Walden*, whose chapters have no marker at all, is now cut correctly.
- Lists of chapters, repeated headings, signatures, signs, "THE END", and sentences
  such as "part I should have been sorry" no longer start chapters. ALL-CAPS lines
  count only in a book without chapter headings.
- Measured on 101 randomly chosen Gutenberg novels, kept aside until the end: 88%
  of cuts are right, up from 61%, with as many chapters found (67%).
- In web-novel layouts (no blank lines, tabs, dividers, prose right under the
  heading) every numbered chapter is found, as before, and a chapter list at the
  front no longer doubles them.
- A markdown heading that announces an act or scene is a chapter, not the title.

### Fixed

- `writeEpub` throws `duplicate_href` for two names of one file, such as `a b.xhtml`
  and `a%20b.xhtml`. One of the two chapters was silently lost.
- `writeEpub` refuses file names no reader opens reliably: only digits, `__proto__`,
  escaped twice (`%2520`), or with an escaped `..`.
- Chinese chapter numbers written with `○`, as in `第一○回`, are found.
- A frozen `RegExp`, or one from an iframe, works as a chapter rule.
- `blank-runs` no longer takes seconds on thousands of blank lines.

## 0.17.0 - 2026-12-23

The API release. Chunks, links, options, and errors now work the way their names
suggest, and rewriting a book keeps the details it still dropped. Code that uses
chunks, `resolveAnchor`, `Config`, or the `Err*` instances needs changes. Text,
blocks, and chapter positions were identical to 0.16.0 in all 154 books compared,
so stored positions stay valid; stored chunks do not.

### Breaking

- **Chunks.** `Chunk` now has `index`, `start`, and `end` in chapter coordinates;
  `spineIndex`, `blockIndexFrom`, `blockIndexTo`, `startOffset`, `endOffset`, and
  `blocks` are gone. Use `book.blocksInRange(chunk.start, chunk.end)`.
- `Chunk.id` is unique across books. Two books could share every id, so an index
  holding both overwrote itself.
- `maxChars` counts characters, not bytes, and is a true limit: a longer
  paragraph is split at a sentence or word. Chinese and Japanese chunks came out
  at a third of the size asked for.
- **Links.** `resolveAnchor` returns `{ href, spineIndex, blockIndex, id? }`. A
  document without the id, or an href without one, resolves to the document's
  start and has no `id`; it no longer resolves to the same id in another
  document. A bare `id` must be written `#id`. `AnchorRef.chunkId` and `offset`,
  `Book.anchors`, and `TOCItem.target` are gone: use `chunkIndexAt(chunks, at)`.
- **Options.** `Config` is now `ParseOptions`, without `chunking`; pass options
  to `chunks()`. Every field of `fallbacks` and `TextOptions` is optional.
  `resolveTextOptions` and `DEFAULT_TEXT_OPTIONS` are gone.
- **Errors.** The `Err*` instances are gone; use `isSpineError(e, code)`. So are
  the codes `malformed_opf` and `malformed_toc`, which `parse` never threw.
- Quotes and list items carry `level`, their nesting depth.

### Added

- Rewriting keeps what it still dropped: `dc:source`, `type`, `relation`,
  `coverage`, and `format` (`Metadata.dublinCore`); package links to outside
  records (`Metadata.links`); read-aloud durations and other metadata about
  manifest items; remote media; EPUB2 guides (as `landmarks`), date events, and
  NCX page lists. Package links to a file inside the book are dropped, with a
  warning.
- Nested lists and quotes stay nested, and `<li value>` is honoured.
- `require('@abfcode/spine')` works on Node versions that can require ES modules.

### Fixed

- `pubDate` is the publication date when an EPUB2 book lists another date first.
- Covers named by href, or by the id of the cover page, are found.
- Metadata inside `<dc-metadata>` and `<x-metadata>` wrappers is read.
- Titles and contents labels broken over several source lines are one line, and
  doubled spaces in them are single.

## 0.16.0 - 2026-12-23

The correctness release: a review of the whole library found text that was
silently lost or misplaced, books that could not be rewritten, limits that did
not hold, and text imports cut in the wrong places. The function signatures are
unchanged, but the output is not.

### Breaking

- **Re-parse stored books.** Most books now split into slightly different
  blocks, so stored block and chunk positions (bookmarks, reading progress,
  search indexes) can point somewhere else. Chapter counts and titles were
  unchanged in every one of 154 books compared.
- `parse()` throws `no_spine` for a file with nothing readable in it, as
  documented. It returned an empty `Book` without a warning.
- `parse()` throws `no_rootfile` when `rootfilePath` is not in the archive. It
  was ignored.
- Archive paths in parsed output are percent-decoded: `my pic.png`, not
  `my%20pic.png`. `openResource()` accepts either.
- `writeEpub` writes the generated nav document at the source's path for specs
  from `bookToSpec`, and drops contents entries for files not in the book, with
  a warning.

### Fixed

Content that was silently lost, joined, or attributed to the wrong chapter:

- Percent-encoded hrefs now resolve. A chapter or image referenced as
  `Chapter%201.xhtml` and stored as `Chapter 1.xhtml` came out empty or
  missing, and DRM on such a chapter went undetected. Archive paths in parsed
  output are decoded; the writer escapes them in markup.
- A `İ` in a document's `<title>` no longer swallows the rest of the chapter.
- Block-level elements without a block kind of their own (`div`, `dt`, `dd`,
  `section`, …), nested lists, and quotes now end the text before them:
  `<div>One.</div><div>Two.</div>` was `One.Two.`.
- Blocks inside a table cell, caption, or heading are separated by a line break
  instead of being joined, and no longer split the table.
- An `id` names the content that follows it. In books with text in `<div>`s,
  that text could land in the next chapter.
- `<li><p>…</p></li>` is one list item; it was an empty item plus a paragraph,
  which left popup footnotes blank.
- Table captions are included in extracted text and in rewritten documents.
- Code listings and quotes inside a `<figure>` are blocks, not caption text, and
  a `<figcaption>` outside any figure no longer absorbs the rest of the document.

Rewriting a readable book (`bookToSpec` + `writeEpub`) no longer throws or
produces a worse book than the source:

- A contents page in the reading order stays a chapter; it threw, or left two
  nav documents. The generated nav takes the source nav's path, so links to it
  keep working.
- Links to missing stylesheets, files the manifest forgot, repeated manifest or
  spine entries, missing fallbacks, and SVG or `.xml` spine items are repaired
  with a warning instead of throwing.
- Replacing a cover no longer throws when a document links the old image as its
  icon.
- The package's own identifier is kept when it is not listed first. The book
  changed identity, and fonts obfuscated with that identifier became garbage.
- Landmarks and page lists survive, with their types. They were not read at all
  from books that also carry an NCX, which includes every book Spine wrote.
- Unlinked contents headings (`<span>Part One</span>`) are kept.
- Characters XML cannot contain are removed; one made the file unreadable, as in
  a text file ending in a DOS Ctrl-Z.
- A link from a document to itself, `<a id="x" name="x">`, `epub:type` inside
  nested tables, and `epub:prefix` in EPUB2 no longer produce invalid markup.
- Inline SVG cover pages in EPUB2 books are kept instead of blanked.
- Contents entries for removed chapters are dropped, and links to them reported.
- Declared charsets match the UTF-8 output, and a title override no longer keeps
  the old title's sort key.

Hostile and damaged files:

- `maxInflatedBytes` is enforced while inflating. The whole entry was expanded
  first, so a 1MB file could use 2GB of memory under a 1MB cap.
- `openResource()` and `cover()` return bytes the caller owns, as documented.
  They were the library's own copy, or a view of the input `Buffer`, and
  transferring them to a worker emptied the book.
- `chunks()` no longer returns `[image]` placeholders cached from an earlier call
  that asked for them.
- A container.xml naming a missing OPF (a wrong case or slash) falls back to the
  OPF that is there. The title, authors, and reading order were lost.
- Entry names in UTF-8 without the zip UTF-8 flag are read correctly.
- Metadata named `constructor` and the like no longer crashes the parser, and
  `&constructor;` no longer prints JavaScript source.
- Deeply nested metadata and tables no longer overflow the stack, and stray end
  tags no longer take quadratic time.

Text import:

- `# # #` scene breaks are no longer chapters, or the book's title.
- Page numbers and other over-common patterns are rejected across all the files
  of a book, not file by file. One heading opening each file is now recognized.
- `# Chapter 1` stays a chapter instead of becoming the book title.
- Filenames are not URLs: `Novel #1.txt`, `Re:Zero.txt`, and `Mr. Smith` keep
  their whole title.
- A byte-order mark wins over the `encoding` option, and undecodable characters
  raise the new `lossy_decoding` warning.
- `stripBoilerplate` keeps every book of a joined Project Gutenberg file; all but
  the first were removed.
- A custom rule rejected by its own bounds no longer keeps the built-in rules
  from matching its lines, rules sharing a name are counted apart, and a sticky
  pattern stays anchored.
- A file holding only a title no longer throws.

### Added

- `Book.uniqueIdentifier`, `TOCItem.epubType`, `EpubSpec.navHref`,
  `ChapterSpec.mediaType`, and the `lossy_decoding` warning code.
- An independent text oracle: every fixture, and randomly nested markup, must
  yield the same lines as a DOM reading that shares no code with the parser.

### Changed

- Reduced private-repository GitHub Actions usage: pull requests now run the
  core correctness, independent-fidelity, security, and package-consumer job;
  cross-runtime, EPUBCheck, real-Chrome rendering, and browser-performance jobs
  run only when CI is manually dispatched for a release.
- Changed the deterministic fuzz and complete 65-book fidelity workflows from
  nightly/weekly schedules to manual release or relevant-change gates. The
  full local `pnpm verify:release` workflow is unchanged.
- Added explicit 10-30 minute job timeouts so a hung runner cannot consume
  GitHub's multi-hour default execution window.
- Updated every dependency and the development toolchain: fflate 0.8.4, pnpm 12,
  TypeScript 7.1, Vitest 5, fast-check 5, Stryker 10, tsup 9, tsdown 0.23,
  jsdom 31, EPUBCheck 5.4.0, and current GitHub Actions. The built JavaScript is
  byte-identical and the public declarations are equivalent; only their
  formatting changed.
- Property-based tests now await fast-check 5's asynchronous runner, so a
  violated law still fails its test.

## 0.15.0 - 2026-07-16

The independent-fidelity release. This release turns the blind spot found in
0.14.0 into a permanent set of implementation-independent, two-pass, rendered,
and deliberately adversarial release gates.

### Added

- A writer-fidelity gate that fingerprints raw EPUB package, spine, manifest,
  metadata, document-head, resource, reference, and encryption relationships
  without importing Spine's parser or model. It compares both the first and
  second rewrite, inventories the 65-book corpus, and includes deliberately
  broken negative controls that prove the gate can fail.
- A real-Chrome rendered-output check that compares computed styles and pixels
  before and after normalization, plus a detached-stylesheet negative control.
  The fast oracle and Chrome check block pull requests; the complete corpus is
  audited weekly with EPUBCheck on both rewrite passes.
- `pnpm verify:release`, the canonical local release gate covering correctness,
  fidelity, conformance, performance, memory, scale, packaging, and runtime
  smoke checks.

### Changed

- Normalized documents now retain their title; html, head, and body attributes;
  arbitrary head metadata and links; richer inline-style attributes; and empty
  hyperlinks such as page markers. Trailing anchor-only targets are no longer
  dropped, and queried/fragmented head links validate against their underlying
  archive path. Retained block attributes now include inline `style` when
  `blockAttributes` is enabled.
- Parse-to-writer normalization retains the source package major version, so an
  EPUB2 input remains an EPUB2 writer target.
- Normalization routes undeclared prefixed document attributes to raw
  preservation, and both writer entry points reject unsafe or unbound attribute
  names rather than emitting invalid XML.

## 0.14.0 - 2026-07-16

### Added

- Opt-in complete source-document preservation in `bookToSpec` for EPUB
  transforms that must retain source content documents, including
  MathML, inline SVG, media, scripts, and publisher-specific markup.
- Document relationship preservation across `bookToSpec` and `writeEpub`:
  linked and inline stylesheets, language/direction, viewport content,
  content-manifest and spine properties, fallbacks, media overlays, package
  prefix/language/direction, non-spine resources, container metadata, and
  font-obfuscation encryption metadata.
- `Book.openTextResource`, `extractDocumentMetadata`, and
  `extractStylesheetHrefs` for explicit text-resource and document-attachment
  workflows.

### Changed

- `bookToSpec` now automatically retains complete source documents when they
  contain features outside the semantic `Block[]` model and are compatible
  with the generated EPUB3 package. Raw documents retain their original bytes,
  including UTF-16 encodings. Legacy XHTML is normalized rather than copied
  into an invalid EPUB3 package. Callers can still force all-document
  preservation or normalization explicitly; forced lossy normalization
  reports a `content` warning.
- Writer validation now rejects unsafe archive paths, collisions with
  writer-owned package/navigation entries, and OPF relationships that do not
  target output manifest items.

## 0.13.0 - 2026-07-11

The Node 24 and current-toolchain release. Runtime parser, writer, and text-
ingestion behavior is unchanged; this release moves the supported platform and
development stack forward while strengthening splitter evidence and package
validation.

### Added

- Added a classified splitter-oracle subset, six reduced real-book evidence
  fixtures, per-rule contribution/rejection reporting, and a Portuguese
  public-domain pair. The corpus now covers 65 paired books; production
  splitting behavior remains unchanged.
- Added a clean packed-package CI consumer that installs the tarball, compiles
  all three public entry points with TypeScript, and exercises parser, writer,
  and text ingestion at runtime.

### Changed (breaking, pre-1.0)

- Upgraded the development and validation stack to pnpm 11.12, Vitest 4.1,
  jsdom 29.1, EPUBCheck 5.3, current GitHub Action majors, Node 24 for primary
  CI and the package runtime floor, and Java 25 for conformance. Current
  Corepack makes Node 24.15 the development-toolchain minimum.
- Moved dependency build-script policy to pnpm 11's explicit `allowBuilds`
  configuration. Only esbuild is allowed to execute an install script.
- Added narrow patched-version overrides for transitive esbuild and `qs`
  advisories; `pnpm audit --audit-level low` reports no known vulnerabilities.
- Upgraded to TypeScript 7. Runtime JavaScript remains on the established
  tsup/esbuild pipeline (including its parser-boundary metafile), while tsdown
  now bundles declarations in a separate build stage. The migration leaves
  shipped JavaScript byte-identical and adds dangling declaration-chunk
  detection. `@types/node` remains deliberately aligned with the supported
  Node 24 major rather than the non-LTS Node 26 line. CI uses current Corepack
  0.35.
- Removed automated npm publishing. GitHub releases and npm publication are
  now separate manual, owner-controlled steps after required CI is green.

## 0.12.0 - 2026-07-11

The reproducible-performance and evidence release. Runtime parser, writer, and
text-ingestion behavior is unchanged; this release makes the project's speed,
portability, package, and real-book claims reproducible against the artifacts
consumers actually install.

### Added

- One canonical 3,000-chapter workload shared by correctness tests, epubcheck,
  Node benchmarks, the real Chrome module-Worker benchmark, and the 750/1,500/
  3,000/6,000 scaling curve. Its manifest records 13,971,369 authored text
  characters, 2,902,552 EPUB bytes, and SHA-256
  `51bf67c72747e2c20e261cd220c0b28fdb17b7ac68a15220a063cd7666933699`.
- Machine-readable, hash-linked Node and browser benchmark results. Slow Node
  cases collect at least 15 samples, and both environments exercise the built
  `dist/` parser rather than transformed source.
- A tested scale regression gate: `pnpm verify:scale` takes median samples and
  fails when doubling chapter count approaches quadratic growth.
- `pnpm run doctor` for read-only Node/pnpm/temp/Java/epubcheck/Chromium/Bun/
  Deno environment diagnosis, including platform-specific Playwright-cache
  discovery that cannot hand a Windows browser to WSL/Linux.
- `pnpm typecheck`, now part of CI, covering source, tests, and validation
  tooling in addition to the declaration build.
- Six additional public-domain Project Gutenberg TXT/EPUB pairs (French,
  Spanish, and Chinese), order-preserving splitter-oracle alignment, tested
  title/roman/CJK helpers, intrinsic CJK sequence evidence, and a written
  classification of the ten worst precision/recall leads.

### Changed

- The development toolchain is reproducible: pnpm 10.28.2 is pinned in
  `packageManager` and read by every GitHub workflow; supported Node is now
  explicitly `>=22`.
- Performance documentation now names the machine/runtime, exact workload,
  command, statistic, and current shipped-dist measurements. The reference
  run measured Moby-Dick full extraction at 40.1ms and the canonical
  3,000-chapter book at 480.5ms; Chrome Worker extraction was 1.03-1.57x Node.
- The real-book corpus grows from 58 to 64 books with zero structural drift;
  the corrected graded splitter baseline is 53.0% precision / 38.6% recall.
- Stale nested-table, test-count, mutation-schedule, corpus-count, Markdown,
  and performance claims were corrected. Text splitting remains conservative
  and experimental; this release improves its evidence, not its heuristics.

## 0.11.0 - 2026-07-10

The data-model review (docs/R3-data-model-review.md): every exported type
walked, eight shape decisions recorded and implemented while pre-1.0 changes
are still free, plus the friction found by dogfooding in Librium
(docs/R2-librium-findings.md).

### Changed (breaking, pre-1.0)

- **`Warning.code` is a typed union** (`WarningCode`, 18 codes) instead of
  bare `string` — the same contract errors already had. Codes are semver:
  additions minor, renames major; handle unknown codes as advisory strings.
- **`Chapter` gained `depth`/`parent`** (TOC hierarchy; `0`/`-1` at spine
  granularity) — breaking only for code constructing `Chapter` values by hand.
- **`TextOptions` gained required `imagePlaceholder`** (default `'[image]'`,
  behavior unchanged; `''` drops alt-less images — the search-index
  projection). Only literal `TextOptions` objects need the new field;
  `resolveTextOptions`/defaults absorb it.
- **Simple metadata fields are authoritative in the writer.** When a
  dual-layer pair disagrees (`title` vs `titles[]`, `description` vs
  `descriptions[]`, `series` vs `collections[]`, …), the simple field wins
  for the PRIMARY entry (main title, entry 0, the series-typed collection)
  and the rest of the refined array survives. Overriding
  `spec.metadata.title` after `bookToSpec` now just works. Round-trips
  without overrides are unchanged.
- **`cover.bytes` owns its path.** An IMAGE resource colliding with the
  cover's target href is replaced in place (with a `resource` warning)
  instead of throwing `duplicate_href` — re-exporting a written book with a
  fresh cover no longer requires knowing the writer's default cover path.
  Anything non-image at that path still throws.
- **`metadata.title` prefers the main-typed `dc:title`** instead of blindly
  taking the first one — a book listing its collection/subtitle first now
  reports the actual title (and keeps the simple/refined layers agreeing,
  which the writer merge above relies on).
- **`metadata.series`/`seriesIndex` come from ONE collection** — the first
  `series`-typed `belongs-to-collection`, else the first untyped one, else
  the calibre metas. Typed non-series collections (`set`, …) no longer leak
  their name or group-position into the series fields.
- **Internal href resolution is scheme-based.** Any `scheme:`-prefixed href
  (`tel:`, `urn:`, custom schemes) now passes through as external instead of
  being mangled into a fake archive path. The trade-off: an OCF-illegal
  colon-in-first-segment filename no longer resolves — spec-conformant
  readers reject those hrefs anyway.

### Added

- `sub`/`sup` inline style flags, round-tripped (parser ⇄ writer). Plain-text
  extraction still concatenates (`x<sup>2</sup>` → "x2").
- `Book.blocksInRange(start, end)` — the canonical chapter-coordinate slicer,
  and the documented **tiling contract** on `ChapterPosition`: chapters
  partition the book half-open, `end === next.start`, terminal sentinel
  `{spine.length, 0}`.
- `isExternalHref(href)` — the supported internal-vs-external test for
  hrefs/srcs (internal ones are archive-root-relative canonical paths, now
  documented on the types).
- Producer byte outputs (`writeEpub`, `textToEpub`, `Book.openResource`,
  `Cover.bytes`) are typed `Uint8Array<ArrayBuffer>` — no more casts for
  `BlobPart` or worker transfer.
- Growth-policy docs on `BlockKind`/`InlineKind`/`WarningCode` (unions grow
  in minors; default-handle unknown members) and a defined-behavior policy
  for MathML/SVG/media (text content extracts, structures drop), both tested.
- `Book` construction documented as internal (`parse()`/`textToBook()` are
  the doors; the constructor may change in a minor for the AZW3 Source seam).
- **The stability contract** (docs/API.md#stability-contract): exactly what
  semver covers from 1.0 — codes, the block model's JSON shape and union
  growth, chapter coordinates, href canonical form, deterministic output —
  and what it deliberately does not (message text, cross-version parse
  output; key persisted parses to `VERSION`).

## 0.10.0 - 2026-07-10

The hardening release: everything found by the pre-1.0 verification milestone
(property laws, hostile-input suite, a 58-book wild corpus, a splitter
ground-truth oracle, mutation testing, fuzzing, perf/memory harnesses — see
docs/PLAN-hardening-1.0.md). Two deliberate behavior changes below.

### Changed (behavior)

- **Writer identifiers changed once.** The auto-derived deterministic
  identifier (`urn:spine:...`) is now computed over a canonical (sorted-key)
  serialization, so two specs carrying the same data in different object key
  order produce identical bytes — a property-law finding. Identifiers derived
  by earlier versions for the same book differ from this version's; explicit
  `metadata.identifier` values are unaffected.
- **The text-splitter's weak rules gained an upper consistency bound**
  (`maxMatches`). Calibrated against a ground-truth oracle (same books as
  .txt and .epub): `allcaps-short` was firing 35,000+ times on play-heavy
  books at 3.5% precision — ALL-CAPS lines or bare numbers appearing hundreds
  of times are dialogue/page numbers, not a heading convention, and no longer
  split. Overall detected-break precision rose from 6.9% to ~52%.
- **Ruby annotations are pronunciation aids, not content**: `<rt>`/`<rp>`
  text (furigana/pinyin readings) is now dropped and the ruby base kept —
  `漢字`, not `漢かん字じ` — the right text for search/TTS/RAG. Robust to
  spec-legal unclosed `<rt>` (state machine, not a depth counter).

### Added

- `Config.maxInflatedBytes` — a per-entry DEFLATE-bomb ceiling enforced on the
  actual decompressed stream (default 256 MiB). Lower it on memory-constrained
  runtimes (serverless, edge, mobile); an entry that overruns is treated as
  corrupt and skipped, so the book degrades rather than crashing. `readEntry`
  takes the cap as an optional third argument.
- Bounded zip inflation overall: a DEFLATE bomb (small entry expanding toward
  gigabytes) is abandoned at the cap instead of exhausting memory — the cap
  is enforced on the real output stream, never the untrustworthy declared
  size, so streaming/data-descriptor zips (declared size 0) still inflate
  in full.
- `HeadingRule` gains `maxMatches` and function-valued `level`; `Segment`
  carries `rule`/`level` provenance; markdown `##` headings keep their level
  through text ingestion.
- Linear (ReDoS-safe) text-trimming on the extraction hot path — three
  polynomially-backtracking regexes replaced after a static audit of all
  source regexes; also faster on large books.
- Verification tooling shipped in-repo: `verify:corpus` (58-book wild corpus
  with committed diffable results), `verify:splitter` (precision/recall
  oracle), `verify:fuzz` (mutational, structure-aware zip surgery),
  `verify:redos`, `verify:mutation` (StrykerJS ratchet), `verify:perf`,
  `verify:memory` (leak / lazy-zip / envelope checks) — local audit tools
  with committed baselines under `corpus/`; fuzz also runs nightly in CI.
- An API-surface snapshot suite: the public type surface of every entry point
  is golden-filed, so any export change is a reviewed diff.

## 0.9.1 - 2026-07-09

Docs-and-polish patch.

### Added

- `textToParagraphBlocks` is exported from `@abfcode/spine/write` — the
  canonical plain-text → paragraph-blocks conversion the writer and text
  ingestion already share, now available to consumers.
- `pnpm bench:browser`: a browser/worker benchmark running the same
  measurement protocol in a module Worker inside real headless Chromium and
  in Node, side by side (playwright-core, devDependency only). Heavy
  extraction lands at parity (~0.85–1.3× of Node); an informational CI job
  publishes the table.

### Fixed

- docs/API.md error-code table now lists the writer codes (`invalid_spec`,
  `duplicate_href`, `unresolved_reference`) and text-ingestion codes
  (`invalid_input`, `unsupported_encoding`) alongside the parser codes.
- README rewritten for scan-ability: six tight "Why this one" bullets that
  lead with the structural claim (DOM-backed parsing needs jsdom in Node —
  5–7× slower against spine's own earlier jsdom pipeline — and cannot run in
  a Web Worker at all); browser-parity numbers live in Performance.
- `bench:browser` builds `dist/` first instead of failing on a stale tree.
- npm keywords cover the writer and text-ingestion surfaces (`writer`,
  `converter`, `txt`, `markdown`, `webnovel`).

## 0.9.0 - 2026-07-08

Plain-text ingestion is a first-class input: `.txt`/`.md` webnovel rips in,
shelf-ready EPUBs (or parsed `Book`s) out. Experimental until 1.0, like the
writer.

### Added

- New `@abfcode/spine/text` subpath: `textToSpec` (produces the writer's
  `EpubSpec` — merge metadata before writing), plus `textToEpub` and
  `textToBook` derivations.
- Chapter detection: ordered heuristic ruleset (markdown headings with
  preserved levels, arabic/roman/worded `Chapter`, `Part`/`Book`/`Volume`,
  front/back matter, CJK `第N章/回/卷`, isolated bare numbers, consistent
  ALL-CAPS) with isolation + document-consistency guards biased toward
  under-splitting; `'headings'`, `'blank-runs'`, `'per-part'`, `'none'`, and
  `{ match }` modes; caller rules via `rules` run ahead of the exported
  frozen `BUILTIN_RULES`.
- Fully auditable ingestion: every cut, filter, fallback, boilerplate
  removal, and title decision emits a structured warning (rule name + line
  index) through `onWarning`.
- Input as string, `Uint8Array`, or ordered named parts. BOM'd UTF-8/UTF-16
  and explicit `utf-16le`/`utf-16be` decode in-tree (no `TextDecoder`);
  legacy charsets via `options.encoding` (platform `TextDecoder`) with an
  `options.decode` escape valve; truncated UTF-16 warns instead of silently
  shortening. No charset guessing, by design.
- Book title resolution: explicit > authored markdown H1 (consumed, never
  duplicated as a chapter heading) > sole part filename > `'Untitled'`.
- `lineBreaks: 'preserve'` keeps hard breaks as `<br/>` (poetry/verse);
  opt-in Project Gutenberg START/END boilerplate stripping with per-span
  warnings and a data-loss guard.
- Two-layer text golden corpus (spec decisions + end-to-end book) over
  twelve adversarial fixtures; five text-ingested books in the epubcheck matrix
  (all warning-free); Node/Bun/Deno smoke coverage for `/text`.
- `blocksToXhtml` gains a shared `textToParagraphBlocks`; writer and
  ingestion share one definition of plain-text chapter content.
- Exports map now exposes `./package.json` (tooling compatibility).
- New error codes: `invalid_input`, `unsupported_encoding`.

### Changed

- `textToBook` stores the in-memory intermediate zip (level 0) instead of
  DEFLATE-compressing bytes that are inflated immediately.
- The parser bundle-boundary CI guard now reads the esbuild metafile and
  walks the parser entry's real output graph (the previous entry-file byte
  cap had been near-vacuous since 0.8.0 split the shared chunk out).

## 0.8.0 - 2026-07-06

The package is now a complete EPUB toolkit: parse, transform, normalize, and
write without adding another runtime dependency. The writer is experimental
until 1.0; the parser API remains stable.

### Added

- New `@abfcode/spine/write` subpath with synchronous `writeEpub`,
  `blocksToXhtml`, and `bookToSpec` APIs.
- Deterministic EPUB3, EPUB3+NCX, and EPUB2 output; nested TOCs, landmarks,
  page lists, covers, resources, linear spine flags, RTL progression,
  fixed-layout viewports, and warning callbacks.
- Full refined metadata serialization: titles, creators/contributors,
  identifiers, repeated Dublin Core values, collections/series, arbitrary
  package properties, and accessibility convenience fields.
- Parse-modify-write normalization with whole-corpus semantic round-trips.
- Warning-free epubcheck 5.1.0 CI matrix, including EPUB2, fixed-layout,
  nested navigation, normalized real-world input, and 3,000 chapters.
- Writer smoke coverage on Node, Bun, and Deno; parser bundle boundary guard.
- `scripts/text-dir-to-epub.mjs` consumer example and writer release
  checklist.

### Changed

- The synthetic web-novel scale fixture now uses the public writer, exercising
  3,000-document generation and parsing in the regular test suite.
- Adjacent parser-canonical inline runs with identical attribution are merged,
  making parse-write-parse models stable.
- Additional valid `dcterms:date` metadata is parsed as repeated dates.

## 0.7.0 — 2026-07-06

The pre-1.0 "API regrets" pass: breaking cleanups made now, while they are
cheap. This is intended to be the shape we eventually stamp 1.0 on.

### Changed / Breaking

- **Inline model**: `kind` is structural only (`'text' | 'link' | 'image'`).
  Styling moved entirely to combinable booleans — `emph`, `strong`, and new
  `code` — set only when true. The old `'emphasis'`/`'strong'`/`'code'`
  kinds collapsed nested styling (`<strong><em>x</em></strong>` lost one)
  and duplicated the flags. Renderers: wrap by flags, switch on kind only
  for links/images.
- **`resolveAnchor` no longer requires a prior `chunks()` call** — it
  computes the default chunking on first use. Anchor maps and TOC targets
  now bind to the FIRST chunk computation (deterministic) instead of being
  re-bound by every later `chunks()` call with different options.
- `ChunkingOptions.maxChars` is optional (default 4000; unused by
  'paragraph' mode).
- Removed: `createBlockParser` from the package root (internal);
  `ErrMissingManifest`/`ErrNoCover` sentinels and their never-thrown codes.
- Documented: `book.warnings` accumulates lazily as content parses; consume
  it after `chunks()`/`chapters()` (or after reading the blocks you care
  about) for a complete picture.

## 0.6.0 — 2026-07-06

Metadata completeness + verified runtimes.

### Added

- `metadata.properties`: every OPF `<meta property>` not mapped to a
  dedicated field, keyed by property with repeating values — surfaces
  fixed-layout metadata (`rendition:layout`/`orientation`/`spread`) and
  accessibility metadata (`schema:accessibility*`) that was previously
  dropped.
- calibre series fallback: `<meta name="calibre:series">` /
  `calibre:series_index` populate `metadata.series`/`seriesIndex` when
  EPUB3 `belongs-to-collection` metadata is absent (extremely common in
  real-world libraries).
- `blockAttributes` config (off by default): blocks carry `attrs`
  (`class`, `lang`/`xml:lang`, `dir`) from their element — publisher
  styling heuristics, per-element TTS language, RTL runs.
- CI now executes the dist smoke test on **Node, Bun, and Deno** — "runs
  anywhere" is a tested claim, not an aspiration.

## 0.5.0 — 2026-07-06

Reader-grade polish.

### Changed / Breaking

- **Image `src` and internal link `href` values in blocks are now resolved
  to archive-relative paths** when parsing through a `Book`
  (`../images/map.png` → `OEBPS/images/map.png`; `#fn1` →
  `OEBPS/text/ch1.xhtml#fn1`). They can be passed directly to
  `openResource()` / `resolveAnchor()`. External URLs pass through
  untouched. Standalone `parseXhtmlBlocks(source)` without `baseHref`
  keeps references raw.
- `TextDecoder` is no longer used anywhere (UTF-16 and zip name decoding
  are in-tree), removing the last global that minimal runtimes such as
  React Native's Hermes may lack.

### Added

- `VERSION` export for cache invalidation (test-enforced to match
  package.json).
- `book.pageProgression`: `'rtl' | 'ltr' | 'default'` from the spine's
  page-progression-direction — required for manga/Arabic/Hebrew readers.
- `epub:type` passthrough: blocks carry the nearest enclosing value
  (`epubType: 'footnote'` on aside footnotes), links carry their own
  (`epubType: 'noteref'`) — the pieces needed for popup footnotes.
- README: worker recipe, XSS-safety-by-construction note, explicit
  ESM-only stance.
- Publish workflow also skips gracefully when no NPM_TOKEN secret is
  configured.

### Fixed (pre-publish review)

- `epub:type` context no longer pops early when a same-named child element
  without its own `epub:type` closes (multi-part footnotes kept their tag
  only up to the first nested `</div>`).
- Anchor-only `<a name=...>` elements no longer unbalance the link stack
  (present since 0.1.0: a nested anchor inside a real link de-linked the
  text after it).
- Multi-rootfile books now surface the selected OPF's recovery warnings
  (silently dropped since 0.2.0).
- Generated TOC ids no longer collide for identical siblings at indexes
  ≥26 (index letters wrapped mod 26 since 0.1.0; ids for items without
  their own id change as a result).

## 0.4.0 — 2026-07-05

The environment-independence & performance release: DOMParser is gone.

### Changed

- **All parsing now runs on an in-tree streaming tokenizer.** No DOM is
  required anywhere: the package works zero-setup in Node, browsers, Web
  Workers, Electron renderer/main, Bun, Deno, and edge runtimes. The
  tokenizer passes 2460/2460 applicable html5lib tokenizer conformance
  tests (Data state, strict token + doctype-quirks comparison), and a
  differential test verifies block output is identical to the previous
  DOMParser engine across the whole golden corpus.
- **5–7.6× faster** on the full pipeline in Node vs 0.3.0+jsdom
  (Moby-Dick: 224ms → 43ms; Leaves of Grass: 503ms → 66ms), with golden
  output byte-identical.
- **Lazy zip with an in-tree central-directory reader** (zip64-aware):
  the archive is indexed exactly once and each entry inflates directly from
  its recorded offset (fflate remains for the DEFLATE bitstream only).
  Metadata-only parses run in 0.1–4ms even on multi-MB books, images are
  never inflated unless read, and per-entry access is O(1) — a synthetic
  3,000-chapter / 14MB web novel parses + chapterizes in ~450ms and scales
  linearly (the naive per-access directory rescan was quadratic: 4.8s at
  6,000 chapters vs 0.9s now).
- Malformed-XML handling upgraded from sanitize-and-retry to a lenient
  parser: structurally broken OPF/NCX (unclosed/mismatched tags) now
  recover their content with a warning instead of degrading to empty
  results + fallback scaffolding.
- Character references: HTML4/EPUB named set (what the XHTML 1.1 DTD
  defines), numeric references with the spec's C1 remapping, and correct
  legacy (semicolon-less) rules. Unknown named entities stay literal.

### Removed / Breaking

- `Book.documentFor(href)` removed (it returned a DOM `Document`; there is
  no DOM anymore). Use `openResource`/`blocksByHref` instead.
- jsdom is no longer needed by consumers (it remains a devDependency used
  only by the differential reference test).

### Added

- Public low-level exports: `tokenize`/`walkHtml` (+ `TokenSink`,
  `TokenizeOptions`), `parseXhtmlBlocks(source)`, `createBlockParser()`.
- `pnpm bench` benchmark suite over the fixture corpus.
- Vendored html5lib tokenizer conformance suite in CI.
- Corpus grown with War and Peace and the Complete Works of Shakespeare,
  plus a deterministic synthetic web-novel generator (thousands of
  chapters) with a scale regression test.
- `entity` warning when a content document uses a named entity outside the
  shipped HTML4/EPUB set (it renders literally; the warning makes it
  visible instead of silent).
- Deterministic fuzz suite: 4,000 mutated-document/tag-soup inputs and 300
  corrupted zips — everything terminates, failures are typed SpineErrors.

## 0.3.0 — 2026-07-05

General-purpose API surface.

### Added

- **Chapters API**: `book.chapters(opts?)` and lazy `book.iterChapters(opts?)`.
  Default `'toc'` granularity cuts at TOC targets — several chapters inside
  one file and chapters spanning several files both come out right — and
  degrades automatically to `'spine'` (one chapter per document) when the TOC
  is unusable. Options: `granularity`, `maxDepth`, `titleSource`
  (`auto`/`toc`/`heading`/`filename`/`none`), `titleFallback`, `text`.
  Each chapter carries `title`, `text`, `href`, and `start`/`end` block
  positions.
- **Public `TextOptions`**: `preserveLineBreaks`, `includeHeadings`,
  `headingMarkers`, `includeListMarkers`, `includeHorizontalRules` — accepted
  via `ChunkingOptions.text` and `ChapterOptions.text`; `blockToText`,
  `blocksToText`, `resolveTextOptions`, and `DEFAULT_TEXT_OPTIONS` are
  exported.
- **Table completeness**: `colspan`/`rowspan` on cells (when > 1); nested
  tables attach to their containing cell (`cell.tables`) instead of
  corrupting the outer table's rows.
- Images wrapped in a link now carry the link's `href`.
- `docs/API.md` reference and a rewritten README.

## 0.2.0 — 2026-07-05

Correctness & robustness release. Breaking notes are marked.

### Fixed

- Text extraction (`blockToText`, chunk text, table cells, figure captions,
  heading-derived TOC labels) no longer injects a space after every inline
  run: `(<i>sic</i>)` now extracts as `(sic)` instead of `( sic )`. Inline
  texts have carried their own separator spaces since 0.1.1. **Breaking**
  for consumers comparing extracted text against stored copies.
- `Book.chunks(opts)` no longer returns a stale cache when called again with
  different chunking options; results are cached per options.
- `stableId` upgraded from a 32-bit to a 53-bit hash (cyrb53). At 32 bits a
  ~10k-chunk book had a ~1% chance of two chunks sharing an id. **Breaking**:
  all generated chunk/TOC ids change.

### Added

- Typed errors: `SpineError` with a stable `code`
  (`empty_input`, `invalid_zip`, `malformed_container`, `malformed_opf`,
  `malformed_toc`, `drm_encrypted`, ...), plus `isSpineError(e, code?)`.
  All error exports now reachable from the package root.
- Malformed-XML recovery: DOMParser's silent `<parsererror>` documents are
  now detected for container.xml, OPF, and NCX. A sanitization pass repairs
  the common real-world malformations (raw ampersands, HTML-only named
  entities, illegal control characters) and emits a warning; structurally
  broken files degrade to the existing fallback scaffolding instead of
  silently producing empty books.
- Input validation: empty input throws `empty_input`; non-zip bytes throw
  `invalid_zip` (with `cause`) instead of a raw fflate exception.
- Text decoding: UTF-16 LE/BE documents (BOM-detected) and UTF-8 BOMs are
  now decoded correctly.
- DRM detection: encrypted spine documents throw `drm_encrypted`; encrypted
  non-spine resources emit a `drm` warning; font obfuscation
  (IDPF/Adobe algorithms) is recognized and ignored.

## 0.1.1 — 2026-07-05

- Fixed: inline text runs no longer lose the whitespace separating them from
  adjacent inline elements (`what <em>are</em> you` was parsed as
  `whatareyou`). Boundary spaces are preserved in inline texts; formatting
  whitespace between blocks is still dropped, and `<pre>` whitespace is
  preserved verbatim.

## 0.1.0

- Initial release: EPUB parsing (container/OPF/NCX/nav), structured blocks,
  chunking, anchors, fallback recovery. TypeScript port of Spine (Go).
