// The forms plain text comes in: what names the book, where a paragraph ends, and
// which spaces matter. Found by a review with invented texts.
import { describe, expect, it } from 'vitest'
import { blocksToText } from '../src'
import { findChapters, MD_HEADING_RULE, textToBook, textToSpec, type TextIngestOptions } from '../src/read/text'
import type { Block } from '../src/types'

const PROSE = 'The road went on over the hill and nobody spoke of what had happened there. '
const body = (length = 1600) => PROSE.repeat(Math.ceil(length / PROSE.length)).trim()
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
type Input = Parameters<typeof textToSpec>[0]
const titles = (input: Input, options?: TextIngestOptions) => {
  const spec = textToSpec(input, options)
  return [spec.metadata.title, ...spec.chapters.map(({ title }) => title)]
}
const found = (text: string) => findChapters(text).filter((c) => c.include).map((c) => c.title)
const paragraphs = (text: string, options?: TextIngestOptions): string[] => {
  const book = textToBook(text, { metadata: { title: 'T' }, chapters: 'none', ...options })
  return book.spine.flatMap((_, i) => book.blocks(i)).map((block: Block) => blocksToText([block]))
}

describe('the title of the book', () => {
  const chapter = (title: string) => `# ${title}\n\n${body()}`

  it('is not taken from the first of several chapters', () => {
    expect(titles(['Dawn', 'Noon', 'Dusk'].map(chapter).join('\n\n'))).toEqual(['Untitled', 'Dawn', 'Noon', 'Dusk'])
    expect(titles(['Dawn', 'Noon'].map((name) => ({ name: `${name}.md`, text: chapter(name) })))).toEqual(['Untitled', 'Dawn', 'Noon'])
  })

  it('is not that of a first chapter which is short', () => {
    expect(titles(`# The Storm\n\n${body(300)}\n\n${chapter('Dawn')}\n\n${chapter('Dusk')}`)[0]).toBe('Untitled')
  })

  it('stands above them with next to nothing between', () => {
    expect(titles(`# My Book\n\nby Ann\n\n${chapter('Dawn')}\n\n${chapter('Dusk')}`)).toEqual(['My Book', 'My Book', 'Dawn', 'Dusk'])
    expect(titles(`# My Book\n\n${chapter('Chapter 1')}\n\n${chapter('Chapter 2')}`)).toEqual(['My Book', 'Chapter 1', 'Chapter 2'])
  })

  it.each(['Dedication', 'Contents', 'Copyright', 'Notes', 'Appendix', 'About the Author', 'Prologue', '目次'])('is not "%s"', (title) => {
    expect(titles(`# ${title}\n\nFor Ann.\n\n## Chapter 1\n\n${body()}`)).toEqual(['Untitled', title, 'Chapter 1'])
  })

  it('is no lone heading in the middle of the text', () => {
    expect(titles(`${body()}\n\n# Setting out\n\n${body()}`)[0]).toBe('Untitled')
  })

  it('comes from the list of titles when there is no other', () => {
    expect(titles('Body.', { metadata: { titles: [{ value: 'The Long Road' }] } })[0]).toBe('The Long Road')
    expect(titles('Body.', { metadata: { titles: [{ value: 'Sub', type: 'subtitle' }, { value: 'Main', type: 'main' }] } })[0]).toBe('Main')
    expect(() => titles('Body.', { metadata: { titles: [{ value: 5 as unknown as string }] } })).toThrow('metadata.titles')
  })

  it('comes from the file name, whose hyphens stand for spaces unless it has spaces', () => {
    const named = (name: string) => titles([{ name, text: 'Body.' }])[0]
    expect(['Pride-and-Prejudice.txt', 'A-Tale_of-Two-Cities.txt', 'my-first-novel.txt', 'Novel-01.txt', 'Jean-Christophe 1.txt', 'a_b - c.txt'].map(named)).toEqual(['Pride and Prejudice', 'A Tale of Two Cities', 'my first novel', 'Novel 01', 'Jean-Christophe 1', 'a b c'])
    expect(['My Books/my-novel.txt', 'vol 1 -- the end-.txt'].map(named)).toEqual(['my novel', 'vol 1 the end'])
    expect(named(`a${'-'.repeat(50_000)}X.txt`)).toBe('a X')
  })

  it('may stand below a line or two, such as who wrote it', () => {
    expect(titles(`A story by Ann\n\n# The Long Road\n\n${body()}`)).toEqual(['The Long Road', 'The Long Road', 'Part 2'])
  })

  it('has no characters that XML cannot hold', () => {
    expect(titles('Body.', { metadata: { title: '\u0001\u0002' } })[0]).toBe('Untitled')
    expect(titles(`# \u0001\n\n${body()}`)).not.toContain('')
  })
})

describe('headings in Markdown', () => {
  it('may be closed with # as well', () => {
    expect(titles('# My Book #\n\n## Dawn ##\n\nBody.\n\n## In C#\n\nBody.')).toEqual(['My Book', 'Dawn', 'In C#'])
  })

  it('are not comments in indented code', () => {
    expect(titles(`## Setup\n\n${body()}\n\n    # install the tools\n    make\n\n## Use\n\n${body()}`)).toEqual(['Untitled', 'Setup', 'Use'])
    expect(titles('## Setup\n\nRun:\n\n    # install\n    make\n    # check\n    make test\n\n## Use\n\n    # start\n    run')).toEqual(['Untitled', 'Setup', 'Use'])
  })

  it('are headings also where the whole text is indented', () => {
    const text = `# Setup\n\n${body()}\n\n# Use\n\n${body()}`
    expect(titles(text.replace(/^(?=.)/gm, '    '))).toEqual(titles(text))
    // but for the first line, or an example between fences
    expect(titles(text.replace(/^(?=.)/gm, '    ').trimStart())).toEqual(titles(text))
    expect(titles(`\`\`\`\n# a comment\n\`\`\`\n\n${text.replace(/^(?=.)/gm, '    ')}`).slice(-1)).toEqual(['Use'])
  })

  it('keep the fence of code below them', () => {
    expect(paragraphs('## Two\n~~~\ncode\n~~~\n', { chapters: 'headings' }).at(-1)).toBe('~~~ code ~~~')
  })

  it('leave their underline behind', () => {
    const text = range(4).map((i) => `Chapter ${i}\n=========\n\n${body()}`).join('\n\n')
    expect(blocksToText(textToBook(text).blocks(0))).not.toContain('==')
    expect(findChapters(text)).toHaveLength(4)
  })

  it('refuse a rule whose title is not text', () => {
    const rules = [{ ...MD_HEADING_RULE, name: 'mine', title: () => undefined as unknown as string }]
    expect(() => textToSpec('# a\n\nb', { rules })).toThrow('the title of rule mine must be a string')
  })
})

describe('a contents page that tells what is in each chapter', () => {
  const roman = ['I', 'II', 'III', 'IV', 'V']
  const summary = `${PROSE.repeat(4)}— Of the hill. — Of the road.`
  const book = (length: number) => `Foreword\n\n${body()}\n\n${roman.map((n) => `Chapter ${n}.\n\n${summary}`).join('\n\n')}\n\n\n${roman.map((n) => `${n}.\n\nON THE ROAD ${n}\n\n${body(length)}`).join('\n\n\n')}`

  it('does not stand for the chapters, which have only numerals', () => {
    expect(found(book(6000))).toEqual(['Foreword', ...roman.map((n) => `${n}. ON THE ROAD ${n}`)])
  })

  it('lists as many as there are', () => {
    const story = (n: string) => `${n}.\n\n${body(6000)}`
    const text = `${roman.map((n) => `Chapter ${n}.\n\n${body(1700)}`).join('\n\n')}\n\n\n${[...roman, 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'].map(story).join('\n\n\n')}`
    expect(found(text).slice(0, 5)).toEqual(roman.map((n) => `Chapter ${n}.`))
  })

  it('is no such page if it is as long as they are', () => {
    expect(found(book(1600)).slice(1, 6)).toEqual(roman.map((n) => `Chapter ${n}.`))
  })
})

describe('paragraphs', () => {
  const inGroups = (line: (i: number) => string) => range(12).map((i) => range(8).map((k) => line(i * 8 + k)).join('\n')).join('\n\n')

  it.each([
    ['Chinese', (i: number) => `他${'走'.repeat(i % 17)}了。${'天'.repeat((i * 7) % 23)}黑了。`],
    ['Japanese', (i: number) => `「${'は'.repeat(i % 13)}い。」${'彼'.repeat((i * 5) % 19)}は言った。`],
    ['Hindi', (i: number) => `${'वह चला '.repeat((i % 9) + 1)}गया। ${'फिर '.repeat((i * 5) % 11)}लौटा।`],
    ['Urdu', (i: number) => `${'وہ چلا '.repeat((i % 9) + 1)}گیا۔ ${'پھر '.repeat((i * 5) % 11)}آیا؟`],
    ['Arabic', (i: number) => `${'ذهب '.repeat((i % 9) + 1)}الرجل. ${'ثم '.repeat((i * 5) % 11)}عاد.`],
  ])('are the lines of a web novel in %s', (_name, line) => {
    expect(paragraphs(inGroups(line))).toHaveLength(96)
  })

  it('join wrapped lines of Chinese without a space', () => {
    const line = '山路走过山头没有人说起那里发生过什么事情大家都不说话只是走着路'
    expect(paragraphs(range(6).map(() => `${line}\n${line}\n${line}。`).join('\n\n'))).toEqual(range(6).map(() => `${line.repeat(3)}。`))
  })

  it('keep the lines of Chinese and Japanese apart that were not wrapped', () => {
    expect(paragraphs('床前明月光\n疑是地上霜\n舉頭望明月\n低頭思故鄉')).toEqual(['床前明月光 疑是地上霜 舉頭望明月 低頭思故鄉'])
    expect(paragraphs('登場人物\n張三\n李四\n王五')).toEqual(['登場人物 張三 李四 王五'])
    const line = '山路走過山頭沒有人說起那裡發生過什麼事情大家都不說話'
    expect(paragraphs(range(6).map((i) => `第${i}天\n${line}\n${line}。`).join('\n\n'))[0]).toBe(`第1天 ${line}${line}。`)
  })

  it('join lines of Chinese that were wrapped narrow, or by their width on the screen', () => {
    const han = '山路走過山頭沒有人說起那裡發生過什麼事情大家都不說話只是走著路天黑了下來'
    const prose = '山路走過山頭。沒有人說起那裡發生過什麼事情，大家都不說話，只是走著路。天黑了下來。'
    expect(paragraphs(prose.match(/.{1,12}/gu)!.join('\n'))).toEqual([prose])
    expect(paragraphs(range(5).map((i) => prose.slice(i, i + 12)).join('\n'))[0]).not.toContain(' ')
    expect(paragraphs([han.slice(0, 20), `他說 ${'hello and good day to '.slice(0, 22)}你好你好你好`, han.slice(3, 23), han.slice(5, 25)].join('\n'))[0]).toMatch(/你好山路|你好\p{sc=Han}{20}/u)
    // a passage that is narrower than the rest of the book
    expect(paragraphs(`${han}\n${han}\n\n${han.slice(0, 20)}\n　${han.slice(20, 38)}`)[1]).toBe(han.slice(0, 38))
  })

  it('keep lists of names, and poems, in Chinese and Japanese apart', () => {
    for (const lines of [
      ['山田太郎は主人公の友人', '鈴木花子は主人公の母親'],
      ['山田太郎　主人公の友人', '鈴木花子　主人公の母親', '佐藤次郎　隣の家の主人'],
      ['はるのやまべにはなさきて', 'なつのかわらにほたるとび', 'あきのそらにはつきたかく'],
      ['山路走過山頭沒有人說起那裡發生過什麼，天黑了下來。', '河邊的老房子又黑又空再也沒有人回來，夜晚很漫長。'],
    ]) expect(paragraphs(lines.join('\n'))).toEqual([lines.join(' ')])
  })

  it('are joined fast, however long they are', () => {
    const start = performance.now()
    expect(paragraphs('山路走過山頭沒有人說起那裡發生過什麼事情大家都不說話\n'.repeat(80_000))[0]).not.toContain(' ')
    expect(performance.now() - start).toBeLessThan(5000)
  })

  it('begin at the two wide spaces of Chinese', () => {
    const line = '山路走過山頭沒有人說起那裡發生過什麼事情'
    expect(paragraphs(range(12).map(() => `　　${line}\n${line}。`).join('\n'))).toEqual(range(12).map(() => `${line}${line}。`))
  })

  it('begin at an indent when there are no empty lines', () => {
    const wrapped = 'The road went on over the hill and nobody\nspoke of what had happened there.'
    for (const indent of ['  ', '\t', '    ']) expect(paragraphs(range(9).map(() => indent + wrapped).join('\n'))).toEqual(range(9).map(() => wrapped.replace('\n', ' ')))
  })

  it('are the items of a list', () => {
    expect(paragraphs('To buy:\n- bread\n- milk, the kind\n  that keeps\n- salt')).toEqual(['To buy:', '- bread', '- milk, the kind that keeps', '- salt'])
    expect(paragraphs('1. Go in.\n2. Sit down.')).toEqual(['1. Go in.', '2. Sit down.'])
    expect(paragraphs('To buy\n- bread\n- milk')).toEqual(['To buy', '- bread', '- milk'])
    for (const marks of [['-', '-', '-'], ['*', '*', '*'], ['1.', '2.', '3.']]) {
      expect(paragraphs(['We need the following things for it', ...marks.map((mark) => `${mark} two cups of flour, sifted well`)].join('\n'))).toHaveLength(4)
    }
    expect(paragraphs('To buy - today\n- bread\n- milk')).toHaveLength(3)
    expect(paragraphs('We need the following - all of it today\n- bread\n- milk\n- salt')).toHaveLength(4)
    expect(paragraphs('======== After the end ========\n1) I wrote this in the spring.\n2) There will be more.')).toHaveLength(3)
    // a dash or a number that begins a line by chance
    expect(paragraphs('Lieber Hans, ich komme am Morgen des Tages am\n1. Mai an und fahre erst am\n2. Mai wieder ab.')).toHaveLength(1)
    expect(paragraphs('Lieber Hans,\nich komme am Morgen des Tages am\n3. Mai an und fahre erst am\n4. Mai wieder ab.')).toHaveLength(1)
    expect(paragraphs('It rained - it always rained here\n- and they said little. He waited\n- not long - and then he left them')).toHaveLength(1)
    expect(paragraphs('the road, long as it was,\n- and it was long\n- went on')).toHaveLength(1)
    expect(paragraphs('They came in the year of\n12. Nobody knows more of it, nor of\n40. The end.')).toHaveLength(1)
  })

  it('do not begin at a dash or number that the wrapping put first', () => {
    // each line is as full as the next word allows
    const wrap = (text: string, width = 60) => text.split(' ').reduce((lines, word) => (lines[lines.length - 1].length + 1 + word.length > width ? [...lines, word] : [...lines.slice(0, -1), `${lines[lines.length - 1]} ${word}`.trim()]), ['']).join('\n')
    const said = range(40).map((i) => `— Is it ${'very '.repeat(i % 6)}far? — Not in the ${i}. year.`).join(' ')
    expect(paragraphs(wrap(said))).toEqual([said])
    expect(wrap(said)).toMatch(/\n—/)
    const speakers = range(20).map((i) => `— Is it ${'very '.repeat(i % 6)}far?\n— ${PROSE.repeat(2).trim()}`.split('\n').map((line) => wrap(line)).join('\n')).join('\n')
    expect(paragraphs(speakers)).toHaveLength(40)
  })

  it('are the full lines of a list in a wrapped book, if there are three', () => {
    const full = (start: string) => `${start} ${'road and hill '.repeat(9)}`.slice(0, 70).trimEnd().padEnd(70, 'x')
    const story = range(30).map(() => [full('The'), full('went'), 'to the end.'].join('\n')).join('\n\n')
    const list = (n: number) => range(n).map((i) => full(`${i}.`)).join('\n')
    expect(paragraphs(`${story}\n\n${list(3)}`)).toHaveLength(33)
    // two may be dates that the wrapping put first
    expect(paragraphs(`${story}\n\n${full('We')}\n${full('3.')}\n${full('4.')}`)).toHaveLength(31)
  })

  it('do not begin at indents that mean something else', () => {
    // a line that goes on below, verses, and a text that has empty lines
    expect(paragraphs(range(9).map((i) => `term ${i} is explained by\n    what is said of it`).join('\n'))).toHaveLength(1)
    expect(paragraphs(range(9).map(() => '    A road went over\n    the hill and down.').join('\n'))).toHaveLength(1)
    expect(paragraphs(range(9).map((i) => `Day ${i} was cold.\n  The road went on.\nIt ended.`).join('\n\n'))).toHaveLength(9)
  })

  it('are lines that no page is wide enough for', () => {
    const line = 'the road went on over the hill '.repeat(8).trim()
    expect(paragraphs(range(6).map(() => line).join('\n'))).toHaveLength(6)
  })

  it('end at the line ends of other systems', () => {
    expect(paragraphs('One.\u0085\u0085Two.\u2029\u2029Three.\u2028\u2028Four.')).toEqual(['One.', 'Two.', 'Three.', 'Four.'])
  })

  it('keep the spaces that a language needs', () => {
    for (const lineBreaks of ['space', 'preserve'] as const) {
      expect(paragraphs('Quoi\u202f?  10\u00a0000  francs', { lineBreaks })).toEqual(['Quoi\u202f? 10\u00a0000 francs'])
    }
  })
})

describe('the result', () => {
  it('gives the chapters that the caller chose, however long they are', () => {
    const text = range(40).map((i) => `Chapter ${i}\n\n${body(4000)}`).join('\n\n')
    expect(textToBook(text).chapters()).toHaveLength(40)
    const { metadata } = textToSpec(text)
    expect(textToSpec(text, { metadata }).metadata.namedMeta).toEqual(metadata.namedMeta)
    expect(textToBook(text, { chapters: 'none' }).chapters()).toHaveLength(1)
    expect(textToBook(text, { chapters: findChapters(text).slice(0, 2) }).chapters()).toHaveLength(2)
  })

  it('shares nothing with the options', () => {
    const metadata = { title: 'T', authors: ['Ann'] }
    const spec = textToSpec('Body.', { metadata })
    spec.metadata.authors!.push('Bob')
    expect(metadata).toEqual({ title: 'T', authors: ['Ann'] })
  })
})
