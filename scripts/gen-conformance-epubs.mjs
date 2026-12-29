// Generates the epubcheck conformance matrix into .conformance/ using the
// BUILT writer (dist/write.js) — run `pnpm build` first. Each file
// exercises a distinct writer surface; scripts/conformance.sh feeds them
// all to epubcheck.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import { writeEpub, bookToSpec } from '../.inner/write.js'
import { parse } from '../.inner/index.js'
import { makeWebNovelSpec } from './webnovel-fixture.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const outDir = join(root, '.conformance')
mkdirSync(outDir, { recursive: true })

const png = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x62, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
])

const paragraph = (text) => ({ kind: 'paragraph', inlines: [{ kind: 'text', text }], anchors: [] })

const books = {
  'minimal.epub': {
    metadata: { title: 'Minimal' },
    chapters: [{ title: 'Only', content: [paragraph('Hello, world.')] }],
  },

  'full-metadata.epub': {
    metadata: {
      title: 'Full Metadata',
      titles: [
        { value: 'Full Metadata', type: 'main' },
        { value: 'A Conformance Exercise', type: 'subtitle' },
      ],
      authors: [{ name: 'Ann Author', fileAs: 'Author, Ann', role: 'aut' }],
      contributors: [{ name: 'Ed Itor', role: 'edt' }],
      language: 'en',
      identifiers: [{ value: 'urn:isbn:9780000000009', scheme: 'ISBN' }],
      publisher: 'Conformance House',
      date: '2020-05-04',
      description: 'Exercises every metadata field the writer supports.',
      subjects: ['Testing', 'EPUB'],
      rights: 'Public domain.',
      series: { name: 'Conformance Series', index: '3' },
      properties: {
        'schema:accessibilityFeature': ['structuralNavigation', 'alternativeText'],
        'schema:accessMode': 'textual',
        'schema:accessModeSufficient': 'textual',
        'schema:accessibilityHazard': 'none',
        'schema:accessibilitySummary': 'Simple reflowable text.',
      },
    },
    chapters: [{ title: 'One', content: [paragraph('Content.')] }],
    resources: [{ href: 'images/pic.png', bytes: png }],
    cover: { bytes: png, mediaType: 'image/png' },
    landmarks: [{ label: 'Start of Content', href: 'text/ch00001.xhtml' }],
  },

  'rtl-fixed.epub': {
    metadata: {
      title: 'RTL Fixed Layout',
      language: 'he',
      pageProgression: 'rtl',
      properties: {
        'rendition:layout': 'pre-paginated',
        'rendition:orientation': 'landscape',
        'rendition:spread': 'both',
      },
    },
    chapters: [{ title: 'Page', content: [paragraph('Text.')], dir: 'rtl' }],
  },

  'footnotes-structure.epub': {
    metadata: { title: 'Structure' },
    chapters: [
      {
        title: 'Everything',
        content: [
          { kind: 'heading', level: 1, inlines: [{ kind: 'text', text: 'Everything' }], anchors: ['top'] },
          {
            kind: 'paragraph',
            inlines: [
              { kind: 'text', text: 'A claim' },
              { kind: 'link', text: '1', href: 'text/ch00001.xhtml#fn1', epubType: 'noteref' },
              { kind: 'text', text: ' with ' },
              { kind: 'text', text: 'styling', emph: true, strong: true, code: true },
              { kind: 'text', text: ' and a break' },
              { kind: 'text', text: '\n' },
              { kind: 'text', text: 'after.' },
            ],
            anchors: [],
          },
          { kind: 'paragraph', epubType: 'footnote', inlines: [{ kind: 'text', text: 'The note body.' }], anchors: ['fn1'] },
          { kind: 'blockquote', inlines: [{ kind: 'text', text: 'Quoted wisdom.' }], anchors: [] },
          { kind: 'pre', inlines: [{ kind: 'text', text: 'verbatim  spacing\n  kept' }], anchors: [] },
          { kind: 'hr' },
          { kind: 'list_item', ordered: true, listIndex: 3, inlines: [{ kind: 'text', text: 'third' }], anchors: [] },
          { kind: 'list_item', ordered: true, listIndex: 4, inlines: [{ kind: 'text', text: 'fourth' }], anchors: [] },
          {
            kind: 'table',
            inlines: [],
            anchors: ['tbl'],
            table: {
              rows: [
                { cells: [{ inlines: [{ kind: 'text', text: 'h' }], header: true, colspan: 2 }] },
                { cells: [{ inlines: [{ kind: 'text', text: 'a' }] }, { inlines: [{ kind: 'text', text: 'b' }] }] },
              ],
            },
          },
          {
            kind: 'figure',
            inlines: [],
            anchors: [],
            figure: {
              images: [{ kind: 'image', src: 'images/pic.png', alt: 'a picture' }],
              caption: [{ kind: 'text', text: 'The caption.' }],
            },
          },
        ],
      },
    ],
    resources: [{ href: 'images/pic.png', bytes: png }],
  },

  'nested-toc.epub': {
    metadata: { title: 'Nested' },
    chapters: [
      {
        title: 'Part I',
        content: [paragraph('Part one.')],
        tocChildren: [
          { title: 'Chapter 1', content: [paragraph('C1.')] },
          {
            title: 'Chapter 2',
            content: [paragraph('C2.')],
            tocChildren: [{ title: 'Section 2.1', content: [paragraph('S21.')] }],
          },
        ],
      },
      { title: 'Part II', content: [paragraph('Part two.')] },
    ],
  },

  'nav-only.epub': {
    metadata: { title: 'Nav Only' },
    chapters: [{ title: 'Only', content: [paragraph('Hello.')] }],
    target: 'epub3',
  },

  'epub2.epub': {
    metadata: {
      title: 'EPUB 2 Compatibility',
      authors: [{ name: 'Legacy Author', fileAs: 'Author, Legacy', role: 'aut' }],
      identifier: { value: 'urn:uuid:123e4567-e89b-12d3-a456-426614174000', scheme: 'UUID' },
    },
    chapters: [{ title: 'Legacy Chapter', content: [paragraph('Legacy-compatible content.')] }],
    target: 'epub2',
  },
}

books['webnovel-3000.epub'] = makeWebNovelSpec()

let failed = false
for (const [name, spec] of Object.entries(books)) {
  try {
    writeFileSync(join(outDir, name), writeEpub(spec))
    console.log('generated', name)
  } catch (e) {
    failed = true
    console.error('FAILED to generate', name, e)
  }
}

// the normalizer output for a real book must also be conformant
const alice = parse(new Uint8Array(readFileSync(resolve(root, 'test/fixtures/alice.epub'))))
writeFileSync(join(outDir, 'normalized-alice.epub'), writeEpub(bookToSpec(alice)))
console.log('generated normalized-alice.epub')

// text-ingested books (@abfcode/spine/text) must also be conformant EPUBs —
// heuristic splitting with heading blocks, boilerplate stripping, preserve
// mode with <br/>, and CJK content all exercised against epubcheck via the
// adversarial fixture corpus.
const { textToEpub } = await import('../.inner/index.js')
const textFixtureDir = resolve(root, 'test/fixtures-text')
const textCases = [
  ['text-chapter-variants.epub', 'chapter-variants.txt', {}],
  ['text-gutenberg.epub', 'gutenberg.txt', { stripBoilerplate: true }],
  ['text-poetry.epub', 'poetry.txt', { lineBreaks: 'preserve' }],
  ['text-cjk.epub', 'cjk.txt', { metadata: { title: '中文测试', language: 'zh' } }],
  ['text-markdown.epub', 'markdown.md', {}],
]
for (const [name, fixture, opts] of textCases) {
  try {
    const bytes = new Uint8Array(readFileSync(join(textFixtureDir, fixture)))
    writeFileSync(join(outDir, name), textToEpub(bytes, opts))
    console.log('generated', name)
  } catch (e) {
    failed = true
    console.error('FAILED to generate', name, e)
  }
}


// ── the public API: new books of every kind of content, changed books, texts, Kindle files ──
const { openBook } = await import('../dist/index.js')
const { editBook, writeEpub: write } = await import('../dist/write.js')
const { bookFromText } = await import('../dist/text.js')
const { openKindle } = await import('../dist/kindle.js')
const fixture = (path) => readFileSync(join(root, 'test', path))
const save = (name, made) => writeFileSync(join(outDir, `api-${name}.epub`), made.bytes)

const html = '<p>One &nbsp; <b>two<br>three</b> <a href="#two">on</a></p><ul><li>a<ul><li>b</ul></ul><img src="images/dot.png" alt="dot"><table><caption>T</caption><tr><th>h<td>d</table><blockquote><p>q</blockquote>'
const whole = (more = {}) => ({
  metadata: { title: 'All', subtitle: 'Of it', authors: [{ name: 'Ann Lee', sortAs: 'Lee, Ann' }], contributors: [{ name: 'Tom', role: 'trl' }], language: 'en', identifiers: [{ value: '9780306406157', scheme: 'isbn' }], series: { name: 'S', position: '2' }, other: { 'schema:accessMode': ['textual'] } },
  css: 'p { margin: 0 }',
  files: [{ href: 'images/dot.png', bytes: png }],
  cover: { bytes: png },
  chapters: [
    { title: 'Part', id: 'part', content: { text: '' } },
    { title: 'One', depth: 1, content: { html }, language: 'fr' },
    { title: 'Two', depth: 1, id: 'two', content: { text: 'A\n\nB & <c>' } },
    { title: 'Notes', role: 'notes', content: { html: '<aside epub:type="footnote" id="n"><p>x</p></aside><p><a epub:type="noteref" href="#n">1</a></p>' } },
  ],
  ...more,
})
save('new', write(whole()))
save('new-epub2', write(whole({ version: '2', chapters: whole().chapters.slice(0, 3) })))
save('new-rtl', write({ metadata: { title: 'ספר', language: 'he' }, pageDirection: 'rtl', chapters: [{ title: 'א', dir: 'rtl', content: { text: 'שלום' } }] }))
save('new-fixed', write({ metadata: { title: 'F', language: 'en' }, fixedLayout: { width: 600, height: 800 }, chapters: [{ title: 'A', content: { text: 'x' }, pageSide: 'left' }] }))
const again = openBook(write(whole()).bytes)
save('new-again', write({ metadata: { title: 'Again', language: 'en' }, files: whole().files, chapters: again.chapters.map(({ title, own }) => ({ title, showTitle: false, content: { blocks: again.blocks(own) } })) }))
save('text', write(bookFromText('Chapter 1\n\nIt began.\n\nChapter 2\n\nIt went on.\n', { metadata: { title: 'T' } })))
for (const name of ['older.mobi', 'newer.azw3']) save(name.replace('.', '-'), write(editBook(openKindle(fixture(`fixtures-kindle/${name}`)))))
for (const name of ['alice', 'moby-dick']) {
  const book = openBook(fixture(`fixtures/${name}.epub`))
  const draft = editBook(book)
  const [first, second, third] = book.chapters.filter(({ depth }) => depth === 0).slice(-3)
  draft.metadata.title = 'Changed'
  draft.setCover({ bytes: png })
  draft.moveChapter(third, { before: first })
  draft.renameChapter(first, 'New name')
  draft.removeChapter(second)
  draft.addChapter({ title: 'More', content: { html: '<p>x</p>' } }, { before: first })
  for (const block of book.leafBlocks(first.own).slice(1, 4)) draft.replace(block, { text: 'New words.' })
  save(`changed-${name}`, write(draft))
  save(`plain-${name}`, write(editBook(book, { pages: 'plain' })))
}

if (failed) process.exit(1)
