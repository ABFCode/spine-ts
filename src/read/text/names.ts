// The names of numbered chapters: "I", and "The House by the River" on a line of its
// own below it. A book that names its chapters names nearly all of them.
import { CHAPTER_WORD, PART_WORD } from '../../headingWords'
import { BYLINE, canTitle, FURNITURE, isSentence, isTitleCase, NO_CHAPTER } from './spacing'
import { canonicalTitle, type Heading } from './split'

/** Fewer say nothing about a book. */
const ENOUGH = 3
/** This many of the numbers must have a name below them. */
const SHARE = 0.7
/** Empty lines between a number and its name. */
const APART = 3
const NAME_LINES = 3
const NAME_LENGTH = 120
/** A line this long goes on in the next because it is full. */
const FULL_LINE = 50
/** What a contents page says about a chapter is shorter than any chapter. */
const SUMMARY = 1500

const NUMBERED = /^(?:roman-numeral|numbered-only|chapter-word|chapter-other|part-word|cjk-chapter|cjk-volume)$/
/** "I.", "7", "CHAPTER IV", "Erstes Kapitel", "第三章" */
function isBare({ rule, title, authored }: Heading): boolean {
  if (authored || !NUMBERED.test(rule)) return false
  if (/\p{sc=Han}/u.test(title)) return !/\s\S/.test(title) && title.length <= 8
  const number = (CHAPTER_WORD.exec(title) ?? PART_WORD.exec(title))?.[0]
  if (number !== undefined) return !/[\p{L}\p{N}]/u.test(title.slice(number.length))
  return (title.match(/[\p{L}\p{N}]+/gu) ?? []).length <= 2
}

/** The empty lines that most paragraphs of a text have between them. */
function usualGap(lines: readonly string[]): number {
  const times: number[] = []
  let gap = 0
  for (const line of lines) {
    if (line.trim() === '') gap++
    else {
      if (gap > 0) times[gap] = (times[gap] ?? 0) + 1
      gap = 0
    }
  }
  return times.reduce((most, count, size) => (count > (times[most] ?? 0) ? size : most), 0)
}

/** The first block from a line on, and how many empty lines are above and below it. */
function blockAt(from: number, lines: readonly string[]): { line: number; end: number; above: number; below: number } {
  let line = from
  while (line < lines.length && line - from <= APART && lines[line].trim() === '') line++
  let end = line
  while (end < lines.length && end - line <= NAME_LINES && lines[end].trim() !== '') end++
  let next = end
  while (next < lines.length && next - end <= APART && lines[next].trim() === '') next++
  return { line, end, above: line - from, below: next - end }
}

/** The name below a number: a title with an empty line and then text under it. */
function nameBelow(h: Heading, next: Heading | undefined, lines: readonly string[], usual: number): { end: number; name: string } | undefined {
  const { line, end, below } = blockAt(h.end, lines)
  if (end === line || end - line > NAME_LINES) return undefined
  let last = end
  if (below <= usual) {
    // "At the Shore." and "(May 29 to June 1.)", and only then a wider gap
    const second = blockAt(end, lines)
    if (second.below > usual && second.end === second.line + 1 && /^\s*\(.*\)\s*$/.test(lines[second.line])) last = second.end
  }
  const isApart = below > usual || last > end // more than paragraphs are
  if (next && next.line <= last) last = end
  if (next && next.line <= last) return undefined
  const name = canonicalTitle(lines.slice(line, last).join(' '))
  const letters = name.match(/\p{L}/gu)?.length ?? 0
  if (name.length > NAME_LENGTH || letters < name.replace(/\s/g, '').length / 2 || /^[[(].*[\])]$/.test(name)) return undefined
  if (NO_CHAPTER.test(name) || FURNITURE.test(name) || BYLINE.test(name)) return undefined
  // Lines that end early are verses, or a saying and who said it.
  const rows = lines.slice(line, end).map((row) => row.trim())
  if (rows.some((row) => /^[—–-]/.test(row))) return undefined
  if (!isApart && !isTitleCase(name) && rows.slice(0, -1).some((row) => row.length < FULL_LINE)) return undefined
  // Between paragraphs, what ends like a sentence is one.
  const isTitle = isApart ? canTitle(name, 1) : canTitle(name, end - line) && !isSentence(name)
  if (!isTitle) return undefined
  // what has no text under it is the text
  let length = 0
  for (let i = last; i < (next?.line ?? lines.length) && length <= name.length; i++) length += lines[i].trim().length
  return length > name.length ? { end: last, name } : undefined
}

const PAGE = /^(?:pages?|pag\.?|seite|p[aá]g(?:ina)?s?\.?|sid(?:a|an|e|or)?\.?|bladz(?:ijde)?\.?|blz\.?|sivu)$/i

/** Chapters of a printed contents page: the name below each number ends with a page. */
export function pagedEntries(headings: readonly Heading[], lines: readonly string[]): Set<Heading> {
  const usual = usualGap(lines)
  let run: { h: Heading; page: number }[] = []
  const listed = new Set<Heading>()
  const finish = () => {
    // "Day 1", "Day 2", "Day 3" are names, and count
    const counts = run.filter(({ page }, i) => i > 0 && page - run[i - 1].page <= 1).length
    if (run.length >= ENOUGH && counts < run.length / 2) for (const { h } of run) listed.add(h)
    run = []
  }
  headings.filter(isBare).forEach((h, i, numbers) => {
    const next = numbers[i + 1]
    const name = nameBelow(h, next, lines, usual)?.name
    // the first entry may have the head of the column below it
    const page = PAGE.test(name ?? '') ? 0 : Number(/\D[\s.…]+(\d{1,4})$/.exec(name ?? '')?.[1] ?? NaN)
    if (!(page >= (run.at(-1)?.page ?? 0))) finish()
    if (page >= 0) run.push({ h, page })
    // a chapter of its own; or the last entry, and the book begins
    if (textBetween(lines, h.end, next?.line ?? lines.length) > SUMMARY) {
      if (run.length < ENOUGH) run = []
      finish()
    }
  })
  finish()
  return listed
}

function textBetween(lines: readonly string[], from: number, to: number): number {
  let length = 0
  for (let i = from; i < to && length <= SUMMARY; i++) length += lines[i].trim().length
  return length
}

/** A title without the marks around it, which show bold and italics in plain text
 *  ("=I.=", "**The End**"), and without a bar behind it ("Chapter 5 =====").  */
export function unmarked(title: string): string {
  const mark = title[0]
  let end = title.length
  if ('_=*#~+'.includes(mark)) {
    let from = 0
    while (from < end && title[from] === mark) from++
    while (end > from && title[end - 1] === mark) end--
    const inner = title.slice(from, end).trim()
    return end < title.length && inner !== '' && !inner.includes(mark) ? inner : title
  }
  const last = title[end - 1]
  if (!'_=*#~+-'.includes(last)) return title
  while (end > 0 && title[end - 1] === last) end--
  return title.length - end >= 3 && end > 0 ? title.slice(0, end).trim() : title
}

/** The headings of each part of a book, named by the titles below their numbers. The
 *  book as a whole shows whether it names its chapters. */
export function withNames(parts: readonly (readonly Heading[])[], texts: readonly (readonly string[])[]): Heading[][] {
  const names = new Map<Heading, { end: number; name: string }>()
  let bare = 0
  parts.forEach((headings, part) => {
    if (!headings.some(isBare)) return
    const usual = usualGap(texts[part])
    headings.forEach((h, i) => {
      if (!isBare(h)) return
      bare++
      const found = nameBelow(h, headings[i + 1], texts[part], usual)
      if (found) names.set(h, found)
    })
  })
  // the same words below many numbers are no names, but a header or a place
  const different = new Set([...names.values()].map(({ name }) => name.toLowerCase())).size
  const isHabit = names.size >= ENOUGH && names.size >= bare * SHARE && different >= names.size * SHARE
  return parts.map((headings) => headings.map((h) => {
    if (h.authored) return h
    const number = unmarked(h.title)
    const found = isHabit ? names.get(h) : undefined
    return found ? { ...h, end: found.end, title: `${number}${/\p{P}$|\p{sc=Han}/u.test(number) ? ' ' : ': '}${unmarked(found.name)}` } : { ...h, title: number }
  }))
}
