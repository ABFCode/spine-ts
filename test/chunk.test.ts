import { describe, it, expect } from 'vitest'
import { parseXhtmlBlocks } from '../src/xhtml'
import { openBook } from '../src/api/openBook'
import type { PassageOptions } from '../src/api/passages'
import { blockToText, blocksToText } from '../src/chunk'
import { stableId } from '../src/util'
import { parse } from './engine'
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

describe('passages', () => {
  const book = (body: string, title = 'Book') =>
    parse(simpleEpub({ 'OEBPS/content.opf': simpleOpf(title), 'OEBPS/chapter1.xhtml': `<html><body>${body}</body></html>` }))
  const texts = (body: string, options?: PassageOptions) => openBook(simpleEpub({ 'OEBPS/chapter1.xhtml': `<html><body>${body}</body></html>` })).passages(options).map(({ text }) => text)
  const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ')

  it('hold whole blocks up to maxSize, counting the text between them', () => {
    const body = '<p>aaaa</p><p>bbbb</p><p>cccc</p>'
    expect(texts(body, { maxSize: 10 })).toEqual(['aaaa\n\nbbbb', 'cccc'])
    expect(texts(body, { maxSize: 9 })).toEqual(['aaaa', 'bbbb', 'cccc'])
    expect(texts(body)).toEqual(['aaaa', 'bbbb', 'cccc'])
  })

  it('counts characters, not bytes', () => {
    expect(texts('<p>一二三四</p><p>五六七八</p>', { maxSize: 10 })).toEqual(['一二三四\n\n五六七八'])
  })

  it('splits a long paragraph after a sentence, else a word, else a character', () => {
    expect(texts('<p>One two three. Four five six seven.</p>', { maxSize: 20 })).toEqual(['One two three.', 'Four five six seven.'])
    expect(texts('<p>He said “stop.” Then he ran away.</p>', { maxSize: 24 })).toEqual(['He said “stop.”', 'Then he ran away.'])
    expect(texts('<p>甲乙丙丁。戊己庚辛壬癸</p>', { maxSize: 8 })).toEqual(['甲乙丙丁。', '戊己庚辛壬癸'])
    expect(texts('<p>alpha beta gamma</p>', { maxSize: 12 })).toEqual(['alpha beta', 'gamma'])
    expect(texts('<p>abcdefghij</p>', { maxSize: 4 })).toEqual(['abcd', 'efgh', 'ij'])
    expect(texts('<p>😀😀😀</p>', { maxSize: 3 })).toEqual(['😀', '😀', '😀'])
    expect(() => texts('<p>😀😀</p>', { maxSize: 1 })).toThrow('one letter')
  })

  it('splits a long sentence after a comma rather than a word, in any script', () => {
    const cut = (text: string, maxSize: number) => texts(`<p>${text}</p>`, { maxSize })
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

  it('never are larger than asked, and lose nothing', () => {
    const body = `<h1>T</h1><p>${words(500)}</p><p>short</p><pre>  a\n    b</pre><p>${'x'.repeat(777)}</p>`
    const whole = book(body).chapters()[0].text.replace(/\s+/g, '')
    for (const maxSize of [2, 7, 50, 333, 5000]) {
      const passages = texts(body, { maxSize })
      expect(Math.max(...passages.map((t) => t.length))).toBeLessThanOrEqual(maxSize)
      expect(passages.join('').replace(/\s+/g, '')).toBe(whole)
      expect(passages).not.toContain('')
    }
    expect(texts(body)).toContain('  a\n    b')
  })
})
