// Zero-setup Node smoke test against the built dist (no jsdom, no DOM).
import { readFileSync } from 'node:fs'
import { parse } from '../dist/index.js'

const bytes = new Uint8Array(readFileSync(new URL('../test/fixtures/moby-dick.epub', import.meta.url)))
const book = parse(bytes)
const chapters = book.chapters()
console.log('title:', book.metadata.title)
console.log('chapters:', chapters.length)
console.log('ch.8:', JSON.stringify(chapters[7].title), '-', JSON.stringify(chapters[7].text.slice(0, 60)))
console.log('warnings:', book.warnings.length)
