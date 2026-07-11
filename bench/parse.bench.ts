// Corpus benchmarks: full parse (zip index + OPF + TOC), blocks for every
// spine document, and chunking. Run with `pnpm bench`.
import { bench, describe } from 'vitest'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
// Measure the artifact consumers install, not Vitest-transformed source.
import { parse } from '../dist/index.js'

const FIXTURE_DIR = resolve('test/fixtures')
const books = readdirSync(FIXTURE_DIR)
  .filter((f) => f.endsWith('.epub'))
  .map((f) => ({ name: f, bytes: new Uint8Array(readFileSync(resolve(FIXTURE_DIR, f))) }))

const scalePath = resolve('.bench-fixtures/webnovel-3000.epub')
if (!existsSync(scalePath)) throw new Error('canonical scale fixture missing — run pnpm bench')
books.push({ name: 'webnovel-3000.epub', bytes: new Uint8Array(readFileSync(scalePath)) })

// Tinybench otherwise stops slow cases after only ten samples, which made the
// scale and Shakespeare rows too noisy to support published claims.
const OPTIONS = { time: 500, iterations: 15, warmupTime: 100, warmupIterations: 2 }

describe('parse (metadata + TOC only)', () => {
  for (const { name, bytes } of books) {
    bench(name, () => {
      parse(bytes)
    }, OPTIONS)
  }
})

describe('parse + all blocks + chunks', () => {
  for (const { name, bytes } of books) {
    bench(name, () => {
      const book = parse(bytes)
      book.chunks({ mode: 'size', maxChars: 2000 })
    }, OPTIONS)
  }
})

describe('parse + chapters', () => {
  for (const { name, bytes } of books) {
    bench(name, () => {
      parse(bytes).chapters()
    }, OPTIONS)
  }
})
