// Zero-setup runtime smoke test against the built dist. Runs unchanged on
// Node, Bun, and Deno (node: specifiers) — CI executes it on all three to
// back the "runs anywhere" claim with actual runs.
import { readFileSync } from 'node:fs'
import { parse, VERSION } from '../dist/index.js'
import { writeEpub } from '../dist/write.js'

const bytes = new Uint8Array(readFileSync(new URL('../test/fixtures/moby-dick.epub', import.meta.url)))
const book = parse(bytes)
const chapters = book.chapters()

const fail = (msg) => {
  console.error('SMOKE FAIL:', msg)
  globalThis.process?.exit?.(1)
  throw new Error(msg)
}

if (book.metadata.title !== 'Moby Dick; Or, The Whale') fail('title: ' + book.metadata.title)
if (chapters.length !== 147) fail('chapters: ' + chapters.length)
if (!chapters[7].text.startsWith('CHAPTER 1. Loomings.')) fail('chapter text')
if (book.warnings.length !== 0) fail('warnings: ' + JSON.stringify(book.warnings))
if (typeof VERSION !== 'string' || VERSION === '') fail('VERSION export')

const written = writeEpub({
  metadata: { title: 'Runtime Writer Smoke', authors: ['Smoke Test'] },
  chapters: [
    {
      title: 'Only',
      content: [
        {
          kind: 'paragraph',
          inlines: [{ kind: 'text', text: 'Written and parsed everywhere.' }],
          anchors: [],
        },
      ],
    },
  ],
})
const reparsed = parse(written)
if (reparsed.metadata.title !== 'Runtime Writer Smoke') fail('writer title')
if (reparsed.chapters().length !== 1) fail('writer chapters')
if (reparsed.blocks(0)[0]?.inlines?.[0]?.text !== 'Written and parsed everywhere.') {
  fail('writer block round-trip')
}

// text ingestion: heuristic splitting + in-tree UTF-16 decode (no TextDecoder)
const { textToBook } = await import('../dist/text.js')
const ingestSource = 'Chapter 1\n\nIngested everywhere.\n\nChapter 2\n\nStill ingested.'
const utf16 = new Uint8Array(2 + ingestSource.length * 2)
utf16[0] = 0xff
utf16[1] = 0xfe
for (let i = 0; i < ingestSource.length; i++) {
  const u = ingestSource.charCodeAt(i)
  utf16[2 + i * 2] = u & 0xff
  utf16[3 + i * 2] = u >> 8
}
const ingested = textToBook(utf16, { metadata: { title: 'Runtime Text Smoke' } })
if (ingested.metadata.title !== 'Runtime Text Smoke') fail('text title')
if (ingested.chapters().length !== 2) fail('text chapters: ' + ingested.chapters().length)
if (ingested.chapters()[1].title !== 'Chapter 2') fail('text chapter title')
if (!ingested.chapters()[1].text.includes('Still ingested.')) fail('text chapter body')

// Kindle files, of the older and the newer format
const { kindleToBook } = await import('../dist/kindle.js')
for (const name of ['older.mobi', 'newer.azw3']) {
  const kindle = kindleToBook(new Uint8Array(readFileSync(new URL(`../test/fixtures-kindle/${name}`, import.meta.url))))
  if (kindle.metadata.title !== 'The Hill Road') fail(`${name} title`)
  if (kindle.chapters().length !== 4) fail(`${name} chapters`)
}

console.log(
  `smoke OK (spine ${VERSION}): "${book.metadata.title}", ${chapters.length} chapters; writer round-trip OK; text ingestion OK`,
)
