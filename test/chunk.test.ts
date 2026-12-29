import { describe, it, expect } from 'vitest'
import { parseXhtmlBlocks } from '../src/xhtml'
import { blockToText, blocksToText, indexAt } from '../src/chunk'
import { stableId } from '../src/util'
import { parse } from '../src/index'
import type { ChunkingOptions } from '../src/types'
import { writeEpub } from '../src/write/writeEpub'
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
    expect(blockToText(blocks[0], { preserveLineBreaks: false })).toBe('a b')
  })

  it('keeps list markers', () => {
    expect(textOf('<ul><li>x</li></ul>')).toEqual(['- x'])
    expect(textOf('<ol><li>x</li></ol>')).toEqual(['1. x'])
  })

  it('keeps heading markers when enabled', () => {
    const blocks = parseXhtmlBlocks('<html><body><h2>Title (<i>sic</i>)</h2></body></html>')
    expect(blockToText(blocks[0], { headingMarkers: true })).toBe('## Title (sic)')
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
    expect(blockToText(block, { imagePlaceholder: '' })).toBe('see')
  })
  it('alt text always wins over the placeholder', () => {
    const withAlt = { ...block, inlines: [{ ...img, alt: 'a map' }] }
    expect(blockToText(withAlt, { imagePlaceholder: '' })).toBe('a map')
  })

  it('an undefined option means the default, in every entry point', () => {
    expect(blockToText(block, { imagePlaceholder: undefined })).toBe('see [image]')
    expect(blocksToText([block, { kind: 'heading', level: 1, inlines: [{ kind: 'text', text: 'T' }] }], { imagePlaceholder: '' })).toBe('see\n\nT')
  })
})

describe('chunks', () => {
  const book = (body: string, title = 'Book') =>
    parse(simpleEpub({ 'OEBPS/content.opf': simpleOpf(title), 'OEBPS/chapter1.xhtml': `<html><body>${body}</body></html>` }))
  const texts = (body: string, opts?: ChunkingOptions) => book(body).chunks(opts).map((c) => c.text)
  const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ')

  it('holds whole blocks up to maxChars, counting the text between them', () => {
    const body = '<p>aaaa</p><p>bbbb</p><p>cccc</p>'
    expect(texts(body, { mode: 'size', maxChars: 10 })).toEqual(['aaaa\n\nbbbb', 'cccc'])
    expect(texts(body, { mode: 'size', maxChars: 9 })).toEqual(['aaaa', 'bbbb', 'cccc'])
    expect(texts(body)).toEqual(['aaaa', 'bbbb', 'cccc'])
  })

  it('counts characters, not bytes', () => {
    expect(texts('<p>一二三四</p><p>五六七八</p>', { mode: 'size', maxChars: 10 })).toEqual(['一二三四\n\n五六七八'])
  })

  it('splits a long paragraph after a sentence, else a word, else a character', () => {
    expect(texts('<p>One two three. Four five six seven.</p>', { mode: 'size', maxChars: 20 })).toEqual(['One two three.', 'Four five six seven.'])
    expect(texts('<p>He said “stop.” Then he ran away.</p>', { maxChars: 24 })).toEqual(['He said “stop.”', 'Then he ran away.'])
    expect(texts('<p>甲乙丙丁。戊己庚辛壬癸</p>', { maxChars: 8 })).toEqual(['甲乙丙丁。', '戊己庚辛壬癸'])
    expect(texts('<p>alpha beta gamma</p>', { maxChars: 12 })).toEqual(['alpha beta', 'gamma'])
    expect(texts('<p>abcdefghij</p>', { maxChars: 4 })).toEqual(['abcd', 'efgh', 'ij'])
    expect(texts('<p>😀😀😀</p>', { maxChars: 3 })).toEqual(['😀', '😀', '😀'])
    expect(texts('<p>😀😀</p>', { maxChars: 1 })).toEqual(['😀', '😀'])
  })

  it('splits a long sentence after a comma rather than a word, in any script', () => {
    const cut = (text: string, maxChars: number) => texts(`<p>${text}</p>`, { maxChars })
    expect(cut('the road went on, over the hill and down', 25)).toEqual(['the road went on,', 'over the hill and down'])
    expect(cut('he paused; the road went on. She did, then not', 34)).toEqual(['he paused; the road went on.', 'She did, then not'])
    expect(cut('山路走過了山頭，沒有人說起那裡的事情大家', 14)).toEqual(['山路走過了山頭，', '沒有人說起那裡的事情大家'])
    expect(cut('वह घर गया। फिर वह वापस आया और', 18)).toEqual(['वह घर गया।', 'फिर वह वापस आया और'])
    expect(cut('She went home again. There Mr. Smith waited', 32)).toEqual(['She went home again.', 'There Mr. Smith waited'])
    expect(cut('She read a book in bed. It was J. Verne, p. 12', 30)).toEqual(['She read a book in bed.', 'It was J. Verne, p. 12'])
    expect(cut('She went home again. It was approx. ten', 32)).toEqual(['She went home again.', 'It was approx. ten'])
    expect(cut('他站在門口說：「走吧。」然後他們就離開了', 11)).toEqual(['他站在門口說：', '「走吧。」然後他們就離', '開了'])
    expect(cut('他站在門口說：「走吧。」然後他們就離開了', 13)).toEqual(['他站在門口說：「走吧。」', '然後他們就離開了'])
    // these do end one
    expect(cut('She looked at him and said no. Then she walked away', 38)).toEqual(['She looked at him and said no.', 'Then she walked away'])
    expect(cut('He said, at last, that it was I. Then the door', 38)).toEqual(['He said, at last, that it was I.', 'Then the door'])
    expect(cut('She said: “He said, ‘Go, now.’” Then he went on', 36)).toEqual(['She said: “He said, ‘Go, now.’”', 'Then he went on'])
    // not after one in the first half: the pieces would get too short
    expect(cut('so, the road went on over the hill', 25)).toEqual(['so, the road went on over', 'the hill'])
  })

  it('never exceeds maxChars, and loses nothing', () => {
    const body = `<h1>T</h1><p>${words(500)}</p><p>short</p><pre>  a\n    b</pre><p>${'x'.repeat(777)}</p>`
    const whole = book(body).chapters()[0].text.replace(/\s+/g, '')
    for (const mode of ['size', 'paragraph'] as const) {
      for (const maxChars of [2, 7, 50, 333, 5000]) {
        const chunks = texts(body, { mode, maxChars })
        expect(Math.max(...chunks.map((t) => t.length))).toBeLessThanOrEqual(maxChars)
        expect(chunks.join('').replace(/\s+/g, '')).toBe(whole)
        expect(chunks).not.toContain('')
      }
    }
    expect(texts(body)).toContain('  a\n    b')
  })

  it('points at its blocks, in chapter coordinates', () => {
    const b = book(`<p>one</p><p><a id="gap"></a></p><p id="t">two</p><p>${words(40)}</p><p id="end"><img src="x.png"/></p>`)
    const chunks = b.chunks({ mode: 'paragraph', maxChars: 60, text: { imagePlaceholder: '' } })
    expect(chunks[1]).toMatchObject({ index: 1, text: 'two', href: 'OEBPS/chapter1.xhtml', anchors: ['gap', 't'] })
    expect(blocksToText(b.blocksInRange(chunks[1].start, chunks[1].end))).toBe('two')
    const long = chunks.slice(2)
    expect(long.length).toBeGreaterThan(1)
    expect(new Set(long.map((c) => c.start.blockIndex))).toEqual(new Set([3]))
    expect(chunks.at(-1)).toMatchObject({ end: { spineIndex: 1, blockIndex: 0 } })
    expect(chunks.at(-1)!.anchors).toContain('end')
  })

  it('limits size mode to 4000 characters by default, and paragraph mode not at all', () => {
    const body = `<p>${words(2000)}</p>`
    expect(words(2000).length).toBeGreaterThan(8000)
    const sizes = texts(body, { mode: 'size' }).map((t) => t.length)
    expect(sizes.length).toBeGreaterThan(2)
    expect(Math.max(...sizes)).toBeLessThanOrEqual(4000)
    expect(Math.max(...sizes)).toBeGreaterThan(3900)
    expect(texts(body)).toEqual([words(2000)])
  })

  it('lists each id once, in the chunk that holds it', () => {
    const b = book('<p id="a">one</p><p id="b">two</p><p id="c"></p>')
    expect(b.chunks().map((c) => c.anchors)).toEqual([['a'], ['b', 'c']])
    expect(b.chunks({ mode: 'size' }).map((c) => c.anchors)).toEqual([['a', 'b', 'c']])
    expect(book('<p id="only"></p>').chunks()).toEqual([])
  })

  it('indexAt finds the chunk of a link or a chapter', () => {
    const b = book('<h1 id="a">A</h1><p>one</p><h1 id="b">B</h1><p>two</p>')
    const chunks = b.chunks({ mode: 'size', maxChars: 6 })
    expect(chunks.map((c) => c.text)).toEqual(['A\n\none', 'B\n\ntwo'])
    expect(indexAt(chunks, b.resolveAnchor('#a')!)).toBe(0)
    expect(indexAt(chunks, b.resolveAnchor('OEBPS/chapter1.xhtml#b')!)).toBe(1)
    expect(indexAt(chunks, { spineIndex: 0, blockIndex: 3 })).toBe(1)
    expect(indexAt(chunks, { spineIndex: 9, blockIndex: 0 })).toBe(1)
    expect(indexAt([], { spineIndex: 0, blockIndex: 0 })).toBe(-1)
    const split = book(`<p>${words(40)}</p>`).chunks({ maxChars: 20 })
    expect(indexAt(split, { spineIndex: 0, blockIndex: 0 })).toBe(0)
  })

  it('starts where its text does, not at the empty line above, which may be in the chapter before', () => {
    const made = book('<p>&#160;</p><h2 id="two">Two</h2><p>x</p><p id="gap"></p><p>y</p>')
    const starts = (options?: ChunkingOptions) => made.chunks(options).map(({ start, end, anchors }) => [start.blockIndex, end.blockIndex, anchors])
    expect(starts()).toEqual([[1, 2, ['two']], [2, 3, []], [4, 0, ['gap']]])
    expect(starts({ mode: 'size' })).toEqual([[1, 0, ['two', 'gap']]])
    // a link to the empty line still leads to the text below it
    expect(indexAt(made.chunks(), made.resolveAnchor('#gap')!)).toBe(2)
    expect(starts({ maxChars: 1 }).slice(0, 3)).toEqual([[1, 2, ['two']], [1, 2, ['two']], [1, 2, ['two']]])
  })

  it('ids differ between books, options, and repeated paragraphs, and are repeatable', () => {
    const body = '<p>same</p><p>same</p><p>other words here</p>'
    const all = [
      ...book(body, 'One').chunks(),
      ...book(body, 'Two').chunks(),
      ...book(body, 'One').chunks({ mode: 'size', maxChars: 11 }),
      ...book(body, 'One').chunks({ maxChars: 5 }).slice(2),
    ]
    expect(new Set(all.map((c) => c.id)).size).toBe(all.length)
    expect(book(body, 'One').chunks()).toEqual(all.slice(0, 3))
    const written = (text: string) => parse(writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'A', content: { text } }] }))
    expect(written('Contents\n\none').chunks()[0].id).not.toBe(written('Contents\n\ntwo').chunks()[0].id)
  })

  it.each([0, -1, Number.NaN])('refuses maxChars %s', (maxChars) => {
    expect(() => texts('<p>x</p>', { maxChars })).toThrow(expect.objectContaining({ code: 'invalid_input' }))
  })
})
