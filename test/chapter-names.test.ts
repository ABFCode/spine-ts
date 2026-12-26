// Numbered chapters and the names below their numbers; and titles that only the
// empty lines show, in books where lines in capitals or numerals say something else.
import { describe, expect, it } from 'vitest'
import { findChapters, textToBook, textToSpec } from '../src/read/text'

const PROSE = `${'The road went on over the hill, and nobody spoke of what had happened there. '.repeat(12)}\n\n${'They walked until it was dark. '.repeat(20)}`
const NAMES = ['The Mill', 'A Letter', 'Two Roads', 'The Bridge', 'Home Again', 'The Last Boat']
const titles = (text: string) => findChapters(text).filter(({ include }) => include).map(({ title }) => title)
/** Each piece with so many empty lines above it. */
const page = (...pieces: [gap: number, text: string][]) => pieces.map(([gap, text]) => '\n'.repeat(gap + 1) + text).join('')
const chapters = (number: (i: number) => string, name: (i: number) => string, below = 1) =>
  page(...NAMES.flatMap((_, i): [number, string][] => [[4, number(i)], [1, name(i)], [below, PROSE]]))
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI']

describe('the names of numbered chapters', () => {
  it('are part of the title', () => {
    expect(titles(chapters((i) => `CHAPTER ${i + 1}`, (i) => NAMES[i]))).toEqual(NAMES.map((name, i) => `CHAPTER ${i + 1}: ${name}`))
    expect(titles(chapters((i) => `${ROMAN[i]}.`, (i) => NAMES[i]))).toEqual(NAMES.map((name, i) => `${ROMAN[i]}. ${name}`))
    expect(titles(chapters((i) => `第${'一二三四五六'[i]}章`, (i) => `${'山水风雨花鸟'[i]}之路`))).toEqual([...'山水风雨花鸟'].map((c, i) => `第${'一二三四五六'[i]}章 ${c}之路`))
  })

  it('stand once in the book, as its heading', () => {
    const [first] = textToBook(chapters((i) => `CHAPTER ${i + 1}`, (i) => NAMES[i])).chapters()
    expect(first.text).toMatch(/^CHAPTER 1: The Mill\n\nThe road/)
    expect(first.text.match(/The Mill/g)).toHaveLength(1)
  })

  it('may end with a period where they stand apart, with a date below them', () => {
    expect(titles(chapters((i) => `${ROMAN[i]}.`, (i) => `${NAMES[i]}.`, 2))[1]).toBe('II. A Letter.')
    expect(titles(chapters((i) => `${ROMAN[i]}.`, (i) => `${NAMES[i]}.\n\n(May ${i + 1} to May ${i + 9}.)`, 2))[1]).toBe('II. A Letter. (May 2 to May 10.)')
    // between paragraphs it is one of them
    expect(titles(chapters((i) => `${ROMAN[i]}.`, (i) => `${NAMES[i]} was near.`))[1]).toBe('II.')
  })

  it('are left out if few chapters have one, or all the same, or it is all of the text', () => {
    expect(titles(chapters((i) => `CHAPTER ${i + 1}`, (i) => (i < 2 ? NAMES[i] : 'So it began, and so it went on for long.')))[0]).toBe('CHAPTER 1')
    expect(titles(chapters((i) => `CHAPTER ${i + 1}`, () => 'The Hill Road'))[0]).toBe('CHAPTER 1')
    expect(titles(page(...NAMES.flatMap((name, i): [number, string][] => [[1, `Chapter ${i + 1}`], [1, name]])))[0]).toBe('Chapter 1')
  })

  it('that end with page numbers are those of a contents page', () => {
    const list = page([1, 'A Book'], ...NAMES.flatMap((name, i): [number, string][] => [[2, `CHAPTER ${ROMAN[i]}`], [1, i ? `${name} ${i * 20 + 5}` : 'PAGE'], [1, `What happens in it, told in a line or two, ${'and more '.repeat(8)}`]]))
    const found = findChapters(list + chapters((i) => `CHAPTER ${ROMAN[i]}`, (i) => NAMES[i])).filter(({ include }) => include)
    expect(found.map(({ title }) => title)).toEqual(NAMES.map((name, i) => `CHAPTER ${ROMAN[i]}: ${name}`))
    expect(found[0].line).toBeGreaterThan(list.split('\n').length - 2)
  })

  it('knows the German numbers after nineteen', () => {
    const numbers = ['Neunzehntes', 'Zwanzigstes', 'Einundzwanzigstes', 'Dreißigstes']
    expect(titles(page(...numbers.flatMap((n): [number, string][] => [[1, `${n} Kapitel`], [1, PROSE]])))).toEqual(numbers.map((n) => `${n} Kapitel`))
  })
})

describe('titles between empty lines', () => {
  it('count for more than lines in capitals', () => {
    const shouts = ['THE HILL PRESS', 'ALL RIGHTS KEPT', 'PRINTED BY HAND']
    const text = NAMES.flatMap((name, i): [number, string][] => [[4, name], [2, PROSE], ...(i % 2 ? [[1, shouts[i >> 1]], [1, PROSE]] as [number, string][] : [])])
    expect(titles(page(...text))).toEqual(NAMES)
  })

  it('name the stories whose parts are counted from I in each', () => {
    const stories = NAMES.slice(0, 5).flatMap((name, i): [number, string][] => [[5, name], ...(i % 2 ? [[2, PROSE] as [number, string]] : ROMAN.slice(0, 3).flatMap((n): [number, string][] => [[2, n], [1, PROSE]]))])
    expect(titles(page(...stories))).toEqual(NAMES.slice(0, 5).flatMap((name, i) => (i % 2 ? [name] : [name, 'I', 'II', 'III'])))
  })

  it('have no marks for bold and italics', () => {
    expect(titles(page(...NAMES.flatMap((name): [number, string][] => [[4, `=${name}=`], [2, PROSE]])))).toEqual(NAMES)
  })
})

describe('what a review found', () => {
  const six = (name: (i: number) => string, gap = 1) => chapters((i) => `CHAPTER ${ROMAN[i]}`, name, gap)

  it('keeps chapters whose names end in a number', () => {
    for (const name of [(i: number) => `Day ${i + 1}`, (i: number) => `The Campaign of ${1861 + i}`, (i: number) => ['The Mill', 'Room 12', 'Apollo 13', 'Catch 22', 'The Bridge', 'Home'][i]]) {
      expect(titles(six(name))).toEqual(NAMES.map((_, i) => `CHAPTER ${ROMAN[i]}: ${name(i)}`))
    }
  })

  it('leaves the first sentence in the text, also where two empty lines are usual', () => {
    const first = ['Lin Fan opened his eyes.', 'The bell rang three times.', 'It was raining again.', 'Three days passed.', 'He was dead. That was certain.', 'Morning.']
    const text = first.flatMap((line, i) => [`Chapter ${i + 1}`, line, PROSE.replace(/\n+/g, '\n\n\n')]).join('\n\n\n')
    expect(titles(text)).toEqual(first.map((_, i) => `Chapter ${i + 1}`))
  })

  it('keeps the parts in capitals above the titles that the gaps show', () => {
    const tales = [...NAMES, 'Winter', 'The Ford', 'An Ending']
    const parts = ['FAIRY TALES', 'ANIMAL TALES', 'MERRY TALES']
    const text = page([0, 'A Book of Tales'], ...parts.flatMap((part, p): [number, string][] => [[4, part], ...tales.slice(p * 3, p * 3 + 3).flatMap((tale): [number, string][] => [[2, tale], [1, `${PROSE}\n\n${PROSE}`]])]))
    expect(titles(text)).toEqual(expect.arrayContaining([...tales, 'ANIMAL TALES', 'MERRY TALES']))
    for (const { text: own } of textToBook(text).chapters()) expect(own).not.toMatch(/dark\.\n\n[A-Z ]+$/)
  })

  it('knows a number of several words, and one with a name behind it', () => {
    const numbers = ['Eighteen', 'Nineteen', 'Twenty', 'Twenty-One', 'Twenty-Two', 'Twenty-Three']
    expect(titles(chapters((i) => `Chapter ${numbers[i]}`, (i) => NAMES[i]))).toEqual(NAMES.map((name, i) => `Chapter ${numbers[i]}: ${name}`))
    expect(titles(chapters((i) => `Chapter ${i + 1} Home`, (i) => NAMES[i]))[0]).toBe('Chapter 1 Home')
  })

  it('decides once for all files of a book', () => {
    const part = (from: number, to: number) => page(...NAMES.slice(from, to).flatMap((name, k): [number, string][] => [[3, `CHAPTER ${ROMAN[from + k]}`], [1, name], [1, PROSE]]))
    const files = [[0, 2], [2, 4], [4, 6]].map(([from, to], i) => ({ name: `${i}.txt`, text: part(from, to) }))
    expect(findChapters(files).filter(({ include }) => include).map(({ title }) => title)).toEqual(NAMES.map((name, i) => `CHAPTER ${ROMAN[i]}: ${name}`))
  })

  it('takes marks off whole, or not at all', () => {
    const marked = (mark: (name: string) => string) => titles(page(...NAMES.flatMap((name): [number, string][] => [[4, mark(name)], [2, PROSE]])))
    for (const mark of [(n: string) => `**${n}**`, (n: string) => `__${n}__`, (n: string) => `=== ${n} ===`, (n: string) => `${n} =====`]) expect(marked(mark)).toEqual(NAMES)
    expect(marked((n) => `_${n}_ and _After_`)[0]).toBe('_The Mill_ and _After_')
  })

  it.each([
    ['a note', (i: number) => `A/N: thanks for ${i} reviews, enjoy`],
    ['who wrote it', (i: number) => `By ${['Jane', 'Ann', 'Bo', 'Cy', 'Dee', 'Eve'][i]} A. Smith`],
    ['a saying', (i: number) => `A wise man once said nothing at all ${'abcdef'[i]}\n--Old Proverb`],
    ['verses', (i: number) => `The sun went down upon the hill ${'abcdef'[i]}\nAnd all the world was very still`],
    ['a formula', (i: number) => `T = 0.${i}625 + 1.2 x 3.5 = 12.09`],
    ['a picture', (i: number) => `[Illustration: The mill ${i}]`],
  ])('takes no name from %s', (_, name) => {
    expect(titles(six(name))).toEqual(ROMAN.map((n) => `CHAPTER ${n}`))
  })

  it('leaves titles alone that the author marked', () => {
    expect(titles(NAMES.map((name, i) => `# *${i + 1}*\n\n${name}\n\n${PROSE}`).join('\n\n'))[0]).toBe('*1*')
  })

  it('gives the same book from the list as without it', () => {
    const text = six((i) => NAMES[i])
    const list = findChapters(text)
    expect(list[0]).toMatchObject({ title: 'CHAPTER I: The Mill', lines: 3 })
    expect(textToSpec(text, { chapters: list })).toEqual(textToSpec(text))
  })
})

describe('what a second review found', () => {
  const named = (names: string[], prose = PROSE) => page(...names.flatMap((name, i): [number, string][] => [[4, `CHAPTER ${ROMAN[i]}`], [1, name], [2, prose]]))
  const bare = ROMAN.map((n) => `CHAPTER ${n}`)
  const with_ = (names: string[]) => names.map((name, i) => `CHAPTER ${ROMAN[i]}: ${name}`)

  it('leaves the lines that hide a name', () => {
    const titled = ['TO ----', 'STANZAS TO ***', 'LETTER TO MR. B----', 'WHAT THE---', 'SIGNED ____']
    expect(titles(page(...titled.flatMap((title): [number, string][] => [[4, title], [2, PROSE]])))).toEqual(titled)
  })

  const SUMMARY = "Of the mill, 1; its wheel, 2; the river in flood, 3; the miller's child, 4;\n"
  const contents = (long: number[], gap = '      ') => NAMES.map((name, i) => `CHAPTER ${ROMAN[i]}\n\n${name}${gap}${1 + i * 23}\n\n${SUMMARY.repeat(long.includes(i) ? 30 : 5)}`).join('\n\n\n')

  it('knows a contents page by its column of pages, or by names that come again, however much it says', () => {
    for (const long of [[], [1], [1, 3], [0, 1, 2, 3, 4, 5]]) {
      for (const gap of ['      ', ' ', ' . . . ']) expect([long, gap, titles(`THE BOOK\n\n\n${contents(long, gap)}\n\n\n\n${named(NAMES)}`)]).toEqual([long, gap, with_(NAMES)])
    }
  })

  it('knows its entries in capitals, and the head of its column', () => {
    const caps = NAMES.map((name) => name.toUpperCase())
    const list = `PAGE\n\n${caps.map((name, i) => `${name} ${i * 20 + 3}\n\n${SUMMARY.repeat(4)}`).join('\n\n')}`
    expect(titles(`${list}\n\n\n${page(...caps.flatMap((name): [number, string][] => [[2, name], [1, PROSE]]))}`)).toEqual(caps)
  })

  it('keeps short chapters whose names end in years', () => {
    const years = ['Childhood, 1850', 'School Days, 1856', 'The War, 1861', 'Peace, 1865', 'Old Age, 1890', 'The End of It, 1899']
    for (const prose of [PROSE, PROSE.slice(0, 700)]) expect(titles(named(years, prose))).toEqual(with_(years))
  })

  it('takes names that begin like a note or a byline', () => {
    for (const names of [['THE MILL', 'BY THE RIVER', 'THE STORM', 'BY COURIER POST', 'HOME AGAIN', 'BY AND BY'], ['Next Morning', 'Dear Old Home', 'Yours Truly', 'Previous Engagements', 'Thanks for Nothing', 'The Storm']]) {
      expect(titles(named(names))).toEqual(with_(names))
    }
  })

  it('takes marks off that stand around number and name, or before a period', () => {
    const text = page(...NAMES.flatMap((name, i): [number, string][] => [[4, `=${ROMAN[i]}.`], [1, `${name}=`], [2, PROSE]]))
    expect(titles(text)).toEqual(NAMES.map((name, i) => `${ROMAN[i]}. ${name}`))
    expect(titles(named(NAMES.map((name) => `=${name}=.`)))).toEqual(with_(NAMES.map((name) => `${name}.`)))
  })

  it('takes names with a period where most have one, and not a first sentence', () => {
    const dotted = (name: (i: number) => string) => titles(page(...NAMES.flatMap((_, i): [number, string][] => [[1, bare[i]], [1, name(i)], [1, PROSE]])))
    expect(dotted((i) => `${NAMES[i]}.`)).toEqual(with_(NAMES.map((name) => `${name}.`)))
    expect(dotted((i) => (i === 2 ? 'London.' : NAMES[i]))[2]).toBe('CHAPTER III')
    expect(dotted((i) => `He came back on day ${'abcdef'[i]}.`)).toEqual(bare)
  })

  it.each([
    ['verses and their poet', (i: number) => `The way was long, the wind was cold,\nThe minstrel was infirm and ${'abcdef'[i]}.\n        _Scott._`],
    ['a line that introduces something', (i: number) => `In Press ${'abcdef'[i]}:`],
    ['a long paragraph', (i: number) => `${'abcdef'[i]} walked on and on over the hill `.repeat(200)],
  ])('takes no name from %s', (_, name) => {
    expect(titles(named(ROMAN.map((__, i) => name(i))))).toEqual(bare)
  })

  it('names none if fewer than seven in ten have one', () => {
    const ten = Array.from({ length: 10 }, (_, i) => i)
    const text = (count: number) => page(...ten.flatMap((i): [number, string][] => [[4, `Chapter ${i + 1}`], [1, i < count ? `The House of ${'ABCDEFGHIJ'[i]}lan` : `it went on as it had before, ${i}, and nobody spoke of it at all for a long time.`], [1, PROSE]]))
    expect(titles(text(6))[0]).toBe('Chapter 1')
    expect(titles(text(8))[0]).toBe('Chapter 1: The House of Alan')
  })

  it('measures the gaps of each file by itself', () => {
    const wide = `${PROSE}\n\n\n${PROSE}`.replace(/\n\n+/g, '\n\n\n')
    const first = 'He opened his eyes.'
    const files = [named(NAMES.slice(0, 1)), page(...[1, 2, 3].flatMap((i): [number, string][] => [[2, `CHAPTER ${ROMAN[i]}`], [2, first.replace('eyes', `${'abcd'[i]} eyes`)], [2, wide]]))].map((text, i) => ({ name: `${i}.txt`, text }))
    expect(findChapters(files).filter(({ include }) => include).map(({ title }) => title).slice(1)).toEqual(bare.slice(1, 4))
  })

  it('leaves the chapters of a caller\'s own rule as they are', () => {
    const text = NAMES.map((name, i) => `=== ${i + 1} ===\n\n${name}\n\n${PROSE}`).join('\n\n')
    expect(findChapters(text, { rules: [{ name: 'mine', match: /^===/ }] }).filter(({ include }) => include).map(({ title }) => title)[0]).toBe('=== 1 ===')
  })

  it('leaves the front of the book out of the parts in capitals', () => {
    const shouts: [number, string][] = [[4, 'PRINTED BY HAND'], [4, 'CONTENTS']]
    const text = page([0, 'THE HILL PRESS'], ...shouts, ...NAMES.flatMap((name, i): [number, string][] => [...(i === 3 ? [[4, 'PART THE SECOND'], [4, 'INDEX']] as [number, string][] : []), [4, name], [2, PROSE]]))
    expect(titles(text)).toEqual([...NAMES.slice(0, 3), 'PART THE SECOND', ...NAMES.slice(3)])
  })
})
