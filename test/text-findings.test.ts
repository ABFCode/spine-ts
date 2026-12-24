// Found by a review of the text import with invented texts.
import { describe, it, expect } from 'vitest'
import { findChapters, textToSpec } from '../src/read/text'
import type { Block } from '../src/types'
import { separateParagraphs } from '../src/read/text/paragraphs'
import { textToBook } from '../src/read/text'

const PROSE = 'The road went on over the hill and nobody spoke of what had happened there. '
const body = (length = 1600) => PROSE.repeat(Math.ceil(length / PROSE.length)).trim()
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1)
const found = (text: string) => findChapters(text).filter((c) => c.include).map((c) => c.title)
const chapters = (extra: string) => range(6).map((i) => `Chapter ${i}\n\n${body()}`).join('\n\n') + `\n\n${extra}\n\n${body()}`

describe('text import', () => {
  it('does not take page numbers for chapters in a book that has chapters', () => {
    let page = 0
    const text = range(5).map((i) => `CHAPTER ${i}\n\n${range(6).map(() => `${body()} and then\n\n${++page}\n\nthe rest. ${PROSE}`).join('\n\n')}`).join('\n\n')
    expect(found(text)).toEqual(range(5).map((i) => `CHAPTER ${i}`))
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
    const text = '# My Book\n\nfront\n\n# One\n\naaa\n\n# Two\n\nbbb'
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
    // wrapped prose, verse, and a single line break stay joined
    for (const text of ['The road went on over the hill and\nnobody spoke of what had happened\nthere. The lamp was lit, and the\nfire was low, and no one came.\nThe door stood open until dawn\nand the rain blew in.', 'Tyger Tyger, burning bright,\nIn the forests of the night;\nWhat immortal hand or eye,\nCould frame thy fearful symmetry?', 'One.\nTwo.']) {
      expect(separateParagraphs(text)).toBe(text)
    }
  })
})
