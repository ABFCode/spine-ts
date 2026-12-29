// Changes inside a page that is kept: blocks are cut out, replaced, or put in, and
// nothing else changes. One rule does it for lists, quotations, and wrappers alike:
// of what is cut, the tags stay whose other half stands outside, and an element
// that is empty afterwards goes too. So a well-formed page stays well-formed; another
// has to be put right first, and so has one whose `trace.source` is not what stands in
// the book, since words in angle brackets were read as text. It is read as XML: `<br></br>` has two tags.
import type { SourceRange, Trace } from '../trace'
import { tokenize } from '../tokenizer'

/** Blocks `from` up to `to` of the page give way to `xhtml`. With `from === to` it is put in before block `from`. */
export interface PageEdit {
  from: number
  to: number
  xhtml: string
  /** Put in beside the lists, quotations, and wrappers that begin there, not into them. */
  isApart?: boolean
  /** Of one block: its element stays, and `xhtml` goes into it. */
  isInside?: boolean
}

/** The same for a piece of the source, such as a cell. */
export interface RangeEdit extends SourceRange {
  xhtml: string
  /** Elements that are empty without it stay. */
  isInside?: boolean
}

/** A tag, or text that shows: all of a page but white space and comments. */
interface Piece {
  start: number
  end: number
  /** '' for text. */
  name: string
  type: 'open' | 'close' | 'single' | 'text'
  /** The other tag of the element. */
  mate?: Piece
  /** The start tag of the element it stands in. */
  parent?: Piece
  isGone?: boolean
}

function piecesOf(source: string): Piece[] {
  const pieces: Piece[] = []
  let around: Piece | undefined
  const at = { from: 0, to: 0 }
  tokenize(source, {
    startTag(name, _, isSingle) {
      const piece: Piece = { start: at.from, end: at.to, name, type: isSingle ? 'single' : 'open', parent: around }
      pieces.push(piece)
      if (!isSingle) around = piece
    },
    endTag(name) {
      pieces.push({ start: at.from, end: at.to, name, type: 'close', mate: around, parent: around?.parent })
      if (around) around.mate = pieces[pieces.length - 1]
      around = around?.parent
    },
    text(raw) {
      if (/\S/.test(raw)) pieces.push({ start: at.from, end: at.to, name: '', type: 'text', parent: around })
    },
  }, { xml: true, at })
  return pieces
}

/** Elements that do not part a text from what follows. */
const IN_TEXT = /^(?:|a|abbr|acronym|b|bdi|bdo|big|br|cite|code|del|dfn|em|font|i|img|ins|kbd|mark|q|rp|rt|ruby|s|samp|small|span|strike|strong|sub|sup|time|tt|u|var|wbr)$/i
/** Elements that chapters can stand in side by side. */
const HOLDS_CHAPTERS = /^(?:body|div|section|article|main)$/i
const isRoot = ({ name }: Piece): boolean => /^(?:body|html)$/i.test(name)

/** A start tag for the second half of an element: an id stands only once. */
const again = (tag: string): string => tag.replace(/\s(?:xml:)?id=(?:"[^"]*"|'[^']*')/g, '')

/** The first of `length` that `isBehind`, as all behind it are. */
function firstFrom(length: number, isBehind: (index: number) => boolean): number {
  let [low, high] = [0, length]
  while (low < high) {
    const middle = (low + high) >> 1
    if (isBehind(middle)) high = middle
    else low = middle + 1
  }
  return low
}

class PageEditor {
  private pieces: Piece[]
  /** What the page has instead of its own text; several at one place stand in this order. */
  private changes: { start: number; end: number; text: string }[] = []
  private ways = { [1]: new Map<number, number>(), [-1]: new Map<number, number>() }
  /** Where two texts are kept apart. */
  private parted = new Set<Piece>()
  /** The first piece of each cut, and the one behind it. */
  private cuts: [first: number, behind: number][] = []

  constructor(private readonly trace: Trace) {
    this.pieces = piecesOf(trace.source)
  }

  /** The first piece that starts at `at` or behind it. */
  private indexAt(at: number): number {
    return firstFrom(this.pieces.length, (i) => this.pieces[i].start >= at)
  }

  /** The next piece that is still there, this one included. What it passes knows the way from then on. */
  private next(index: number, step: 1 | -1): number {
    const ways = this.ways[step]
    let found = index
    while (this.pieces[found]?.isGone) found = ways.get(found) ?? found + step
    while (index !== found) {
      const next = ways.get(index) ?? index + step
      ways.set(index, found)
      index = next
    }
    return found
  }

  /** The tags between that belong to elements which reach out of it. */
  halves(start: number, end: number): Piece[] {
    const inside = this.pieces.slice(this.indexAt(start), this.indexAt(end))
    return inside.filter(({ type, mate }) => (type === 'open' && (!mate || mate.start >= end)) || (type === 'close' && (!mate || mate.start < start)))
  }

  /** Start tags of the elements around `at`, from the inside out. */
  private *around(at: number): Generator<Piece> {
    const before = this.pieces[this.indexAt(at) - 1] as Piece | undefined
    for (let piece = before?.type === 'open' ? before : before?.parent; piece; piece = piece.parent) yield piece
  }

  replace({ from, to, xhtml, isInside = false }: PageEdit): void {
    const { places } = this.trace
    this.replaceRange({ ...((isInside && places[from].inner) || { start: places[from].start, end: places[to - 1].end }), xhtml, isInside })
  }

  replaceRange({ start, end, xhtml, isInside = false }: RangeEdit): void {
    const single = isInside && start === end ? this.pieces[this.indexAt(start) - 1] : undefined
    if (single?.type === 'single' && single.end === start) {
      // `<p/>` has no inside yet
      if (xhtml !== '') this.changes.push({ start: single.end - 2, end: single.end, text: `>${xhtml}</${single.name}>` })
      return
    }
    const kept = new Set(this.halves(start, end))
    const [first, behind] = [this.indexAt(start), this.indexAt(end)]
    // between the ends of what stands before, and the starts of what follows
    let text = xhtml
    let at = start
    for (const piece of this.pieces.slice(first, behind)) {
      if (!kept.has(piece)) piece.isGone = true
      else {
        const isStart = piece.type === 'open'
        this.changes.push({ start: at, end: piece.start, text: isStart ? text : '' })
        if (isStart) text = ''
        at = piece.end
      }
    }
    this.changes.push({ start: at, end, text })
    if (xhtml === '' && !isInside) this.cuts.push([first, behind])
  }

  /** Takes away the elements that have become empty by a cut of the pieces from `first` up to `behind`. */
  private clearAround(first: number, behind: number, filled: readonly number[]): void {
    const isEmpty = (open: Piece, close: Piece) => !(filled[firstFrom(filled.length, (i) => filled[i] >= open.end)] <= close.start)
    let at = this.next(first - 1, -1)
    for (;;) {
      const next = this.next(at + 1, 1)
      const [open, close] = [this.pieces[at] as Piece | undefined, this.pieces[next] as Piece | undefined]
      if (open?.type === 'open' && close && open.mate === close && !isRoot(open) && isEmpty(open, close)) {
        open.isGone = close.isGone = true
        this.changes.push({ start: open.start, end: close.end, text: '' })
        at = this.next(at - 1, -1)
      } else if (next < behind) at = next
      else break
    }
    const [before, after] = [this.next(first - 1, -1), this.next(first, 1)].map((index) => this.pieces[index] as Piece | undefined)
    // or two texts become one
    if (!before || !after || this.parted.has(after) || !IN_TEXT.test(before.name) || !IN_TEXT.test(after.name)) return
    this.parted.add(after)
    this.changes.push({ start: after.start, end: after.start, text: '<div></div>' })
  }

  insert({ from, xhtml, isApart }: PageEdit): void {
    const { places } = this.trace
    if (places.length === 0 || !isApart) {
      const at = from < places.length ? places[from].start : (places[places.length - 1]?.end ?? this.endOfBody())
      this.changes.push({ start: at, end: at, text: xhtml })
      return
    }
    // What stands between two blocks, such as an empty element with an id, is of the second.
    const isBehind = from > 0
    const last = places[places.length - 1]
    let at = isBehind ? places[from - 1].end : places[0].start
    const closed: Piece[] = []
    for (const element of this.around(at)) {
      if (isRoot(element)) break
      const holds = HOLDS_CHAPTERS.test(element.name)
      const begins = isBehind ? this.pieces[this.indexAt(at)] === element.mate : this.pieces[this.indexAt(at) - 1] === element
      if (closed.length > 0 || !begins) {
        if (holds) break
        closed.push(element) // it goes on behind the new blocks
        continue
      }
      // the look of a wrapper around all the rest of the page is wanted
      const isAroundRest = isBehind ? from === places.length : !element.mate || element.mate.start > last.start
      if (holds && isAroundRest) break
      at = isBehind ? element.mate!.end : element.start
    }
    const { source } = this.trace
    const ends = closed.map(({ name }) => `</${name}>`).join('')
    const starts = [...closed].reverse().map((tag) => again(source.slice(tag.start, tag.end))).join('')
    this.changes.push({ start: at, end: at, text: ends + xhtml + starts })
  }

  private endOfBody(): number {
    const body = this.pieces.find(({ name, type }) => type === 'close' && /^body$/i.test(name))
    return body?.start ?? this.trace.source.length
  }

  finish(): string {
    const { source } = this.trace
    // only now is it known what is empty
    const filled = this.changes.filter((change) => change.text !== '').map((change) => change.start).sort((a, b) => a - b)
    for (const [first, behind] of this.cuts) this.clearAround(first, behind, filled)
    let text = ''
    let at = 0
    for (const change of this.changes.sort((a, b) => a.start - b.start || a.end - b.end)) {
      text += source.slice(at, change.start) + change.text
      at = Math.max(at, change.end)
    }
    return text + source.slice(at)
  }

  take({ start, end }: SourceRange): string {
    const { source } = this.trace
    const halves = this.halves(start, end)
    // an element that is only partly in it stays where it was, with its id
    const opened = halves.filter(({ type }) => type === 'close').map(({ mate }) => (mate ? again(source.slice(mate.start, mate.end)) : ''))
    let inside = ''
    let at = start
    const closed: string[] = []
    for (const piece of halves) {
      if (piece.type !== 'open') continue
      inside += source.slice(at, piece.start) + again(source.slice(piece.start, piece.end))
      at = piece.end
      closed.push(`</${piece.name}>`)
    }
    return opened.reverse().join('') + inside + source.slice(at, end) + closed.reverse().join('')
  }
}

/** The page with these changes. They name its blocks as they are now, and do not overlap; of
 *  several put in at one place, the later stands later. */
export function editPage(trace: Trace, edits: readonly (PageEdit | RangeEdit)[]): string {
  const editor = new PageEditor(trace)
  for (const edit of edits) {
    if ('start' in edit) editor.replaceRange(edit)
    else if (edit.from < edit.to) editor.replace(edit)
    else editor.insert(edit)
  }
  return editor.finish()
}

/** Blocks `from` up to `to` as they stand in the page, with the elements around them if a part of those is cut off. */
export function takeFromPage(trace: Trace, from: number, to: number): string {
  return from < to ? new PageEditor(trace).take({ start: trace.places[from].start, end: trace.places[to - 1].end }) : ''
}

/** Pieces of a page, each with the elements around it that it is only a part of. */
export function takeRanges(trace: Trace, ranges: readonly SourceRange[]): string[] {
  const editor = new PageEditor(trace)
  return ranges.map((range) => (range.start < range.end ? editor.take(range) : ''))
}
