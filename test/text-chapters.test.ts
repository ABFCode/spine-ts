import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { findChapters, textToSpec, type FoundChapter, type TextInput, type TextIngestOptions } from '../src/read/text/index'
import { withoutPageNumber } from '../src/read/text/contents'

const PROSE = 'The road went on for many miles and nobody spoke of it again until the evening came. '.repeat(24).trim()
const book = (...blocks: string[]) => blocks.join('\n\n')
const kept = (list: readonly FoundChapter[]) => list.filter((c) => c.include).map((c) => c.title)
const found = (input: TextInput, opts?: TextIngestOptions) => kept(findChapters(input, opts))
const chapters = (n: number, name = (i: number) => `Chapter ${i}`) =>
  Array.from({ length: n }, (_, i) => [name(i + 1), PROSE]).flat()

/** Every word of a spec's chapters, in order; the title of an untitled one is not in the text. */
const wordsOf = (spec: ReturnType<typeof textToSpec>) =>
  spec.chapters
    .flatMap(({ content }) =>
      Array.isArray(content)
        ? content.map((b) => ('inlines' in b && b.inlines ? b.inlines.map((s) => ('text' in s ? s.text : '')).join('') : ''))
        : 'text' in content ? [content.text] : [],
    )
    .join(' ').split(/\s+/).filter(Boolean)

describe('contents page', () => {
  it('finds chapters no rule could: plain titles the contents page lists', () => {
    const text = book('WALDEN', 'Contents', '  Economy . . . . . 1\n  Reading . . . . . 40\n  Sounds . . . . . 52',
      'Economy', PROSE, 'Reading', PROSE, 'Sounds', PROSE)
    expect(found(text)).toEqual(['Economy', 'Reading', 'Sounds'])
  })

  it('joins a number and a title on separate lines', () => {
    const text = book('CONTENTS', 'CHAPTER I. The Period\nCHAPTER II. The Mail\nCHAPTER III. The Night Shadows',
      'CHAPTER I.\nThe Period', PROSE, 'CHAPTER II.', 'The Mail', PROSE, 'CHAPTER III.\nThe Night Shadows', PROSE)
    expect(found(text)).toEqual(['CHAPTER I. The Period', 'CHAPTER II. The Mail', 'CHAPTER III. The Night Shadows'])
  })

  it('works in other languages', () => {
    const text = book('Índice', 'El viaje\nLa casa\nEl regreso', 'El viaje', PROSE, 'La casa', PROSE, 'El regreso', PROSE)
    expect(found(text)).toEqual(['El viaje', 'La casa', 'El regreso'])
  })

  it('is ignored when the text does not follow it', () => {
    const text = book('Contents', 'Apples\nPears\nPlums\nFigs', ...chapters(3))
    expect(found(text)).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3'])
  })

  it('keeps headings it does not list', () => {
    const text = book('Contents', 'Economy\nReading\nSounds', 'Economy', PROSE, 'Reading', PROSE, 'Sounds', PROSE, 'Epilogue', PROSE)
    expect(found(text)).toEqual(['Economy', 'Reading', 'Sounds', 'Epilogue'])
  })

  it('never overrides a rule the caller wrote', () => {
    const text = book('Contents', 'Economy\nReading\nSounds', 'Economy', PROSE, 'Reading', PROSE, 'Sounds', PROSE, '@@ mine', PROSE)
    expect(found(text, { rules: [{ name: 'mine', match: /^@@ / }] })).toContain('@@ mine')
  })

  it.each([
    ['The Mail . . . . 12', 'The Mail'],
    ['The Mail.....xii', 'The Mail'],
    ['The Mail       12', 'The Mail'],
    ['Henry  V', 'Henry  V'],
    ['Chapter  12', 'Chapter  12'],
    ['Apollo 13', 'Apollo 13'],
    ['1984', '1984'],
  ])('page number of %j', (entry, title) => expect(withoutPageNumber(entry)).toBe(title))
})

describe('which headings start a chapter', () => {
  it('skips a list of chapters, wherever it stands', () => {
    const list = Array.from({ length: 5 }, (_, i) => `Chapter ${i + 1}`)
    const all = ['Chapter 1', 'Chapter 2', 'Chapter 3', 'Chapter 4', 'Chapter 5']
    expect(found(book(...list, ...chapters(5)))).toEqual(all)
    expect(found(book(...chapters(5), ...list))).toEqual(all)
  })

  it('keeps the fuller copy of a heading printed twice', () => {
    const text = book('Chapter 1', 'Chapter 1: The Storm', PROSE, 'Chapter 2: The Calm', 'Chapter 2', PROSE)
    expect(found(text)).toEqual(['Chapter 1: The Storm', 'Chapter 2: The Calm'])
  })

  it('keeps the chapters of a very short book', () => {
    expect(found('Chapter 1\n\nOne.\n\nChapter 2\n\nTwo.\n\nChapter 3\n\nThree.')).toHaveLength(3)
  })

  it('does not take shouting for chapters when there are chapter headings', () => {
    const text = book('Chapter 1', PROSE, 'NO ENTRY', PROSE, 'Chapter 2', PROSE, 'WANTED', PROSE, 'Chapter 3', PROSE, 'BEWARE', PROSE)
    expect(found(text)).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 3'])
  })

  it('does not take a signature or THE END for a chapter', () => {
    const text = book('THE STORM', PROSE, '“JOHN SMITH.”', PROSE, 'THE CALM', PROSE, 'THE DAWN', PROSE, 'THE END')
    expect(found(text)).toEqual(['THE STORM', 'THE CALM', 'THE DAWN'])
  })

  it('does not take a sentence for a chapter', () => {
    const long = 'He had read the whole of it from the first page, and for his'
    const text = book('Chapter 1', PROSE, `${long}\npart I should have been sorry if he had spoken to her\nabout it.`, PROSE)
    expect(found(text)).toEqual(['Chapter 1'])
    expect(found('La plus grande\npartie d’une vie.\n\nEt voilà.')).toEqual([])
  })

  it.each(['Capítulo primero', 'Chapitre XII', 'Erstes Kapitel', '3. Kapitel', 'CAPITOLO IV', 'Hoofdstuk 2', 'Capítulo 1º'])(
    'knows %s', (title) => expect(found(book(title, PROSE))).toEqual([title]),
  )

  it('takes acts and scenes, but not a stray sentence', () => {
    expect(found(book('ACT I', PROSE, 'SCENE II', PROSE, 'ACT II', PROSE))).toHaveLength(3)
    expect(found(book('Scene one.', PROSE))).toEqual([])
  })

  it('takes numerals that count up from I and hold real text', () => {
    expect(found(book('I', PROSE, 'II', PROSE, 'III.', PROSE, '_IV_', PROSE))).toEqual(['I', 'II', 'III.', '_IV_'])
    // sections of a chapter, one file each: the file is the chapter
    const files = [1, 2].map((n) => ({ name: `${n}.txt`, text: book('Dawn', 'I', PROSE, 'II', PROSE) }))
    expect(found(files)).toEqual([])
  })
})

describe('findChapters', () => {
  const text = book('My Book', 'Chapter 1', 'Chapter 2', 'Chapter 3', ...chapters(3))

  it('describes each heading, and the ones passed over', () => {
    const list = findChapters(text)
    expect(list.filter((c) => !c.include).map((c) => c.line)).toEqual([3, 5, 7])
    expect(list[3]).toEqual({
      title: 'Chapter 1', line: 9, part: 0, lines: 1, level: 1, include: true,
      heading: 'Chapter 1', rule: 'chapter-word', excerpt: PROSE.slice(0, 120),
    })
    expect(JSON.parse(JSON.stringify(list))).toEqual(list)
  })

  it('cuts where the edited list says', () => {
    const list = findChapters(text).filter((c) => c.include)
    list[0].title = 'The Beginning'
    list[1].include = false
    const spec = textToSpec(text, { chapters: list })
    expect(spec.chapters.map((c) => c.title)).toEqual(['Untitled', 'The Beginning', 'Chapter 3'])
    expect(JSON.stringify(spec.chapters[1].content)).toContain('Chapter 2') // now ordinary text
  })

  it('takes a chapter added by hand, with or without a line of its own', () => {
    const plain = 'Opening\n\nwords\n\nmore words'
    expect(textToSpec(plain, { chapters: [{ title: 'Opening', line: 1 }, { title: 'Added', line: 5, lines: 0 }] }).chapters)
      .toMatchObject([{ title: 'Opening' }, { title: 'Added' }])
    expect(wordsOf(textToSpec(plain, { chapters: [{ title: 'Added', line: 5, lines: 0 }] }))).toEqual(
      ['Opening', 'words', 'Added', 'more', 'words'])
  })

  it('makes one chapter of an empty list', () => {
    expect(textToSpec(text, { chapters: [] }).chapters).toHaveLength(1)
  })

  it('keeps the heading when the title was cleared', () => {
    expect(textToSpec('Chapter 1\n\nx', { chapters: [{ title: ' ', line: 1 }] }).chapters[0].title).toBe('Chapter 1')
  })

  it('counts parts as the caller does, empty ones included', () => {
    const parts = [{ name: 'a', text: ' ' }, { name: 'b', text: 'Chapter 1\n\nx' }]
    const list = findChapters(parts)
    expect(list.map((c) => c.part)).toEqual([1])
    expect(textToSpec(parts, { chapters: list })).toEqual(textToSpec(parts))
  })

  it.each<[string, unknown]>([
    ['another text', [{ title: 'x', line: 1, heading: 'Something else' }]],
    ['a line past the end', [{ title: 'x', line: 999 }]],
    ['line 0', [{ title: 'x', line: 0 }]],
    ['half a line', [{ title: 'x', line: 1.5 }]],
    ['a part that is not there', [{ title: 'x', line: 1, part: 3 }]],
    ['one line twice', [{ title: 'x', line: 1 }, { title: 'y', line: 1 }]],
    ['level 9', [{ title: 'x', line: 1, level: 9 }]],
    ['no title', [{ line: 1 }]],
    ['null', [null]],
  ])('refuses %s', (_name, list) => {
    expect(() => textToSpec(text, { chapters: list as [] })).toThrowError(expect.objectContaining({ code: 'invalid_input' }))
  })

  it('refuses modes that do not look for headings', () => {
    for (const mode of ['blank-runs', 'per-part', 'none'] as const) {
      expect(() => findChapters(text, { chapters: mode })).toThrowError(expect.objectContaining({ code: 'invalid_input' }))
    }
  })

  const line = fc.oneof(
    fc.constantFrom('', '', '', 'Contents', 'Chapter 1', 'Chapter 2', 'CHAPTER II', 'I', 'II', 'III', 'THE END', 'A STORM', '# Title',
      '## Part', 'ACT I', '12', 'Prologue', 'Economy', 'Economy . . . 4', 'part I should', '第一章 开始', PROSE),
    fc.string({ maxLength: 40 }),
  )
  const document = fc.array(line, { minLength: 1, maxLength: 60 }).map((l) => l.join('\n')).filter((t) => /\S/.test(t))

  it('unedited, gives the same book; and no word is ever lost', () => {
    fc.assert(
      fc.property(fc.array(document, { minLength: 1, maxLength: 3 }), (texts) => {
        const parts = texts.map((t, i) => ({ name: `part ${i}`, text: t }))
        const opts = { metadata: { title: 'T' } }
        const spec = textToSpec(parts, opts)
        const list = findChapters(parts, opts)
        expect(textToSpec(parts, { ...opts, chapters: list })).toEqual(spec)
        // every heading can be ticked on, and every one off
        for (const include of [true, false]) {
          const all = textToSpec(parts, { ...opts, chapters: list.map((c) => ({ ...c, include })) })
          expect(wordsOf(all).join('').replace(/#/g, '')).toBe(wordsOf(spec).join('').replace(/#/g, ''))
        }
      }),
      { numRuns: 400 },
    )
  })

  it('stays fast on text made to slow it down', () => {
    const n = 40_000
    const hostile = [
      Array(n).fill('Contents').join('\n\n'),
      'Contents\n\n' + Array(n).fill('A').join('\n\n'),
      'Contents\n' + Array(3000).fill('Chapter').join('\n') + '\n\n' + Array(n).fill('Chapter').join('\n\n'),
      Array.from({ length: n }, (_, i) => `Chapter 1 ${i}`).join('\n\n'),
      Array(n).fill('I').join('\n\n'),
      `Contents\n${'. '.repeat(n)}1`,
    ]
    for (const text of hostile) {
      const start = performance.now()
      findChapters(text)
      expect(performance.now() - start).toBeLessThan(3000)
    }
  })
})
