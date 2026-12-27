// The names of numbered chapters: "I", and "The House by the River" on a line of its
// own below it. A book that names its chapters names nearly all of them.
import { CHAPTER_WORD, PART_WORD } from '../../headingWords'
import { BYLINE, canTitle, isCapitals, isSentence, isTitleCase, NO_CHAPTER } from './spacing'
import { namesPart } from './rules'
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
/** What people who post serials write above a chapter */
const NOTE = /^\P{L}*(?:(?:a\s?\/\s?n|t\s?\/\s?n|tl|tbc|(?:author|translator|editor)['’]?s?['’]? (?:note|corner))(?!\p{L})|to be continued|(?:next|previous) chapter|(?:thanks|thank you|sorry) for (?:reading|the|your|being))/iu
/** Name and who said it */
const isSource = (row: string): boolean => isCapitals(row) || (row.length > 2 && row.startsWith('_') && row.endsWith('_'))

const NUMBERED = /^(?:roman-numeral|numbered-only|chapter-word|chapter-other|part-word|cjk-chapter|cjk-volume)$/
/** Rules that find titles without a number. */
const LISTED = /^(?:contents|allcaps-short)$/
/** "I.", "7", "CHAPTER IV", "Erstes Kapitel", "第三章" */
const isBare = (h: Heading): boolean => !h.authored && NUMBERED.test(h.rule) && hasOnlyNumber(h.title)
/** The same where the contents page listed it. */
const isNumber = (h: Heading): boolean => isBare(h) || (!h.authored && h.rule === 'contents' && (CHAPTER_WORD.test(h.title) || PART_WORD.test(h.title) || /^[\divxlc]+\.?$/i.test(h.title)) && hasOnlyNumber(h.title))

function hasOnlyNumber(title: string): boolean {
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

interface Name {
  end: number
  name: string
  /** It ends like a sentence between paragraphs: a name only where names do. */
  isDoubtful: boolean
}

/** The name below a number: a title with an empty line and then text under it. */
function nameBelow(h: Heading, next: Heading | undefined, lines: readonly string[], usual: number): Name | undefined {
  const { line, end, below } = blockAt(h.end, lines)
  if (end === line || end - line > NAME_LINES) return undefined
  if (lines.slice(line, end).some((row) => row.length > NAME_LENGTH * 2)) return undefined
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
  if (name.endsWith(':') || NO_CHAPTER.test(name) || NOTE.test(name) || (!isCapitals(name) && BYLINE.test(name))) return undefined
  // Lines that end early are verses, or a saying and who said it.
  const rows = lines.slice(line, end).map((row) => row.trim())
  if (rows.some((row) => /^[—–-]/.test(row)) || (rows.length > 1 && !isCapitals(name) && isSource(rows[rows.length - 1]))) return undefined
  if (!isApart && !isTitleCase(name) && rows.slice(0, -1).some((row) => row.length < FULL_LINE)) return undefined
  // Between paragraphs, what ends like a sentence is one.
  const isDoubtful = !isApart && isSentence(name)
  if (!canTitle(name, isApart || isDoubtful ? 1 : end - line) || (isDoubtful && !isTitleCase(name))) return undefined
  // what has no text under it is the text
  let length = 0
  for (let i = last; i < (next?.line ?? lines.length) && length <= name.length; i++) length += lines[i].trim().length
  return length > name.length ? { end: last, name, isDoubtful } : undefined
}

/** Above the page numbers of a list */
export const PAGE = /^(?:pages?|pag\.?|seite|p[aá]g(?:ina)?s?\.?|sid(?:a|an|e|or)?\.?|bladz(?:ijde)?\.?|blz\.?|sivu)$/i

const keyOf = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** "The Mill       12" or "The Mill....12" */
function hasPageColumn(row: string): boolean {
  const line = row.trim()
  const from = line.length - (/\d{1,4}$/.exec(line)?.[0].length ?? line.length)
  let gap = from
  while (gap > 0 && /[\s.…]/.test(line[gap - 1])) gap--
  return gap > 0 && /\s\s|[.…][.…]/.test(line.slice(gap, from))
}

/** Chapters of a printed contents page: the name below each number ends with a page.
 *  "The Year 1812" does so as well; but pages stand in a column of their own, or the
 *  names come again without them. */
export function pagedEntries(headings: readonly Heading[], lines: readonly string[]): Set<Heading> {
  const listed = new Set<Heading>()
  const own = headings.filter((h) => !h.authored)
  if (own.length < ENOUGH) return listed
  const usual = usualGap(lines)
  let known: Set<string> | undefined
  const isKnown = (name: string): boolean => {
    known ??= new Set(lines.filter((line) => line.length <= NAME_LENGTH).map(keyOf))
    return known.has(keyOf(name))
  }
  let run: { h: Heading; page: number; title: string; isColumn: boolean }[] = []
  const finish = () => {
    const entries = run.filter(({ page }) => page > 0)
    const isSure = ({ title, isColumn }: (typeof run)[number]) => isColumn || (title !== '' && isKnown(title))
    if (run.length >= ENOUGH && entries.filter(isSure).length > entries.length / 2) for (const { h } of run) listed.add(h)
    run = []
  }
  own.forEach((h, i) => {
    const isNumber = isBare(h)
    const found = isNumber ? nameBelow(h, own.slice(i + 1, i + 4).find(isBare), lines, usual) : { name: h.title, end: h.end }
    // the first entry may have the head of the column below it
    const { line, end } = blockAt(h.end, lines)
    const isHead = isNumber && end === line + 1 && PAGE.test(lines[line].trim())
    const [, title = '', page = isHead ? '0' : ''] = (found && found.name.length <= NAME_LENGTH && /^(.*?[^\s.…])[\s.…]+(\d{1,4})$/.exec(found.name)) || []
    if (page === '' && !isNumber) return // it may stand between the entries
    if (page === '' || Number(page) < (run.at(-1)?.page ?? 0)) finish()
    if (page === '') return
    const isColumn = title !== '' && lines.slice(isNumber ? h.end : h.line, found!.end).some(hasPageColumn)
    run.push({ h, page: Number(page), title, isColumn })
  })
  finish()
  return listed
}

const MARKS = '_=*#~+'

/** A title without the marks around it, which show bold and italics in plain text
 *  ("=I.=", "**The End**"), and without a bar behind it ("Chapter 5 =====").  */
export function unmarked(title: string): string {
  const mark = title[0]
  if (MARKS.includes(mark)) {
    const point = /[.,:]$/.exec(title)?.[0] ?? ''
    let [from, end] = [0, title.length - point.length]
    const last = end
    while (from < end && title[from] === mark) from++
    while (end > from && title[end - 1] === mark) end--
    const inner = title.slice(from, end).trim()
    return end < last && inner !== '' && !inner.includes(mark) ? inner + (/\p{P}$/u.test(inner) ? '' : point) : title
  }
  // but "To ----" and "Lines to ***" hide a name
  let end = title.length
  while (end > 0 && '=#~'.includes(title[title.length - 1]) && title[end - 1] === title[title.length - 1]) end--
  return title.length - end >= 3 && end > 0 ? title.slice(0, end).trim() : title
}

/** Number and name; one pair of marks may stand around both. */
function join(number: string, name: string): string {
  const mark = number[0]
  const isAround = MARKS.includes(mark) && name.endsWith(mark) && !number.slice(1).includes(mark) && !name.slice(0, -1).includes(mark)
  const [first, second] = isAround ? [number.slice(1), name.slice(0, -1)] : [unmarked(number), unmarked(name)]
  return `${first}${/\p{P}$|\p{sc=Han}/u.test(first) ? ' ' : ': '}${second}`
}

/** What a number looks like: those of one book look alike. */
const formOf = (number: string): string =>
  PART_WORD.test(number) ? 'part' : CHAPTER_WORD.test(number) ? 'chapter' : /^\d/.test(number) ? 'digits' : 'letters'

/** A number and, with only empty lines between, a title that was found as well: the
 *  contents page of the book lists them on two lines. They are one heading. */
function joinPairs(headings: readonly Heading[], lines: readonly string[]): readonly Heading[] {
  const numbers = headings.flatMap((h, i) => (isNumber(h) ? [i] : []))
  const isPart = (i: number) => formOf(headings[i].title) === 'part'
  // where a part has two titles below it, they are its chapters, and so is a single one
  const haveChapters = numbers.some((i, k) => isPart(i) && k + 1 < numbers.length && numbers[k + 1] - i > 2)
  const names = new Map<number, string>() // by the place of the number
  for (const i of numbers) {
    const [number, h, next] = [headings[i], headings[i + 1], headings[i + 2]] as (Heading | undefined)[]
    if (!number || !h || h.authored || !LISTED.test(h.rule) || isNumber(h) || namesPart(h.title) || h.title.length > NAME_LENGTH) continue
    if ((number.rule === 'contents') !== (h.rule === 'contents') || (next && !isNumber(next) && !namesPart(next.title))) continue
    if (h.line - number.end > APART || lines.slice(number.end, h.line).some((line) => line.trim() !== '')) continue
    if (!isPart(i) || !haveChapters) names.set(i, h.title)
  }
  // "THE ARGUMENT" below each number is no name
  if (new Set([...names.values()].map((name) => name.toLowerCase())).size < names.size * SHARE) return headings

  const out = headings.flatMap((h, i) => {
    const name = names.get(i)
    if (name !== undefined) return [{ ...h, end: headings[i + 1].end, title: join(h.title, name) }]
    return names.has(i - 1) ? [] : [h]
  })
  // the search for the listed titles may begin at the first name, below its number
  const first = out[0]
  const [form] = [...names.keys()].map((i) => formOf(headings[i].title))
  if (names.size >= ENOUGH - 1 && first.rule === 'contents' && !isNumber(first) && !namesPart(first.title)) {
    let line = first.line - 1
    while (line > 0 && first.line - line <= APART && lines[line].trim() === '') line--
    const number: Heading = { ...first, line, title: canonicalTitle(lines[line] ?? '') }
    // "1892" above "To the Reader" is the end of the title page
    if (isNumber(number) && formOf(number.title) === form) out[0] = { ...number, title: join(number.title, first.title) }
  }
  return out
}

/** The headings of each part of a book, named by the titles below their numbers. The
 *  book as a whole shows whether it names its chapters. */
export function withNames(found: readonly (readonly Heading[])[], texts: readonly (readonly string[])[]): Heading[][] {
  const parts = found.map((headings, part) => joinPairs(headings, texts[part]))
  const names = new Map<Heading, Name>()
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
  // "The Mill." is a name where most names end so
  const doubtful = [...names].filter(([, { isDoubtful }]) => isDoubtful)
  if (doubtful.length < names.size / 2) for (const [h] of doubtful) names.delete(h)
  // the same words below many numbers are no names, but a header or a place
  const different = new Set([...names.values()].map(({ name }) => name.toLowerCase())).size
  const isHabit = names.size >= ENOUGH && names.size >= bare * SHARE && different >= names.size * SHARE
  return parts.map((headings) => headings.map((h) => {
    if (h.authored) return h
    const found = isHabit ? names.get(h) : undefined
    return found ? { ...h, end: found.end, title: join(h.title, found.name) } : { ...h, title: unmarked(h.title) }
  }))
}
