// Found by a review of the text import with invented texts.
import { describe, it, expect } from 'vitest'
import { findChapters, textToSpec } from '../src/read/text'
import type { Block } from '../src/types'
import { textToBook } from '../src/read/text'

const PROSE = 'The road went on over the hill and nobody spoke of what had happened there. '
const body = (length = 1600) => PROSE.repeat(Math.ceil(length / PROSE.length)).trim()
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
const found = (text: string | { name: string; text: string }[]) => findChapters(text).filter((c) => c.include).map((c) => c.title)
const chapters = (extra: string) => range(6).map((i) => `Chapter ${i}\n\n${body()}`).join('\n\n') + `\n\n${extra}\n\n${body()}`

describe('text import', () => {
  it('does not take page numbers for chapters in a book that has chapters', () => {
    let page = 0
    const text = range(5).map((i) => `CHAPTER ${i}\n\n${range(6).map(() => `${body()} and then\n\n${++page}\n\nthe rest. ${PROSE}`).join('\n\n')}`).join('\n\n')
    expect(found(text)).toEqual(range(5).map((i) => `CHAPTER ${i}`))
    // also between whole paragraphs
    let n = 0
    const between = range(5).map((i) => `CHAPTER ${i}\n\n${range(6).map(() => `${body()}\n\n${++n}`).join('\n\n')}\n\n${body()}`).join('\n\n')
    expect(found(between)).toEqual(range(5).map((i) => `CHAPTER ${i}`))
    // sections start again in each chapter
    const sections = range(4).map((i) => `CHAPTER ${i}\n\n${range(3).map((k) => `${k}\n\n${body()}`).join('\n\n')}`).join('\n\n')
    expect(found(sections)).toHaveLength(16)
  })

  it.each(['Book I borrowed from her was overdue by a month.', 'Part I liked, part I hated.', 'Chapter one of my life ended that winter.', 'Volume 11 was missing from the shelf.', 'Conclusion: the door had never been locked at all, and nobody had looked.'])(
    'reads a sentence as text: %s',
    (sentence) => expect(found(chapters(sentence))).toEqual(range(6).map((i) => `Chapter ${i}`)),
  )

  it('still takes titles in small letters where the book writes them so', () => {
    const titles = range(6).map((i) => `Chapter ${i} the long road`)
    expect(found(titles.map((t) => `${t}\n\n${body()}`).join('\n\n'))).toEqual(titles)
    expect(found(chapters('Part I of III'))).toContain('Part I of III')
  })

  it('separates words at control characters, and sees through spaces without width', () => {
    const spec = textToSpec('Chapter 1\n\nline one\x0bline two\x0cpage two\n\n\u200bChapter 2\n\nfirst paragraph\n\u200b\nsecond paragraph', { metadata: { title: 'T' } })
    expect(spec.chapters.map((c) => c.title)).toEqual(['Chapter 1', 'Chapter 2'])
    const texts = spec.chapters.map((c) => (c.content as Block[]).slice(1).map((b) => b.inlines!.map((i) => i.text).join('')))
    expect(texts).toEqual([['line one line two', 'page two'], ['first paragraph', 'second paragraph']])
  })

  it('makes no title of the next heading when the first is left out', () => {
    const text = `# My Book\n\nfront\n\n# One\n\n${body()}\n\n# Two\n\n${body()}`
    const list = findChapters(text)
    list[0].include = false
    for (const choice of [list, list.slice(1)]) {
      const spec = textToSpec(text, { chapters: choice })
      expect([spec.metadata.title, ...spec.chapters.map((c) => c.title)]).toEqual(['Untitled', 'Untitled', 'One', 'Two'])
    }
    expect(textToSpec(text, { chapters: findChapters(text) }).metadata.title).toBe('My Book')
  })

  it('finds no headings in code', () => {
    const text = `# Notes\n\n${body()}\n\n\`\`\`sh\n# install the tools\nChapter 5\n\`\`\`\n\n# Setup\n\n${body()}`
    expect(found(text)).toEqual(['Notes', 'Setup'])
    expect(found(`# Notes\n\n\`\`\`\n\n# Setup\n\n${body()}`)).toEqual(['Notes', 'Setup']) // never closed
  })

  it('keeps one paragraph per line when there are no blank lines', () => {
    const lines = ['그는 정원으로 걸어갔다.', '"왔구나."', '그녀가 말했다.', '불이 켜졌다…', '아무도 없었다!']
    const book = textToBook(`제1화\n\n${lines.join('\n')}`, { metadata: { title: 'T' }, chapters: { match: /^제\d+화/ } })
    expect(book.blocks(0).slice(1).map((b) => b.inlines![0].text)).toEqual(lines)
  })

  const paragraphs = (text: string) => textToSpec(text, { metadata: { title: 'T' } }).chapters.map((c) => (Array.isArray(c.content) ? c.content.filter((b) => b.kind === 'paragraph').length : (c.content as { text: string }).text.split(/\n\s*\n/).filter((x) => x.trim()).length))

  it('keeps the paragraphs an author marks with blank lines', () => {
    // one sentence per line, as many write Markdown
    expect(paragraphs('One came.\nTwo went.\nThree sat.\nFour ate.\nFive slept.\n\nThe end\nof it.')).toEqual([2])
    expect(paragraphs('Tyger Tyger, burning bright,\nIn the forests of the night;\nWhat immortal hand or eye,\nCould frame thy fearful symmetry?')).toEqual([1])
    const prose = 'The road went on over the hill and nobody\nspoke of what had happened there. The lamp\nwas lit, and the fire was low, and no one\ncame. The door stood open until dawn and\nthe rain blew in.'
    const scene = 'Who goes there?\nA friend.\nThen let us carry the lantern down to the river before the tide and\nsee whether the boat has come.\nGood.\nCome along.\nI will.'
    const book = [prose, scene, prose].map((t, i) => `Chapter ${i + 1}\n\n${t}${`\n\n${prose}`.repeat(9)}`).join('\n\n')
    expect(paragraphs(book)).toEqual([10, 10, 10])
  })

  it('knows lines that are paragraphs from their varying lengths, or their several sentences', () => {
    const words = (n: number) => Array.from({ length: n }, () => 'word').join(' ')
    const uneven = Array.from({ length: 60 }, (_, i) => words(1 + ((i * i) % 17)))
    expect(paragraphs(uneven.join('\n'))).toEqual([60])
    const wrapped = Array.from({ length: 60 }, (_, i) => words(i % 6 === 5 ? 4 : 12 + (i % 2)))
    expect(paragraphs(wrapped.join('\n'))).toEqual([1])
    // half of the paragraphs have blank lines between them, as machine translations do
    const mixed = Array.from({ length: 60 }, (_, i) => (i % 3 ? 'He went home.' : 'It rained. "Come in," she said. Nobody came.'))
    expect(paragraphs(mixed.map((line, i) => (i % 2 ? `${line}\n` : line)).join('\n'))).toEqual([60])
  })

  it('reads all chapters of a book the same way', () => {
    const story = Array.from({ length: 30 }, (_, i) => `He opened door ${i}.`).join('\n')
    const sheet = ['[Status]', 'Name: Kim', 'Level: 5', 'Class: none', 'He sighed.'].join('\n')
    expect(paragraphs([story, `${story}\n${sheet}`, sheet].map((t, i) => `Chapter ${i + 1}\n${t}`).join('\n'))).toEqual([30, 35, 5])
    const thai = Array.from({ length: 40 }, (_, i) => 'กขคงจฉชซ'.repeat(1 + ((i * 7) % 11))).join('\n')
    expect(paragraphs(thai)).toEqual([40])
  })

  it('finds chapters between scene dividers, but not in code', () => {
    const parts = range(3).map((i) => `Chapter ${i}\n\n${body()}\n\n~~~\n\n${body()}`).join('\n\n')
    expect(found(parts)).toHaveLength(3)
    expect(found(parts.replaceAll('\n\n', '\n'))).toHaveLength(3)
    const code = `# One\n\n${body()}\n\n\`\`\`\`md\n\`\`\`\n# not this\n\`\`\`\n\`\`\`\`\n\n# Two\n\n${body()}\n\n~~~sh\n# nor this\n~~~\n\n# Three\n\n${body()}`
    expect(found(code)).toEqual(['One', 'Two', 'Three'])
  })

  it('keeps titles that go on in small letters, or say End', () => {
    for (const titles of [
      ['Chapter 1', 'Chapter 2', 'Chapter 3 part 1', 'Chapter 3 part 2', 'Chapter 5', 'Chapter 6'],
      ['Chapter 1 The Door', 'Chapter 2 de Sade writes', 'Chapter 3 The Key', 'Chapter 4 van Hoek returns', 'Chapter 5 The Lock'],
      ['Chapter 1: Start', 'Chapter 2: Middle', 'Chapter 3: End'],
      ['Chapter 1', 'Chapter 2', 'Chapter 3 End'],
    ]) expect(found(titles.map((t) => `${t}\n\n${body()}`).join('\n\n'))).toEqual(titles)
    expect(found(range(2).map((i) => `Chapter ${i}\n\n${body()}\n\nChapter ${i} End`).join('\n\n'))).toEqual(['Chapter 1', 'Chapter 2'])
  })

  it('loses no line between two titles of a file', () => {
    const parts = range(4).map((i) => ({ name: `${i}.txt`, text: `Moon Inn (${i})화\nTranslated by Kim\nChapter ${i} - Guest\n\n${body()}` }))
    const spec = textToSpec(parts, { metadata: { title: 'T' } })
    expect(JSON.stringify(spec.chapters).match(/Translated by Kim/g)).toHaveLength(4)
  })

  it('joins wrapped lines beside wider ones', () => {
    const wrap = (width: number, lines: number) => Array.from({ length: lines }, (_, i) => 'x'.repeat(i === lines - 1 ? 20 : width - (i % 7))).join('\n')
    const narrow = Array.from({ length: 30 }, () => wrap(72, 20))
    const wide = Array.from({ length: 4 }, () => wrap(108, 20))
    expect(paragraphs([...narrow, ...wide].join('\n\n'))).toEqual([34])
    expect(paragraphs([...narrow.map(() => wrap(38, 40)), ...wide].join('\n\n'))).toEqual([34])
    const scene = Array.from({ length: 40 }, (_, i) => (i % 2 ? 'HE. No.' : 'SHE. Will you come in?')).join('\n')
    expect(paragraphs([wrap(50, 40), scene, wrap(50, 40), wrap(50, 40)].join('\n\n'))).toEqual([4])
  })

  it('keeps paragraphs per line in every mode', () => {
    const text = Array.from({ length: 30 }, (_, i) => `He opened door ${i}.`).join('\n')
    for (const chapters of ['none', 'per-part', 'blank-runs', 'heuristic'] as const) {
      const [{ content }] = textToSpec(text, { chapters, metadata: { title: 'T' } }).chapters
      expect((content as { text: string }).text.split('\n\n')).toHaveLength(30)
    }
  })

  it('takes no scene divider with chapters behind it for code', () => {
    for (const divider of ['~~~ Meanwhile', '```']) {
      const text = [1, 2, 3, 4, 5].map((i) => `Chapter ${i}\nHe went home. It rained.${i === 1 ? `\n${divider}\nMore.` : i === 3 ? `\n${divider.slice(0, 3)}\nMore.` : ''}`).join('\n')
      expect(found(text)).toHaveLength(5)
    }
  })

  it('keeps short titles that ask, shout, or say that something is over', () => {
    for (const titles of [
      ['Chapter 1 The Gate', 'Chapter 2 what now?', 'Chapter 3 A Friend', 'Chapter 4 The Road', 'Chapter 5 no way out!', 'Chapter 6 Home'],
      ['Chapter 1 Over', 'Chapter 2 Under', 'Chapter 3 Ends', 'Chapter 4 Begins', 'Chapter 5 End'],
    ]) expect(found(titles.map((t) => `${t}\n\n${body()}`).join('\n\n'))).toEqual(titles)
    for (const line of ['Chapter 3 was where it all went wrong!', 'Part two of the plan had failed!', 'Book 2 when?']) {
      expect(found(range(6).map((i) => `Chapter ${i}\n\n${body()}${i === 3 ? `\n\n${line}\n\n${body()}` : ''}`).join('\n\n'))).toEqual(range(6).map((i) => `Chapter ${i}`))
    }
    const files = range(7).map((i) => ({ name: `${i}.txt`, text: `Chapter ${i}\n\nChapter ${i}: The Gate\n\n${body()}` }))
    expect(found(files)).toEqual(range(7).map((i) => `Chapter ${i}: The Gate`))
  })

  it('leaves a Project Gutenberg marker that the story quotes', () => {
    const quote = 'She read "*** END OF THE PROJECT GUTENBERG EBOOK", and sighed.'
    const story = range(4).map((i) => `Chapter ${i}\n\n${body()}${i === 2 ? `\n\n${quote}` : ''}`).join('\n\n')
    const text = `Header\n\n*** START OF THE PROJECT GUTENBERG EBOOK A TALE THAT\nWRAPS ITS TITLE ***\n\n${story}\n\n*** END OF THE PROJECT GUTENBERG EBOOK A TALE ***\n\nLicence`
    const spec = textToSpec(text, { stripBoilerplate: true, metadata: { title: 'T' } })
    expect(spec.chapters.map((c) => c.title)).toEqual(range(4).map((i) => `Chapter ${i}`))
    expect(JSON.stringify(spec)).not.toMatch(/Licence|WRAPS|Header/)
  })

  it('reads a contents list with tabs, dashes or ellipses before the page numbers', () => {
    const titles = ['The Mail', 'Economy', 'A Cold Night', 'The Bridge', 'Letters', 'Home Again']
    for (const leader of ['\t', ' ----- ', '……', ' · · · ']) {
      const list = titles.map((t, i) => `${t}${leader}${i * 9 + 1}`).join('\n')
      expect(found(`CONTENTS\n\n${list}\n\n\n${titles.map((t) => `${t}\n\n${body()}`).join('\n\n\n')}`), leader).toEqual(titles)
    }
  })

  it('refuses an unknown value for lineBreaks', () => {
    expect(() => textToSpec('x', { lineBreaks: 'keep' as 'preserve' })).toThrow('lineBreaks')
  })
})
