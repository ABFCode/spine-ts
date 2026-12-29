import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { parseXhtmlBlocks, traceXhtmlBlocks } from '../src/xhtml'
import { blockInlines, blocksToText, type Block } from '../src/index'
import { editPage, takeFromPage, type PageEdit } from '../src/write/editPage'
import { isWellFormed } from '../src/write/wellFormed'

const page = (body: string) => `<html><head><title>t</title></head><body>${body}</body></html>`
const inBody = (source: string) => source.slice(source.indexOf('<body>') + 6, source.indexOf('</body>'))
const edited = (body: string, ...edits: PageEdit[]) => inBody(editPage(traceXhtmlBlocks(page(body)).trace, edits))
const cut = (from: number, to = from + 1): PageEdit => ({ from, to, xhtml: '' })
const put = (at: number, isApart = false): PageEdit => ({ from: at, to: at, xhtml: '<p>N</p>', isApart })

describe('changes in a page that is kept', () => {
  it('cuts a block, and what is empty without it', () => {
    expect(edited('<p>a</p><p>b</p>', cut(0))).toBe('<p>b</p>')
    expect(edited('<div class="c"> <p>a</p> </div><p>b</p>', cut(0))).toBe('<p>b</p>')
    expect(edited('<ul><li>a</li><li>b</li></ul>', cut(0))).toBe('<ul><li>b</li></ul>')
    expect(edited('<p>x</p><ul><li><p>a</p></li></ul>', cut(1))).toBe('<p>x</p>')
    expect(edited('<div><p>a</p></div>', cut(0))).toBe('')
  })

  it('leaves the halves of wrappers that begin or end in what is cut', () => {
    expect(edited('<div id="1"><p>a</p><p>b</p></div><div id="2"><p>c</p><p>d</p></div>', cut(1, 3))).toBe('<div id="1"><p>a</p></div><div id="2"><p>d</p></div>')
    expect(edited('<div id="1"><p>b</p></div><div id="2"><p>c</p><p>d</p></div>', cut(0, 2))).toBe('<div id="2"><p>d</p></div>')
    expect(edited('<span>a<br/></span><p>b</p>', cut(0))).toBe('<p>b</p>')
  })

  it('does not let two texts grow together', () => {
    const source = edited('<div>a <p>b</p> c</div>', cut(1))
    expect(blocksToText(parseXhtmlBlocks(page(source)))).toBe('a\n\nc')
  })

  it('replaces blocks where they stand', () => {
    expect(edited('<ul><li>a</li><li>b</li></ul>', { from: 1, to: 2, xhtml: '<p>N</p>' })).toBe('<ul><li>a</li><li><p>N</p></li></ul>')
    expect(edited('<div><p>a</p></div>', { from: 0, to: 1, xhtml: '<p>N</p>' })).toBe('<div><p>N</p></div>')
  })

  it('puts something in beside a block, or beside all that begins there', () => {
    expect(edited('<div><p>a</p></div><p>b</p>', put(0))).toBe('<div><p>N</p><p>a</p></div><p>b</p>')
    expect(edited('<div><p>a</p></div><p>b</p>', put(0, true))).toBe('<p>N</p><div><p>a</p></div><p>b</p>')
    expect(edited('<div class="all"><p>a</p><p>b</p></div>', put(0, true))).toBe('<div class="all"><p>N</p><p>a</p><p>b</p></div>')
    expect(edited('<div class="all"><p>a</p></div>', put(1, true))).toBe('<div class="all"><p>a</p><p>N</p></div>')
    expect(edited('', put(0))).toBe('<p>N</p>')
  })

  it('parts a list that a chapter begins in, and gives an id to one half only', () => {
    expect(edited('<ol id="x" class="c"><li>a</li><li>b</li></ol>', put(1, true))).toBe('<ol id="x" class="c"><li>a</li></ol><p>N</p><ol class="c"><li>b</li></ol>')
  })

  it('makes several changes at once', () => {
    expect(edited('<p>a</p><p>b</p><p>c</p>', put(0), cut(1), put(3))).toBe('<p>N</p><p>a</p><p>c</p><p>N</p>')
  })

  it('changes what is inside an element, which stays', () => {
    expect(edited('<p id="i" class="c">a</p><ul><li>b</li></ul>', { from: 0, to: 1, xhtml: '<i>N</i>', isInside: true }, { from: 1, to: 2, xhtml: 'M', isInside: true })).toBe('<p id="i" class="c"><i>N</i></p><ul><li>M</li></ul>')
  })

  it('makes room in an element that has no inside', () => {
    expect(edited('<p id="i" class="c"/><p>b</p>', { from: 0, to: 1, xhtml: 'N', isInside: true })).toBe('<p id="i" class="c">N</p><p>b</p>')
  })

  it('reads the page as XML', () => {
    expect(edited('<div><img src="a"></img></div><p>b</p>', cut(0))).toBe('<p>b</p>')
    expect(edited('<p title="a>b">a</p><!-- <div> --><p>b</p>', cut(1))).toBe('<p title="a>b">a</p><!-- <div> -->')
  })

  it('takes blocks with the elements that they are only a part of', () => {
    const { trace } = traceXhtmlBlocks(page('<div class="a"><p>a</p><p>b</p></div><p>c</p><p>d</p>'))
    expect(takeFromPage(trace, 1, 3)).toBe('<div class="a"><p>b</p></div><p>c</p>')
    expect(takeFromPage(trace, 1, 1)).toBe('')
  })

  const leaf = fc.constantFrom('<p>a</p>', 'text', '<h2>b</h2>', '<br/>', '<hr/>', '<img src="i"/>', '<p>c <b>d</b></p>', ' ', '<!-- c -->', '<table><tr><td>e</td></tr></table>')
  const { tree } = fc.letrec<{ tree: string }>((tie) => ({
    tree: fc.oneof({ maxDepth: 5 }, leaf, fc.tuple(fc.constantFrom('div', 'ul', 'ol', 'li', 'blockquote', 'section', 'span', 'figure'), fc.array(tie('tree'), { maxLength: 4 })).map(([tag, inside]) => `<${tag}>${inside.join('')}</${tag}>`)),
  }))
  it('keeps any well-formed page well-formed, and all other text the same', async () => {
    // the letters alone, without the marks of lists
    const text = (blocks: readonly Block[]) => [...blockInlines(blocks)].map((inline) => inline.text ?? '').join('').replace(/\s+/g, '')
    await fc.assert(
      fc.property(fc.array(tree, { maxLength: 6 }), fc.nat(), fc.nat(), fc.boolean(), (pieces, a, b, isApart) => {
        const { blocks, trace } = traceXhtmlBlocks(page(pieces.join('')))
        const from = a % (blocks.length + 1)
        const to = from + (b % (blocks.length - from + 1))
        for (const xhtml of from === to ? ['<p>N</p>'] : ['', '<p>N</p>']) {
          const source = editPage(trace, [{ from, to, xhtml, isApart }])
          expect(isWellFormed(source, false)).toBe(true)
          expect(text(parseXhtmlBlocks(source))).toBe(text(blocks.slice(0, from)) + (xhtml && 'N') + text(blocks.slice(to)))
        }
        expect(text(parseXhtmlBlocks(page(takeFromPage(trace, from, to))))).toBe(text(blocks.slice(from, to)))
      }),
      { numRuns: 1500 },
    )
  })

  it('makes any number of changes at once', async () => {
    const text = (source: string) => [...blockInlines(parseXhtmlBlocks(source))].map((inline) => inline.text ?? '').join('').replace(/\s+/g, '')
    await fc.assert(
      fc.property(fc.array(tree, { maxLength: 6 }), fc.array(fc.constantFrom('keep', 'cut', 'replace', 'before', 'inside'), { minLength: 60, maxLength: 60 }), (pieces, what) => {
        const { blocks, trace } = traceXhtmlBlocks(page(pieces.join('')))
        const words = blocks.map((block) => [...blockInlines([block])].map((inline) => inline.text ?? '').join('').replace(/\s+/g, ''))
        const edits = blocks.flatMap((block, i): PageEdit[] => {
          const plain = block.kind !== 'hr' && !block.table && !block.figure
          if (what[i] === 'cut') return [cut(i)]
          if (what[i] === 'replace') return [{ from: i, to: i + 1, xhtml: '<p>R</p>' }]
          if (what[i] === 'before') return [put(i, i % 2 === 0)]
          return what[i] === 'inside' && plain ? [{ from: i, to: i + 1, xhtml: 'I', isInside: true }] : []
        })
        const wanted = blocks.map((block, i) => {
          const plain = block.kind !== 'hr' && !block.table && !block.figure
          return what[i] === 'cut' ? '' : what[i] === 'replace' ? 'R' : what[i] === 'before' ? 'N' + words[i] : what[i] === 'inside' && plain ? 'I' : words[i]
        })
        const source = editPage(trace, edits)
        expect(isWellFormed(source, false)).toBe(true)
        expect(text(source)).toBe(wanted.join(''))
      }),
      { numRuns: 1500 },
    )
  })

  it('is not slow in a page of many wrappers or much white space', () => {
    const start = performance.now()
    edited('<div>'.repeat(3000) + '<p>a</p>' + '</div>'.repeat(3000) + '<p>b</p>', cut(0))
    edited('<p>a</p>' + ' '.repeat(300_000) + '<p>b</p>', cut(1), put(2, true))
    const { trace } = traceXhtmlBlocks(page('<p>a <b>b</b></p>'.repeat(20_000)))
    editPage(trace, trace.places.map((_, i) => ({ from: i, to: i + 1, xhtml: 'N', isInside: true })))
    editPage(trace, trace.places.map((_, i) => ({ from: i, to: i + 1, xhtml: i % 2 === 0 ? '' : '<p>N</p>' })))
    expect(performance.now() - start).toBeLessThan(3000)
  })
})
