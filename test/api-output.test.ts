import { readFileSync } from 'node:fs'
// @ts-expect-error -- no types
import { JSDOM } from 'jsdom'
import { describe, expect, it } from 'vitest'
import { openBook } from '../src/api/openBook'
import { base64 } from '../src/api/base64'
import { spanIn } from '../src/api/place'
import { isSpineError } from './engine'
import { writeEpub } from '../src/write/index'
import type { TextBlock } from '../src/api/types'
import type { EpubSpec } from '../src/write/index'

const pages = (bodies: string[], more: Partial<EpubSpec> = {}) =>
  openBook(writeEpub({ metadata: { title: 'T', language: 'en' }, chapters: bodies.map((body, i) => ({ title: `Page ${i}`, href: `p${i}.xhtml`, content: { xhtml: `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>` } })), ...more }))
const one = (body: string, more?: Partial<EpubSpec>) => pages([body], more)
const moby = openBook(new Uint8Array(readFileSync('test/fixtures/moby-dick.epub')))
const code = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return isSpineError(error) ? error.code : String(error)
  }
  return 'nothing thrown'
}
const bare = (html: string) => html.replace(/ data-place="[^"]*"/g, '')

describe('html', () => {
  const html = (body: string, options?: Parameters<typeof moby.html>[1]) => {
    const book = one(body)
    return bare(book.html(book.span, options))
  }

  it('shows blocks as on the page', () => {
    expect(html('<h2>a &amp; b</h2><p>c<br/>d <i>e</i></p><hr/><blockquote><p>f</p></blockquote>')).toBe('<h2>a &amp; b</h2>\n<p>c<br>\nd <em>e</em></p>\n<hr>\n<blockquote>\n<p>f</p>\n</blockquote>')
    expect(html('<ol start="3"><li>a</li><li value="7">b</li><li>c</li></ol>')).toBe('<ol>\n<li value="3"><p>a</p></li>\n<li value="7"><p>b</p></li>\n<li><p>c</p></li>\n</ol>')
    expect(html('<table><caption>a</caption><tr><th colspan="2">b</th></tr><tr><td>c</td><td></td></tr></table>')).toBe('<table>\n<caption>a</caption>\n<tr><th colspan="2"><p>b</p></th></tr>\n<tr><td><p>c</p></td><td></td></tr>\n</table>')
  })

  it('has pictures in it, or where the app says', () => {
    const png = new Uint8Array([137, 80, 78, 71])
    const book = one('<figure><img src="i.png" alt="A &quot;b&quot;"/><figcaption>c</figcaption></figure><p><img src="gone.png" alt="d"/></p>', { resources: [{ href: 'i.png', bytes: png }] })
    expect(bare(book.html(book.span))).toBe('<figure><img src="data:image/png;base64,iVBORw==" alt="A &quot;b&quot;"><figcaption>c</figcaption></figure>\n<p><img alt="d"></p>')
    expect(bare(book.html(book.leafBlocks(book.span)[0], { imageUrl: (src) => `/img/${src}` }))).toContain('<img src="/img/i.png"')
    expect(bare(book.html(book.span, { imageUrl: () => undefined }))).not.toContain('src=')
  })

  it('brings nothing of the book along but text', () => {
    const shown = html('<p id="x" class="c" style="position:fixed" onclick="alert(1)">a<script>alert(1)</script><a href="javascript:alert(1)">b</a> &lt;img onerror=alert(1)&gt; <a href="java&#10;script:x">c</a></p><style>p { color: red }</style>')
    expect(shown).toBe('<p>ab &lt;img onerror=alert(1)&gt; c</p>')
  })

  it('has links that an app can follow', () => {
    const body = '<p><a href="p0.xhtml#n">a</a> <a epub:type="noteref" href="#n">1</a> <a href="https://e.org/?a=1&amp;b=2">w</a></p>'
    expect(html(body)).toBe('<p><a role="link" tabindex="0" data-href="p0.xhtml#n">a</a> <a role="link" tabindex="0" data-href="p0.xhtml#n" data-note-link>1</a> <a href="https://e.org/?a=1&amp;b=2" rel="noopener noreferrer">w</a></p>')
    expect(html(body, { linkUrl: (href) => `#/read/${encodeURIComponent(href)}` })).toContain('<a href="#/read/p0.xhtml%23n" data-href="p0.xhtml#n">a</a>')
  })

  it('marks spans, and says which', () => {
    const book = one('<p>one <b>two</b> three</p><p>four</p>')
    const [first, second] = book.leafBlocks(book.span) as TextBlock[]
    const marks = [spanIn(first, 2, 9), { start: spanIn(first, 6, 6).start, end: spanIn(second, 0, 2).end }]
    expect(bare(book.html(book.span, { marks }))).toBe('<p>on<mark data-mark="0">e </mark><strong><mark data-mark="0">tw</mark><mark data-mark="0 1">o</mark></strong><mark data-mark="0 1"> t</mark><mark data-mark="1">hree</mark></p>\n<p><mark data-mark="1">fo</mark>ur</p>')
  })

  it('has the letters of the text, and a place for each block', () => {
    const { document } = new JSDOM('').window
    const chapter = moby.chapters[40].own
    const root = document.createElement('div')
    root.innerHTML = moby.html(chapter, { marks: moby.search('the', { span: chapter }) })
    const elements = new Map([...root.querySelectorAll('[data-place]')].map((element) => [element.getAttribute('data-place'), element]))
    const blocks = moby.leafBlocks(chapter)
    expect(elements.size).toBe(blocks.length)
    for (const block of blocks) if ('inlines' in block) expect(elements.get(block.start)!.textContent).toBe(block.inlines.map((inline) => (inline.kind === 'text' ? inline.text : '')).join(''))
  })

  it('refuses what is no option', () => {
    expect(code(() => moby.html(moby.span, { mark: [] } as never))).toBe('invalid_argument')
    expect(code(() => moby.html(moby.chapters[1].own, { imageUrl: '/x' } as never))).toBe('invalid_argument')
  })

  it('writes base64 as others do', () => {
    for (let length = 0; length < 40; length++) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + length) % 256)
      expect(base64(bytes)).toBe(Buffer.from(bytes).toString('base64'))
    }
  })
})

describe('search', () => {
  const texts = (body: string, words: string, options?: Parameters<typeof moby.search>[1]) => one(body).search(words, options).map(({ text }) => text)

  it('finds words whatever their case, accents, quotation marks, and white space', () => {
    expect(texts('<p>Un CAFÉ noir, un cafe\u0301 au lait.</p>', 'café')).toEqual(['CAFÉ', 'cafe\u0301'])
    expect(texts('<p>He said “don’t”.</p>', '"don\'t"')).toEqual(['“don’t”'])
    expect(texts('<p>white<br/>whale and white\u00a0whale</p>', 'White  Whale')).toEqual(['white\nwhale', 'white\u00a0whale'])
    expect(texts('<p>co\u00adoperate, İstanbul, ΟΔΟΣ</p>', 'cooperate')).toEqual(['co\u00adoperate'])
    expect(texts('<p>İstanbul’da kafe</p>', 'kafe')).toEqual(['kafe'])
    expect(texts('<p>ΟΔΟΣ οδός</p>', 'οδος')).toEqual(['ΟΔΟΣ', 'οδός'])
  })

  it('keeps marks that are letters of their own', () => {
    expect(texts('<p>각 가</p>', '가')).toEqual(['가'])
    expect(texts('<p>कि क</p>', 'कि')).toEqual(['कि'])
  })

  it('finds whole words if asked, also with letters of other scripts', () => {
    const book = pages(['<p>What a hat! The hats, "hat".</p><p>шар и шарик</p><p>大きな山の上</p>'])
    const count = (words: string) => [book.search(words).length, book.search(words, { wholeWords: true }).length]
    expect([count('hat'), count('шар'), count('山'), count('a hat')]).toEqual([[4, 2], [2, 1], [1, 1], [1, 1]])
  })

  it('takes options', () => {
    expect(texts('<p>a A a</p>', 'a', { matchCase: true })).toEqual(['a', 'a'])
    expect(texts('<p>a a a</p>', 'a', { limit: 2 })).toHaveLength(2)
    expect([texts('<p>a</p>', ''), texts('<p>a</p>', ' '), texts('<p>a</p>', 'a', { limit: 0 })]).toEqual([[], [], []])
    const chapter = moby.chapters[42].own
    const hits = moby.search('whale', { span: chapter })
    expect(hits.length).toBeGreaterThan(0)
    for (const hit of hits) expect(hit.start >= chapter.start && hit.end <= chapter.end).toBe(true)
    expect(code(() => moby.search('a', { max: 3 } as never))).toBe('invalid_argument')
    expect(code(() => moby.search(5 as never))).toBe('invalid_argument')
  })

  it('says where, and what stands around', () => {
    const book = one('<p>one two three</p>')
    const [hit] = book.search('TWO')
    expect(hit).toEqual({ ...spanIn(book.leafBlocks(book.span)[0] as TextBlock, 4, 7), text: 'two', before: 'one ', after: ' three' })
  })
})

describe('passages', () => {
  const words = (text: string) => text.split(/\s+/).filter(Boolean).length
  const squeeze = (text: string) => text.replace(/\s+/g, '')

  it('are the blocks with text, without a size', () => {
    const book = one('<h1>a</h1><p>b</p><p><img src="x.png"/></p><p>c</p>')
    expect(book.passages().map(({ text, overlapText, path }) => [text, overlapText, path])).toEqual([['a', '', ['Page 0']], ['b', '', ['Page 0']], ['c', '', ['Page 0']]])
  })

  it('are never larger than asked, whatever counts, and hold all text once', () => {
    for (const options of [{ maxSize: 1200 }, { maxSize: 400, overlap: 90 }, { maxSize: 90, overlap: 20, measure: words, headingMarkers: true }, { maxSize: 7, measure: (text: string) => Math.ceil(text.length / 4) }]) {
      const { maxSize, overlap = 0, measure = (text: string) => text.length, ...how } = options
      const passages = moby.passages(options)
      expect(passages.every(({ overlapText, text }) => measure(overlapText + text) <= maxSize)).toBe(true)
      expect(passages.every(({ overlapText }) => measure(overlapText) <= overlap)).toBe(true)
      expect(squeeze(passages.map(({ text }) => text).join(''))).toBe(squeeze(moby.text(moby.span, how)))
      expect(new Set(passages.map(({ start }) => start)).size).toBe(passages.length)
      for (let i = 0; i < passages.length; i += 29) expect(passages[i].text).toBe(moby.text(passages[i], how))
    }
  })

  it('stop where a chapter does, and say of which they are', () => {
    const passages = moby.passages({ maxSize: 3000, overlap: 200 })
    for (const passage of passages) {
      const chapter = moby.chapterAt(passage.start)
      expect(passage.end <= chapter.own.end).toBe(true)
      expect(passage.path).toEqual(chapter.path)
    }
    expect(passages.filter(({ overlapText }) => overlapText !== '').length).toBeGreaterThan(passages.length / 2)
  })

  it('begin an overlap at a word, and end it with what parts the two', () => {
    const book = one('<p>One two three.</p><p>Four five six.</p><p>Seven.</p>')
    expect(book.passages({ maxSize: 26, overlap: 11 }).map(({ overlapText, text }) => [overlapText, text])).toEqual([
      ['', 'One two three.'],
      ['three.\n\n', 'Four five six.'],
      ['five six.\n\n', 'Seven.'],
    ])
  })

  it('cut a long block at a sentence, and keep its letters', () => {
    const text = 'First sentence here. Second one there. Third and last one.'
    const book = one(`<ul><li>${text}</li></ul>`)
    const passages = book.passages({ maxSize: 25, listMarkers: true })
    expect(passages.map((passage) => passage.text)).toEqual(['- First sentence here.', 'Second one there.', 'Third and last one.'])
    for (const passage of passages) expect(book.text(passage, { listMarkers: true })).toBe(passage.text)
  })

  it('lose no picture that stands where a long block is cut', () => {
    const words = 'word '.repeat(60)
    const book = pages([`<p>${words}<img src="a.png" alt="A"/> ${words}<img src="b.png" alt="B"/>${words} <img src="c.png" alt="C"/></p>`])
    for (let maxSize = 20; maxSize < 330; maxSize++) {
      const all = book.passages({ maxSize, imageText: ({ alt }) => `(${alt})` })
      expect(all.map(({ text }) => text).join(' ').replace(/[^()A-Z]/g, ''), String(maxSize)).toBe('(A)(B)(C)')
      expect(Math.max(...all.map(({ text }) => text.length))).toBeLessThanOrEqual(maxSize)
    }
  })

  it('leave the numbers of notes out if asked', () => {
    const book = pages([`<p>It began at night.<a epub:type="noteref" href="#n">1</a> Nobody slept. ${'More words came. '.repeat(20)}</p><p id="n">x</p>`])
    const how = { noteNumbers: false }
    expect(book.text(book.span, how)).toContain('night. Nobody')
    expect(book.passages({ maxSize: 60, ...how })[0].text).toBe('It began at night. Nobody slept. More words came.')
    expect(book.passages({ maxSize: 60, ...how }).map(({ text }) => text).join(' ')).toBe(book.text(book.span, how).replace(/\s+/g, ' '))
  })

  it('refuse what cannot be', () => {
    const one2 = one('<p>abc</p>')
    expect(code(() => one2.passages({ maxSize: 5, overlap: 5 }))).toBe('invalid_argument')
    expect(code(() => one2.passages({ maxSize: 0 }))).toBe('invalid_argument')
    expect(code(() => one2.passages({ maxSize: 3, measure: () => 9 }))).toBe('invalid_argument')
    expect(code(() => one2.passages({ maxSize: 3, measure: () => NaN }))).toBe('invalid_argument')
    expect(code(() => one2.passages({ maxChars: 3 } as never))).toBe('invalid_argument')
  })
})
