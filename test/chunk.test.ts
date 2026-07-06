import { describe, it, expect } from 'vitest'
import { parseHtml } from '../src/dom'
import { parseXhtmlBlocks } from '../src/xhtml'
import { blockToText } from '../src/chunk'
import { stableId } from '../src/util'
import { parse } from '../src/index'
import { simpleEpub, simpleOpf } from './helpers'

function textOf(bodyHtml: string): string[] {
  const blocks = parseXhtmlBlocks(parseHtml(`<html><body>${bodyHtml}</body></html>`))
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
    const blocks = parseXhtmlBlocks(parseHtml('<html><body><p>a<br/>b</p></body></html>'))
    const opts = {
      preserveLineBreaks: false,
      includeHeadings: true,
      headingMarkers: false,
      includeListMarkers: true,
      includeHorizontalRules: true,
    }
    expect(blockToText(blocks[0], opts)).toBe('a b')
  })

  it('keeps list markers', () => {
    expect(textOf('<ul><li>x</li></ul>')).toEqual(['- x'])
    expect(textOf('<ol><li>x</li></ol>')).toEqual(['1. x'])
  })

  it('keeps heading markers when enabled', () => {
    const blocks = parseXhtmlBlocks(parseHtml('<html><body><h2>Title (<i>sic</i>)</h2></body></html>'))
    const opts = {
      preserveLineBreaks: true,
      includeHeadings: true,
      headingMarkers: true,
      includeListMarkers: true,
      includeHorizontalRules: true,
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
