import { describe, it, expect } from 'vitest'
import { parseXhtmlBlocks } from '../src/xhtml'
import { blockToText, resolveTextOptions } from '../src/chunk'
import { stableId } from '../src/util'
import { parse } from '../src/index'
import { simpleEpub, simpleOpf } from './helpers'

function textOf(bodyHtml: string): string[] {
  const blocks = parseXhtmlBlocks(`<html><body>${bodyHtml}</body></html>`)
  return blocks.map((b) => blockToText(b))
}

describe('blockToText concatenation', () => {
  it('keeps fused runs fused: (<i>sic</i>)', () => {
    expect(textOf('<p>(<i>sic</i>)</p>')).toEqual(['(sic)'])
  })

  it('keeps separating spaces: a <em>b</em> c', () => {
    expect(textOf('<p>a <em>b</em> c</p>')).toEqual(['a b c'])
  })

  it('does not double spaces across inline boundaries', () => {
    expect(textOf('<p>a <em> b </em> c</p>')).toEqual(['a b c'])
  })

  it('renders <br> as a newline with no stray spaces', () => {
    expect(textOf('<p>a<br/>b</p>')).toEqual(['a\nb'])
    expect(textOf('<p>a <br/> b</p>')).toEqual(['a\nb'])
  })

  it('converts <br> to a space when line breaks are disabled', () => {
    const blocks = parseXhtmlBlocks('<html><body><p>a<br/>b</p></body></html>')
    const opts = {
      preserveLineBreaks: false,
      includeHeadings: true,
      headingMarkers: false,
      includeListMarkers: true,
      includeHorizontalRules: true,
      imagePlaceholder: '[image]',
    }
    expect(blockToText(blocks[0], opts)).toBe('a b')
  })

  it('keeps list markers', () => {
    expect(textOf('<ul><li>x</li></ul>')).toEqual(['- x'])
    expect(textOf('<ol><li>x</li></ol>')).toEqual(['1. x'])
  })

  it('keeps heading markers when enabled', () => {
    const blocks = parseXhtmlBlocks('<html><body><h2>Title (<i>sic</i>)</h2></body></html>')
    const opts = {
      preserveLineBreaks: true,
      includeHeadings: true,
      headingMarkers: true,
      includeListMarkers: true,
      includeHorizontalRules: true,
      imagePlaceholder: '[image]',
    }
    expect(blockToText(blocks[0], opts)).toBe('## Title (sic)')
  })

  it('extracts table cells without corrupting fused runs', () => {
    expect(textOf('<table><tr><td>(<i>sic</i>)</td><td>b</td></tr></table>')).toEqual(['(sic)\tb'])
  })
})

describe('stableId', () => {
  it('emits 53-bit ids', () => {
    expect(stableId('a', 'b')).toMatch(/^id_[0-9a-f]{14}$/)
  })

  it('is deterministic', () => {
    expect(stableId('x', 'y', 'z')).toBe(stableId('x', 'y', 'z'))
  })

  it('separates part boundaries', () => {
    expect(stableId('ab', 'c')).not.toBe(stableId('a', 'bc'))
  })
})

describe('chunks cache', () => {
  const LONG_CHAPTER = `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Ch1</title></head><body>
${Array.from({ length: 20 }, (_, i) => `<p>Paragraph number ${i} with some padding text.</p>`).join('\n')}
</body></html>`

  it('computes fresh results for different options', () => {
    const book = parse(simpleEpub({ 'OEBPS/chapter1.xhtml': LONG_CHAPTER }))
    const byParagraph = book.chunks({ mode: 'paragraph', maxChars: 4000 })
    const bySize = book.chunks({ mode: 'size', maxChars: 100 })
    expect(byParagraph).not.toBe(bySize)
    expect(byParagraph.length).not.toBe(bySize.length)
  })

  it('returns the cached array for repeated identical options', () => {
    const book = parse(simpleEpub({ 'OEBPS/chapter1.xhtml': LONG_CHAPTER }))
    const a = book.chunks({ mode: 'size', maxChars: 100 })
    const b = book.chunks({ mode: 'size', maxChars: 100 })
    expect(a).toBe(b)
  })
})

describe('opf sanity for helper', () => {
  it('simpleOpf parses without warnings end-to-end', () => {
    const book = parse(simpleEpub({ 'OEBPS/content.opf': simpleOpf('Plain') }))
    expect(book.metadata.title).toBe('Plain')
    expect(book.metadata.authors).toContain('Tester')
  })
})

// R3 decision 11 (R2 finding 6a): the alt-less image token is an option.
describe('imagePlaceholder', () => {
  const img = { kind: 'image' as const, src: 'x.png' }
  const block = { kind: 'paragraph' as const, inlines: [{ kind: 'text' as const, text: 'see ' }, img] }
  it('defaults to [image]', () => {
    expect(blockToText(block)).toBe('see [image]')
  })
  it("'' drops alt-less images (search projection)", () => {
    expect(blockToText(block, resolveTextOptions({ imagePlaceholder: '' }))).toBe('see')
  })
  it('alt text always wins over the placeholder', () => {
    const withAlt = { ...block, inlines: [{ ...img, alt: 'a map' }] }
    expect(blockToText(withAlt, resolveTextOptions({ imagePlaceholder: '' }))).toBe('a map')
  })
})

// Review regression: a stale full-TextOptions object (untyped JS caller,
// built against a version without imagePlaceholder) must not concatenate
// the string "undefined" into extracted text.
it('stale TextOptions without imagePlaceholder falls back to [image]', () => {
  const staleOpts = {
    preserveLineBreaks: true,
    includeHeadings: true,
    headingMarkers: false,
    includeListMarkers: true,
    includeHorizontalRules: true,
  } as unknown as import('../src/types').TextOptions
  const block = { kind: 'paragraph' as const, inlines: [{ kind: 'image' as const, src: 'x.png' }] }
  expect(blockToText(block, staleOpts)).toBe('[image]')
})
