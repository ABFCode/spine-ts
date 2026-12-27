# Plan after 0.22.0

Four pieces. Three reviewers who did not write them checked them; what they found is fixed.

## 1. Our books in real reading apps

- [x] 2,078 books (500 of the corpus, 928 of the sweep, 350 Kindle files, 300 texts), the source
      and what Spine writes, in KOReader (its own engine), foliate-js, and epub.js (Chromium):
      text of each page, contents list and where each entry leads, cover, page numbers, metadata.
- [x] Each difference explained or fixed.
- Thorium is not checked: it leaves the memory limit of the test computer.

## 2. Apps built from the documentation alone

- [x] A reader, a search tool, a converter, and an editor, by four developers who saw no source.
- [x] The faults they found fixed; what they had to guess is in the guide.
- Asked for, and not done: editing the text of a kept page in place, moving contents entries
  along with chapters, joining several books, a list of the files a book really uses, finding
  the encoding of a text.
- `<q>` gets no quotation marks: of 75 books that use it, 66 hide them in their stylesheet.

## 3. Tests for what no test noticed, then simpler code

- [x] Text import: thirteen rules taken out one at a time, against 1,150 books and the tests. One
      changed nothing and is gone; one had no test and has one now.
- [ ] The small mutations in the other files.
- [x] The two longest functions of the writer in named steps (`resolveSpec`, `bookToSpec`): the
      same bytes for 1,768 books.

## 4. Faster text import

- [x] As fast as in 0.21.0, with the same results on 10,000 texts and 40,000 scrambled pieces.
