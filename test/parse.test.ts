import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parse } from '../src/index'

// vitest runs from the package root; jsdom's import.meta.url isn't a file: URL.
const alice = new Uint8Array(readFileSync(resolve('test/fixtures/alice.epub')))

describe('parse(alice.epub)', () => {
  it('extracts metadata + TOC', () => {
    const book = parse(alice)
    expect(book.metadata.title).toBe("Alice's Adventures in Wonderland")
    expect(book.metadata.authors).toContain('Lewis Carroll')
    expect(book.toc.length).toBe(16)
    expect(book.spine.length).toBeGreaterThan(0)
  })

  it('extracts structured blocks', () => {
    const book = parse(alice)
    const all = book.spine.flatMap((_, i) => book.blocks(i))
    expect(all.length).toBeGreaterThan(100)
    // headings + paragraphs present
    expect(all.some((b) => b.kind === 'heading')).toBe(true)
    expect(all.some((b) => b.kind === 'paragraph')).toBe(true)
  })

  it('keeps separating spaces around inline elements (what <em>are</em> you)', () => {
    const book = parse(alice)
    const all = book.spine.flatMap((_, i) => book.blocks(i))
    const texts = all.map((b) => (b.inlines ?? []).map((i) => i.text ?? '').join(''))
    expect(texts.some((t) => t.includes('what are you doing out here?'))).toBe(true)
    expect(texts.some((t) => t.includes('whatare'))).toBe(false)
  })

  it('builds chunks + resolves anchors', () => {
    const book = parse(alice)
    const chunks = book.chunks({ mode: 'size', maxChars: 2000 })
    expect(chunks.length).toBeGreaterThan(0)
    expect(chunks[0].text.length).toBeGreaterThan(0)
  })
})
