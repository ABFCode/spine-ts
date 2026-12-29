import * as fc from 'fast-check'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from '../src/index'
import { parseXhtmlBlocks, traceXhtmlBlocks } from '../src/xhtml'
import type { Container, SourceRange } from '../src/trace'

const page = (body: string) => `<html><head><title>t</title></head><body>${body}</body></html>`
const traced = (body: string) => {
  const { blocks, trace } = traceXhtmlBlocks(page(body))
  const cut = (range: SourceRange | undefined) => range && trace.source.slice(range.start, range.end)
  return trace.places.map((place, i) => ({
    kind: blocks[i].kind,
    all: cut(place),
    inner: cut(place.inner),
    caption: cut(place.caption),
    in: chain(place.parent).map(({ kind, number, continues }) => kind + (number ?? '') + (continues ? '~' : '')).join(' '),
  }))
}
const chain = (container: Container | undefined): Container[] => (container ? [...chain(container.parent), container] : [])

describe('where blocks stand in the source', () => {
  it('gives the element of a block, and what is inside it', () => {
    expect(traced('<h1 id="a">One</h1>\n<p class="x">a <b>b</b></p><hr/><pre> x\n</pre>')).toEqual([
      { kind: 'heading', all: '<h1 id="a">One</h1>', inner: 'One', caption: undefined, in: '' },
      { kind: 'paragraph', all: '<p class="x">a <b>b</b></p>', inner: 'a <b>b</b>', caption: undefined, in: '' },
      { kind: 'hr', all: '<hr/>', inner: undefined, caption: undefined, in: '' },
      { kind: 'pre', all: '<pre> x\n</pre>', inner: ' x\n', caption: undefined, in: '' },
    ])
  })

  it('takes a <div> for the element of its text only if it has no more', () => {
    expect(traced('<div>a</div><div> b <p>c</p> d </div>').map(({ all, inner }) => [all, inner])).toEqual([
      ['<div>a</div>', 'a'],
      ['b', undefined],
      ['<p>c</p>', 'c'],
      ['d', undefined],
    ])
  })

  it('does not take a wide or a non-breaking space for white space of the markup', () => {
    expect(traced('<div><p>a</p> \u3000b\u00a0 </div>')[1].all).toBe('\u3000b\u00a0')
  })

  it('knows the lists, items, and quotations around a block', () => {
    expect(traced('<ol start="4"><li>a<blockquote><p>b</p></blockquote></li><li><p>c</p><p>d</p><ul><li>e</li></ul></li></ol><p>f</p>').map(({ all, in: around }) => [all, around])).toEqual([
      ['a', 'list item4'],
      ['<p>b</p>', 'list item4 quote'],
      ['<p>c</p>', 'list item5'],
      ['<p>d</p>', 'list item5'],
      ['e', 'list item5 list item1'],
      ['<p>f</p>', ''],
    ])
  })

  it('numbers a list that counts down', () => {
    expect(traced('<ol reversed=""><li>a</li><li>b</li></ol>').map((block) => block.in)).toEqual(['list item2', 'list item1'])
  })

  it('goes on in a list whose quotation ended too early', () => {
    expect(traced('<blockquote><ul><li>a</blockquote><li>b</ul>').map((block) => block.in)).toEqual(['quote list item1', 'list~ item2'])
  })

  it('gives captions and cells', () => {
    expect(traced('<table><caption>A <i>b</i></caption><tr><td>c</td></tr></table>')[0]).toMatchObject({ caption: 'A <i>b</i>' })
    expect(traced('<figure><img src="a"/><figcaption>d</figcaption></figure>')[0]).toMatchObject({ caption: 'd' })
    const { blocks, trace } = traceXhtmlBlocks(page('<table><tr><td><p>c</p><td>d</table>'))
    expect(blocks[0].table!.rows[0].cells.map((cell) => trace.source.slice(trace.cells.get(cell)!.start, trace.cells.get(cell)!.end))).toEqual(['<p>c</p>', 'd'])
  })

  it('counts in the source as it was read', () => {
    const { trace } = traceXhtmlBlocks('<html>\r\n<body>\r\n<p>a\r\nb</p></body></html>')
    expect(trace.source.slice(trace.places[0].start, trace.places[0].end)).toBe('<p>a\nb</p>')
  })

  const TAGS = ['p', 'div', 'h2', 'ul', 'ol', 'li', 'blockquote', 'pre', 'table', 'tr', 'td', 'caption', 'figure', 'figcaption', 'span', 'a', 'body', 'dt', 'section']
  const piece = fc.oneof(
    fc.constantFrom(...TAGS).map((tag) => `<${tag}>`),
    fc.constantFrom(...TAGS).map((tag) => `</${tag}>`),
    fc.constantFrom('a', ' ', 'b c', '<img src="x"/>', '<br/>', '<hr/>', '<a id="n"/>', '&amp;', '\n', '<!-- x -->'),
  )
  it('holds for any markup: one place for each block, in order, in as many lists and quotations as the block says', async () => {
    await fc.assert(
      fc.property(fc.array(piece, { maxLength: 40 }), (pieces) => {
        const source = page(pieces.join(''))
        const { blocks, trace } = traceXhtmlBlocks(source)
        expect(blocks).toEqual(parseXhtmlBlocks(source))
        expect(trace.places).toHaveLength(blocks.length)
        let end = 0
        trace.places.forEach((place, i) => {
          expect(place.start).toBeGreaterThanOrEqual(end)
          expect(place.end).toBeGreaterThanOrEqual(place.start)
          end = place.end
          for (const { start, end } of [place.inner, place.caption].filter((range) => range !== undefined)) {
            expect(start).toBeGreaterThanOrEqual(place.start)
            expect(end).toBeGreaterThanOrEqual(start)
            expect(end).toBeLessThanOrEqual(place.end)
          }
          const around = chain(place.parent)
          if (blocks[i].kind === 'list_item') expect(around.filter(({ kind }) => kind === 'list')).toHaveLength(blocks[i].level ?? 0)
          if (blocks[i].kind === 'blockquote') expect(around.filter(({ kind }) => kind === 'quote')).toHaveLength(blocks[i].level!)
          for (const container of around) expect(container.end).toBeGreaterThanOrEqual(container.start)
        })
        for (const range of trace.cells.values()) expect(range.end).toBeGreaterThanOrEqual(range.start)
      }),
      { numRuns: 2000 },
    )
  })

  it('is not slow on tags that never end', () => {
    const start = performance.now()
    traceXhtmlBlocks(page('<blockquote><ul><li>a'.repeat(20_000) + '</blockquote>'.repeat(20_000)))
    expect(performance.now() - start).toBeLessThan(3000)
  })

  it('cuts every block of a book out of its pages', () => {
    const book = parse(new Uint8Array(readFileSync('test/fixtures/moby-dick.epub')))
    for (const { href } of book.spine) {
      const { blocks, trace } = traceXhtmlBlocks(book.openTextResource(href)!, { baseHref: href })
      trace.places.forEach(({ start, end }, i) => {
        const [again, ...more] = traceXhtmlBlocks(page(trace.source.slice(start, end)), { baseHref: href }).blocks
        expect(more).toEqual([])
        expect(again?.inlines ?? []).toEqual(blocks[i].inlines ?? [])
      })
    }
  })
})
