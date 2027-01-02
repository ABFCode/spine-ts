// Titles of chapters as lines of a book: what the ways to find them share.
import { blockToText } from './chunk'
import type { ChapterSource, CutPoint } from './chapters'
import type { Block } from './types'

/** Longer lines are text. */
export const MAX_TITLE = 80
/** A title of one chapter or more shorter than this holds nothing itself. */
export const EMPTY = 200

const UNITS = (
  'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'
).split(' ')
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 }

/** The number in "7", "- VII -", or "Twenty-One."; not in the "two." or "Two?" of a conversation. */
export function numberOf(text: string): number | undefined {
  const parts = text.split(/[-–—•*~#.:\s]+/).filter(Boolean)
  if (parts.length === 0 || /^\p{Ll}{2}/u.test(parts[0])) return undefined
  if (parts.length === 1) {
    const only = parts[0].toLowerCase()
    if (/^(?:[1-9]\d{0,2}|0[1-9])$/.test(only)) return Number(only)
    if (/^c{0,3}(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,4})$/.test(only)) {
      return [...only].reduce((sum, c, i) => sum + (ROMAN[c] < (ROMAN[only[i + 1]] ?? 0) ? -ROMAN[c] : ROMAN[c]), 0)
    }
  }
  let value = 0
  for (const part of parts.map((part) => part.toLowerCase())) {
    if (UNITS.includes(part)) value += UNITS.indexOf(part) + 1
    else if (TENS.includes(part)) value += (TENS.indexOf(part) + 2) * 10
    else if (part === 'hundred') value *= 100
    else if (part !== 'and') return undefined
  }
  return value || undefined
}

export interface Line {
  spineIndex: number
  blockIndex: number
  /** Characters of the book before this block. */
  offset: number
  text: string
  block: Block
}

export interface Cut extends CutPoint {
  offset: number
}

export const normalize = (title: string): string => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** The share of `total` in the longest chapter that cuts at `offsets` give. */
export function longestShare(offsets: number[], total: number): number {
  const sorted = [0, ...offsets, total].sort((a, b) => a - b)
  let longest = 0
  for (let i = 1; i < sorted.length; i++) longest = Math.max(longest, sorted[i] - sorted[i - 1])
  return total === 0 ? 0 : longest / total
}

/**
 * Join titles with next to no text between them: "Part One" and "Chapter 1",
 * or a number and a name. Four or more in a row are a printed contents page and
 * go, except for the first titles again at its end: there the book begins.
 */
export function withoutListing(cuts: Cut[], total: number): Cut[] {
  const out: Cut[] = []
  for (let i = 0; i < cuts.length; ) {
    let end = i + 1
    while (end < cuts.length && cuts[end].offset - cuts[end - 1].offset < EMPTY) end++
    let run = cuts.slice(i, end)
    if (run.length >= 4) {
      const names = run.map((cut) => normalize(cut.label))
      const size = [3, 2, 1].find((n) => names.length - n >= 3 && names.slice(-n).every((name, k) => name === names[k]))
      run = size ? run.slice(-size) : []
    }
    i = end
    if (run.length === 0) continue
    const joined = [...new Set(run.map((cut) => cut.label))].join(' ')
    const cut = { ...run[0], label: joined.length <= MAX_TITLE ? joined : run[run.length - 1].label }
    // a title repeated at the top of every page starts a chapter only once
    if (out.length === 0 || normalize(cut.label) !== normalize(out[out.length - 1].label)) out.push(cut)
  }
  // A list with some words on each chapter: the same titles, with far less text.
  const lengths = out.map((cut, i) => (out[i + 1]?.offset ?? total) - cut.offset)
  const longest = new Map<string, number>()
  out.forEach((cut, i) => longest.set(normalize(cut.label), Math.max(lengths[i], longest.get(normalize(cut.label)) ?? 0)))
  return out.filter((cut, i) => lengths[i] >= longest.get(normalize(cut.label))! * 0.05)
}

/** The lines of some documents, in order; `offset` counts from the first. */
export function linesOf(src: Pick<ChapterSource, 'blocks'>, from: number, to: number): { lines: Line[]; starts: number[]; total: number } {
  const lines: Line[] = []
  const starts: number[] = []
  let total = 0
  for (let spineIndex = from; spineIndex < to; spineIndex++) {
    starts.push(total)
    src.blocks(spineIndex).forEach((block, blockIndex) => {
      const text = blockToText(block).trim()
      lines.push({ spineIndex, blockIndex, offset: total, text, block })
      total += text.length
    })
  }
  return { lines, starts, total }
}
