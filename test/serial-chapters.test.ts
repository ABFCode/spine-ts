// Titles of serial fiction, whose number can stand anywhere in the line.
import { describe, it, expect } from 'vitest'
import { findChapters, textToSpec } from '../src/read/text'

const PROSE = 'The road went on over the hill and nobody spoke of what had happened there. '
const body = (length = 900) => PROSE.repeat(Math.ceil(length / PROSE.length))
const range = (n: number, from = 1) => Array.from({ length: n }, (_, i) => i + from)
const book = (n: number, title: (i: number) => string, length?: number) => range(n).map((i) => `${title(i)}\n\n${body(length)}`).join('\n\n')
const found = (text: string) => findChapters(text).filter((c) => c.include).map((c) => c.title)
const chapters = (text: string) => textToSpec(text, { metadata: { title: 'T' } }).chapters.map((c) => c.title)

describe('chapters of serials', () => {
  it.each<[string, (i: number) => string]>([
    ['Korean, with a counter', (i) => `달빛 여관-${i}화(${i}/684)`],
    ['Korean, number in brackets', (i) => `달빛 여관 (${i})화`],
    ['Korean 회', (i) => `달빛 여관 ${i}회`],
    ['Japanese', (i) => `月の宿 第${i}話`],
    ['English after the book name', (i) => `Moon Inn - Chapter ${i} (${i}/684)`],
    ['English episodes', (i) => `Moon Inn: Episode ${i}`],
    ['markdown bold', (i) => `**Chapter ${i}: The Guest**`],
    ['a volume before a Chinese number', (i) => `正文卷  第${['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'][i - 1]}章 客人`],
    ['a number and a name', (i) => `${i}：客人來了 (1/2)`],
  ])('finds %s', (_, title) => {
    expect(found(book(12, title))).toEqual(range(12).map((i) => title(i).replace(/\s+/g, ' ').replace(/^\*\*(.*)\*\*$/, '$1')))
  })

  it('names a chapter once when its first lines repeat the number', () => {
    const text = book(12, (i) => `달빛 여관-${i}화(${i}/684)\n${i}회\n손님\nChapter ${i - 1} - 손님`)
    expect(found(text)).toHaveLength(12)
    // and with one file per chapter
    const parts = range(12).map((i) => ({ name: `${i}.txt`, text: `달빛 여관 (${i})화\nChapter ${i - 1} - 손님\n\n${body()}` }))
    expect(textToSpec(parts, { metadata: { title: 'T' } }).chapters).toHaveLength(12)
  })

  it('joins different ways of writing the title', () => {
    const text = book(20, (i) => (i % 5 === 0 ? `Chapter ${i}: The Guest` : i % 3 ? `Moon Inn - Chapter ${i}` : `The Moon Inn. (${i}/684)`))
    expect(found(text)).toHaveLength(20)
  })

  it('does not take a contents list for the chapters', () => {
    const list = range(12).map((i) => `달빛 여관-${i}화`).join('\n')
    const text = `${list}\n\n${body(300)}\n\n${book(12, (i) => `달빛 여관-${i}화`)}`
    const all = findChapters(text).filter((c) => c.include)
    expect(all).toHaveLength(12)
    expect(all[0].line).toBeGreaterThan(12)
  })

  it('accepts missing chapters, a prologue, and volumes', () => {
    const some = [1, 2, 3, 5, 6, 9, 10, 11, 14, 15].map((i) => `달빛 여관-${i}화\n\n${body()}`).join('\n\n')
    expect(found(`Prologue\n\n${body()}\n\n${some}`)).toHaveLength(11)
  })

  it('is not misled by numbers in the story', () => {
    const talk = (i: number) => `${body(400)}\n\n"Have you read chapter ${(i * 7) % 40}?"\n\n그는 ${(i * 5) % 30}화를 보았다.\n\n1. bread\n2. milk\n3. salt\n4. eggs\n5. tea\n\n${body(400)}`
    const text = range(12).map((i) => `Moon Inn - Chapter ${i}\n\n${talk(i)}`).join('\n\n')
    expect(found(text)).toEqual(range(12).map((i) => `Moon Inn - Chapter ${i}`))
    expect(chapters(range(12).map(talk).join('\n\n'))).toHaveLength(1)
  })

  it('does not cut at numbered paragraphs', () => {
    expect(chapters(range(12).map((i) => `${i}. ${body(1500)}`).join('\n\n'))).toHaveLength(1)
    expect(chapters(range(12).map((i) => `${i}. Having kept a sharp eye on philosophers\nand having read between their lines, I say.\n\n${body()}`).join('\n\n'))).toHaveLength(1)
  })

  it('leaves books with ordinary headings as they were', () => {
    const text = `Moon Inn\n\n${book(12, (i) => `CHAPTER ${i}. The Guest`)}`
    expect(findChapters(text).filter((c) => c.include).every((c) => c.rule === 'chapter-word')).toBe(true)
  })

  const headed = (title: (i: number) => string, more: (i: number) => string) => range(12).map((i) => `${title(i)}\n\n${body(700)}\n\n${more(i)}\n\n${body(400)}`).join('\n\n')

  it('does not take a reference to a chapter for its title', () => {
    const word = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve']
    const mention = (i: number) => (i % 2 ? `the argument of chapter ${i} depends on this, and\nso does the rest.` : `as we saw in chapter ${i - 1}, nobody came and\nnobody left.`)
    for (const title of [(i: number) => `THE ${word[i - 1].toUpperCase()} GUESTS`, (i: number) => ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'][i - 1], (i: number) => `Chapter ${word[i - 1]}`, (i: number) => `${i}`]) {
      const text = range(12).map((i) => `${title(i)}\n\n${body(1600)}\n\n${mention(i)}\n\n${body(400)}`).join('\n\n')
      expect(found(text)).toEqual(range(12).map(title))
    }
  })

  it.each([
    ['Next: Chapter', (i: number) => `Next: Chapter ${i + 1}`],
    ['both ways', (i: number) => `<< Chapter ${i - 1} | Chapter ${i + 1} >>`],
    ['a note', (i: number) => `Author note: Chapter ${i + 1} comes on Friday.`],
  ])('does not cut at a footer: %s', (_, footer) => {
    for (const title of [(i: number) => `Chapter ${i}: The Guest`, (i: number) => `Moon Inn - Chapter ${i}`]) {
      const text = range(12).map((i) => `${title(i)}\n\n${body()}\n\n${footer(i)}`).join('\n\n')
      expect(found(text)).toEqual(range(12).map(title))
    }
  })

  it('does not cut at pages, times, verses, or a single mention', () => {
    const plain = (i: number) => `Chapter ${i}`
    expect(found(headed(plain, (i) => `(${i * 2}/24)`))).toHaveLength(12)
    expect(chapters(range(40).map((i) => `10:${10 + i} <ann> ${body(1200)}`).join('\n'))).toHaveLength(1)
    expect(chapters(range(12).map((i) => `${i}:1 ${body(1200)}`).join('\n'))).toHaveLength(1)
    const serial = (i: number) => `Moon Inn (${i}/684)`
    expect(found(headed(serial, (i) => (i === 12 ? 'He had seen episode 500 of the show by then.' : 'Yes.')))).toHaveLength(12)
    const gap = headed(serial, () => 'Yes.').replace('Moon Inn (7/684)', '"Did you ever finish chapter 7 of that book?" she asked.')
    expect(found(gap)).toHaveLength(11)
    expect(found(headed((i) => `Moon Inn - Chapter ${i}`, (i) => (i === 12 ? 'See you in chapter 40 some day!' : 'Yes.')))).toHaveLength(12)
  })

  it('follows volumes that start at 1 again, and keeps what comes after the last chapter', () => {
    const volume = (v: number) => `Volume ${v}\n\n${book(20, (i) => (v === 1 && i === 7 ? 'The Moon Inn, 7' : `Moon Inn - Chapter ${i}`))}`
    const all = found(`${volume(1)}\n\n${volume(2)}\n\nEpilogue\n\n${body()}`)
    expect(all).toHaveLength(2 + 19 + 20 + 1)
    expect(all.filter((t) => t === 'Moon Inn - Chapter 20')).toHaveLength(2)
    // a chapter that is one long line
    expect(found(`${book(12, (i) => `Moon Inn - Chapter ${i}`)}\n\nEpilogue\n\n${body()}`).at(-1)).toBe('Epilogue')
    expect(found(book(30, (i) => `Moon Inn - Chapter ${(i + 9).toFixed(0)}${i % 10 ? '' : '.5'}`))).toHaveLength(30)
  })

  it('leaves headings alone that a line in each chapter counts along with', () => {
    const word = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight']
    const each = (title: (i: number) => string, last: (i: number) => string) => range(8).map((i) => `${title(i)}\n\n${body(1600)}\n\n${last(i)}`).join('\n\n')
    expect(found(each((i) => `Chapter ${word[i - 1]}`, (i) => `Next: Chapter ${i + 1}`))).toEqual(word.map((w) => `Chapter ${w}`))
    expect(found(each((i) => `THE DOOR ${word[i - 1].toUpperCase()}`, (i) => `(end of episode ${i})`))).toEqual(word.map((w) => `THE DOOR ${w.toUpperCase()}`))
    expect(found(each((i) => `## The Door ${i}`, (i) => `Exercises for chapter ${i}`))).toEqual(range(8).map((i) => `The Door ${i}`))
    expect(found(each((i) => `My Novel - Chapter ${i}`, (i) => `Chapter ${i} End`))).toEqual(range(8).map((i) => `My Novel - Chapter ${i}`))
  })

  it('follows a second count in another shape', () => {
    expect(found(`${book(12, (i) => `Dragon Saga - Chapter ${i}`)}\n\n${book(10, (i) => `Phoenix Saga - Chapter ${i}`)}`)).toHaveLength(22)
    expect(found(`${book(12, (i) => `검의 길 ${i}화`)}\n\n${book(5, (i) => `검의 길 외전 ${i}화`)}`)).toHaveLength(17)
  })

  it('follows a last volume that has just begun', () => {
    const volume = (v: number, n: number) => book(n, (i) => `My Saga Vol ${v} - Chapter ${i}`)
    expect(found([volume(1, 6), volume(2, 6), volume(3, 2)].join('\n\n'))).toHaveLength(14)
  })

  it('has no chapters in a contents list at the front', () => {
    const list = range(8).map((i) => `Chapter ${i}: Thing ${i}`).join('\n')
    expect(found(`${list}\n\n${book(8, (i) => `**Chapter ${i}: Thing ${i}**`, 1600)}`)).toHaveLength(8)
  })

  it('stays fast on hostile text', () => {
    const start = performance.now()
    findChapters(range(150_000).map((i) => `x ${i % 9999}화 (${(i * 7) % 9999}/9999) chapter ${(i * 13) % 9999}`).join('\n'))
    findChapters(range(40_000).map((i) => `여관 ${i % 9999}화\n\n${PROSE.repeat(5)}\n\nChapter ${i}\n`).join('\n'))
    findChapters(`${'*'.repeat(130)}\n`.repeat(50_000))
    findChapters(`${book(6, (i) => `Moon Inn - Chapter ${i}`)}${'\n'.repeat(200_000)}${'Part 2\n'.repeat(20_000)}`)
    findChapters(range(60_000).map((i) => `s${i % 20_000} chapter ${i % 9999}`).join('\n'))
    expect(performance.now() - start).toBeLessThan(8000)
  }, 30_000)
})
