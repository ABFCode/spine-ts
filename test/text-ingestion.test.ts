// @abfcode/spine/text Phase 1: input normalization, trivial chapter modes,
// and the writeEpub → parse round-trip. The splitting engine gets its own
// suite in Phase 2.
import { describe, it, expect } from 'vitest'
import { strToU8 } from 'fflate'
import { textToSpec, textToEpub, textToBook } from '../src/read/text/index'
import { normalizeText } from '../src/read/text/input'
import { isSpineError } from '../src/errors'
import type { Warning } from '../src/types'
import { collectWarnings as collect } from './helpers'

describe('textToSpec — input shapes', () => {
  it('string input → single chapter, defaulted title, warnings observable', () => {
    const { warnings, onWarning } = collect()
    const spec = textToSpec('First paragraph.\n\nSecond paragraph.', { onWarning })
    expect(spec.metadata.title).toBe('Untitled')
    expect(spec.chapters).toHaveLength(1)
    expect(spec.chapters[0].content).toEqual({ text: 'First paragraph.\n\nSecond paragraph.' })
    // membership only: splitting now runs before title resolution (the book
    // title can derive from an authored heading), and new codes may join the
    // stream as rules evolve
    const codes = warnings.map((w) => w.code)
    expect(codes).toContain('title_defaulted')
    expect(codes).toContain('no_chapter_breaks')
  })

  it('explicit metadata.title wins and is not warned', () => {
    const { warnings, onWarning } = collect()
    const spec = textToSpec('Body.', { metadata: { title: 'My Novel', authors: ['A. Writer'] }, onWarning })
    expect(spec.metadata.title).toBe('My Novel')
    expect(spec.metadata.authors).toEqual(['A. Writer'])
    expect(warnings.some((w) => w.code === 'title_defaulted')).toBe(false)
  })

  it('sole named part derives the book title from the filename — observably', () => {
    const { warnings, onWarning } = collect()
    const spec = textToSpec([{ name: 'my_great-novel.txt', text: 'Body.' }], { onWarning })
    expect(spec.metadata.title).toBe('my great novel')
    // review finding: the filename branch used to be the one silent title decision
    const derived = warnings.find((w) => w.code === 'title_derived')
    expect(derived?.message).toContain('filename')
  })

  it('per-part mode: one chapter per part, titles cleaned from filenames', () => {
    const spec = textToSpec(
      [
        { name: 'ch_001.txt', text: 'One.' },
        { name: 'ch_002.txt', text: 'Two.' },
      ],
      { chapters: 'per-part', metadata: { title: 'Serial' } },
    )
    expect(spec.chapters.map((c) => c.title)).toEqual(['ch 001', 'ch 002'])
    expect(spec.chapters.map((c) => c.content)).toEqual([{ text: 'One.' }, { text: 'Two.' }])
  })

  it('empty parts are skipped with a warning', () => {
    const { warnings, onWarning } = collect()
    const spec = textToSpec(
      [
        { name: 'a.txt', text: 'Content.' },
        { name: 'b.txt', text: '   \n\n  ' },
      ],
      { chapters: 'per-part', metadata: { title: 'T' }, onWarning },
    )
    expect(spec.chapters).toHaveLength(1)
    expect(warnings.find((w) => w.code === 'empty_part')?.path).toBe('b.txt')
  })
})

describe('textToSpec — invalid input', () => {
  it.each([
    ['empty string', ''],
    ['whitespace string', '  \n\n '],
    ['empty bytes', new Uint8Array(0)],
    ['empty parts array', [] as { name: string; text: string }[]],
    ['all-empty parts', [{ name: 'a.txt', text: ' ' }]],
  ])('%s → empty_input', (_label, input) => {
    expect(() => textToSpec(input as never)).toThrowError(
      expect.objectContaining({ code: 'empty_input' }),
    )
  })

  it.each([
    ['missing name', [{ name: '', text: 'x' }]],
    ['neither text nor bytes', [{ name: 'a.txt' }]],
    ['both text and bytes', [{ name: 'a.txt', text: 'x', bytes: strToU8('x') }]],
    ['non-object part', ['nope']],
  ])('%s → invalid_input', (_label, input) => {
    try {
      textToSpec(input as never)
      expect.unreachable('should have thrown')
    } catch (e) {
      expect(isSpineError(e, 'invalid_input')).toBe(true)
    }
  })

  it('unknown chapter modes throw invalid_input instead of silently degrading', () => {
    // review finding: blocklist validation let typos fall through to one chapter
    for (const mode of ['chapter', 'heading', '', { match: 'not-a-regexp' }]) {
      try {
        textToSpec('Body.', { chapters: mode as never })
        expect.unreachable(`mode ${JSON.stringify(mode)} should have thrown`)
      } catch (e) {
        expect(isSpineError(e, 'invalid_input')).toBe(true)
      }
    }
  })
})

describe('review-finding regressions', () => {
  it('whitespace-only metadata.title defaults instead of leaking invalid_spec', () => {
    const { warnings, onWarning } = collect()
    const spec = textToSpec('Body.', { metadata: { title: '   ' }, onWarning })
    expect(spec.metadata.title).toBe('Untitled')
    expect(warnings.some((w) => w.code === 'title_defaulted')).toBe(true)
    expect(() => textToEpub('Body.', { metadata: { title: '   ' } })).not.toThrow()
  })

  it('Part numbering counts emitted chapters, not source parts (no gaps)', () => {
    const spec = textToSpec(
      [
        { name: 'intro.txt', text: '   ' }, // skipped
        { name: '___.txt', text: 'Body' }, // filename cleans to ''
        { name: '--.txt', text: 'More' }, // filename cleans to ''
      ],
      { chapters: 'per-part', metadata: { title: 'T' } },
    )
    expect(spec.chapters.map((c) => c.title)).toEqual(['Part 1', 'Part 2'])
  })

  it('a sole surviving part takes the book title, not a lonely Part 1', () => {
    const spec = textToSpec(
      [
        { name: 'intro.txt', text: '   ' }, // skipped
        { name: '___.txt', text: 'Body' }, // filename cleans to ''
      ],
      { chapters: 'per-part', metadata: { title: 'T' } },
    )
    expect(spec.chapters.map((c) => c.title)).toEqual(['T'])
  })

  it("'none' merges multi-part input into a single chapter (documented contract)", () => {
    const spec = textToSpec(
      [
        { name: 'a.txt', text: 'One.' },
        { name: 'b.txt', text: 'Two.' },
      ],
      { chapters: 'none', metadata: { title: 'T' } },
    )
    expect(spec.chapters).toHaveLength(1)
    expect(spec.chapters[0].content).toEqual({ text: 'One.\n\nTwo.' })
  })

  it('write.onWarning overrides the ingestion sink for writer warnings', () => {
    const ingest: Warning[] = []
    const writer: Warning[] = []
    const spec = textToSpec('Body.', {
      metadata: { title: 'T' },
      onWarning: (w) => ingest.push(w),
      write: { onWarning: (w) => writer.push(w) },
    })
    expect(spec.options?.onWarning).toBeDefined()
    spec.options!.onWarning!({ code: 'resource', message: 'from writer', path: '' })
    expect(writer.map((w) => w.code)).toEqual(['resource'])
    expect(ingest.some((w) => w.code === 'resource')).toBe(false)
  })

  it('LF-only input is returned identically by normalizeText (no-copy fast path)', () => {
    const s = 'a\nb\nc'
    expect(normalizeText(s)).toBe(s)
  })
})

describe('decoding (§3.5)', () => {
  it('UTF-8 bytes with BOM decode in-tree', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...strToU8('Héllo wörld.')])
    const spec = textToSpec(bytes, { metadata: { title: 'T' } })
    expect(spec.chapters[0].content).toEqual({ text: 'Héllo wörld.' })
  })

  it('UTF-16 LE bytes with BOM decode in-tree (no TextDecoder needed)', () => {
    const s = 'Hi 第一章'
    const bytes = new Uint8Array(2 + s.length * 2)
    bytes[0] = 0xff
    bytes[1] = 0xfe
    for (let i = 0; i < s.length; i++) {
      const u = s.charCodeAt(i)
      bytes[2 + i * 2] = u & 0xff
      bytes[3 + i * 2] = u >> 8
    }
    const spec = textToSpec(bytes, { metadata: { title: 'T' } })
    expect(spec.chapters[0].content).toEqual({ text: s })
  })

  it("legacy encoding via opts.encoding (GBK '第一章')", () => {
    const gbk = new Uint8Array([0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2])
    const spec = textToSpec(gbk, { encoding: 'gb18030', chapters: 'none', metadata: { title: 'T' } })
    expect(spec.chapters[0].content).toEqual({ text: '第一章' })
  })

  it("explicit 'utf-16le'/'utf-16be' decode in-tree — no TextDecoder required", () => {
    // review finding: UTF-16 labels used to route to TextDecoder, failing on
    // Hermes-like runtimes for bytes decodeUtf16 handles natively.
    const s = '第一章 test'
    const le = new Uint8Array(s.length * 2)
    const be = new Uint8Array(s.length * 2)
    for (let i = 0; i < s.length; i++) {
      const u = s.charCodeAt(i)
      le[i * 2] = u & 0xff
      le[i * 2 + 1] = u >> 8
      be[i * 2] = u >> 8
      be[i * 2 + 1] = u & 0xff
    }
    const TD = globalThis.TextDecoder
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(globalThis as any).TextDecoder = undefined
    try {
      expect(textToSpec(le, { encoding: 'utf-16le', chapters: 'none', metadata: { title: 'T' } }).chapters[0].content).toEqual({ text: s })
      expect(textToSpec(be, { encoding: 'utf-16be', chapters: 'none', metadata: { title: 'T' } }).chapters[0].content).toEqual({ text: s })
      // a BOM wins over the label, still in-tree
      const bomLe = new Uint8Array([0xff, 0xfe, ...le])
      expect(textToSpec(bomLe, { encoding: 'utf-16be', chapters: 'none', metadata: { title: 'T' } }).chapters[0].content).toEqual({ text: s })
    } finally {
      ;(globalThis as any).TextDecoder = TD
    }
  })

  it('odd-length UTF-16 input warns truncated_utf16 instead of silently shortening', () => {
    const { warnings, onWarning } = collect()
    const le = new Uint8Array([0x41, 0x00, 0x42, 0x00, 0x43]) // 'AB' + dangling byte
    const spec = textToSpec(le, { encoding: 'utf-16le', metadata: { title: 'T' }, onWarning })
    expect(spec.chapters[0].content).toEqual({ text: 'AB' })
    expect(warnings.some((w) => w.code === 'truncated_utf16')).toBe(true)
  })

  it('unknown encoding label → unsupported_encoding with cause', () => {
    try {
      textToSpec(strToU8('x'), { encoding: 'no-such-charset' })
      expect.unreachable('should have thrown')
    } catch (e) {
      expect(isSpineError(e, 'unsupported_encoding')).toBe(true)
    }
  })

  it('opts.decode escape valve takes precedence and receives the label', () => {
    let seen: string | undefined
    const spec = textToSpec(strToU8('ignored'), {
      encoding: 'x-custom',
      decode: (_bytes, encoding) => {
        seen = encoding
        return 'decoded by caller'
      },
      metadata: { title: 'T' },
    })
    expect(seen).toBe('x-custom')
    expect(spec.chapters[0].content).toEqual({ text: 'decoded by caller' })
  })
})

describe('normalizeText', () => {
  it('normalizes CRLF and lone CR, strips a leading BOM', () => {
    expect(normalizeText('﻿a\r\nb\rc\nd')).toBe('a\nb\nc\nd')
  })
})

describe('round-trip (textToEpub / textToBook)', () => {
  it('textToBook: the parsed Book reflects the ingested content', () => {
    const book = textToBook(
      [
        { name: 'ch1.txt', text: 'It was a dark and stormy night.\n\nRain fell.' },
        { name: 'ch2.txt', text: 'Morning came.' },
      ],
      { chapters: 'per-part', metadata: { title: 'Storm', authors: ['A. Writer'] } },
    )
    expect(book.metadata.title).toBe('Storm')
    expect(book.metadata.authors).toEqual(['A. Writer'])
    expect(book.warnings).toEqual([])
    const chapters = book.chapters()
    expect(chapters.map((c) => c.title)).toEqual(['ch1', 'ch2'])
    expect(chapters[0].text).toContain('It was a dark and stormy night.')
    expect(chapters[0].text).toContain('Rain fell.')
    expect(chapters[1].text).toBe('Morning came.')
  })

  it('textToEpub is deterministic by default', () => {
    const input = [{ name: 'a.txt', text: 'Same content.' }]
    const a = textToEpub(input, { metadata: { title: 'T' } })
    const b = textToEpub(input, { metadata: { title: 'T' } })
    expect(a).toEqual(b)
  })

  it('paragraph structure survives: blank-line runs become separate paragraphs', () => {
    const book = textToBook('One.\n\nTwo.\n\nThree.', { metadata: { title: 'T' } })
    const blocks = book.blocks(0)
    const paragraphs = blocks.filter((b) => b.kind === 'paragraph')
    expect(paragraphs.length).toBe(3)
  })
})
