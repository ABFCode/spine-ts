// Regressions from the December 2026 review: chapters cut in the wrong places,
// titles that lose words, and text decoded wrongly without a word about it.
import { describe, it, expect } from 'vitest'
import { textToBook, textToSpec, type TextIngestOptions, type TextInput } from '../src/read/text'
import { stripGutenberg } from '../src/read/text/boilerplate'
import type { Block, Warning } from '../src/types'

const PROSE = 'He walked down the long road until the evening came.'
const bytes = (s: string) => new TextEncoder().encode(s)
const utf16 = (s: string, bom = false) => new Uint8Array(Buffer.from((bom ? '\ufeff' : '') + s, 'utf16le'))

function ingest(input: TextInput, opts: TextIngestOptions = {}) {
  const warnings: Warning[] = []
  const spec = textToSpec(input, { ...opts, onWarning: (w) => warnings.push(w) })
  return { title: spec.metadata.title, chapters: spec.chapters.map((c) => c.title), spec, warnings, codes: warnings.map((w) => w.code) }
}
const chapters = (input: TextInput, opts?: TextIngestOptions) => ingest(input, { metadata: { title: 'T' }, ...opts }).chapters
const text = (input: TextInput, opts?: TextIngestOptions) => textToBook(input, opts).chapters().map((c) => c.text).join('\n\n')

describe('weak heading patterns across several files', () => {
  let page = 1
  const paginated = Array.from({ length: 10 }, (_, i) => ({
    name: `ch${i}.txt`,
    text: Array.from({ length: 15 }, () => `${PROSE}\n\n${page++}\n\n`).join(''),
  }))

  it('page numbers are not chapters, in one file or in ten', () => {
    expect(chapters(paginated.map((p) => p.text).join(''))).toEqual(['T'])
    expect(chapters(paginated)).toEqual(paginated.map((p) => p.name.replace('.txt', '')))
  })

  it('page numbers are not chapters when each file starts with one', () => {
    const files = paginated.map((p, i) => ({ name: p.name, text: `${900 + i}\n\n${p.text}` }))
    expect(chapters(files)).toHaveLength(10)
    expect(chapters(files)[0]).toBe('ch0')
  })

  it('one ALL-CAPS heading opening each file is a convention', () => {
    const files = Array.from({ length: 100 }, (_, i) => ({ name: `${i}.txt`, text: `THE DARK FOREST ${i}\n\n${PROSE}` }))
    expect(chapters(files.slice(0, 5))).toEqual([0, 1, 2, 3, 4].map((i) => `THE DARK FOREST ${i}`))
    expect(chapters(files)).toHaveLength(100)
    expect(chapters(files)[99]).toBe('THE DARK FOREST 99')
    expect(chapters(files.slice(0, 2))).toEqual(['0', '1'])
  })

  it('an odd shout inside each file is not', () => {
    const files = Array.from({ length: 40 }, (_, i) => ({ name: `${i}.txt`, text: `${PROSE}\n\nNO!\n\n${PROSE}` }))
    expect(chapters(files)).toEqual(files.map((_, i) => String(i)))
  })
})

describe('markdown headings', () => {
  it.each(['# # #', '#  #', '## * * *', '# ---'])('%s is a scene break, not a heading', (line) => {
    const input = `Chapter 1\n\n${PROSE}\n\n${line}\n\n${PROSE}\n\nChapter 2\n\n${PROSE}`
    expect(chapters(input)).toEqual(['Chapter 1', 'Chapter 2'])
    expect(text(input)).toContain(line.replace(/\s+/g, ' '))
    expect(ingest(`${PROSE}\n\n${line}\n\n${PROSE}`).title).toBe('Untitled')
  })

  it.each(['# 1', '# 第一章', '# Überall', '## 2. (Two)'])('%s is a heading', (line) => {
    expect(chapters(`${line}\n\n${PROSE}`)).toEqual([line.replace(/^#+ /, '')])
  })

  it.each([
    ['a book of chapters', '# Chapter 1: Dawn\n\nOne.\n\n# Chapter 2: Dusk\n\nTwo.', ['Chapter 1: Dawn', 'Chapter 2: Dusk']],
    ['with front matter', 'Translated by X.\n\n# Chapter 1: Dawn\n\nOne.\n\n# Chapter 2: Dusk\n\nTwo.', ['Untitled', 'Chapter 1: Dawn', 'Chapter 2: Dusk']],
    ['a lone chapter', '# Prologue\n\nOne.', ['Prologue']],
  ])('%s keeps every heading as a chapter', (_name, input, expected) => {
    const { title, chapters, spec } = ingest(input)
    expect(title).toBe('Untitled')
    expect(chapters).toEqual(expected)
    const first = spec.chapters.at(-1)!.content as Block[]
    expect(first[0]).toMatchObject({ kind: 'heading', level: 1 })
  })

  it.each([
    ['above sections', '# My Novel\n\n## Dawn\n\nOne.', ['Dawn']],
    ['above numbered chapters', '# My Novel\n\n# Chapter 1\n\nOne.\n\n# Chapter 2\n\nTwo.', ['Chapter 1', 'Chapter 2']],
    ['above unnumbered sections', '# Field Notes\n\n# Birds\n\nOne.\n\n# Trees\n\nTwo.', ['Birds', 'Trees']],
    ['that only starts like a chapter', '# Introduction to Algorithms\n\n## Sorting\n\nOne.', ['Sorting']],
  ])('a title %s names the book', (_name, input, expected) => {
    const { title, chapters } = ingest(input)
    expect(title).toBe(input.slice(2, input.indexOf('\n')))
    expect(chapters).toEqual(expected)
  })

  it('separate chapter files are chapters', () => {
    const { chapters } = ingest([{ name: 'ch01.md', text: '# Chapter 1\n\nOne.' }, { name: 'ch02.md', text: '# Chapter 2\n\nTwo.' }])
    expect(chapters).toEqual(['Chapter 1', 'Chapter 2'])
  })

  it('a file holding only a title is still a book', () => {
    expect(ingest('# Title\n')).toMatchObject({ title: 'Title', chapters: ['Title'] })
    expect(text('# Title\n')).toBe('Title')
  })
})

describe('titles from filenames', () => {
  it.each([
    ['Re:Zero.txt', 'Re:Zero'],
    ['Book #3 - The End.txt', 'Book #3 The End'],
    ['Mr. Smith', 'Mr. Smith'],
    ['Vol. 2 Start', 'Vol. 2 Start'],
    ['Chapter 10.5', 'Chapter 10.5'],
    ['What? Really.md', 'What? Really'],
    ['100% Perfect.TXT', '100% Perfect'],
    ['rips/my_novel-01.txt', 'my novel 01'],
    ['C:\\rips\\Novel.txt', 'Novel'],
  ])('%s → %s', (name, title) => {
    expect(ingest([{ name, text: PROSE }]).title).toBe(title)
  })

  it('files that differ only after a "#" keep distinct titles', () => {
    expect(chapters([{ name: 'Novel #1.txt', text: 'a' }, { name: 'Novel #2.txt', text: 'b' }])).toEqual(['Novel #1', 'Novel #2'])
  })
})

describe('decoding', () => {
  const chinese = '第一章\n\n你好'

  it.each(['gb18030', 'windows-1252', 'utf-16le', 'utf-8'])('a byte-order mark beats the label %s', (encoding) => {
    for (const input of [bytes('\ufeff' + chinese), utf16(chinese, true)]) {
      const { chapters, codes } = ingest(input, { encoding })
      expect(chapters).toEqual(['第一章'])
      expect(codes).not.toContain('lossy_decoding')
    }
  })

  it('without a mark the label still decides', () => {
    expect(ingest(new Uint8Array([0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2]), { encoding: 'gbk' }).chapters).toEqual(['第一章'])
  })

  it('says so when characters are lost', () => {
    const { warnings } = ingest([{ name: 'a.txt', bytes: new Uint8Array([0x93, 0x48, 0x69, 0x94]) }])
    expect(warnings).toContainEqual({
      code: 'lossy_decoding',
      message: '2 character(s) did not decode as UTF-8; the file may use another encoding (see the encoding option)',
      path: 'a.txt',
    })
  })

  it('recognizes unmarked UTF-16 by its NULs, and does not put them in the book', () => {
    const { warnings, chapters } = ingest(utf16('Chapter 1\n\nHello.'))
    expect(warnings.find((w) => w.code === 'lossy_decoding')?.message).toContain('UTF-16 without a byte-order mark')
    expect(chapters).toEqual(['Chapter 1'])
  })

  it('is quiet about clean text, and strips a DOS end-of-file mark', () => {
    const { codes, spec } = ingest(bytes('Chapter 1\r\n\r\nHello.\r\n\x1a'))
    expect(codes).toEqual(['chapter_break', 'title_defaulted'])
    expect(spec.chapters[0].content).toHaveLength(2)
  })
})

describe('Project Gutenberg files', () => {
  const book = (name: string) =>
    `Header ${name}\n\n*** START OF THE PROJECT GUTENBERG EBOOK ${name} ***\n\nBODY ${name}\n\n*** END OF THE PROJECT GUTENBERG EBOOK ${name} ***\n\nLicense.\n`

  it('keeps every book of a joined file', () => {
    const warnings: string[] = []
    const out = stripGutenberg(book('ONE') + book('TWO') + book('THREE'), (_c, m) => warnings.push(m), '')
    expect(out.match(/BODY \w+/g)).toEqual(['BODY ONE', 'BODY TWO', 'BODY THREE'])
    expect(out).not.toMatch(/License|Header|GUTENBERG/)
    expect(warnings).toEqual([
      'Project Gutenberg header removed (lines 1-3)',
      'Project Gutenberg footer and next header removed (lines 7-12)',
      'Project Gutenberg footer and next header removed (lines 16-21)',
      'Project Gutenberg footer removed (lines 25-28)',
    ])
  })

  it('leaves a last book without a footer whole', () => {
    const cut = book('TWO').slice(0, book('TWO').indexOf('*** END'))
    expect(stripGutenberg(book('ONE') + cut, () => {}, '')).toMatch(/BODY ONE[^]*BODY TWO/)
  })
})

describe('custom rules', () => {
  const five = [1, 2, 3, 4, 5].map((i) => `Chapter ${i}\n\nbody ${i}`).join('\n\n')
  const all = ['Chapter 1', 'Chapter 2', 'Chapter 3', 'Chapter 4', 'Chapter 5']

  it('a rule out of its bounds leaves its lines to the built-ins', () => {
    expect(chapters(five, { rules: [{ name: 'loose', match: /^chapter/i, maxMatches: 3 }] })).toEqual(all)
    expect(chapters(five, { rules: [{ name: 'rare', match: /^chapter/i, minMatches: 9 }] })).toEqual(all)
  })

  it('rules sharing a name are counted apart', () => {
    const rules = [{ name: 'r', match: /^NOTE/, minMatches: 2 }, { name: 'r', match: /^SIGN/, minMatches: 2 }]
    expect(chapters('NOTE a\n\nx\n\nSIGN b\n\ny', { rules })).toEqual(['T'])
  })

  it('a sticky pattern matches at the line start only, on every line', () => {
    expect(chapters('see Chapter 1 now\n\nx', { chapters: { match: /Chapter \d+/y } })).toEqual(['T'])
    expect(chapters(five, { chapters: { match: /Chapter \d+/gy } })).toEqual(all)
  })

  it.each([[Number.NaN, 1], [1.5, 1], [2.9, 2], [99, 6]])('a level of %s becomes h%i', (level, expected) => {
    const { spec } = ingest('X 1\n\na', { rules: [{ name: 'r', match: /^X/, level: () => level }] })
    expect((spec.chapters[0].content as Block[])[0].level).toBe(expected)
  })
})
