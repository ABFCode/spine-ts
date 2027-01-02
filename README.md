# @abfcode/spine

[![npm](https://img.shields.io/npm/v/%40abfcode%2Fspine)](https://www.npmjs.com/package/@abfcode/spine)
[![CI](https://github.com/ABFCode/spine-ts/actions/workflows/ci.yml/badge.svg)](https://github.com/ABFCode/spine-ts/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/%40abfcode%2Fspine)](LICENSE)

Reads, changes, and makes ebooks, in every JavaScript runtime: EPUB, Kindle files, and plain text.
For reader apps, search and AI, reading aloud, and converters.

```sh
npm install @abfcode/spine
```

```js
import { openBook } from '@abfcode/spine'

const book = openBook(bytes)

book.metadata.title // 'Moby Dick; Or, The Whale'
for (const { title, whole } of book.chapters) console.log(title, book.text(whole).length)

book.html(book.chapters[7].whole) // safe HTML for your page, with its pictures
book.search('white whale') // where it stands, with what is around
book.passages({ maxSize: 2000 }) // for embeddings: never of two chapters
```

- **Chapters, not files.** A chapter is what the contents list calls one, whether it is a part of a file or goes over several. Where the
  list is of no use or leaves chapters out, as in many converted books and collections, they are found in the text.
- **Exact places.** Passages, search hits, links, and selections are all spans of the text, to the letter. A highlight is found again
  in the next version of Spine, and in a corrected edition of the book.
- **Safe.** The HTML it gives has no script, and nothing else of the book that could run.
- **Hard to break.** Broken XML, missing lists, wrong encodings, and damaged archives are read as well as they can be, and
  `book.check()` says what is lost. Tested on some 2,000 real books from many sources.
- **Fast, and lazy.** A novel opens in a fraction of a millisecond, and Moby-Dick is read in 15 ms: see [Performance](#performance).
- **Runs anywhere, without dependencies.** Node, browsers, workers, Electron, Bun, Deno, edge. No DOM needed.

## Change a book

```js
import { editBook, writeEpub } from '@abfcode/spine/write'

const draft = editBook(book)
draft.metadata.title = 'Annotated'
draft.renameChapter(chapter, 'The Storm')
draft.addChapter({ title: 'Afterword', content: { text: 'It was long ago.' } })

const { bytes: changed, problems } = writeEpub(draft)
```

Pages that you do not touch stay byte for byte. Links and the contents list follow what moves. `takeChapters` puts chapters of several books together.

## Make a book

```js
const { bytes: made } = writeEpub({
  metadata: { title: 'My Book', authors: ['A. Writer'], language: 'en', identifiers: [{ value: 'my-book-1' }] },
  chapters: [
    { title: 'One', content: { text: 'First paragraph.\n\nSecond paragraph.' } },
    { title: 'Two', content: { html: '<p>With <em>HTML</em>, if you like.</p>' } },
  ],
})
```

The same input always gives the same bytes. Books pass EPUBCheck, as EPUB 3 with an EPUB 2 contents list, or as EPUB 2.

## Text and Kindle files

```js
import { bookFromText, decodeText, findChapters } from '@abfcode/spine/text'
import { openKindle } from '@abfcode/spine/kindle'

const { text } = decodeText(bytes) // of a .txt file, in UTF-8 or an encoding that you name
const chapters = findChapters(text) // show them, and let people correct them
const novel = writeEpub(bookFromText(text, { chapters, metadata: { title: 'My Rip' } })).bytes

const kindle = openKindle(bytes) // .mobi and .azw3 without DRM: a book like any other
const converted = writeEpub(editBook(kindle)).bytes
```

Chapters are found by headings in some fifty languages (`Chapter 1`, `CAPÍTULO IV`, `Глава 1`, `第一章`), Markdown, a contents page, numbers that count up,
and titles between empty lines.

## When something is wrong

```js
import { isSpineError } from '@abfcode/spine'

try {
  const book = openBook(bytes)
  for (const { severity, message } of book.check()) if (severity === 'lost') console.warn(message)
} catch (error) {
  if (isSpineError(error, 'protected')) console.error('This book is copy-protected.')
  else throw error // `code` says why: not_a_book, damaged, wrong_format, …
}
```

## Performance

On one development machine (WSL2, Node 24.18), warmed up, the fastest of many runs. Measurements, not promises:

| book | size | open | its chapters | show one | all text, in passages |
| --- | --- | --- | --- | --- | --- |
| Alice in Wonderland | 135 KB | 0.11 ms | 0.4 ms | 1.0 ms | 4.0 ms |
| Frankenstein | 349 KB | 0.15 ms | 0.7 ms | 0.9 ms | 5.9 ms |
| Moby-Dick | 711 KB | 0.30 ms | 5.3 ms | 5.6 ms | 18 ms |
| Leaves of Grass (379 files) | 680 KB | 1.4 ms | 3.5 ms | 3.2 ms | 48 ms |
| War and Peace | 1.8 MB | 1.3 ms | 3.7 ms | 2.9 ms | 61 ms |
| Complete Works of Shakespeare | 2.8 MB | 2.6 ms | 27 ms | 27 ms | 251 ms |
| Synthetic web novel (3,000 chapters, 14 million letters) | 2.8 MB | 6.5 ms | 17 ms | 11 ms | 139 ms |

- To open 1,344 real books one after another, each with its cover, took 1.5 seconds, and half a second more to read them from the disk.
- `pnpm bench` times all of what an app does, `pnpm bench:compare --against 0.27.0` compares with any published version, `pnpm verify:perf`
  fails when a task takes longer than [its limit](corpus/perf-reference.json), and `pnpm verify:scale` when twice the chapters take
  much more than twice the time.
- `pnpm bench:browser` runs in a worker of a real Chromium, and `pnpm bench:others` compares with four other EPUB libraries for Node: Spine opens
  a book in two thirds of the time of the quickest of them, or less, and gives the HTML of all of it in half the time to about the same.

## Documentation

- [Guide](docs/GUIDE.md): a reader, search and AI, reading aloud, changing and making books, what to store, and coming from 0.x, with code to copy
- [API reference](docs/API.md)
- [Roadmap](https://github.com/ABFCode/spine-ts/blob/main/ROADMAP.md)
- [Changelog](https://github.com/ABFCode/spine-ts/blob/main/CHANGELOG.md)

## Development

- Prerequisites: Node 24.15 or newer and the exact pnpm version pinned in
  `package.json`. Corepack and GitHub Actions both read that pin; run
  `pnpm run doctor` to verify Node, pnpm, the temporary directory, Java,
  Chromium, Bun, and Deno without installing anything.
- In WSL, Windows may leak `TEMP`/`TMP` paths into Node subprocesses. If
  Vitest or tsx cannot create a temporary directory or IPC socket, run with
  `TMPDIR=/tmp` (for example, `TMPDIR=/tmp pnpm test`).
- `pnpm test` — the fast suite (PR-blocking, < ~30s): unit, property laws,
  golden corpora, html5lib conformance, generative fuzz, hostile-input suite,
  API-surface snapshot, differential-vs-jsdom, i18n
- `pnpm typecheck` — type-check source, tests, and validation tooling; runs in
  CI alongside the build and fast suite.
- `UPDATE_GOLDEN=1 pnpm test` — regenerate golden snapshots after an
  intentional change (review the diff!)
- `pnpm bench` / `bench:compare` / `bench:browser` / `bench:others` — benchmarks (Node, against
  published versions, in a worker, against other libraries)
- `pnpm build` — emit `dist/` (ESM + `.d.ts`)

## Verification

Pull requests run the fast suite, independent six-book EPUB relationship
oracle, ReDoS audit, Node smoke, and packed-package consumer. Cross-runtime,
EPUBCheck, real-Chrome rendering, browser performance, and the complete
writer-fidelity corpus are manually dispatched for releases or relevant
changes. Every lane remains available locally, and heavier lanes have a
committed baseline:

| lane | command | what it guards |
| --- | --- | --- |
| Wild corpus | `pnpm verify:corpus` | 500 books parsed end-to-end; committed diffable per-book results |
| Writer fidelity | `pnpm verify:fidelity`, `pnpm verify:fidelity:corpus -- --epubcheck`, `pnpm verify:fidelity:render` | independent raw relationship graph, first- and second-pass preservation, external EPUBCheck, computed-style and pixel parity, and controls that must fail when a stylesheet is detached |
| Splitter oracle | `pnpm verify:splitter` | text-splitter precision/recall vs the same books' EPUB chapters |
| Chapter recovery | `pnpm verify:chapters` | chapters found in corpus books when their good contents list is hidden |
| Mutational fuzz | `pnpm verify:fuzz` | mutated EPUB bytes (zip surgery) must only ever throw typed errors (manual CI for releases or parser/zip changes) |
| ReDoS audit | `pnpm verify:redos` | every source regex checked for catastrophic backtracking (in CI) |
| Mutation testing | `pnpm verify:mutation` | StrykerJS grades the tests themselves; a ratcheted baseline |
| Performance / memory | `pnpm bench`, `pnpm bench:browser`, `pnpm verify:scale`, `pnpm verify:perf`, `pnpm verify:memory` | shipped-dist Node/Worker timings, linear scaling, book-ratio perf, no-leak / lazy-zip / heap envelopes |

Baselines for the corpus, splitter, mutation score, and perf/memory are
committed under `corpus/`, so a regression shows up as a reviewable diff.
`pnpm verify:release` runs the complete local release matrix; see the
[writer release checklist](https://github.com/ABFCode/spine-ts/blob/main/docs/write-release-checklist.md).

## Stability

Versions follow [semver](https://semver.org): within 1.x nothing in the [API reference](docs/API.md) goes or changes its meaning, and what may grow is said there.
How damaged books are read may get better in any version. ES modules only.

## License

Apache-2.0
