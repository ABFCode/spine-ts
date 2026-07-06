// Corpus benchmarks: full parse (zip index + OPF + TOC), blocks for every
// spine document, and chunking. Run with `pnpm bench`.
import { bench, describe } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse } from '../src/index'

const FIXTURE_DIR = resolve('test/fixtures')
const books = readdirSync(FIXTURE_DIR)
  .filter((f) => f.endsWith('.epub'))
  .map((f) => ({ name: f, bytes: new Uint8Array(readFileSync(resolve(FIXTURE_DIR, f))) }))

describe('parse (metadata + TOC only)', () => {
  for (const { name, bytes } of books) {
    bench(name, () => {
      parse(bytes)
    })
  }
})

describe('parse + all blocks + chunks', () => {
  for (const { name, bytes } of books) {
    bench(name, () => {
      const book = parse(bytes)
      book.chunks({ mode: 'size', maxChars: 2000 })
    })
  }
})

describe('parse + chapters', () => {
  for (const { name, bytes } of books) {
    bench(name, () => {
      parse(bytes).chapters()
    })
  }
})
