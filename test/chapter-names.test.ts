// Numbered chapters and the names below their numbers; and titles that only the
// empty lines show, in books where lines in capitals or numerals say something else.
import { describe, expect, it } from 'vitest'
import { findChapters, textToBook } from '../src/read/text'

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
