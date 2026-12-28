// The programs in examples/ do what docs/GUIDE.md says of them, and the guide shows them as they are.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { blocksToText, parse, parseXhtmlBlocks, type Block, type Book, type Inline } from '../src/index'
import { writeEpub, type EpubSpec } from '../src/write'
import { findBookmark, makeBookmark } from '../examples/bookmark'
import { markOf, rangeOf } from '../examples/highlight'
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
  const inside = (html: string) => show(html).innerHTML.replace(/ (?:data-block="\d+"|dir="auto")/g, '')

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
    const lists = '<ol><li value="3">a<ul><li>b</li><li>c</li></ul></li><li value="4">d</li></ol>'
    expect(inside(`${lists}<p>e</p><ul><li>f</li></ul>`)).toBe(`${lists}<p>e</p><ul><li>f</li></ul>`)
    expect(inside('<blockquote><p>a</p><blockquote><p>b</p></blockquote><p>c</p></blockquote>')).toBe('<blockquote><p>a</p><blockquote><p>b</p></blockquote><p>c</p></blockquote>')
    expect(show('<blockquote>'.repeat(3000) + 'x').querySelectorAll('blockquote')).toHaveLength(20)
  })

  it('gives each item the number of the book', () => {
    const numbers = (html: string) => [...show(html).querySelectorAll('li')].map((item) => item.value)
    expect(numbers('<ol><li>a</li><li>b</li></ol><ol><li>c</li></ol>')).toEqual([1, 2, 1])
    expect(numbers('<ol start="4"><li>a</li></ol><p>x</p><ol start="5"><li>b</li></ol><ol reversed><li>c</li><li>d</li></ol>')).toEqual([4, 5, 2, 1])
  })

  it('shows a page in place of the last, and goes by the letters if no direction is known', () => {
    const parent = document.createElement('div')
    const options = { pictureUrl: () => undefined, onLink: () => {} }
    renderBlocks(parseXhtmlBlocks('<p>one</p>'), parent, { ...options, page: { language: 'he', dir: 'rtl' } })
    expect(parent.innerHTML).toBe('<p data-block="0">one</p>')
    renderBlocks(parseXhtmlBlocks('<p>two</p>'), parent, options)
    expect([parent.innerHTML, parent.lang, parent.dir]).toEqual(['<p data-block="0" dir="auto">two</p>', '', ''])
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

  it('tells a link to a note from others', () => {
    let types = ''
    show('<p><a href="b.xhtml#n" epub:type="noteref">1</a></p>', { onLink: (_, link) => (types = link.epubType ?? '') }).querySelector('a')!.click()
    expect(types).toBe('noteref')
  })

  it('counts the blocks of a part of a page from the start of the page', () => {
    const page = show('<p>c</p><p>d</p>', { first: 2 })
    expect([...page.querySelectorAll<HTMLElement>('[data-block]')].map((el) => el.dataset.block)).toEqual(['2', '3'])
  })

  it('shows pictures of the book, tables, and direction', () => {
    expect(inside('<p><img src="i.png" alt="A"/><img src="https://x.test/t.gif" alt="B"/></p>')).toContain('<img src="blob:i.png" alt="A">B')
    expect(inside('<table><caption>c</caption><tr><th colspan="2">h</th></tr><tr><td>a<br/>b</td><td><b>d</b></td></tr></table>')).toBe('<table><caption>c</caption><tr><th colspan="2">h</th></tr><tr><td>a<br>b</td><td><strong>d</strong></td></tr></table>')
    expect(inside('<pre>a\n  b</pre>')).toBe('<pre>a\n  b</pre>')
    const page = show('<div dir="ltr"><p>x</p></div>', { page: { language: 'he', dir: 'rtl' } })
    expect([page.dir, page.lang, page.querySelector('p')!.dir]).toEqual(['rtl', 'he', 'ltr'])
  })
})

describe('highlight.ts', () => {
  const page = () => {
    const parent = document.createElement('div')
    renderBlocks(parseXhtmlBlocks('<p>One <i>two</i> three.</p><ul><li>four<ul><li>five</li></ul></li></ul><p>a<br/>b</p>'), parent, { pictureUrl: () => undefined, onLink: () => {} })
    return parent
  }
  const select = (parent: HTMLElement, from: [string, number], to: [string, number]) => {
    const range = document.createRange()
    const texts = document.createTreeWalker(parent, 4)
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      if (node.nodeValue === from[0]) range.setStart(node, from[1])
      if (node.nodeValue === to[0]) range.setEnd(node, to[1])
    }
    return range
  }

  it.each<[[string, number], [string, number], string]>([
    [['two', 0], ['two', 3], 'two'],
    [['One ', 2], [' three.', 3], 'e two th'],
    [[' three.', 1], ['five', 2], 'three.fourfi'],
    [['a', 0], ['b', 1], 'ab'],
  ])('finds %j to %j again in a new page', (from, to, text) => {
    const mark = JSON.parse(JSON.stringify(markOf(select(page(), from, to)))) as NonNullable<ReturnType<typeof markOf>>
    expect(mark.text).toBe(text)
    const again = page()
    expect(rangeOf(mark, again)?.toString()).toBe(text)
    expect(markOf(rangeOf(mark, again)!)).toEqual(mark)
  })

  it('tells the pages of a chapter from each other', () => {
    const chapter = document.createElement('article')
    for (const n of [4, 5]) chapter.append(Object.assign(page(), { id: `p${n}` }))
    for (const n of [4, 5]) chapter.querySelector<HTMLElement>(`#p${n}`)!.dataset.page = String(n)
    const second = chapter.lastElementChild as HTMLElement
    const range = document.createRange()
    range.selectNodeContents(second.querySelector('em')!)
    const mark = markOf(range)!
    expect(mark.from).toEqual({ page: 5, block: 0, letter: 4 })
    expect(second.contains(rangeOf(mark, chapter)!.startContainer)).toBe(true)
  })

  it('knows when there is nothing to mark, or no such place', () => {
    const parent = page()
    expect(markOf(select(parent, ['two', 1], ['two', 1]))).toBeUndefined()
    const range = document.createRange()
    range.selectNodeContents(document.createElement('p'))
    expect(markOf(range)).toBeUndefined()
    expect(rangeOf({ from: { page: null, block: 9, letter: 0 }, to: { page: null, block: 9, letter: 1 }, text: 'x' }, parent)).toBeUndefined()
    expect(rangeOf({ from: { page: null, block: 0, letter: 0 }, to: { page: null, block: 0, letter: 999 }, text: 'x' }, parent)).toBeUndefined()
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
    // never behind the last block
    expect(findBookmark(book, { ...mark, text: 'no such words', part: 0.999 })).toEqual({ spineIndex: page, blockIndex: book.blocks(page).length - 1 })
  })

  it('looks on all pages when the name is now that of another', () => {
    const chapter = (i: number) => ({ title: `${i}`, content: { text: `Chapter ${i} begins here.\n\nIts second paragraph, number ${i}.` } })
    const make = (from: number) => parse(writeEpub(spec({ chapters: [1, 2, 3, 4].slice(from).map(chapter) })))
    const mark = makeBookmark(make(1), { spineIndex: 1, blockIndex: 1 })
    expect(findBookmark(make(0), mark)).toEqual({ spineIndex: 2, blockIndex: 1 })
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
    expect(passagesOf(book, 700, 0).every(({ before }) => before === '')).toBe(true)
    expect([...new Set(passages.map(({ page }) => page))]).toEqual([undefined, 'xii', '1']) // 2 begins within the last
    const short = parse(writeEpub(spec({ chapters: [{ title: 'A', href: 'a.xhtml', content: { text: `Short first.\n\n${sentence.repeat(9)}` } }], pageList: [{ label: '7', href: 'a.xhtml' }] })))
    expect(passagesOf(short, 280, 40).slice(0, 2).map(({ before, page }) => [before, page])).toEqual([['', '7'], ['Short first.', '7']])
  })

  it('names the chapter of every passage of a book', () => {
    const book = fixture('moby-dick')
    const chapters = book.chapters()
    for (const { chapter, text } of passagesOf(book)) expect(chapters.some(({ title, text: all }) => title === chapter && all.includes(text.slice(0, 60)))).toBe(true)
  })
})

it('the guide shows the examples as they are', () => {
  const guide = readFileSync('docs/GUIDE.md', 'utf8')
  for (const name of ['render', 'highlight', 'bookmark', 'passages']) expect(guide, name).toContain('```ts\n' + readFileSync(`examples/${name}.ts`, 'utf8') + '```')
})

describe('the guide', () => {
  const guide = readFileSync('docs/GUIDE.md', 'utf8')
  /** Runs the code of the guide that has this line, with these names. */
  const run = (line: string, names: Record<string, unknown>, result = 'undefined'): unknown => {
    const at = guide.indexOf(line)
    const code = guide.slice(guide.indexOf('\n', guide.lastIndexOf('```', at)), guide.indexOf('\n```', at)).replace(/\((href: string, link: Inline)\)/, '(href, link)')
    return new Function(...Object.keys(names), `${code}\nreturn ${result}`)(...Object.values(names))
  }

  it('shows a chapter with the positions of its pages', () => {
    const book = fixture('moby-dick')
    const chapters = book.chapters()
    for (const c of [0, 3, 40, chapters.length - 1]) {
      const article = document.createElement('article')
      run('const { start, end } = book.chapters()[c]', { book, c, article, document, renderBlocks, pictureUrl: () => undefined, goTo: () => {} })
      const shown = [...article.querySelectorAll<HTMLElement>('[data-block]')]
      expect(shown).toHaveLength(book.blocksInRange(chapters[c].start, chapters[c].end).length)
      for (const element of shown) {
        const block = book.blocks(Number(element.parentElement?.closest<HTMLElement>('[data-page]')?.dataset.page))[Number(element.dataset.block)]
        expect(element.textContent?.replace(/\s+/g, '')).toBe(blocksToText([block], { includeListMarkers: false, includeHorizontalRules: false, imagePlaceholder: '' }).replace(/\s+/g, ''))
      }
    }
  })

  it('shows a note, and nothing that follows it', () => {
    const page = `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>P</title></head><body><p>a</p><p id="plain">b</p><p>c</p><aside epub:type="footnote" id="n1"><p>d</p><p>e</p></aside><aside epub:type="footnote" id="n2"><p>f</p></aside><p>g</p></body></html>`
    const book = parse(writeEpub(spec({ chapters: [{ title: 'A', href: 'a.xhtml', content: { xhtml: page } }] })))
    const note = (id: string) => {
      let shown: Block[] = []
      const onLink = run('const onLink = (href: string', { book, show: () => {}, popUp: (blocks: Block[]) => (shown = blocks) }, 'onLink') as (href: string, link: Inline) => void
      onLink(`a.xhtml#${id}`, { kind: 'link', epubType: 'noteref' })
      return blocksToText(shown)
    }
    expect([note('plain'), note('n1'), note('n2'), note('gone')]).toEqual(['b', 'd\n\ne', 'f', ''])
  })
})
