// Titles that nothing but the page shows: a short line below a gap wider than
// between paragraphs, in any language. A book keeps to one gap for its chapters,
// so what counts is not the line but whether that gap nearly always has a title
// below it.
import { canonicalTitle, type Heading } from './split'

/** Fewer say nothing about a book. */
const ENOUGH = 3
/** More empty lines than this are all the same: a wide gap. */
const WIDEST = 6
/** Of the wide gaps, this many must have a title below them; between paragraphs
 *  two empty lines are common, so there more. */
const SHARE = 0.8
const NARROW_SHARE = 0.9
const TITLE_LINES = 3
const TITLE_LENGTH = 120
/** Characters of text a chapter has, and usually has. */
const TEXT = 200
const USUAL_TEXT = 1000
/** Pieces of this size are chapters rather than their sections. */
const CHAPTER_TEXT = 3000
/** A dedication or an advertisement is this much shorter than the chapters. */
const TINY = 0.1
/** One chapter with this much of the book is several. */
const HOLE = 0.35

interface Block {
  line: number
  end: number
  /** Empty lines above. */
  gap: number
  length: number
  isTitle: boolean
}

function blocksOf(lines: readonly string[]): Block[] {
  const blocks: Block[] = []
  let gap = 0
  for (let line = 0; line < lines.length; ) {
    if (lines[line].trim() === '') {
      gap++
      line++
      continue
    }
    let end = line
    let length = 0
    for (; end < lines.length && lines[end].trim() !== ''; end++) length += lines[end].trim().length + 1
    const text = end - line <= TITLE_LINES && length <= TITLE_LENGTH + 1 ? lines.slice(line, end).join(' ').trim() : ''
    // `* * *` divides scenes, `[Illustration]` is no text
    const isMark = text !== '' && (!/[\p{L}\p{N}]/u.test(text) || /^\[[^\]]*\]$/.test(text))
    if (!isMark) blocks.push({ line, end, gap: Math.min(gap, WIDEST), length, isTitle: text !== '' && !/^\p{Ll}/u.test(text) })
    gap = 0
    line = end
  }
  return blocks
}

interface Title extends Block {
  /** Characters up to the next. */
  text: number
}

/** The titles below gaps of `gap` lines or more, if those have titles below them. */
function titlesBelow(blocks: readonly Block[], gap: number): Title[] {
  const titles: Title[] = []
  let places = 0
  let at: Title | undefined
  const close = () => {
    if (!at || at.text < TEXT) return // a title page, a list
    places++
    if (at.isTitle) titles.push(at)
  }
  blocks.forEach((block, i) => {
    if (block.gap >= gap && i > 0) {
      close()
      at = { ...block, text: 0 }
    } else if (at) at.text += block.length
  })
  close()
  if (titles.length < ENOUGH || titles.length < places * (gap === 2 ? NARROW_SHARE : SHARE)) return []
  const usual = titles.map(({ text }) => text).sort((a, b) => a - b)[titles.length >> 1]
  return titles.filter(({ text }) => text >= usual * TINY)
}

const LAST_WORDS = /^\P{L}*(?:the end|end|finis|fin|fine|ende|einde|fim|slut|loppu|v[eé]ge|koniec|konec|fino|τ[εέ]λο[σς]|конец|кінець)\P{L}*$/iu
const NO_CHAPTER =
  /^\P{L}*(?:transcriber|contents|index\b|errata|footnotes?|the end|illustrat|by\s|page\P{L}*$|table des mati|inhalt|[ií]ndice|sommaire|tabla de|[ií]ndex|inneh[åa]ll|indhold|inhoud|sis[äa]llys|tartalom|spis tre|obsah|περιεχ|содержание|оглавление)/iu

/** The headings, and the titles that share the look of them or fill their holes.
 *  `hasWords`: the chapters are marked by a word, so a date is only a date. */
export function withSpacedTitles(headings: readonly Heading[], lines: readonly string[], hasWords: boolean): Heading[] {
  const blocks = blocksOf(lines)
  const total = blocks.reduce((sum, { length }) => sum + length, 0)
  const before = [0]
  for (const line of lines) before.push(before[before.length - 1] + line.trim().length)
  const lengthFrom = (from: number, to: number) => before[to] - before[from]
  const places = headings.map(({ line }) => line)
  const largest = Math.max(...[0, ...places].map((from, i, all) => lengthFrom(from, all[i + 1] ?? lines.length)))

  let found: Title[] = []
  for (let gap = WIDEST; gap >= 2; gap--) {
    const titles = titlesBelow(blocks, gap)
    if (titles.length < ENOUGH || total / titles.length < USUAL_TEXT) continue
    if (headings.length < ENOUGH) {
      // the widest gap that has them, and narrower ones while the pieces stay large
      if (found.length > 0 && total / titles.length < CHAPTER_TEXT) break
      found = titles
      continue
    }
    const shared = headings.filter(({ line }) => titles.some((title) => line >= title.line && line < title.end)).length
    const isTheirLook = shared >= headings.length * 0.8
    if (isTheirLook || (largest > total * HOLE && titles.length >= headings.length * 2)) {
      found = titles.length > shared ? titles : []
      break // below narrower gaps are the sections of these chapters
    }
  }
  if (found.length === 0) return [...headings]

  const lastWords = lines.reduce((last, line, i) => (line.length < 40 && LAST_WORDS.test(line) ? i : last), -1)
  const end = lastWords > lines.length * 0.6 ? lastWords : lines.length
  // Only added, and not beside a heading: a title may take several lines.
  const isApart = ({ line, end }: Title) =>
    headings.every((h) => (h.end <= line ? lengthFrom(h.end, line) >= TEXT : h.line >= end && lengthFrom(end, h.line) >= TEXT))
  const added = found.flatMap((title): Heading[] => {
    const text = canonicalTitle(lines.slice(title.line, title.end).join(' '))
    if (title.line >= end || NO_CHAPTER.test(text) || (hasWords && /\p{Nd}/u.test(text)) || !isApart(title)) return []
    return [{ line: title.line, end: title.end, title: text, level: 1, rule: 'spacing', authored: false, opens: false }]
  })
  return [...headings, ...added].sort((a, b) => a.line - b.line)
}
