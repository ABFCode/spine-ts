import * as fc from 'fast-check'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { findChapters, MD_HEADING_RULE, textToSpec, type FoundChapter, type TextInput, type TextIngestOptions } from '../src/read/text/index'
import { normalizeText } from '../src/read/text/input'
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

  it('skips column headers and picture markers', () => {
    const text = book('CONTENTS', 'PAGE', 'The Mail . . . 1\nThe Road . . . 9\nThe Shop . . . 20', '[Illustration]',
      'The Mail', PROSE, '[Illustration]', 'The Road', PROSE, 'PAGE', 'The Shop', PROSE)
    expect(found(text)).toEqual(['The Mail', 'The Road', 'The Shop'])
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
    const runIn = 'BOOK I. (_Folio_), CHAPTER II. (_Right Whale_).—In one respect this is'
    expect(found(book('Chapter 1', PROSE, `${runIn}\nthe most venerable of the leviathans, being the one first regularly`, PROSE))).toEqual(['Chapter 1'])
    expect(found('La plus grande\npartie d’une vie.\n\nEt voilà.')).toEqual([])
  })

  it.each(['Capítulo primero', 'Chapitre XII', 'Erstes Kapitel', '3. Kapitel', 'CAPITOLO IV', 'Hoofdstuk 2', 'Capítulo 1º'])(
    'knows %s', (title) => expect(found(book(title, PROSE))).toEqual([title]),
  )

  it('takes acts and scenes, but not a stray sentence', () => {
    expect(found(book('ACT I', PROSE, 'SCENE II', PROSE, 'ACT II', PROSE))).toHaveLength(3)
    expect(found(book('Scene one.', PROSE))).toEqual([])
    const told = ['third was the castle hall, and here Hagar appeared, having come to', 'fourth displayed the despairing Roderigo on the point of stabbing',
      'fifth opened with a stormy scene between Zara and Don Pedro. He'].map((t) => `Act ${t}\nfree the captives and destroy the wicked Hugo once and for all.`)
    expect(found(book('Chapter 1', PROSE, ...told, PROSE))).toEqual(['Chapter 1'])
  })

  it('takes numerals that count up from I and hold real text', () => {
    expect(found(book('I', PROSE, 'II', PROSE, 'III.', PROSE, '_IV_', PROSE))).toEqual(['I', 'II', 'III.', 'IV'])
    // sections of a chapter, one file each: the file is the chapter
    const files = [1, 2].map((n) => ({ name: `${n}.txt`, text: book('Dawn', 'I', PROSE, 'II', PROSE) }))
    expect(found(files)).toEqual([])
  })
})

describe('web-novel files', () => {
  const line = 'He walked down to the river and he thought about the long day behind him'
  const layouts: [string, (title: string) => string][] = [
    ['no blank lines', (t) => `${t}\n${PROSE}\n"I will come back for you," he said, and closed the door.\n`],
    ['a whole paragraph above', (t) => `${t}\n${PROSE.slice(0, -1)}\n`],
    ['an unfinished line above', (t) => `${t}\n${PROSE}\n${line}\n`],
    ['a divider above', (t) => `${'='.repeat(50)}\n${t}\n${PROSE}\n`],
    ['prose right below', (t) => `${t}\n${line}\n${PROSE}\n\n`],
    ['tabs and CRLF', (t) => `${t}\r\n\t${PROSE}\r\n`],
  ]
  const styles: [string, (n: number) => string][] = [
    ['Chapter 1', (n) => `Chapter ${n}`],
    ['Chapter 1: Title', (n) => `Chapter ${n}: The One Where the Hero Finally Goes Home Again`],
    ['第1章 标题', (n) => `第${n}章 开始`],
    ['Chapter 1标题', (n) => `Chapter ${n}开始`],
  ]
  for (const [layout, make] of layouts) {
    it.each(styles)(`finds %s with ${layout}`, (_name, title) => {
      const titles = Array.from({ length: 8 }, (_, i) => title(i + 1))
      expect(found(titles.map(make).join(''))).toEqual(titles)
      // and the same behind a list of them
      expect(found(`${titles.join('\n')}\n\n${titles.map(make).join('')}`)).toEqual(titles)
    })
  }

  it('finds a lower-case heading with its title on the next line', () => {
    const text = [1, 2, 3].map((n) => `chapter ${n}\nthe storm\n\n${PROSE}`).join('\n\n')
    expect(found(text)).toEqual(['chapter 1', 'chapter 2', 'chapter 3'])
  })

  it.each([
    'Prologue - The Fall', 'Prologue – The Fall', 'PROLOGUE — THE FALL', 'Prologue: The Fall', 'Prologue The Fall',
    'Prologue 1', 'Epilogue (1)', 'Epilogue I', 'Introduction: On Rivers',
  ])('knows %s', (title) => expect(found(book(title, PROSE))).toEqual([title]))

  it('does not take "Introduction to…" for one', () => {
    expect(found(book("Introduction to the reader's surprise", PROSE))).toEqual([])
  })
})

describe('contents page and the rest of the book', () => {
  it('keeps headings before the list', () => {
    const text = book('Preface', PROSE, ...chapters(4), 'Volume 2', 'Contents',
      Array.from({ length: 6 }, (_, i) => `Chapter ${i + 5}`).join('\n'), ...chapters(6, (i) => `Chapter ${i + 4}`))
    expect(found(text)).toEqual(['Preface', ...Array.from({ length: 4 }, (_, i) => `Chapter ${i + 1}`), 'Volume 2',
      ...Array.from({ length: 6 }, (_, i) => `Chapter ${i + 5}`)])
  })

  it('keeps a part and its first chapter apart, whichever is listed', () => {
    const body = ['Part One', ...chapters(2), 'Part Two', 'Chapter 3', PROSE, 'Part Three', 'Chapter 4', PROSE]
    const all = ['Part One', 'Chapter 1', 'Chapter 2', 'Part Two', 'Chapter 3', 'Part Three', 'Chapter 4']
    expect(found(book('Contents', 'Part One\nPart Two\nPart Three', ...body))).toEqual(all)
    expect(found(book('Contents', 'Chapter 1\nChapter 2\nChapter 3\nChapter 4', ...body))).toEqual(all)
  })

  it('finds chapters that open with a short line', () => {
    const names = ['The Mail', 'The Night', 'The Road', 'The Shop']
    const text = book('Contents', names.join('\n'), ...names.flatMap((n) => [n, '"Wake up," she said.', PROSE]))
    expect(found(text)).toEqual(names)
  })

  it('does not swallow prose into a title', () => {
    const names = ['The Long Road Home', 'The Long Way Down', 'The Long Night Out']
    const text = book('Contents', names.join('\n'), ...names.flatMap((n) => [`${n}\n"Wake up," she said.`, PROSE]))
    expect(found(text)).toEqual(names)
  })

  it('uses the headings of the text when the list words them differently', () => {
    const names = ['THE STORM', 'THE CALM', 'THE DAWN', 'THE NIGHT']
    const list = names.map((n, i) => `Chapter ${i + 1}. ${n[0]}${n.slice(1).toLowerCase()}`).join('\n')
    expect(found(book(list, ...names.flatMap((n) => [n, PROSE])))).toEqual(expect.arrayContaining(names))
  })

  it('keeps the titles of stories with numbered sections', () => {
    const story = (name: string) => [name, 'I', PROSE, 'II', PROSE]
    const list = found(book(...story('THE STORM'), ...story('THE CALM'), ...story('THE DAWN')))
    expect(list).toEqual(expect.arrayContaining(['THE STORM', 'THE CALM', 'THE DAWN']))
  })
})

describe('short chapters and volumes', () => {
  const LONG = 'x'.repeat(1500)
  const SHORT = 'x'.repeat(200)

  it.each([
    ['one long chapter among short ones', ['Chapter 1', 'One.', 'Chapter 2', 'Two.', 'Chapter 3', 'Three.', 'Chapter 4', LONG]],
    ['the same in Chinese', ['第一章', '一', '第二章', '二', '第三章', '三', '第四章', LONG]],
    ['numbering that restarts', ['Volume 1', LONG, 'Chapter 1', SHORT, 'Chapter 2', SHORT, 'Chapter 3', SHORT, 'Volume 2',
      'Chapter 1', LONG, 'Chapter 2', LONG, 'Chapter 3', LONG]],
    ['decimal numbers', ['Chapter 1', 'Hello.', 'Chapter 1.5', 'Bye.']],
    ['dashed numbers', ['Chapter 1', 'yes.', 'Chapter 1-1', 'start.']],
    ['a last chapter without a number', ['CHAPTER 1', 'a.', 'CHAPTER 2', 'b.', 'CHAPTER 3', 'c.', 'CHAPTER THE LAST', 'd.']],
    ['a tight dash', ['Chapter 1', 'a.', 'Epilogue—Home', 'b.']],
    ['a caption in brackets', ['Chapter 1', 'a.', "Afterword (Author's Note)", 'b.']],
    ['decimal numbers with nothing between', ['Chapter 1', 'Chapter 1.5', 'Bye.']],
    ['dashed numbers with nothing between', ['Chapter 1', 'Chapter 1-1', 'Bye.']],
    ['numbers of three parts', ['Chapter 1.2', 'Chapter 1.2.3', 'Start.']],
    ['volumes with an introduction', ['Volume 1', LONG, 'Chapter 1', SHORT, 'Chapter 2', SHORT, 'Chapter 3', SHORT, 'Volume 2', LONG,
      'Chapter 1', LONG, 'Chapter 2', LONG, 'Chapter 3', LONG]],
    ['volumes whose later chapters are short', ['Volume 1', 'Chapter 1', LONG, 'Chapter 2', SHORT, 'Chapter 3', SHORT, 'Chapter 4', SHORT,
      'Volume 2', 'Chapter 1', LONG, 'Chapter 2', LONG, 'Chapter 3', LONG, 'Chapter 4', LONG]],
    ['a prologue before the first volume’s short chapters', ['Volume 1', 'Prologue', LONG, 'Chapter 1', SHORT, 'Chapter 2', SHORT,
      'Chapter 3', SHORT, 'Volume 2', 'Chapter 1', LONG, 'Chapter 2', LONG, 'Chapter 3', LONG]],
    ['a tight colon', ['Chapter 1', 'a.', 'Epilogue:Home', 'b.']],
    ['one circle and two', ['第一○回', '第一○○回', '甲']],
    ['a circle for zero', ['第九回', '甲', '第一○回', '乙', '第一一回', '丙']],
  ])('keeps every heading: %s', (_name, blocks) => {
    expect(found(book(...blocks))).toEqual(blocks.filter((b) => /^(?:chapter|volume|prologue|epilogue|afterword|第)/i.test(b)))
  })

  it.each([
    ['PREMIÈRE PARTIE', 'DEUXIÈME PARTIE', 'CHAPITRE'],
    ['Erstes Buch', 'Zweites Buch', 'Kapitel'],
    ['Primera parte', 'Segunda parte', 'Capítulo'],
    ['Vol. 1', 'Volume 2', 'Chapter'],
    ['Book One', 'Book Two', 'Chapter'],
  ])('keeps short chapters of %s when %s starts again at one', (one, two, word) => {
    const part = (text: string) => [1, 2, 3].flatMap((n) => [`${word} ${n}`, text])
    const blocks = [one, LONG, ...part('x'.repeat(500)), two, ...part(LONG)]
    expect(found(book(...blocks))).toEqual(blocks.filter((b) => !/^x/.test(b)))
    // while a list of one volume, before that volume, is still a list
    const listed = [one, `${word} 1\n${word} 2\n${word} 3`, one, ...part(LONG)]
    expect(findChapters(book(...listed)).filter((c) => c.include && c.title.startsWith(word))).toHaveLength(3)
  })

  it('keeps headings below short unfinished lines', () => {
    expect(found('Chapter 1\nWe left\nchapter 2\nI returned.')).toEqual(['Chapter 1', 'chapter 2'])
    expect(found(`Chapter 1\n${'a'.repeat(46)}\nChapter 2 - Dawn\nBye.`)).toEqual(['Chapter 1', 'Chapter 2 - Dawn'])
  })

  it.each(['Chapter 2—Dawn', 'Chapter 2–Dawn', 'Chapter 2：Dawn', 'Chapter 2、归来', 'Chapter 2.5—Home'])(
    'knows %s below an unfinished line', (title) => {
      expect(found(`Chapter 1\nWe left without saying a single word to anyone there\n${title}\nBye.`)).toEqual(['Chapter 1', title])
    })

  it('keeps the chapters, not the list, when the list stands at the end', () => {
    const list = 'Chapter 1\nChapter 2\nChapter 3'
    const lines = (text: string) => findChapters(text).filter((c) => c.include).map((c) => c.line)
    expect(lines(book('Chapter 1', 'One.', 'Chapter 2', 'Two.', 'Chapter 3', LONG, 'Contents', list))).toEqual([1, 5, 9])
    // chapter one right below the list is not its last entry
    expect(lines(book('Contents', `${list}\nChapter 1`, 'One.', 'Chapter 2', 'Two.', 'Chapter 3', 'Three.'))).toEqual([6, 10, 14])
  })

  it('offers a sentence that looks like a heading as a skipped line', () => {
    const text = book('Chapter 1', `${'He had read the whole of it from the first page, and for his'}\npart I should have been sorry if he had spoken to her`)
    expect(findChapters(text).filter((c) => !c.include).map((c) => c.line)).toEqual([4])
  })

  it('does not take "Book last minute flights" for a heading', () => {
    for (const line of ['Book last minute flights online.', 'Book last-minute flights online.', 'Book the last-minute flight.']) {
      expect(found(`The sign read:\n${line}`)).toEqual([])
    }
  })

  it('drops the list of a very short book', () => {
    const list = 'Chapter 1\nChapter 2\nChapter 3'
    expect(findChapters(`${list}\n\nChapter 1\nOne.\nChapter 2\nTwo.\nChapter 3\nThree.`).filter((c) => c.include).map((c) => c.line)).toEqual([5, 7, 9])
  })

  it('keeps parts the contents page does not list', () => {
    const text = book('Contents', 'The Road\nThe Bridge\nThe River', 'Part One', 'The Road', PROSE, 'Part Two', 'The Bridge', PROSE,
      'Part Three', 'The River', PROSE)
    expect(found(text)).toEqual(['Part One', 'The Road', 'Part Two', 'The Bridge', 'Part Three', 'The River'])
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
    ['a heading that is not text', [{ title: 'x', line: 1, heading: null }]],
    ['a line that is not a number', [{ title: 'x', line: { toString: 0 } }]],
    ['a part that is not a number', [{ title: 'x', line: 1, part: { toString: 0 } }]],
    ['include as text', [{ title: 'x', line: 1, include: 'false' }]],
    ['a rule that is not text', [{ title: 'x', line: 1, rule: 42 }]],
    ['another text in a line left out', [{ title: 'x', line: 1, include: false, heading: 'Old' }]],
  ])('refuses %s', (_name, list) => {
    expect(() => textToSpec(text, { chapters: list as [] })).toThrowError(expect.objectContaining({ code: 'invalid_input' }))
  })

  it('agrees with a rule of the caller on a line of its own', () => {
    const text = book('I', PROSE, 'II', PROSE, 'III', PROSE, 'IV', PROSE)
    const opts = { rules: [{ name: 'mine', match: /^(?:I|II)$/ }] }
    expect(found(text, opts)).toEqual(['I', 'II', 'III', 'IV'])
    expect(textToSpec(text, { ...opts, chapters: findChapters(text, opts) })).toEqual(textToSpec(text, opts))
  })

  it.each([
    { name: 'custom', match: /^#/, maxMatches: 1 },
    { name: 'custom', match: /^#/, requireBlankAbove: true },
    { ...MD_HEADING_RULE, minMatches: 2 },
  ])('gives the same book when a rule depends on the rest of the text: %o', (rule) => {
    for (const text of ['# Book\n## Dawn\nHello', 'x\n# Book\n## Dawn\nHello']) {
      const opts = { rules: [rule] }
      expect(textToSpec(text, { ...opts, chapters: findChapters(text, opts) })).toEqual(textToSpec(text, opts))
    }
  })

  it.each([0, 7, 2.5, NaN])('takes back its own list when a rule finds level %d', (level) => {
    const opts = { rules: [{ name: 'mine', match: /^@/, level: () => level }] }
    expect(textToSpec('@a\n\nx', { ...opts, chapters: findChapters('@a\n\nx', opts) })).toEqual(textToSpec('@a\n\nx', opts))
  })

  it('starts a chapter before a line of the list', () => {
    const list = findChapters('Chapter 1\n\nx').map((c) => ({ ...c, title: 'New', lines: 0 }))
    expect(wordsOf(textToSpec('Chapter 1\n\nx', { chapters: list }))).toEqual(['New', 'Chapter', '1', 'x'])
  })

  it.each([
    ['a listed heading over two lines', book('Contents', 'Part I Chapter 1\nDawn\nDusk', 'Part I\nChapter 1', PROSE, 'Dawn', PROSE, 'Dusk', PROSE)],
    ['a numeral that is also in capitals', book('I', 'I', PROSE, 'II', PROSE)],
  ])('never uses a line twice: %s', (_name, text) => {
    const lines = findChapters(text).flatMap((c) => Array.from({ length: c.lines }, (_, k) => c.line + k))
    expect(new Set(lines).size).toBe(lines.length)
    expect(wordsOf(textToSpec(text)).join(' ')).toBe(text.split(/\s+/).join(' '))
    expect(textToSpec(text, { chapters: JSON.parse(JSON.stringify(findChapters(text))) })).toEqual(textToSpec(text))
  })

  it('gives the same book when a rule of the caller extends the markdown one', () => {
    const rules = [{ ...MD_HEADING_RULE, title: (line: string) => line.replace(/^#+ /, '').toUpperCase() }]
    const text = '# Book\n## Dawn\nHello'
    expect(textToSpec(text, { rules }).metadata.title).toBe('BOOK')
    expect(textToSpec(text, { rules, chapters: findChapters(text, { rules }) })).toEqual(textToSpec(text, { rules }))
  })

  it('keeps a markdown heading that was renamed as a chapter', () => {
    const text = '# Chapter 1\n## Dawn\nHello.'
    const list = findChapters(text)
    list[0].title = 'The Boy'
    expect(textToSpec(text, { chapters: list }).chapters.map((c) => c.title)).toEqual(['The Boy', 'Dawn'])
    expect(textToSpec('# Act I\n## Scene One\nHello.').chapters.map((c) => c.title)).toEqual(['Act I', 'Scene One'])
  })

  it('never cuts an emoji in half', () => {
    expect(findChapters(`Chapter 1\na${' '.repeat(478)}😀`)[0].excerpt).toBe('a 😀')
    expect(findChapters(`Chapter 1\na${' '.repeat(4998)}😀\nEnd.`)[0].excerpt).toBe('a End.')
    expect(findChapters(`Chapter 1\n${' '.repeat(5000)}Opening.\nThen.`)[0].excerpt).toBe('Opening. Then.')
  })

  it('takes a frozen RegExp, and one from another realm', () => {
    expect(found('@@ A\nHi', { rules: [{ name: 'r', match: Object.freeze(/^@@/) }] })).toEqual(['@@ A'])
    expect(found('@@ A\nHi', { chapters: { match: runInNewContext('/^@@/') as RegExp } })).toEqual(['@@ A'])
  })

  it('refuses modes that do not look for headings', () => {
    for (const mode of ['blank-runs', 'per-part', 'none'] as const) {
      expect(() => findChapters(text, { chapters: mode })).toThrowError(expect.objectContaining({ code: 'invalid_input' }))
    }
  })

  const line = fc.oneof(
    fc.constantFrom('', '', '', 'Contents', 'Chapter 1', 'Chapter 2', 'CHAPTER II', 'I', 'II', 'III', 'THE END', 'A STORM', '# Title',
      '## Part', 'ACT I', '12', 'Prologue', 'Economy', 'Economy . . . 4', 'part I should', '第一章 开始', PROSE,
      'Part I', 'Part I Chapter 1', 'Part I\nChapter 1', 'Dawn', 'Dawn\nDusk', 'Volume 2', 'x'.repeat(1600)),
    fc.string({ maxLength: 40 }),
  )
  const document = fc.array(line, { minLength: 1, maxLength: 60 }).map((l) => l.join('\n')).filter((t) => /\S/.test(t))

  it('unedited, gives the same book; and no word is ever lost', async () => {
    await fc.assert(
      fc.property(fc.array(document, { minLength: 1, maxLength: 3 }), (texts) => {
        const parts = texts.map((t, i) => ({ name: `part ${i}`, text: t }))
        const opts = { metadata: { title: 'T' } }
        const spec = textToSpec(parts, opts)
        // a colon joins "CHAPTER II" and the title on the line below
        const source = texts.join(' ').replace(/\u0000/g, '').replace(/[\s#:]/g, '')
        expect(wordsOf(spec).join('').replace(/[#:]/g, '')).toBe(normalizeText(source))
        const list = findChapters(parts, opts)
        expect(textToSpec(parts, { ...opts, chapters: JSON.parse(JSON.stringify(list)) })).toEqual(spec)
        // also when the book takes its title from the text
        expect(textToSpec(parts, { chapters: findChapters(parts) })).toEqual(textToSpec(parts))
        // every heading can be ticked on, and every one off
        for (const include of [true, false]) {
          const all = textToSpec(parts, { ...opts, chapters: list.map((c) => ({ ...c, include })) })
          expect(wordsOf(all).join('').replace(/[#:]/g, '')).toBe(wordsOf(spec).join('').replace(/[#:]/g, ''))
        }
      }),
      { numRuns: 400, examples: [[['I\n\nCHAPTER II\n\nA STORM\n', '!']]] },
    )
  })

  it('is fast in the other modes too', { timeout: 60_000 }, () => {
    const n = 100_000 // half a minute when each line is read again for each other
    const start = performance.now()
    textToSpec(`a${'\n'.repeat(n)}b`, { chapters: 'blank-runs', blankRunSize: n })
    const long = Array.from({ length: n / 5 }, () => ({ title: 'T', line: 1, lines: n / 5 }))
    expect(() => textToSpec('a\n'.repeat(n), { chapters: long })).toThrow()
    const off = Array.from({ length: n }, (_, i) => ({ title: 'T', line: 1, lines: i + 1, heading: 'a', include: false }))
    expect(textToSpec(`a${'\n'.repeat(n)}b`, { chapters: off }).chapters).toHaveLength(1)
    expect(performance.now() - start).toBeLessThan(5000)
  })

  it('takes any number of headings', { timeout: 60_000 }, () => {
    expect(findChapters(Array.from({ length: 200_000 }, (_, i) => `# a${i}`).join('\n'))).toHaveLength(200_000)
  })

  it('stays fast on text made to slow it down', { timeout: 60_000 }, () => {
    const n = 20_000
    const hostile = [
      Array(n).fill('Contents').join('\n\n'),
      'Contents\n\n' + Array(n).fill('A').join('\n\n'),
      'Contents\n' + Array(3000).fill('Chapter').join('\n') + '\n\n' + Array(n).fill('Chapter').join('\n\n'),
      Array.from({ length: n }, (_, i) => `Chapter 1 ${i}`).join('\n\n'),
      Array(n).fill('I').join('\n\n'),
      `Contents\n${'. '.repeat(n)}1`,
      'Contents\n'.repeat(20) + Array.from({ length: 12 }, (_, i) => `zebra${i}\n`).join('') + 'a\n'.repeat(2900) + '\n' + 'a\n\n'.repeat(n) + `zebra0\n\n${PROSE}`,
      `Chapter 1 a${'\u0301\u0323'.repeat(n * 2)}`,
      ['Contents', Array.from({ length: 2400 }, (_, i) => `${i + 1}. Kapitel`).join('\n'),
        ...Array.from({ length: 2400 }, (_, i) => `${i + 1}. Kapitel\n\n${'x'.repeat(200)}`), `Chapter 1 ${'word '.repeat(n * 2)}`].join('\n\n'),
      Array(50).fill('Chapter 1').join('\n') + '\n' + 'word '.repeat(500_000),
    ]
    for (const text of hostile) {
      const start = performance.now()
      findChapters(text)
      expect(performance.now() - start).toBeLessThan(5000) // takes 0.1 s; a busy machine is slower
    }
  })
})
