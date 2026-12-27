// The programs in examples/ do what docs/GUIDE.md says of them, and the guide shows them as they are.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { blocksToText, parse, parseXhtmlBlocks, type Book } from '../src/index'
import { writeEpub, type EpubSpec } from '../src/write'
import { findBookmark, makeBookmark } from '../examples/bookmark'
import { passagesOf } from '../examples/passages'
import { renderBlocks, type RenderOptions } from '../examples/render'

const fixture = (name: string): Book => parse(new Uint8Array(readFileSync(`test/fixtures/${name}.epub`)))
const spec = (more: Partial<EpubSpec>): EpubSpec => ({ metadata: { title: 'T' }, chapters: [], ...more })

describe('render.ts', () => {
  const show = (html: string, options: Partial<RenderOptions> = {}) => {
    const parent = document.createElement('div')
    renderBlocks(parseXhtmlBlocks(html, { baseHref: 'a.xhtml', blockAttributes: true }), parent, { pictureUrl: (src) => `blob:${src}`, onLink: () => {}, ...options })
    return parent
  }
  const inside = (html: string) => show(html).innerHTML.replace(/ data-block="\d+"/g, '')

  it('shows every word of a book', () => {
    const book = fixture('alice')
    const words = (text: string) => text.replace(/\s+/g, '')
    book.spine.forEach((_, i) => {
      const parent = document.createElement('div')
      renderBlocks(book.blocks(i), parent, { pictureUrl: () => 'x', onLink: () => {}, page: book.pageInfo(i) })
      expect(words(parent.textContent ?? '')).toBe(words(blocksToText(book.blocks(i), { includeListMarkers: false, includeHorizontalRules: false, imagePlaceholder: '' }).replaceAll(/\[image\]/g, '')))
      expect([...parent.querySelectorAll<HTMLElement>('[data-block]')].map((el) => Number(el.dataset.block))).toEqual(book.blocks(i).map((_, k) => k))
    })
  })

  it('nests lists and quotations', () => {
    const lists = '<ol start="3"><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ol>'
    expect(inside(`${lists}<p>e</p><ul><li>f</li></ul>`)).toBe(`${lists}<p>e</p><ul><li>f</li></ul>`)
    expect(inside('<blockquote><p>a</p><blockquote><p>b</p></blockquote><p>c</p></blockquote>')).toBe('<blockquote><p>a</p><blockquote><p>b</p></blockquote><p>c</p></blockquote>')
    expect(show('<blockquote>'.repeat(3000) + 'x').querySelectorAll('blockquote')).toHaveLength(20)
  })

  it('makes one link of its parts, and none of a script', () => {
    const page = show('<p><a href="https://x.test/">l <em>e</em> m</a> <a href="javascript:alert(1)">bad</a></p>')
    const [good, bad] = page.querySelectorAll('a')
    expect(good.outerHTML).toBe('<a href="https://x.test/" rel="noopener noreferrer" target="_blank">l <em>e</em> m</a>')
    expect(bad.hasAttribute('href')).toBe(false)
    const went: string[] = []
    show('<p><a href="b.xhtml#n">n</a></p>', { onLink: (href) => went.push(href) }).querySelector('a')!.click()
    expect(went).toEqual(['b.xhtml#n'])
  })

  it('shows pictures of the book, tables, and direction', () => {
    expect(inside('<p><img src="i.png" alt="A"/><img src="https://x.test/t.gif" alt="B"/></p>')).toContain('<img src="blob:i.png" alt="A">B')
    expect(inside('<table><caption>c</caption><tr><th colspan="2">h</th></tr><tr><td>a<br/>b</td><td><b>d</b></td></tr></table>')).toBe('<table><caption>c</caption><tr><th colspan="2">h</th></tr><tr><td>a<br>b</td><td><strong>d</strong></td></tr></table>')
    expect(inside('<pre>a\n  b</pre>')).toBe('<pre>a\n  b</pre>')
    const page = show('<div dir="ltr"><p>x</p></div>', { page: { language: 'he', dir: 'rtl' } })
    expect([page.dir, page.lang, page.querySelector('p')!.dir]).toEqual(['rtl', 'he', 'ltr'])
  })
})

describe('bookmark.ts', () => {
  it('finds each place again, also when the blocks are counted in another way', () => {
    const book = fixture('frankenstein')
    const page = book.spine.findIndex((_, i) => book.blocks(i).length > 30)
    const at = { spineIndex: page, blockIndex: 21 }
    const mark = JSON.parse(JSON.stringify(makeBookmark(book, at)))
    expect(findBookmark(book, mark)).toEqual(at)
    // a version that reads two blocks more above it
    const more = Object.create(book, { blocks: { value: (i: number) => [...(i === page ? parseXhtmlBlocks('<p>new</p><p>words</p>') : []), ...book.blocks(i)] } }) as Book
    expect(findBookmark(more, mark)).toEqual({ spineIndex: page, blockIndex: 23 })
    // the text is gone, or the page
    expect(findBookmark(book, { ...mark, text: 'no such words' })).toEqual(at)
    expect(findBookmark(book, { ...mark, href: 'gone.xhtml' })).toEqual(at)
  })

  it('takes the nearest of equal lines', () => {
    const text = Array.from({ length: 9 }, (_, i) => (i % 3 === 1 ? '* * *' : `Paragraph ${i}.`)).join('\n\n')
    const book = parse(writeEpub(spec({ chapters: [{ title: 'A', content: { text } }] })))
    const at = { spineIndex: 0, blockIndex: 4 }
    expect(findBookmark(book, makeBookmark(book, at))).toEqual(at)
  })
})

describe('passages.ts', () => {
  it('knows the chapter, the page, and what stood before', () => {
    const sentence = 'The road went on over the hill. '
    const chapter = (n: string) => ({ title: n, href: `${n}.xhtml`, content: { xhtml: `<h1>${n}</h1>${Array.from({ length: 6 }, (_, i) => `<p id="p${n}${i}">${sentence.repeat(9)}</p>`).join('')}` } })
    const book = parse(writeEpub(spec({ chapters: [chapter('One'), chapter('Two')], pageList: [{ label: 'xii', href: 'One.xhtml#pOne0' }, { label: '1', href: 'One.xhtml#pOne3' }, { label: '2', href: 'Two.xhtml#pTwo5' }] })))
    const passages = passagesOf(book, 700, 40)
    expect(passages.every(({ text }) => text.length <= 700)).toBe(true)
    expect(new Set(passages.map(({ chapter }) => chapter))).toEqual(new Set(['One', 'Two']))
    expect(passages.filter(({ before }) => before === '').map(({ chapter }) => chapter)).toEqual(['One', 'Two'])
    expect(passages[1].before).toBe('hill. The road went on over the hill.')
    expect([...new Set(passages.map(({ page }) => page))]).toEqual([undefined, 'xii', '1']) // 2 begins within the last
  })
})

it('the guide shows the examples as they are', () => {
  const guide = readFileSync('docs/GUIDE.md', 'utf8')
  for (const name of ['render', 'bookmark', 'passages']) expect(guide, name).toContain('```ts\n' + readFileSync(`examples/${name}.ts`, 'utf8') + '```')
})
