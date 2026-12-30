// Finds words whatever their case, accents, quotation marks, and white space.
import { invalidArgument } from './errors'
import type { Leaf } from './content'
import { checkSpan, lettersOf, partsOf, placeOf, type Span } from './place'
import { checkNames, firstOf, hasLetters } from './spans'
import type { TextBlock } from './types'

export interface SearchOptions {
  limit?: number | undefined
  span?: Span | undefined
  matchCase?: boolean | undefined
  /** Not inside longer words: "hat" is not found in "what". Default false. */
  wholeWords?: boolean | undefined
}

export interface Match extends Span {
  readonly text: string
  readonly before: string
  readonly after: string
}

const AROUND = 40
/** Up to there, and no half of a word at the far end. */
function wordsBefore(text: string, at: number): string {
  const from = Math.max(0, at - AROUND)
  const part = text.slice(from, at)
  return from === 0 || /\s/.test(text[from - 1]) ? part : /\s/.test(part.trimEnd()) ? part.replace(/^\S+\s+/, '') : part
}
function wordsAfter(text: string, at: number): string {
  const part = text.slice(at, at + AROUND)
  return at + AROUND >= text.length || /\s/.test(text[at + AROUND]) ? part : /\s/.test(part.trimStart()) ? part.slice(0, part.search(/\s\S*$/)) : part
}

const MARK = /\p{M}/u
/** Alphabets that are read without their accents; in others the marks are letters of their own. */
const HAS_ACCENTS = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u
const known = new Map<string, string>()

function foldLetter(letter: string): string {
  let is = known.get(letter)
  if (is === undefined) {
    if (/[\u00ad\u200b-\u200d\ufeff]/.test(letter)) is = ''
    else if (/\s/.test(letter)) is = ' '
    else if (/[\u2018-\u201b\u2032\u02bc]/.test(letter)) is = "'"
    else if (/[\u201c-\u201f\u00ab\u00bb\u2033]/.test(letter)) is = '"'
    else if (/[\u2010\u2011]/.test(letter)) is = '-'
    else is = HAS_ACCENTS.test(letter) ? letter.normalize('NFD').replace(/\p{M}/gu, '') : letter.normalize('NFKC')
    known.set(letter, is)
  }
  return is
}

export interface Folded {
  text: string
  /** Where each letter stood; absent where nothing has moved. */
  from?: number[]
}

/** `isQuick`: with letters that have moved, `from` is only a sign of that. */
export function foldText(text: string, matchCase: boolean, isQuick = false): Folded {
  // in most texts one letter stays one letter
  if (!/\s\s/.test(text)) {
    let isMoved = false
    let plain = text.replace(/[^\0 -~]/g, (letter) => {
      const is = foldLetter(letter)
      // one that grows and one that goes make the same length
      isMoved ||= is.length !== letter.length || MARK.test(letter)
      return is
    })
    if (!matchCase) plain = plain.toLowerCase()
    if (!isMoved && plain.length === text.length) return { text: plain.includes('ς') ? plain.replace(/ς/g, 'σ') : plain }
  }
  if (isQuick) return { text, from: [] }
  const parts: string[] = []
  const from: number[] = []
  let wasSpace = false
  let accented = false
  const put = (is: string, at: number) => {
    if (is === ' ' && wasSpace) return
    for (let i = 0; i < is.length; i++) from.push(at)
    parts.push(is)
    if (is !== '') wasSpace = is.endsWith(' ')
  }
  for (let at = 0; at < text.length; ) {
    // English, and most of what stands between other letters
    let end = at
    for (let code = text.charCodeAt(end); code > 32 && code < 127; code = text.charCodeAt(++end)) from.push(end)
    if (end > at) {
      const run = text.slice(at, end)
      parts.push(matchCase ? run : run.toLowerCase())
      accented = /[a-z]$/i.test(run)
      wasSpace = false
      at = end
      continue
    }
    const letter = String.fromCodePoint(text.codePointAt(at)!)
    const isMark = MARK.test(letter)
    let is = isMark && accented ? '' : foldLetter(letter)
    if (!isMark) accented = HAS_ACCENTS.test(letter)
    if (!matchCase) is = is.toLowerCase().replace(/\u0307/g, '')
    is = is.replace(/ς/g, 'σ')
    put(is, at)
    at += letter.length
  }
  from.push(text.length)
  return { text: parts.join(''), from }
}

/** Between two letters of one word. Chinese, Japanese, and Thai have no gaps between words. */
const isInWord = (text: string, at: number): boolean => /^[\p{L}\p{N}\p{M}]{2}/u.test(text.slice(at - 1, at + 1)) && !/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u.test(text.slice(at - 1, at + 1))

/** The words of a file as they are compared, leaf after leaf. */
interface Index {
  text: string
  /** Where each leaf begins. */
  starts: number[]
  /** Leaves in which letters have moved. */
  moved: Set<number>
}

/** Made once for a file: who searches, searches again. */
const indexes = [new WeakMap<readonly Leaf[], Index>(), new WeakMap<readonly Leaf[], Index>()]
function indexOf(leaves: readonly Leaf[], matchCase: boolean): Index {
  const known = indexes[Number(matchCase)]
  let index = known.get(leaves)
  if (!index) {
    index = foldAtOnce(leaves, matchCase) ?? foldEach(leaves, matchCase)
    known.set(leaves, index)
  }
  return index
}

/** Between two leaves: no text has it, and none that is looked for. */
const BORDER = '\0'

/** Most files have nothing in which letters move: then all of it is folded in one go. */
function foldAtOnce(leaves: readonly Leaf[], matchCase: boolean): Index | undefined {
  const lines = leaves.map(({ block }) => (hasLetters(block) ? lettersOf(block) : ''))
  const { text, from } = foldText(lines.join(BORDER), matchCase, true)
  if (from) return undefined
  const starts: number[] = []
  let at = 0
  for (const { length } of lines) {
    starts.push(at)
    at += length + 1
  }
  return { text, starts, moved: new Set() }
}

function foldEach(leaves: readonly Leaf[], matchCase: boolean): Index {
  const index: Index = { text: '', starts: [], moved: new Set() }
  const lines: string[] = []
  let at = 0
  leaves.forEach(({ block }, i) => {
    const { text, from } = hasLetters(block) ? foldText(lettersOf(block), matchCase) : { text: '' }
    if (from) index.moved.add(i)
    index.starts.push(at)
    lines.push(text)
    at += text.length + 1
  })
  index.text = lines.join(BORDER)
  return index
}

export function* search(filesIn: (span: Span) => Iterable<readonly Leaf[]>, whole: Span, words: string, options: SearchOptions = {}): Generator<Match> {
  if (typeof words !== 'string') invalidArgument('search needs the words to find')
  checkNames('the options', options, ['limit', 'span', 'matchCase', 'wholeWords'])
  const { limit = Infinity, span = whole, matchCase = false, wholeWords = false } = options
  if (typeof limit !== 'number' || !(limit >= 0)) invalidArgument(`limit must be a number from 0, got ${String(limit)}`)
  if (typeof matchCase !== 'boolean') invalidArgument('matchCase must be a boolean')
  if (typeof wholeWords !== 'boolean') invalidArgument('wholeWords must be a boolean')
  checkSpan(span)
  const wanted = foldText(words, matchCase).text.trim()
  if (wanted === '') return
  let left = limit
  for (const leaves of filesIn(span)) {
    if (left < 1) return
    if (!leaves.length) continue
    // Several chapters may share a file. Bound indexOf itself, so even a
    // common word (or a miss) only searches the requested leaves.
    const first = span.start <= leaves[0].block.start ? 0 : firstOf(leaves.length, (k) => leaves[k].block.end > span.start)
    const behind = span.end >= leaves[leaves.length - 1].block.end ? leaves.length : firstOf(leaves.length, (k) => leaves[k].block.start >= span.end)
    if (first >= behind) continue
    const { text, starts, moved } = indexOf(leaves, matchCase)
    const offset = starts[first]
    const part = first === 0 && behind === leaves.length ? text : text.slice(offset, behind === leaves.length ? text.length : starts[behind] - 1)
    let step = 0
    let i = -1
    let letters = ''
    let from: number[] | undefined
    let parts = { document: 0, leaf: 0, letter: 0 }
    for (let hit = part.indexOf(wanted); hit !== -1; hit = part.indexOf(wanted, hit + step)) {
      const place = offset + hit
      if (i === -1 || place >= (starts[i + 1] ?? Infinity)) {
        i = firstOf(starts.length, (k) => starts[k] > place) - 1
        const block = leaves[i].block as TextBlock
        letters = lettersOf(block)
        from = moved.has(i) ? foldText(letters, matchCase).from : undefined
        parts = partsOf(block.start)
      }
      step = 1 // one that does not count may stand over one that does
      const at = place - starts[i]
      const [a, b] = from ? [from[at], from[at + wanted.length]] : [at, at + wanted.length]
      if (wholeWords && (isInWord(letters, a) || isInWord(letters, b))) continue
      const { document, leaf, letter } = parts
      const found = { start: placeOf(document, leaf, letter + a), end: placeOf(document, leaf, letter + b) }
      if (found.start < span.start || found.end > span.end) continue
      left--
      step = wanted.length
      yield { ...found, text: letters.slice(a, b), before: wordsBefore(letters, a), after: wordsAfter(letters, b) }
      if (left < 1) return
    }
  }
}
