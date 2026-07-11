// Scale test: web-novel-shaped EPUBs (thousands of chapters, 10MB+ of pure
// text) must parse correctly and in sane time. Uses a smaller build for the
// correctness assertions and the full build for a coarse time ceiling.
import { describe, it, expect } from 'vitest'
import { parse } from '../src/index'
import { writeEpub } from '../src/write'
import { makeWebNovel, makeWebNovelSpec, webNovelTextChars } from './webnovel'

describe('web-novel scale', () => {
  it('parses a 300-chapter novel correctly', () => {
    const book = parse(makeWebNovel({ chapters: 300 }))
    expect(book.metadata.title).toBe('Synthetic Web Novel (300 chapters)')
    expect(book.spine.length).toBe(300)
    expect(book.toc.length).toBe(300)
    expect(book.warnings).toEqual([])

    const chapters = book.chapters()
    expect(chapters.length).toBe(300)
    expect(chapters[0].title).toBe('Chapter 1: The cultivation Rises')
    expect(chapters[299].title).toBe('Chapter 300: The sword Rises')
    expect(chapters[137].text).toContain('In chapter 138')

    const chunks = book.chunks({ mode: 'size', maxChars: 2000 })
    expect(chunks.length).toBeGreaterThan(300)
  })

  it('handles 3,000 chapters / ~14MB of text in sane time', () => {
    const spec = makeWebNovelSpec()
    const textChars = webNovelTextChars(spec)
    expect(spec.chapters).toHaveLength(3000)
    expect(textChars).toBeGreaterThan(13_000_000)
    expect(textChars).toBeLessThan(15_000_000)
    const epub = writeEpub(spec)
    expect(epub.byteLength).toBeGreaterThan(2_000_000)
    expect(epub.byteLength).toBeLessThan(3_000_000)
    const t0 = performance.now()
    const book = parse(epub)
    const chapters = book.chapters()
    const elapsed = performance.now() - t0
    expect(book.spine.length).toBe(3000)
    expect(chapters.length).toBe(3000)
    expect(chapters[2999].text.length).toBeGreaterThan(1000)
    // Hang/quadratic-blowup detection, NOT a perf gate — the bar is wall-clock
    // and thus machine-dependent, so it's set well above any contended-runner
    // slowdown (sub-second in quiet reference runs; a quadratic regression is
    // tens of seconds). `pnpm verify:scale` owns the comparative performance gate.
    expect(elapsed).toBeLessThan(20_000)
    // eslint-disable-next-line no-console
    console.log(`webnovel: ${epub.byteLength} bytes zipped, ${textChars} text chars, parse+chapters ${elapsed.toFixed(0)}ms`)
  }, 60000)
})
