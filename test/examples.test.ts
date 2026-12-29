// The programs in examples/ do what docs/GUIDE.md says of them, and the guide shows them as they are.
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { openBook, type Book } from '../src/index'
import { writeEpub, type NewBook } from '../src/api/write/index'
import { writeEpub as writeSpec } from '../src/write/index'
import { recordsOf, toEmbed } from '../examples/passages'
import { Reader } from '../examples/reader'
import { growSerial, startSerial } from '../examples/serial'
import { translateBook } from '../examples/translate'

const fixture = (name: string): Book => openBook(readFileSync(`test/fixtures/${name}.epub`))
const made = (chapters: NewBook['chapters']): Uint8Array => writeEpub({ metadata: { title: 'T' }, chapters }).bytes

describe('reader.ts', () => {
  const bytes = made([
    { title: 'One', content: { html: '<p>The <b>storm</b> came.<a epub:type="noteref" href="#n1">1</a> See <a href="#end">the end</a>.</p><p>Then it went.</p>' } },
    { title: 'Two', content: { html: '<p>All was calm.</p><p id="end">The end.</p>' } },
    { title: 'Notes', role: 'notes', content: { html: '<aside epub:type="footnote" id="n1"><p>A big one.</p></aside>' } },
  ])
  const start = () => {
    const scrolled: (string | null)[] = []
    Element.prototype.scrollIntoView = function () {
      scrolled.push(this.textContent)
    }
    const page = document.body.appendChild(document.createElement('main'))
    const notes: string[] = []
    const reader = new Reader(openBook(bytes), page, (html) => notes.push(html))
    reader.goTo(reader.book.span.start)
    return { reader, page, notes, scrolled }
  }
  const select = (page: HTMLElement, from: string, to: string) => {
    const range = document.createRange()
    const walker = document.createTreeWalker(page, 4)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue!
      if (text.includes(from)) range.setStart(node, text.indexOf(from))
      if (text.includes(to)) range.setEnd(node, text.indexOf(to) + to.length)
    }
    return { rangeCount: 1, getRangeAt: () => range } as unknown as Selection
  }

  it('shows chapters, one after another', () => {
    const { reader, page } = start()
    expect(page.textContent).toContain('One\nThe storm came.1 See the end.')
    reader.turn()
    expect([reader.chapter.title, page.textContent?.includes('All was calm.')]).toEqual(['Two', true])
    reader.turn(-1)
    reader.turn(-1)
    expect(reader.chapter.title).toBe('One')
  })

  it('turns back over a part that begins where its first chapter does', () => {
    const page = (body: string) => ({ xhtml: `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>` })
    const bytes = writeSpec({ metadata: { title: 'T' }, chapters: ['a', 'b', 'c'].map((name) => ({ title: name, href: `${name}.xhtml`, content: page(`<p>${name}</p>`) })), toc: [{ label: 'Before', href: 'a.xhtml' }, { label: 'Part', href: 'b.xhtml', children: [{ label: 'One', href: 'b.xhtml' }, { label: 'Two', href: 'c.xhtml' }] }] })
    const reader = new Reader(openBook(bytes), document.createElement('main'), () => {})
    const seen: string[] = []
    for (reader.goTo(reader.book.chapters[3].own.start); seen.at(-1) !== reader.chapter.title; reader.turn(-1)) seen.push(reader.chapter.title)
    expect(seen).toEqual(['Two', 'One', 'Before'])
  })

  it('follows links, and shows notes', () => {
    const { reader, page, notes, scrolled } = start()
    page.querySelector<HTMLElement>('[data-note-link]')!.click()
    expect([reader.chapter.title, notes.length, notes[0]?.includes('A big one.')]).toEqual(['One', 1, true])
    page.querySelectorAll<HTMLElement>('[data-href]')[1].click()
    expect([reader.chapter.title, scrolled.at(-1)]).toEqual(['Two', 'The end.'])
  })

  it('keeps highlights and the place, also in another edition', () => {
    const { reader, page } = start()
    reader.highlight('gold', select(page, 'storm', 'Then'))
    reader.highlight('pink', select(page, 'storm', 'came'))
    expect(page.querySelector('mark')!.style.backgroundColor).toBe('pink')
    reader.highlights.pop()
    reader.goTo(reader.book.span.start)
    expect([...page.querySelectorAll('mark')].map((mark) => mark.textContent).join('|')).toMatch(/^storm\| came\.\|.*\|Then$/)
    const stored = JSON.parse(JSON.stringify(reader.highlights))
    const newer = new Reader(openBook(made([{ title: 'Before', content: { text: 'New.' } }, { title: 'One', content: { html: '<p>The storm came.1 See the end.</p><p>Then it went.</p>' } }])), page, () => {})
    newer.highlights.push(...stored)
    newer.open(stored[0].words)
    expect([newer.chapter.title, page.querySelectorAll('mark').length]).toEqual(['One', 2])
    expect(newer.book.locate(newer.position())).toBeDefined()
  })
})

describe('passages.ts', () => {
  it('gives records that can be cited, none too long', () => {
    const count = (text: string) => text.split(/\s+/).filter(Boolean).length
    const records = recordsOf(fixture('alice'), 'alice', count, 200)
    expect(records.length).toBeGreaterThan(100)
    expect(Math.max(...records.map(({ input }) => count(input)))).toBeLessThanOrEqual(200)
    expect(new Set(records.map(({ start }) => start)).size).toBe(records.length)
    expect(records.some(({ chapter, text }) => chapter.includes('Rabbit-Hole') && text.includes('White Rabbit'))).toBe(true)
    expect(toEmbed(records, new Set(records.slice(3).map(({ input }) => input)))).toEqual(records.slice(0, 3))
  })
})

describe('translate.ts', () => {
  it('translates text, titles, and headings, and keeps the rest', async () => {
    const shout = vi.fn(async (html: string[]) => html.map((one) => one.replace(/(^|>)([^<]+)/g, (_, tag: string, text: string) => tag + text.toUpperCase())))
    const source = readFileSync('test/fixtures/alice.epub')
    const { bytes, problems } = await translateBook(source, 'fr', shout)
    const [before, after] = [openBook(source), openBook(bytes)]
    expect(problems).toEqual([])
    expect([after.metadata.title, after.metadata.language]).toEqual([before.metadata.title.toUpperCase(), 'fr'])
    expect(after.chapters.map(({ title }) => title)).toEqual(before.chapters.map(({ title }) => title.toUpperCase()))
    expect(after.text(after.span)).toBe(before.text(before.span).toUpperCase())
    const files = (book: Book) => book.epub.files.map(({ href }) => href).filter((href) => !href.endsWith('.ncx')).sort()
    expect(files(after)).toEqual(files(before))
  })
})

describe('serial.ts', () => {
  it('grows, and stays the same book', () => {
    const posts = ['One', 'Two', 'Three'].map((title) => ({ title, html: `<p>${title}, with a <br> in it.` }))
    const first = startSerial('https://example.com/serial', 'A Serial', 'Ann', posts.slice(0, 2))
    expect(growSerial(first, posts.slice(0, 2))).toBe(first)
    const grown = openBook(growSerial(first, posts))
    expect(grown.chapters.map(({ title }) => title)).toEqual(['One', 'Two', 'Three'])
    expect(grown.metadata.identifiers).toEqual(openBook(first).metadata.identifiers)
    expect(grown.check()).toEqual([])
  })
})
