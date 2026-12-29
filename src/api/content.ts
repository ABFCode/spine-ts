// One file of the book as the new API gives it: a tree of blocks, and its leaf blocks
// in order, each with its place. Made from the flat blocks of the parser and the
// lists, items, and quotations that it noted for each.
import { cellParts } from '../chunk'
import type { BlockPlace, Container } from '../trace'
import type { Block as FlatBlock, Inline as FlatInline, PageInfo, Table as FlatTable } from '../types'
import { lettersOf, placeOf, sortable, type Place } from './place'
import type { Block, BlockBase, Figure, Heading, ImageInline, Inline, LeafBlock, ListItem, Missing, Paragraph, Preformatted, Problem, Table, TableCell, TableRow, TextBlock } from './types'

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

// This runs for every piece of text of a book: members are added only where they are
// there, since an object that loses some again is slow from then on.
function inlineOf(flat: FlatInline): Inline {
  if (flat.kind === 'text' && !flat.emph && !flat.strong && !flat.code && !flat.sub && !flat.sup && !flat.epubType && !(flat as WithLanguage).lang) return flat as Inline // most are the same in both
  const inline: Mutable<Inline> = flat.kind === 'image' ? { kind: 'image', src: flat.src ?? '', alt: flat.alt ?? '' } : { kind: 'text', text: flat.text ?? '' }
  if (flat.href) addLink(inline, flat.href)
  if (flat.epubType && /(?:^|\s)noteref(?:\s|$)/i.test(flat.epubType)) inline.isNoteLink = true
  if (flat.emph) inline.em = true
  if (flat.strong) inline.strong = true
  if (flat.code) inline.code = true
  if (flat.sub) inline.sub = true
  if (flat.sup) inline.sup = true
  const { lang } = flat as WithLanguage
  if (lang) inline.language = lang
  return inline
}

/** An empty link shows nothing. */
function inlinesOf(flat: readonly FlatInline[] | undefined): Inline[] {
  const inlines: Inline[] = []
  for (const inline of flat ?? []) if (inline.kind === 'image' || inline.text) inlines.push(inlineOf(inline))
  return inlines
}

/** Text beside a table in a cell: the line breaks that part the two are not of the text. */
function withoutBreaks(inlines: readonly FlatInline[]): readonly FlatInline[] {
  const isBreak = (inline: FlatInline | undefined) => inline?.kind === 'text' && inline.text === '\n'
  let [from, to] = [0, inlines.length]
  while (from < to && isBreak(inlines[from])) from++
  while (to > from && isBreak(inlines[to - 1])) to--
  return inlines.slice(from, to)
}

/** What a block has besides its content. */
type Base = Mutable<Pick<BlockBase, 'ids' | 'isNote' | 'language' | 'dir' | 'className' | 'style'>>

const isDirection = (dir: string | undefined): dir is 'ltr' | 'rtl' | 'auto' => dir === 'ltr' || dir === 'rtl' || dir === 'auto'

class ContentBuilder {
  private readonly leaves: Leaf[] = []
  private readonly leafOf: number[] = []
  private readonly cells: number[] = []
  /** Lists, items, and quotations that are open, from the outside in, and where their blocks go. */
  private open: { container: Container; into: Block[]; items?: ListItem[]; node: Mutable<Block | ListItem> }[] = []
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
    const { language } = page.info
    this.pageLanguage = language?.toLowerCase() === this.bookLanguage ? undefined : language
  }

  build(): Content {
    this.page.blocks.forEach((flat, i) => {
      this.leafOf.push(this.leaves.length)
      const place = this.page.places?.[i]
      const into = this.enter(place?.parent)
      into.push(this.blockOf(flat, place))
    })
    this.leave(0)
    return { blocks: this.top, leaves: this.leaves, leafOf: this.leafOf, cells: this.cells }
  }

  /** Opens the lists, items, and quotations of the next block, and gives where it goes. */
  private enter(parent: Container | undefined): Block[] {
    const chain: Container[] = []
    for (let at = parent; at; at = at.parent) chain.push(at)
    chain.reverse()
    if (chain.length > MAX_DEPTH) chain.length = MAX_DEPTH
    let shared = 0
    while (shared < chain.length && this.open[shared]?.container === chain[shared]) shared++
    this.leave(shared)
    for (const container of chain.slice(shared)) this.enterOne(container)
    const last = this.open.at(-1)
    // `<ul><p>`: an item that says nothing of itself
    if (last?.items) this.enterOne({ kind: 'item', start: -1, end: -1, attrs: {}, parent: last.container })
    return this.open.at(-1)?.into ?? this.top
  }

  private enterOne(container: Container): void {
    const { kind, attrs, isOrdered = false, number } = container
    const start = placeOf(this.document, this.leaves.length)
    const own = this.baseOf({ class: attrs['class'], style: attrs['style'], lang: attrs['xml:lang'] ?? attrs['lang'], dir: attrs['dir'] })
    const around = this.open.at(-1)
    const into: Block[] = []
    if (kind === 'quote') {
      if (around?.items) this.enterOne({ kind: 'item', start: -1, end: -1, attrs: {}, parent: around.container })
      const node = { kind: 'quote' as const, start, end: start, ...own, blocks: into }
      ;(this.open.at(-1)?.into ?? this.top).push(node)
      this.open.push({ container, into, node })
      return
    }
    if (kind === 'list') {
      // `<ul><ul>`: what stands there belongs to an item
      if (around?.items) this.enterOne({ kind: 'item', start: -1, end: -1, attrs: {}, parent: around.container })
      const items: ListItem[] = []
      const node = { kind: 'list' as const, start, end: start, ...own, isOrdered, items }
      ;(this.open.at(-1)?.into ?? this.top).push(node)
      this.open.push({ container, into, items, node })
      return
    }
    // an item without a list is a list of its own
    if (!around?.items) this.enterOne({ kind: 'list', start: -1, end: -1, attrs: {}, parent: around?.container })
    const list = this.open.at(-1)!
    const isNumbered = (list.node as { isOrdered?: boolean }).isOrdered === true
    const node = { start, end: start, ...own, ...(isNumbered && number !== undefined && { number }), blocks: into }
    list.items!.push(node)
    this.open.push({ container, into, node })
    this.item = { depth: this.open.filter(({ items }) => items).length, isOrdered: isNumbered, number }
  }

  private leave(depth: number): void {
    const end = this.leaves.at(-1)?.block.end
    while (this.open.length > depth) {
      const { node } = this.open.pop()!
      if (end) node.end = end
    }
  }

  private baseOf(attrs: FlatBlock['attrs']): Base {
    const base: Base = {}
    const language = attrs?.lang ?? this.pageLanguage
    if (language && language.toLowerCase() !== this.bookLanguage) base.language = language
    const dir = attrs?.dir ?? this.page.info.dir
    if (isDirection(dir)) base.dir = dir
    if (attrs?.class) base.className = attrs.class
    if (attrs?.style) base.style = attrs.style
    return base
  }

  private add<T extends LeafBlock>(block: Omit<T, 'start' | 'end'>, letters: number, isEmptyCell = false): T {
    const leaf = this.leaves.length
    // a block without letters is not nothing: a span over it gives it
    const placed = block as unknown as Mutable<T>
    const before = `${this.before}${sortable(leaf)}-`
    placed.start = `${before}10` as Place
    placed.end = (before + sortable(Math.max(1, letters))) as Place
    const entry: Leaf = { block: block as unknown as T, rows: this.rows }
    if (this.item) entry.item = this.item
    if (isEmptyCell) entry.isEmptyCell = true
    this.leaves.push(entry)
    this.item = undefined
    return block as unknown as T
  }

  private addText<T extends TextBlock>(block: Omit<T, 'start' | 'end'>, isEmptyCell?: boolean): T {
    return this.add<T>(block, lettersOf(block as unknown as T).length, isEmptyCell)
  }

  private blockOf(flat: FlatBlock, place: BlockPlace | undefined): Block {
    const { attrs } = flat
    // the parser gives the first text of an item what `<li>` has; here the item has it
    const item = place?.parent?.kind === 'item' && flat.kind === 'list_item' ? place.parent.attrs : undefined
    const own = place?.attrs
    const isOfItem = item !== undefined && attrs?.class === item['class'] && attrs?.style === item['style']
    const base = this.baseOf(
      own ? { class: own['class'], style: own['style'], lang: own['xml:lang'] ?? own['lang'] ?? attrs?.lang, dir: own['dir'] ?? attrs?.dir } : isOfItem && attrs ? { lang: attrs.lang, dir: attrs.dir } : attrs,
    )
    if (flat.anchors?.length) base.ids = flat.anchors
    if (flat.epubType && NOTES.test(flat.epubType)) base.isNote = true
    if (flat.table) return this.tableOf(flat.table, base, inlinesOf(flat.inlines))
    if (flat.figure) {
      const caption = inlinesOf(flat.figure.caption)
      const figure = this.add<Mutable<Figure>>({ kind: 'figure', ...base, images: flat.figure.images.map(inlineOf) as ImageInline[] }, 0)
      if (caption.length > 0) {
        figure.caption = this.addText<Paragraph>({ kind: 'paragraph', ...this.textBase(base), inlines: caption })
        this.leaves[this.leaves.length - 1].isCaption = true
        figure.end = figure.caption.end
      }
      return figure
    }
    if (flat.kind === 'hr') return this.add({ kind: 'rule', ...base }, 0)
    const inlines = inlinesOf(flat.inlines)
    if (flat.kind === 'heading') return this.addText<Heading>({ kind: 'heading', ...base, level: Math.min(6, Math.max(1, flat.level ?? 1)) as Heading['level'], inlines })
    if (flat.kind === 'pre') return this.addText<Preformatted>({ kind: 'pre', ...base, inlines })
    return this.addText<Paragraph>({ kind: 'paragraph', ...base, inlines })
  }

  /** What a caption or a cell takes over from the block it is in. */
  private textBase({ isNote, language, dir }: Base): Base {
    return { ...(isNote && { isNote }), ...(language && { language }), ...(dir && { dir }) }
  }

  private tableOf(flat: FlatTable, base: Base, title: Inline[]): Table {
    const first = this.leaves.length
    const inner = this.textBase(base)
    const table = {}
    const around = this.rows
    const caption = title.length > 0 ? this.addText<Paragraph>({ kind: 'paragraph', ...inner, inlines: title }) : undefined
    if (caption) this.leaves[this.leaves.length - 1].isCaption = true
    const rows = flat.rows.map((row): TableRow => {
      this.rows = [...around, { table, row }]
      const cells = row.cells.map((cell): TableCell => {
        this.cells.push(this.leaves.length)
        const start = placeOf(this.document, this.leaves.length)
        const blocks = cellParts(cell).flatMap((part, _, parts) => {
          if (!Array.isArray(part)) return this.tableOf(part, inner, [])
          const inlines = inlinesOf(parts.length > 1 ? withoutBreaks(part) : part)
          return inlines.length > 0 ? this.addText<Paragraph>({ kind: 'paragraph', ...inner, inlines }) : []
        })
        // for the plain text, which has to know that a cell is here
        if (blocks.length === 0) this.addText<Paragraph>({ kind: 'paragraph', inlines: [] }, true)
        return { start, end: this.leaves.at(-1)!.block.end, blocks, ...(cell.header && { isHeader: true }), ...(cell.colspan && { colspan: cell.colspan }), ...(cell.rowspan && { rowspan: cell.rowspan }) }
      })
      return { cells }
    })
    this.rows = around
    // a table without a cell still has a place
    if (this.leaves.length === first) this.addText<Paragraph>({ kind: 'paragraph', inlines: [] }, true)
    return { ...base, kind: 'table', start: this.leaves[first].block.start, end: this.leaves.at(-1)!.block.end, ...(caption && { caption }), rows }
  }
}

export const contentOf = (document: number, page: Page, bookLanguage: string): Content => new ContentBuilder(document, page, bookLanguage).build()

/** A page that cannot be read: one block that says so. */
export function missingContent(document: number, problem: Omit<Problem, 'at'>): Content {
  const start = placeOf(document, 0)
  const block: Missing = { kind: 'missing', start, end: placeOf(document, 0, 1), problem: { ...problem, at: start } }
  return { blocks: [block], leaves: [{ block, rows: [] }], leafOf: [], cells: [] }
}
