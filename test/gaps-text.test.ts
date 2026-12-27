// Promises of plain-text import and of finding chapters that no other test held:
// what counts as an empty line, a title, a list, a number, in many layouts and languages.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from '../src/index'
import { findChapters, textToBook, textToSpec, type TextIngestOptions, type TextInput } from '../src/read/text'
import { CONTAINER_XML, makeZip } from './helpers'

const LINES = 'The road went on over the hill, and nobody spoke of\nwhat had happened at the old mill in the winter, for\nthe miller had gone, and his house stood dark.'
/** Wrapped paragraphs of about `length` characters in all. */
const prose = (length: number, gap = 1) => Array.from({ length: Math.ceil(length / LINES.length) }, () => LINES).join('\n'.repeat(gap + 1))
/** Each piece with so many empty lines above it. */
const page = (...pieces: [gap: number, text: string][]) => pieces.map(([gap, text]) => '\n'.repeat(gap + 1) + text).join('').trimStart()
/** Titles with nothing but one empty line around them. */
const plain = (names: readonly string[], length = 900) => names.map((name) => `${name}\n\n${prose(length)}`).join('\n\n')
const included = (text: TextInput, opts?: TextIngestOptions) => findChapters(text, opts).filter(({ include }) => include)
const titles = (text: TextInput, opts?: TextIngestOptions) => included(text, opts).map(({ title }) => title)
const range = (n: number, from = 1) => Array.from({ length: n }, (_, i) => i + from)
const numbered = (n: number) => range(n).map((i) => `Chapter ${i}`)
const NAMES = ['The House by the River', 'An old friend', 'Night', 'What the Miller Said', 'Morning', 'Two Roads', 'After the Rain', 'A Letter']

describe('titles that only the empty lines around them show', () => {
  /** Each title below `above` empty lines, with `length` characters of text. */
  const spaced = (names: readonly string[], above = 4, length = 1500) => names.flatMap((name): [number, string][] => [[above, name], [1, prose(length)]])

  it('may be set in the middle of the page, on up to three lines', () => {
    const middle = (text: string, width: number) => text.split('\n').map((line) => ' '.repeat(width) + line).join('\n')
    const names = ['The House\nby the River', 'What\nthe Miller\nSaid', 'Night', 'Two Roads']
    const joined = names.map((name) => name.replaceAll('\n', ' '))
    expect(titles(page(...spaced(names)))).toEqual(joined)
    expect(titles(page(...spaced(names.map((name) => middle(name, 30)))))).toEqual(joined)
    expect(titles(page(...spaced(['Night', 'The House\nby the River', 'Two Roads'].map((name) => middle(name, 50)))))).toEqual(['Night', joined[0], 'Two Roads'])
  })

  it('may be long, or have the number of a note behind them', () => {
    const names = ["How the Miller's Daughter Came to Live by the River", 'Of the Long Winter and What the Old Man Saw There', 'The Mill [1]', 'Two Roads [12]', 'Night']
    expect(titles(page(...spaced(names)))).toEqual(names)
  })

  it.each([
    ['part of a sentence', (i: number) => `and so it went on for ${i} days`],
    ['a line that goes on', (i: number) => `In the year ${i} of the war,`],
    ['what somebody says', (i: number) => `— Go home, all ${i} of you`],
    ['an address', (i: number) => `reader${i}@example.org`],
    ['four short lines', (i: number) => `The snow\nThe road\nThe hill\nThe light of day ${i}`],
    ['three words to a line, for many lines', (i: number) => `All ${i} of us\n`.repeat(12).trim()],
  ])('are not %s', (_, line) => {
    expect(titles(page(...spaced(range(8).map(line))))).toEqual([])
  })

  it('are chapters only where nearly all such gaps have one', () => {
    const half = NAMES.flatMap((name): [number, string][] => [[4, name], [1, prose(1500)], [4, prose(1500)]])
    expect(titles(page(...half))).toEqual([])
    // one gap in six without a title: too many where the gaps are narrow, as between paragraphs
    const most = (gap: number) => page([0, prose(500)], ...range(20).flatMap((i): [number, string][] => [[gap, i % 6 ? `The Tale of the Mill ${'abcdefghijklmnopqrst'[i - 1]}` : prose(1500)], [1, prose(1500)]]))
    expect(titles(most(4))).toHaveLength(17)
    expect(titles(most(2))).toEqual([])
  })

  it('stand below text that has none', () => {
    expect(titles(page([0, prose(800)], ...spaced(NAMES.slice(0, 3))))).toEqual(NAMES.slice(0, 3))
  })

  it('have text below them, unlike the names on a title page', () => {
    const persons = range(12).map((i): [number, string] => [4, `Person ${'ABCDEFGHIJKL'[i - 1]}`])
    expect(titles(page(...persons, ...spaced(NAMES.slice(0, 5))))).toEqual(NAMES.slice(0, 5))
  })

  it('may be far longer or shorter than each other, but not a mere notice', () => {
    const lengths = [1200, 1500, 2000, 40_000, 1300, 1800, 1000]
    const book = lengths.flatMap((length, i): [number, string][] => [[4, NAMES[i]], [1, prose(length)]])
    expect(titles(page(...book))).toEqual(NAMES.slice(0, 7))
    const notice: [number, string][] = [[4, 'A Word to the Buyer'], [1, prose(300)]]
    expect(titles(page(...notice, ...spaced(NAMES, 4, 8000)))).toEqual(NAMES)
  })

  it('may come again now and then, but no line is the title of every chapter', () => {
    const tales = ['One Day', 'Interlude', 'The Ford', 'The Fox', 'Interlude', 'The Well', 'The Oak', 'Interlude', 'The Sea', 'The End of It']
    expect(titles(page(...spaced(tales)))).toEqual(tales)
    expect(titles(page(...spaced(range(8).map(() => 'The Hill Road'))))).toEqual([])
    // below every chapter it is a place
    const places = numbered(8).flatMap((name): [number, string][] => [[4, name], [1, prose(1500)], [4, 'The Hill Road'], [1, prose(1500)]])
    expect(titles(page(...places))).toEqual(numbered(8))
  })

  it('may end like sentences where all do, but not among chapters that do not', () => {
    const short = ['It rained.', 'Nobody came.', 'The bell rang.', 'He slept.', 'They waited.', 'She laughed.', 'The door fell shut.', 'It was over.']
    expect(titles(page(...spaced(short)))).toEqual(short)
    expect(titles(page(...numbered(8).flatMap((name, i): [number, string][] => [[4, name], [1, prose(1500)], [4, short[i]], [1, prose(1500)]])))).toEqual(numbered(8))
  })

  it('may have a period in capitals, or behind a numeral', () => {
    const all = [...numbered(8), 'THE LETTER.', 'LETTER XIV.', 'Letter XV.']
    expect(titles(page(...spaced(all)))).toEqual(all)
    expect(titles(page(...spaced([...numbered(8), 'STOP THE BOAT!'])))).toEqual(numbered(8))
  })

  it('fill the hole in a book of which few chapters are marked in another way', () => {
    const marked = numbered(3).flatMap((name): [number, string][] => [[1, name], [1, prose(2000)]])
    expect(titles(page(...marked, ...spaced(NAMES, 4, 3000)))).toEqual([...numbered(3), ...NAMES])
    // no hole: the sections of chapters that are there
    expect(titles(page(...numbered(8).flatMap((name, i): [number, string][] => [[1, name], [1, prose(1500)], ...spaced([`${NAMES[i]} One`, `${NAMES[i]} Two`])])))).toEqual(numbered(8))
  })

  it('are added to chapters of the same look if they are many, or look like titles', () => {
    const lines = ['She never came back', 'Silence at last', 'Then the rain', 'No more of it', 'Nothing but snow', 'Back to the start', 'Out of the dark', 'All of a sudden']
    expect(titles(page(...spaced([...numbered(20), ...lines.slice(0, 4)])))).toEqual(numbered(20))
    expect(titles(page(...spaced([...numbered(20), ...lines])))).toEqual([...numbered(20), ...lines])
    expect(titles(page(...spaced([...numbered(20), 'What the Miller Said'])))).toEqual([...numbered(20), 'What the Miller Said'])
  })

  it('stand apart from the headings that are there', () => {
    // above or below a chapter's number they are part of it, or of nothing
    const above = numbered(10).flatMap((name, i): [number, string][] => (i === 4 ? [[4, 'The House by the River'], [1, name], [1, prose(1500)]] : [[4, name], [1, prose(1500)]]))
    expect(titles(page(...above))).toEqual(numbered(10))
    const below = page(...numbered(10).flatMap((name, i): [number, string][] => [[4, name], ...(i === 4 ? [[5, 'The House by the River']] as [number, string][] : []), [1, prose(1500)]]))
    expect(titles(below)).toEqual(numbered(10))
    expect(titles(below.replaceAll('\n\n', `\n${' '.repeat(90)}\n`))).toEqual(numbered(10))
  })

  it('are left out in the header and the license of Project Gutenberg', () => {
    const START = '*** START OF THE PROJECT GUTENBERG EBOOK THE OLD MILL AND OTHER TALES OF THE HILLS ***'
    const END = '*** END OF THE PROJECT GUTENBERG EBOOK THE OLD MILL AND OTHER TALES OF THE HILLS ***'
    const front: [number, string][] = [[0, 'The Old Mill, a free ebook'], [1, prose(300)], [4, 'Terms of Use'], [1, prose(600)], [2, START], [2, 'Produced by many hands,']]
    const own: [number, string][] = [[4, 'The Old Mill'], [4, 'The Old Mill'], [1, prose(400)]]
    const ads: [number, string][] = [[2, 'THE END'], [4, 'New Novels'], [1, prose(400)], [4, 'Books for Boys'], [1, prose(400)]]
    const license: [number, string][] = [[2, END], ...spaced(['Full License', 'General Terms', 'About the Project'], 4, 8000)]
    for (const names of [NAMES, numbered(8)]) expect(titles(page(...front, ...own, ...spaced(names), ...ads, ...license)).filter((title) => title !== 'The Old Mill')).toEqual(names)
    // the title page is no chapter among chapters
    expect(titles(page(...front, ...own, ...spaced(numbered(8)), ...license))).toEqual(numbered(8))
  })

  it('are not the name of who wrote the book, but may begin like one', () => {
    const front: [number, string][] = [[4, 'By Ann Walker'], [1, prose(600)]]
    const names = [...NAMES.slice(0, 4), 'By Courier Post', ...NAMES.slice(4)]
    expect(titles(page(...front, ...spaced(names)))).toEqual(names)
  })
})

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X']

describe('titles between empty lines, beside capitals and numerals', () => {
  const CAPITALS = ['THE ARRIVAL', 'A LONG ROAD', 'THE BRIDGE', 'NIGHT FALLS', 'THE OLD MILL', 'SNOW', 'A DARK HOUSE', 'THE FORD', 'HOME', 'LAST THINGS']

  it('are the sections of chapters that count once from I', () => {
    const book = ROMAN.slice(0, 6).flatMap((numeral, i): [number, string][] => [[5, numeral], [1, prose(3300)], [3, `${NAMES[i]} One`], [1, prose(3300)], [3, `${NAMES[i]} Two`], [1, prose(3300)]])
    expect(titles(page(...book))).toEqual(ROMAN.slice(0, 6))
    // nor are the scenes, where the numerals stand between paragraphs
    const scenes = ROMAN.slice(0, 6).flatMap((numeral, i): [number, string][] => [[1, numeral], [1, prose(2000)], [4, NAMES[i]], [1, prose(2000)]])
    expect(titles(page([0, prose(800)], ...scenes))).toEqual(ROMAN.slice(0, 6))
  })

  it('name each story whose parts begin with I, also where the parts stand as far apart', () => {
    const stories = NAMES.slice(0, 5).flatMap((name): [number, string][] => [[5, name], [2, 'I'], [1, prose(2000)], [5, 'II'], [1, prose(2000)], [5, 'III'], [1, prose(2000)]])
    expect(titles(page(...stories))).toEqual(NAMES.slice(0, 5).flatMap((name) => [name, 'I', 'II', 'III']))
  })

  it('take the place of a few lines in capitals, with the years they name', () => {
    const years = ['Spring 1911', 'Summer 1912', 'Autumn 1913', 'Winter 1914', 'Spring 1916', 'Summer 1918']
    const shouts = ['ALL RIGHTS KEPT', 'PRINTED BY HAND', 'NO ENTRY']
    const book = years.flatMap((name, i): [number, string][] => [[4, name], [1, prose(1500)], ...(i % 2 ? [[1, shouts[i >> 1]], [1, prose(1500)]] as [number, string][] : [])])
    expect(titles(page([0, prose(800)], ...book))).toEqual(years)
  })

  it('do not take the place of as many chapters in capitals, or of long ones with many sections', () => {
    const scenes = ['At the Shore', 'By the Fire', ...NAMES]
    const both = CAPITALS.flatMap((name, i): [number, string][] => [[1, name], [1, prose(1500)], [4, scenes[i]], [1, prose(1500)]])
    expect(titles(page([0, prose(800)], ...both))).toEqual(CAPITALS)
    const long = CAPITALS.slice(0, 4).flatMap((name, i): [number, string][] => [[1, name], [1, prose(1500)], ...range(5).flatMap((k): [number, string][] => [[4, `${scenes[i]}, ${ROMAN[k]}`], [1, prose(1500)]])])
    expect(titles(page([0, prose(800)], ...long))).toEqual(CAPITALS.slice(0, 4))
  })

  it('stand once in the list where some are in capitals', () => {
    const mixed = NAMES.map((name, i) => (i % 3 === 1 ? CAPITALS[i] : name))
    const last = [...mixed, 'THE LAST BOAT']
    expect(titles(page(...last.flatMap((name): [number, string][] => [[4, name], [1, prose(1500)]])))).toEqual(last)
  })
})

/** Books that show their chapters in different ways, and what is to be found in each. */
const LAYOUTS: [name: string, text: string, expected: string[]][] = [
  ['gaps', page([0, prose(800)], ...NAMES.flatMap((name): [number, string][] => [[4, name], [2, prose(1500)]])), NAMES],
  ['words', page(...numbered(6).flatMap((name): [number, string][] => [[2, name], [1, prose(600)]])), numbered(6)],
  ['numerals', page([0, prose(800)], ...ROMAN.slice(0, 6).flatMap((name): [number, string][] => [[2, name], [1, prose(1700)]])), ROMAN.slice(0, 6)],
  ['numerals and names', page([0, prose(800)], ...NAMES.flatMap((name, i): [number, string][] => [[3, `${ROMAN[i]}.`], [1, name], [1, prose(1700)]])), NAMES.map((name, i) => `${ROMAN[i]}. ${name}`)],
  ['a list', page([0, 'CONTENTS'], [1, NAMES.join('\n')], [3, prose(800)], ...NAMES.flatMap((name): [number, string][] => [[2, name], [1, prose(900)]])), NAMES],
  ['a list of numbers and names', page([0, 'Contents'], ...NAMES.map((name, i): [number, string] => [1, `CHAPTER ${ROMAN[i]}\n${name}`]), [3, prose(800)], ...NAMES.flatMap((name, i): [number, string][] => [[2, `CHAPTER ${ROMAN[i]}`], [1, name], [1, prose(900)]])), NAMES.map((name, i) => `CHAPTER ${ROMAN[i]}: ${name}`)],
  ['a repeated list', page([0, numbered(8).join('\n')], [3, prose(800)], ...numbered(8).flatMap((name): [number, string][] => [[2, name], [1, prose(900)]])), numbered(8)],
  ['a list behind the text', `${plain(numbered(6))}\n\nThe chapters:\n\n${numbered(6).join('\n\n')}`, numbered(6)],
  ['Russian words', page([0, 'Пролог'], [1, prose(600)], ...range(6).flatMap((i): [number, string][] => [[2, `Глава ${i}`], [1, prose(600)]]), [2, 'Эпилог'], [1, prose(600)]), ['Пролог', ...range(6).map((i) => `Глава ${i}`), 'Эпилог']],
  ['no chapters, but pages', range(9).map((i) => `${prose(600)}\n\nand then the road that\n\n${i}\n\nled to the mill was dark.`).join('\n\n'), []],
  ['a serial', page(...range(8).flatMap((i): [number, string][] => [[2, `Moon Inn - Chapter ${i}`], [1, prose(900)]])), range(8).map((i) => `Moon Inn - Chapter ${i}`)],
]

describe('the same chapters are found', () => {
  it.each(LAYOUTS)('as they are: %s', (_, text, expected) => expect(titles(text)).toEqual(expected))
  it.each(LAYOUTS)('with spaces in the empty lines: %s', (_, text, expected) => {
    expect(titles(text.replace(/^$/gm, ' '.repeat(70)))).toEqual(expected)
  })
  it.each(LAYOUTS)('in a text that is set in as a whole: %s', (_, text, expected) => {
    expect(titles(text.replace(/^(?=.)/gm, ' '.repeat(12)))).toEqual(expected)
  })
  it.each(LAYOUTS)('where only the short lines are set in: %s', (_, text, expected) => {
    expect(titles(text.replace(/^.{1,40}$/gm, (line) => ' '.repeat(30) + line))).toEqual(expected)
  })
  it.each(LAYOUTS)('with the line ends of another system: %s', (_, text, expected) => expect(titles(text.replaceAll('\n', '\r\n'))).toEqual(expected))
  it.each(LAYOUTS)('and give the same book from the list as without it: %s', (_, text) => {
    expect(textToSpec(text, { chapters: findChapters(text) })).toEqual(textToSpec(text))
  })
})

describe('the titles that a contents page lists', () => {
  const listed = (text: string) => included(text).filter(({ rule }) => rule === 'contents')
  const names = (text: string) => listed(text).map(({ title }) => title)
  const lineOf = (text: string, name: string, time = 2) => text.split('\n').flatMap((line, i) => (line.trim() === name ? [i + 1] : []))[time - 1]

  it.each<[string, string]>([
    ['on lines of their own', NAMES.join('\n')],
    ['with empty lines between them', NAMES.join('\n\n\n')],
    ['far below the word', `\n\n\n\n\n\n\n\n${NAMES.join('\n')}`],
    ['with page numbers', NAMES.map((name, i) => `${name} . . . . ${i * 12 + 3}`).join('\n')],
    ['with a rule and a picture below each', `Page\n\n${NAMES.map((name) => `${name}\n-----\n[Illustration]`).join('\n')}`],
  ])('are found in the text, not in the list: %s', (_, list) => {
    for (const head of ['Contents', '                    TABLE OF CONTENTS', 'Inhalt', '目次']) {
      const text = `The Old Mill\n\n${head}\n\n${list}\n\n${prose(300)}\n\n${plain(NAMES)}`
      expect(names(text)).toEqual(NAMES)
      expect(listed(text).map(({ line, lines }) => [line, lines])).toEqual(NAMES.map((name) => [lineOf(text, name, list.includes(' . . ') ? 1 : 2), 1]))
    }
  })

  it.each<[string, string]>([
    ['one wrapped paragraph', LINES],
    ['one long line', LINES.repeat(2).replaceAll('\n', ' ')],
    ['short lines of talk', range(16).map((i) => `"And what did the miller say to you, ${i}?"`).join('\n\n')],
    ['a first section of its own', `I.\n\n${LINES}\n\nII.\n\n${LINES}`],
  ])('may head texts as short as %s', (_, body) => {
    const text = `Contents\n\n${NAMES.join('\n')}\n\n${NAMES.map((name) => `${name}\n\n${body}`).join('\n\n')}`
    expect(listed(text).map(({ title, line }) => [title, line])).toEqual(NAMES.map((name) => [name, lineOf(text, name)]))
  })

  it('are not found in a second list of the same', () => {
    for (const above of ['The Plates', LINES.repeat(2).replaceAll('\n', ' ')]) {
      const text = `Contents\n\n${NAMES.join('\n')}\n\n${above}\n\n${NAMES.join('\n\n')}\n\nThe Mill Wheel\n\n${prose(300)}\n\n${plain(NAMES)}`
      expect(listed(text).map(({ title, line }) => [title, line])).toEqual(NAMES.map((name) => [name, lineOf(text, name, 3)]))
    }
  })

  it('may be listed with more than the text has above a chapter', () => {
    const long = ['The Period', 'The Mail', 'The Night Shadows', 'The Preparation', 'The Wine-shop']
    const first = LINES.repeat(3)
    for (const [number, body] of [[(i: number) => `CHAPTER ${ROMAN[i]}`, first], [(i: number) => `Letter ${i + 1}`, first], [(i: number) => `Letter ${i + 1}`, first.replaceAll('\n', ' ')]] as const) {
      const text = `CONTENTS\n\n${long.map((name, i) => `${number(i)}. ${name}`).join('\n')}\n\n${prose(300)}\n\n${long.map((_, i) => `${number(i)}\n\n${body}\n\n${prose(1500)}`).join('\n\n')}`
      expect(listed(text).map(({ title, lines }) => [title, lines])).toEqual(long.map((_, i) => [number(i), 1]))
    }
  })

  it('may be longer in the text than in the list, which shortens them', () => {
    const long = NAMES.slice(0, 5).map((name) => `Of ${name} and How It All Began`)
    const text = `Contents\n\n${long.join('\n')}\n\n${long.map((name) => `${name} in the Year of the Flood\n\n${prose(900)}`).join('\n\n')}`
    expect(names(text)).toEqual(long.map((name) => `${name} in the Year of the Flood`))
  })

  it('may take several lines in the text', () => {
    const pairs = NAMES.slice(0, 5).map((name, i) => `BOOK ${ROMAN[i]}\n\n${name}`)
    const text = `Contents\n\n${NAMES.slice(0, 5).map((name, i) => `Book ${ROMAN[i]}. ${name}`).join('\n')}\n\n${plain(pairs)}`
    expect(listed(text).map(({ title, lines }) => [title, lines])).toEqual(NAMES.slice(0, 5).map((name, i) => [`BOOK ${ROMAN[i]} ${name}`, 3]))
  })

  it('are no sentences that begin alike, and no headers that repeat a title', () => {
    const body = (name: string) => `${name}\n\n${prose(500)}\n\n${name} was on his mind.\n\n${prose(300)}\n\n${name}\n\n${prose(500)}`
    const text = `Contents\n\n${NAMES.join('\n')}\n\nNight was near.\n\n${NAMES.map(body).join('\n\n')}`
    expect(listed(text).map(({ title, line }) => [title, line])).toEqual(NAMES.map((name) => [name, lineOf(text, name)]))
  })

  it('end where other text follows the list, also if a line of that comes again', () => {
    const verses = range(24).map((i) => `The ${['road', 'hill', 'mill', 'ford'][i % 4]} is long and winter comes again, ${i},`).join('\n')
    const text = `Contents\n\n${NAMES.join('\n')}\n\n\n${verses}\n\n${plain(NAMES)}\n\n${verses.split('\n')[20]}\n\n${prose(400)}`
    expect(names(text)).toEqual(NAMES)
    // behind many empty lines, whatever it is
    const apart = `Contents\n\n${NAMES.join('\n')}${'\n'.repeat(9)}${verses.replaceAll('\n', '\n\n')}\n\n${plain(NAMES)}`
    expect(names(apart)).toEqual(NAMES)
  })

  it('are not joined by a line above a part, which belongs to that', () => {
    const text = page([0, 'Contents'], [1, NAMES.join('\n')], ...NAMES.flatMap((name, i): [number, string][] => [...(i === 4 ? [[4, 'Of the Winter'], [1, 'PART TWO'], [1, prose(500)]] as [number, string][] : []), [4, name], [1, prose(1500)]]))
    expect(titles(text)).toEqual([...NAMES.slice(0, 4), 'PART TWO', ...NAMES.slice(4)])
  })

  it('are all of the chapters, but for parts and what comes before them', () => {
    const shouts = ['ALL RIGHTS KEPT', 'PRINTED BY HAND', 'NO ENTRY', 'THE END IS NEAR']
    const text = `Contents\n\n${NAMES.join('\n')}\n\nPART ONE\n\n${NAMES.map((name, i) => `${i === 4 ? 'PART TWO\n\n' : i === 6 ? 'PART THREE\n\n' : ''}${name}\n\n${prose(700)}\n\n${i % 2 ? shouts[i >> 1] : i}\n\n${prose(700)}`).join('\n\n')}`
    expect(titles(text)).toEqual(['PART ONE', ...NAMES.slice(0, 4), 'PART TWO', ...NAMES.slice(4, 6), 'PART THREE', ...NAMES.slice(6)])
  })
})

describe('headings, with the whole book in view', () => {
  const inclusions = (text: string) => findChapters(text).map(({ title, include }) => [title, include])

  it('may be a preface with a period, or with a long name, but not a sentence', () => {
    const long = 'Introduction: in which the author tells how the old mill came to be a home'
    expect(titles(plain(['PREFACE.', ...numbered(4), 'Epilogue.']))).toEqual(['PREFACE.', ...numbered(4), 'Epilogue.'])
    expect(titles(plain([long, ...numbered(4)]))).toEqual([long, ...numbered(4)])
    const commas = 'Introduction: in which the author, an old man, tells how the mill came to be'
    expect(titles(plain([commas, ...numbered(4)]))).toEqual([commas, ...numbered(4)])
    for (const end of ['.', '.”', '?']) expect(titles(plain([`${long}${end}`, ...numbered(4)]))).toEqual(numbered(4))
  })

  it('may be short chapters whose numbers come again in a sample of another book', () => {
    expect(titles(`${plain(numbered(6), 300)}\n\n${plain(numbered(2), 5000)}`)).toEqual([...numbered(6), ...numbered(2)])
    // but all of them again, and longer, is the text of a list with summaries
    expect(titles(`${plain(numbered(6), 300)}\n\n${plain(numbered(6), 5000)}`)).toEqual(numbered(6))
  })

  it('in capitals may head short poems, but not a page of notices in a novel', () => {
    const verse = 'The snow comes down,\nthe road is white,\nand no one walks.'
    const poems = ['SNOW', 'THE ROAD', 'A LAMP', 'NIGHT', 'THE FORD']
    expect(titles(poems.map((name) => `${name}\n\n${verse}`).join('\n\n'))).toEqual(poems)
    const notices = ['THE HILL PRESS', 'ALL RIGHTS KEPT', 'PRINTED BY HAND']
    expect(titles(`${notices.map((name) => `${name}\n\nIn the old town, by the river.`).join('\n\n')}\n\n${plain(poems, 2500)}`)).toEqual(poems)
  })

  it('may stand in the middle of the page', () => {
    const text = plain(numbered(4)).replaceAll('Chapter', '                    Chapter')
    expect(included(text).map(({ title, rule }) => [title, rule])).toEqual(numbered(4).map((title) => [title, 'chapter-word']))
  })

  it('that are passed over are listed, and the warning names their lines', () => {
    const list = (count: number) => ({ name: 'mill.txt', text: `${numbered(count).join('\n')}\n\n${plain(numbered(count), 700)}` })
    const said = (count: number) => {
      const messages: string[] = []
      textToSpec([list(count)], { onWarning: ({ code, message, path }) => void (code === 'headings_skipped' && messages.push(`${path}: ${message}`)) })
      return messages
    }
    expect(inclusions(list(4).text)).toEqual([...numbered(4).map((title) => [title, false]), ...numbered(4).map((title) => [title, true])])
    const behind = `${plain(numbered(4))}\n\nThe chapters:\n\n${numbered(4).join('\n\n')}`
    expect(inclusions(behind)).toEqual([...numbered(4).map((title) => [title, true]), ...numbered(4).map((title) => [title, false])])
    expect(said(4)).toEqual(['mill.txt: 4 line(s) look like headings but start no chapter: 1, 2, 3, 4'])
    expect(said(12)).toEqual(['mill.txt: 12 line(s) look like headings but start no chapter: 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, …'])
    const messages: string[] = []
    textToSpec(plain(numbered(4)), { onWarning: ({ code }) => messages.push(code) })
    expect(messages).not.toContain('headings_skipped')
    const weak: string[] = []
    // many chapters of one kind say nothing about lines of another
    textToSpec(plain(numbered(70).flatMap((name, i) => (i % 20 === 10 ? [name, 'NO ENTRY'] : [name])), 100), { onWarning: ({ code, message }) => void (code === 'weak_rule_skipped' && weak.push(message)) })
    expect(weak).toEqual([])
    textToSpec(`${plain(numbered(4))}\n\nTHE END OF ALL\n\n${LINES}`, { onWarning: ({ code, message }) => void (code === 'weak_rule_skipped' && weak.push(message)) })
    expect(weak).toEqual(['rule allcaps-short matched 1 line(s), below its consistency threshold of 3; not used'])
  })
})

describe('lines that begin like a heading', () => {
  const NAMED = NAMES.slice(0, 6).map((name, i) => `Chapter ${i + 1}: ${name}`)
  /** The chapters, with something in the middle of the third. */
  const withLine = (line: string) => plain(NAMED.map((name, i) => (i === 2 ? `${name}\n\n${LINES}\n\n${line}` : name)))

  it('may be numbers above a text that begins with a small letter', () => {
    expect(titles(range(6).map((i) => `${i}\n\nde Vries came back to the mill.\n\n${prose(900)}`).join('\n\n'))).toEqual(range(6).map(String))
  })

  it.each([
    ['in a paragraph', 'He told them to go, and had he not done so for my\npart I should have been sorry to see it all end.'],
    ['below a short line', 'They said that\npart I should have been sorry\nto see it end.'],
    ['where a wrapped line goes on', 'Part I openly declare to be the work of a friend, whose\nMill stood by the river until the winter of the flood.'],
    ['with two spaces between the words', 'Chapter  3  openly  says  that  nobody  came  back  to  the\nMill  that  winter,  and  that  the  river  was  frozen.'],
    ['with its number in words', 'Chapter one openly says that nobody came to the old\nMill that winter, and that the river was frozen.'],
    ['with a title and a dash', 'CHAPTER II. (The Mill).—In one respect this is the best\nMill of all that I have seen in the hills of the north.'],
    ['that ends', 'Part I liked best was the end.'],
    ['that ends with a quotation', 'Part I liked best was “the end.”'],
    ['that somebody calls out', 'Part I hate most!'],
    ['that ends in a cry', '“Hark!” they sang\nPart I hate most, “the end!”'],
    ['behind an unfinished one', 'She read to us from\nBook I borrowed from her'],
    ['before one that goes on', 'Book I borrowed from her\nwas on the table.'],
    ['on a sign', 'It said on the door.\nChapter 4 no way out!'],
  ])('are no headings in a sentence %s', (_, line) => expect(titles(withLine(line))).toEqual(NAMED))

  it('are headings with small letters where they count', () => {
    for (const name of ['no way out!', 'of mice, men and mills', 'and what the miller said', 'why?']) {
      for (const [word, at] of [['Chapter', 4], ['CHAPTER', 11]] as const) {
        const all = range(at + 1).map((i) => (i === at ? `Chapter ${i} ${name}` : `${word} ${i}`))
        expect(titles(plain(all))).toEqual(all)
      }
    }
    // below the last line of a paragraph, and right above the text
    const all = numbered(6).map((name, i) => (i === 3 ? `${name} of mice and mills` : name))
    expect(titles(all.map((name) => `${name}\n${prose(900)}`).join('\n'))).toEqual(all)
    expect(titles(plain(NAMED).replace('Chapter 4', 'THE OLD MILL\nPart II The Mill\n\nChapter 4'))).toContain('Part II The Mill')
  })

  it('are no headings where they only close a chapter', () => {
    const closed = ['One', 'Two', 'Three', 'Four', 'Five', 'Six'].map((n, i) => `<${NAMES[i]}>\n\n${prose(900)}\n\nChapter ${n} ${i % 2 ? 'End' : 'END.'}`)
    expect(titles(closed.join('\n\n'))).toEqual([])
    expect(titles(numbered(8).map((name) => `${name}\n\n${prose(900)}\n\n${name} End`).join('\n\n'))).toEqual(numbered(8))
    // but a chapter may have that name
    const named = range(12).map((i) => `Chapter ${i} ${i % 4 ? 'Home' : 'End'}`)
    expect(titles(plain(named))).toEqual(named)
  })

  it('count again in the next volume, which is no copy of the first', () => {
    const volume = (name: string, length: number) => `${name}\n\n${plain(numbered(5), length)}`
    for (const [one, two] of [['Volume 1', 'Volume 2'], ['Vol. 1', 'Volume 2'], ['Première partie', 'Deuxième partie'], ['BOOK ONE', 'BOOK TWO']]) {
      expect(titles(`${volume(one, 400)}\n\n${volume(two, 3000)}`)).toEqual([one, ...numbered(5), two, ...numbered(5)])
    }
    // a list with summaries, and then the text
    for (const head of ['', 'Vol. 1\n\n']) {
      expect(titles(`${volume('VOLUME 1', 200)}\n\n${head}${plain(numbered(5), 3000)}`)).toEqual(numbered(5))
    }
  })
})

describe('Roman numerals alone on a line', () => {
  it('are chapters where they count from I, from three on', () => {
    for (const count of [3, 7]) expect(included(plain(ROMAN.slice(0, count), 1700)).map(({ title, rule }) => [title, rule])).toEqual(ROMAN.slice(0, count).map((title) => [title, 'roman-numeral']))
    for (const count of [1, 2]) expect(titles(plain(ROMAN.slice(0, count), 1700))).toEqual([])
  })

  it('do not take the place of chapters in capitals where most of them do not count', () => {
    const stray = ['XIX', 'V', 'I', 'L', 'II', 'XII', 'IX', 'III']
    const names = ['THE STORM', 'A LAMP', 'THE FORD', 'SNOW', 'NIGHT FALLS', 'THE BRIDGE', 'A DARK HOUSE', 'HOME AGAIN']
    expect(titles(plain(names.flatMap((name, i) => [name, stray[i]]), 1700))).toEqual(expect.arrayContaining(names))
    // nor do the notes behind the text
    expect(titles(`${plain(names, 1700)}\n\n${plain(ROMAN, 300)}`)).toEqual(expect.arrayContaining(names))
  })

  it('keep lines in capitals out, but for the names of stories that count each from I', () => {
    const inside = 'NO ENTRY'
    const stories = ['THE STORM', 'A LAMP', 'THE FORD', 'SNOW']
    const text = stories.map((name) => `${name}\n\n${plain(['I'], 1700)}\n\n${inside}\n\n${plain(['II'], 1700)}\n\n${plain(['III'], 1700)}`).join('\n\n')
    expect(titles(text)).toEqual(stories.flatMap((name) => [name, 'I', 'II', 'III']))
    // where they count once, the line above I names the book
    const once = plain(ROMAN.slice(0, 6), 1700).replaceAll(/^(?=III$|V$)/gm, `${inside}\n\n`)
    expect(titles(`THE STORM\n\n${once}`)).toEqual(ROMAN.slice(0, 6))
    // a line below some of the numerals is no story
    const places = [1, 2, 3].map(() => plain(['I\n\nLONDON', 'II', 'III', 'IV'], 1700)).join('\n\n')
    expect(titles(places)).toEqual([1, 2, 3].flatMap(() => ROMAN.slice(0, 4)))
  })
})

describe('chapters that a book in another language counts', () => {
  it.each<[string, string[]]>([
    ['the old signs for twenty and thirty', ['第十九則', '第廿則', '第廿一則']],
    ['from twenty-nine to thirty', ['第二十九則', '第卅則', '第卅一則']],
    ['over a hundred', ['第九十九則', '第一百則', '第一百零一則']],
    ['with a round zero', ['第一百〇九則', '第一百一十則', '第一百十一則']],
    ['with a larger zero', ['第二百則', '第二百○一則', '第二百○二則']],
    ['over a thousand', ['第九百九十九則', '第一千則', '第一千零一則']],
    ['with the other two', ['第一則', '第两則', '第三則']],
    ['with the old other two', ['第一百九十九則', '第兩百則', '第兩百零一則']],
    ['in digits', ['第9則', '第10則', '第11則']],
    ['in numerals', ['Глава III', 'Глава IV', 'Глава V']],
    ['in Greek letters', ['Κεφάλαιο Θ΄', 'Κεφάλαιο Ι΄', 'Κεφάλαιο ΙΑ΄']],
    ['in Hebrew letters', ["פרק ט'", "פרק י'", 'פרק י״א']],
    ['in digits of another script', ['अध्याय ९', 'अध्याय १०', 'अध्याय ११']],
    ['of Thai right behind the word', ['บทที่1', 'บทที่2', 'บทที่3']],
    ['of Turkish right behind the word', ['Bölüm1', 'Bölüm2:', 'Bölüm3']],
    ['of Russian right behind the word, with names', ['Глава1. Дорога', 'Глава2. Мост', 'Глава3. Река']],
    ['with names and no sign between', ['Глава 1 Дорога домой', 'Глава 2 «Мост»', 'Глава 3 Река']],
  ])('may have numbers %s', (_, headings) => expect(titles(plain(headings))).toEqual(headings))

  it('are not the numbers that do not follow each other', () => {
    for (const headings of [['第廿則', '第卅則', '第二十五則'], ['第十則', '第百則', '第千則'], ['Глава 1', 'Глава 5', 'Глава 9']]) expect(titles(plain(headings))).toEqual([])
  })

  it('may stand right below a paragraph where the word can mean nothing else', () => {
    const glued = (headings: string[]) => headings.map((name) => `${name}\n${prose(600)}`).join('\n')
    for (const headings of [['第一則', '第二則', '第三則'], ['제1장', '제2장', '제3장'], ['Глава 1', 'Глава 2', 'Глава 3']]) expect(titles(glued(headings))).toEqual(headings)
    // "2장" may also be two sheets of paper, and "Глава семьи" the head of a family
    const korean = ['1장', '2장', '3장']
    expect(titles(`${plain(korean)}\n\n그는 종이를 셌다\n2장\n그리고 말했다.\n\n${prose(400)}`)).toEqual(korean)
    const russian = ['Глава первая', 'Глава вторая', 'Глава третья', 'Глава двадцать первая']
    expect(titles(`${plain(russian)}\n\nТут вошёл\nГлава семьи\nс женой.\n\n${prose(400)}`)).toEqual(russian)
  })

  it('may begin with talk about a chapter', () => {
    const text = ['Глава 1', 'Глава 2', 'Глава 3', 'Глава 4'].map((name) => `${name}\n\nЭта глава была длинной.\n\nНо другая глава ещё длиннее.\n\n${prose(600)}`)
    expect(titles(text.join('\n\n'))).toEqual(['Глава 1', 'Глава 2', 'Глава 3', 'Глава 4'])
  })

  const chapters = range(12).map((i) => `Глава ${i}`)

  it('stand beside its parts in capitals', () => {
    const seasons = ['ЛЕТО', 'ОСЕНЬ', 'ЗИМА']
    const all = chapters.flatMap((name, i) => (i % 4 === 0 ? [`${seasons[i / 4]}\n\n${LINES}\n\n${LINES}\n\n${name}`] : [name]))
    expect(titles(plain(all))).toEqual(chapters.flatMap((name, i) => (i % 4 === 0 ? [seasons[i / 4], name] : [name])))
  })

  it('may be very short now and then', () => {
    const text = chapters.map((name, i) => `${name}\n\n${i % 5 === 3 ? 'Ничего не было.' : prose(900)}`).join('\n\n')
    expect(titles(text)).toEqual(chapters)
  })

  it('are named by the lines below the numbers, and have no other lines for a title', () => {
    const names = ['Мельница', 'Письмо', 'Две дороги', 'Мост', 'Снова дома', 'Последняя лодка']
    const text = plain(names.map((name, i) => `Глава ${i + 1}\n\n${name}`))
    expect(included(text).map(({ title, lines, rule }) => [title, lines, rule])).toEqual(names.map((name, i) => [`Глава ${i + 1}: ${name}`, 3, 'chapter-other']))
  })

  it('have a prologue before them, also if it begins with talk', () => {
    const talk = '— Кто там?\n\n— Я.\n\n'
    const text = `Пролог\n\n${talk}${prose(600)}\n\n${plain(chapters)}\n\nЭпилог\n\n${LINES}\n\n${prose(400)}`
    expect(titles(text)).toEqual(['Пролог', ...chapters, 'Эпилог'])
    expect(findChapters(text)[0]).toMatchObject({ title: 'Пролог', line: 1, lines: 1, rule: 'front-back-other' })
    // each in a file of its own
    const files = [`Пролог\n\n${prose(600)}`, plain(chapters.slice(0, 6)), plain(chapters.slice(6)), `Эпилог\n\n${prose(600)}`]
    expect(titles(files.map((text, i) => ({ name: `${i}.txt`, text })))).toEqual(['Пролог', ...chapters, 'Эпилог'])
  })
})

describe('serials', () => {
  const title = (i: number) => `Moon Inn - Chapter ${i}`
  it('keep the marks of the author, and headings that do not repeat the number', () => {
    const lines = range(12).flatMap((i) => [...(i === 7 ? ['Part Two'] : []), `${i < 4 ? '# ' : ''}${title(i)}`])
    const all = ['Prologue', ...range(6).map(title), 'Part Two', ...range(6, 7).map(title), 'Epilogue']
    const text = plain(['Prologue', ...lines, 'Epilogue']).replaceAll(/(Moon Inn - Chapter (\d+)\n\n[^]*?)(?=\n\n(?:# )?(?:Moon|Part|Epi))/g, '$1\n\nChapter $2 End')
    expect(text.match(/^Chapter \d+ End$/gm)).toHaveLength(12)
    expect(titles(text, { metadata: { title: 'T' } })).toEqual(all)
  })
  it('count, and have text between them', () => {
    expect(included(plain(range(12).map(title))).map(({ title, rule }) => [title, rule])).toEqual(range(12).map((i) => [title(i), 'serial']))
    // a guide to the episodes of a show; a few of them; the pages of a printed text
    expect(titles(plain(range(12).map((i) => `Moon Inn - Episode ${i}`), 100))).toEqual([])
    expect(titles(plain(range(3).map(title)))).toEqual([])
    expect(titles(plain(range(24).map((i) => `(${i}/24)`)))).toEqual([])
    expect(titles(plain(range(6).map((i) => `月宿(${i}/684)`)))).toEqual(range(6).map((i) => `月宿(${i}/684)`))
  })

  it('may name one chapter in another way, but not in a sentence', () => {
    const lines = range(14).map((i) => (i === 7 ? 'Inn of “the Moon”: Episode 7' : i === 10 ? 'He had read chapter 10 twice.' : title(i)))
    expect(titles(plain(lines))).toEqual(lines.filter((_, i) => i !== 9))
    const without8 = lines.filter((_, i) => i !== 7)
    expect(titles(plain(without8))).toEqual(without8.filter((_, i) => i !== 8))
  })

  it('have one title for each chapter that begins or ends with two', () => {
    const text = (second: (i: number) => string, last: (i: number) => string) => range(14).map((i) => `${title(i)}${i < 6 ? second(i) : ''}\n\n${prose(900)}${i < 6 ? last(i) : ''}`).join('\n\n')
    expect(titles(text((i) => `\nChapter ${i} - The Guest`, () => ''))).toEqual(range(14).map(title))
    expect(titles(text((i) => `\n\nChapter ${i - 1}: The Guest`, () => ''))).toEqual(range(14).map(title))
    expect(titles(text(() => '', (i) => `\n\nChapter ${i}: comments\n\n${prose(300)}`))).toEqual(range(14).map(title))
  })

  it('are found once where one was posted twice, and without the marks of italics', () => {
    const lines = [...range(9), 2, ...range(5, 10)].map(title)
    expect(titles(plain(lines))).toEqual(range(14).map(title))
    expect(titles(plain(range(12).map((i) => `_${title(i)}_`)))).toEqual(range(12).map(title))
  })

  it('may have a chapter of another count between them', () => {
    const lines = [...range(9).map(title), 'Chapter 99: A Side Story', ...range(5, 10).map(title)]
    expect(titles(plain(lines))).toEqual(lines)
  })
})

describe('the names below the numbers of chapters', () => {
  const numbers = range(8).map((i) => `CHAPTER ${ROMAN[i - 1]}.`)
  const named = (names: readonly string[], gap = 1) => page([0, prose(400)], ...names.flatMap((name, i): [number, string][] => [[2, numbers[i]], ...(name === '' ? [] : [[1, name]] as [number, string][]), [name === '' ? 1 : gap, prose(900)]]))
  const joined = (names: readonly string[]) => names.map((name, i) => `${numbers[i]}${name && ` ${name}`}`)

  it.each<[string, readonly string[], number?]>([
    ['as they are', NAMES],
    ['with a dash or a number in them', ['The Mill—A Memory', 'A Letter', 'Room 12', 'Two Roads - One Way', 'The Year 1812', 'The Ford']],
    ['on two lines, in small letters, apart from the text', NAMES.map((name) => `${name} that\nnobody had seen`), 2],
    ['two of which end in numbers, with the first of the same name', ['The Mill', 'A Letter', 'Night', 'The Mill 1', 'The Mill 2', 'The Ford']],
  ])('belong to them, %s', (_, names, gap) => {
    expect(titles(named(names, gap))).toEqual(joined(names.map((name) => name.replace('\n', ' '))))
  })

  it('may be few, and are text then, also if they look like the pages of a list', () => {
    const few = ['', '', 'The Mill 1', 'The Mill 2', '', '', '', '']
    expect(titles(`The Mill\n\n${named(few)}`)).toEqual(numbers.map((number) => number))
  })

  it('are not looked for below a chapter that has its name beside the number', () => {
    const names = [...NAMES]
    const text = named(names).replace('CHAPTER III.\n\nNight', 'CHAPTER III. Night\n\nLondon')
    expect(titles(text)).toEqual(joined(NAMES))
    expect(textToBook(text).chapters()[3].text).toContain('\n\nLondon\n\n')
    const chinese = (i: number) => `第${i}章`
    const paths = ['山路', '河邊', '老房子', '客人', '冬天', '早晨', '兩條路', '一封信']
    for (const name of [' 客人', '客人來到了河邊的老房子']) {
      const lines = paths.map((path, i) => `${chinese(i + 1)}${i === 3 ? name : ''}\n\n${path}`)
      expect(titles(plain(lines))).toEqual(paths.map((path, i) => (i === 3 ? `${chinese(4)}${name}` : `${chinese(i + 1)} ${path}`)))
    }
  })

  it('may stand on lines of their own in the contents page as well', () => {
    const text = `Contents\n\n${NAMES.map((name, i) => `${numbers[i]}\n${name}`).join('\n')}\n\n${plain(NAMES.map((name, i) => `${numbers[i]}\n\n${name}`))}`
    expect(included(text).map(({ title, lines }) => [title, lines])).toEqual(joined(NAMES).map((title) => [title, 3]))
    for (const [i, chapter] of textToBook(text).chapters().slice(1).entries()) expect(chapter.text.split(NAMES[i])).toHaveLength(2)
    // numerals alone, and an end without a number
    const pairs = [...NAMES.map((name, i) => [`${ROMAN[i]}.`, name]), ['Epilogue']]
    const numerals = `Contents\n\n${pairs.flat().join('\n')}\n\n${plain(pairs.map((pair) => pair.join('\n\n')))}`
    expect(titles(numerals)).toEqual(pairs.map((pair) => pair.join(' ')))
    // two titles below each number are sections, not its name
    const sections = ROMAN.slice(0, 4).map((numeral, i) => [`${numeral}.`, ...NAMES.slice(i * 2, i * 2 + 2)])
    const body = sections.map(([numeral, ...names]) => `${numeral}\n\n${plain(names)}`)
    expect(titles(`Contents\n\nPreface\n${sections.flat().join('\n')}\n\n${plain(['Preface'])}\n\n${body.join('\n\n')}`)).toEqual(['Preface', ...sections.flat()])
    // the chapters of a part are no names of it
    const parts = `Contents\n\n${['PART ONE', ...NAMES.slice(0, 4), 'PART TWO', ...NAMES.slice(4)].join('\n')}\n\n${['PART ONE', ...NAMES.slice(0, 4), 'PART TWO', ...NAMES.slice(4)].map((name) => (name.startsWith('PART') ? name : plain([name]))).join('\n\n')}`
    expect(titles(parts)).toEqual(['PART ONE', ...NAMES.slice(0, 4), 'PART TWO', ...NAMES.slice(4)])
  })
})

describe('the marks around a title', () => {
  it.each([
    ['=The Mill: A Story=', 'The Mill: A Story'],
    ['=WHO IS THERE?=', 'WHO IS THERE?'],
    ['=WHO IS THERE?=.', 'WHO IS THERE?'],
    ['_THE MILL._', 'THE MILL.'],
    ['~~ The Mill ~~', 'The Mill'],
    ['*The Mill', '*The Mill'],
    ['The Mill =====', 'The Mill'],
    ['The Mill ==', 'The Mill =='],
    ['*** The Mill ***:', 'The Mill:'],
  ])('%s', (line, title) => {
    const text = page(...[...NAMES.slice(0, 3), line, ...NAMES.slice(3)].flatMap((name): [number, string][] => [[4, name], [2, prose(1500)]]))
    expect(titles(text)).toEqual([...NAMES.slice(0, 3), title, ...NAMES.slice(3)])
  })
})

describe('the paragraphs of a text', () => {
  const paragraphs = (text: string, opts?: TextIngestOptions) => textToBook(text, { metadata: { title: 'T' }, chapters: 'none', ...opts }).blocks(0).map(({ inlines }) => (inlines ?? []).map((inline) => inline.text).join(''))
  const joined = LINES.replaceAll('\n', ' ')

  it.each<[string, string, string[]]>([
    ['below a line that names it', 'He bought:\n- bread\n- milk\n- salt', ['He bought:', '- bread', '- milk', '- salt']],
    ['below a single word', 'Bought:\n- bread\n- milk', ['Bought:', '- bread', '- milk']],
    ['at the start, set in, and numbered', '  1) bread\n  2) milk\n  3) salt\n\nThat was all.', ['1) bread', '2) milk', '3) salt', 'That was all.']],
    ['with items of several lines', '* bread, and with it\nsome butter\n* milk from the farm\nup the hill', ['* bread, and with it some butter', '* milk from the farm up the hill']],
    ['with empty lines between the items', '- bread\n\n- milk\n\nIt rained - as it always did -\n- and they left\nfor home.', ['- bread', '- milk', 'It rained - as it always did - - and they left for home.']],
  ])('are the items of a list %s', (_, text, expected) => expect(paragraphs(text)).toEqual(expected))

  it('go on where a dash or a number begins a line by chance', () => {
    const dates = 'He wrote. Then he came to the old mill on the\n3. of May, and once more, to see her, on the\n4. of June.'
    expect(paragraphs(dates)).toEqual([dates.replaceAll('\n', ' ')])
    // a line that stops short was ended on purpose
    const list = 'What he took with him\n3. bread\n4. milk'
    expect(paragraphs(`${prose(2400)}\n\n${list}`).slice(-3)).toEqual(list.split('\n'))
    const road = 'The road was long and dark, and the miller - he was old then - went\n- as he always had - without a lamp.'
    expect(paragraphs(`${prose(2400)}\n\n${road}`).at(-1)).toBe(road.replace('\n', ' '))
  })

  it('are what people say after a dash, in a text whose lines are full', () => {
    const talk = '— Who is there?\n— It is only the miller, who has come down the hill\nto see you.\n— Come in.'
    const said = ['— Who is there?', '— It is only the miller, who has come down the hill to see you.', '— Come in.']
    expect(paragraphs(`${prose(2400)}\n\n${talk}`).slice(-3)).toEqual(said)
    expect(paragraphs('He woke.\n\n— Who is there?\n— It is only the miller.')).toEqual(['He woke.', '— Who is there?', '— It is only the miller.'])
    // one alone, and in the second chapter of a book that has none in the first
    const book = textToBook(`Chapter 1\n\n${prose(2400)}\n\nChapter 2\n\n${LINES}\nShe looked up.\n— Come in.\n\n${prose(300)}`)
    expect(book.chapters()[1].text.split('\n\n').slice(0, 3)).toEqual(['Chapter 2', `${joined} She looked up.`, '— Come in.'])
    // but not a thought set off within a line, or in a line that stops short without an end
    const aside = 'the road\n— long as it was —\nand the hill'
    expect(paragraphs(`${prose(2400)}\n\n${aside}`).at(-1)).toBe(aside.replaceAll('\n', ' '))
  })

  it('are single lines of several sentences, but not lines of one sentence each', () => {
    const one = 'The road went on over the hill, and nobody spoke of what had been.'
    const several = 'The road went on. Nobody spoke of what had been, and it was late.'
    const text = (line: string) => Array.from({ length: 12 }, () => `${line}\n${line}\n${line}`).join('\n\n')
    expect(paragraphs(text(one))).toHaveLength(12)
    expect(paragraphs(text(several))).toHaveLength(36)
  })

  it('keep the lines and the words of verse as they are', () => {
    const verse = 'Very Vivid Violets,\nVALLEY LILIES TOO.\nNobody saw them.\nThe snow came down.\nIt was late.\nHe slept.'
    expect(paragraphs(`\n\n${verse}\n\n\n \n\n${verse}\n\n`, { lineBreaks: 'preserve' })).toEqual([verse, verse])
    expect(textToSpec(`\n\n${verse}\n\n\n \n\n${verse}\n\n`, { lineBreaks: 'preserve', chapters: 'none' }).chapters[0].content).toHaveLength(2)
    const stanza = range(8).map((i) => `The snow came down on day ${i}.`).join('\n')
    expect(paragraphs(stanza, { lineBreaks: 'preserve' })).toEqual([stanza])
    const set = (width: number) => `The snow came down,\n${' '.repeat(width)}the road was white.`
    expect(paragraphs(set(8), { lineBreaks: 'preserve' })).toEqual([`The snow came down,\n${'\u00a0'.repeat(8)}the road was white.`])
    expect(paragraphs(set(50), { lineBreaks: 'preserve' })).toEqual(['The snow came down,\nthe road was white.'])
    expect(paragraphs('\t\tThe snow came down,\n\t\t\tthe road was white.', { lineBreaks: 'preserve' })).toEqual([`The snow came down,\n${'\u00a0'.repeat(4)}the road was white.`])
  })
})

describe('chapters by blank lines, and by a list', () => {
  const spec = (text: TextInput, opts: TextIngestOptions) => textToSpec(text, { metadata: { title: 'T' }, ...opts }).chapters
  const heard = (text: TextInput, opts: TextIngestOptions) => {
    const all: [code: string, message: string, path?: string][] = []
    textToSpec(text, { metadata: { title: 'T' }, ...opts, onWarning: ({ code, message, path }) => all.push([code, message, path]) })
    return all
  }

  it('cuts at runs of blank lines, wherever they stand, and keeps the lines', () => {
    const text = '\n\n\n\n\nOne\nand two.\n\nThree.\n\n\n  \n\nFour\nand five.\n\n\n\n\n\n'
    const content = spec(text, { chapters: 'blank-runs' }).map(({ content }) => (content as { text: string }).text.trim())
    expect(content).toEqual(['One\nand two.\n\nThree.', 'Four\nand five.'])
    expect(spec(text, { chapters: 'blank-runs', blankRunSize: 5 })).toHaveLength(1)
    expect(spec(text, { chapters: 'blank-runs', blankRunSize: 1 })).toHaveLength(3)
    expect(heard([{ name: 'a.txt', text }], { chapters: 'blank-runs' })).toEqual([['chapter_break', 'blank-run break before segment 2', 'a.txt']])
    expect(heard([{ name: 'a.txt', text: 'One.\n\nTwo.' }], { chapters: 'blank-runs', blankRunSize: 2 })).toEqual([['no_chapter_breaks', 'no runs of 2+ blank lines found; whole input is one chapter', 'a.txt']])
    for (const blankRunSize of [0, -1, 1.5]) expect(() => spec(text, { chapters: 'blank-runs', blankRunSize })).toThrow(expect.objectContaining({ code: 'invalid_input', message: expect.stringContaining('blankRunSize') }))
  })

  const text = 'Front.\n\nChapter 1\n\nIt began.\n\nChapter 2\n\nIt went on.\n\nChapter 3\n\nIt ended.'
  const choice = { title: 'New', line: 3 }

  it('cuts at the entries of a list in any order, the last line of the text included', () => {
    const chosen = spec(text, { chapters: [{ title: 'Three', line: 11 }, { title: 'One', line: 3 }, { title: 'Two', line: 7, level: 2 }, { title: 'End', line: 13 }, { title: '', line: 1, lines: 0, include: false }] })
    expect(chosen.map(({ title }) => title)).toEqual(['T', 'One', 'Two', 'Three', 'End'])
    expect(chosen[2].content).toMatchObject([{ kind: 'heading', level: 2 }, { kind: 'paragraph' }])
    // two may begin at one line, if the first takes none
    expect(spec(text, { chapters: [{ title: 'One', line: 3 }, { title: 'Part', line: 3, lines: 0 }] }).map(({ title }) => title)).toEqual(['T', 'Part', 'One'])
    expect(heard(text, { chapters: [choice] })).toContainEqual(['chapter_break', 'rule chosen at line 3: "New"', ''])
  })

  it.each<[string, unknown, string]>([
    ['no object', 'Chapter 1', 'chapters[1] must be an object'],
    ['nothing', null, 'chapters[1] must be an object'],
    ['half a line', { title: 'A', line: 2.5 }, 'chapters[1]: line must be a whole number'],
    ['a title that is no text', { title: 5, line: 7 }, 'chapters[1]: title must be a string'],
    ['a heading that is no text', { title: 'A', line: 7, heading: null }, 'chapters[1]: heading must be a string'],
    ['a mark that is no yes or no', { title: 'A', line: 7, include: 'yes' }, 'chapters[1]: include must be true or false'],
    ['a level below 1', { title: 'A', line: 7, level: 0 }, 'chapters[1]: level must be 1 to 6, got 0'],
    ['a level above 6', { title: 'A', line: 7, level: 7 }, 'chapters[1]: level must be 1 to 6, got 7'],
    ['another part', { title: 'A', line: 7, part: 1 }, 'chapters[1]: the input has no part 1 with text'],
    ['a line before the text', { title: 'A', line: 0 }, 'chapters[1]: line 0 (1 long) is outside the text'],
    ['a line behind the text', { title: 'A', line: 14, lines: 0 }, 'chapters[1]: line 14 (0 long) is outside the text'],
    ['a length that goes back', { title: 'A', line: 7, lines: -1 }, 'chapters[1]: line 7 (-1 long) is outside the text'],
    ['a length that goes on behind the text', { title: 'A', line: 12, lines: 3 }, 'chapters[1]: line 12 (3 long) is outside the text'],
    ['a line that is taken', { title: 'A', line: 3 }, 'chapters: two of them use line 3'],
    ['the heading of another text', { title: 'A', line: 7, heading: `Chapter 9 ${'x'.repeat(99)}` }, `chapters[1]: line 7 is not "Chapter 9 ${'x'.repeat(50)}"; use the text and options the list was made from`],
    ['a heading that goes on', { title: 'A', line: 7, heading: 'Chapter 2 and more' }, 'chapters[1]: line 7 is not "Chapter 2 and more"; use the text and options the list was made from'],
  ])('refuses %s, and says where', (_, entry, message) => {
    expect(() => spec(text, { chapters: [choice, entry] as TextIngestOptions['chapters'] })).toThrow(expect.objectContaining({ code: 'invalid_input', message }))
  })

  it('says the same of an unedited list as without it, and of the rest what was done', () => {
    const cuts = (chapters: TextIngestOptions['chapters']) => heard(text, { chapters }).filter(([code]) => code === 'chapter_break').map(([, message]) => message)
    expect(cuts(findChapters(text))).toEqual(cuts('heuristic'))
    const parts = [{ name: 'a.txt', text: `One.${'\n'.repeat(9)}Two.` }, { name: 'b.txt', text: ' ' }]
    expect(spec(parts, { chapters: 'per-part' })).toHaveLength(1)
    expect(heard(parts, { chapters: 'per-part' })).toEqual([['empty_part', 'part has no content; skipped', 'b.txt']])
  })

  it('has the start of the text behind each heading, whole and without spaces at the ends', () => {
    const words = range(12).map((i) => `Chapter ${i}\n\n${'x'.repeat(i)} ${'word 😀 and '.repeat(40)}`).join('\n\n')
    for (const { excerpt } of findChapters(words)) {
      expect(excerpt).toBe(excerpt.trim())
      expect([...excerpt].length).toBeGreaterThan(110)
      expect([...excerpt].length).toBeLessThanOrEqual(120)
      expect(excerpt).not.toMatch(/\p{Cs}/u)
    }
  })

  it('takes the first markdown heading for the title of the book, unless it was renamed or stands behind one left out', () => {
    const files = [{ name: '0.txt', text: ' ' }, { name: '1.md', text: 'By Ann Walker.' }, { name: '2.md', text: '# The Old Mill\n\n## The Road\n\nIt began.\n\n## The Hill\n\nIt ended.' }]
    const list = findChapters(files, { chapters: 'headings' })
    const made = (chapters: typeof list) => {
      const { metadata, chapters: all } = textToSpec(files, { chapters })
      return [metadata.title, ...all.map(({ title }) => title)]
    }
    expect(made(list)).toEqual(['The Old Mill', '1', 'The Road', 'The Hill'])
    expect(made(list.map((entry, i) => (i === 0 ? { ...entry, title: 'The Mill' } : entry)))).toEqual(['Untitled', '1', 'The Mill', 'The Road', 'The Hill'])
    // both on the first line of a file, or both in one file
    const two = ['# The Road', '# The Hill'].map((line) => `${line}\n\n${LINES}`)
    for (const input of [two.map((text, i) => ({ name: `${i}.md`, text })), `${two[0]}\n\n${two[1]}\n\n${prose(2000)}`]) {
      const chapters = findChapters(input).map((entry, i) => ({ ...entry, include: i > 0 }))
      expect(textToSpec(input, { chapters }).metadata.title).toBe('Untitled')
      expect(textToSpec(input, { chapters }).chapters.at(-1)!.title).toBe('The Hill')
    }
  })
})

describe('markdown', () => {
  const heads = (text: string) => findChapters(text, { chapters: 'headings' }).map(({ title, level }) => [title, level])
  const code = '# run it twice\nmake all'

  it('has headings of three levels, which may be closed', () => {
    expect(heads('# The Mill #\n\n##   In C#\n\n### 1 # 2 ###\n\n#### Four\n\n#No\n\n# # #')).toEqual([['The Mill', 1], ['In C#', 2], ['1 # 2', 3]])
  })

  it.each<[string, string]>([
    ['a fence', `\`\`\`\n${code}\n\`\`\``],
    ['a fence with a language', `~~~ c++\n${code}\n~~~`],
    ['a longer fence', `\`\`\`\`js\n${code}\n\`\`\`\n# more\n\`\`\`\``],
    ['a fence around another', `\`\`\`\n~~~\n${code}\n~~~\n# more\n\`\`\``],
    ['a fence with an empty line at one end', `\`\`\`\n\n${code}\n\`\`\`\n\n\`\`\`\n${code}\n   \n\`\`\``],
    ['an indent', `    ${code.replace('\n', '\n    ')}`],
  ])('has no headings in code within %s', (_, block) => expect(heads(`# One\n\n${block}\n\n# Two\n\nText.`)).toEqual([['One', 1], ['Two', 1]]))

  it.each<[string, string]>([
    ['tildes alone', `~~~\n${code}\n~~~`],
    ['tildes around words', `~~~ the end ~~~\n${code}\n~~~`],
    ['fences with empty lines inside', `\`\`\`\n  \n${code}\n  \n\`\`\``],
    ['a fence that is never closed', `\`\`\`\n${code}`],
    ['a fence that closes with words', `\`\`\`\n${code}\n\`\`\` js`],
  ])('has headings between scenes, which %s divide', (_, block) => expect(heads(`# One\n\n${block}\n\n# Two\n\nText.`)).toEqual([['One', 1], ['run it twice', 1], ['Two', 1]]))

  it('has no code that holds chapters', () => {
    const between = (...lines: string[]) => heads(`# One\n\n\`\`\`\n${lines.join('\n')}\n\`\`\`\n\n# Two\n\nText.`).map(([title]) => title)
    expect(between('Chapter 1', '# It began', 'Chapter 2 ')).toEqual(['One', 'It began', 'Two'])
    expect(between('Chapter 1', '# It began')).toEqual(['One', 'Two'])
    expect(between('# Chapter 1', '  Chapter 2', '# Chapter 3')).toEqual(['One', 'Two'])
  })
})

describe('the title of the book', () => {
  const made = (input: TextInput, opts?: TextIngestOptions) => {
    const { metadata, chapters } = textToSpec(input, opts)
    return [metadata.title, ...chapters.map(({ title }) => title)]
  }

  it('is the first heading, if next to nothing stands between it and the others', () => {
    const chapters = (lengths: number[]) => lengths.map((length, i) => `# ${NAMES[i]}\n\n${prose(length)}`).join('\n\n')
    expect(made(`# The Old Mill\n\nBy Ann Walker, of that town.\n\n${chapters([3000, 100, 3000])}`)).toEqual(['The Old Mill', 'The Old Mill', ...NAMES.slice(0, 3)])
    expect(made(`# The Old Mill${'\n'.repeat(400)}${chapters([900, 900])}`)).toEqual(['The Old Mill', ...NAMES.slice(0, 2)])
    expect(made(`# The Old Mill\n\n${prose(900)}\n\n${chapters([900, 900])}`)).toEqual(['Untitled', 'The Old Mill', ...NAMES.slice(0, 2)])
  })

  it('may stand behind other text, if the chapters are below it', () => {
    const below = (rest: string) => made(`${prose(900)}\n\n# The Old Mill\n\n${LINES}${rest}`)
    expect(below('')).toEqual(['Untitled', 'Untitled', 'The Old Mill'])
    expect(below(`\n\n## The Road\n\n${LINES}`)).toEqual(['The Old Mill', 'The Old Mill', expect.any(String), 'The Road'])
    expect(below(`\n\nChapter 1\n\n${LINES}`)).toEqual(['The Old Mill', 'The Old Mill', expect.any(String), 'Chapter 1'])
  })

  it('is no chapter as well, but all text stays', () => {
    const contents = (input: TextInput) => textToSpec(input).chapters.map(({ content }) => content)
    expect(contents('# The Old Mill\n\nIt began.')).toEqual([{ text: 'It began.' }])
    expect(contents('# The Old Mill')).toMatchObject([[{ kind: 'heading' }]])
    expect(contents('# The Old Mill\n\n\n\n## The Road\n\nIt began.')).toMatchObject([[{ kind: 'heading' }, { kind: 'paragraph' }]])
    expect(made([{ name: 'a.md', text: '# The Old Mill' }, { name: 'b.md', text: 'It began.' }])).toEqual(['The Old Mill', 'b'])
    expect(made([{ name: 'a.md', text: 'By A.' }, { name: 'b.md', text: '# The Old Mill\n\n## The Road\n\nIt began.' }])).toEqual(['The Old Mill', 'a', 'The Road'])
  })

  it.each([
    ['books/The_Old-Mill.txt', 'The Old Mill'],
    ['C:\\books\\Jean-Paul at the Mill.md', 'Jean-Paul at the Mill'],
    ['My Book -part-1.text', 'My Book part 1'],
    ['Mr. Smith', 'Mr. Smith'],
  ])('comes from the name of the file: %s', (name, title) => expect(made([{ name, text: 'It began.' }])[0]).toBe(title))

  it('keeps the other metadata, with one mark for the chapters', () => {
    const first = textToSpec('It began.', { metadata: { title: 'T', namedMeta: [{ name: 'a', content: 'b' }] } })
    expect(textToSpec('It began.', { metadata: first.metadata }).metadata.namedMeta).toEqual([{ name: 'a', content: 'b' }, { name: 'spine:chapters', content: 'settled' }])
  })
})

describe('what is refused', () => {
  const refused = (input: unknown, opts?: unknown) => {
    try {
      textToSpec(input as TextInput, opts as TextIngestOptions)
    } catch (error) {
      return `${(error as { code: string }).code}: ${(error as Error).message}`
    }
    return 'nothing'
  }

  it.each<[string, unknown, string]>([
    ['nothing at all', undefined, 'invalid_input: input must be a string, Uint8Array, or array of parts'],
    ['an empty string', '', 'empty_input: empty input'],
    ['spaces', ' \n\t', 'empty_input: empty input'],
    ['no bytes', new Uint8Array(), 'empty_input: empty input'],
    ['bytes of spaces', new Uint8Array([32, 10]), 'empty_input: empty input'],
    ['no parts', [], 'empty_input: empty input'],
    ['parts without text', [{ name: 'a', text: ' ' }], 'empty_input: empty input'],
    ['a part that is nothing', [{ name: 'a', text: 'b' }, null], 'invalid_input: part parts[1] must be an object'],
    ['a part that is text', ['It began.'], 'invalid_input: part parts[0] must be an object'],
    ['a part without a name', [{ text: 'b' }], 'invalid_input: part parts[0] needs a non-empty name'],
    ['a part with a number for a name', [{ name: 5, text: 'b' }], 'invalid_input: part 5 needs a non-empty name'],
    ['a part with text and bytes', [{ name: 'a', text: 'b', bytes: new Uint8Array([65]) }], 'invalid_input: part a has both text and bytes; supply one'],
    ['a part with neither', [{ name: 'a' }], 'invalid_input: part a needs text or bytes'],
  ])('%s', (_, input, message) => expect(refused(input)).toBe(message))

  it.each<[string, unknown, string]>([
    ['a mode', { chapters: { match: 'Chapter' } }, 'chapters must be the name of a mode, { match: RegExp }, or a chapter list'],
    ['a list of titles', { metadata: { titles: [{ value: 'A' }, { value: 5 }] } }, 'metadata.titles must be a list of { value } with text'],
    ['an empty title', { metadata: { titles: [null] } }, 'metadata.titles must be a list of { value } with text'],
    ['a rule', { rules: [null] }, 'rules[0] needs a name and a match: RegExp'],
    ['a rule that is a pattern', { rules: ['x'] }, 'rules[0] needs a name and a match: RegExp'],
    ['a rule without a name', { rules: [{ name: 'a', match: /x/ }, { match: /x/ }] }, 'rules[1] needs a name and a match: RegExp'],
    ['a rule without a pattern', { rules: [{ name: 'a', match: 'x' }] }, 'rules[0] needs a name and a match: RegExp'],
    ['a level below 1', { rules: [{ name: 'a', match: /x/, level: 0 }] }, 'rules[0].level must be 1 to 6, or a function'],
    ['a level above 6', { rules: [{ name: 'a', match: /x/, level: 7 }] }, 'rules[0].level must be 1 to 6, or a function'],
    ['half a level', { rules: [{ name: 'a', match: /x/, level: 1.5 }] }, 'rules[0].level must be 1 to 6, or a function'],
    ['a count in words', { rules: [{ name: 'a', match: /x/, minMatches: '3' }] }, 'rules[0].minMatches must be a number from 0'],
    ['a count below 0', { rules: [{ name: 'a', match: /x/, maxMatches: -1 }] }, 'rules[0].maxMatches must be a number from 0'],
    ['a title that is no text', { rules: [{ name: 'a', match: /It/, title: () => 5 }] }, 'the title of rule a must be a string, got 5'],
  ])('%s among the options', (_, opts, message) => expect(refused('It began.', opts)).toBe(`invalid_input: ${message}`))

  it('but not the smallest and largest that are allowed', () => {
    for (const rule of [{ level: 1 }, { level: 6 }, { minMatches: 0 }, { maxMatches: 0 }]) expect(refused('It began.', { rules: [{ name: 'a', match: /x/, ...rule }] })).toBe('nothing')
  })

  it('a list of chapters from a mode that looks for none', () => {
    expect(() => findChapters('It began.', { chapters: 'per-part' })).toThrow(expect.objectContaining({ code: 'invalid_input', message: "chapters mode 'per-part' does not look for headings" }))
  })
})

describe('rules of the caller', () => {
  it('name the chapters they find, wherever the pattern begins to look', () => {
    const text = 'Day 1\n\nIt began.\n\nDay 2\n\nIt went on.\n\nDay 3\n\nIt ended.'
    for (const flags of ['', 'g', 'y', 'gy']) expect(included(text, { chapters: { match: new RegExp('Day', flags) } }).map(({ title, rule }) => `${rule} ${title}`)).toEqual(['custom Day 1', 'custom Day 2', 'custom Day 3'])
    const heard: unknown[] = []
    findChapters([{ name: 'days.txt', text }], { chapters: 'headings', rules: [{ name: 'day', match: /^Day/, minMatches: 5 }], onWarning: (warning) => heard.push(warning) })
    expect(heard).toEqual([{ code: 'weak_rule_skipped', message: 'rule day matched 3 line(s), below its consistency threshold of 5; not used', path: 'days.txt' }])
  })
})

describe('bytes', () => {
  afterEach(() => void vi.unstubAllGlobals())
  const read = (bytes: number[], encoding?: string) => {
    const heard: string[] = []
    const { chapters } = textToSpec([{ name: 'a', bytes: new Uint8Array(bytes) }], { chapters: 'none', encoding, onWarning: ({ code, message }) => void (/utf16|decod/.test(code) && heard.push(message)) })
    return [(chapters[0].content as { text: string }).text, ...heard]
  }

  it('have a byte-order mark only where all of it is there', () => {
    expect(read([0xff, 0x41, 0x42, 0x43], 'windows-1252')).toEqual(['\u00ffABC'])
    expect(read([0xfe, 0x41, 0x42, 0x43], 'windows-1252')).toEqual(['\u00feABC'])
    expect(read([0xef, 0x41, 0x42], 'windows-1252')).toEqual(['\u00efAB'])
    expect(read([0xef, 0xbb, 0x42], 'windows-1252')).toEqual(['\u00ef\u00bbB'])
    expect(read([0xef, 0x41, 0xbf], 'windows-1252')).toEqual(['\u00efA\u00bf'])
    expect(read([0xef, 0xbb, 0xbf, 0xc3, 0xa9], 'windows-1252')).toEqual(['\u00e9'])
    expect(read([0xff, 0xfe, 0x41, 0x00], 'windows-1252')).toEqual(['A'])
    expect(read([0xfe, 0xff, 0x00, 0x41], 'windows-1252')).toEqual(['A'])
  })

  it('that do not fit the encoding are counted', () => {
    expect(read([0x41, 0x00, 0x42, 0x00])[1]).toBe('2 character(s) did not decode as UTF-8; the file looks like UTF-16 without a byte-order mark (see the encoding option)')
    expect(read([0x41, 0xff, 0x00, 0x42])[1]).toBe('2 character(s) did not decode as UTF-8; the file may use another encoding (see the encoding option)')
    expect(read([0x41, 0x00, 0x42], 'utf-16le')).toEqual(['A', 'odd byte length; the trailing byte was dropped'])
  })

  it('need a decoder of the platform for old encodings, and say so', () => {
    const message = (encoding: string) => {
      try {
        return read([0xe9], encoding)[0]
      } catch (error) {
        const { code, message, cause } = error as Error & { code: string }
        return [code, message, cause instanceof Error]
      }
    }
    expect(message('klingon')).toEqual(['unsupported_encoding', 'encoding "klingon" is not supported by this runtime\'s TextDecoder; supply opts.decode (a)', true])
    vi.stubGlobal('TextDecoder', undefined)
    expect(message('windows-1252')).toEqual(['unsupported_encoding', 'encoding "windows-1252" requested but this runtime has no TextDecoder; supply opts.decode (a)', false])
  })

  it('and text may begin with signs that nobody sees', () => {
    for (const sign of ['\ufeff', '\u200b', '\ufeff\u2060', '\n\u200b']) expect(titles(`${sign}# One\n\nIt began.\n\n\u200b# Two\n\nIt ended.`)).toEqual(['One', 'Two'])
    expect(textToSpec('It\u001cbegan.', { chapters: 'none' }).chapters[0].content).toEqual({ text: 'It began.' })
  })
})

describe('the notices of Project Gutenberg', () => {
  const strip = (text: string) => {
    const heard: string[] = []
    const { chapters } = textToSpec([{ name: 'a.txt', text }], { stripBoilerplate: true, chapters: 'none', onWarning: ({ code, message }) => void (code === 'boilerplate_stripped' && heard.push(message.replace('Project Gutenberg ', ''))) })
    return [(chapters[0].content as { text: string }).text.trim(), ...heard]
  }
  const START = '*** START OF THE PROJECT GUTENBERG EBOOK THE MILL ***'
  const END = '*** END OF THE PROJECT GUTENBERG EBOOK THE MILL ***'

  it('go, with the name of the book on several lines', () => {
    expect(strip(`Terms.\n${START}\n\nOne\ntwo.\n${END}\nLicense.`)).toEqual(['One\ntwo.', 'header removed (lines 1-2)', 'footer removed (lines 6-7)'])
    expect(strip(`*** START OF THE PROJECT GUTENBERG EBOOK THE\nOLD MILL ***\nOne.`)).toEqual(['One.', 'header removed (lines 1-2)'])
    // the marks at the end are lost, so nobody knows where the name ends
    expect(strip(`*** START OF THE PROJECT GUTENBERG EBOOK\n\nOne *\ntwo ***\nthree.`)).toEqual(['One *\ntwo ***\nthree.', 'header removed (lines 1-1)'])
    expect(strip(`*** START OF THE PROJECT GUTENBERG EBOOK\nOne *\ntwo.`)).toEqual(['One *\ntwo.', 'header removed (lines 1-1)'])
  })

  it('go no further than a name does, and may be all there is', () => {
    expect(strip(`*** START OF THE PROJECT GUTENBERG EBOOK\nOne\ntwo\nthree\nfour ***`)).toEqual(['One\ntwo\nthree\nfour ***', 'header removed (lines 1-1)'])
    expect(() => strip('Terms.\n*** START OF THE PROJECT GUTENBERG EBOOK')).toThrow(expect.objectContaining({ code: 'empty_input' }))
  })

  it('go once for each book of a file, and stay out of the text between', () => {
    expect(strip(`${START}\nOne.\n${END}\nLicense.\n${START}\nTwo.\n${END}\nLicense.`)).toEqual(['One.\n\nTwo.', 'header removed (lines 1-1)', 'footer and next header removed (lines 3-5)', 'footer removed (lines 7-8)'])
  })

  it('go without a header, if there is text before them, and only the first counts', () => {
    expect(strip(`One.\n${END}\nLicense.\n${END}\nMore.`)).toEqual(['One.', 'footer removed (lines 2-5)'])
    expect(strip(`\n  \n${END}\nOne.`)).toEqual([`${END}\nOne.`])
  })
})

describe('chapters of an EPUB whose contents list is of no use', () => {
  let salt = 0
  /** About `length` characters, in which no two paragraphs are alike. */
  const body = (length: number, each = 600) => Array.from({ length: Math.ceil(length / each) }, () => p(Array.from({ length: Math.floor(each / 50) }, () => `The road went on over hill ${(++salt * 7919) % 100003}, past ${(salt * 104729) % 1000003} trees. `).join(''))).join('')
  const p = (text: string) => `<p>${text}</p>`
  const epub = (docs: string[], nav: [label: string, href: string][] = [['Start', 'd0.xhtml']]) => {
    const html = (text: string) => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>P</title></head><body>${text}</body></html>`
    const item = (id: string, more = '') => `<item id="${id}" href="${id}.xhtml" media-type="application/xhtml+xml"${more}/>`
    return parse(makeZip({
      mimetype: 'application/epub+zip',
      'META-INF/container.xml': CONTAINER_XML,
      'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language></metadata><manifest>${item('nav', ' properties="nav"')}${docs.map((_, i) => item(`d${i}`)).join('')}</manifest><spine>${docs.map((_, i) => `<itemref idref="d${i}"/>`).join('')}</spine></package>`,
      'OEBPS/nav.xhtml': html(`<nav epub:type="toc"><ol>${nav.map(([label, href]) => `<li><a href="${href}">${label}</a></li>`).join('')}</ol></nav>`),
      ...Object.fromEntries(docs.map((doc, i) => [`OEBPS/d${i}.xhtml`, html(doc)])),
    }))
  }
  const names = (docs: string[], nav?: [string, string][]) => epub(docs, nav).chapters().map(({ title }) => title)
  const all = (titles: readonly string[], length = 14_000) => titles.map((title) => p(title) + body(length)).join('')

  it('count on where the first volume ended, and have a prologue', () => {
    const numbers = range(10, 21).filter((n) => n !== 23).map(String)
    expect(names([p('A Novel') + all(['Prologue', ...numbers])])).toEqual(['Start', 'Prologue', ...numbers])
  })

  it('stand among tables, pictures, empty paragraphs, and sentences about chapters', () => {
    const between = `<table><tr><td>Chapter 7</td></tr></table><p></p><figure><img src="a.png" alt=""/><figcaption>Chapter 8</figcaption></figure>${p('Chapter 3 of the book that he had read as a boy in the old house by the river says nothing at all about this.')}`
    expect(names([p('A Novel') + numbered(9).map((title) => p(title) + body(7000) + between + body(7000)).join('')])).toEqual(['Start', ...numbered(9)])
  })

  it('begin behind a printed list, also where the first title ends it', () => {
    const [front, first] = epub([p('Contents') + numbered(9).map(p).join('') + all(numbered(9))]).chapters()
    expect(front.text).toBe(['Contents', ...numbered(9)].join('\n\n'))
    expect(first.text).toMatch(/^Chapter 1\n\nThe road/)
  })

  it('take the last of two titles that are too long together', () => {
    const part = 'PART ONE: In which the Miller Goes to the Town by the Sea'
    const first = 'Chapter 1: In which He Comes to the Old House by the River'
    expect(names([p(part) + all([first, ...numbered(9).slice(1)])])).toEqual([first, ...numbered(9).slice(1)])
  })

  it('are looked for where a list puts most of the book in one place, but no list is left out that does its work', () => {
    expect(names([body(18_000), all(numbered(9))], [['Preface', 'd0.xhtml'], ['The Book', 'd1.xhtml']])).toEqual(['Preface', ...numbered(9)])
    // two halves, though one has nine tenths of the paragraphs
    const halves = numbered(5).map((title) => p(title) + body(13_000, 6000)).join('') + numbered(5).map((title, i) => `<p${i === 0 ? ' id="b"' : ''}>${title}</p>${body(13_000, 120)}`).join('')
    expect(names([halves], [['One', 'd0.xhtml'], ['Two', 'd0.xhtml#b']])).toEqual(['One', 'Two'])
  })

  it('are not taken from a few headings at the front of a long text', () => {
    const book = epub([all(numbered(4), 6000) + body(130_000)])
    expect(book.chapters().map(({ title }) => title)).toEqual(['Start'])
    expect(book.warnings.map(({ message }) => message)).toEqual(['the contents list puts 100% of the book in one chapter, and nothing in the text shows where others start'])
    const lost = epub([all(numbered(9))], [])
    expect(lost.chapters()).toHaveLength(9)
    expect(lost.warnings.map(({ message }) => message)).toContain('there is no working contents list, and one file holds 100% of the book; chapters were found in the text instead')
  })

  it('are files only if most begin with a title, and if they differ in length', () => {
    const lengths = range(30).map((i) => 4000 + ((i * 7) % 11) * 1500)
    expect(names(lengths.map((length, i) => (i % 3 === 1 ? p(`Mill ${'abcdefghijklmnopqrstuvwxyzABCD'[i]}`) : '') + body(length)))).toEqual(['Start'])
    expect(names(range(12).map((i) => p(`Mill ${'abcdefghijkl'[i - 1]}`) + body(12_000)))).toEqual(['Start'])
  })

  it('are where the links of a contents page lead, but not the links in the text', () => {
    const list = NAMES.map((name, i) => p(`<a href="d0.xhtml#x${i}">${name}</a>`)).join('')
    const linked = NAMES.map((name, i) => `<p id="x${i}">${name}</p>${body(14_000)}`).join('')
    expect(names([p('A Novel') + list + linked])).toEqual(['Start', ...NAMES])
    const seen = numbered(9).map((title, i) => `${p(title)}${body(4000)}<p>As will be told <a href="d0.xhtml#x${i}">of ${NAMES[i % 8]}, ${i}</a> by those who had been there long before.</p>${body(3000)}<p id="x${i}">He slept.</p>${body(7000)}`).join('')
    expect(names([p('A Novel') + seen])).toEqual(['Start', ...numbered(9)])
  })

  it('are found from a list without links that stands behind a preface', () => {
    const list = (titles: readonly string[]) => p(titles.join('<br/>'))
    expect(names([body(13_000) + list(NAMES) + all(NAMES, 15_000)])).toEqual(['Start', ...NAMES])
    const numbers = range(7, 1914).map((year) => `Winter ${year}`)
    expect(names([p('A Novel') + list(numbers) + all(numbers, 16_000)]).slice(1)).toEqual(numbers)
    // a title that comes again, twice, in its own chapter
    const again = NAMES.map((name) => p(name) + body(7000) + (name === 'Night' ? p(name) + body(3000) + p(name) : '') + body(7000)).join('')
    expect(names([p('A Novel') + list(NAMES) + again]).slice(1)).toEqual(NAMES)
    // the persons of a play, some of whom speak often
    const minor = ['A SERVANT.', 'THE DOCTOR.', 'A SOLDIER.', 'THE BAKER.', 'A PRIEST.', 'THE MAYOR.']
    const acts = minor.map((who) => range(12).map((i) => p(['ANN.', 'BO.'][i % 2]) + body(1200)).join('') + p(who) + body(600)).join('')
    expect(names([list([...minor, 'ANN.', 'BO.']) + acts + body(20_000)])).toEqual(['Start'])
  })

  it('have names that stand at the start of their first paragraph, in old Chinese books', () => {
    const story = '道路翻過山丘沒有人說起那裡發生的事情，夜晚漫長而寒冷，河邊的老房子又黑又空。'
    const text = (salt: number) => p(Array.from({ length: 240 }, (_, i) => `${story}${(salt * 977 + i * 7919) % 100003}`).join(''))
    const one = '一二三四五六七八九十'.split('').map((n) => [`第${n}則 小乞兒真心孝義`, `第${n}則 櫳翠庵茶品梅花雪 怡紅院劫遇母蝗蟲`, `第${n}則 客人`, `第${n}則 小乞兒真心孝義`])
    // what follows is a title only where it is as long as a first line of some length
    const after = ['', '', '山路 ', '山路漫長 ']
    for (const kind of [0, 1, 2, 3]) {
      const body = one.map((titles, i) => p(`${titles[kind]} ${after[kind]}${story.repeat(8)}`) + text(i) + p(`第${i + 1}則說的是這條路，${story.repeat(8)}`)).join('')
      expect(names([p('小說') + body])).toEqual(['Start', ...one.map((titles) => titles[kind])])
    }
  })
})

describe('what stands beside the chapters', () => {
  it('is no list once the text begins: its first part stays', () => {
    const list = ['PART ONE', 'Chapter 1', 'Chapter 2', 'PART TWO', 'Chapter 3', 'Chapter 4']
    const text = (names: readonly string[]) => names.map((name) => (name.startsWith('PART') ? name : plain([name]))).join('\n\n')
    expect(titles(`${list.join('\n')}\n\n${text(list)}`)).toEqual(list)
    // the parts of each volume have the same names
    const volumes = ['VOLUME I', 'PART I', 'PART II', 'VOLUME II', 'PART I', 'PART II']
    expect(titles(`${volumes.join('\n')}\n\n\n${volumes.map((name) => (name.startsWith('V') ? name : plain([name]))).join('\n\n')}`)).toEqual(volumes)
    // the numbers of each part start again
    const again = list.map((name) => name.replace('3', '1').replace('4', '2'))
    expect(titles(`${again.join('\n')}\n\n${text(again)}`)).toEqual(again)
  })

  it('is no chapter where Project Gutenberg marks the ends of the book', () => {
    const marked = (names: string[], gap: number) => page([0, 'A Tale'], [2, '*** START OF THE PROJECT GUTENBERG EBOOK A TALE ***'], ...names.flatMap((name): [number, string][] => [[gap, name], [1, prose(3000)]]), [2, '*** END OF THE PROJECT GUTENBERG EBOOK A TALE ***'], [1, 'START: FULL LICENSE'], [1, prose(900)], [1, 'PLEASE READ THIS'], [1, prose(900)])
    for (const names of [['SNOW', 'RAIN', 'WIND'], ['The Snow', 'The Rain', 'The Wind', 'The Sun']]) for (const gap of [1, 4]) expect(titles(marked(names, gap)).filter((title) => /GUTENBERG|LICENSE|PLEASE/.test(title))).toEqual([])
  })

  it('does not depend on empty lines above the first title', () => {
    const shouts = ['ALL RIGHTS KEPT', 'NO ENTRY HERE', 'KEEP OUT', 'WAY IN']
    const book = page(...NAMES.flatMap((name, i): [number, string][] => [[4, name], [1, prose(2500)], ...(i > 1 && i < 6 ? [[1, shouts[i - 2]], [1, prose(500)]] satisfies [number, string][] : [])]))
    expect(titles(book)).toEqual(NAMES)
    expect(titles('\n\n\n\n\n' + book)).toEqual(NAMES)
  })

  it('has marks that belong to words within a title', () => {
    expect(titles(range(6).map((i) => `**Moon Inn** - Chapter ${i}: **The Guest**\n\n${prose(1500)}`).join('\n\n'))).toEqual(range(6).map((i) => `**Moon Inn** - Chapter ${i}: **The Guest**`))
  })
})

