// Package a directory of .txt/.md chapter files into an EPUB — a thin CLI
// over @abfcode/spine/text (and a runtime smoke for it).
// Usage: pnpm build && node scripts/text-dir-to-epub.mjs INPUT_DIR OUTPUT.epub [TITLE]
import { basename, extname, join, resolve } from 'node:path'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { textToEpub } from '../dist/text.js'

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

const bytes = textToEpub(
  files.map((name) => ({ name, bytes: new Uint8Array(readFileSync(join(inputDir, name))) })),
  {
    chapters: 'per-part',
    metadata: { title: titleArg || basename(inputDir) },
    onWarning: (w) => console.warn(`[${w.code}] ${w.message}${w.path ? ` (${w.path})` : ''}`),
  },
)

writeFileSync(resolve(outputArg), bytes)
console.log(`wrote ${outputArg}: ${files.length} chapters, ${bytes.byteLength} bytes`)
