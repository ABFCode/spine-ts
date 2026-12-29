// A place or span as words, which are found again in another edition and by a later Spine.
import { invalidArgument } from './errors'
import type { Leaf } from './content'
import { isPlace, lettersOf, partsOf, placeOf, type Place, type Span } from './place'
import { firstOf, hasLetters } from './spans'

export interface Bookmark {
  /** Its letters, with a line for each block. A picture or rule that is a block of its own is the sign U+FFFC. */
  readonly text: string
  /** Up to 40 letters each. */
  readonly before: string
  readonly after: string
  readonly progress: number
  /** Where it was, to choose among equal words. */
  readonly hint?: string | undefined
}

export interface Source {
  leavesOf(document: number): readonly Leaf[]
  words: Words
  progressAt(place: Place): number
}

const AROUND = 40

/** Stands for a block that shows something without letters. In places it is one letter long too. */
const OBJECT = '\ufffc'
const lineOf = ({ block }: Leaf): string => {
  if (!hasLetters(block)) return OBJECT
  const letters = lettersOf(block)
  return letters === '' && block.inlines.some(({ kind }) => kind === 'image') ? OBJECT : letters
}

/** All letters of a file, a line for each block, and where each block begins. */
interface Letters {
  text: string
  starts: number[]
}

/** So many letters are kept as they stand, of the files that were asked for last. */
const KEPT = 2_000_000

/** The words of each file, for a book that stays open and has many bookmarks. */
export class Words {
  private readonly recent = new Map<number, Letters>()
  private size = 0
  private readonly folds = new Map<number, Folded>()

  constructor(private readonly leavesOf: (document: number) => readonly Leaf[]) {}

  lettersOf(document: number): Letters {
    let letters = this.recent.get(document)
    if (letters) this.recent.delete(document)
    else {
      letters = readLetters(this.leavesOf(document))
      this.size += letters.text.length
      for (const [oldest, { text }] of this.recent) {
        if (this.size <= KEPT) break
        this.recent.delete(oldest)
        this.size -= text.length
      }
    }
    this.recent.set(document, letters)
    return letters
  }

  /** Kept of all files: what has moved is looked for in the whole book. */
  foldOf(document: number): Folded {
    let folded = this.folds.get(document)
    if (!folded) this.folds.set(document, (folded = fold(this.lettersOf(document).text)))
    return folded
  }
}

function readLetters(leaves: readonly Leaf[]): Letters {
  const starts: number[] = []
  const lines: string[] = []
  let at = 0
  for (const leaf of leaves) {
    const line = lineOf(leaf)
    starts.push(at)
    lines.push(line)
    at += line.length + 1
  }
  return { text: lines.join('\n'), starts }
}

const clamp = (at: number, low: number, high: number): number => Math.min(high, Math.max(low, at))

function offsetOf({ text, starts }: Letters, leaves: readonly Leaf[], leaf: number, letter: number): number {
  if (leaf >= starts.length) return text.length
  return starts[leaf] + clamp(letter, 0, lineOf(leaves[leaf]).length)
}

export function bookmarkOf(source: Source, { start, end }: Span): Bookmark {
  const [from, to] = [partsOf(start), partsOf(end)]
  const leaves = source.leavesOf(from.document)
  const letters = source.words.lettersOf(from.document)
  const first = offsetOf(letters, leaves, from.leaf, from.letter)
  let text: string
  let after: string
  if (to.document === from.document) {
    const last = Math.max(first, offsetOf(letters, leaves, to.leaf, to.letter))
    text = letters.text.slice(first, last)
    after = letters.text.slice(last, last + AROUND)
  } else {
    // a span that ends where a file begins ends with the file before
    const parts = [letters.text.slice(first)]
    for (let i = from.document + 1; i < to.document; i++) parts.push(source.words.lettersOf(i).text)
    const isAtStart = to.leaf + to.letter === 0
    const lastLeaves = isAtStart ? [] : source.leavesOf(to.document)
    const lastLetters = isAtStart ? { text: '', starts: [] } : source.words.lettersOf(to.document)
    const last = offsetOf(lastLetters, lastLeaves, to.leaf, to.letter)
    if (!isAtStart) parts.push(lastLetters.text.slice(0, last))
    text = parts.join('\n')
    after = lastLetters.text.slice(last, last + AROUND)
  }
  return { text, before: letters.text.slice(Math.max(0, first - AROUND), first), after, progress: source.progressAt(start), hint: start }
}

// ── finding it again ──

/** White space, soft hyphens, and quotation marks may differ from one edition to the next. */
interface Folded {
  text: string
  /** Where every so many letters stood in the text as it was. */
  marks: number[]
}
/** From a mark on, letters are counted. */
const STEP = 1024

const QUOTES: Record<string, string> = { '\u2018': "'", '\u2019': "'", '\u201a': "'", '\u201b': "'", '\u201c': '"', '\u201d': '"', '\u201e': '"', '\u00ab': '"', '\u00bb': '"', '\u2010': '-', '\u2011': '-' }

const isBlank = (code: number): boolean => code <= 32 || code === 0xa0 || (code >= 0x2000 && code <= 0x200a) || code === 0x202f || code === 0x3000 || code === 0x2028 || code === 0x2029
/** Nobody sees them, or they are no letters. */
const isNothing = (code: number): boolean => code === 0xfffc || code === 0xad || (code >= 0x200b && code <= 0x200d) || code === 0xfeff

function fold(text: string): Folded {
  const parts: string[] = []
  const marks: number[] = []
  let length = 0
  let wasSpace = true
  /** Letters that stay as they are, from here on. */
  let from = 0
  const keep = (to: number) => {
    if (to === from) return
    parts.push(text.slice(from, to))
    for (let mark = marks.length * STEP; mark < length + to - from; mark += STEP) marks.push(from + mark - length)
    length += to - from
  }
  const put = (letter: string, at: number) => {
    keep(at)
    if (length === marks.length * STEP) marks.push(at)
    parts.push(letter)
    length++
    from = at + 1
  }
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code > 32 && code < 0xa0) wasSpace = false
    else if (isNothing(code)) {
      keep(i)
      from = i + 1
    } else if (isBlank(code)) {
      if (wasSpace) {
        keep(i)
        from = i + 1
      } else if (code !== 32) put(' ', i)
      wasSpace = true
    } else {
      wasSpace = false
      const other = code <= 0x201e ? QUOTES[text[i]] : undefined
      if (other !== undefined) put(other, i)
    }
  }
  keep(text.length)
  return { text: parts.join(''), marks }
}

/** Where a letter of the folded text stood; behind the last one, the end. */
function unfold(text: string, { text: folded, marks }: Folded, at: number): number {
  if (at >= folded.length) return text.length
  let count = Math.floor(at / STEP)
  let i = marks[count]
  count *= STEP
  let wasSpace = count === 0 || folded[count - 1] === ' '
  for (; ; i++) {
    const code = text.charCodeAt(i)
    if (isNothing(code)) continue
    const isSpace = isBlank(code)
    if (isSpace && wasSpace) continue
    wasSpace = isSpace
    if (count++ === at) return i
  }
}

/** Words, or letters in scripts that have no gaps between words. */
const UNITS = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]|[^\P{L}\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}][\p{L}\p{M}\p{N}']*|\p{N}+/gu
const unitsOf = (text: string): string[] => text.match(UNITS) ?? []
const lengthOf = (units: readonly string[]): number => units.reduce((sum, unit) => sum + unit.length, 0)

/** How many letters of the words around a text are around another too, in the same order: a corrected word does not part it from the rest. */
function inCommon(a: readonly string[], b: readonly string[]): number {
  let above = new Array<number>(b.length + 1).fill(0)
  for (const unit of a) {
    const row = [0]
    for (let k = 0; k < b.length; k++) row.push(unit === b[k] ? above[k] + unit.length : Math.max(above[k + 1], row[k]))
    above = row
  }
  return above[b.length]
}

/** Texts that stand this often are told apart by the first ones; a page of "a" has no better one. */
const MAX_LOOKS = 20_000

/** Longer texts, which may go on in the next file, are found by their two ends. */
const LONG = 400
const END = 150

export function locateIn(source: Source & { count: number }, bookmark: Bookmark): Span | undefined {
  const { text, before, after, progress, hint } = (bookmark as Bookmark | undefined) ?? invalidArgument('locate needs a bookmark')
  if (typeof text !== 'string' || typeof before !== 'string' || typeof after !== 'string' || typeof progress !== 'number') invalidArgument('this is no bookmark: { text, before, after, progress }')
  const at = isPlace(hint) ? hint : undefined
  const same = at && exactly(source, bookmark, at)
  if (same) return same
  // pictures at its ends: the words are looked for, and the pictures beside them
  const isPicture = (part: string) => part.includes(OBJECT)
  const from = isPicture(text.slice(0, firstWord(text))) ? firstWord(text) : 0
  const to = isPicture(text.slice(lastWord(text))) ? lastWord(text) : text.length
  if (from < to && to - from < text.length) {
    const [front, back] = [text.slice(0, from), text.slice(to)]
    const find = (above: string, below: string) => {
      const words = locateIn(source, { ...bookmark, text: text.slice(from, to), before: above, after: below })
      return words && { start: picturesBeside(source, words.start, -1, picturesOf(front)).at(-1)?.start ?? words.start, end: picturesBeside(source, words.end, 1, picturesOf(back)).at(-1)?.end ?? words.end }
    }
    const found = find((before + front).slice(-AROUND), (back + after).slice(0, AROUND))
    if (found) return found
    // beyond the pictures another file may begin: then these show that it is the right place
    const alone = find(front === '' ? before : '', back === '' ? after : '')
    return alone && picturesIn(source, alone) >= picturesOf(text) ? alone : undefined
  }
  const found = locateText(source, bookmark)
  if (found) return found
  if (text.length <= LONG) return overTwo(source, bookmark)
  // each end may itself go over the end of a file
  const part = (one: Bookmark) => locateText(source, one) ?? overTwo(source, one)
  const first = part( { text: text.slice(0, END), before, after: text.slice(END, END + AROUND), progress, hint })
  const last = first && part( { text: text.slice(-END), before: text.slice(-END - AROUND, -END), after, progress })
  return first && last && last.end > first.start ? { start: first.start, end: last.end } : undefined
}

/** A short text that begins at the end of a file and goes on in the next: cut where that must be. */
function overTwo(source: Source & { count: number }, { text, before, progress, hint }: Bookmark): Span | undefined {
  for (let cut = text.indexOf('\n'); cut !== -1; cut = text.indexOf('\n', cut + 1)) {
    const [head, tail] = [text.slice(0, cut), text.slice(cut + 1)]
    if (fold(head).text.trim() === '' || tail.trim() === '') continue
    const first = locateText(source, { text: head, before, after: '', progress, hint })
    if (!first) continue
    const { document } = partsOf(first.start)
    // empty lines may stand behind it
    const isLast = source.leavesOf(document).every(({ block }) => block.start < first.end || !hasLetters(block) || lettersOf(block).trim() === '')
    if (document + 1 >= source.count || !isLast) continue
    const leaves = source.leavesOf(document + 1)
    const letters = source.words.lettersOf(document + 1)
    if (letters.text.startsWith(tail)) return { start: first.start, end: placeIn(letters, leaves, document + 1, tail.length, true) }
    const [all, wanted] = [source.words.foldOf(document + 1), fold(tail).text.trim()]
    if (wanted === '') continue
    if (!all.text.trimStart().startsWith(wanted)) continue
    const from = all.text.length - all.text.trimStart().length
    return { start: first.start, end: placeIn(letters, leaves, document + 1, unfold(letters.text, all, from + wanted.length - 1) + 1, true) }
  }
  return undefined
}

/** In the same file all is as it was, also over several files of the book. */
function exactly(source: Source & { count: number }, { text, before, after }: Bookmark, at: Place): Span | undefined {
  const { document, leaf, letter } = partsOf(at)
  if (document >= source.count) return undefined
  let leaves = source.leavesOf(document)
  if (leaf >= leaves.length) return undefined
  let letters = source.words.lettersOf(document)
  let from = offsetOf(letters, leaves, leaf, letter)
  if (letters.text.slice(Math.max(0, from - AROUND), from) !== before) return undefined
  let left = text
  for (let i = document; ; ) {
    const here = letters.text.length - from
    if (left.length <= here) {
      const to = from + left.length
      if (!letters.text.startsWith(left, from) || letters.text.slice(to, to + AROUND) !== after) return undefined
      return { start: at, end: text === '' ? at : placeIn(letters, leaves, i, to, true) }
    }
    // a line for the end of the file, as when it was stored
    if (letters.text.slice(from) !== left.slice(0, here) || left[here] !== '\n' || ++i >= source.count) return undefined
    left = left.slice(here + 1)
    leaves = source.leavesOf(i)
    letters = source.words.lettersOf(i)
    from = 0
  }
}

function locateText(source: Source & { count: number }, { text, before, after, progress, hint }: Bookmark): Span | undefined {
  const at = isPlace(hint) ? hint : undefined
  const [wanted, wantedBefore, wantedAfter] = [fold(text).text.trim(), fold(before).text, fold(after).text]
  if (wanted + wantedBefore.trim() + wantedAfter.trim() === '') {
    const alone = text.includes(OBJECT) ? aloneIn(source, text, progress) : undefined
    if (alone) return alone
    return at && partsOf(at).document < source.count && partsOf(at).leaf < source.leavesOf(partsOf(at).document).length ? { start: at, end: at } : undefined
  }
  // of a place, the words behind it are looked for, or those before it
  const [needle, shift] = wanted !== '' ? [wanted, 0] : wantedAfter.trim() !== '' ? [wantedAfter.trim(), 0] : [wantedBefore.trim(), 1]

  const [unitsBefore, unitsAfter] = [unitsOf(wantedBefore), unitsOf(wantedAfter)]
  const around = lengthOf(unitsBefore) + lengthOf(unitsAfter)
  // one word stands in many places: that it is the same one, only the words around it can say
  const isEnough = (near: number) => near >= around * (needle.length >= 40 ? 0 : needle.length >= 20 ? 0.2 : 0.4)

  let best: { document: number; from: number; to: number; score: number } | undefined
  /** How many have all the words around them. */
  let whole = 0
  const seen = new Set<number>()
  const search = (document: number, isHint: boolean): void => {
    if (seen.has(document) || document < 0 || document >= source.count) return
    seen.add(document)
    const leaves = source.leavesOf(document)
    const folded = source.words.foldOf(document)
    const all = folded.text
    /** Most files have nothing of it. */
    let letters: Letters | undefined
    let looks = 0
    for (let i = all.indexOf(needle); i !== -1 && looks < MAX_LOOKS; i = all.indexOf(needle, i + 1), looks++) {
      const [first, last] = wanted !== '' ? [i, i + needle.length] : shift === 0 ? [i, i] : [i + needle.length, i + needle.length]
      const near = inCommon(unitsOf(all.slice(Math.max(0, first - wantedBefore.length), first)), unitsBefore) + inCommon(unitsOf(all.slice(last, last + wantedAfter.length)), unitsAfter)
      if (!isEnough(near)) continue
      if (near >= around) whole++
      // where a file begins or ends there are fewer letters around
      const isAtEdge = Number(before.length < AROUND && Math.abs(first - before.length) <= 2) + Number(after.length < AROUND && Math.abs(all.length - last - after.length) <= 2)
      letters ??= source.words.lettersOf(document)
      const a = unfold(letters.text, folded, first)
      const b = wanted === '' ? a : unfold(letters.text, folded, last - 1) + 1
      const start = placeIn(letters, leaves, document, a, false)
      const isSame = isHint && start === at
      const score = near * 1000 + isAtEdge * 6000 + (isSame ? 500 : 0) - Math.min(400, Math.abs(source.progressAt(start) - progress) * 400)
      if (!best || score > best.score) best = { document, from: a, to: b, score }
    }
  }
  const isSure = () => best !== undefined && best.score >= around * 1000 + 400
  if (at) {
    search(partsOf(at).document, true)
    // all its words, in the file where they were, and only once: no other file has better ones
    if (whole === 1 && around + needle.length >= AROUND) whole = -1
  }
  if (whole !== -1 && !isSure()) for (let i = 0; i < source.count; i++) search(i, false)
  if (!best) return undefined
  const leaves = source.leavesOf(best.document)
  const letters = source.words.lettersOf(best.document)
  if (wanted !== '') {
    // blanks at its ends were not looked for
    const [front, back] = [text.slice(0, text.length - text.trimStart().length), text.slice(text.trimEnd().length)]
    if (letters.text.slice(0, best.from).endsWith(front)) best.from -= front.length
    if (letters.text.startsWith(back, best.to)) best.to += back.length
  } else if (text !== '') {
    // a picture stands as far from the words around it as it did
    const from = shift === 0 ? best.from - firstWord(after) - text.length : best.from + before.length - lastWord(before)
    if (from >= 0 && letters.text.startsWith(text, from)) [best.from, best.to] = [from, from + text.length]
    else {
      // or in the file beside it
      const [count, skipped] = [picturesOf(text), picturesOf(shift === 0 ? after.slice(0, firstWord(after)) : before.slice(lastWord(before)))]
      const place = placeIn(letters, leaves, best.document, best.from, shift === 1)
      const those = picturesBeside(source, place, shift === 0 ? -1 : 1, skipped + count).slice(skipped)
      if (count > 0 && those.length === count) return shift === 0 ? { start: those[count - 1].start, end: those[0].end } : { start: those[0].start, end: those[count - 1].end }
    }
  }
  const start = placeIn(letters, leaves, best.document, best.from, false)
  return { start, end: best.to === best.from ? start : placeIn(letters, leaves, best.document, best.to, true) }
}

function picturesIn(source: Source, { start, end }: Span): number {
  let count = 0
  for (let document = partsOf(start).document; document <= partsOf(end).document; document++) {
    for (const leaf of source.leavesOf(document)) if (start <= leaf.block.start && leaf.block.end <= end && lineOf(leaf) === OBJECT) count++
  }
  return count
}

/** Pictures beside a place, the nearest first: also in the next file, and only up to other words. */
function picturesBeside(source: Source & { count: number }, place: Place, step: 1 | -1, count: number): Span[] {
  const found: Span[] = []
  let { document, leaf } = partsOf(place)
  while (found.length < count) {
    leaf += step
    let leaves = source.leavesOf(document)
    while (leaf < 0 || leaf >= leaves.length) {
      document += step
      if (document < 0 || document >= source.count) return found
      leaves = source.leavesOf(document)
      leaf = step === 1 ? 0 : leaves.length - 1
    }
    const line = lineOf(leaves[leaf])
    if (line === OBJECT) found.push(leaves[leaf].block)
    else if (line.trim() !== '') break
  }
  return found
}

const picturesOf = (text: string): number => text.split(OBJECT).length - 1

/** Pictures with no words around them, such as a cover: a file that has the same and nothing else. */
function aloneIn(source: Source & { count: number }, text: string, progress: number): Span | undefined {
  let best: { span: Span; far: number } | undefined
  for (let i = 0; i < source.count; i++) {
    const leaves = source.leavesOf(i)
    if (leaves.length > text.length) continue
    const letters = source.words.lettersOf(i)
    if (letters.text !== text) continue
    const start = placeOf(i, 0)
    const far = Math.abs(source.progressAt(start) - progress)
    if (!best || far < best.far) best = { span: { start, end: placeIn(letters, leaves, i, text.length, true) }, far }
  }
  return best?.span
}

const isWord = (letter: string): boolean => letter !== OBJECT && letter.trim() !== ''
/** Where the first letter that shows stands in a text, and where the last one ends. */
function firstWord(text: string): number {
  let at = 0
  while (at < text.length && !isWord(text[at])) at++
  return at
}
function lastWord(text: string): number {
  let at = text.length
  while (at > 0 && !isWord(text[at - 1])) at--
  return at
}

/** The place of a letter; `isEnd`: behind the last letter of a block, not before the next one. */
function placeIn({ starts }: Letters, leaves: readonly Leaf[], document: number, at: number, isEnd: boolean): Place {
  const leaf = Math.max(0, firstOf(starts.length, (i) => (isEnd ? starts[i] >= at : starts[i] > at)) - 1)
  return placeOf(document, leaf, clamp(at - (starts[leaf] ?? 0), 0, leaves[leaf] ? lineOf(leaves[leaf]).length : 0))
}
