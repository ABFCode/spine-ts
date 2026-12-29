// In which lists, items, and quotations the blocks of a page are, and on request
// where they stand in its source. The block parser says when a block begins and ends.
import type { TableCell } from './types'

export interface SourceRange {
  start: number
  end: number
}

/** A list, an item, or a quotation around blocks. */
export interface Container extends SourceRange {
  kind: 'list' | 'item' | 'quote'
  parent?: Container
  isOrdered?: boolean
  /** Of an item: what it shows in an ordered list. */
  number?: number
  attrs: Record<string, string>
  /** An end tag stood in the wrong place, and this goes on what began before it. */
  continues?: true
}

/** The source of one block, with its tags, or what it has of an element it shares with others. */
export interface BlockPlace extends SourceRange {
  /** What stands inside the element, if one element is this block and no other. */
  inner?: SourceRange
  /** What stands inside the caption of a table or figure, if it has one and no more. */
  caption?: SourceRange
  parent?: Container
  /** Of `<li><p>`, those of the `<p>`: the block has those of the item. */
  attrs?: Record<string, string>
}

export interface Trace {
  /** What the offsets count in: the page with line ends as `\n`, and as the parser had to read it. */
  source: string
  /** One for each block. */
  places: BlockPlace[]
  cells: Map<TableCell, SourceRange>
}

/** An end tag further down than this closes nothing, or a page of stray ones takes for ever. */
const MAX_LOOK = 50
/** Of markup: a non-breaking or a wide space is text. */
const SPACE = /[ \t\n\f\r]/
/** Elements that are a block. */
const OWN = /^(?:p|h[1-6]|pre|table|figure|figcaption)$/
/** Elements around blocks, and no element at all. */
const AROUND = /^(?:|li|ul|ol|blockquote)$/

const NOWHERE: BlockPlace = { start: 0, end: 0 }

/** Which lists, items, and quotations each block stands in, and no more: enough to read a book, and quick. */
export class Outline {
  readonly places: BlockPlace[] = []
  readonly cells = new Map<TableCell, SourceRange>()
  /** Of the tag or text that the tokenizer reads. */
  from = 0
  to = 0
  /** Of the last start tag. */
  attrs: Record<string, string> = {}
  protected isEnd = false
  /** Where the source ends. */
  protected last = 0
  protected containers: Container[] = []
  private parent: Container | undefined
  private own: Record<string, string> | undefined
  private shared: BlockPlace = NOWHERE

  setBorder(): void {}
  startCaption(): void {}
  endCaption(): void {}
  startCell(_cell: TableCell): void {}
  endCell(_cell: TableCell | null | undefined): void {}
  finish(): void {}
  drop(): void {}

  /** The parser begins a block at this tag or text. */
  begin(): void {
    this.parent = this.containers.length === 0 ? undefined : this.containers[this.containers.length - 1]
    this.own = undefined
  }

  /** `<li><p>`: the open block, still empty, is this element. */
  narrow(): void {
    this.own = this.attrs
  }

  /** The block is done, with this token or before it. */
  close(_atEnd?: boolean): void {
    const { parent, own } = this
    // neighbours often stand in the same
    if (own || parent !== this.shared.parent) this.shared = parent || own ? { start: 0, end: 0, ...(parent && { parent }), ...(own && { attrs: own }) } : NOWHERE
    this.places.push(this.shared)
    if (own) this.shared = NOWHERE
  }

  /** A block that is one tag. */
  single(): void {
    this.begin()
    this.close()
  }

  enter(kind: Container['kind'], attrs: Record<string, string>, more?: Pick<Container, 'isOrdered' | 'number'>): Container {
    if (kind === 'item') this.leave('item')
    const parent = this.containers.at(-1)
    const container: Container = { kind, start: this.from, end: this.last, attrs, ...(parent && { parent }), ...more }
    this.containers.push(container)
    return container
  }

  leave(kind: Container['kind']): void {
    const all = this.containers
    let at = all.length - 1
    for (const last = Math.max(0, all.length - MAX_LOOK); at >= last; at--) {
      if (all[at].kind === kind) break
      if (kind === 'item' && all[at].kind === 'list') return // of the list around it
    }
    if (at < Math.max(0, all.length - MAX_LOOK)) return
    const isOwn = this.isEnd
    const over = all.splice(at)
    for (const container of over) container.end = this.from
    if (isOwn) over[0].end = this.to
    // What the end tag does not belong to goes on: the parser counts it as open too.
    for (const container of over.slice(1)) {
      if (kind !== 'quote' && container.kind !== 'quote') continue
      const parent = all.at(-1)
      const { parent: _, ...rest } = container
      all.push({ ...rest, start: this.to, end: this.last, continues: true, ...(parent && { parent }) })
    }
  }
}

/** The same, and where each block stands in the source. */
export class Tracer extends Outline {
  private tag = ''
  /** Where the last tag that bounds blocks ends, and which it is if it is a start tag. */
  private border = { from: 0, to: 0, tag: '' }
  private open: { start: number; inner: number; tag: string; parent?: Container; caption?: SourceRange; hasMore?: boolean; attrs?: Record<string, string> } | undefined
  /** Where the body ends. */
  private limit: number | undefined

  constructor(private readonly source: string) {
    super()
    this.last = source.length
  }

  /** Before each event of the parser. `tag` is '' for text; `isVoid`: a tag that ends itself has no end tag to stand anywhere. */
  token(tag: string, isEnd: boolean, isVoid = false): void {
    if (isVoid) this.from = this.to
    const { from, to } = this
    this.tag = tag
    this.isEnd = isEnd
    if (isEnd && (tag === 'body' || tag === 'html')) this.limit ??= from
    else if (tag === 'body' || (tag === '' && this.limit !== undefined && this.source.slice(from, to).trim() !== '')) {
      if (tag === 'body') this.border = { from, to, tag: '' }
      this.limit = undefined // more follows
    }
  }

  /** After all that the parser does with a tag that bounds blocks. */
  override setBorder(): void {
    this.border = { from: this.from, to: this.to, tag: this.isEnd ? '' : this.tag }
  }

  /** The parser begins a block at this tag or text. */
  override begin(): void {
    const parent = this.containers.at(-1)
    if (!this.isEnd && OWN.test(this.tag)) {
      this.open = { start: this.from, inner: this.to, tag: this.tag, parent }
      return
    }
    // `<li>` is the item, not its first paragraph
    if (!this.isEnd && this.tag === 'li') {
      this.open = { start: this.to, inner: this.to, tag: '', parent }
      return
    }
    // Text without an element of its own, or the first in a `<div>`.
    const { from, to, tag } = this.border
    this.open = AROUND.test(tag) ? { start: to, inner: to, tag: '', parent } : { start: from, inner: to, tag, parent }
  }

  /** `<li><p>`: the open block, still empty, is this element. */
  override narrow(): void {
    if (this.open) Object.assign(this.open, { start: this.from, inner: this.to, tag: this.tag, attrs: this.attrs })
  }

  override drop(): void {
    this.open = undefined
  }

  /** The block is done, with this token or before it. */
  override close(atEnd = false): void {
    const { open } = this
    this.open = undefined
    if (!open) return
    // the next text is not part of it, also when the tag is none that bounds blocks
    this.border = { from: this.from, to: this.tag === '' ? this.from : this.to, tag: '' }
    const end = atEnd ? Math.max(open.inner, this.limit ?? this.source.length) : this.from
    const place: BlockPlace =
      !atEnd && open.tag !== '' && this.isEnd && this.tag === open.tag
        ? { start: open.start, end: this.to, inner: { start: open.inner, end: this.from } }
        : this.trimmed(open.inner, end)
    if (open.caption && !open.hasMore) {
      const { start, end } = open.caption
      const all = place.inner ?? place
      const within = (at: number): number => Math.min(Math.max(at, all.start), all.end)
      place.caption = { start: within(start), end: within(end === -1 ? all.end : end) }
    }
    if (open.parent) place.parent = open.parent
    if (open.attrs) place.attrs = open.attrs
    this.places.push(place)
  }

  /** A block that is one tag. */
  override single(): void {
    const parent = this.containers.at(-1)
    this.places.push({ start: this.from, end: this.to, ...(parent && { parent }) })
  }

  private trimmed(start: number, end: number): SourceRange {
    while (start < end && SPACE.test(this.source[start])) start++
    while (end > start && SPACE.test(this.source[end - 1])) end--
    return { start, end }
  }

  override startCaption(): void {
    if (!this.open) return
    this.open.hasMore = this.open.caption !== undefined
    this.open.caption ??= { start: this.to, end: -1 }
  }

  /** Also when a cell or the table shows that it is over. */
  override endCaption(): void {
    const caption = this.open?.caption
    if (caption && caption.end === -1) caption.end = Math.max(caption.start, this.from)
  }

  override startCell(cell: TableCell): void {
    this.cells.set(cell, { start: this.to, end: -1 })
  }

  override endCell(cell: TableCell | null | undefined): void {
    const range = cell && this.cells.get(cell)
    if (range && range.end === -1) range.end = Math.max(range.start, this.from)
  }

  /** What is still open ends with the page. */
  override finish(): void {
    const end = this.limit ?? this.source.length
    for (const container of this.containers) container.end = Math.max(container.start, end)
    for (const range of this.cells.values()) if (range.end === -1) range.end = Math.max(range.start, end)
  }
}
