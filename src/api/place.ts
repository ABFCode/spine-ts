// Places in the text of a book: which file, which leaf block of it, which letter.
// Each number has its length in front, so that places sort as text.
import { invalidArgument } from './errors'
import type { TextBlock } from './types'

declare const placeBrand: unique symbol
/** A place in the text, to the letter. A string to store, compare, and sort: `a < b` when a comes first (in a database, compare bytes: `COLLATE "C"`).
 *  It holds for these bytes, and for every Spine that counts places as this one does; one from another count throws `invalid_argument`.
 *  To find words in another edition, or whatever Spine comes, store a `Bookmark`.
 *  Letters are counted in one leaf block: the `text` of its inlines one after another, as in `string.length`; a caption is a block of its own.
 *  So a letter of a place, of `book.text(block)`, and of the page that `book.html` makes (`Range.toString()`) are the same. A picture has none.
 *  A block ends behind its last letter, a chapter where the next one starts. */
export type Place = string & { readonly [placeBrand]: true }

/** From `start` up to, but without, `end`. */
export interface Span {
  readonly start: Place
  readonly end: Place
}

/** Rises when the same file gets other places: when blocks or letters are counted anew. */
const COUNT = 'a'
const PLACE = new RegExp(`^${COUNT}([1-9]\\d*)-([1-9]\\d*)-([1-9]\\d*)$`)

/** 7 is 17, 42 is 242: a longer number is a greater one, also as text. */
export const sortable = (n: number): string => `${String(n).length}${n}`

export const placeOf = (document: number, leaf: number, letter = 0): Place => `${COUNT}${sortable(document)}-${sortable(leaf)}-${sortable(letter)}` as Place

export interface Parts {
  document: number
  leaf: number
  letter: number
}

function partsIn(value: unknown): Parts | undefined {
  const match = typeof value === 'string' ? PLACE.exec(value) : null
  if (!match) return undefined
  const [document, leaf, letter] = match.slice(1).map((digits) => (Number(digits[0]) === digits.length - 1 && (digits.length === 2 || digits[1] !== '0') ? Number(digits.slice(1)) : -1))
  return Math.min(document, leaf, letter) < 0 ? undefined : { document, leaf, letter }
}

/** Whether this Spine can use it. False for a place from another count: seldom, and only with a new version. Passages are then cut anew too. */
export function isPlace(value: unknown): value is Place {
  return partsIn(value) !== undefined
}

export function partsOf(place: Place): Parts {
  return partsIn(place) ?? invalidArgument(`${JSON.stringify(place)} is no place of a book, or one that another version of Spine counted`)
}

export function checkSpan(span: Span): Span {
  const { start, end } = (span as Span | undefined) ?? invalidArgument('a span is missing: { start, end }')
  partsOf(start)
  partsOf(end)
  if (end < start) invalidArgument('the span ends before it starts')
  return span
}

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

export const lettersOf = (block: TextBlock): string => {
  let text = ''
  for (const inline of block.inlines) if (inline.kind === 'text') text += inline.text
  return text
}

function checkBlock(block: TextBlock, what: string): void {
  if (!Array.isArray((block as TextBlock | undefined | null)?.inlines)) invalidArgument(`${what} needs a block with letters: if ('inlines' in block)`)
}

/** Letters `from` up to `to` of a leaf block, as `book.text(block).slice(from, to)` has them: a sentence, a spoken word. */
export function spanIn(block: TextBlock, from: number, to: number): Span {
  checkBlock(block, 'spanIn')
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) invalidArgument(`spanIn needs whole numbers, 0 <= from <= to, got ${from} and ${to}`)
  const { document, leaf, letter } = partsOf(block.start)
  const last = lettersOf(block).length
  return { start: placeOf(document, leaf, letter + Math.min(from, last)), end: placeOf(document, leaf, letter + Math.min(to, last)) }
}

/** How many letters of the block stand before a place: 0 at its start or before it, all of them at its end or behind it. */
export function offsetIn(block: TextBlock, place: Place): number {
  checkBlock(block, 'offsetIn')
  const at = partsOf(place)
  if (place <= block.start) return 0
  const { document, leaf, letter } = partsOf(block.start)
  const last = lettersOf(block).length
  return at.document === document && at.leaf === leaf ? Math.min(at.letter - letter, last) : last
}
