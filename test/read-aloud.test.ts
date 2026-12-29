// Read-aloud audio follows the text of a book that is changed.
import { mkdirSync, writeFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { Book } from '../src/api/book'
import { openBook } from '../src/api/openBook'
import type { Chapter, TextBlock } from '../src/api/types'
import { editBook, writeEpub, type Draft, type EditOptions } from '../src/api/write/index'
import { clockOf, secondsOf } from '../src/api/write/overlays'
import { CONTAINER_XML, makeZip } from './helpers'

const X = 'xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"'
const page = (body: string) => `<html ${X}><head><title>t</title></head><body>${body}</body></html>`
/** Each sentence is one second longer than its number. */
const par = (href: string, n: number) => `<par id="p${n}">\r\n<text src="../text/${href}#s${n}"/><audio src="../audio/${href[0]}.mp3" clipBegin="0:00:00.000" clipEnd="${n}.000s"/></par>`
const smil = (href: string, inside: string) => `<smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0"><body><seq id="all" epub:textref="../text/${href}" epub:type="chapter">\r\n${inside}\r\n</seq></body></smil>`
const PAGES: Record<string, string> = {
  'a.xhtml': '<h1 id="one"><span id="s1">One.</span></h1><p><span id="s2">Two</span> <span id="s3">three.</span></p><h1 id="two"><span id="s4">Four.</span></h1><p id="s5">Five.</p><aside id="note"><p id="s6">Six.</p></aside><h1 id="three"><span id="s7">Seven.</span></h1><p id="s8">Eight.</p>',
  'b.xhtml': '<h1 id="four"><span id="s9">Nine.</span></h1><p id="s10">Ten.</p>',
  'c.xhtml': '<h1 id="five">No audio.</h1><p>Eleven.</p>',
}
const TOC: [string, string][] = [['One.', 'a.xhtml#one'], ['Four.', 'a.xhtml#two'], ['Seven.', 'a.xhtml#three'], ['Nine.', 'b.xhtml'], ['No audio.', 'c.xhtml']]
const book = openBook(
  makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language><meta property="dcterms:modified">2020-01-01T00:00:00Z</meta><meta property="media:duration" refines="#oa">0:00:36.000</meta><meta property="media:duration" refines="#ob">19s</meta><meta property="media:duration">0:00:55.000</meta><meta property="media:narrator">N</meta></metadata><manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>${['a', 'b', 'c'].map((n) => `<item id="${n}" href="text/${n}.xhtml" media-type="application/xhtml+xml"${n === 'c' ? '' : ` media-overlay="o${n}"`}/>`).join('')}${['a', 'b'].map((n) => `<item id="o${n}" href="smil/${n}.smil" media-type="application/smil+xml"/><item id="m${n}" href="audio/${n}.mp3" media-type="audio/mpeg"/>`).join('')}</manifest><spine><itemref idref="a"/><itemref idref="b"/><itemref idref="c"/></spine></package>`,
    'OEBPS/nav.xhtml': page(`<nav epub:type="toc"><ol>${TOC.map(([title, href]) => `<li><a href="text/${href}">${title}</a></li>`).join('')}</ol></nav>`),
    ...Object.fromEntries(Object.entries(PAGES).map(([name, body]) => [`OEBPS/text/${name}`, page(body)])),
    'OEBPS/smil/a.smil': smil('a.xhtml', `${[1, 2, 3, 4, 5].map((n) => par('a.xhtml', n)).join('\r\n')}<seq id="n" epub:textref="../text/a.xhtml#note" epub:type="footnote">${par('a.xhtml', 6)}</seq>${[7, 8].map((n) => par('a.xhtml', n)).join('')}`),
    'OEBPS/smil/b.smil': smil('b.xhtml', [9, 10].map((n) => par('b.xhtml', n)).join('')),
    'OEBPS/audio/a.mp3': 'a',
    'OEBPS/audio/b.mp3': 'b',
  }),
)

let count = 0
const change = (what: (draft: Draft, chapters: readonly Chapter[]) => void, options?: EditOptions) => {
  const draft = editBook(book, options)
  what(draft, book.chapters)
  const { bytes, problems } = writeEpub(draft)
  // for a look with EPUBCheck
  if (process.env['READ_ALOUD_DIR']) {
    mkdirSync(process.env['READ_ALOUD_DIR'], { recursive: true })
    writeFileSync(`${process.env['READ_ALOUD_DIR']}/${++count}.epub`, bytes)
  }
  return { now: openBook(bytes), problems }
}
const overlaysOf = (one: Book) => one.epub.files.filter(({ mediaType }) => mediaType === 'application/smil+xml')
/** What is heard, page by page in the order of the book, as the words that light up; and whether all is as it must be. */
function heard(one: Book): string {
  const words: string[] = []
  const seen = new Set<string>()
  let total = 0
  for (const { href, mediaOverlayHref } of one.epub.documents) {
    if (mediaOverlayHref === undefined) continue
    expect(seen.has(mediaOverlayHref), 'one file for each page').toBe(false)
    seen.add(mediaOverlayHref)
    const source = one.epub.source(mediaOverlayHref)!
    const of = (address: string) => new URL(address, `x:/${mediaOverlayHref}`).pathname.slice(1)
    let seconds = 0
    for (const [, text, audio, end] of source.matchAll(/<text src="([^"]*)"\/><audio src="([^"]*)" clipBegin="[^"]*" clipEnd="([^"]*)"/g)) {
      expect(of(text.split('#')[0]), 'of its own page').toBe(href)
      expect(one.file(of(audio)), 'audio is there').toBeDefined()
      const id = text.split('#')[1]
      const [, inside] = new RegExp(` id="${id}">([^<]*)<`).exec(one.epub.source(href)!) ?? []
      words.push(inside ?? `?${id}`)
      seconds += secondsOf(end)!
    }
    for (const [, ref] of source.matchAll(/textref="([^"]*)"/g)) expect(of(ref.split('#')[0]), 'textref').toBe(href)
    const said = one.epub.metadataElements.find(({ name, attributes }) => name === 'meta' && attributes['property'] === 'media:duration' && attributes['refines'] === `#${one.epub.files.find((file) => file.href === mediaOverlayHref)!.id}`) ?? one.epub.metadataElements.flatMap(({ refinements }) => refinements).find(({ attributes }) => attributes['refines'] === `#${one.epub.files.find((file) => file.href === mediaOverlayHref)!.id}`)
    expect(secondsOf(said?.value), `how long ${mediaOverlayHref} is`).toBeCloseTo(seconds)
    total += seconds
  }
  expect(overlaysOf(one).map(({ href }) => href).sort(), 'no file that nothing plays').toEqual([...seen].sort())
  expect(one.metadata.other['media:duration']?.map(secondsOf) ?? [0], 'how long all is').toEqual([total])
  return words.join(' ')
}

describe('read-aloud audio', () => {
  it('stays as it is where no text moves', () => {
    const { now } = change((draft, [one]) => {
      draft.renameChapter(one, 'New')
      draft.addChapter({ title: 'X', content: { text: 'x' } }, { after: one })
    })
    for (const name of ['a', 'b']) expect(now.epub.source(`OEBPS/smil/${name}.smil`)).toBe(book.epub.source(`OEBPS/smil/${name}.smil`))
    expect(now.metadata.other['media:duration']).toEqual(['0:00:55.000'])
  })
  it('is in the order of the book, whatever moves', () => {
    const all = 'One. Two three. Four. Five. Six. Seven. Eight. Nine. Ten.'
    expect(heard(book)).toBe(all)
    const [A, B, C, D] = ['One. Two three.', 'Four. Five. Six.', 'Seven. Eight.', 'Nine. Ten.']
    const moves: [string, (draft: Draft, chapters: readonly Chapter[]) => void, string[]][] = [
      ['to the end', (draft, [one, , , , five]) => draft.moveChapter(one, { after: five }), [B, C, D, A]],
      ['to the front', (draft, [one, two]) => draft.moveChapter(two, { before: one }), [B, A, C, D]],
      ['a file between two chapters of another', (draft, [one, , , four]) => draft.moveChapter(four, { after: one }), [A, D, B, C]],
      ['one without audio between two', (draft, [one, , , , five]) => draft.moveChapter(five, { after: one }), [A, B, C, D]],
      ['a part of a file, between two others', (draft, [, two, , four]) => draft.moveChapter(two, { after: four }), [A, C, D, B]],
      ['two parts', (draft, [one, two, , four]) => { draft.moveChapter(two, { after: four }); draft.moveChapter(one, { after: four }) }, [C, D, B, A]],
      ['one is removed', (draft, [, two]) => draft.removeChapter(two), [A, C, D]],
      ['a file is removed', (draft, [, , , four]) => draft.removeChapter(four), [A, B, C]],
      ['all chapters of a file are removed', (draft, [one, two, three]) => [one, two, three].forEach((chapter) => draft.removeChapter(chapter)), [D]],
    ]
    for (const [name, what, wanted] of moves) {
      const { now } = change(what)
      expect(heard(now), name).toBe(wanted.join(' '))
      expect(now.check(), name).toEqual([])
    }
  })
  it('is right after any mix of changes', () => {
    let seed = 7
    const any = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
    const wordsOf = (chapter: Chapter) => book.leafBlocks(chapter.own).map((block) => ({ block, words: book.text(block) }))
    for (let round = 0; round < 300; round++) {
      const order = book.chapters.map((_, i) => i)
      const gone = new Set<string>()
      const what: string[] = []
      const { now } = change((draft, chapters) => {
        for (let k = 0; k <= any(4); k++) {
          const [i, j] = [order[any(order.length)], order[any(order.length)]]
          const kind = any(4)
          if (kind === 0 && order.length > 1) {
            draft.removeChapter(chapters[i])
            order.splice(order.indexOf(i), 1)
          } else if (kind === 1) {
            const leaves = wordsOf(chapters[i])
            const { block, words } = leaves[any(leaves.length)]
            draft.remove(block)
            gone.add(words)
          } else if (i !== j) {
            draft.moveChapter(chapters[i], { before: chapters[j] })
            order.splice(order.indexOf(i), 1)
            order.splice(order.indexOf(j), 0, i)
          }
          what.push(`${kind} ${i} ${j}`)
        }
      })
      const wanted = order.filter((i) => i < 4).flatMap((i) => wordsOf(book.chapters[i])).filter(({ words }) => !gone.has(words)).map(({ words }) => words)
      expect(heard(now), what.join(', ')).toBe(wanted.join(' '))
    }
  })
  it('of what is not in the book anymore is gone, with its files', () => {
    const { now } = change((draft, [, , , four]) => draft.removeChapter(four))
    expect(now.file('OEBPS/audio/b.mp3')).toBeUndefined()
    expect(now.file('OEBPS/audio/a.mp3')).toBeDefined()
    const { now: none } = change((draft, chapters) => chapters.slice(0, 4).forEach((chapter) => draft.removeChapter(chapter)))
    expect([overlaysOf(none), none.metadata.other['media:duration']]).toEqual([[], undefined])
  })
  it('is not read where a paragraph is removed, and goes on where its words are changed', () => {
    const find = (words: string) => book.leafBlocks(book.span).find((block) => book.text(block) === words) as TextBlock
    expect(heard(change((draft) => draft.remove(find('Five.'))).now)).toBe('One. Two three. Four. Six. Seven. Eight. Nine. Ten.')
    expect(heard(change((draft) => draft.remove(find('Six.'))).now)).toBe('One. Two three. Four. Five. Seven. Eight. Nine. Ten.')
    expect(heard(change((draft) => draft.setInnerHtml(find('Five.'), 'New.')).now)).toBe('One. Two three. Four. New. Six. Seven. Eight. Nine. Ten.')
    // the words are gone, but their place is not
    const { now, problems } = change((draft) => draft.replace(find('Five.'), { text: 'Other.' }))
    expect(heard(now)).toBe('One. Two three. Four.  Six. Seven. Eight. Nine. Ten.')
    expect(problems).toEqual([])
  })
  it('stays with pages that are made anew, and is told of where EPUB 2 has no place for it', () => {
    expect(heard(change(() => {}, { pages: 'plain' }).now).split(' ')).toHaveLength(10)
    const { now, problems } = change(() => {}, { version: '2' })
    expect(overlaysOf(now)).toEqual([])
    expect(now.file('OEBPS/audio/a.mp3')).toBeUndefined()
    expect(problems).toContainEqual(expect.objectContaining({ code: 'cannot_show', severity: 'lost' }))
  })
  it('reads and writes times', () => {
    expect(['0:14:20.500', '12:30', '12.5s', '1.5min', '2h', '250ms', '860.5', 'x', undefined].map(secondsOf)).toEqual([860.5, 750, 12.5, 90, 7200, 0.25, 860.5, undefined, undefined])
    expect([860.5, 3661.0004, 59.9996].map(clockOf)).toEqual(['0:14:20.500', '1:01:01.000', '0:01:00.000'])
  })
})
