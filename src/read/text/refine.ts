// Second look at the headings the rules found, with the whole book in view:
// what its contents page says, whether a chapter has any text, and which kinds
// of heading it uses. Measured against real books (docs/R5): a heading that
// fails is skipped, so its line stays ordinary text and nothing is lost.
import { findContentsPage, isPrefix, words } from './contents'
import type { Warn } from './input'
import { canonicalTitle, type Heading } from './split'

/** This many real chapter headings make any other kind of evidence noise. */
const CONVENTION = 3
/** Characters of text below which a heading introduces nothing. */
const NO_TEXT = 40
const LITTLE_TEXT = 200
const CHAPTER_TEXT = 600
/** A real chapter: the usual one is at least this long in a book whose headings
 *  are bare numerals, and the longest one in a book that can hold a list. */
const LONG_TEXT = 1500
/** A line this long is prose filling the page width. */
const PROSE_LINE = 45
/** Bound on comparing titles, far above any real book. */
const MAX_COMPARISONS = 200_000

const SIGNATURE = /^["“”«'‘(]|["”»]\.?$/
/** Tested against the words of the title. */
const NEVER_A_CHAPTER = /^(?:(?:the end|end|ende|fin|finis|f i n i s|footnotes?|illustrations?|contents)$|by |transcriber)/

/** "part I should have been sorry…" is a sentence, not Part I. */
function inProse(h: Heading, lines: readonly string[]): boolean {
  if (h.rule !== 'chapter-word' && h.rule !== 'part-word') return false
  const above = (lines[h.line - 1] ?? '').trim()
  const below = (lines[h.end] ?? '').trim()
  if (/^\p{Ll}/u.test(h.title) && (above || below)) return true
  return (
    above.length > PROSE_LINE ||
    (below.length > PROSE_LINE && h.title.length > PROSE_LINE && /\p{Ll}/u.test(h.title.slice(12)))
  )
}

/** Characters between each heading and the next. */
function textAfter(found: readonly Heading[], lines: readonly string[]): number[] {
  return found.map(({ end }, i) => {
    let count = 0
    for (let k = end; k < (found[i + 1]?.line ?? lines.length); k++) count += lines[k].trim().length
    return count
  })
}

/** Headings of a contents list the text has no heading for: a run with little
 *  text between them, whose titles come again later in the same order. */
function repeatedLists(found: readonly Heading[], lines: readonly string[]): Set<Heading> {
  const drop = new Set<Heading>()
  const text = textAfter(found, lines)
  const titles = found.map((h) => words(h.title))
  let comparisons = 0
  const next = (title: readonly string[], from: number) => {
    for (let q = from; q < titles.length && ++comparisons <= MAX_COMPARISONS; q++) if (sameTitle(title, titles[q])) return q
    return -1
  }
  for (let i = 0; i < found.length; ) {
    let j = i
    while (j < found.length && text[j] < CHAPTER_TEXT) j++
    // the last entry of a list is followed by whatever comes before chapter one
    for (const end of [Math.min(j + 1, found.length), j]) {
      if (end - i < 3) continue
      let at = end
      let again = 0
      for (let k = i; k < end; k++) {
        const q = next(titles[k], at)
        if (q === -1) continue
        again++
        at = q + 1
      }
      if (again / (end - i) < 0.7) continue
      for (let k = i; k < end; k++) drop.add(found[k])
      break
    }
    i = j + 1
  }
  return drop
}

const sameTitle = (a: readonly string[], b: readonly string[]) =>
  a.length > 0 && b.length > 0 && (isPrefix(a, b) || isPrefix(b, a))

/** Headings with no text of their own: one of two copies, or a list. */
function withoutText(found: readonly Heading[], lines: readonly string[]): Set<Heading> {
  const drop = new Set<Heading>()
  const text = textAfter(found, lines)
  const titles = found.map((h) => words(h.title))
  for (let i = 0; i + 1 < found.length; i++) {
    if (text[i] < NO_TEXT && sameTitle(titles[i], titles[i + 1])) {
      drop.add(titles[i].length < titles[i + 1].length ? found[i] : found[i + 1])
    }
  }
  const book = text.some((n) => n >= LONG_TEXT) // else its chapters are simply short
  for (let i = 0; i < found.length; ) {
    let j = i
    const kinds = new Map<string, number>()
    for (; j < found.length && text[j] < LITTLE_TEXT; j++) {
      if (!drop.has(found[j])) kinds.set(found[j].rule, (kinds.get(found[j].rule) ?? 0) + 1)
    }
    if (book && Math.max(0, ...kinds.values()) >= CONVENTION) {
      for (let k = i; k < j; k++) drop.add(found[k])
    }
    i = j + 1
  }
  return drop
}

/** Two headings with no text between them are one: a number, then its title. */
function besides(a: { line: number; end: number }, b: { line: number; end: number }, lines: readonly string[]): boolean {
  const [first, second] = a.line <= b.line ? [a, b] : [b, a]
  if (second.line - first.end > 5) return false
  return lines.slice(first.end, second.line).every((line) => line.trim().length < NO_TEXT)
}

const ROMAN_DIGITS: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 }

function romanValue(s: string): number {
  let total = 0
  for (let i = 0; i < s.length; i++) {
    const value = ROMAN_DIGITS[s[i]]
    total += value < (ROMAN_DIGITS[s[i + 1]] ?? 0) ? -value : value
  }
  return total
}

/** Roman numerals alone on a line, counting up from I, with chapters between. */
function numerals(lines: readonly string[]): Heading[] {
  const all: Heading[] = []
  const counting: Heading[] = []
  let expected = 1
  let blankAbove = true
  let opens = true
  lines.forEach((raw, line) => {
    const title = raw.trim()
    const numeral = blankAbove && title.length <= 14 ? /^[_=*]*([IVXLC]{1,8})\.?[_=*]*$/.exec(title) : null
    if (numeral && !(lines[line + 1] ?? '').trim()) {
      const heading: Heading = { line, end: line + 1, title, level: 1, rule: 'roman-numeral', authored: false, opens }
      const value = romanValue(numeral[1])
      all.push(heading)
      if (value === expected || value === 1) {
        counting.push(heading)
        expected = value + 1
      }
    }
    blankAbove = title === ''
    if (title !== '') opens = false
  })
  if (counting.length < CONVENTION || counting.length < all.length * 0.6) return []
  const lengths = textAfter(counting, lines).sort((a, b) => a - b)
  return lengths[lengths.length >> 1] >= LONG_TEXT ? counting : []
}

/** Decide which found headings start a chapter; the rest come back `skipped`. */
export function refineHeadings(
  parts: readonly { name: string; text: string }[],
  found: readonly Heading[][],
  warn: Warn,
): Heading[][] {
  const texts = parts.map((part) => part.text.split('\n'))
  const plausible = found.map((headings, i) => headings.filter((h) => h.authored || !inProse(h, texts[i])))
  const chapterHeadings = plausible.flat().filter((h) => h.authored || /^(?:chapter-word|cjk-chapter|act-scene)$/.test(h.rule)).length

  return plausible.map((headings, i) => {
    const lines = texts[i]
    const guesses = headings.filter((h) => !h.authored)
    const contents = findContentsPage(lines)
    const numbered = !contents && parts.length === 1 ? numerals(lines) : []
    const useNumerals = numbered.length > chapterHeadings

    let kept = guesses.filter((h) => {
      if (h.rule === 'numbered-only') return !useNumerals
      if (h.rule !== 'allcaps-short') return true
      // a caps line that opens a file is that file's heading
      if (h.opens && parts.length > 1) return true
      return !useNumerals && chapterHeadings < CONVENTION && !SIGNATURE.test(h.title) && !NEVER_A_CHAPTER.test(words(h.title).join(' '))
    })
    for (const check of [repeatedLists, withoutText]) {
      const drop = check(kept, lines)
      kept = kept.filter((h) => !drop.has(h))
    }
    if (useNumerals) kept.push(...numbered)

    const authored = headings.filter((h) => h.authored)
    if (contents) {
      const listed = contents.chapters.filter((c) => !authored.some((h) => h.line >= c.line && h.line < c.end))
      kept = kept.filter(
        (h) =>
          h.line >= contents.end &&
          !/^(?:allcaps-short|numbered-only)$/.test(h.rule) &&
          !contents.chapters.some((c) => besides(c, h, lines)),
      )
      kept.push(
        ...listed.map((c) => ({
          ...c,
          title: canonicalTitle(c.title),
          level: 1,
          rule: 'contents',
          authored: false,
          opens: false,
        })),
      )
    }
    kept.push(...authored)

    const taken = new Set(kept.flatMap((h) => Array.from({ length: h.end - h.line }, (_, k) => h.line + k)))
    const skipped = guesses.filter((h) => !taken.has(h.line)).map((h) => ({ ...h, skipped: true }))
    if (skipped.length > 0) {
      const at = skipped.slice(0, 10).map((h) => h.line + 1).join(', ')
      warn(
        'headings_skipped',
        `${skipped.length} line(s) look like headings but start no chapter: ${at}${skipped.length > 10 ? ', …' : ''}`,
        parts[i].name,
      )
    }
    return [...kept, ...skipped].sort((a, b) => a.line - b.line)
  })
}
