// Titles that only the empty lines around them show, in any language.
import { describe, expect, it } from 'vitest'
import { findChapters, textToSpec } from '../src/read/text'

const SENTENCE = 'The road went on over the hill and nobody spoke of what had happened there.'
/** Paragraphs of about `length` characters. */
const prose = (length: number) => Array.from({ length: Math.ceil(length / 240) }, () => `${SENTENCE}\n${SENTENCE}\n${SENTENCE}`).join('\n\n')
const book = (titles: string[], above = 4, below = 1, length = 4000) => titles.map((t) => '\n'.repeat(above + 1) + t + '\n'.repeat(below + 1) + prose(length)).join('')
const cut = (text: string) => textToSpec(text, { metadata: { title: 'T' } }).chapters.map((c) => c.title)
const NAMES = ['The House by the River', 'An old friend', 'Night', 'What the Miller Said', 'Morning']

describe('titles between empty lines', () => {
  it.each([3, 4, 5, 9])('are found below gaps of %d lines', (gap) => {
    expect(cut(prose(500) + book(NAMES, gap))).toEqual(['T', ...NAMES])
    expect(findChapters(prose(500) + book(NAMES, gap)).filter((c) => c.include).map((c) => c.rule)).toEqual(NAMES.map(() => 'spacing'))
  })

  it('are found in any language, on up to three lines', () => {
    const names = ['Budapesten', 'Ő és én', 'Το σπίτι στο ποτάμι', 'Старый друг', '老朋友', 'The House\nby the River']
    expect(cut(prose(500) + book(names))).toEqual(['T', ...names.map((n) => n.replace('\n', ' '))])
  })

  it('are chapters rather than sections, where gaps differ', () => {
    const text = prose(500) + NAMES.map((n) => book([n], 5, 1, 1500) + book(['Part of it', 'More of it'], 3, 1, 1500)).join('')
    expect(cut(text)).toEqual(['T', ...NAMES])
  })

  it('join chapters that have the same look, and fill large holes', () => {
    const mixed = ['CHAPTER I', 'CHAPTER II', 'CHAPTER III', 'The Letter', 'CHAPTER IV']
    expect(cut(prose(500) + book(mixed))).toEqual(['T', ...mixed])
    const holes = ['PREFACE', 'INTRODUCTION', ...Array.from({ length: 12 }, (_, i) => `Of the ${i + 1}th day`), 'Conclusion']
    expect(cut(prose(500) + book(holes)).slice(1)).toEqual(holes)
  })

  it('leave a book alone that is cut well', () => {
    const chapters = Array.from({ length: 6 }, (_, i) => `Chapter ${i + 1}`)
    const plain = chapters.map((c) => `${c}\n\n${prose(4000)}`).join('\n\n')
    expect(cut(plain)).toEqual(chapters)
    // letters with a date, and sections below smaller gaps
    expect(cut(book(chapters.flatMap((c) => [c, 'August 13th, 1799'])).trim())).toEqual(chapters)
    expect(cut(chapters.map((c) => book([c], 5) + book(['A section'], 3)).join('').trim())).toEqual(chapters)
  })

  it.each<[string, string]>([
    ['paragraphs far apart', Array.from({ length: 30 }, () => prose(700).replace(/\n\n/g, '\n\n\n')).join('\n\n\n\n')],
    ['short lines far apart', Array.from({ length: 60 }, (_, i) => `He said nothing ${i}.`).join('\n\n\n\n')],
    ['scene breaks', Array.from({ length: 8 }, () => prose(3000)).join('\n\n\n\n* * *\n\n\n\n')],
    ['pictures', Array.from({ length: 8 }, (_, i) => prose(3000) + `\n\n\n\n[Illustration: No. ${i}]`).join('\n\n\n\n')],
    ['one or two gaps', prose(500) + book(NAMES.slice(0, 2))],
  ])('are not seen in %s', (_, text) => {
    expect(cut(text)).toHaveLength(1)
  })

  it('leave out dedications, contents, and what follows the end', () => {
    const text = '\n\n\n\nTo my mother\n\n\n\n\nContents\n\n' + 'The House 1\n'.repeat(30) + book(NAMES) + '\n\n\n\n\nTHE END' + book(['Other books by the author', 'New novels'], 4, 1, 900)
    expect(cut(text).filter((t) => t !== 'T')).toEqual(NAMES)
  })

  it('may all end like sentences, or be the first line of the file', () => {
    const names = NAMES.map((n) => `${n}.`)
    expect(cut(prose(500) + book(names))).toEqual(['T', ...names])
    expect(cut(book(NAMES))).toEqual(NAMES)
    expect(cut(book(NAMES).trim())).toEqual(NAMES)
  })

  // each of these made chapters in an earlier version
  const chapters = Array.from({ length: 8 }, (_, i) => `Chapter ${i + 1}`)
  const between = (line: (i: number) => string) => chapters.map((c, i) => book([c, line(i)], 4, 1, 1500)).join('').trim()
  it.each<[string, (i: number) => string]>([
    ['a short paragraph', () => 'She never came back.'],
    ['a line of dialogue', (i) => `“No, not ${['now', 'here', 'you', 'again'][i % 4]}!”`],
    ['a note that repeats', () => "Author's Note"],
    ['two lines of a paragraph', () => 'She never came back to the house, and nobody\nasked where she had gone.'],
    ['a line of a Chinese story', () => '“你來了。”他說。'],
    ['a date', (i) => `August ${i + 13}th, 17—.`],
  ])('are not seen in %s below a wide gap', (_, line) => {
    expect(cut(between(line))).toEqual(chapters)
  })

  it('are not seen in one short sentence, in any script', () => {
    for (const line of ['She left.', '她走了。', 'Она ушла.']) {
      expect(cut(chapters.map((c, i) => book(i === 3 ? [c, line] : [c])).join('').trim())).toEqual(chapters)
    }
  })

  it.each([
    'She never came back', 'Silence fell at last', 'Three days later', '"Not now"', '“No”', '»Nein«', '— Pas maintenant', '「いいえ」', '彼女は帰ってこなかった',
    '그녀는 돌아오지 않았다', '她再也沒有回來', 'NO!', 'A/N: thanks for reading', '(To be continued)', 'Next Chapter', 'Previous | Next', 'Dear Tom', '4 June', 'Written by Jane Smith',
  ])('do not add a lone line to a book that is cut well: %s', (line) => {
    for (const at of [2, 5]) expect(cut(chapters.map((c, i) => book(i === at || (line.startsWith('Written') && i === 0) ? [c, line] : [c])).join('').trim()).filter((t) => !t.startsWith('Written'))).toEqual(chapters)
  })

  it('add a lone title that looks like one', () => {
    for (const line of ['The Letter', "XXVII The Jolly-boat's Last Trip", 'EPILOGUE OF SORTS', 'What the Miller Said']) {
      expect(cut(chapters.map((c, i) => book(i === 3 ? [c, line] : [c])).join('').trim())).toEqual([...chapters.slice(0, 4), line, ...chapters.slice(4)])
    }
  })

  it('are not seen in poems, double-spaced text, or Chinese paragraphs', () => {
    const stanza = 'The snow comes down,\nthe road is white,\nand no one walks.'
    expect(cut(Array.from({ length: 30 }, () => `${stanza}\n\n${stanza}\n\n${stanza}\n\n${stanza}`).join('\n\n\n\n'))).toHaveLength(1)
    const typed = Array.from({ length: 30 }, () => ['The road went on over the hill and nobody spoke of what', 'had happened there, for the night was long and cold, and', 'the old house by the river stood dark and empty again.'].join('\n\n').concat('\n\n').repeat(3)).join('\n\n\n')
    expect(cut(typed)).toHaveLength(1)
    const chinese = Array.from({ length: 30 }, () => '道路翻過山丘，沒有人說起那裡發生的事情，夜晚漫長而寒冷，河邊的老房子又黑又空，' + '再也沒有人回來。'.repeat(2)).join('\n\n\n\n')
    expect(cut(chinese)).toHaveLength(1)
  })

  it('stop at the license of Project Gutenberg, and go on after the end of one tale', () => {
    const licensed = `${book(chapters).trim()}\n\n\n\n*** END OF THE PROJECT GUTENBERG EBOOK T ***${book(['Updated editions will replace the previous one', 'Full license'], 3, 1, 2000)}`
    expect(cut(licensed)).toEqual(chapters)
    const tales = [...NAMES, 'By the River', 'Contents of a Drawer', 'The Endless Road', 'Page Boys', 'Fin', 'After', 'Later']
    expect(cut(prose(500) + book(tales))).toEqual(['T', ...tales])
  })

  it('stay fast, and do not fail, on a huge text', () => {
    const many = Array.from({ length: 130_000 }, (_, i) => `\n\n\n${i % 2 ? 'Chapter' : 'Tale'} ${i}\n\n${SENTENCE.repeat(3)}`).join('\n')
    const started = performance.now()
    expect(findChapters(many).length).toBeGreaterThan(60_000)
    expect(performance.now() - started).toBeLessThan(12_000)
  }, 30_000)

  it('do not cut within files that are chapters already, or against markup', () => {
    const parts = [1, 2, 3].map((n) => ({ name: `${n}.txt`, text: prose(500) + book(NAMES) }))
    expect(textToSpec(parts, { metadata: { title: 'T' } }).chapters).toHaveLength(3)
    const marked = ['# One', '# Two', '# Three']
    expect(cut(marked.map((m) => `${m}\n\n${prose(1000)}${book(['A line'], 4)}`).join('\n\n'))).toEqual(['One', 'Two', 'Three'])
  })

  it('go back and forth through the chapter list', () => {
    const text = prose(500) + book(NAMES)
    expect(textToSpec(text, { metadata: { title: 'T' }, chapters: findChapters(text) })).toEqual(textToSpec(text, { metadata: { title: 'T' } }))
  })
})
