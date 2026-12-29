// What stands in a span: the blocks of it as a tree, with those at its ends cut, and its text.
import { invalidArgument } from './errors'
import type { Leaf } from './content'
import { lettersOf, partsOf, type Place, type Span } from './place'
import type { Block, ImageInline, Inline, LeafBlock, List, ListItem, Table, TextBlock, TextOptions } from './types'

const isIn = ({ start, end }: Span, span: Span): boolean => start < span.end && end > span.start

export const hasLetters = (block: { readonly kind: string }): block is TextBlock => 'inlines' in block

/** The first index from which on `isBehind` holds. */
export function firstOf(length: number, isBehind: (index: number) => boolean): number {
  let [low, high] = [0, length]
  while (low < high) {
    const middle = (low + high) >> 1
    if (isBehind(middle)) high = middle
    else low = middle + 1
  }
  return low
}

/** Those of an ordered list that the span has a part of. */
function within<T extends Span>(list: readonly T[], span: Span): readonly T[] {
  const from = firstOf(list.length, (i) => list[i].end > span.start)
  const to = firstOf(list.length, (i) => list[i].start >= span.end)
  return from === 0 && to === list.length ? list : list.slice(from, to)
}

/** The offsets of a span in a leaf block that it has a part of. */
function offsetsIn(block: Span, span: Span, length: number): [from: number, to: number] {
  const first = partsOf(block.start).letter
  return [span.start <= block.start ? 0 : partsOf(span.start).letter - first, span.end >= block.end ? length : partsOf(span.end).letter - first]
}

function cutInlines(inlines: readonly Inline[], from: number, to: number, isToEnd: boolean): Inline[] {
  const cut: Inline[] = []
  let at = 0
  for (const inline of inlines) {
    if (inline.kind === 'image') {
      if (at >= from && (at < to || isToEnd)) cut.push(inline)
      continue
    }
    const text = inline.text.slice(Math.max(0, from - at), Math.max(0, to - at))
    if (text !== '') cut.push(text.length === inline.text.length ? inline : { ...inline, text })
    at += inline.text.length
  }
  return cut
}

export const later = (a: Place, b: Place): Place => (a > b ? a : b)
export const earlier = (a: Place, b: Place): Place => (a < b ? a : b)

export function cutLeaf<T extends LeafBlock>(block: T, span: Span): T {
  if ((block.start >= span.start && block.end <= span.end) || !hasLetters(block)) return block
  const { length } = lettersOf(block)
  if (length === 0) return block
  const [from, to] = offsetsIn(block, span, length)
  const ends = { start: later(block.start, span.start), end: earlier(block.end, span.end) }
  // an id is of the beginning
  const { ids, ...rest } = block
  return { ...rest, ...(from === 0 && ids && { ids }), ...ends, inlines: cutInlines(block.inlines, from, to, to === length) } as T
}

export const cutBlocks = (blocks: readonly Block[], span: Span): readonly Block[] => {
  if (span.start >= span.end) return []
  const inside = within(blocks, span)
  // only the first and the last can reach out of it
  return inside.length === 0 || (inside[0].start >= span.start && inside[inside.length - 1].end <= span.end) ? inside : inside.map((block) => cutBlock(block, span))
}

function cutBlock(block: Block, span: Span): Block {
  if (block.start >= span.start && block.end <= span.end) return block
  const ends = { start: later(block.start, span.start), end: earlier(block.end, span.end) }
  if (block.kind === 'quote') return { ...block, ...ends, blocks: cutBlocks(block.blocks, span) }
  if (block.kind === 'list') return { ...block, ...ends, items: within(block.items, span).map((item) => cutItem(item, span)) } satisfies List
  if (block.kind === 'table') return cutTable(block, span, ends)
  if (block.kind === 'figure') {
    const { caption, ...figure } = block
    if (!caption || !isIn(caption, span)) return { ...figure, start: ends.start, end: ends.end }
    return { ...figure, ...ends, images: span.start > block.start ? [] : figure.images, caption: cutLeaf(caption, span) }
  }
  return cutLeaf(block, span)
}

function cutItem(item: ListItem, span: Span): ListItem {
  if (item.start >= span.start && item.end <= span.end) return item
  return { ...item, start: later(item.start, span.start), end: earlier(item.end, span.end), blocks: cutBlocks(item.blocks, span) }
}

/** Its rows, each with all its cells, so that columns stay columns. */
function cutTable(table: Table, span: Span, ends: Span): Table {
  const { caption, ...rest } = table
  const rows = table.rows.filter(({ cells }) => cells.some((cell) => isIn(cell, span)))
  return {
    ...rest,
    ...ends,
    ...(caption && isIn(caption, span) && { caption: cutLeaf(caption, span) }),
    rows: rows.map(({ cells }) => ({ cells: cells.map((cell) => ({ ...cell, blocks: isIn(cell, span) ? cutBlocks(cell.blocks, span) : [] })) })),
  }
}

/** The leaves of one file that the span has a part of. */
export const leavesIn = (leaves: readonly Leaf[], span: Span): readonly Leaf[] =>
  leaves.slice(
    firstOf(leaves.length, (i) => leafEnd(leaves[i]) > span.start),
    firstOf(leaves.length, (i) => leaves[i].block.start >= span.end),
  )

/** A figure has its caption in it, which is a leaf of its own. */
const leafEnd = ({ block }: Leaf): Place => (block.kind === 'figure' && block.caption ? block.caption.start : block.end)

// ── plain text ──

export interface PlainText {
  listMarkers: boolean
  headingMarkers: boolean
  noteNumbers: boolean
  imageText: (image: ImageInline) => string
  ruleText: string
}

const NAMES = ['listMarkers', 'headingMarkers', 'noteNumbers', 'imageText', 'ruleText']

export function checkNames(what: string, options: object | undefined, names: readonly string[]): void {
  if (options !== undefined && (typeof options !== 'object' || options === null)) invalidArgument(`${what} must be an object`)
  const other = Object.keys(options ?? {}).find((name) => !names.includes(name))
  if (other !== undefined) invalidArgument(`there is no '${other}' in ${what}, only ${names.join(', ')}`)
}

/** `more`: the names of other options in the same object. */
export function plainText(options: TextOptions = {}, more: readonly string[] = []): PlainText {
  checkNames('the options', options, [...NAMES, ...more])
  for (const [name, type] of [['listMarkers', 'boolean'], ['headingMarkers', 'boolean'], ['noteNumbers', 'boolean'], ['imageText', 'function'], ['ruleText', 'string']] as const) {
    if (options[name] !== undefined && typeof options[name] !== type) invalidArgument(`${name} must be a ${type}`)
  }
  const { listMarkers = false, headingMarkers = false, noteNumbers = true, imageText = () => '', ruleText = '' } = options
  return { listMarkers, headingMarkers, noteNumbers, imageText, ruleText }
}

export function leafText({ block, item }: Leaf, span: Span, how: PlainText): string {
  if (block.kind === 'rule') return how.ruleText
  if (block.kind === 'missing') return ''
  if (block.kind === 'figure') return block.images.map(how.imageText).filter(Boolean).join('\n')
  const { inlines } = cutLeaf(block, span)
  let text = ''
  for (const inline of inlines) text += inline.kind === 'image' ? how.imageText(inline) : inline.isNoteLink && !how.noteNumbers ? '' : inline.text
  if (block.start < span.start || text.trim() === '') return text
  if (how.headingMarkers && block.kind === 'heading') text = `${'#'.repeat(block.level)} ${text}`
  if (how.listMarkers && item) text = `${'  '.repeat(item.depth - 1)}${item.isOrdered && item.number !== undefined ? `${item.number}.` : '-'} ${text}`
  return text
}

/** What stands between the texts of two leaves. */
export function between(a: Leaf, b: Leaf): string {
  if (a.rows.length === 0 || b.rows.length === 0 || a.rows[0].table !== b.rows[0].table) return '\n\n'
  const [rowA, rowB] = [a.rows[a.rows.length - 1], b.rows[b.rows.length - 1]]
  return rowA.row === rowB.row && a.rows.length === b.rows.length ? '\t' : '\n'
}

/** The text of leaves, one after another. */
export class TextBuilder {
  text = ''
  private before: Leaf | undefined
  private gap = ''

  constructor(private readonly span: Span, private readonly how: PlainText) {}

  /** What stands between the text so far and that of the next leaf. */
  private gapTo(leaf: Leaf): string {
    const step = this.before ? between(this.before, leaf) : ''
    // of several gaps in a row, a new block counts, and empty cells keep their columns
    return step === '\n\n' || this.gap === '\n\n' ? '\n\n' : step === '\t' ? this.gap + step : step || this.gap
  }

  /** The text there would be with this leaf. */
  with(leaf: Leaf): string {
    const text = leafText(leaf, this.span, this.how)
    if (text.trim() === '') return this.text
    const gap = this.gapTo(leaf)
    return this.text + (this.text === '' ? gap.replace(/^\n+/, '') : gap) + text
  }

  add(leaf: Leaf): void {
    const text = this.with(leaf)
    this.gap = text === this.text ? this.gapTo(leaf) : ''
    this.text = text
    this.before = leaf
  }
}

export function textOf(leaves: Iterable<Leaf>, span: Span, how: PlainText): string {
  const all = new TextBuilder(span, how)
  let count = 0
  let first: Leaf | undefined
  for (const leaf of leaves) {
    if (count++ === 0) first = leaf
    all.add(leaf)
  }
  // the letters of one block as they are, white space too
  return count === 1 ? leafText(first!, span, how) : all.text
}

/** With all that is in it: what a book gives away is still its own. */
export function frozen<T extends object>(value: T): T {
  if (Array.isArray(value)) {
    // most lists hold one or two: `for in` would make a text of each number
    for (let i = 0; i < value.length; i++) lockInner(value[i])
  } else for (const name in value) lockInner(value[name])
  return Object.freeze(value)
}
const lockInner = (inner: unknown): void => {
  if (typeof inner === 'object' && inner !== null) frozen(inner)
}
