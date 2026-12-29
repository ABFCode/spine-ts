// Pieces of the text for search and AI: whole paragraphs where they fit, never text of two chapters.
import { cutPoint } from '../chunk'
import { invalidArgument } from './errors'
import type { Leaf } from './content'
import { checkSpan, lettersOf, spanIn, type Place, type Span } from './place'
import { between, hasLetters, leafText, plainText, TextBuilder, type PlainText } from './spans'
import type { Chapter, TextOptions } from './types'

/** Its key within a book is `start`. What is new in another edition: compare `overlapText + text`. */
export interface Passage extends Span {
  /** `book.text(passage)`, without the overlap. */
  readonly text: string
  /** The end of the passage before in the same chapter, with what parts the two: give a model `overlapText + text`. Else ''. */
  readonly overlapText: string
  /** Of its chapter, from the top level down: `path.join(' › ')`. */
  readonly path: readonly string[]
}

export interface PassageOptions extends TextOptions {
  /** No passage measures more, with its overlap: `measure(overlapText + text) <= maxSize`. Without it, each leaf block with text is a passage.
   *  Throws `invalid_argument` if not above `overlap`, or if one letter measures more. */
  maxSize?: number | undefined
  /** The size of a text. Default its length; for tokens, a function that counts them. */
  measure?: ((text: string) => number) | undefined
  /** The most that `overlapText` measures; it is cut at a word. Default 0. */
  overlap?: number | undefined
  span?: Span | undefined
}

/** The most letters of `length` that `fits` allows, as more never measure less. */
function most(length: number, fits: (letters: number) => boolean): number {
  let [low, high] = [0, length]
  // close to the answer first: a text of a hundred pages is not measured to find its first
  for (let guess = 256; guess < high; guess *= 2) {
    if (fits(guess)) low = guess
    else high = guess - 1
  }
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (fits(middle)) low = middle
    else high = middle - 1
  }
  return low
}

export class PassageCutter {
  private readonly how: PlainText
  private readonly maxSize: number
  private readonly overlap: number
  private readonly measure: (text: string) => number
  readonly span: Span
  private readonly passages: Passage[] = []

  constructor(options: PassageOptions, whole: Span) {
    this.how = plainText(options, ['maxSize', 'measure', 'overlap', 'span'])
    const { maxSize = Infinity, overlap = 0, measure, span = whole } = options
    if (typeof maxSize !== 'number' || !(maxSize > 0)) invalidArgument(`maxSize must be a number above 0, got ${String(maxSize)}`)
    if (typeof overlap !== 'number' || !(overlap >= 0)) invalidArgument(`overlap must be a number from 0, got ${String(overlap)}`)
    if (overlap >= maxSize) invalidArgument(`maxSize (${maxSize}) must be more than overlap (${overlap})`)
    if (measure !== undefined && typeof measure !== 'function') invalidArgument('measure must be a function that gives the size of a text')
    this.maxSize = maxSize
    this.overlap = maxSize === Infinity ? 0 : overlap
    this.span = checkSpan(span)
    this.measure = (text) => {
      const size = measure ? measure(text) : text.length
      if (typeof size !== 'number' || Number.isNaN(size)) invalidArgument(`measure must give a number, got ${String(size)}`)
      return size
    }
  }

  private fits(text: string): boolean {
    return this.measure(text) <= this.maxSize
  }

  finish(): readonly Passage[] {
    return this.passages
  }

  /** The leaves of one chapter, as far as they are in the span. */
  addChapter(chapter: Chapter, leaves: Iterable<Leaf>): void {
    const all = [...leaves]
    const before = this.passages.length
    // Sizes add up, or nearly: so not every text is measured again with each block that joins it.
    if (this.fill(chapter, all, true)) return
    this.passages.length = before
    this.fill(chapter, all, false)
  }

  /** False: a passage came out too large, because its parts did not add up. */
  private fill({ path }: Chapter, leaves: readonly Leaf[], isQuick: boolean): boolean {
    /** At most the size of the passage at hand, as far as it is known. */
    let size = 0
    let isSure = true
    let builder: TextBuilder | undefined
    let overlapText = ''
    let ends: { start: Place; end: Place } | undefined
    /** The passage before, in this chapter. */
    let last = ''
    const emit = (span: Span, text: string) => {
      this.passages.push({ start: span.start, end: span.end, text, overlapText, path })
      last = text
      overlapText = ''
    }
    const flush = (): boolean => {
      const isRight = isSure || !builder || this.fits(overlapText + builder.text)
      if (builder && ends) emit(ends, builder.text)
      builder = ends = undefined
      isSure = true
      return isRight
    }
    let before: Leaf | undefined
    for (const leaf of leaves) {
      const gap = (before && between(before, leaf)) || '\n\n'
      before = leaf
      const own = leafText(leaf, this.span, this.how)
      if (own.trim() === '') {
        // a gap, and what parts the cells of a row
        builder?.add(leaf)
        continue
      }
      const { start, end } = this.within(leaf)
      if (this.maxSize === Infinity) {
        emit({ start, end }, own)
        continue
      }
      const ownSize = this.measure(own)
      if (builder && ends) {
        const sum = size + ownSize
        const isClearlyIn = isQuick && sum * 1.05 + 4 <= this.maxSize
        const joined = isClearlyIn ? sum + 1 : this.measure(overlapText + builder.with(leaf))
        if (joined <= this.maxSize) {
          builder.add(leaf)
          ends.end = end
          size = joined
          isSure = !isClearlyIn
          continue
        }
      }
      if (!flush()) return false
      if (ownSize <= this.maxSize) {
        overlapText = this.overlapOf(last, gap, own)
        builder = new TextBuilder(this.span, this.how)
        builder.add(leaf)
        ends = { start, end }
        size = overlapText === '' ? ownSize : ownSize + this.measure(overlapText)
        isSure = overlapText === ''
      } else last = this.split(leaf, own, last, gap, (span, text, around) => {
        overlapText = around
        emit(span, text)
      })
    }
    return flush()
  }

  private within({ block }: Leaf): Span {
    const { start, end } = block
    return { start: start > this.span.start ? start : this.span.start, end: end < this.span.end ? end : this.span.end }
  }

  /** One block that is too long, in pieces that end at a sentence or a word. */
  private split(leaf: Leaf, own: string, last: string, gap: string, emit: (span: Span, text: string, overlapText: string) => void): string {
    const { block } = leaf
    if (!hasLetters(block)) invalidArgument('the text for a picture or a line is longer than maxSize')
    const letters = lettersOf(block)
    const { start, end } = this.within(leaf)
    const offset = (place: Place) => (place <= block.start ? 0 : place >= block.end ? letters.length : Number(place.slice(place.lastIndexOf('-') + 2)) - Number(block.start.slice(block.start.lastIndexOf('-') + 2)))
    let from = offset(start)
    const to = offset(end)
    // marks of a list or heading, which only the first piece has, and pictures with words
    const mark = own.slice(0, Math.max(0, own.length - (to - from)))
    const hasMore = !own.endsWith(letters.slice(from, to)) || block.inlines.some(({ kind, isNoteLink }) => kind === 'image' || (isNoteLink === true && !this.how.noteNumbers))
    const textOf = (a: number, b: number): string =>
      hasMore ? leafText({ ...leaf, block }, a === offset(start) ? { start, end: spanIn(block, a, b).end } : spanIn(block, a, b), this.how) : (a === offset(start) ? mark : '') + letters.slice(a, b)
    // where pictures stand: a cut must not fall between a space and one of them
    const pictures: number[] = []
    let at = 0
    for (const inline of block.inlines) {
      if (inline.kind === 'image') pictures.push(at)
      else at += inline.text.length
    }
    let previous = last
    let separator = gap
    let done: number | undefined
    while (from < to) {
      while (from < to && /\s/.test(letters[from]) && !pictures.includes(from) && !(from === to - 1 && pictures.includes(to))) from++
      if (from >= to) break
      if (done !== undefined) separator = letters.slice(done, from) // as it stands there: a line break in verse
      const overlapText = this.overlap > 0 && previous !== '' ? this.overlapOf(previous, separator, textOf(from, from + 1)) : ''
      const fits = (n: number) => this.fits(overlapText + textOf(from, from + n))
      const rest = letters.slice(from, to)
      const room = most(rest.length, fits)
      const isPair = /^[\ud800-\udbff][\udc00-\udfff]/.test(rest)
      if (room < (isPair ? 2 : 1)) invalidArgument(`one letter, or the text for one picture, measures more than maxSize (${this.maxSize})`)
      let next = room >= rest.length ? rest.length : cutPoint(rest, 0, room)
      while (next > 1 && !fits(next)) next--
      // a character of two halves is never cut
      if (/[\ud800-\udbff]/.test(rest[next - 1]) && /[\udc00-\udfff]/.test(rest[next] ?? '')) next--
      const [picture = -1] = pictures.filter((one) => one >= from && (one < from + next || (one === to && from + next === to))).slice(-1)
      const length = Math.min(next, Math.max(rest.slice(0, next).trimEnd().length, picture + 1 - from))
      const span = spanIn(block, from, from + length)
      previous = textOf(from, from + length)
      emit(from === offset(start) ? { start, end: span.end } : span, previous, overlapText)
      done = from + length
      from += next
    }
    return previous
  }

  /** The last words of the passage before, as many as may be, and as fit in front of `text`. */
  private overlapOf(last: string, separator: string, text: string): string {
    if (this.overlap === 0 || last === '') return ''
    const starts: number[] = []
    const tail = (n: number) => last.slice(last.length - n) + separator
    let letters = most(Math.min(last.length, 40 * this.overlap), (n) => this.measure(tail(n)) <= this.overlap)
    // most often there is room for all of it, and one look is enough
    if (!this.fits(tail(letters) + text)) letters = most(letters, (n) => this.fits(tail(n) + text))
    const earliest = last.length - letters
    // only scripts without gaps between words are cut anywhere
    const hasSpaces = /[\s\p{L}]/u.test(last.slice(earliest)) && !/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u.test(last.slice(earliest))
    for (let i = earliest; i < last.length; i++) {
      if (/[\udc00-\udfff]/.test(last[i])) continue
      if (!/\s/.test(last[i]) && (i === 0 || /\s/.test(last[i - 1]) || !hasSpaces)) starts.push(i)
      if (starts.length > 0) break
    }
    return starts.length === 0 || letters === 0 ? '' : last.slice(starts[0]) + separator
  }
}

