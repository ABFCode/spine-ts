import { describe, it, expect } from 'vitest'
import { parseHtml } from '../src/dom'
import { parseXhtmlBlocks } from '../src/xhtml'
import type { Inline } from '../src/types'

function blocksOf(bodyHtml: string) {
  return parseXhtmlBlocks(parseHtml(`<html><body>${bodyHtml}</body></html>`))
}

function golden(inlines: Inline[] | undefined) {
  return (inlines ?? []).map((i) => ({ kind: i.kind, text: i.text }))
}

function joined(inlines: Inline[] | undefined) {
  return (inlines ?? []).map((i) => i.text ?? '').join('')
}

describe('inline whitespace boundaries', () => {
  it('keeps the space around an inline element: a <em>b</em> c', () => {
    const blocks = blocksOf('<p>a <em>b</em> c</p>')
    expect(blocks).toHaveLength(1)
    expect(golden(blocks[0].inlines)).toEqual([
      { kind: 'text', text: 'a ' },
      { kind: 'emphasis', text: 'b' },
      { kind: 'text', text: ' c' },
    ])
    expect(joined(blocks[0].inlines)).toBe('a b c')
  })

  it('stays fused when there are no spaces: a<em>b</em>c', () => {
    const blocks = blocksOf('<p>a<em>b</em>c</p>')
    expect(golden(blocks[0].inlines)).toEqual([
      { kind: 'text', text: 'a' },
      { kind: 'emphasis', text: 'b' },
      { kind: 'text', text: 'c' },
    ])
    expect(joined(blocks[0].inlines)).toBe('abc')
  })

  it('keeps punctuation fused: (<i>sic</i>)', () => {
    const blocks = blocksOf('<p>(<i>sic</i>)</p>')
    expect(golden(blocks[0].inlines)).toEqual([
      { kind: 'text', text: '(' },
      { kind: 'emphasis', text: 'sic' },
      { kind: 'text', text: ')' },
    ])
    expect(joined(blocks[0].inlines)).toBe('(sic)')
  })

  it('treats newlines between runs as separating spaces', () => {
    const blocks = blocksOf('<p>what\n<em>are</em>\nyou</p>')
    expect(joined(blocks[0].inlines)).toBe('what are you')
  })

  it('keeps a whitespace-only text node between two inline elements', () => {
    const blocks = blocksOf('<p><em>a</em>\n<em>b</em></p>')
    expect(golden(blocks[0].inlines)).toEqual([
      { kind: 'emphasis', text: 'a' },
      { kind: 'text', text: ' ' },
      { kind: 'emphasis', text: 'b' },
    ])
    expect(joined(blocks[0].inlines)).toBe('a b')
  })

  it('does not double the space when both sides carry whitespace', () => {
    const blocks = blocksOf('<p>a <em> b </em> c</p>')
    expect(joined(blocks[0].inlines)).toBe('a b c')
  })

  it('separates adjacent links: <a>x</a> <a>y</a>', () => {
    const blocks = blocksOf('<p><a href="u">x</a> <a href="v">y</a></p>')
    expect(joined(blocks[0].inlines)).toBe('x y')
  })

  it('the Alice regression: what <em>are</em> you', () => {
    const blocks = blocksOf('<p>Why, Mary Ann, what <em>are</em> you doing out here?</p>')
    expect(joined(blocks[0].inlines)).toBe('Why, Mary Ann, what are you doing out here?')
  })
})

describe('block-boundary whitespace', () => {
  it('trims paragraph edges', () => {
    const blocks = blocksOf('<p>  hello  </p>')
    expect(golden(blocks[0].inlines)).toEqual([{ kind: 'text', text: 'hello' }])
  })

  it('trims a trailing separator before a closing tag: a <em>b</em> ', () => {
    const blocks = blocksOf('<p>a <em>b</em> </p>')
    expect(golden(blocks[0].inlines)).toEqual([
      { kind: 'text', text: 'a ' },
      { kind: 'emphasis', text: 'b' },
    ])
  })

  it('does not create blocks from formatting whitespace between paragraphs', () => {
    const blocks = blocksOf('<p>a</p>\n  <p>b</p>\n')
    expect(blocks).toHaveLength(2)
    expect(joined(blocks[0].inlines)).toBe('a')
    expect(joined(blocks[1].inlines)).toBe('b')
  })

  it('trims table cell edges but keeps inner separators', () => {
    const blocks = blocksOf('<table><tr><td> a <em>b</em> </td></tr></table>')
    const cell = blocks[0].table!.rows[0].cells[0]
    expect(golden(cell.inlines)).toEqual([
      { kind: 'text', text: 'a ' },
      { kind: 'emphasis', text: 'b' },
    ])
  })

  it('keeps the boundary space after an image', () => {
    const blocks = blocksOf('<p><img src="x.png" alt="x"/> caption text</p>')
    expect(golden(blocks[0].inlines)).toEqual([
      { kind: 'image', text: undefined },
      { kind: 'text', text: ' caption text' },
    ])
  })

  it('does not add a space after <br>', () => {
    const blocks = blocksOf('<p>a<br/>\nb</p>')
    expect(golden(blocks[0].inlines)).toEqual([
      { kind: 'text', text: 'a' },
      { kind: 'text', text: '\n' },
      { kind: 'text', text: 'b' },
    ])
  })
})

describe('tables', () => {
  it('captures colspan/rowspan only when > 1', () => {
    const blocks = blocksOf(
      '<table><tr><td colspan="2">a</td><td rowspan="3">b</td><td colspan="1">c</td></tr></table>',
    )
    const cells = blocks[0].table!.rows[0].cells
    expect(cells[0].colspan).toBe(2)
    expect(cells[0].rowspan).toBeUndefined()
    expect(cells[1].rowspan).toBe(3)
    expect(cells[2].colspan).toBeUndefined()
  })

  it('attaches a nested table to its containing cell', () => {
    const blocks = blocksOf(
      `<table>
         <tr><td>outer1<table><tr><td>inner</td></tr></table></td></tr>
         <tr><td>outer2</td></tr>
       </table>`,
    )
    expect(blocks).toHaveLength(1)
    const outer = blocks[0].table!
    expect(outer.rows).toHaveLength(2)
    const cell = outer.rows[0].cells[0]
    expect(joined(cell.inlines)).toBe('outer1')
    expect(cell.tables).toHaveLength(1)
    expect(joined(cell.tables![0].rows[0].cells[0].inlines)).toBe('inner')
    // the row after the nested table still belongs to the outer table
    expect(joined(outer.rows[1].cells[0].inlines)).toBe('outer2')
  })
})

describe('links', () => {
  it('gives an image inside a link its href', () => {
    const blocks = blocksOf('<p><a href="ch2.xhtml"><img src="x.png" alt="x"/></a></p>')
    const img = blocks[0].inlines![0]
    expect(img.kind).toBe('image')
    expect(img.href).toBe('ch2.xhtml')
  })

  it('leaves plain images without href', () => {
    const blocks = blocksOf('<p><img src="x.png" alt="x"/></p>')
    expect(blocks[0].inlines![0].href).toBeUndefined()
  })
})

describe('pre blocks', () => {
  it('preserves whitespace exactly', () => {
    const blocks = blocksOf('<pre>  indented\n\ttabbed  line\n\nblank above</pre>')
    expect(blocks).toHaveLength(1)
    expect(blocks[0].kind).toBe('pre')
    expect(joined(blocks[0].inlines)).toBe('  indented\n\ttabbed  line\n\nblank above')
  })

  it('preserves whitespace-only nodes between elements inside pre', () => {
    const blocks = blocksOf('<pre><code>line1</code>\n<code>line2</code></pre>')
    expect(joined(blocks[0].inlines)).toBe('line1\nline2')
  })
})
