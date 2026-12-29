// Finds words whatever their case, accents, quotation marks, and white space.
import { invalidArgument } from './errors'
import type { Leaf } from './content'
import { checkSpan, lettersOf, partsOf, placeOf, type Span } from './place'
import { checkNames, hasLetters } from './spans'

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

export function foldText(text: string, matchCase: boolean): Folded {
  // in most texts one letter stays one letter
  if (!/\s\s/.test(text)) {
    let isMoved = false
    let plain = text.replace(/[^ -~]/g, (letter) => {
      const is = foldLetter(letter)
      // one that grows and one that goes make the same length
      isMoved ||= is.length !== letter.length || MARK.test(letter)
      return is
    })
    if (!matchCase) plain = plain.toLowerCase()
    if (!isMoved && plain.length === text.length) return { text: plain.includes('ς') ? plain.replace(/ς/g, 'σ') : plain }
  }
  let folded = ''
  const from: number[] = []
  let at = 0
  let accented = false
  for (const letter of text) {
    let is = MARK.test(letter) && accented ? '' : foldLetter(letter)
    if (!MARK.test(letter)) accented = HAS_ACCENTS.test(letter)
    if (!matchCase) is = is.toLowerCase().replace(/\u0307/g, '').replace(/ς/g, 'σ')
    if (is === ' ' && folded.endsWith(' ')) is = ''
    for (let i = 0; i < is.length; i++) from.push(at)
    folded += is
    at += letter.length
  }
  from.push(text.length)
  return { text: folded, from }
}

/** Between two letters of one word. Chinese, Japanese, and Thai have no gaps between words. */
const isInWord = (text: string, at: number): boolean => /^[\p{L}\p{N}\p{M}]{2}/u.test(text.slice(at - 1, at + 1)) && !/[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}]/u.test(text.slice(at - 1, at + 1))

export function* search(leavesIn: (span: Span) => Iterable<Leaf>, whole: Span, words: string, options: SearchOptions = {}): Generator<Match> {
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
  for (const { block } of leavesIn(span)) {
    if (left < 1) return
    if (!hasLetters(block)) continue
    const letters = lettersOf(block)
    const { text, from } = foldText(letters, matchCase)
    const { document, leaf, letter } = partsOf(block.start)
    let step = 0
    for (let at = text.indexOf(wanted); at !== -1 && left >= 1; at = text.indexOf(wanted, at + step)) {
      step = 1 // one that does not count may stand over one that does
      const [a, b] = from ? [from[at], from[at + wanted.length]] : [at, at + wanted.length]
      if (wholeWords && (isInWord(letters, a) || isInWord(letters, b))) continue
      const found = { start: placeOf(document, leaf, letter + a), end: placeOf(document, leaf, letter + b) }
      if (found.start < span.start || found.end > span.end) continue
      left--
      step = wanted.length
      yield { ...found, text: letters.slice(a, b), before: wordsBefore(letters, a), after: wordsAfter(letters, b) }
    }
  }
}
