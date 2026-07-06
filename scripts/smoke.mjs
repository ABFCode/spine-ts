// Zero-setup runtime smoke test against the built dist. Runs unchanged on
// Node, Bun, and Deno (node: specifiers) — CI executes it on all three to
// back the "runs anywhere" claim with actual runs.
import { readFileSync } from 'node:fs'
import { parse, VERSION } from '../dist/index.js'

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

console.log(`smoke OK (spine ${VERSION}): "${book.metadata.title}", ${chapters.length} chapters`)
