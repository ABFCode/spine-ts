// Package a directory of .txt/.md chapter files into an EPUB.
// Usage: pnpm build && node scripts/text-dir-to-epub.mjs INPUT_DIR OUTPUT.epub [TITLE]
import { basename, extname, join, resolve } from 'node:path'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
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

const cleanTitle = (name) =>
  basename(name, extname(name))
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

const title = titleArg || basename(inputDir)
const bytes = writeEpub({
  metadata: { title },
  chapters: files.map((name) => ({
    title: cleanTitle(name),
    content: { text: readFileSync(join(inputDir, name), 'utf8') },
  })),
})

writeFileSync(resolve(outputArg), bytes)
console.log(`wrote ${outputArg}: ${files.length} chapters, ${bytes.byteLength} bytes`)
