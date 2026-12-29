// What a changed book must be: the order that was asked for, with links, ids, lists, and pictures that follow,
// and nothing else changed. The books are packed by hand, and every changed book is looked over as a whole.
import { unzipSync, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import type { Book } from '../src/api/book'
import { openBook } from '../src/api/openBook'
import type { Span } from '../src/api/place'
import type { Chapter, TextBlock } from '../src/api/types'
import { editBook, writeEpub, type AddedChapter, type Content, type Draft, type EditOptions, type NewBook, type NewChapter, type Where } from '../src/api/write/index'
import { isWellFormed } from '../src/write/wellFormed'
import { isSpineError } from './engine'
import { writeEpub as writeSpec } from '../src/write/index'
import { CONTAINER_XML, makeZip, simpleEpub } from './helpers'

interface Entry {
  label: string
  href?: string
  below?: Entry[]
}
interface Given {
  /** The pages in reading order; a text without `<html` is the inside of a body. */
  pages: Record<string, string | Uint8Array>
  /** Pages outside the reading order. */
  others?: Record<string, string | Uint8Array>
  files?: Record<string, string | Uint8Array>
  toc?: Entry[]
  landmarks?: [type: string, href: string][]
  printed?: [label: string, href: string][]
  version?: '2.0' | '3.0'
  metadata?: string
  spine?: string
  /** Attributes of `<item>` and `<itemref>` by address. */
  items?: Record<string, string>
  refs?: Record<string, string>
  language?: string
  /** Without a contents list Spine makes one of the headings. */
  hasNoList?: boolean
}

const XMLNS = 'xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"'
const page = (body: string, head = '', html = '', attributes = '') => `<html ${XMLNS}${html}><head><title>t</title>${head}</head><body${attributes}>${body}</body></html>`
const TYPES: Record<string, string> = { css: 'text/css', png: 'image/png', jpg: 'image/jpeg', svg: 'image/svg+xml', js: 'text/javascript', smil: 'application/smil+xml', ttf: 'font/ttf', xml: 'application/xml', html: 'application/xhtml+xml', htm: 'application/xhtml+xml', xhtml: 'application/xhtml+xml' }
const typeOf = (href: string) => href.endsWith('/cover') ? 'image/jpeg' : TYPES[href.slice(href.lastIndexOf('.') + 1)] ?? 'application/xhtml+xml'
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const link = (href: string) => escape(encodeURI(href))

function pack(given: Given): Uint8Array {
  const { pages, others = {}, files = {}, toc = [], landmarks = [], printed = [], version = '3.0', items = {}, refs = {}, language = 'en' } = given
  const isOld = version === '2.0'
  const whole = (source: string | Uint8Array) => (typeof source !== 'string' || source.includes('<html') ? source : page(source))
  const texts = Object.fromEntries(Object.entries({ ...pages, ...others }).map(([href, source]) => [href, whole(source)]))
  const all = [...Object.keys(texts), ...Object.keys(files)]
  const id = (href: string) => `i${all.indexOf(href)}`
  const list = (entries: Entry[]): string => `<ol>${entries.map(({ label, href, below }) => `<li>${href === undefined ? `<span>${escape(label)}</span>` : `<a href="${link(href)}">${escape(label)}</a>`}${below ? list(below) : ''}</li>`).join('')}</ol>`
  let count = 0
  const points = (entries: Entry[]): string => entries.map(({ label, href = '', below = [] }) => `<navPoint id="n${++count}" playOrder="${count}"><navLabel><text>${escape(label)}</text></navLabel><content src="${link(href)}"/>${points(below)}</navPoint>`).join('')
  const nav = page(`<nav epub:type="toc">${list(toc)}</nav>${landmarks.length > 0 ? `<nav epub:type="landmarks"><ol>${landmarks.map(([type, href]) => `<li><a epub:type="${type}" href="${link(href)}">${type}</a></li>`).join('')}</ol></nav>` : ''}${printed.length > 0 ? `<nav epub:type="page-list">${list(printed.map(([label, href]) => ({ label, href })))}</nav>` : ''}`)
  const ncx = `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head><meta name="dtb:uid" content="u-1"/></head><docTitle><text>T</text></docTitle><navMap>${points(toc)}</navMap></ncx>`
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf" version="${version}" unique-identifier="uid"><metadata>
<dc:identifier id="uid">u-1</dc:identifier><dc:title>The Whole</dc:title>${language && `<dc:language>${language}</dc:language>`}${isOld ? '' : '<meta property="dcterms:modified">2011-02-03T04:05:06Z</meta>'}${given.hasNoList ? '' : '<meta name="spine:chapters" content="settled"/>'}${given.metadata ?? ''}</metadata>
<manifest>${isOld ? '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>' : '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>'}${all.map((href) => `<item id="${id(href)}" href="${link(href)}" media-type="${typeOf(href)}"${items[href] ? ` ${items[href]}` : ''}/>`).join('')}</manifest>
<spine${isOld ? ' toc="ncx"' : ''}${given.spine ?? ''}>${Object.keys(pages).map((href) => `<itemref idref="${id(href)}"${refs[href] ? ` ${refs[href]}` : ''}/>`).join('')}</spine>${isOld && landmarks.length > 0 ? `<guide>${landmarks.map(([type, href]) => `<reference type="${type}" title="${type}" href="${link(href)}"/>`).join('')}</guide>` : ''}</package>`
  return makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'content.opf': opf,
    ...(isOld ? { 'toc.ncx': ncx } : { 'nav.xhtml': nav }),
    ...texts,
    ...files,
  })
}
const open = (given: Given) => openBook(pack(given))

const code = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return isSpineError(error) ? error.code : String(error)
  }
  return 'nothing thrown'
}
const message = (run: () => unknown) => {
  try {
    run()
  } catch (error) {
    return (error as Error).message
  }
  return 'nothing thrown'
}

const TAG = /<([\w:-]+)((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*\/?>/g
const attributesOf = (source: string, ...names: string[]) =>
  [...source.matchAll(TAG)].flatMap(([, , text]) => [...text.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].filter(([, name]) => names.includes(name)).map(([, , a, b]) => (a ?? b).replace(/&lt;/g, '<').replace(/&quot;/g, '"').replace(/&amp;/g, '&')))
const resolve = (from: string, href: string): [path: string, id: string | undefined] => {
  const { pathname, hash } = new URL(href, `http://x/${from.split('/').map(encodeURIComponent).join('/')}`)
  return [decodeURIComponent(pathname.slice(1)), hash === '' ? undefined : decodeURIComponent(hash.slice(1))]
}

const HOLDS: Record<string, RegExp> = { ul: /^li$/, ol: /^li$/, table: /^(?:caption|colgroup|col|thead|tbody|tfoot|tr)$/, tbody: /^tr$/, tr: /^t[dh]$/ }
const NO_BLOCKS = /^(?:p|h[1-6]|pre)$/
const BLOCKS = /^(?:p|h[1-6]|pre|div|section|ul|ol|li|table|tr|td|blockquote|figure|figcaption|hr|aside)$/
/** Elements that stand where HTML has no place for them. */
function misplaced(source: string): string[] {
  const open: string[] = []
  const faults: string[] = []
  for (const [, end, name, , single] of bodyOf(source)!.matchAll(/<(\/?)([\w:-]+)((?:[^<>"']|"[^"]*"|'[^']*')*?)(\/?)>/g)) {
    if (end) {
      open.pop()
      continue
    }
    const around = open[open.length - 1] ?? 'body'
    if (HOLDS[around]?.test(name) === false || (/^(?:li|tr|td|th)$/.test(name) && !HOLDS[around]) || (NO_BLOCKS.test(around) && BLOCKS.test(name))) faults.push(`<${name}> in <${around}>`)
    if (!single) open.push(name)
  }
  return faults
}

/** What must hold for every book that is written: pages that readers take, each id once, and no address that leads to nothing. */
function faultsOf(bytes: Uint8Array): string[] {
  const files = unzipSync(bytes)
  const text = new TextDecoder()
  const faults: string[] = []
  const pages = Object.keys(files).filter((name) => /<html[\s>]/.test(text.decode(files[name])))
  const ids = new Map(pages.map((name) => [name, attributesOf(text.decode(files[name]), 'id', 'name')]))
  for (const name of pages) {
    const source = text.decode(files[name])
    if (!isWellFormed(source, /DTD XHTML/.test(source))) faults.push(`${name} is no XML`)
    if (/spine-mark|spine-new:|undefined|\[object|NaN/.test(source)) faults.push(`${name} has what is of the program: ${source}`)
    if (name !== 'nav.xhtml') faults.push(...misplaced(source).map((fault) => `${name} has ${fault}`))
    const own = attributesOf(source, 'id')
    if (new Set(own).size !== own.length) faults.push(`${name} has an id twice: ${own}`)
    for (const href of attributesOf(source, 'href', 'src')) {
      if (/^[a-z]+:/i.test(href)) continue
      const [path, id] = resolve(name, href)
      if (!files[path]) faults.push(`${name} leads to ${path}, which is not there`)
      else if (id !== undefined && !ids.get(path)?.includes(id)) faults.push(`${name} leads to ${path}#${id}, which is not there`)
    }
  }
  return faults
}
interface Saved {
  book: Book
  problems: readonly { code: string; severity: string; message: string; href?: string }[]
  /** The files of the new book as text. */
  source: (href: string) => string | undefined
  names: string[]
}
function saved(draft: Draft | NewBook): Saved {
  const { bytes, problems } = writeEpub(draft)
  expect(faultsOf(bytes)).toEqual([])
  const files = unzipSync(bytes)
  return { book: openBook(bytes), problems, source: (href) => files[href] && new TextDecoder().decode(files[href]), names: Object.keys(files) }
}
const bodyOf = (source: string | undefined) => source?.slice(source.indexOf('>', source.search(/<body[\s>]/)) + 1, source.lastIndexOf('</body>'))
/** The contents list with the text of each entry. */
const shape = (book: Book) => book.chapters.map(({ title, depth, own }) => `${'  '.repeat(depth)}${title}: ${book.text(own).replace(/\s+/g, ' ').trim()}`)
const chapter = (book: Book, title: string): Chapter => {
  const found = book.chapters.find((one) => one.title === title)
  if (!found) throw new Error(`no chapter ${title}`)
  return found
}
const leaves = (book: Book) => book.leafBlocks(book.span) as TextBlock[]
const block = (book: Book, text: string): TextBlock => {
  const found = leaves(book).find((one) => 'inlines' in one && book.text(one).trim() === text)
  if (!found) throw new Error(`no block ${text}`)
  return found
}
const textAt = (book: Book, href: string) => {
  const target = book.targetOf(href)
  return target ? book.text(target).trim().split('\n')[0] : 'a file'
}
/** What each link of a book leads to. */
const links = (book: Book) =>
  leaves(book).flatMap((one) => ('inlines' in one ? one.inlines.flatMap((inline) => (inline.kind === 'text' && inline.href && !inline.isWebLink ? [`${inline.text} → ${textAt(book, inline.href)}`] : [])) : []))
const pagesOf = (book: Book) => book.epub.documents.map(({ href }) => href)

// ── a list of chapters, moved about ──

/** Files with several chapters, a chapter over two files, chapters below others, and pages with one chapter each. Every chapter has a link to another. */
const TALES = (): Given => ({
  pages: {
    'text/one.xhtml': '<div class="ch"><h1 id="a">A</h1><p>a1 <a href="#c">to C</a></p></div>\n<div class="ch"><h1 id="b">B</h1><p>b1 <a href="two.xhtml#d">to D</a></p><h2 id="b2">B2</h2><p>b2 <a href="three.xhtml#e">to E</a></p></div>\n<div class="ch"><h1 id="c">C</h1><p>c1 and more of it <a href="#a">to A</a></p></div>',
    'text/more.xhtml': '<p>c2</p><p>c3</p>',
    'text/two.xhtml': '<h1 id="d">D</h1><p>d1 <a href="one.xhtml#b2">to B2</a></p>',
    'text/three.xhtml': '<p>d2</p><h1 id="e">E</h1><p>e1 <a href="five.xhtml#f">to F</a></p>',
    'text/five.xhtml': '<h1 id="f">F</h1><p>f1 <a href="one.xhtml#b">to B</a></p>',
    'text/six.xhtml': '<section><h1>G</h1>\n\n<p>g1</p>  </section>',
  },
  toc: [
    { label: 'A', href: 'text/one.xhtml#a' },
    { label: 'B', href: 'text/one.xhtml#b', below: [{ label: 'B2', href: 'text/one.xhtml#b2' }] },
    { label: 'C', href: 'text/one.xhtml#c' },
    { label: 'D', href: 'text/two.xhtml', below: [{ label: 'E', href: 'text/three.xhtml#e' }] },
    { label: 'F', href: 'text/five.xhtml' },
    { label: 'G', href: 'text/six.xhtml' },
  ],
})
const TEXTS: Record<string, string> = { A: 'A a1 to C', B: 'B b1 to D', B2: 'B2 b2 to E', C: 'C c1 and more of it to A c2 c3', D: 'D d1 to B2 d2', E: 'E e1 to F', F: 'F f1 to B', G: 'G g1' }
const LINKS: Record<string, string> = { A: 'to C → C', B: 'to D → D', B2: 'to E → E', C: 'to A → A', D: 'to B2 → B2', E: 'to F → F', F: 'to B → B' }

/** What the calls of a draft come to, worked out in the plainest way. */
interface Item {
  title: string
  text: string
  below: Item[]
  behind?: Item
}
class Model {
  readonly root: Item = { title: '', text: '', below: [] }
  readonly items = new Map<string, Item>()
  constructor(book: Book) {
    const open: Item[] = [this.root]
    for (const { title, depth } of book.chapters) {
      const item: Item = { title, text: TEXTS[title], below: [] }
      open.length = depth + 1
      open[depth].below.push(item)
      open.push(item)
      this.items.set(title, item)
    }
  }
  parentOf(item: Item, from = this.root): Item | undefined {
    return from.below.includes(item) ? from : from.below.map((one) => this.parentOf(item, one)).find(Boolean)
  }
  holds(item: Item, other: Item): boolean {
    return item === other || item.below.some((one) => this.holds(one, other))
  }
  put(item: Item, side: Side, title: string): void {
    const other = this.items.get(title)!
    delete item.behind
    if (side === 'under') other.below.push(item)
    else {
      const { below } = this.parentOf(other)!
      let at = below.indexOf(other)
      if (side === 'after') {
        item.behind = other
        do at++
        while (below[at]?.behind === other)
      }
      below.splice(at, 0, item)
    }
  }
  take(title: string): Item {
    const item = this.items.get(title)!
    const { below } = this.parentOf(item)!
    below.splice(below.indexOf(item), 1)
    return item
  }
  get shape(): string[] {
    const list = (item: Item, depth: number): string[] => item.below.flatMap((one) => [`${'  '.repeat(depth)}${one.title}: ${one.text}`, ...list(one, depth + 1)])
    return list(this.root, 0)
  }
}
type Side = 'after' | 'before' | 'under'
const SIDES: readonly Side[] = ['after', 'before', 'under']
const at = (side: Side, other: Chapter | AddedChapter) => ({ [side]: other }) as unknown as Where

/** The same numbers each time. */
function dice(seed: number): (sides: number) => number {
  let state = seed
  return (sides) => {
    state = (state * 1103515245 + 12345) % 2147483648
    return Math.floor((state / 2147483648) * sides)
  }
}

describe('chapters that are moved', () => {
  it('stand where they were put, wherever that is, with their text, and all links follow', () => {
    const book = open(TALES())
    expect(shape(book)).toEqual(new Model(book).shape)
    const six = book.epub.source('text/six.xhtml')
    for (const { title } of book.chapters) {
      for (const { title: other } of book.chapters) {
        for (const side of SIDES) {
          const model = new Model(book)
          const draft = editBook(book)
          const isWrong = model.holds(model.items.get(title)!, model.items.get(other)!)
          const run = () => draft.moveChapter(chapter(book, title), at(side, chapter(book, other)))
          if (isWrong) {
            expect(code(run)).toBe('invalid_argument')
            continue
          }
          run()
          model.put(model.take(title), side, other)
          const { book: now, problems } = saved(draft)
          expect([title, side, other, shape(now)]).toEqual([title, side, other, model.shape])
          expect(links(now).sort()).toEqual(Object.values(LINKS).sort())
          expect(problems).toEqual([])
          // a page that nobody touched
          if (title !== 'G') expect(now.epub.source('text/six.xhtml')).toBe(six)
        }
      }
    }
  })

  it('also many times, with new ones among them, and others that go', () => {
    const book = open(TALES())
    for (let round = 0; round < 40; round++) {
      const roll = dice(round * 7919 + 1)
      const model = new Model(book)
      const draft = editBook(book)
      const added = new Map<string, AddedChapter>()
      const named = (title: string) => added.get(title) ?? chapter(book, title)
      for (let step = 0; step < 5; step++) {
        const all = [...model.items.values()].filter((item) => model.parentOf(item))
        const [item, other] = [all[roll(all.length)], all[roll(all.length)]]
        const side = SIDES[roll(3)]
        const what = roll(10)
        if (what < 3) {
          const title = `N${step}`
          added.set(title, draft.addChapter({ title, content: { html: `<p>n${step} <a href="#g${step}">x</a></p><p id="g${step}">y</p>` } }, at(side, named(other.title))))
          const made: Item = { title, text: `${title} n${step} x y`, below: [] }
          model.items.set(title, made)
          model.put(made, side, other.title)
        } else if (what < 4 && all.length > 4) {
          draft.removeChapter(named(item.title))
          model.take(item.title)
        } else if (!model.holds(item, other)) {
          draft.moveChapter(named(item.title), at(side, named(other.title)))
          model.put(model.take(item.title), side, other.title)
        }
      }
      const { book: now } = saved(draft)
      expect([round, shape(now)]).toEqual([round, model.shape])
      const isThere = (title: string) => model.shape.some((line) => line.trim().startsWith(`${title}:`))
      const wanted = Object.entries(LINKS).filter(([from, to]) => isThere(from) && isThere(to.split('→ ')[1])).map(([, to]) => to)
      expect(links(now).filter((one) => one.startsWith('to ')).sort()).toEqual(wanted.sort())
    }
  })
})

// ── blocks ──

type Blocks = (text: string) => TextBlock
const from = (first: TextBlock, last: TextBlock) => ({ start: first.start, end: last.end })
const N: Content = { text: 'N' }

describe('a change of blocks', () => {
  it.each<[name: string, body: string, change: (draft: Draft, the: Blocks, book: Book) => void, wanted: string]>([
    ['before the first text of an item goes into the item', '<ul><li>b</li><li>c</li></ul>', (draft, the) => draft.insert(N, { before: the('b') }), '<ul><li><p>N</p>b</li><li>c</li></ul>'],
    ['before a later item goes into that one', '<ul><li>b</li><li>c</li></ul>', (draft, the) => draft.insert(N, { before: the('c') }), '<ul><li>b</li><li><p>N</p>c</li></ul>'],
    ['behind a paragraph of an item stays in the item', '<ul><li><p>b</p></li></ul><p>x</p>', (draft, the) => draft.insert(N, { after: the('b') }), '<ul><li><p>b</p><p>N</p></li></ul><p>x</p>'],
    ['behind a list is before the next paragraph', '<ul><li>b</li></ul><p>x</p>', (draft, the) => draft.insert(N, { before: the('x') }), '<ul><li>b</li></ul><p>N</p><p>x</p>'],
    ['behind a cell stays in the cell', '<table><tr><td>a</td><td>b</td></tr></table>', (draft, the) => draft.insert(N, { after: the('a') }), '<table><tr><td>a<p>N</p></td><td>b</td></tr></table>'],
    ['before a cell stays in the cell', '<table><tr><td>a</td><td>b</td></tr></table>', (draft, the) => draft.insert(N, { before: the('b') }), '<table><tr><td>a</td><td><p>N</p>b</td></tr></table>'],
    ['before and behind the first cell stays in it', '<p>x</p><table><tr><td>a</td><td>b</td></tr></table>', (draft, the) => { draft.insert({ text: '1' }, { before: the('a') }); draft.insert({ text: '2' }, { after: the('a') }) }, '<p>x</p><table><tr><td><p>1</p>a<p>2</p></td><td>b</td></tr></table>'],
    ['behind a quotation stays in it', '<blockquote><p>a</p></blockquote><p>b</p>', (draft, the) => draft.insert(N, { after: the('a') }), '<blockquote><p>a</p><p>N</p></blockquote><p>b</p>'],
    ['behind several blocks is behind the last', '<p>a</p><p>b</p><p>c</p>', (draft, the) => draft.insert(N, { after: from(the('a'), the('b')) }), '<p>a</p><p>b</p><p>N</p><p>c</p>'],
    ['before several blocks is before the first', '<p>a</p><p>b</p><p>c</p>', (draft, the) => draft.insert(N, { before: from(the('b'), the('c')) }), '<p>a</p><p>N</p><p>b</p><p>c</p>'],
    ['behind one block stands in the order of the calls, and before what is put before the next', '<p>a</p><p>b</p>', (draft, the) => { draft.insert({ text: '1' }, { after: the('a') }); draft.insert({ text: '2' }, { before: the('b') }); draft.insert({ text: '3' }, { after: the('a') }) }, '<p>a</p><p>1</p><p>3</p><p>2</p><p>b</p>'],
    ['stays beside a block that is replaced', '<p>a</p><p>b</p>', (draft, the) => { draft.insert({ text: '1' }, { after: the('a') }); draft.insert({ text: '0' }, { before: the('a') }); draft.replace(the('a'), N); draft.insert({ text: '3' }, { after: the('a') }) }, '<p>0</p><p>N</p><p>1</p><p>3</p><p>b</p>'],
    ['stays beside a block that changes inside', '<p>a</p><p>b</p>', (draft, the) => { draft.insert({ text: '1' }, { after: the('a') }); draft.insert({ text: '0' }, { before: the('a') }); draft.setInnerHtml(the('a'), 'A') }, '<p>0</p><p>A</p><p>1</p><p>b</p>'],
    ['goes with what stood around it, but not from beside it', '<p>a</p><p>b</p><p>c</p>', (draft, the) => { draft.insert({ text: '0' }, { before: the('a') }); draft.insert({ text: '1' }, { before: the('b') }); draft.insert({ text: '2' }, { after: the('b') }); draft.replace(from(the('a'), the('b')), N) }, '<p>0</p><p>N</p><p>2</p><p>c</p>'],
    ['is there although the block beside it goes', '<p>a</p><p>b</p>', (draft, the) => { draft.insert(N, { after: the('a') }); draft.remove(the('a')) }, '<p>N</p><p>b</p>'],
    ['of the only paragraph of a quotation takes the quotation along', '<blockquote class="q"><p>a</p></blockquote><p>b</p>', (draft, the) => draft.remove(the('a')), '<p>b</p>'],
    ['of all items takes the list along', '<p>x</p><ul class="q"><li>a</li><li>b</li></ul><p>y</p>', (draft, the) => draft.remove(from(the('a'), the('b'))), '<p>x</p><p>y</p>'],
    ['of one item after the other takes the list along too', '<p>x</p><ul class="q"><li>a</li><li>b</li></ul><p>y</p>', (draft, the) => { draft.remove(the('a')); draft.remove(the('b')) }, '<p>x</p><p>y</p>'],
    ['of one item leaves the others', '<ol><li>a</li><li>b</li><li>c</li></ol>', (draft, the) => draft.remove(the('b')), '<ol><li>a</li><li>c</li></ol>'],
    ['of an item to something else stays in the item', '<ul><li>a</li><li>b</li><li>c</li></ul>', (draft, the) => draft.replace(the('b'), N), '<ul><li>a</li><li><p>N</p></li><li>c</li></ul>'],
    ['of all cells takes the table along', '<p>x</p><table><tr><td>a</td><td></td></tr><tr><td>b</td></tr></table><p>y</p>', (draft, _, book) => draft.remove(book.blocks(book.span)[1]), '<p>x</p><p>y</p>'],
    ['of some cells leaves the grid as it is', '<table><tr><td>a</td><td>b</td><td>c</td></tr></table>', (draft, the) => draft.replace(from(the('a'), the('b')), N), '<table><tr><td><p>N</p></td><td></td><td>c</td></tr></table>'],
    ['of a cell in a table in a cell stays there', '<table><tr><td>a<table><tr><td>i</td><td>j</td></tr></table></td><td>c</td></tr></table>', (draft, the) => { draft.replace(the('i'), N); draft.setInnerHtml(the('j'), 'J') }, '<table><tr><td>a<table><tr><td><p>N</p></td><td>J</td></tr></table></td><td>c</td></tr></table>'],
    ['of the title of a table is its title', '<table><caption>k</caption><tr><td>a</td></tr></table>', (draft, the) => draft.replace(the('k'), N), '<table><caption>N</caption><tr><td>a</td></tr></table>'],
    ['inside the title of a table', '<table><caption class="t">k</caption><tr><td>a</td></tr></table>', (draft, the) => draft.setInnerHtml(the('k'), '<i>K</i>'), '<table><caption class="t"><i>K</i></caption><tr><td>a</td></tr></table>'],
    ['of the words under a picture leaves the picture', '<figure><hr/><img src="https://x.test/i.png" alt=""/><figcaption>k</figcaption></figure>', (draft, the) => draft.replace(the('k'), N), '<figure><hr/><img src="https://x.test/i.png" alt=""/><figcaption>N</figcaption></figure>'],
    ['of the words of an item leaves the list below it', '<ul><li>b<ul><li>c</li></ul></li></ul>', (draft, the) => draft.setInnerHtml(the('b'), 'B<i>1</i>'), '<ul><li>B<i>1</i><ul><li>c</li></ul></li></ul>'],
    ['of words that are in no element of their own', '<div>b<p>c</p>d</div>', (draft, the) => { draft.setInnerHtml(the('b'), 'B'); draft.setInnerHtml(the('d'), 'D') }, '<div>B<p>c</p>D</div>'],
    ['to nothing inside leaves the element', '<p class="x">a</p><p>b</p>', (draft, the) => draft.setInnerHtml(the('a'), ''), '<p class="x"></p><p>b</p>'],
    ['to nothing inside a cell leaves the cell', '<table><tr><td>a</td><td>b</td></tr></table>', (draft, the) => draft.setInnerHtml(the('a'), ''), '<table><tr><td></td><td>b</td></tr></table>'],
    ['before a block that was replaced is still before it', '<p>a</p><p>b</p>', (draft, the) => { draft.replace(the('a'), N); draft.insert({ text: '1' }, { before: the('a') }); draft.insert({ text: '2' }, { before: the('a') }) }, '<p>1</p><p>2</p><p>N</p><p>b</p>'],
    ['of verse and headings', '<pre>a</pre><h2 id="h">h</h2>', (draft, the) => { draft.setInnerHtml(the('a'), 'x\n  y'); draft.setInnerHtml(the('h'), 'H') }, '<pre>x\n  y</pre><h2 id="h">H</h2>'],
    ['of a block between two texts keeps them apart', '<div>a<p>b</p>c</div>', (draft, the) => draft.remove(the('b')), '<div>a<div></div>c</div>'],
    ['of all there is leaves a page', '<p>a</p>', (draft, the) => draft.remove(the('a')), ''],
    ['to several paragraphs, with lines of their own', '<p>a</p>', (draft, the) => draft.replace(the('a'), { text: 'One & <two>.\n\nThree\nfour.' }), '<p>One &amp; &lt;two&gt;.</p>\n<p>Three four.</p>'],
    ['a second time is the second', '<p>a</p><p>b</p>', (draft, the) => { draft.setInnerHtml(the('a'), 'one'); draft.setInnerHtml(the('a'), 'two') }, '<p>two</p><p>b</p>'],
    ['of a removed block puts something there again', '<p>a</p><p>b</p>', (draft, the) => { draft.remove(the('a')); draft.replace(the('a'), N) }, '<p>N</p><p>b</p>'],
    ['to be removed twice is removed', '<p>a</p><p>b</p><p>c</p>', (draft, the) => { draft.remove(from(the('a'), the('b'))); draft.remove(the('a')); draft.remove(the('b')) }, '<p>c</p>'],
    ['with comments, white space, and entities around it changes none of them', '\n <!-- one -->\n<p\n class=\'x\'>a&#160;b</p>\n\t<p>c</p><!-- two --> ', (draft, the) => draft.setInnerHtml(the('c'), 'C'), '\n <!-- one -->\n<p\n class=\'x\'>a&#160;b</p>\n\t<p>C</p><!-- two --> '],
  ])('%s', (_, body, change, wanted) => {
    const source = page(body)
    const book = open({ pages: { 'p.xhtml': source, 'q.xhtml': '<p>other</p>' }, toc: [{ label: 'P', href: 'p.xhtml' }] })
    const draft = editBook(book)
    change(draft, (text) => block(book, text), book)
    const now = saved(draft)
    expect(now.source('p.xhtml')).toBe(source.replace(body, () => wanted))
    expect(now.source('q.xhtml')).toBe(book.epub.source('q.xhtml'))
    expect(now.problems).toEqual([])
  })

  const TWO = (): Given => ({
    pages: { 'a.xhtml': '<h1 id="a">A</h1><p>a1</p><p>a2</p>', 'b.xhtml': '<p>a3</p><p>a4</p>', 'c.xhtml': '<p>a5</p><h1 id="b">B</h1><p>b1</p>', 'd.xhtml': '<h1>C</h1><p>c1</p>' },
    toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'c.xhtml#b' }, { label: 'C', href: 'd.xhtml' }],
  })
  it.each<[name: string, change: (draft: Draft, the: Blocks, book: Book) => void, wanted: string[]]>([
    ['from one file into the next', (draft, the) => draft.replace(from(the('a2'), the('a3')), N), ['A: A a1 N a4 a5', 'B: B b1', 'C: C c1']],
    ['over three files', (draft, the) => draft.replace(from(the('a1'), the('a5')), N), ['A: A N', 'B: B b1', 'C: C c1']],
    ['of the whole text of a chapter over files', (draft, _, book) => draft.replace(chapter(book, 'A').own, N), ['A: N', 'B: B b1', 'C: C c1']],
    ['of the whole text of a chapter that ends with its file', (draft, _, book) => draft.replace(chapter(book, 'B').own, N), ['A: A a1 a2 a3 a4 a5', 'B: N', 'C: C c1']],
    ['of the last chapter', (draft, _, book) => draft.replace(chapter(book, 'C').own, N), ['A: A a1 a2 a3 a4 a5', 'B: B b1', 'C: N']],
    ['behind chapters, wherever they end', (draft, _, book) => { for (const { own, title } of book.chapters) draft.insert({ text: title.toLowerCase() }, { after: own }) }, ['A: A a1 a2 a3 a4 a5 a', 'B: B b1 b', 'C: C c1 c']],
    ['before chapters, wherever they begin', (draft, _, book) => { for (const { own, title } of book.chapters.slice(0, 1)) draft.insert({ text: title.toLowerCase() }, { before: own }) }, ['A: a A a1 a2 a3 a4 a5', 'B: B b1', 'C: C c1']],
    ['at the end of one file and the start of the next', (draft, the) => { draft.insert({ text: '1' }, { after: the('a2') }); draft.insert({ text: '2' }, { before: the('a3') }) }, ['A: A a1 a2 1 2 a3 a4 a5', 'B: B b1', 'C: C c1']],
  ])('%s', (_, change, wanted) => {
    const book = open(TWO())
    const draft = editBook(book)
    change(draft, (text) => block(book, text), book)
    const now = saved(draft)
    expect(shape(now.book)).toEqual(wanted)
    expect(now.problems).toEqual([])
    expect(pagesOf(now.book)).toEqual(pagesOf(book))
  })

  it('puts what stands behind a file into that file', () => {
    const book = open(TWO())
    const draft = editBook(book)
    draft.insert(N, { after: { start: book.epub.documents[1].start, end: book.epub.documents[1].end } })
    const now = saved(draft)
    expect(bodyOf(now.source('b.xhtml'))).toBe('<p>a3</p><p>a4</p><p>N</p>')
    expect(now.source('c.xhtml')).toBe(book.epub.source('c.xhtml'))
  })

  it('goes along with its chapter, and only there', () => {
    const book = open(TWO())
    const draft = editBook(book)
    draft.setInnerHtml(block(book, 'a2'), 'A2')
    draft.replace(block(book, 'a5'), { text: 'A5' })
    draft.insert({ text: 'new' }, { before: block(book, 'a4') })
    draft.setInnerHtml(block(book, 'b1'), 'B1')
    draft.moveChapter(chapter(book, 'A'), { after: chapter(book, 'C') })
    expect(shape(saved(draft).book)).toEqual(['B: B B1', 'C: C c1', 'A: A a1 A2 a3 new a4 A5'])
  })

  it('in a page with the line ends of old systems changes nothing else', () => {
    for (const end of ['\r\n', '\r']) {
      const source = page(`<p>a</p>${end}<p>b${end}c</p>${end}<p>d</p>`)
      const book = open({ pages: { 'p.xhtml': source } })
      const draft = editBook(book)
      draft.setInnerHtml(block(book, 'a'), 'A')
      const now = saved(draft)
      expect(now.source('p.xhtml')!.replace(/\r\n?/g, '\n')).toBe(source.replace(/\r\n?/g, '\n').replace('<p>a', '<p>A'))
    }
  })

  it('takes no links and pictures from what stands there, as the page has them', () => {
    const book = open({ pages: { 'text/p.xhtml': '<p id="x">a <a href="../q.xhtml#q">l</a> <img src="../i/1.png" alt="one"/> <a href="#y">y</a></p><p id="y">z</p>', 'q.xhtml': '<p id="q">b</p>' }, files: { 'i/1.png': 'p', 'i/2.png': 'q' } })
    const draft = editBook(book)
    const one = leaves(book)[0]
    const html = book.epub.innerHtml(one)
    draft.setInnerHtml(one, `${html} <img src="../i/2.png" alt="two"/> <a href="#q">also</a> <a href="https://x.test/">web</a>`)
    const now = saved(draft)
    expect(now.source('text/p.xhtml')).toContain(`<p id="x">${html} <img src="../i/2.png" alt="two"/> <a href="../q.xhtml#q">also</a> <a href="https://x.test/">web</a></p>`)
    expect(links(now.book)).toEqual(['l → b', 'y → z', 'also → b'])
  })

  it('that cannot be made is told, and the book is as it was', () => {
    // two texts in one cell, with a table between them
    const body = '<table><tr><td>a<table><tr><td>i</td></tr></table>b</td><td>c</td></tr></table>'
    const book = open({ pages: { 'p.xhtml': body } })
    const draft = editBook(book)
    draft.setInnerHtml(block(book, 'a'), 'A')
    const now = saved(draft)
    expect(now.problems).toMatchObject([{ code: 'markup', severity: 'lost', href: 'p.xhtml', at: block(book, 'a').start, message: expect.stringContaining('cell') }])
    expect(now.source('p.xhtml')).toBe(book.epub.source('p.xhtml'))
  })
})

// ── links, ids, and lists ──

describe('links to what has moved', () => {
  /** Two files with the same ids, and a link to each. */
  const same = (id: string): Given => {
    const [written, linked] = [escape(id).replace(/"/g, '&quot;'), encodeURIComponent(id)]
    const file = (a: string, b: string) => `<h1 id="${written}">${a}</h1><p id="n"><a name="old">${a}1</a> <a href="#${linked}">own ${a}</a></p><h1 id="${b}">${b}</h1><p>${b}1 and some more words</p>`
    return {
      pages: { 'x/one.xhtml': file('A', 'B') + '<h1 id="C">C</h1><p>c1 and some more words of the longest page</p>', 'y/two.xhtml': file('D', 'E'), 'z.xhtml': `<h1>Z</h1><p>${['x/one.xhtml', `x/one.xhtml#${linked}`, 'x/one.xhtml#n', 'y/two.xhtml', `y/two.xhtml#${linked}`, 'y/two.xhtml#n', 'y/two.xhtml#E', 'y/two.xhtml#old'].map((href) => `<a href="${href}">${href}</a>`).join(' ')}</p>` },
      toc: [{ label: 'A', href: 'x/one.xhtml' }, { label: 'B', href: 'x/one.xhtml#B' }, { label: 'C', href: 'x/one.xhtml#C' }, { label: 'D', href: 'y/two.xhtml' }, { label: 'E', href: 'y/two.xhtml#E' }, { label: 'Z', href: 'z.xhtml' }],
    }
  }
  it.each(['t', 'a.b(c)', 'é', '1+1$'])('lead there, though two pages that become one have the same id %s', (id) => {
    const book = open(same(id))
    const old = links(book)
    expect(old).toHaveLength(10)
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'D'), { before: chapter(book, 'B') })
    const now = saved(draft)
    expect(shape(now.book).map((line) => line[0]).join('')).toBe('ADBCEZ')
    expect(pagesOf(now.book)).toEqual(['x/one.xhtml', 'y/two.xhtml', 'z.xhtml'])
    expect(links(now.book).sort()).toEqual(old.sort())
    expect(now.problems).toEqual([])
  })

  it.each<[string, Side, string, string]>([
    ['A', 'after', 'Z', 'BCDEZA'],
    ['A', 'after', 'D', 'BCDAEZ'],
    ['A', 'before', 'E', 'BCDAEZ'],
    ['D', 'after', 'Z', 'ABCEZD'],
    ['D', 'before', 'A', 'DABCEZ'],
    ['Z', 'before', 'B', 'AZBCDE'],
    ['Z', 'before', 'E', 'ABCDZE'],
  ])('lead there, to a page as to its first chapter: %s %s %s', (title, side, other, order) => {
    const book = open(same('t'))
    const draft = editBook(book)
    draft.moveChapter(chapter(book, title), at(side, chapter(book, other)))
    const now = saved(draft)
    expect(shape(now.book).map((line) => line[0]).join('')).toBe(order)
    expect(links(now.book).sort()).toEqual(links(book).sort())
    expect(now.problems).toEqual([])
  })
  it('lead to a second name, if the first is taken there', () => {
    const file = (a: string, more: string) => `<h1 id="${a}">${a}</h1><p id="n">${a}1 <a href="#n">own ${a}</a></p>${more}`
    const book = open({ pages: { 'a.xhtml': file('A', '<p id="n-2">second</p><p id="n-3">third</p><h1 id="B">B</h1><p>b1</p><p>b2</p>'), 'c.xhtml': `${file('C', '<p id="n-2">fourth <a href="a.xhtml#n-2">x</a></p>')}<h1 id="D">D</h1><p>d1 <a href="#n">c1</a> <a href="#n-2">c2</a></p>` }, toc: ['A', 'B'].map((label) => ({ label, href: `a.xhtml#${label}` })).concat(['C', 'D'].map((label) => ({ label, href: `c.xhtml#${label}` }))) })
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'C'), { before: chapter(book, 'B') })
    const { book: now } = saved(draft)
    expect(pagesOf(now)).toEqual(['a.xhtml', 'c.xhtml'])
    expect(links(now).sort()).toEqual(links(book).sort())
    // what was in this page before has the names it had
    for (const id of ['A', 'n', 'n-2', 'n-3', 'B']) expect(textAt(now, `a.xhtml#${id}`)).toBe(textAt(book, `a.xhtml#${id}`))
  })
  it('that a page has to itself stay as they are when chapters change places in it', () => {
    const book = open({ pages: { 'a.xhtml': '<h1 id="a">A</h1><p id="n">a1 <a href="#c">c</a></p><h1 id="b">B</h1><p>b1 <a href="#n">n</a></p><p>b2</p><h1 id="c">C</h1><p>c1</p>', 'd.xhtml': '<h1>D</h1><p><a href="a.xhtml#n">n</a></p>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'a.xhtml#b' }, { label: 'C', href: 'a.xhtml#c' }, { label: 'D', href: 'd.xhtml' }] })
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'A'), { after: chapter(book, 'B') })
    const now = saved(draft)
    expect(shape(now.book)).toEqual(['B: B b1 n b2', 'A: A a1 c', 'C: C c1', 'D: D n'])
    for (const id of ['a', 'n', 'b', 'c']) expect(textAt(now.book, `a.xhtml#${id}`)).toBe(textAt(book, `a.xhtml#${id}`))
    expect(now.source('d.xhtml')).toBe(book.epub.source('d.xhtml'))
  })
  it('lead there with spaces around the address, and leave pictures that are in the page', () => {
    for (const end of ['\n', '\r']) {
      const book = open({ pages: { 'x/a.xhtml': `<h1>A</h1>${end}<p id="n">a1 <a href=" ../c.xhtml#c ">to c1</a> <a href="">none</a> <img src="data:image/png;base64,AAAA" alt="d"/> <img src=" ../i.png" alt="i"/></p>`, 'c.xhtml': `<h1>C</h1>${end}<p id="c">c1 <a\thref = 'x/a.xhtml#n'>to a1</a></p>${end}<h1 id="d">D</h1>${end}<p>d1 and more</p>` }, files: { 'i.png': 'x' }, toc: [{ label: 'A', href: 'x/a.xhtml' }, { label: 'C', href: 'c.xhtml' }, { label: 'D', href: 'c.xhtml#d' }] })
      const draft = editBook(book)
      draft.moveChapter(chapter(book, 'C'), { after: chapter(book, 'D') })
      draft.moveChapter(chapter(book, 'A'), { before: chapter(book, 'C') })
      const now = saved(draft)
      expect(shape(now.book)).toEqual(['D: D d1 and more', 'A: A a1 to c1 none', 'C: C c1 to a1'])
      expect(links(now.book).filter((one) => one.startsWith('to')).sort()).toEqual(['to a1 → a1 to c1 none', 'to c1 → c1 to a1'])
      expect(now.names.some((name) => now.source(name)!.includes('src="data:image/png;base64,AAAA"'))).toBe(true)
    }
  })
  it('with half an escape in them do no harm', () => {
    const book = open({ pages: { 'a.xhtml': '<h1>A</h1><p id="5%">a1</p>', 'c.xhtml': '<h1>C</h1><p id="100%">c1 <a href="a.xhtml#5%">a</a> <a href="#100%">c</a></p>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'C', href: 'c.xhtml' }] })
    const draft = editBook(book)
    draft.removeChapter(chapter(book, 'A'))
    const { bytes, problems } = writeEpub(draft)
    expect(shape(openBook(bytes))).toEqual(['C: C c1 a c'])
    expect(problems).toMatchObject([{ href: 'a.xhtml#5%' }])
  })
  it('lead to the page, if what they name was around chapters that have all left it', () => {
    const book = open({ pages: { 'a.xhtml': '<h1 id="z">Z</h1><p>z1 is so long</p><p>z2</p><p>z3</p><div id="w"><h1 id="a">A</h1><p>a1</p><h1 id="b">B</h1><p>b1</p></div>', 'c.xhtml': '<h1>C</h1><p><a href="a.xhtml#w">w</a></p>', 'd.xhtml': '<h1>D</h1>' }, toc: [{ label: 'Z', href: 'a.xhtml#z' }, { label: 'A', href: 'a.xhtml#a' }, { label: 'B', href: 'a.xhtml#b' }, { label: 'C', href: 'c.xhtml' }, { label: 'D', href: 'd.xhtml' }] })
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'A'), { after: chapter(book, 'C') })
    draft.moveChapter(chapter(book, 'B'), { after: chapter(book, 'D') })
    const now = saved(draft)
    expect(shape(now.book).map((line) => line[0]).join('')).toBe('ZCADB')
    expect(links(now.book)).toHaveLength(1)
    expect(now.problems).toEqual([])
  })

  it.each<[string, string, string[]]>([['A', 'BCA', ['p → a1 1', '1 → note back', 'back → a1 1']], ['B', 'ACB', ['1 → note back', 'p → a1 1', 'back → a1 1']]])('lead there from the pages outside the reading order too: %s', (title, order, wanted) => {
    const book = open({
      pages: { 'one.xhtml': '<h1 id="a">A</h1><p id="p">a1 <a href="n.xhtml#n1">1</a></p><h1 id="b">B</h1><p>b1 <a href="#p">p</a></p>', 'two.xhtml': '<h1>C</h1><p>c1</p>' },
      others: { 'n.xhtml': '<p id="n1">note <a href="one.xhtml#p">back</a></p>' },
      toc: [{ label: 'A', href: 'one.xhtml#a' }, { label: 'B', href: 'one.xhtml#b' }, { label: 'C', href: 'two.xhtml' }],
    })
    const draft = editBook(book)
    draft.moveChapter(chapter(book, title), { after: chapter(book, 'C') })
    const { book: now, problems } = saved(draft)
    expect(shape(now).map((line) => line[0]).join('')).toBe(`${order}:`)
    expect(links(now)).toEqual(wanted)
    expect(problems).toEqual([])
  })

  const LISTS = (): Given => ({
    pages: { 'a.xhtml': '<h1 id="a">A</h1><p>a1 <span id="p2"></span>a2</p><p id="s">a3</p><h1 id="b">B</h1><p id="p3">b1</p>', 'c.xhtml': '<h1>C</h1><p id="p4">c1 <a href="a.xhtml#s">s</a></p>' },
    toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'a.xhtml#b' }, { label: 'C', href: 'c.xhtml' }],
    landmarks: [['cover', 'a.xhtml'], ['bodymatter', 'a.xhtml#b'], ['dedication', 'a.xhtml#s'], ['preface', 'c.xhtml']],
    printed: [['1', 'a.xhtml'], ['2', 'a.xhtml#p2'], ['3', 'a.xhtml#p3'], ['4', 'c.xhtml#p4']],
  })
  const texts = (book: Book, entries: readonly { label: string; href: string }[]) => entries.map(({ label, href }) => `${label}: ${textAt(book, href)}`)
  const LANDMARKS = ['cover: A', 'bodymatter: B', 'dedication: a3', 'preface: C']
  const PRINTED = ['1: A', '2: a1 a2', '3: b1', '4: c1 s']
  it.each<[string, (draft: Draft, the: (title: string) => Chapter, book: Book) => void, string[], string[]]>([
    ['stay without changes', () => {}, LANDMARKS, PRINTED],
    ['stay when a title changes', (draft, the) => draft.renameChapter(the('A'), 'AA'), LANDMARKS.map((one) => one.replace(/: A$/, ': AA')), PRINTED.map((one) => one.replace(/: A$/, ': AA'))],
    ['follow a chapter to another page', (draft, the) => draft.moveChapter(the('B'), { after: the('C') }), LANDMARKS, PRINTED],
    ['follow the first chapter of a page', (draft, the) => draft.moveChapter(the('A'), { after: the('C') }), LANDMARKS, PRINTED],
    ['of a chapter that is removed go too', (draft, the) => draft.removeChapter(the('A')), ['bodymatter: B', 'preface: C'], ['3: b1', '4: c1 s']],
    ['of the last chapter of a page that is removed go too', (draft, the) => draft.removeChapter(the('B')), ['cover: A', 'dedication: a3', 'preface: C'], ['1: A', '2: a1 a2', '4: c1 s']],
    ['of a page that is removed go too', (draft, the) => draft.removeChapter(the('C')), LANDMARKS.slice(0, 3), PRINTED.slice(0, 3)],
    ['of a block that is replaced lead to what is there instead', (draft, _, book) => { draft.replace(block(book, 'a3'), { text: 'new' }); draft.replace(block(book, 'a1 a2'), { text: 'more' }) }, ['cover: A', 'bodymatter: B', 'dedication: new', 'preface: C'], ['1: A', '2: more', '3: b1', '4: c1 s']],
    ['of a block that is removed lead to what follows', (draft, _, book) => { draft.remove(block(book, 'a3')); draft.remove(block(book, 'a1 a2')) }, ['cover: A', 'bodymatter: B', 'dedication: B', 'preface: C'], ['1: A', '2: B', '3: b1', '4: c1 s']],
  ])('landmarks and printed pages %s', (_, change, landmarks, printed) => {
    const book = open(LISTS())
    const draft = editBook(book)
    change(draft, (title) => chapter(book, title), book)
    const { book: now } = saved(draft)
    expect(texts(now, now.epub.landmarks)).toEqual(landmarks)
    expect(texts(now, now.epub.printedPages)).toEqual(printed)
  })

  it('of a removed chapter are plain text, and each target is told once with its number', () => {
    const book = open({ pages: { 'a.xhtml': '<h1 id="a">A</h1><p id="s">a1</p>', 'c.xhtml': '<h1>C</h1><p><a class="l" href="a.xhtml#s">s</a> <a href="a.xhtml#s">t</a> <a href="a.xhtml">f</a> <a href="#c">c</a></p><p id="c">c1</p>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'C', href: 'c.xhtml' }] })
    const draft = editBook(book)
    draft.removeChapter(chapter(book, 'A'))
    const now = saved(draft)
    expect(bodyOf(now.source('c.xhtml'))).toBe('<h1>C</h1><p><a class="l">s</a> <a>t</a> <a>f</a> <a href="#c">c</a></p><p id="c">c1</p>')
    expect(now.problems).toMatchObject([{ code: 'markup', severity: 'info', href: 'a.xhtml#s', message: expect.stringMatching(/^2 .*a\.xhtml#s/) }, { code: 'markup', severity: 'info', href: 'a.xhtml', message: expect.stringMatching(/^1 /) }])
    expect(now.names).not.toContain('a.xhtml')
  })

  it('of a removed chapter are told also if they are written with an escape', () => {
    const book = open({ pages: { 'a.xhtml': '<h1 id="\u00e9">A</h1><p>a1</p><h1 id="b">B</h1>', 'c.xhtml': '<h1>C</h1><p><a href="a.xhtml#%C3%A9">s</a></p>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'a.xhtml#b' }, { label: 'C', href: 'c.xhtml' }] })
    const draft = editBook(book)
    draft.removeChapter(chapter(book, 'A'))
    const now = saved(draft)
    expect(bodyOf(now.source('c.xhtml'))).toBe('<h1>C</h1><p><a>s</a></p>')
    expect(now.problems).toMatchObject([{ code: 'markup', severity: 'info', href: 'a.xhtml#%C3%A9' }])
  })
  it('stay beside a block that is replaced, only where something leads to it', () => {
    const book = open({
      pages: { 'a.xhtml': '<p id="one">1</p><p id="two">2</p><p id="three">3</p><table><tr><td id="six">6</td><td id="seven">7</td></tr></table><p id="q&quot;&amp;">8</p>', 'b.xhtml': '<p><a href="a.xhtml#two">2</a> <a href="a.xhtml#seven">7</a> <a href="a.xhtml#q&quot;&amp;">8</a></p>' },
      toc: [{ label: 'A', href: 'a.xhtml#one' }, { label: 'B', href: 'b.xhtml', below: [{ label: 'Three', href: 'a.xhtml#three' }] }],
    })
    const draft = editBook(book)
    for (const text of ['1', '2', '3', '6', '7', '8']) draft.replace(block(book, text), { text: `N${text}` })
    const now = saved(draft)
    expect(bodyOf(now.source('a.xhtml'))).toBe('<div id="one"></div><p>N1</p><div id="two"></div><p>N2</p><div id="three"></div><p>N3</p><table><tr><td id="six"><p>N6</p></td><td id="seven"><p>N7</p></td></tr></table><div id="q&quot;&amp;"></div><p>N8</p>')
    expect(links(now.book)).toEqual(expect.arrayContaining(['2 → N2', '8 → N8']))
  })

  it('stay once, though the new block has the same id', () => {
    const book = open({ pages: { 'a.xhtml': '<p id="s">a1</p><p id="t">a2</p>', 'b.xhtml': '<p><a href="a.xhtml#s">s</a> <a href="a.xhtml#t">t</a></p>' } })
    const draft = editBook(book)
    draft.replace(block(book, 'a1'), { html: '<p>x</p><p id="s">new</p>' })
    draft.setInnerHtml(block(book, 'a2'), 'A2 <a href="#s">s</a>')
    const now = saved(draft)
    expect(bodyOf(now.source('a.xhtml'))).toBe('<p>x</p><p id="s">new</p><p id="t">A2 <a href="#s">s</a></p>')
    expect(links(now.book)).toEqual(['s → new', 's → new', 't → A2 s'])
  })

  it('in new content lead to files, pages, and ids, from the top of the book', () => {
    const book = open({ pages: { 'text/a.xhtml': '<h1 id="a">A</h1><p>a1</p>', 'text/b.xhtml': '<h1 id="b">B</h1><p>b1</p>' }, files: { 'i/1.png': 'x', 'i/2.png': 'y' }, toc: [{ label: 'A', href: 'text/a.xhtml' }, { label: 'B', href: 'text/b.xhtml' }] })
    const draft = editBook(book)
    draft.setFile({ href: 'more/3.png', bytes: new Uint8Array(1) })
    draft.insert({ html: '<p id="m"><a href="text/b.xhtml">page</a> <a href="/text/a.xhtml">top</a> <a href="#b">id</a> <a href="i/1.png">file</a> <a href="more/3.png">new</a> <a href="https://x.test/a">web</a> <a href="no/such.png">none</a> <a href="#new">new id</a> <img src="i/2.png" alt="2"/></p>' }, { after: block(book, 'a1') })
    draft.addChapter({ title: 'New', id: 'new', content: { html: '<p><a href="#m">m</a></p>' } })
    const now = saved(draft)
    expect(bodyOf(now.source('text/a.xhtml'))).toBe('<h1 id="a">A</h1><p>a1</p><p id="m"><a href="b.xhtml">page</a> <a href="a.xhtml">top</a> <a href="b.xhtml#b">id</a> <a href="../i/1.png">file</a> <a href="../more/3.png">new</a> <a href="https://x.test/a">web</a> <a>none</a> <a href="new-chapter-2.xhtml#new">new id</a> <img src="../i/2.png" alt="2"/></p>')
    expect(links(now.book)).toContain('m → page top id file new web none new id')
    expect(now.problems).toMatchObject([{ code: 'markup', severity: 'info', href: 'no/such.png', message: expect.stringContaining('what is put in') }])
    const other = editBook(book)
    other.replace(block(book, 'a1'), { html: '<p><a href="#nowhere">x</a></p>' })
    expect(saved(other).problems).toMatchObject([{ href: '#nowhere', message: expect.stringContaining('the new text') }])
  })

  it('in changed words lead to what they name, though another page has the same id', () => {
    const book = open({ pages: { 'a.xhtml': '<p>a</p><p id="n">an</p>', 'b.xhtml': '<p>b</p><p id="n">bn</p>', 'c.xhtml': '<p id="x">cx</p>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'b.xhtml' }, { label: 'C', href: 'c.xhtml' }] })
    const draft = editBook(book)
    draft.setInnerHtml(block(book, 'b'), 'b <a href="#n">own</a> <a href="a.xhtml#n">other</a> <a href="c.xhtml#x">old</a>')
    draft.replace(block(book, 'a'), { html: '<p>a <a href="#n">first</a></p>' })
    draft.addChapter({ title: 'X', id: 'x', content: { text: 'new' } })
    expect(links(saved(draft).book)).toEqual(['first → an', 'own → bn', 'other → an', 'old → cx'])
  })

  it('in new content lead to new chapters, whatever moves then', () => {
    const book = open(TALES())
    const draft = editBook(book)
    const x = draft.addChapter({ title: 'X', id: 'x', content: { html: '<p id="x1">x <a href="#y1">to y1</a> <a href="#e">to E</a></p>' } }, { after: chapter(book, 'A') })
    const y = draft.addChapter({ title: 'Y', content: { blocks: [{ kind: 'paragraph', ids: ['y1'], inlines: [{ kind: 'text', text: 'y ' }, { kind: 'text', text: 'to X', href: '#x' }] }] } }, { after: chapter(book, 'G') })
    draft.insert({ html: '<p>i <a href="#x1">to x1</a></p>' }, { after: block(book, 'g1') })
    expect(links(saved(draft).book).filter((one) => /^to x/i.test(one)).sort()).toEqual(['to X → X', 'to x1 → x to y1 to E'])
    draft.setInnerHtml(block(book, 'd2'), 'd2 <a href="#y1">to y1</a>')
    draft.moveChapter(x, { after: y })
    draft.moveChapter(chapter(book, 'D'), { before: chapter(book, 'B') })
    const { book: now, problems } = saved(draft)
    expect(shape(now).map((line) => line.trim().split(':')[0])).toEqual(['A', 'D', 'E', 'B', 'B2', 'C', 'F', 'G', 'Y', 'X'])
    expect(links(now).sort()).toEqual([...Object.values(LINKS), 'to y1 → y to X', 'to y1 → y to X', 'to E → E', 'to X → X', 'to x1 → x to y1 to E'].sort())
    expect(problems).toEqual([])
  })
})

// ── the contents list ──

describe('the contents list', () => {
  const HEADINGS: Given = {
    hasNoList: true,
    pages: { 'f.xhtml': [1, 2, 3, 4, 5, 6].map((n) => `<h2>Chapter ${n}</h2><p>${'It rained on the harbour all day. '.repeat(600)}</p>`).join('') },
    toc: [{ label: 'Start', href: 'f.xhtml' }],
  }
  const numbers = (book: Book) => book.chapters.map(({ title, own }) => `${title}=${book.text(own).split('\n')[0]}`)

  it('that Spine made stays right when chapters move, come, and go', () => {
    const book = open(HEADINGS)
    const all = [1, 2, 3, 4, 5, 6].map((n) => `Chapter ${n}=Chapter ${n}`)
    expect(numbers(book)).toEqual(all)
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'Chapter 5'), { before: chapter(book, 'Chapter 2') })
    draft.addChapter({ title: 'Interlude', content: N }, { before: chapter(book, 'Chapter 4') })
    draft.removeChapter(chapter(book, 'Chapter 3'))
    draft.renameChapter(chapter(book, 'Chapter 6'), 'The End')
    const { book: now } = saved(draft)
    expect(numbers(now)).toEqual([all[0], all[4], all[1], 'Interlude=Interlude', all[3], 'The End=The End'])
    // and again, since a book with a list of its own is read by that
    const more = editBook(now)
    more.moveChapter(chapter(now, 'The End'), { before: chapter(now, 'Chapter 1') })
    expect(numbers(saved(more).book)).toEqual(['The End=The End', all[0], all[4], all[1], 'Interlude=Interlude', all[3]])
  })

  it('that Spine made is written with an address for each chapter', () => {
    const book = open(HEADINGS)
    const draft = editBook(book)
    draft.renameChapter(chapter(book, 'Chapter 2'), 'Two')
    const { book: now } = saved(draft)
    expect(numbers(now)).toEqual(['Chapter 1=Chapter 1', 'Two=Two', 'Chapter 3=Chapter 3', 'Chapter 4=Chapter 4', 'Chapter 5=Chapter 5', 'Chapter 6=Chapter 6'])
    expect(new Set(now.epub.toc.map(({ href }) => href)).size).toBe(6)
    expect(now.chapters.map(({ own }) => now.text(own))).toEqual(book.chapters.map(({ own }) => book.text(own).replace(/^Chapter 2\n/, 'Two\n')))
  })

  it('that Spine made leads to each chapter, though no page changes', () => {
    const book = open(HEADINGS)
    const draft = editBook(book)
    draft.addChapter({ title: 'After all', content: N })
    const { book: now, problems } = saved(draft)
    expect(numbers(now)).toEqual([...[1, 2, 3, 4, 5, 6].map((n) => `Chapter ${n}=Chapter ${n}`), 'After all=After all'])
    expect(problems).toEqual([])
    // the first chapter begins where the page does, and needs no more
    expect(now.epub.toc[0].href).toMatch(/^f\.xhtml/)
  })
  it('can change, and what the package says of the book stays', () => {
    const book = open({ ...TALES(), metadata: '<meta name="maker" content="by hand"/><dc:rights>None</dc:rights>' })
    const draft = editBook(book)
    draft.renameChapter(chapter(book, 'A'), 'AA')
    const now = saved(draft)
    expect(now.source('content.opf')).toContain('<meta name="maker" content="by hand"/>')
    expect(now.book.metadata).toEqual(book.metadata)
  })
  it('is what the app made of it, and not looked for in the headings again', () => {
    const book = open(HEADINGS)
    const draft = editBook(book)
    for (const one of book.chapters.slice(1)) draft.renameChapter(one, '')
    const { book: now } = saved(draft)
    expect(now.chapters.map(({ title }) => title)).toEqual(['Chapter 1'])
    const again = editBook(now)
    again.renameChapter(now.chapters[0], 'All')
    const once = saved(again)
    expect(once.book.chapters.map(({ title }) => title)).toEqual(['All'])
    expect(once.source('content.opf')!.match(/spine:chapters/g)).toHaveLength(1)
  })
  it('leads to the page where the book names an id that is not there, and keeps those that are, however they are written', () => {
    const book = open({ pages: { 'a.xhtml': '<h1>A</h1>', 'b.xhtml': '<h1>B</h1><p id="p">b1</p>', 'c.xhtml': '<p>x</p><h1 id="\u00e9 1">C</h1>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'b.xhtml#gone' }, { label: 'C', href: 'c.xhtml#\u00e9 1' }], landmarks: [['bodymatter', 'b.xhtml#gone'], ['preface', 'b.xhtml#p'], ['toc', 'c.xhtml#\u00e9 1']], printed: [['1', 'b.xhtml#gone'], ['2', 'b.xhtml#p'], ['3', 'c.xhtml#\u00e9 1']] })
    const draft = editBook(book)
    draft.renameChapter(chapter(book, 'A'), 'AA')
    draft.insert({ html: '<p id="new">n</p>' }, { after: block(book, 'b1') })
    const { book: now } = saved(draft)
    expect(shape(now)).toEqual(['AA: AA', 'B: B b1 n x', 'C: C'])
    expect(now.epub.toc.map(({ href }) => decodeURI(href))).toEqual(['a.xhtml', 'b.xhtml', 'c.xhtml#\u00e9 1'])
    expect(now.epub.landmarks.map(({ label }) => label)).toEqual(['preface', 'toc'])
    expect(now.epub.printedPages.map(({ label }) => label)).toEqual(['2', '3'])
  })

  const PARTS: Given = {
    pages: { 'a.xhtml': '<p>front</p><h1 id="a">A</h1><p>a1</p>', 'b.xhtml': '<h1>B</h1><p>b1</p><h2 id="b2">B2</h2><p>b2</p>' },
    others: { 'n.xhtml': '<p>note</p>' },
    toc: [{ label: 'Part', below: [{ label: 'A', href: 'a.xhtml#a' }, { label: 'B', href: 'b.xhtml', below: [{ label: 'B2', href: 'b.xhtml#b2' }] }] }],
  }
  it('keeps parts that are no link, with what is below them', () => {
    const book = open(PARTS)
    const old = [': front', 'Part:', '  A: A a1', '  B: B b1', '    B2: B2 b2', ': note']
    expect(shape(book).map((line) => line.trimEnd())).toEqual(old)
    const draft = editBook(book)
    draft.renameChapter(chapter(book, 'Part'), 'The Part')
    const { book: now } = saved(draft)
    expect(shape(now).map((line) => line.trimEnd())).toEqual(old.map((line) => line.replace('Part', 'The Part')))
    expect(now.epub.toc).toMatchObject([{ label: 'The Part', href: '' }])
  })
  it('loses a part that is no link with the last chapter in it', () => {
    const book = open({ ...PARTS, toc: [{ label: 'Part', below: [{ label: 'A', href: 'a.xhtml#a' }] }, { label: 'B', href: 'b.xhtml' }] })
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'A'), { after: chapter(book, 'B') })
    expect(saved(draft).book.epub.toc.map(({ label }) => label)).toEqual(['B', 'A'])
  })
  it('gets text that was not in it, if that is named', () => {
    const book = open(PARTS)
    const draft = editBook(book)
    draft.renameChapter(book.chapters[0], 'Front')
    draft.renameChapter(book.chapters[5], ' Notes ')
    draft.addChapter({ title: 'New', content: N }, { before: book.chapters[0] })
    expect(shape(saved(draft).book).map((line) => line.trimEnd())).toEqual(['New: New N', 'Front: front', 'Part:', '  A: A a1', '  B: B b1', '    B2: B2 b2', 'Notes: note'])
  })
  it('without a title for any chapter still has an entry', () => {
    const book = open({ pages: { 'a.xhtml': '<p>a</p>', 'b.xhtml': '<p>b</p>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'b.xhtml' }] })
    const draft = editBook(book)
    for (const one of book.chapters) draft.renameChapter(one, '')
    const { book: now } = saved(draft)
    expect(now.epub.toc).toMatchObject([{ href: 'a.xhtml' }])
    expect(now.epub.toc[0].label).not.toBe('')
    expect(now.text(now.span)).toBe('a\n\nb')
    for (const one of book.chapters) draft.removeChapter(one)
    const { book: empty } = saved(draft)
    expect([empty.epub.toc.map(({ label }) => label), empty.text(empty.span).trim()]).toEqual([['The Whole'], ''])
  })
  it('gives the text of an entry that goes away to the chapter before, also when others move', () => {
    const book = open(TALES())
    const draft = editBook(book)
    draft.renameChapter(chapter(book, 'B'), '')
    draft.renameChapter(chapter(book, 'E'), '  ')
    draft.moveChapter(chapter(book, 'F'), { before: chapter(book, 'A') })
    const { book: now } = saved(draft)
    expect(shape(now)).toEqual([`F: ${TEXTS.F}`, `A: ${TEXTS.A} ${TEXTS.B}`, `B2: ${TEXTS.B2}`, `C: ${TEXTS.C}`, `D: ${TEXTS.D} ${TEXTS.E}`, `G: ${TEXTS.G}`])
    expect(links(now).sort()).toEqual(Object.values(LINKS).sort())
  })
})

// ── titles, and what goes ──

describe('a new title', () => {
  it.each<[name: string, old: string, before: string, title: string, after: string]>([
    ['is in the heading that said the old one', 'The Storm', '<h1 class="t" id="s">The Storm</h1><p>x</p>', 'Calm & <wind>', '<h1 class="t" id="s">Calm &amp; &lt;wind&gt;</h1><p>x</p>'],
    ['also in other letters and with line breaks', 'The Storm', '<h1>THE<br/>\n  STORM </h1><p>x</p>', 'Calm', '<h1>Calm</h1><p>x</p>'],
    ['also below a picture and empty lines', 'The Storm', '<p> </p><p><img src="https://x.test/i.png" alt=""/></p><hr/><h2>The Storm</h2><p>x</p>', 'Calm', '<p> </p><p><img src="https://x.test/i.png" alt=""/></p><hr/><h2>Calm</h2><p>x</p>'],
    ['is not in a heading that says something else', 'The Storm', '<h1>Chapter 4: The Storm</h1><p>x</p>', 'Calm', '<h1>Chapter 4: The Storm</h1><p>x</p>'],
    ['is not in a text that says the same', 'The Storm', '<p>The Storm</p><h1>The Storm</h1>', 'Calm', '<p>The Storm</p><h1>The Storm</h1>'],
    ['is not in a later heading', 'The Storm', '<h1>Four</h1><h2>The Storm</h2>', 'Calm', '<h1>Four</h1><h2>The Storm</h2>'],
    ['is nowhere if there is no text', 'The Storm', '<hr/>', 'Calm', '<hr/>'],
    ['that is the same changes nothing', 'The Storm', '<h1>THE <i>Storm</i></h1>', ' The Storm ', '<h1>THE <i>Storm</i></h1>'],
    ['that is taken away leaves the heading', 'The Storm', '<h1>The Storm</h1>', '', '<h1>The Storm</h1>'],
  ])('%s', (_, old, before, title, after) => {
    const book = open({ pages: { 'a.xhtml': '<p>a</p>', 'b.xhtml': before, 'c.xhtml': `<h1>${old}</h1>` }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: old, href: 'b.xhtml' }, { label: 'C', href: 'c.xhtml' }] })
    const draft = editBook(book)
    draft.renameChapter(book.chapters[1], title)
    const now = saved(draft)
    expect(bodyOf(now.source('b.xhtml'))).toBe(after)
    expect(now.source('c.xhtml')).toBe(book.epub.source('c.xhtml'))
    expect(now.book.chapters.map((one) => one.title)).toEqual(['A', ...(title === '' ? [] : [title.trim()]), 'C'])
  })

  const book = open({ pages: { 'a.xhtml': '<h1>A</h1><p>a1</p>', 'b.xhtml': '<h1>B</h1>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'b.xhtml' }] })
  it.each<[string, (draft: Draft, heading: TextBlock) => void, string]>([
    ['replaced', (draft, heading) => draft.replace(heading, { html: '<h1>Mine</h1>' }), '<h1>Mine</h1><p>a1</p>'],
    ['changed inside', (draft, heading) => draft.setInnerHtml(heading, 'A<br/>'), '<h1>A<br/></h1><p>a1</p>'],
    ['replaced with what follows', (draft) => draft.replace(chapter(book, 'A').own, { html: '<p>all</p>' }), '<p>all</p>'],
  ])('leaves a heading alone that the app has %s, but not for text beside it', (_, change, wanted) => {
    const heading = leaves(book)[0]
    for (const isFirst of [true, false]) {
      const draft = editBook(book)
      if (isFirst) change(draft, heading)
      draft.renameChapter(chapter(book, 'A'), 'New')
      if (!isFirst) change(draft, heading)
      expect(bodyOf(saved(draft).source('a.xhtml'))).toBe(wanted)
    }
    const beside = editBook(book)
    beside.renameChapter(chapter(book, 'A'), 'New')
    beside.insert(N, { after: heading })
    beside.setInnerHtml(leaves(book)[1], 'A1')
    expect(bodyOf(saved(beside).source('a.xhtml'))).toBe('<h1>New</h1><p>N</p><p>A1</p>')
  })

  it('is in its heading, whatever else changes in the book', () => {
    const two = open({ pages: { 'a.xhtml': '<h1>A</h1><p>a1</p>', 'b.xhtml': '<h1>B</h1><p>b1</p>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'b.xhtml' }] })
    const draft = editBook(two)
    draft.replace(block(two, 'a1'), N)
    draft.replace(block(two, 'b1'), N)
    draft.renameChapter(chapter(two, 'B'), 'New')
    expect(bodyOf(saved(draft).source('b.xhtml'))).toBe('<h1>New</h1><p>N</p>')
  })

  it('goes along with a chapter that moves, and is that of a new one', () => {
    const draft = editBook(book)
    const x = draft.addChapter({ title: 'X', content: { text: 'x' } }, { before: chapter(book, 'A') })
    draft.renameChapter(x, ' Y ')
    draft.renameChapter(chapter(book, 'A'), 'New')
    draft.moveChapter(chapter(book, 'A'), { after: chapter(book, 'B') })
    expect(shape(saved(draft).book)).toEqual(['Y: Y x', 'B: B', 'New: New a1'])
  })
})

describe('what a removed chapter had', () => {
  const PICTURES = (): Given => {
    const image = (...names: string[]) => names.map((name) => `<p><img src="../i/${name}.png" alt="${name}"/></p>`).join('')
    return {
      pages: {
        't/a.xhtml': page(`<h1 id="a">A</h1>${image('only-a', 'both', 'css', 'drawn', 'aside', 'cover', 'set')}<h1 id="b">B</h1>${image('only-b')}`, '<link rel="stylesheet" type="text/css" href="../i/a.css"/>'),
        't/c.xhtml': `<h1>C</h1>${image('both')}<p><img src="../i/d.svg" alt="d"/></p>`,
      },
      others: { 't/n.xhtml': `<p>note</p>${image('aside')}` },
      files: { ...Object.fromEntries(['only-a', 'both', 'css', 'drawn', 'aside', 'cover', 'set', 'only-b', 'never'].map((name) => [`i/${name}.png`, name])), 'i/d.svg': '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image xlink:href="drawn.png"/></svg>', 'i/a.css': 'p { background: url("css.png") }' },
      items: { 'i/cover.png': 'properties="cover-image"' },
      toc: [{ label: 'A', href: 't/a.xhtml' }, { label: 'B', href: 't/a.xhtml#b' }, { label: 'C', href: 't/c.xhtml' }],
    }
  }
  const pictures = ({ names }: Saved) => names.filter((name) => /^i\/.*g$/.test(name)).map((name) => name.replace(/^i\/|\.png$/g, '')).sort()
  const ALL = ['aside', 'both', 'cover', 'css', 'd.svg', 'drawn', 'never', 'only-a', 'only-b', 'set']
  it.each<[string, string[], string[]]>([
    ['the first of a page', ['A'], ALL.filter((name) => name !== 'only-a')],
    ['the second of a page', ['B'], ALL.filter((name) => name !== 'only-b')],
    ['both of a page', ['A', 'B'], ALL.filter((name) => !/only/.test(name))],
    ['a page of its own', ['C'], ALL.filter((name) => name !== 'd.svg')],
  ])('goes, if nothing else has it: %s', (_, titles, wanted) => {
    const book = open(PICTURES())
    const draft = editBook(book)
    draft.setFile({ href: 'i/set.png', bytes: Uint8Array.of(7) })
    for (const title of titles) draft.removeChapter(chapter(book, title))
    const now = saved(draft)
    expect(pictures(now)).toEqual(wanted)
    expect(now.book.file('i/set.png')?.bytes).toEqual(Uint8Array.of(7))
    expect(now.book.cover()?.href).toBe('i/cover.png')
    expect(now.problems.filter(({ severity }) => severity === 'lost')).toEqual([])
  })
  it('stays while nothing is removed', () => {
    const book = open(PICTURES())
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'A'), { after: chapter(book, 'C') })
    draft.replace(chapter(book, 'B').own, N)
    expect(pictures(saved(draft))).toEqual(ALL)
  })
  it('goes with its page, styles too, if no other page has them', () => {
    const book = open({ pages: { 'a.xhtml': page('<h1>A</h1>', '<link rel="stylesheet" type="text/css" href="a.css"/>'), 'b.xhtml': page('<h1>B</h1>', '<link rel="stylesheet" type="text/css" href="b.css"/>') }, files: { 'a.css': 'a{}', 'b.css': 'b{}' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'b.xhtml' }] })
    const draft = editBook(book)
    draft.removeChapter(chapter(book, 'A'))
    expect(saved(draft).names.filter((name) => name.endsWith('css'))).toEqual(['b.css'])
  })
  it('is no place for changes, but a place for others', () => {
    const book = open(TALES())
    const draft = editBook(book)
    const x = draft.addChapter({ title: 'X', content: N }, { under: chapter(book, 'B') })
    draft.moveChapter(chapter(book, 'B2'), { after: chapter(book, 'F') })
    draft.removeChapter(chapter(book, 'B'))
    draft.removeChapter(chapter(book, 'B'))
    draft.remove(block(book, 'b1 to D')) // is done already
    draft.setInnerHtml(block(book, 'b2 to E'), 'moved')
    draft.setInnerHtml(block(book, 'a1 to C'), 'before')
    for (const run of [
      () => draft.moveChapter(chapter(book, 'B'), { after: chapter(book, 'C') }),
      () => draft.renameChapter(chapter(book, 'B'), 'x'),
      () => draft.renameChapter(x, 'x'),
      () => draft.moveChapter(x, { after: chapter(book, 'C') }),
      () => draft.replace(block(book, 'b1 to D'), N),
      () => draft.setInnerHtml(block(book, 'B'), 'x'),
      () => draft.insert(N, { after: block(book, 'B') }),
    ]) expect(code(run)).toBe('invalid_argument')
    draft.addChapter({ title: 'Y', content: { text: 'y' } }, { after: chapter(book, 'B') })
    draft.addChapter({ title: 'Z', content: { text: 'z' } }, { before: chapter(book, 'B') })
    draft.moveChapter(chapter(book, 'G'), { under: x })
    const { book: now } = saved(draft)
    expect(now.chapters.map(({ title }) => title)).toEqual(['A', 'Z', 'G', 'Y', 'C', 'D', 'E', 'F', 'B2'])
    expect(now.text(chapter(now, 'B2').own)).toBe('B2\n\nmoved')
    expect(now.text(chapter(now, 'A').own)).toBe('A\n\nbefore')
  })
})

// ── new chapters ──

describe('a new chapter', () => {
  const HOUSE = (): Given => ({
    pages: { 'x/a.xhtml': page('<h1>A</h1><p>a1</p><h2 id="s">S</h2><p>s1</p>', '<link rel="stylesheet" type="text/css" href="../m.css"/><link rel="stylesheet" type="text/css" media="print" href="../p.css"/><link rel="icon" href="../i.png"/><style type="text/css">b{}</style><meta name="own" content="1"/>', ' lang="fr" dir="rtl"', ' class="bb" id="bid"') },
    files: { 'm.css': 'a{}', 'p.css': 'b{}', 'i.png': 'x', 'extra.css': 'c{}' },
    toc: [{ label: 'A', href: 'x/a.xhtml', below: [{ label: 'S', href: 'x/a.xhtml#s' }] }],
  })
  it('that is a page looks like those around it, and has what it was given', () => {
    const book = open(HOUSE())
    const draft = editBook(book)
    draft.addChapter({ title: 'X & Y', id: 'xx', role: 'notes', language: 'la', dir: 'ltr', stylesheets: ['extra.css', 'no.css', 'new.css'], pageSide: 'center', content: N })
    draft.addChapter({ title: 'Below', depth: 1, pageSide: 'left', content: N })
    draft.addChapter({ title: '', pageSide: 'right', content: { text: 'plain' } })
    draft.setFile({ href: 'new.css', bytes: new Uint8Array(2) })
    const now = saved(draft)
    const [one, two, three] = [2, 3, 4].map((n) => now.source(`x/new-chapter-${n}.xhtml`)!)
    const sheets = (source: string) => attributesOf(source.slice(0, source.indexOf('</head>')), 'href')
    expect([sheets(one), sheets(two), sheets(three)]).toEqual([['../m.css', '../p.css', '../extra.css', '../new.css'], ['../m.css', '../p.css'], ['../m.css', '../p.css']])
    expect(one).toMatch(/<link[^>]* media="print"[^>]* href="..\/p.css"/)
    expect(one).toMatch(/<html[^>]* lang="la" xml:lang="la" dir="ltr"/)
    expect(two).toMatch(/<html[^>]* lang="en" xml:lang="en" dir="rtl"/)
    expect(one).toContain('<title>X &amp; Y</title>')
    expect(three).toContain('<title>The Whole</title>')
    expect(bodyOf(one)!.trim()).toBe('<section id="xx" epub:type="endnotes">\n<h1>X &amp; Y</h1>\n<p>N</p>\n</section>')
    expect(bodyOf(two)!.trim()).toBe('<h2>Below</h2>\n<p>N</p>')
    expect(bodyOf(three)!.trim()).toBe('<p>plain</p>')
    expect([...now.source('content.opf')!.matchAll(/<itemref[^>]*? properties="([^"]*)"/g)].map(([, one]) => one)).toEqual(['rendition:page-spread-center', 'page-spread-left', 'page-spread-right'])
    expect(now.source('x/a.xhtml')).toBe(book.epub.source('x/a.xhtml'))
    expect(now.problems).toMatchObject([{ code: 'file_lost', severity: 'info', href: 'no.css', message: expect.stringContaining('"X & Y"') }])
    expect(shape(now.book)).toEqual(['A: A a1', '  S: S s1', 'X & Y: X & Y N', '  Below: Below N', ': plain'])
  })
  it('has the look of the page before it, or of the first', () => {
    const styled = (name: string, dir: string) => page(`<h1>${name}</h1>`, `<link rel="stylesheet" type="text/css" href="../${name}.css"/>`, ` dir="${dir}"`)
    const book = open({ pages: { 'x/a.xhtml': styled('a', 'ltr'), 'y/b.xhtml': styled('b', 'rtl') }, others: { 'z/n.xhtml': '<p>note</p>' }, files: { 'a.css': 'a', 'b.css': 'b' }, toc: [{ label: 'A', href: 'x/a.xhtml' }, { label: 'B', href: 'y/b.xhtml' }, { label: 'Notes', href: 'z/n.xhtml' }] })
    const draft = editBook(book)
    const [a, b, notes] = book.chapters
    draft.addChapter({ title: '1', content: N }, { before: a })
    const two = draft.addChapter({ title: '2', content: N }, { after: a })
    draft.addChapter({ title: '3', content: N }, { after: two })
    draft.addChapter({ title: '4', content: N }, { after: b })
    draft.addChapter({ title: '5', content: N }, { after: notes })
    const now = saved(draft)
    const looks = now.names.flatMap((name) => { const title = /<h1>(\d)<\/h1>/.exec(now.source(name)!)?.[1]; return title ? [`${title} ${name.split('/')[0]} ${attributesOf(now.source(name)!, 'href')} ${attributesOf(now.source(name)!.slice(0, 400), 'dir')}`] : [] })
    expect(looks.sort()).toEqual(['1 x ../a.css ltr', '2 x ../a.css ltr', '3 x ../a.css ltr', '4 y ../b.css rtl', '5 y ../b.css rtl'])
    const moved = editBook(book)
    moved.moveChapter(b, { before: a })
    moved.addChapter({ title: '6', content: N }, { after: b })
    expect(attributesOf(saved(moved).source('y/new-chapter-2.xhtml')!, 'href')).toEqual(['../b.css'])
  })
  it('that stands in a page with others is a part of it, and says what it cannot have', () => {
    const book = open(HOUSE())
    const draft = editBook(book)
    draft.addChapter({ title: 'X', id: 'xx', role: 'notes', language: 'la', dir: 'ltr', stylesheets: ['extra.css'], content: { html: '<p id="u">N</p>' } }, { before: chapter(book, 'S') })
    draft.addChapter({ title: 'Z', stylesheets: [], content: { html: '<p><a href="#u">u</a> <a href="#xx">xx</a></p>' } }, { before: chapter(book, 'S') })
    const now = saved(draft)
    const body = bodyOf(now.source('x/a.xhtml'))!
    expect(body).toMatch(/^<h1>A<\/h1><p>a1<\/p><section id="xx" epub:type="endnotes" lang="la" xml:lang="la" dir="ltr">\n<h2>X<\/h2>\n<p id="u">N<\/p>\n<\/section><section id="[^"]+">\n<h2>Z<\/h2>\n<p><a href="#u">u<\/a> <a href="#xx">xx<\/a><\/p>\n<\/section><h2 id="s">S<\/h2><p>s1<\/p>$/)
    expect(now.source('x/a.xhtml')!.replace(body, '')).toBe(book.epub.source('x/a.xhtml')!.replace(bodyOf(book.epub.source('x/a.xhtml'))!, ''))
    expect(now.problems).toMatchObject([{ code: 'markup', severity: 'info', href: 'x/a.xhtml', message: expect.stringContaining('"X"') }])
    expect(chapter(now.book, 'X').role).toBe('notes')
    expect(shape(now.book)).toEqual(['A: A a1', '  X: X N', '  Z: Z u xx', '  S: S s1'])
  })
  it('has the heading of its depth, down to the sixth', () => {
    const book = open({ pages: { 'a.xhtml': '<p>a</p>' }, toc: [{ label: 'A', href: 'a.xhtml' }] })
    const draft = editBook(book)
    let above: Chapter | AddedChapter = chapter(book, 'A')
    for (let n = 1; n < 8; n++) above = draft.addChapter({ title: `T${n}`, content: N }, { under: above })
    const now = saved(draft)
    expect(leaves(now.book).flatMap((one) => (one.kind === 'heading' ? [one.level] : []))).toEqual([2, 3, 4, 5, 6, 6, 6])
    expect(now.book.chapters.map(({ depth }) => depth)).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
  })
  it('gets a name that no file of the book has', () => {
    const book = open({ pages: { 'x/a.xhtml': '<p>a</p>', 'x/new-chapter-2.xhtml': '<p>b</p>' }, others: { 'x/new-chapter-3.xhtml': '<p>c</p>' }, files: { 'x/new-chapter-4.xhtml.png': 'x' }, toc: [{ label: 'A', href: 'x/a.xhtml' }, { label: 'B', href: 'x/new-chapter-2.xhtml' }] })
    const draft = editBook(book)
    draft.addChapter({ title: 'N', content: { text: 'n' } }, { after: chapter(book, 'A') })
    draft.addChapter({ title: 'M', content: { text: 'm' } })
    const now = saved(draft)
    expect(shape(now.book)).toEqual(['A: a', 'N: N n', 'B: b', 'M: M m', ': c'])
    expect(pagesOf(now.book)).toEqual(['x/a.xhtml', 'x/new-chapter-4.xhtml', 'x/new-chapter-2.xhtml', 'x/new-chapter-5.xhtml', 'x/new-chapter-3.xhtml'])
  })
  it('at the end stands before the notes that are read by links alone, and before what was removed there', () => {
    const book = open({ pages: { 'a.xhtml': '<p>a</p>', 'b.xhtml': '<p>b</p>' }, others: { 'n.xhtml': '<p>n</p>', 'm.xhtml': '<p>m</p>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'b.xhtml' }, { label: 'Notes', href: 'n.xhtml' }] })
    const draft = editBook(book)
    draft.addChapter({ title: 'X', content: { text: 'x' } })
    draft.addChapter({ title: 'Y', depth: 1, content: { text: 'y' } })
    draft.addChapter({ title: 'Z', depth: 1, content: { text: 'z' } })
    expect(shape(saved(draft).book)).toEqual(['A: a', 'B: b', 'X: X x', '  Y: Y y', '  Z: Z z', 'Notes: n', ': m'])
    const other = editBook(book)
    other.removeChapter(chapter(book, 'B'))
    other.addChapter({ title: 'Y', depth: 1, content: { text: 'y' } })
    expect(shape(saved(other).book).slice(0, 2)).toEqual(['A: a', '  Y: Y y'])
    expect(message(() => other.addChapter({ title: 'Z', depth: 3, content: N }))).toMatch(/depth is 3.*at most 2/)
  })
  it('stands in a book of its own once all others are gone', () => {
    const book = open(TALES())
    const draft = editBook(book)
    for (const one of book.chapters) draft.removeChapter(one)
    draft.addChapter({ title: 'Only', content: { text: 'this' } })
    const now = saved(draft)
    expect([shape(now.book), pagesOf(now.book).length]).toEqual([['Only: Only this'], 1])
  })
})

// ── pages that are not as usual ──

describe('pages that are parted', () => {
  it.each([
    ['a.html', 'b.htm', 'a-2.html'],
    ['v1.2/page', 'v1.2/b.xhtml', 'v1.2/page-2.xhtml'],
    ['page.xml', 'b.xhtml', 'page-2.xhtml'],
    ['x/a.xhtml', 'x/a-2.xhtml', 'x/a-3.xhtml'],
  ])('get a name like %s that is free and that readers take', (name, other, wanted) => {
    const book = open({ pages: { [name]: '<h1>A</h1><p>a1 long enough</p><h1 id="b">B</h1>', [other]: '<h1>C</h1>' }, toc: [{ label: 'A', href: name }, { label: 'B', href: `${name}#b` }, { label: 'C', href: other }] })
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'B'), { after: chapter(book, 'C') })
    const { book: now } = saved(draft)
    expect([shape(now), pagesOf(now)]).toEqual([['A: A a1 long enough', 'C: C', 'B: B'], [name, other, wanted]])
  })

  it('have the same head and body each, and the title of their chapter in the program', () => {
    const before = `<?xml version="1.0"?>\n<!DOCTYPE html>\n<html ${XMLNS} lang="fr"><head><title>Both</title><meta name="own" content="1"/><link rel="stylesheet" type="text/css" href="../m.css"/></head><body class="bb" style="margin: 0">`
    const book = open({ pages: { 'x/a.xhtml': `${before}<h1>A</h1><p>a1 long enough</p><h1 id="b">B</h1><p>b1</p></body></html>`, 'c.xhtml': '<h1>C</h1>' }, files: { 'm.css': 'x' }, items: { 'x/a.xhtml': 'fallback="none"' }, refs: { 'x/a.xhtml': 'properties="page-spread-left"' }, toc: [{ label: 'A', href: 'x/a.xhtml' }, { label: 'B', href: 'x/a.xhtml#b' }, { label: 'C', href: 'c.xhtml' }] })
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'B'), { after: chapter(book, 'C') })
    const now = saved(draft)
    expect(now.source('x/a.xhtml')).toBe(`${before}<h1>A</h1><p>a1 long enough</p></body></html>`)
    expect(now.source('x/a-2.xhtml')).toMatch(new RegExp(`^${before.replace(/[.?*+()[\]\\]/g, '\\$&')}\\s*<h1 id="b">B</h1><p>b1</p>\\s*</body>\\s*</html>\\s*$`))
  })

  it('leave the greater part of a page where it was', () => {
    // A little chapter moves: the page that people have links and notes to stays the one with the text.
    const long = '<p>much more text</p>'.repeat(5)
    for (const [first, second, wanted] of [['', long, ['a-2.xhtml', 'c.xhtml', 'a.xhtml', 'd.xhtml']], [long, '', ['a.xhtml', 'c.xhtml', 'a-2.xhtml', 'd.xhtml']]] as const) {
      const book = open({ pages: { 'a.xhtml': `<h1 id="a">A</h1>${first}<h1 id="b">B</h1>${second}`, 'c.xhtml': '<h1>C</h1>', 'd.xhtml': '<h1>D</h1>' }, toc: [{ label: 'A', href: 'a.xhtml#a' }, { label: 'B', href: 'a.xhtml#b' }, { label: 'C', href: 'c.xhtml' }, { label: 'D', href: 'd.xhtml' }] })
      const draft = editBook(book)
      draft.moveChapter(chapter(book, 'C'), { before: chapter(book, 'B') })
      const { book: now } = saved(draft)
      expect(shape(now).map((line) => line[0]).join('')).toBe('ACBD')
      expect(pagesOf(now)).toEqual(wanted)
    }
  })

  /** Pages of short chapters, each as long as its number says. */
  const lengths = (files: Record<string, [title: string, paragraphs: number][]>): Given => ({
    pages: Object.fromEntries(Object.entries(files).map(([href, list]) => [href, list.map(([title, paragraphs]) => `<h1 id="${title}">${title}</h1>${`<p>${title.toLowerCase()}</p>`.repeat(paragraphs)}`).join('')])),
    toc: Object.entries(files).flatMap(([href, list]) => list.map(([title]) => ({ label: title, href: `${href}#${title}` }))),
  })
  /** The chapters of a page, by their headings. */
  const on = (now: Saved, href: string) => [...(now.source(href) ?? '').matchAll(/<h1 id="(\w)">/g)].map(([, title]) => title).join('')

  it('stay the page of the greatest part that is still in order, whatever the order is', () => {
    const paragraphs = { A: 2, B: 6, C: 14, D: 4 }
    const book = open(lengths({ 'a.xhtml': Object.entries(paragraphs), 'z.xhtml': [['Z', 1]] }))
    const orders = (rest: string): string[] => (rest === '' ? [''] : [...rest].flatMap((one) => orders(rest.replace(one, '')).map((more) => one + more)))
    for (const order of orders('ABCD')) {
      const draft = editBook(book)
      for (const title of [...order].reverse()) draft.moveChapter(chapter(book, title), { before: book.chapters.find((one) => one.title === order[order.indexOf(title) + 1]) ?? chapter(book, 'Z') })
      const now = saved(draft)
      expect(shape(now.book).map((line) => line[0]).join('')).toBe(`${order}Z`)
      // of all chapters that still follow one another, those with the most text
      const parts = ['ABCD', ...orders('ABCD').flatMap((one) => [one.slice(0, 3), one.slice(0, 2), one[0]])].filter((part) => [...part].sort().join('') === part && [...part].every((one, i) => i === 0 || order.indexOf(one) > order.indexOf(part[i - 1])))
      const weight = (part: string) => [...part].reduce((sum, one) => sum + paragraphs[one as keyof typeof paragraphs] + 2, 0)
      const most = parts.reduce((best, part) => (weight(part) > weight(best) ? part : best))
      expect([order, on(now, 'a.xhtml')]).toEqual([order, order.slice(order.indexOf(most[0]), order.indexOf(most.at(-1)!) + 1)])
    }
  })
  it('stay whole if they are long, and a short one is taken apart around them', () => {
    for (const [first, second, wanted] of [[9, 2, ['ADB', 'E']], [2, 9, ['A', 'DBE']]] as const) {
      const book = open(lengths({ 'a.xhtml': [['A', first], ['B', first - 1]], 'd.xhtml': [['D', second], ['E', second + 1]] }))
      const draft = editBook(book)
      draft.moveChapter(chapter(book, 'D'), { before: chapter(book, 'B') })
      const now = saved(draft)
      expect(shape(now.book).map((line) => line[0]).join('')).toBe('ADBE')
      expect([on(now, 'a.xhtml'), on(now, 'd.xhtml')]).toEqual(wanted)
    }
  })
  it('are not mixed up when parts of two stand one after the other', () => {
    // B ends in its page as far down as E begins in the other
    const book = open(lengths({ 'a.xhtml': [['A', 9], ['B', 1], ['C', 9]], 'd.xhtml': [['D', 11], ['E', 1], ['F', 20]], 'z.xhtml': [['Z', 1]] }))
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'B'), { after: chapter(book, 'Z') })
    draft.moveChapter(chapter(book, 'E'), { after: chapter(book, 'Z') })
    const now = saved(draft)
    expect(shape(now.book)).toEqual([...'ACDFZBE'].map((title) => shape(book).find((line) => line.startsWith(title))))
    expect(pagesOf(now.book).map((href) => on(now, href))).toEqual(['AC', 'DF', 'Z', 'B', 'E'])
  })
  it('are apart where another page is between them', () => {
    const book = open(lengths({ 'a.xhtml': [['A', 9], ['B', 8]], 'd.xhtml': [['D', 2], ['E', 1], ['F', 3]] }))
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'D'), { before: chapter(book, 'A') })
    draft.moveChapter(chapter(book, 'E'), { before: chapter(book, 'B') })
    const now = saved(draft)
    expect(shape(now.book)).toEqual([...'DAEBF'].map((title) => shape(book).find((line) => line.startsWith(title))))
    expect(pagesOf(now.book).map((href) => [href, on(now, href)])).toEqual([['d-2.xhtml', 'D'], ['a.xhtml', 'AEB'], ['d.xhtml', 'F']])
  })
  it('are as many as there were, if chapters that stood on one page still follow one another', () => {
    const book = open(lengths({ 'a.xhtml': [['A', 9], ['B', 1], ['C', 1], ['D', 9]], 'z.xhtml': [['Y', 1], ['Z', 1]] }))
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'B'), { after: chapter(book, 'Z') })
    draft.moveChapter(chapter(book, 'C'), { after: chapter(book, 'Z') })
    draft.moveChapter(chapter(book, 'A'), { after: chapter(book, 'Z') })
    const now = saved(draft)
    expect(shape(now.book).map((line) => line[0]).join('')).toBe('DYZBCA')
    const pages = pagesOf(now.book)
    expect(pages.map((href) => on(now, href))).toEqual(['D', 'YZ', 'BC', 'A'])
  })
  it('are there without a word on them, and move as others do', () => {
    const book = open({ pages: { 'a.xhtml': '<h1>A</h1>', 'b.xhtml': '', 'b2.xhtml': '', 'c.xhtml': '<h1>C</h1>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'Blank', href: 'b.xhtml' }, { label: 'C', href: 'c.xhtml' }] })
    const draft = editBook(book)
    draft.renameChapter(chapter(book, 'A'), 'AA')
    expect(pagesOf(saved(draft).book)).toEqual(['a.xhtml', 'b.xhtml', 'b2.xhtml', 'c.xhtml'])
    draft.moveChapter(chapter(book, 'Blank'), { after: chapter(book, 'C') })
    const { book: now } = saved(draft)
    expect([pagesOf(now), now.chapters.map(({ title }) => title)]).toEqual([['a.xhtml', 'c.xhtml', 'b.xhtml', 'b2.xhtml'], ['AA', 'C', 'Blank']])
  })
  it('give a chapter the empty lines above it that links name, and no others', () => {
    const page = '<h1 id="a">A</h1><table><tr><td>a1</td><td><a id="q"></a></td></tr></table><h1 id="b">B</h1><p>b1</p><p id="x"></p><h1 id="c">C</h1><p><br/></p><p><a id="y"></a></p><p><br/></p><h1 id="d">D</h1><p>d1</p>'
    const book = open({ pages: { 'a.xhtml': page, 'z.xhtml': '<h1>Z</h1><p><a href="a.xhtml#x">x</a> <a href="a.xhtml#y">y</a></p>' }, toc: [['A', 'a'], ['B', 'b'], ['X', 'x'], ['C', 'c'], ['D', 'd']].map(([label, id]) => ({ label, href: `a.xhtml#${id}` })).concat([{ label: 'Z', href: 'z.xhtml' }]) })
    const without = (...titles: string[]) => {
      const draft = editBook(book)
      for (const title of titles) draft.removeChapter(chapter(book, title))
      return bodyOf(saved(draft).source('a.xhtml'))
    }
    expect(without('B')).toBe(page.replace('<h1 id="b">B</h1><p>b1</p>', ''))
    expect(without('C')).toBe(page.replace('<h1 id="c">C</h1><p><br/></p>', ''))
    expect(without('D')).toBe(page.replace(/<p><a id="y">.*$/, ''))
    expect(without('X')).toBe(page.replace('<p id="x"></p>', ''))
  })
  it('keep a list whole where nothing comes in', () => {
    const book = open({ pages: { 'a.xhtml': '<ul><li id="a">a</li><li id="b">b</li><li id="c">c</li><li id="d">d</li></ul>', 'z.xhtml': '<p>z</p>' }, toc: [...['a', 'b', 'c', 'd'].map((id) => ({ label: id.toUpperCase(), href: `a.xhtml#${id}` })), { label: 'Z', href: 'z.xhtml' }] })
    const draft = editBook(book)
    draft.addChapter({ title: 'X', content: { text: 'x' } }, { before: chapter(book, 'C') })
    expect(bodyOf(saved(draft).source('a.xhtml'))).toMatch(/^<ul><li id="a">a<\/li><li id="b">b<\/li><\/ul><section[^]*<\/section><ul><li id="c">c<\/li><li id="d">d<\/li><\/ul>$/)
  })

  it.each([
    ['svg', '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><path d="M0 0"/></svg>'],
    ['mathml', '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math>'],
    ['scripted', '<script type="text/javascript">x = 1</script>'],
    ['remote-resources', '<audio src="https://x.test/a.mp3"></audio>'],
  ])('say what they have, though what had it is in another now: %s', (property, drawing) => {
    const book = open({ pages: { 'a.xhtml': `<h1>A</h1><div>${drawing}</div><p>a1</p><h1 id="b">B</h1><p>b1 is the longer one</p>`, 'c.xhtml': `<h1>C</h1><div>${drawing}</div>` }, items: { 'a.xhtml': `properties="${property}"`, 'c.xhtml': `properties="${property}"` }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'a.xhtml#b' }, { label: 'C', href: 'c.xhtml' }] })
    const draft = editBook(book)
    const about = (now: Book) => Object.fromEntries(now.epub.documents.map(({ href, properties }) => [href, [now.epub.source(href)!.includes(drawing.slice(0, 5)), properties.includes(property)]]))
    expect(about(saved(draft).book)).toEqual({ 'a.xhtml': [true, true], 'c.xhtml': [true, true] })
    draft.moveChapter(chapter(book, 'A'), { after: chapter(book, 'C') })
    for (const [has, says] of Object.values(about(saved(draft).book))) expect(says).toBe(has)
    draft.removeChapter(chapter(book, 'A'))
    expect(about(saved(draft).book)).toEqual({ 'a.xhtml': [false, false], 'c.xhtml': [true, true] })
  })

  it('part lists only where a chapter comes in or goes', () => {
    const book = open({ pages: { 'a.xhtml': '<h1 id="a">A</h1><ul id="u" class="k"><li>a1</li><li id="b">b1</li><li>b2</li></ul><p><a href="#u">to a1</a> <a href="#b">to b1</a></p>', 'c.xhtml': '<h1>C</h1><p>c1</p>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'a.xhtml#b' }, { label: 'C', href: 'c.xhtml' }] })
    const added = editBook(book)
    added.addChapter({ title: 'X', content: { text: 'x' } }, { after: chapter(book, 'A') })
    const now = saved(added)
    expect(shape(now.book)).toEqual(['A: A a1', 'X: X x', 'B: b1 b2 to a1 to b1', 'C: C c1'])
    expect(bodyOf(now.source('a.xhtml'))).toMatch(/^<h1 id="a">A<\/h1><ul id="u" class="k"><li>a1<\/li><\/ul><section[^]*<\/section><ul class="k"><li id="b">b1<\/li><li>b2<\/li><\/ul>/)
    expect(links(now.book)).toEqual(['to a1 → a1', 'to b1 → b1'])
    const without = editBook(book)
    without.removeChapter(chapter(book, 'B'))
    expect(bodyOf(saved(without).source('a.xhtml'))).toBe('<h1 id="a">A</h1><ul id="u" class="k"><li>a1</li></ul>')
    const moved = editBook(book)
    moved.moveChapter(chapter(book, 'B'), { before: chapter(book, 'A') })
    const other = saved(moved).book
    expect([shape(other), links(other)]).toEqual([['B: b1 b2 to a1 to b1', 'A: A a1', 'C: C c1'], ['to a1 → a1', 'to b1 → b1']])
  })

  it('keep a chapter whose entry names what is around it', () => {
    const book = open({ pages: { 'a.xhtml': '<div id="all"><h1>A</h1><p>a1</p><h1 id="b">B</h1><p>b1</p></div>', 'c.xhtml': '<h1>C</h1>' }, toc: [{ label: 'A', href: 'a.xhtml#all' }, { label: 'B', href: 'a.xhtml#b' }, { label: 'C', href: 'c.xhtml' }] })
    for (const title of ['A', 'B']) {
      const draft = editBook(book)
      draft.moveChapter(chapter(book, title), { after: chapter(book, 'C') })
      expect(shape(saved(draft).book).sort()).toEqual(['A: A a1', 'B: B b1', 'C: C'])
    }
  })
})

/** The book without one of its files, as if it had been lost. */
const without = (bytes: Uint8Array, name: string) => openBook(zipSync(Object.fromEntries(Object.entries(unzipSync(bytes)).filter(([one]) => one !== name))))

describe('a damaged book', () => {
  const LOST: Given = { pages: { 'a.xhtml': '<h1>A</h1>', 'b.xhtml': '<h1>B</h1>', 'c.xhtml': '<h1>C</h1><p><a href="b.xhtml">to B</a></p>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'b.xhtml' }, { label: 'C', href: 'c.xhtml' }] }
  it.each<[string, (draft: Draft, book: Book) => void, string, string[]]>([
    ['stays in its place when another chapter moves', (draft, book) => draft.moveChapter(chapter(book, 'A'), { after: chapter(book, 'B') }), 'BAC', ['text_lost']],
    ['can be moved', (draft, book) => draft.moveChapter(chapter(book, 'B'), { before: chapter(book, 'A') }), 'BAC', ['text_lost']],
    ['can have a new title', (draft, book) => draft.renameChapter(chapter(book, 'B'), 'Lost'), 'ALC', ['text_lost']],
    ['has no place for a new text, which is told', (draft, book) => draft.insert(N, { after: chapter(book, 'B').own }), 'ABC', ['markup', 'text_lost']],
    ['has no place for a new text, whatever else changes', (draft, book) => { draft.insert(N, { after: chapter(book, 'B').own }); draft.renameChapter(chapter(book, 'C'), 'CC') }, 'ABC', ['markup', 'text_lost']],
    ['cannot be replaced, which is told', (draft, book) => draft.replace(chapter(book, 'B').own, N), 'ABC', ['markup', 'text_lost']],
    ['can be removed, and links to it are told', (draft, book) => draft.removeChapter(chapter(book, 'B')), 'AC', ['markup']],
  ])('a page that is lost %s', (_, change, order, codes) => {
    const book = without(pack(LOST), 'b.xhtml')
    const draft = editBook(book)
    change(draft, book)
    const { book: now, problems } = saved(draft)
    expect(now.chapters.map(({ title }) => title[0]).join('')).toBe(order)
    expect(problems.map((one) => one.code)).toEqual(codes)
    for (const problem of problems) expect([problem.href, problem.severity]).toEqual(['b.xhtml', order === 'AC' ? 'info' : 'lost'])
    expect(now.text(chapter(now, 'A').own)).toBe('A')
  })

  it('is put right where readers would refuse it, and changed there too', () => {
    const book = open({ pages: { 'a.xhtml': '<p>one<br>two</p><p>x</p>', 'b.xhtml': '<p>b</p>' }, others: { 'n.xhtml': '<p>note<br>more <b>of it</p><p id="q">y <a href="a.xhtml">back</a></p>' } })
    const draft = editBook(book)
    draft.setInnerHtml(block(book, 'x'), 'X')
    draft.setInnerHtml(block(book, 'y back'), 'Y <a href="b.xhtml">on</a>')
    const now = saved(draft)
    expect(bodyOf(now.source('a.xhtml'))).toBe('<p>one<br/>two</p><p>X</p>')
    expect(now.source('b.xhtml')).toBe(book.epub.source('b.xhtml'))
    expect(now.book.text(now.book.span)).toBe('one\ntwo\n\nX\n\nb\n\nnote\nmore of it\n\nY on')
    expect(now.book.targetOf('n.xhtml#q')).toEqual({ start: block(now.book, 'Y on').start, end: block(now.book, 'Y on').end })
    expect(now.problems.map(({ code, severity, href }) => [code, severity, href])).toEqual([['markup', 'repaired', 'n.xhtml'], ['markup', 'repaired', 'a.xhtml']])
  })

  it('with words in angle brackets keeps them as they were read', () => {
    const book = open({ pages: { 'a.xhtml': '<p>one <Storm> two</p><p>x</p>' }, others: { 'n.xhtml': '<p>three <Wind> four</p><p>y</p>' } })
    const text = book.text(book.span)
    expect(text).toContain('<Storm>')
    const draft = editBook(book)
    draft.setInnerHtml(block(book, 'x'), 'X')
    draft.setInnerHtml(block(book, 'y'), 'Y')
    expect(saved(draft).book.text(saved(draft).book.span)).toBe(text.replace('x', 'X').replace('y', 'Y'))
  })

  it('with the same page twice in the reading order has it once', () => {
    const files = unzipSync(pack({ pages: { 'a.xhtml': '<p>a</p>', 'b.xhtml': '<p>b</p>', 'c.xhtml': '<p>c</p>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'b.xhtml' }, { label: 'C', href: 'c.xhtml' }] }))
    files['content.opf'] = new TextEncoder().encode(new TextDecoder().decode(files['content.opf']).replace('<itemref idref="i2"', '<itemref idref="i0"/><itemref idref="i2"'))
    const book = openBook(zipSync(files))
    expect(pagesOf(book)).toEqual(['a.xhtml', 'b.xhtml', 'a.xhtml', 'c.xhtml'])
    const draft = editBook(book)
    draft.setInnerHtml(block(book, 'c'), 'C')
    draft.setInnerHtml(block(book, 'b'), 'B')
    const { book: now } = saved(draft)
    expect([pagesOf(now), now.text(now.span)]).toEqual([['a.xhtml', 'b.xhtml', 'c.xhtml'], 'a\n\nB\n\nC'])
    expect(saved(draft).problems).toMatchObject([{ code: 'package', severity: 'info', href: 'a.xhtml' }])
  })
})

describe('pages outside the reading order', () => {
  const NOTES = (): Given => ({ pages: { 'a.xhtml': '<p>first <a href="n.xhtml#n1">1</a></p><h1 id="a">A</h1><p>a1</p>', 'c.xhtml': '<h1>C</h1>' }, others: { 'n.xhtml': '<p id="n1">note <a href="a.xhtml#a">back</a></p>', 'm.xhtml': '<p>more</p>' }, toc: [{ label: 'A', href: 'a.xhtml#a' }, { label: 'C', href: 'c.xhtml' }, { label: 'Notes', href: 'n.xhtml' }] })
  it('stay outside when others change', () => {
    const book = open(NOTES())
    const draft = editBook(book)
    draft.setInnerHtml(block(book, 'note back'), 'NOTE')
    draft.moveChapter(chapter(book, 'A'), { after: chapter(book, 'C') })
    const { book: now } = saved(draft)
    expect(shape(now)).toEqual([': first 1', 'C: C', 'A: A a1', 'Notes: NOTE', ': more'])
    const other = editBook(book)
    other.setInnerHtml(block(book, 'more'), 'MORE')
    expect(saved(other).book.text(book.span)).toBe(book.text(book.span).replace('more', 'MORE'))
    expect(now.epub.documents.filter((one) => !one.isInReadingOrder).map(({ href }) => href)).toEqual(['n.xhtml', 'm.xhtml'])
    expect(now.epub.source('m.xhtml')).toBe(book.epub.source('m.xhtml'))
  })
  it('keep links to them as a whole when they change', () => {
    const book = open({ pages: { 'a.xhtml': '<h1>A</h1><p><a href="n.xhtml">to notes</a></p>', 'c.xhtml': '<h1>C</h1>' }, others: { 'm.xhtml': '<p>more</p>', 'n.xhtml': '<p>note</p>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'C', href: 'c.xhtml' }] })
    const draft = editBook(book)
    draft.setInnerHtml(block(book, 'note'), 'NOTE')
    draft.renameChapter(chapter(book, 'C'), 'CC')
    const now = saved(draft)
    expect([links(now.book), now.problems, now.source('m.xhtml')]).toEqual([['to notes → NOTE'], [], book.epub.source('m.xhtml')])
  })
  it('are parted like others, if one of their chapters goes elsewhere', () => {
    const book = open({ pages: { 'a.xhtml': '<h1>A</h1><p><a href="n.xhtml#n2">to N2</a></p>', 'c.xhtml': '<h1>C</h1>' }, others: { 'n.xhtml': page('<h1 id="n1">N1</h1><p>one is long</p><p>so long</p><h1 id="n2">N2</h1><p>two</p>', '<meta name="own" content="1"/>') }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'C', href: 'c.xhtml' }, { label: 'N1', href: 'n.xhtml#n1' }, { label: 'N2', href: 'n.xhtml#n2' }] })
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'N2'), { after: chapter(book, 'A') })
    const now = saved(draft)
    expect(shape(now.book)).toEqual(['A: A to N2', 'N2: N2 two', 'C: C', 'N1: N1 one is long so long'])
    expect([links(now.book), pagesOf(now.book)]).toEqual([['to N2 → N2'], ['a.xhtml', 'n-2.xhtml', 'c.xhtml', 'n.xhtml']])
    expect(now.source('n-2.xhtml')).toContain('<meta name="own" content="1"/>')
  })
  it('are read in turn once they stand among the others', () => {
    const book = open(NOTES())
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'Notes'), { before: chapter(book, 'C') })
    const { book: now } = saved(draft)
    expect(shape(now)).toEqual([': first 1', 'A: A a1', 'Notes: note back', 'C: C', ': more'])
    expect(now.epub.documents.filter((one) => one.isInReadingOrder).map(({ href }) => href)).toEqual(['a.xhtml', 'n.xhtml', 'c.xhtml'])
    expect(links(now)).toEqual(['1 → note back', 'back → A'])
    expect(now.epub.source('n.xhtml')).toBe(book.epub.source('n.xhtml'))
    expect(now.epub.files.filter(({ href }) => href === 'n.xhtml')).toHaveLength(1)
  })
})

// ── what is refused ──

describe('a draft refuses', () => {
  const book = open(TALES())
  const [a, b] = [chapter(book, 'A'), chapter(book, 'B')]
  const [a1, g1] = [block(book, 'a1 to C'), block(book, 'g1')]
  const wrong = <T>(value: unknown) => value as T
  it.each<[string, (draft: Draft) => unknown, RegExp]>([
    ['a language that is no tag', (draft) => draft.setLanguage('x'), /language.*"x"/],
    ['a language with something in front', (draft) => draft.setLanguage('!en'), /language/],
    ['a language with something behind', (draft) => draft.setLanguage('en-!'), /language/],
    ['a language that is no text', (draft) => draft.setLanguage(wrong(['en'])), /language/],
    ['a direction that is none', (draft) => draft.setLanguage('en', wrong('up')), /dir/],
    ['a cover without bytes', (draft) => draft.setCover(wrong({})), /the cover/],
    ['the file of the package', (draft) => draft.setFile({ href: 'content.opf', bytes: new Uint8Array(1) }), /content\.opf/],
    ['a page as a file', (draft) => draft.setFile({ href: 'text/one.xhtml', bytes: new Uint8Array(1) }), /text\/one\.xhtml is a page/],
    ['no chapter', (draft) => draft.renameChapter(wrong(null), 'x'), /renameChapter needs a chapter/],
    ['a chapter to be moved that is none', (draft) => draft.moveChapter(wrong('A'), { after: b }), /moveChapter needs a chapter/],
    ['a chapter to be removed that is none', (draft) => draft.removeChapter(wrong(undefined)), /removeChapter needs a chapter/],
    ['a chapter that another draft was given', (draft) => draft.removeChapter({ addedId: 0 }), /removeChapter.*added/],
    ['a chapter with a wrong place', (draft) => draft.removeChapter({ ...a, whole: b.whole }), /removeChapter.*not one of this book/],
    ['a chapter with a wrong end', (draft) => draft.removeChapter({ ...a, whole: { start: a.whole.start, end: b.whole.end } }), /not one of this book/],
    ['a chapter with a wrong start', (draft) => draft.removeChapter({ ...a, whole: { start: b.whole.start, end: a.whole.end } }), /not one of this book/],
    ['a chapter with a wrong depth', (draft) => draft.removeChapter({ ...a, depth: 1 }), /not one of this book/],
    ['something that is no chapter at all', (draft) => draft.removeChapter(wrong({ title: 'A' })), /not one of this book/],
    ['two places', (draft) => draft.moveChapter(a, wrong({ after: b, before: b })), /\{ after \}, \{ before \}, or \{ under \}/],
    ['a place that is none', (draft) => draft.moveChapter(a, wrong({ behind: b })), /\{ after \}/],
    ['no place', (draft) => draft.moveChapter(a, wrong(undefined)), /\{ after \}/],
    ['a place that is no chapter', (draft) => draft.addChapter({ title: 'X', content: N }, wrong({ after: 5 })), /where needs a chapter/],
    ['a chapter beside itself', (draft) => draft.moveChapter(a, { before: a }), /itself/],
    ['a depth that is none', (draft) => draft.addChapter({ title: 'X', content: N, depth: -1 }), /depth must be a number from 0.*-1/],
    ['a depth between two', (draft) => draft.addChapter({ title: 'X', content: N, depth: 0.5 }), /depth must be a number from 0.*0\.5/],
    ['a depth and a place', (draft) => draft.addChapter({ title: 'X', content: N, depth: 1 }, { after: a }), /leave out depth/],
    ['a title that is no text', (draft) => draft.renameChapter(a, wrong(undefined)), /title/],
    ['a span that is none', (draft) => draft.remove(wrong({ start: 1, end: 2 })), /span|place/],
    ['a span with nothing in it', (draft) => draft.replace({ start: a1.start, end: a1.start }, N), /replace: the span is empty/],
    ['a span that ends in a block', (draft) => draft.remove({ start: a1.start, end: book.search('a1')[0].end }), /remove: the span must end/],
    ['a span that begins in a block', (draft) => draft.replace({ start: book.search('to C')[0].start, end: a1.end }, N), /replace: the span must begin/],
    ['a place beside a part of a block', (draft) => draft.insert(N, { after: book.search('a1')[0] }), /insert: the span must end/],
    ['a span behind the book', (draft) => { const longer = open({ pages: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [`${n}.xhtml`, '<p>x</p>'])) }); draft.remove(leaves(longer)[7]) }, /remove/],
    ['a whole book that is longer', (draft) => { const longer = open({ pages: Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [`${n}.xhtml`, '<p>x</p>'])) }); draft.remove(longer.span) }, /not of this book/],
    ['a place that is missing', (draft) => draft.insert(N, wrong(undefined)), /insert/],
    ['a new title for what was removed', (draft) => { draft.removeChapter(b); draft.renameChapter(b, 'x') }, /removed/],
    ['a move of what was removed', (draft) => { draft.removeChapter(b); draft.moveChapter(b, { before: a }) }, /removed/],
    ['a change in what was removed', (draft) => { draft.removeChapter(b); draft.replace(b.own, N) }, /replace: .*removed/],
    ['content of two kinds', (draft) => draft.replace(a1, wrong({ text: 'a', html: 'b' })), /the content of replace.*\{ text, html \}/],
    ['content of no kind', (draft) => draft.insert(wrong({}), { after: a1 }), /the content of insert.*none/],
    ['no content', (draft) => draft.insert(wrong(undefined), { after: a1 }), /the content of insert/],
    ['content that is a text itself', (draft) => draft.insert(wrong('N'), { after: a1 }), /the content of insert/],
    ['two places for a block', (draft) => draft.insert(N, wrong({ after: a1, before: a1 })), /\{ before \} or \{ after \}/],
    ['no place for a block', (draft) => draft.insert(N, wrong({})), /\{ before \} or \{ after \}/],
    ['a place of another name', (draft) => draft.insert(N, wrong({ after: a1, behind: a1 })), /behind/],
    ['HTML that is no text', (draft) => draft.setInnerHtml(a1, wrong(5)), /HTML/],
    ['a block that is none', (draft) => draft.setInnerHtml(wrong(null), 'x'), /block with letters/],
    ['a text as a block', (draft) => draft.setInnerHtml(wrong('a1'), 'x'), /block with letters/],
    ['a block without letters', (draft) => draft.setInnerHtml(wrong({ kind: 'rule', start: a1.start, end: a1.end }), 'x'), /block with letters/],
    ['a change inside what was replaced', (draft) => { draft.replace(b.own, N); draft.setInnerHtml(block(book, 'b1 to D'), 'x') }, /setInnerHtml: a part of this/],
    ['a change half over an earlier one', (draft) => { draft.replace(from(block(book, 'A'), a1), N); draft.replace(from(a1, block(book, 'B')), N) }, /replace: a part of this/],
    ['new blocks inside what was replaced', (draft) => { draft.replace(a.own, N); draft.insert(N, { after: block(book, 'A') }) }, /insert: a part of this/],
  ])('%s, and says why', (_, run, words) => {
    const draft = editBook(book)
    expect(code(() => run(editBook(book)))).toBe('invalid_argument')
    expect(message(() => run(draft))).toMatch(words)
  })
  it('to set the file that describes the book, wherever that is', () => {
    const draft = editBook(openBook(simpleEpub()))
    expect(message(() => draft.setFile({ href: 'OEBPS/content.opf', bytes: new Uint8Array(1) }))).toMatch(/OEBPS\/content\.opf is a list of the book/)
    expect(code(() => draft.setFile({ href: 'OEBPS/other.opf.png', bytes: new Uint8Array(1) }))).toBe('nothing thrown')
  })
  it('nothing beside a change, and no copy of a chapter or block', () => {
    const draft = editBook(book)
    draft.replace(a.own, N)
    draft.insert({ text: 'x' }, { before: a.own })
    draft.insert({ text: 'y' }, { after: a.own })
    draft.setInnerHtml(structuredClone(g1), 'G1')
    draft.removeChapter(structuredClone(b))
    draft.moveChapter({ ...chapter(book, 'C') }, { after: undefined, before: structuredClone(a) } as unknown as Where)
    expect(shape(saved(draft).book).map((line) => line.split(':')[0])).toContain('C')
    expect(code(() => editBook(structuredClone({ chapters: [] }) as unknown as Book))).toBe('invalid_argument')
  })
  it('leaves all as it was when a move is refused', () => {
    const draft = editBook(book)
    const x = draft.addChapter({ title: 'X', content: { text: 'x' } }, { after: a })
    expect(code(() => draft.moveChapter(x, { after: undefined } as never))).toBe('invalid_argument')
    expect(code(() => draft.moveChapter(b, { under: chapter(book, 'B2') }))).toBe('invalid_argument')
    draft.addChapter({ title: 'Y', content: { text: 'y' } }, { after: a })
    expect(shape(saved(draft).book).map((line) => line.trim().split(':')[0])).toEqual(['A', 'X', 'Y', 'B', 'B2', 'C', 'D', 'E', 'F', 'G'])
  })
  it.each<[string, unknown, RegExp]>([
    ['a style that is no text', { css: 5 }, /css/],
    ['pages of another kind', { pages: 'new' }, /'keep' or 'plain'/],
    ['a version that is none', { version: '4' }, /'2' or '3'/],
    ['a version that is a number', { version: 3 }, /'2' or '3'/],
    ['kept pages in another version', { version: '2', pages: 'keep' }, /EPUB 3 .* EPUB 2/],
    ['an unknown name', { page: 'keep' }, /the options.*page/],
  ])('%s as an option', (_, options, words) => {
    expect(code(() => editBook(book, options as EditOptions))).toBe('invalid_argument')
    expect(message(() => editBook(book, options as EditOptions))).toMatch(words)
  })
  it.each<EditOptions>([{ version: '3', pages: 'keep' }, { pages: 'keep' }, { css: undefined, pages: undefined, version: undefined }, { version: '3' }])('no options that fit: %j', (options) => {
    const now = saved(editBook(book, options))
    for (const { href } of book.epub.documents) expect(now.source(href)).toBe(book.epub.source(href))
  })
})

// ── the book as a whole ──

const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 1)
const JPG = Uint8Array.of(0xff, 0xd8, 0xff, 1)
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')

describe('a new language', () => {
  const PAGES = (): Given => ({
    language: 'en-GB',
    pages: {
      'a.xhtml': page('<p>a <i lang="la" xml:lang=\'la\'>b</i> <b xml:lang="EN-gb">c</b> lang="en-GB"</p>', '', ' lang="en-GB" xml:lang="en-GB" dir="ltr"'),
      'b.xhtml': page('<p>d</p>', '', " dir='ltr'"),
      'c.xhtml': page('<p>e</p>', '', ' lang="fr"'),
    },
    files: { 'd.svg': '<svg xmlns="http://www.w3.org/2000/svg" xml:lang="en-GB"></svg>' },
  })
  it('is on every page and element that said the old one, and on no other', () => {
    const book = open(PAGES())
    const draft = editBook(book)
    draft.setLanguage('pt-BR')
    const now = saved(draft)
    expect(now.source('a.xhtml')).toBe(page('<p>a <i lang="la" xml:lang=\'la\'>b</i> <b xml:lang="pt-BR">c</b> lang="en-GB"</p>', '', ' lang="pt-BR" xml:lang="pt-BR" dir="ltr"'))
    expect(now.source('b.xhtml')).toBe(book.epub.source('b.xhtml'))
    expect(now.source('c.xhtml')).toBe(book.epub.source('c.xhtml'))
    expect([draft.metadata.language, now.book.metadata.language, now.book.pageDirection]).toEqual(['pt-BR', 'pt-BR', 'default'])
    expect(leaves(now.book).map(({ language }) => language)).toEqual([undefined, undefined, 'fr'])
  })
  it('with a direction turns every page, once', () => {
    const draft = editBook(open(PAGES()))
    draft.setLanguage('he', 'rtl')
    const now = saved(draft)
    for (const name of ['a.xhtml', 'b.xhtml', 'c.xhtml']) expect(attributesOf(now.source(name)!.slice(0, now.source(name)!.indexOf('<head>')), 'dir')).toEqual(['rtl'])
    expect([now.book.pageDirection, now.book.metadata.language]).toEqual(['rtl', 'he'])
    draft.setLanguage('zh-Hant-TW')
    const again = saved(draft).book
    expect([again.pageDirection, again.metadata.language]).toEqual(['default', 'zh-Hant-TW'])
  })
  it('is that of new chapters, and of pages made anew', () => {
    for (const options of [{}, { pages: 'plain' as const }, { version: '2' as const }]) {
      const draft = editBook(open(PAGES()), options)
      draft.addChapter({ title: 'New', content: N })
      draft.addChapter({ title: 'Own', language: 'la', content: N })
      draft.setLanguage('de', 'ltr')
      const now = saved(draft)
      const languages = Object.fromEntries(now.names.filter((name) => name.endsWith('.xhtml') && name !== 'nav.xhtml').map((name) => [name, attributesOf(now.source(name)!.slice(0, now.source(name)!.indexOf('<head>')), 'lang')[0]]))
      expect(languages).toEqual({ 'a.xhtml': 'de', 'b.xhtml': 'version' in options || 'pages' in options ? 'de' : undefined, 'c.xhtml': 'fr', 'new-chapter-2.xhtml': 'de', 'new-chapter-3.xhtml': 'la' })
    }
  })
})

describe('a new cover', () => {
  const COVER = (name = 'i/cover.jpg', more: Record<string, string | Uint8Array> = {}): Given => ({
    pages: { 'c/cover.xhtml': `<p><img src="../${name}" alt="Cover"/> <img src="../i/else.png" alt="x"/></p>`, 'a.xhtml': '<p>a</p>' },
    files: { [name]: JPG, 'i/else.png': PNG, ...more },
    items: { [name]: 'properties="cover-image"' },
  })
  it.each<[string, Uint8Array, string | undefined, string, string]>([
    ['i/cover.jpg', JPG, undefined, 'i/cover.jpg', 'image/jpeg'],
    ['i/cover.jpg', PNG, undefined, 'i/cover.png', 'image/png'],
    ['i/cover.jpg', SVG, 'image/svg+xml', 'i/cover.svg', 'image/svg+xml'],
    ['i/cover.jpg', Uint8Array.of(1, 2, 3), 'image/webp', 'i/cover.webp', 'image/webp'],
    ['i/cover.png', JPG, undefined, 'i/cover.jpg', 'image/jpeg'],
    ['i.x/cover.jpg', PNG, undefined, 'i.x/cover.png', 'image/png'],
    ['i.x/cover', PNG, undefined, 'i.x/cover.png', 'image/png'],
  ])('in the place of %s is shown wherever that was (%#)', (old, bytes, mediaType, href, type) => {
    const book = open(COVER(old))
    const draft = editBook(book)
    draft.setCover({ bytes, mediaType })
    const now = saved(draft)
    const cover = now.book.cover()!
    expect([cover.href, cover.mediaType, [...cover.bytes]]).toEqual([href, type, [...bytes]])
    expect(bodyOf(now.source('c/cover.xhtml'))).toBe(`<p><img src="../${href}" alt="Cover"/> <img src="../i/else.png" alt="x"/></p>`)
    expect(now.names.filter((name) => name.includes('/cover') && !name.endsWith('xhtml'))).toEqual([href])
    expect(now.source('a.xhtml')).toBe(book.epub.source('a.xhtml'))
    expect(now.problems.filter(({ severity }) => severity !== 'info')).toEqual([])
  })
  it('takes no name that another file has', () => {
    const draft = editBook(open(COVER('i/cover.jpg', { 'i/cover.png': 'other', 'i/cover-2.png': 'another' })))
    draft.setCover({ bytes: PNG })
    const now = saved(draft)
    expect([now.book.cover()?.href, now.source('i/cover.png'), now.source('i/cover-2.png')]).toEqual(['i/cover-3.png', 'other', 'another'])
    const bare = editBook(open(COVER('i/cover', { 'i/cover.png': 'other' })))
    bare.setCover({ bytes: PNG })
    expect(saved(bare).book.cover()?.href).toBe('i/cover-2.png')
  })
  it('of a book without one is a file like others, and can be taken away again', () => {
    const book = open({ pages: { 'a.xhtml': '<p>a</p>' } })
    const draft = editBook(book)
    draft.setCover({ bytes: PNG })
    const { book: now } = saved(draft)
    expect([now.cover()?.mediaType, now.cover()?.bytes]).toEqual(['image/png', PNG])
    draft.setCover(undefined)
    expect(saved(draft).book.cover()).toBeUndefined()
    const more = editBook(open(COVER()))
    more.setCover(undefined)
    expect(saved(more).source('content.opf')).not.toContain('cover-image')
  })
})

describe('styles and files', () => {
  const STYLED = (): Given => ({
    pages: { 'x/a.xhtml': page('<p class="k">a</p>', '<link rel="stylesheet" type="text/css" href="../m.css"/>'), 'b.xhtml': `<html ${XMLNS}><head><title>b</title></head ><body style="margin: 0"><p>b</p></body></html>`, 'd.svg': '<svg xmlns="http://www.w3.org/2000/svg"><text>drawn</text></svg>' },
    files: { 'm.css': 'a{}', 'f.ttf': 'font', 'i.png': 'x', 'style.css': 'mine', 'style-2.css': 'also' },
  })
  it('of the app come last on every page, under a name of their own', () => {
    const book = open(STYLED())
    const now = saved(editBook(book, { css: 'p { margin: 0 } /* é */' }))
    expect(now.source('style-3.css')).toBe('p { margin: 0 } /* é */')
    expect([now.source('style.css'), now.source('style-2.css')]).toEqual(['mine', 'also'])
    expect(now.book.epub.files.find(({ href }) => href === 'style-3.css')?.mediaType).toBe('text/css')
    expect(attributesOf(now.source('x/a.xhtml')!, 'href')).toEqual(['../m.css', '../style-3.css'])
    expect(attributesOf(now.source('b.xhtml')!, 'href')).toEqual(['style-3.css'])
    expect(now.source('b.xhtml')).toMatch(/style-3\.css"\/>\s*<\/head ><body style="margin: 0"><p>b<\/p><\/body><\/html>$/)
    expect(now.source('d.svg')).toBe(book.epub.source('d.svg'))
    expect(saved(editBook(open({ pages: { 'a.xhtml': '<p>a</p>' } }), { css: 'x' })).names).toContain('style.css')
  })
  it('of the app are also on a page without a head, and on new ones', () => {
    const draft = editBook(open({ pages: { 'a.xhtml': `<html ${XMLNS}><body class="k"><p>a</p></body></html>` }, toc: [{ label: 'A & B', href: 'a.xhtml' }] }), { css: 'x' })
    draft.addChapter({ title: 'New', content: N })
    const now = saved(draft)
    expect(now.source('a.xhtml')).toMatch(/<html [^>]*><head><title>[^<]+<\/title><link [^>]*href="style.css"[^>]*\/>\s*<\/head><body class="k"><p>a<\/p><\/body><\/html>$/)
    expect(attributesOf(now.source('new-chapter-2.xhtml')!, 'href')).toEqual(['style.css'])
  })
  it('of the book go when the pages are to be plain, those that the app gives stay', () => {
    const book = open(STYLED())
    const draft = editBook(book, { pages: 'plain', css: 'x' })
    draft.setFile({ href: 'mine.css', bytes: Uint8Array.of(1) })
    draft.setFile({ href: 'mine.ttf', bytes: Uint8Array.of(2) })
    const now = saved(draft)
    expect(now.names.filter((name) => /\.(?:css|ttf|png|svg)$/.test(name)).sort()).toEqual(['d.svg', 'i.png', 'mine.css', 'mine.ttf', 'style.css'])
    expect(attributesOf(now.source('x/a.xhtml')!, 'class', 'style', 'href')).toEqual(['../style.css'])
    expect(attributesOf(now.source('b.xhtml')!, 'class', 'style', 'href')).toEqual(['style.css'])
    expect(now.source('d.svg')).toBe(book.epub.source('d.svg'))
    expect(now.book.text(now.book.span)).toBe(book.text(book.span))
  })
  it('of the app take the place of those with the same address, and only of those', () => {
    const draft = editBook(open(STYLED()))
    draft.setFile({ href: 'm.css', bytes: new TextEncoder().encode('new') })
    draft.setFile({ href: 'x/deep/n.dat', bytes: Uint8Array.of(1) })
    draft.setFile({ href: 'i.png', bytes: Uint8Array.of(3), mediaType: 'image/webp' })
    draft.setFile({ href: 'i.png', bytes: Uint8Array.of(4), mediaType: 'image/webp' })
    const now = saved(draft)
    expect([now.source('m.css'), now.source('style.css'), now.source('f.ttf')]).toEqual(['new', 'mine', 'font'])
    expect(now.book.file('i.png')).toEqual({ href: 'i.png', mediaType: 'image/webp', bytes: Uint8Array.of(4) })
    expect(now.book.file('x/deep/n.dat')?.mediaType).toBe('application/octet-stream')
    expect(now.book.epub.files.filter(({ href }) => href === 'm.css')).toHaveLength(1)
  })
})

describe('pages that are made anew', () => {
  const RICH = (): Given => ({
    pages: {
      'x/a.xhtml': page('<section epub:type="preface"><h1 id="a">A</h1><p class="k">a1 <a epub:type="noteref" href="#n">1</a></p></section><aside epub:type="footnote" id="n"><p>note</p></aside>', '<link rel="stylesheet" type="text/css" href="../m.css"/><meta name="viewport" content="width=600, height=800"/><style type="text/css">b{}</style><meta name="own" content="1"/>', ' lang="fr" dir="ltr" class="hh"', ' class="bb" id="bid"'),
      'e.xhtml': page(''),
      'd.svg': '<svg xmlns="http://www.w3.org/2000/svg"><text>drawn</text></svg>',
    },
    files: { 'm.css': 'a{}' },
    toc: [{ label: 'A', href: 'x/a.xhtml' }, { label: 'E', href: 'e.xhtml' }],
  })
  it('for the other version have their text, look, links, and head', () => {
    const book = open(RICH())
    const now = saved(editBook(book, { version: '2' }))
    const source = now.source('x/a.xhtml')!
    expect(source).toContain('XHTML 1.1')
    expect(source).toMatch(/<html [^>]*lang="fr" xml:lang="fr" dir="ltr" class="hh">/)
    for (const part of ['<title>t</title>', '<meta name="viewport" content="width=600, height=800"/>', '<style type="text/css">b{}</style>', '<meta name="own" content="1"/>', 'href="../m.css"', '<body class="bb">', 'class="k"']) expect(source).toContain(part)
    expect(source).not.toMatch(/epub:|<section|<aside/)
    expect(bodyOf(now.source('e.xhtml'))!.trim()).toBe('<p></p>')
    expect(now.source('d.svg')).toBe(book.epub.source('d.svg'))
    expect(now.book.epub.version).toBe('2.0')
    expect(now.book.text(now.book.span)).toBe(book.text(book.span))
    expect(links(now.book)).toEqual(['1 → note'])
    expect(now.names).toContain('toc.ncx')
    expect(now.names).not.toContain('nav.xhtml')
  })
  it('are plain, but still say what they are', () => {
    const book = open(RICH())
    const now = saved(editBook(book, { pages: 'plain' }))
    const source = now.source('x/a.xhtml')!
    expect(source).toMatch(/<html [^>]*lang="fr" xml:lang="fr" dir="ltr"/)
    expect(source).toMatch(/<body>\s*<section epub:type="preface">\s*<h1 /)
    expect(source).not.toMatch(/class="[kb]|<style|\.css/)
    expect([now.book.chapters[0].role, book.chapters[0].role]).toEqual(['preface', 'preface'])
    expect(now.source('e.xhtml')).not.toContain('<section')
    expect(leaves(now.book).find(({ isNote }) => isNote)).toBeDefined()
  })

  const DOCTYPE = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">'
  const OLD = (): Given => ({ version: '2.0', pages: { 'a.xhtml': DOCTYPE + page('<h1 id="a">A</h1><p>a1&nbsp;x</p><h1 id="b">B</h1><p>b1 <a href="c.xhtml">to C</a></p>'), 'c.xhtml': DOCTYPE + page('<h1>C</h1><p>c1</p>') }, files: { 'i.png': PNG }, toc: [{ label: 'A', href: 'a.xhtml#a' }, { label: 'B', href: 'a.xhtml#b' }, { label: 'C', href: 'c.xhtml' }], landmarks: [['text', 'a.xhtml#b']] })
  it('from EPUB 2 are those of EPUB 3, with a contents page', () => {
    const now = saved(editBook(open(OLD()), { version: '3' }))
    expect([now.book.epub.version, now.names.includes('nav.xhtml'), now.names.includes('toc.ncx')]).toEqual(['3.0', true, true])
    expect(now.source('a.xhtml')).toMatch(/<!DOCTYPE html>[^]*<h1 id="b">B<\/h1>/)
    expect(shape(now.book)).toEqual(['A: A a1 x', 'B: B b1 to C', 'C: C c1'])
  })
  it('are not, if a book of EPUB 2 changes as it is', () => {
    const book = open(OLD())
    const draft = editBook(book, { version: '2', pages: 'keep' })
    draft.setInnerHtml(block(book, 'b1 to C'), 'B1&nbsp;<i>z</i>')
    draft.insert({ html: 'loose <img src="i.png" alt="q"/>' }, { after: block(book, 'c1') })
    const now = saved(draft)
    expect(now.source('a.xhtml')).toBe(book.epub.source('a.xhtml')!.replace('b1 <a href="c.xhtml">to C</a>', 'B1\u00a0<i>z</i>'))
    expect(now.source('c.xhtml')).toBe(book.epub.source('c.xhtml')!.replace('<p>c1</p>', '<p>c1</p><div>loose <img src="i.png" alt="q"/></div>'))
    expect(now.problems).toEqual([])
  })
  it('get chapters as EPUB 2 has them', () => {
    const book = open(OLD())
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'B'), { after: chapter(book, 'C') })
    draft.addChapter({ title: 'X', role: 'notes', pageSide: 'left', content: { html: 'loose' } })
    draft.addChapter({ title: 'Y', role: 'notes', id: 'y', content: N }, { before: chapter(book, 'A') })
    const now = saved(draft)
    expect(shape(now.book)).toEqual(['Y: Y N', 'A: A a1 x', 'C: C c1', 'B: B b1 to C', 'X: X loose'])
    expect(links(now.book)).toEqual(['to C → C'])
    expect(now.book.epub.landmarks.map(({ href }) => now.book.text(now.book.targetOf(href)!))).toEqual(['B'])
    for (const name of ['new-chapter-2.xhtml', 'new-chapter-3.xhtml']) expect(now.source(name)).not.toMatch(/epub:|<section/)
    expect(now.source('new-chapter-2.xhtml')).toContain('<div id="y">')
    expect(now.source('new-chapter-3.xhtml')).toContain('<div>loose</div>')
    expect(now.source('content.opf')).not.toContain('page-spread')
  })
})

// ── what an app gives ──

describe('content that an app gives', () => {
  const made = (content: Content, more: Partial<NewChapter> = {}, version: '2' | '3' = '3') => {
    const now = saved({ metadata: { title: 'T' }, version, chapters: [{ title: 'Title', content, ...more }] })
    return { ...now, body: bodyOf(now.source('text/chapter-1.xhtml'))!.trim() }
  }
  const H = '<h1>Title</h1>\n'
  const p = (text: string, more = {}) => ({ kind: 'paragraph' as const, inlines: [{ kind: 'text' as const, text }], ...more })
  const h = (text: string) => ({ kind: 'heading' as const, level: 3 as const, inlines: [{ kind: 'text' as const, text }] })

  it.each<[name: string, html: string, wanted: string]>([
    ['with letters by name', '<p>a &hellip; &eacute;&nbsp;&frac12; &lt;b&gt; &amp; &quot;c&quot;</p>', '<p>a … é\u00a0½ &lt;b&gt; &amp; &quot;c&quot;</p>'],
    ['with names that are none', '<p>&bogus; & more</p>', '<p>&amp;bogus; &amp; more</p>'],
    ['with tags left open', '<p>one<br>two<p>three</p><hr><ul><li>f<li>g</ul>', '<p>one<br/>two</p><p>three</p><hr/><ul><li>f</li><li>g</li></ul>'],
    ['with tags that cross', '<p>a <b>b <i>c</b> d</i></p>', '<p>a <b>b <i>c</i></b><i> d</i></p>'],
    ['with attributes that have no quotes', '<p class=x title="a&b">a</p>', '<p class="x" title="a&amp;b">a</p>'],
    ['with raw text in it', '<p>a <![CDATA[<b> &nbsp;]]>&nbsp;c</p>', '<p>a &lt;b&gt; &amp;nbsp;\u00a0c</p>'],
    ['that is good stays as it is', '<div class="n">\n <p id=\'a\'>a<br />b</p> </div>', '<div class="n">\n <p id=\'a\'>a<br />b</p> </div>'],
  ])('as HTML %s becomes XHTML', (_, html, wanted) => {
    const { body, book, problems } = made({ html })
    expect(book.text(book.span)).toBe(openBook(pack({ pages: { 'a.xhtml': H + wanted } })).text(book.span))
    if (!html.includes('CDATA')) expect(body).toBe(H + wanted)
    expect(problems).toEqual([])
  })

  it.each<[name: string, content: Content, isIn: boolean]>([
    ['HTML that begins with it', { html: '<h2>Title</h2><p>x</p>' }, true],
    ['HTML that begins with it, in other letters, deep, below nothing', { html: '<div><p> </p><h2>\n TITLE </h2></div>' }, true],
    ['HTML that begins with another heading', { html: '<h2>Titles</h2>' }, false],
    ['HTML that begins with a paragraph of these words', { html: '<p>Title</p>' }, false],
    ['HTML with the heading below a text', { html: '<p>x</p><h2>Title</h2>' }, false],
    ['a text of these words', { text: 'Title' }, false],
    ['blocks that begin with it', { blocks: [p('  '), { kind: 'rule' }, h(' TITLE\n')] }, true],
    ['blocks with it in a quotation', { blocks: [{ kind: 'quote', blocks: [h('Title')] }] }, true],
    ['blocks with it in a list', { blocks: [{ kind: 'list', isOrdered: false, items: [{ blocks: [] }, { blocks: [h('Title')] }] }] }, true],
    ['blocks with it in a table', { blocks: [{ kind: 'table', rows: [{ cells: [{ blocks: [] }, { blocks: [h('Title')] }] }] }] }, true],
    ['blocks with it below a quotation', { blocks: [{ kind: 'quote', blocks: [p('x')] }, h('Title')] }, false],
    ['blocks with it below an empty quotation', { blocks: [{ kind: 'quote', blocks: [p(' ')] }, h('Title')] }, true],
    ['no blocks', { blocks: [] }, false],
  ])('has the title above it, unless it is there: %s', (_, content, isIn) => {
    expect(made(content).body.startsWith(H.trim())).toBe(!isIn)
    expect(made(content, { showTitle: true }).body.startsWith(H.trim())).toBe(true)
    expect(made(content, { showTitle: false }).body.startsWith(H.trim())).toBe(false)
  })

  it('that is a whole page has what stands in it', () => {
    const { body, problems } = made({ html: '<body class="x"><p id="i">one <a href="https://x.test/">two</a></p><h2>three</h2></body></html>' })
    expect(body).toMatch(/^<h1>Title<\/h1>\n<p[^>]*>one <a href="https:\/\/x\.test\/">two<\/a><\/p>\s*<h2>three<\/h2>$/)
    expect(problems).toEqual([])
  })
  it('has no second heading for a title of several words, whatever stands between them', () => {
    const title = 'The Long  Way'
    for (const html of ['<h2>The long way</h2>', '<h2>THE\n   <i>Long</i> WAY</h2>']) expect(made({ html }, { title }).body).toBe(html)
    expect(made({ html: '<h2>The longway</h2>' }, { title }).body).toContain('<h1>')
  })

  it('that is lost in the book it is from is told with its number', () => {
    const lost = { kind: 'missing' as const, problem: { code: 'text_lost', severity: 'lost' as const, message: 'x' } }
    const { body, problems } = made({ blocks: [p('a'), lost, { kind: 'quote', blocks: [lost, p('b')] }] })
    expect(body).toMatch(/^<h1>Title<\/h1>\n<p>a<\/p>\n<blockquote>\n<p>b<\/p>\n<\/blockquote>$/)
    expect(problems).toMatchObject([{ code: 'text_lost', severity: 'lost', message: expect.stringMatching(/^2 .*"Title"/) }])
  })

  it('has links to nothing as plain text, and says which', () => {
    const { body, problems } = made({ html: '<p><a class="l" href="#q">x</a> <a href="https://x.test/">w</a> <a href="mailto:a@x.test">m</a> <img src="data:image/png;base64,AA" alt=""/></p>' })
    expect(body).toBe(`${H}<p><a class="l">x</a> <a href="https://x.test/">w</a> <a href="mailto:a@x.test">m</a> <img src="data:image/png;base64,AA" alt=""/></p>`)
    expect(problems).toMatchObject([{ code: 'markup', severity: 'info', href: '#q', message: expect.stringContaining('"Title"') }])
  })

  it.each([
    ['a<p>b</p>', '<div>a<p>b</p></div>'],
    ['<p>b</p>\n<p>c</p> ', '<p>b</p>\n<p>c</p>'],
    ['<p>b</p>c', '<div><p>b</p>c</div>'],
    ['<p>b</p><b>c</b>', '<div><p>b</p><b>c</b></div>'],
    ['<ul><li>b</li></ul>', '<ul><li>b</li></ul>'],
  ])('is in blocks in EPUB 2: %s', (html, wanted) => {
    expect(made({ html }, { title: '' }, '2').body).toBe(wanted)
    expect(made({ html }, { title: '' }).body).toBe(html.trim())
  })

  const wrong = (content: unknown) => ({ metadata: { title: 'T' }, chapters: [{ title: 'Title', content }] }) as NewBook
  it.each<[string, unknown, RegExp]>([
    ['nothing', undefined, /the chapter "Title" must be .*none/],
    ['null', null, /the chapter "Title" must be/],
    ['a text itself', 'x', /the chapter "Title" must be/],
    ['two kinds', { text: 'a', blocks: [] }, /\{ text, blocks \}/],
    ['an unknown kind', { markdown: 'a' }, /\{ markdown \}/],
    ['a text that is none', { text: 5 }, /text of the chapter "Title" must be a text/],
    ['HTML that is none', { html: null }, /html of the chapter "Title" must be a text/],
    ['blocks that are no list', { blocks: 'x' }, /blocks of the chapter "Title" must be a list/],
    ['a block that is null', { blocks: [null] }, /a block of the chapter "Title"/],
    ['a block that is a text', { blocks: ['x'] }, /a block of the chapter "Title"/],
    ['a block of no kind', { blocks: [{}] }, /a block of the chapter "Title"/],
    ['a block of an unknown kind', { blocks: [{ kind: 'video' }] }, /"video"/],
    ['a paragraph with nothing in it', { blocks: [{ kind: 'paragraph' }] }, /paragraph of the chapter "Title" .*inlines/],
    ['a list without items', { blocks: [{ kind: 'list' }] }, /list .*items/],
    ['a quotation without blocks', { blocks: [{ kind: 'quote', inlines: [] }] }, /quote .*blocks/],
    ['a table without rows', { blocks: [{ kind: 'table' }] }, /table .*rows/],
    ['a figure without images', { blocks: [{ kind: 'figure', blocks: [] }] }, /figure .*images/],
    ['a list with an item that is nothing', { blocks: [{ kind: 'list', items: [null] }] }, /list .*items/],
    ['a list with an item without blocks', { blocks: [{ kind: 'list', items: [{ inlines: [] }] }] }, /item of the chapter "Title".*blocks/],
    ['a table with a row without cells', { blocks: [{ kind: 'table', rows: [{ blocks: [] }] }] }, /row of the chapter "Title".*cells/],
    ['a table with a cell without blocks', { blocks: [{ kind: 'table', rows: [{ cells: [{ text: 'x' }] }] }] }, /cell of the chapter "Title".*blocks/],
    ['a paragraph with texts that are not in objects', { blocks: [{ kind: 'paragraph', inlines: ['x'] }] }, /paragraph of the chapter "Title"/],
    ['a paragraph with a text that is none', { blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 5 }] }] }, /paragraph of the chapter "Title"/],
    ['a paragraph with a link as a kind', { blocks: [{ kind: 'paragraph', inlines: [{ kind: 'link', text: 'x' }] }] }, /paragraph of the chapter "Title"/],
    ['a picture without an address', { blocks: [{ kind: 'paragraph', inlines: [{ kind: 'image', alt: 'x' }] }] }, /paragraph of the chapter "Title"/],
    ['a picture without words for it', { blocks: [{ kind: 'figure', images: [{ kind: 'image', src: 'x.png' }] }] }, /figure of the chapter "Title"/],
    ['a figure with a text as a picture', { blocks: [{ kind: 'figure', images: [{ kind: 'text', text: 'x' }] }] }, /figure of the chapter "Title"/],
    ['a wrong block in a list', { blocks: [{ kind: 'list', items: [{ blocks: [{ kind: 'x' }] }] }] }, /"x"/],
    ['a wrong block in a quotation', { blocks: [{ kind: 'quote', blocks: [{ kind: 'x' }] }] }, /"x"/],
    ['a wrong block in a table', { blocks: [{ kind: 'table', rows: [{ cells: [{ blocks: [{ kind: 'x' }] }] }] }] }, /"x"/],
  ])('is refused if it is %s', (_, content, words) => {
    expect(code(() => writeEpub(wrong(content)))).toBe('invalid_argument')
    expect(message(() => writeEpub(wrong(content)))).toMatch(words)
  })
  it('may have names that are undefined, and rules and lost blocks without anything in them', () => {
    expect(made({ text: 'a', html: undefined, blocks: undefined } as unknown as Content).body).toBe(`${H}<p>a</p>`)
    expect(made({ blocks: [{ kind: 'rule' }, { kind: 'missing', problem: { code: 'x', severity: 'lost', message: '' } }] }).body).toBe(`${H}<hr/>`)
  })
})

describe('the problems of a written book', () => {
  it('say what EPUB 2 has no place for, in the words of an app', () => {
    const { problems } = writeEpub({ metadata: { title: 'T', subtitle: 'Sub', modified: '2020-01-02T03:04:05Z' }, version: '2', chapters: [{ title: 'A', pageSide: 'left', content: N }] })
    const about = problems.filter(({ message: words }) => words.includes('EPUB 2'))
    expect(about.length).toBeGreaterThan(0)
    for (const { code: kind, severity, message: words } of about) {
      expect([kind, severity]).toEqual(['metadata', 'info'])
      expect(words).not.toMatch(/EPUB2|titles\.type|metadata\.|spineProperties|left out$/)
    }
    expect(about.map(({ message: words }) => words).join()).toContain('subtitle')
  })
  it('name every picture that is not there', () => {
    const { problems } = writeEpub({ metadata: { title: 'T' }, chapters: ['A', 'B'].map((title) => ({ title, content: { html: '<p><img src="1.png" alt=""/><img src="2.png" alt=""/></p>' } })) })
    expect(problems.map(({ href, message: words }) => [href, /\d\.png/.exec(words)?.[0]])).toEqual([1, 2].flatMap((page) => [1, 2].map((n) => [`text/chapter-${page}.xhtml`, `${n}.png`])))
  })
  it('name what a damaged book has not', () => {
    const files = unzipSync(pack({ pages: { 'a.xhtml': '<p>a <img src="forgotten.png" alt=""/></p>' }, files: { 'lost.png': 'x' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'Gone', href: 'no.xhtml' }] }))
    delete files['lost.png']
    files['forgotten.png'] = PNG
    files['META-INF/signatures.xml'] = new Uint8Array(3)
    const now = saved(editBook(openBook(zipSync(files))))
    expect(now.problems.map(({ code: kind, severity, href }) => [kind, severity, href]).sort()).toEqual([
      ['contents', 'info', 'no.xhtml'],
      ['file_lost', 'info', 'META-INF/signatures.xml'],
      ['file_lost', 'lost', 'lost.png'],
      ['file_lost', 'repaired', 'forgotten.png'],
    ])
    expect(now.book.file('forgotten.png')?.bytes).toEqual(PNG)
  })
  it('name what blocks cannot hold, when a page has to be made of them', () => {
    // a file that is only a number has a name that no archive of an EPUB may have
    const book = open({ pages: { 'a.xhtml': '<h1>A</h1><p><a href="12#b">to B</a></p>', 12: '<h1 id="b">B</h1><p>b1</p><div><svg xmlns="http://www.w3.org/2000/svg"></svg></div><h2 id="c">C</h2>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: '12#b', below: [{ label: 'C', href: '12#c' }] }] })
    const old = shape(book)
    const draft = editBook(book)
    draft.addChapter({ title: 'New', content: N }, { before: chapter(book, 'C') })
    const now = saved(draft)
    expect([...shape(now.book)].sort()).toEqual([...old, '  New: New N'].sort())
    expect(links(now.book)).toEqual(['to B → B'])
    expect(now.problems.map(({ code: kind, severity }) => [kind, severity])).toContainEqual(['cannot_show', 'lost'])
    expect(now.problems.map(({ code: kind, severity }) => [kind, severity])).toContainEqual(['package', 'info'])
  })
  it('name the side of a page, which EPUB 2 does not know, as an app does', () => {
    const { problems } = saved(editBook(open({ pages: { 'a.xhtml': '<p>a</p>' }, refs: { 'a.xhtml': 'properties="page-spread-left"' } }), { version: '2' }))
    expect(problems.map(({ message: words }) => words).join()).toMatch(/EPUB 2 .*pageSide/)
  })
  it('name a picture that is not there, once', () => {
    const { problems } = writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'A', content: { html: '<p><img src="i/no.png" alt=""/><img src="i/no.png" alt=""/></p>' } }] })
    expect(problems).toMatchObject([{ code: 'file_lost', severity: 'lost', href: 'text/chapter-1.xhtml', message: expect.stringContaining('i/no.png') }])
  })
  it('are none for a book that has nothing wrong with it', () => {
    for (const given of [TALES(), { ...TALES(), hasNoList: true }]) expect(saved(editBook(open(given))).problems).toEqual([])
  })
  it('of a page that is no longer in the book are not told', () => {
    const book = open({ pages: { 'a.xhtml': '<p>a<br>b</p>', 'b.xhtml': '<p>b</p>' }, toc: [{ label: 'A', href: 'a.xhtml' }, { label: 'B', href: 'b.xhtml' }] })
    const draft = editBook(book)
    draft.setInnerHtml(block(book, 'b'), 'B')
    expect(saved(draft).problems).toMatchObject([{ code: 'markup', severity: 'repaired', href: 'a.xhtml' }])
    draft.removeChapter(chapter(book, 'A'))
    expect(saved(draft).problems).toEqual([])
  })
  it('a title that is empty stays the old one', () => {
    const draft = editBook(open(TALES()))
    draft.metadata.title = '  '
    expect(saved(draft).book.metadata.title).toBe('The Whole')
  })
  it('the same draft gives the same bytes, and the book stays as it was', () => {
    const book = open(TALES())
    const draft = editBook(book)
    draft.moveChapter(chapter(book, 'C'), { before: chapter(book, 'A') })
    draft.setInnerHtml(block(book, 'g1'), 'G1')
    expect(writeEpub(draft).bytes).toEqual(writeEpub(draft).bytes)
    expect(shape(book)).toEqual(new Model(book).shape)
    expect(writeEpub(editBook(book)).bytes).toEqual(writeEpub(editBook(open(TALES()))).bytes)
  })
})

describe('what these tests found', () => {
  const X = 'xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"'
  const page = (body: string, head = '') => `<html ${X}><head><title>t</title>${head}</head><body>${body}</body></html>`
  type Entry = [label: string, href: string]
  const open = (pages: Record<string, string>, toc: Entry[], more: object = {}) =>
    openBook(writeSpec({ metadata: { title: 'T', language: 'en' }, chapters: Object.entries(pages).map(([href, body]) => ({ title: href, href, content: { xhtml: body.startsWith('<html') ? body : page(body) } })), toc: toc.map(([label, href]) => ({ label, href })), ...more }))
  const inside = (book: Book, href: string) => /<body[^>]*>([^]*)<\/body>/.exec(book.epub.source(href)!)![1].trim()
  const write = (draft: Draft) => {
    const { bytes, problems } = writeEpub(draft)
    return { book: openBook(bytes), problems }
  }
  const words = (book: Book, title: string) => book.text(book.chapters.find((one) => one.title === title)!.own).replace(/\s+/g, ' ')
  const link = (book: Book, name: string) => {
    for (const block of book.leafBlocks(book.span)) if ('inlines' in block) for (const inline of block.inlines) if (inline.kind === 'text' && inline.text === name) return inline.href === undefined ? 'no link' : book.text(book.targetOf(inline.href)!)
    return 'no such words'
  }
  const TWO = { 'a.xhtml': '<h1 id="a">A</h1><p>a1</p><h1 id="b">B</h1><p>b1</p>' }
  const LIST: Entry[] = [['A', 'a.xhtml#a'], ['B', 'a.xhtml#b']]
  const leaf = (book: Book, text: string) => book.leafBlocks(book.span).find((block) => book.text(block) === text)!

  it('what is put behind the last block of a chapter is a part of it, whatever happens to the next', () => {
    for (const next of ['remove', 'move', 'add'] as const) {
      const book = open(TWO, LIST)
      const draft = editBook(book)
      const [a, b] = book.chapters
      draft.insert({ text: 'New.' }, { after: leaf(book, 'a1') })
      if (next === 'remove') draft.removeChapter(b)
      else if (next === 'move') draft.moveChapter(b, { before: a })
      else draft.addChapter({ title: 'X', content: { text: 'x' } }, { before: b })
      expect(words(write(draft).book, 'A'), next).toBe('A a1 New.')
    }
  })

  it('a removed file outside the reading order is gone', () => {
    const book = open({ 'a.xhtml': '<p>a</p>' }, [['A', 'a.xhtml']], { resources: [{ href: 'n.xhtml', bytes: new TextEncoder().encode(page('<p>secret</p>')), mediaType: 'application/xhtml+xml' }] })
    const draft = editBook(book)
    draft.removeChapter(book.chapters.at(-1)!)
    expect(write(draft).book.file('n.xhtml')).toBeUndefined()
  })

  it('a list that is replaced goes, and what is put beside one is beside it', () => {
    const body = '<p>x</p><ul id="l"><li><p>a</p></li><li><p>b</p></li></ul><blockquote><p>q</p></blockquote>'
    const change = (what: (draft: Draft, list: Span, quote: Span) => void) => {
      const book = open({ 'a.xhtml': body }, [['A', 'a.xhtml']])
      const draft = editBook(book)
      const [, list, quote] = book.blocks(book.span)
      what(draft, list, quote)
      return inside(write(draft).book, 'a.xhtml')
    }
    expect(change((draft, list) => draft.replace(list, { text: 'N' }))).toBe('<p>x</p><p>N</p><blockquote><p>q</p></blockquote>')
    expect(change((draft, list) => draft.insert({ text: 'N' }, { after: list }))).toBe(body.replace('</ul>', '</ul><p>N</p>'))
    expect(change((draft, list) => draft.insert({ text: 'N' }, { before: list }))).toBe(body.replace('<ul', '<p>N</p><ul'))
    expect(change((draft, _, quote) => draft.insert({ text: 'N' }, { before: quote }))).toBe(body.replace('<blockquote>', '<p>N</p><blockquote>'))
    expect(change((draft, _, quote) => draft.replace(quote, { text: 'N' }))).toBe(body.replace('<blockquote><p>q</p></blockquote>', '<p>N</p>'))
  })

  it('captions and cells take text of several paragraphs, and a page stays well-formed', () => {
    const book = open({ 'a.xhtml': '<p>x</p><table><caption>cap</caption><tr><td>a</td><td>b</td></tr></table>' }, [['A', 'a.xhtml']])
    const draft = editBook(book)
    draft.replace(leaf(book, 'cap'), { text: 'N\n\nM' })
    expect(inside(write(draft).book, 'a.xhtml')).toContain('<caption><p>N</p>\n<p>M</p></caption>')
    const other = editBook(book)
    other.replace({ start: leaf(book, 'x').start, end: leaf(book, 'a').end }, { text: 'N' })
    expect(inside(write(other).book, 'a.xhtml')).toBe('<p>N</p><table><caption></caption><tr><td></td><td>b</td></tr></table>')
  })

  it('text beside a table in a cell cannot be changed, and that is told', () => {
    const book = open({ 'a.xhtml': '<table><tr><td>a<table><tr><td>i</td></tr></table>b</td></tr></table>' }, [['A', 'a.xhtml']])
    for (const change of [(draft: Draft) => draft.replace(leaf(book, 'a'), { text: 'N' }), (draft: Draft) => draft.insert({ text: 'N' }, { after: leaf(book, 'a') })]) {
      const draft = editBook(book)
      change(draft)
      expect(write(draft).problems).toMatchObject([{ severity: 'lost', at: expect.any(String) }])
    }
  })

  it.each([
    ['<p>three<hr>four', '<p>three</p><hr/>four'],
    ['<p>e<ul><li>f<p>g</ul>', '<p>e</p><ul><li>f<p>g</p></li></ul>'],
    ['<p>a<p>b', '<p>a</p><p>b</p>'],
    ['<div><p>a</div><p>b</p>', '<div><p>a</p></div><p>b</p>'],
  ])('a paragraph ends where a block begins: %s', (html, made) => {
    const { bytes } = writeEpub({ metadata: { title: 'T' }, chapters: [{ title: '', content: { html } }] })
    expect(inside(openBook(bytes), 'text/chapter-1.xhtml')).toBe(made)
  })

  it('an id that the page has already gets another name, and links of the new content follow it', () => {
    const book = open({ 'a.xhtml': '<h1 id="a">A</h1><p id="n">a1</p><p><a href="#n">old</a></p><h1 id="b">B</h1>' }, LIST)
    const draft = editBook(book)
    draft.addChapter({ title: 'X', id: 'a', content: { html: '<p id="n">x</p><p><a href="#n">new</a> <a href="#a">top</a></p>' } }, { before: book.chapters[1] })
    const { book: now } = write(draft)
    const ids = [...now.epub.source('a.xhtml')!.matchAll(/\sid="([^"]*)"/g)].map(([, id]) => id)
    expect(new Set(ids).size).toBe(ids.length)
    expect([link(now, 'old'), link(now, 'new'), link(now, 'top').startsWith('X')]).toEqual(['a1', 'x', true])
    expect(() => draft.addChapter({ title: 'Y', id: 'a', content: { text: '' } })).toThrow('two chapters have the id a')
  })

  it('ids keep apart when two pages become one, also odd ones', () => {
    const book = open({ 'a.xhtml': '<h1 id="a">A</h1><p id="n">1</p><p id="x&amp;y">2</p><h1 id="z">Z</h1>', 'b.xhtml': '<h1 id="b">B</h1><p id="n">3</p><p id="n-2">4</p><p id="x&amp;y">5</p><p><a href="#n">l3</a> <a href="#n-2">l4</a> <a href="#x&amp;y">l5</a> <a href="a.xhtml#x%26y">l2</a></p>' }, [['A', 'a.xhtml'], ['Z', 'a.xhtml#z'], ['B', 'b.xhtml']])
    const draft = editBook(book)
    draft.moveChapter(book.chapters[2], { before: book.chapters[1] })
    const { book: now } = write(draft)
    expect(['l2', 'l3', 'l4', 'l5'].map((name) => link(now, name))).toEqual(['2', '3', '4', '5'])
  })

  it('a link to a whole page follows what the page began with', () => {
    const pages = { ...TWO, 'c.xhtml': '<h1>C</h1><p><a href="a.xhtml">page</a> <a href="a.xhtml#b">b</a></p>' }
    const changes: ((draft: Draft, a: Chapter, b: Chapter, c: Chapter) => void)[] = [
      (draft, a, b) => draft.moveChapter(b, { before: a }),
      (draft, a, b) => draft.moveChapter(a, { after: b }),
      (draft, a) => draft.addChapter({ title: 'X', content: { text: 'x' } }, { before: a }),
      (draft, a, _, c) => draft.moveChapter(a, { after: c }),
    ]
    for (const change of changes) {
      for (const list of [LIST, [['A', 'a.xhtml'], LIST[1]] as Entry[]]) {
        const book = open(pages, [...list, ['C', 'c.xhtml']])
        const [a, b, c] = book.chapters
        const draft = editBook(book)
        change(draft, a, b, c)
        const { book: now, problems } = write(draft)
        expect([link(now, 'page').slice(0, 1), link(now, 'b').slice(0, 1), problems]).toEqual(['A', 'B', []])
        expect(words(now, 'A')).toBe('A a1')
      }
    }
  })

  it('links to what is outside the reading order stay when something else moves', () => {
    const book = open({ 'a.xhtml': '<p><a href="n.xhtml#n">note</a></p>' }, [['A', 'a.xhtml']], { resources: [{ href: 'n.xhtml', bytes: new TextEncoder().encode(page('<p id="n">N</p>')), mediaType: 'application/xhtml+xml' }] })
    const draft = editBook(book)
    draft.setInnerHtml(leaf(book, 'N') as TextBlock, 'M')
    draft.renameChapter(book.chapters[0], 'New')
    const { book: now, problems } = write(draft)
    expect([link(now, 'note'), problems]).toEqual(['M', []])
  })

  it('a link to an id with letters of its own, or of a list that goes, still leads somewhere', () => {
    const book = open({ 'a.xhtml': '<p id="é">e</p><ul id="u"><li id="i">x</li></ul><p>z <a href="#%C3%A9">l1</a> <a href="#u">l2</a></p>' }, [['A', 'a.xhtml']])
    const draft = editBook(book)
    draft.replace(leaf(book, 'e'), { text: 'new' })
    draft.remove(book.blocks(book.span)[1])
    const { book: now } = write(draft)
    expect(link(now, 'l1')).toBe('new')
    expect(link(now, 'l2')).not.toBe('')
    expect(now.check()).toEqual([])
  })

  it('a book that does not say its language gets one, and its Latin words stay Latin', () => {
    const book = open({ 'a.xhtml': page('<p>a <i lang="la">b</i></p>').replace('<html ', '<html lang="und" ') }, [['A', 'a.xhtml']], { metadata: { title: 'T' } })
    const draft = editBook(book)
    draft.setLanguage('en')
    const source = write(draft).book.epub.source('a.xhtml')
    expect(source).toMatch(/<html[^>]* lang="en"/)
    expect(source).toContain('<i lang="la">')
  })

  it('a book without a contents list has its chapters at the headings, and is written with a list', () => {
    const opf = '<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="p" href="p.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="p"/></spine></package>'
    const book = openBook(makeZip({ 'META-INF/container.xml': CONTAINER_XML, 'OEBPS/content.opf': opf, 'OEBPS/p.xhtml': page('<p>1</p><h1>One</h1><p>a</p><h1>Two</h1><p>b</p><h2>Part</h2><p>c</p>') }))
    const shape = (one: Book) => one.chapters.map(({ title, own }) => `${title}: ${one.text(own).replace(/\s+/g, ' ')}`)
    const wanted = ['One: 1 One a', 'Two: Two b', 'Part: Part c']
    expect(shape(book)).toEqual(wanted)
    expect(shape(write(editBook(book)).book)).toEqual(wanted)
  })

  it('a link that is put in and leads nowhere is told, and so is a video that a new version cannot have', () => {
    const book = open({ 'a.xhtml': '<p>a</p><video src="v.mp4"></video>' }, [['A', 'a.xhtml']])
    const draft = editBook(book)
    draft.setInnerHtml(leaf(book, 'a') as TextBlock, '<a href="#nope">b</a>')
    expect(write(draft).problems).toContainEqual(expect.objectContaining({ severity: 'info', href: '#nope' }))
    expect(write(editBook(book, { version: '2' })).problems).toContainEqual(expect.objectContaining({ code: 'cannot_show', severity: 'lost' }))
  })
})
