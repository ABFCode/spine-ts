// One file of the book as an app gets it: a tree of blocks, and its leaf blocks
// in order, each with its place. Made from the flat blocks of the parser and the
// lists, items, and quotations that it noted for each.
import { cellParts } from '../chunk'
import type { BlockPlace, Container } from '../trace'
import type { Block as FlatBlock, Inline as FlatInline, PageInfo, Table as FlatTable } from '../types'
import { languageTag } from './metadata'
import { placeOf, sortable, type Place } from './place'
import type { Block, BlockBase, Figure, Heading, ImageInline, Inline, LeafBlock, ListItem, Missing, Paragraph, Problem, Rule, Table, TableCell, TableRow, TextBlock } from './types'

/** A leaf block, and what a plain text has to know about where it stands. */
export interface Leaf {
  block: LeafBlock
  /** An empty cell has a place, but is no block. */
  isEmptyCell?: boolean
  isCaption?: boolean
  /** The rows it stands in, from the outside in, each with its table. */
  rows: readonly { table: object; row: object }[]
  /** The items it is the first block of, and how deep they are. */
  item?: { depth: number; isOrdered: boolean; number?: number }
}

export interface Content {
  blocks: readonly Block[]
  leaves: readonly Leaf[]
  /** Of each flat block, the number of its first leaf. */
  leafOf: readonly number[]
  /** Of each table cell, in the order they begin, the number of its first leaf. */
  cells: readonly number[]
  /** The flat blocks that something can be asked of: by id, or what the book says that they are. */
  marks: readonly Mark[]
}

export interface Mark {
  leaf: number
  ids: readonly string[]
  type?: string | undefined
}

export interface Page {
  blocks: readonly FlatBlock[]
  /** One for each block; none for a page that is a picture. */
  places: readonly BlockPlace[] | undefined
  info: PageInfo
}

/** Lists in lists beyond this are read as one: whoever shows them needs no endless stack. */
const MAX_DEPTH = 100
const NOTES = /(?:^|\s)(?:foot|end|rear)?notes?(?:\s|$)/i

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** Addresses that may stand in a page. All else, such as a script, is no link. */
const WEB = /^(?:https?|mailto|tel|sms|ftps?|news|irc|geo):/i
const SCHEME = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i
/** What browsers leave out of an address before they look at it. */
const HIDDEN = /[\u0000-\u0020\u007f]/g

/** Of words with a language of their own; the parser notes it for this API alone. */
type WithLanguage = FlatInline & { lang?: string }

function addLink(to: Mutable<Inline>, href: string): void {
  const seen = href.replace(HIDDEN, '')
  if (WEB.test(seen)) to.href = href.trim()
  else if (seen.startsWith('//')) to.href = `https:${href.trim()}`
  else {
    if (!SCHEME.test(seen)) to.href = href
    return
  }
  to.isWebLink = true
}

/** Most are the same in both forms. */
const isPlain = (flat: FlatInline): boolean => flat.kind === 'text' && !flat.emph && !flat.strong && !flat.code && !flat.sub && !flat.sup && !flat.epubType && !(flat as WithLanguage).lang

// This runs for every piece of text of a book: members are added only where they are
// there, since an object that loses some again is slow from then on.
function inlineOf(flat: FlatInline): Inline {
  if (isPlain(flat)) return flat as Inline
  const inline: Mutable<Inline> = flat.kind === 'image' ? { kind: 'image', src: flat.src ?? '', alt: flat.alt ?? '' } : { kind: 'text', text: flat.text ?? '' }
  if (flat.href) addLink(inline, flat.href)
  if (flat.epubType && /(?:^|\s)noteref(?:\s|$)/i.test(flat.epubType)) inline.isNoteLink = true
  if (flat.emph) inline.em = true
  if (flat.strong) inline.strong = true
  if (flat.code) inline.code = true
  if (flat.sub) inline.sub = true
  if (flat.sup) inline.sup = true
  const { lang } = flat as WithLanguage
  const language = lang && tagOf(lang)
  if (language) inline.language = language
  return inline
}

/** An empty link shows nothing. */
function inlinesOf(flat: readonly FlatInline[] = []): readonly Inline[] {
  let same = 0
  while (same < flat.length && flat[same].text && isPlain(flat[same])) same++
  if (same === flat.length) return flat as readonly Inline[]
  const inlines = flat.slice(0, same) as Inline[]
  for (let i = same; i < flat.length; i++) if (flat[i].kind === 'image' || flat[i].text) inlines.push(inlineOf(flat[i]))
  return inlines
}

function lettersIn(inlines: readonly Inline[]): number {
  let letters = 0
  for (const inline of inlines) if (inline.kind === 'text') letters += inline.text.length
  return letters
}

/** Text beside a table in a cell: the line breaks that part the two are not of the text. */
function withoutBreaks(inlines: readonly FlatInline[]): readonly FlatInline[] {
  const isBreak = (inline: FlatInline | undefined) => inline?.kind === 'text' && inline.text === '\n'
  let [from, to] = [0, inlines.length]
  while (from < to && isBreak(inlines[from])) from++
  while (to > from && isBreak(inlines[to - 1])) to--
  return inlines.slice(from, to)
}

/** Most are right already. */
const tagOf = (language: string): string => (/^[a-z]{2}(?:-[A-Z]{2})?$/.test(language) ? language : languageTag(language))

/** What a block has besides its content. */
type Base = Mutable<Pick<BlockBase, 'ids' | 'isNote' | 'language' | 'dir' | 'className' | 'style'>>

const isDirection = (dir: string | undefined): dir is 'ltr' | 'rtl' | 'auto' => dir === 'ltr' || dir === 'rtl' || dir === 'auto'

class ContentBuilder {
  private readonly leaves: Leaf[] = []
  private readonly leafOf: number[] = []
  private readonly cells: number[] = []
  private readonly marks: Mark[] = []
  /** Lists, items, and quotations that are open, from the outside in, and where their blocks go. */
  private open: { container: Container; into: Block[]; items?: ListItem[]; node: Mutable<Block | ListItem>; lang: string | undefined; dir: string | undefined }[] = []
  private readonly top: Block[] = []
  private rows: Leaf['rows'] = []
  /** The item whose first block comes next. */
  private item: Leaf['item']

  private readonly bookLanguage: string
  /** What all places of this file begin with. */
  private readonly before: string
  /** The language that a block without one of its own has, if that is not the language of the book. */
  private readonly pageLanguage: string | undefined

  constructor(private readonly document: number, private readonly page: Page, bookLanguage: string) {
    this.bookLanguage = bookLanguage.toLowerCase()
    this.before = placeOf(document, 0).slice(0, -5)
    const language = page.info.language === undefined ? undefined : tagOf(page.info.language)
    this.pageLanguage = language?.toLowerCase() === this.bookLanguage ? undefined : language
  }

  build(): Content {
    this.page.blocks.forEach((flat, i) => {
      this.leafOf.push(this.leaves.length)
      if (flat.epubType || (flat.anchors && flat.anchors.length > 0)) this.marks.push({ leaf: this.leaves.length, ids: flat.anchors ?? [], type: flat.epubType })
      const place = this.page.places?.[i]
      const into = this.enter(place?.parent)
      into.push(this.blockOf(flat, place))
    })
    this.leave(0)
    return { blocks: this.top, leaves: this.leaves, leafOf: this.leafOf, cells: this.cells, marks: this.marks }
  }

  /** Opens the lists, items, and quotations of the next block, and gives where it goes. */
  private enter(parent: Container | undefined): Block[] {
    const chain: Container[] = []
    for (let at = parent && this.shownOf(parent); at; at = at.parent) chain.push(at)
    chain.reverse()
    let shared = 0
    while (shared < chain.length && this.open[shared]?.container === chain[shared]) shared++
    this.leave(shared)
    for (const container of chain.slice(shared)) this.enterOne(container)
    const last = this.open.at(-1)
    // `<ul><p>`: an item that says nothing of itself
    if (last?.items) this.enterOne({ kind: 'item', start: -1, end: -1, attrs: {}, parent: last.container })
    return this.open.at(-1)?.into ?? this.top
  }

  private readonly depths = new Map<Container, { depth: number; shown: Container }>()
  /** The container itself, or the one around it that is no deeper than the limit. Each is looked at once, however many stand in each other. */
  private shownOf(container: Container): Container {
    const inner: Container[] = []
    let at: Container | undefined = container
    while (at && !this.depths.has(at)) {
      inner.push(at)
      at = at.parent
    }
    let around = at && this.depths.get(at)
    for (const one of inner.reverse()) {
      const depth: number = (around?.depth ?? 0) + 1
      around = { depth, shown: around && depth > MAX_DEPTH ? around.shown : one }
      this.depths.set(one, around)
    }
    return around!.shown
  }

  private enterOne(container: Container): void {
    const { kind, attrs, isOrdered = false, number } = container
    const start = placeOf(this.document, this.leaves.length)
    const around = this.open.at(-1)
    // language and direction hold for all that stands in it
    const [lang, dir] = [attrs['xml:lang'] ?? attrs['lang'] ?? around?.lang, attrs['dir'] ?? around?.dir]
    const own = this.baseOf({ class: attrs['class'], style: attrs['style'], lang, dir })
    const into: Block[] = []
    if (kind === 'quote') {
      if (around?.items) this.enterOne({ kind: 'item', start: -1, end: -1, attrs: {}, parent: around.container })
      const node = { kind: 'quote' as const, start, end: start, ...own, blocks: into }
      ;(this.open.at(-1)?.into ?? this.top).push(node)
      this.open.push({ container, into, node, lang, dir })
      return
    }
    if (kind === 'list') {
      // `<ul><ul>`: what stands there belongs to an item
      if (around?.items) this.enterOne({ kind: 'item', start: -1, end: -1, attrs: {}, parent: around.container })
      const items: ListItem[] = []
      const node = { kind: 'list' as const, start, end: start, ...own, isOrdered, items }
      ;(this.open.at(-1)?.into ?? this.top).push(node)
      this.open.push({ container, into, items, node, lang, dir })
      return
    }
    // an item without a list is a list of its own
    if (!around?.items) this.enterOne({ kind: 'list', start: -1, end: -1, attrs: {}, parent: around?.container })
    const list = this.open.at(-1)!
    const isNumbered = (list.node as { isOrdered?: boolean }).isOrdered === true
    const node = { start, end: start, ...own, ...(isNumbered && number !== undefined && { number }), ...(container.start === -1 && { isImplied: true }), blocks: into }
    list.items!.push(node)
    this.open.push({ container, into, node, lang, dir })
    this.item = { depth: this.open.filter(({ items }) => items).length, isOrdered: isNumbered, number }
  }

  private leave(depth: number): void {
    const end = this.leaves.at(-1)?.block.end
    while (this.open.length > depth) {
      const { node } = this.open.pop()!
      if (end) node.end = end
      const inside = 'items' in node ? node.items : 'blocks' in node ? node.blocks : []
      if (inside.length > 0 && inside.every(({ isNote }) => isNote)) node.isNote = true
    }
  }

  private baseOf(attrs: FlatBlock['attrs']): Base {
    return this.dress({}, attrs)
  }

  private dress<T extends Base>(to: T, attrs: FlatBlock['attrs']): T {
    const language = attrs?.lang === undefined ? this.pageLanguage : tagOf(attrs.lang)
    const dir = attrs?.dir ?? this.page.info.dir
    if (language && language.toLowerCase() !== this.bookLanguage) to.language = language
    if (isDirection(dir)) to.dir = dir
    if (attrs?.class) to.className = attrs.class
    if (attrs?.style) to.style = attrs.style
    return to
  }

  /** Notes the next leaf, which has its place already. */
  private add<T extends LeafBlock>(block: T, isEmptyCell = false): T {
    const entry: Leaf = { block, rows: this.rows }
    if (this.item) entry.item = this.item
    if (isEmptyCell) entry.isEmptyCell = true
    this.leaves.push(entry)
    this.item = undefined
    return block
  }

  /** What the places in the next leaf begin with. */
  private get at(): string {
    return `${this.before}${sortable(this.leaves.length)}-`
  }

  /** A block without letters is not nothing: a span over it gives it. */
  private endOf(at: string, inlines: readonly Inline[]): Place {
    return (at + sortable(Math.max(1, lettersIn(inlines)))) as Place
  }

  /** The paragraph of a caption or cell. */
  private inner(inlines: readonly Inline[], { isNote, language, dir }: Base, isEmptyCell = false): Paragraph {
    const { at } = this
    const block: Mutable<Paragraph> = { kind: 'paragraph', start: `${at}10` as Place, end: this.endOf(at, inlines), inlines }
    if (isNote) block.isNote = isNote
    if (language) block.language = language
    if (dir) block.dir = dir
    return this.add(block, isEmptyCell)
  }

  private blockOf(flat: FlatBlock, place: BlockPlace | undefined): Block {
    let { attrs } = flat
    // the parser gives the first text of an item what `<li>` has; here the item has it
    const item = place?.parent?.kind === 'item' && flat.kind === 'list_item' ? place.parent.attrs : undefined
    const own = place?.attrs
    if (own) attrs = { class: own['class'], style: own['style'], lang: own['xml:lang'] ?? own['lang'] ?? attrs?.lang, dir: own['dir'] ?? attrs?.dir }
    else if (item && attrs && attrs.class === item['class'] && attrs.style === item['style']) attrs = { lang: attrs.lang, dir: attrs.dir }
    if (flat.table) return this.tableOf(flat.table, this.more(this.baseOf(attrs), flat), inlinesOf(flat.inlines))
    const { at } = this
    const start = `${at}10` as Place
    if (flat.figure) {
      const caption = inlinesOf(flat.figure.caption)
      const base = this.more(this.baseOf(attrs), flat)
      const figure = this.add<Mutable<Figure>>({ kind: 'figure', start, end: this.endOf(at, []), ...base, images: flat.figure.images.map(inlineOf) as ImageInline[] })
      if (caption.length > 0) {
        figure.caption = this.inner(caption, base)
        this.leaves[this.leaves.length - 1].isCaption = true
        figure.end = figure.caption.end
      }
      return figure
    }
    if (flat.kind === 'hr') return this.add<Rule>(this.more(this.dress<Mutable<Rule>>({ kind: 'rule', start, end: this.endOf(at, []) }, attrs), flat))
    const inlines = inlinesOf(flat.inlines)
    const end = this.endOf(at, inlines)
    const block: Mutable<TextBlock> =
      flat.kind === 'heading' ? { kind: 'heading', start, end, level: Math.min(6, Math.max(1, flat.level ?? 1)) as Heading['level'], inlines } : { kind: flat.kind === 'pre' ? 'pre' : 'paragraph', start, end, inlines }
    return this.add<TextBlock>(this.more(this.dress(block, attrs), flat))
  }

  private more<T extends Base>(to: T, { anchors, epubType }: FlatBlock): T {
    if (anchors && anchors.length > 0) to.ids = anchors
    if (epubType && NOTES.test(epubType)) to.isNote = true
    return to
  }

  private tableOf(flat: FlatTable, base: Base, title: readonly Inline[]): Table {
    const first = this.leaves.length
    // what a table in a cell takes over from the one around it
    const { isNote, language, dir } = base
    const inherited: Base = { ...(isNote && { isNote }), ...(language && { language }), ...(dir && { dir }) }
    const table = {}
    const around = this.rows
    const caption = title.length > 0 ? this.inner(title, base) : undefined
    if (caption) this.leaves[this.leaves.length - 1].isCaption = true
    const rows = flat.rows.map((row): TableRow => {
      this.rows = [...around, { table, row }]
      const cells = row.cells.map((cell): TableCell => {
        this.cells.push(this.leaves.length)
        const start = placeOf(this.document, this.leaves.length)
        const blocks = cellParts(cell).flatMap((part, _, parts) => {
          if (!Array.isArray(part)) return this.tableOf(part, inherited, [])
          const inlines = inlinesOf(parts.length > 1 ? withoutBreaks(part) : part)
          return inlines.length > 0 ? this.inner(inlines, base) : []
        })
        // for the plain text, which has to know that a cell is here
        if (blocks.length === 0) this.inner([], {}, true)
        return { start, end: this.leaves.at(-1)!.block.end, ...inherited, blocks, ...(cell.header && { isHeader: true }), ...(cell.colspan && { colspan: cell.colspan }), ...(cell.rowspan && { rowspan: cell.rowspan }) }
      })
      return { cells }
    })
    this.rows = around
    // a table without a cell still has a place
    if (this.leaves.length === first) this.inner([], {}, true)
    return { ...base, kind: 'table', start: this.leaves[first].block.start, end: this.leaves.at(-1)!.block.end, ...(caption && { caption }), rows }
  }
}

export const contentOf = (document: number, page: Page, bookLanguage: string): Content => new ContentBuilder(document, page, bookLanguage).build()

/** A page that cannot be read: one block that says so. */
export function missingContent(document: number, problem: Omit<Problem, 'at'>): Content {
  const start = placeOf(document, 0)
  const block: Missing = { kind: 'missing', start, end: placeOf(document, 0, 1), problem: { ...problem, at: start } }
  return { blocks: [block], leaves: [{ block, rows: [] }], leafOf: [], cells: [], marks: [] }
}
