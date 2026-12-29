// Package a directory of .txt/.md chapter files into an EPUB — a thin CLI
// over @abfcode/spine/text (and a runtime smoke for it).
// Usage: pnpm build && node scripts/text-dir-to-epub.mjs INPUT_DIR OUTPUT.epub [TITLE]
import { basename, extname, join, resolve } from 'node:path'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { bookFromText, decodeText, findChapters } from '../dist/text.js'
import { writeEpub } from '../dist/write.js'

const [, , inputArg, outputArg, titleArg] = process.argv
if (!inputArg || !outputArg) {
  console.error('usage: node scripts/text-dir-to-epub.mjs INPUT_DIR OUTPUT.epub [TITLE]')
  process.exit(1)
}

const inputDir = resolve(inputArg)
const files = readdirSync(inputDir)
  .filter((name) => ['.txt', '.md'].includes(extname(name).toLowerCase()))
  .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))

if (files.length === 0) throw new Error(`no .txt or .md files found in ${inputDir}`)

const texts = files.map((name) => {
  const { text, problems } = decodeText(readFileSync(join(inputDir, name)))
  for (const { message } of problems) console.warn(`${name}: ${message}`)
  return { name, text }
})
const { bytes } = writeEpub(bookFromText(texts, { chapters: findChapters(texts, { splitAt: 'texts' }), metadata: { title: titleArg || basename(inputDir) } }))

writeFileSync(resolve(outputArg), bytes)
console.log(`wrote ${outputArg}: ${files.length} chapters, ${bytes.byteLength} bytes`)
