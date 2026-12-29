// The chapter list an app can show, let a person edit, and hand back.
import { SpineError } from '../../errors'
import type { NormalizedPart } from './input'
import { MD_HEADING_RULE, type HeadingRule } from './rules'
import { canonicalTitle, findHeadings, type Heading } from './split'

/** Where one chapter starts. Plain JSON. */
export interface ChapterChoice {
  title: string
  /** Line of the heading, from 1, in the decoded text (after boilerplate is
   *  stripped, when that is on). */
  line: number
  /** Which part of the input, from 0. Default 0. */
  part?: number
  /** Lines the heading takes up, which the title replaces. 0 starts a chapter
   *  before `line` with a title that is not in the text. Default 1. */
  lines?: number
  /** Heading level, 1–6. Default 1. */
  level?: number
  /** False leaves the line as ordinary text. Default true. */
  include?: boolean
  /** The heading as it stands in the text. When present it is checked, so a
   *  list made from another text or other options is refused. */
  heading?: string
  /** What found it. */
  rule?: string
}

/** One entry of `findChapters`: every line that looks like a heading. */
export interface FoundChapter extends Required<ChapterChoice> {
  /** The start of the text that follows. */
  excerpt: string
}

const EXCERPT = 120

const textOf = (lines: readonly string[], from: number, to: number) => canonicalTitle(lines.slice(from, to).join(' '))

/** The lines with text, ready to compare. */
const filledLines = (lines: readonly string[]) =>
  lines.map((line, at) => ({ at, text: canonicalTitle(line) })).filter(({ text }) => text !== '')

/** textOf() === heading, without reading a long range for a short heading. */
function isTextOf(heading: string, filled: ReturnType<typeof filledLines>, from: number, to: number): boolean {
  let low = 0
  for (let high = filled.length; low < high; ) {
    const mid = (low + high) >> 1
    if (filled[mid].at < from) low = mid + 1
    else high = mid
  }
  let read = ''
  for (; filled[low]?.at < to && read.length <= heading.length; low++) read += (read && ' ') + filled[low].text
  return read === heading
}

export function toFoundChapters(parts: readonly NormalizedPart[], headings: readonly Heading[][]): FoundChapter[] {
  return parts.flatMap((part, i) => {
    const lines = part.text.split('\n')
    return headings[i].map((h) => {
      let excerpt = ''
      for (let k = h.end; k < lines.length && excerpt.length < EXCERPT; k++) {
        // a long line is cut first, but never through an emoji
        excerpt += ` ${canonicalTitle(lines[k].trim().slice(0, 5000).replace(/[\ud800-\udbff]$/, ''))}`
      }
      return {
        title: h.title,
        line: h.line + 1,
        part: part.index,
        lines: h.end - h.line,
        level: h.level,
        include: !h.skipped,
        heading: textOf(lines, h.line, h.end),
        rule: h.rule,
        // by character, so an emoji is never cut in half
        excerpt: [...canonicalTitle(excerpt)].slice(0, EXCERPT).join('').trimEnd(),
      }
    })
  })
}

const invalid = (message: string) => new SpineError('invalid_input', message)

/** Check a chapter list against the text it is for. */
export function headingsFromChoices(
  parts: readonly NormalizedPart[],
  choices: readonly ChapterChoice[],
  rules: readonly HeadingRule[] = [],
): Heading[][] {
  const linesOf = new Map(parts.map((part) => [part.index, part.text.split('\n')]))
  const places = Array.from(choices, (choice, i) => {
    const at = `chapters[${i}]`
    if (typeof choice !== 'object' || choice === null) throw invalid(`${at} must be an object`)
    const { title, line, part = 0, lines: span = 1, level = 1, include = true, rule = 'chosen', heading } = choice
    for (const [name, value] of Object.entries({ line, part, lines: span, level })) {
      if (!Number.isInteger(value)) throw invalid(`${at}: ${name} must be a whole number`)
    }
    for (const [name, value] of Object.entries({ title, rule, heading: heading ?? '' })) {
      if (typeof value !== 'string') throw invalid(`${at}: ${name} must be a string`)
    }
    if (heading === null) throw invalid(`${at}: heading must be a string`)
    if (typeof include !== 'boolean') throw invalid(`${at}: include must be true or false`)
    if (level < 1 || level > 6) throw invalid(`${at}: level must be 1 to 6, got ${level}`)
    const lines = linesOf.get(part)
    if (!lines) throw invalid(`${at}: the input has no part ${part} with text`)
    if (line < 1 || span < 0 || line > lines.length || line - 1 + span > lines.length) {
      throw invalid(`${at}: line ${line} (${span} long) is outside the text`)
    }
    return { at, title, level, rule, heading, include, part, lines, line: line - 1, end: line - 1 + span }
  })

  const byPart = new Map(parts.map((part) => [part.index, [] as typeof places]))
  for (const place of places) if (place.include) byPart.get(place.part)!.push(place)
  for (const list of byPart.values()) {
    list.sort((a, b) => a.line - b.line || a.end - b.end)
    list.forEach((place, k) => {
      if (k > 0 && place.line < list[k - 1].end) throw invalid(`chapters: two of them use line ${place.line + 1}`)
    })
  }

  // only lists that carry their headings are compared with the text
  const filledOf = new Map(places.some(({ heading }) => heading !== undefined) ? [...linesOf].map(([part, lines]) => [part, filledLines(lines)]) : [])
  for (const { at, heading, part, line, end } of places) {
    // with no line of its own, there is nothing to compare
    if (heading === undefined || end === line || isTextOf(heading, filledOf.get(part)!, line, end)) continue
    throw invalid(`${at}: line ${line + 1} is not "${heading.slice(0, 60)}"; use the text and options the list was made from`)
  }

  // The first heading may be the book's title (see textToSpec), unless it was
  // renamed, or one before it was left out: then it is a chapter.
  const first = parts.flatMap((part) => byPart.get(part.index)!)[0]
  const wasRenamed = (title: string) => {
    const found = findHeadings(parts, [...rules, MD_HEADING_RULE], () => {})
    const at = found.findIndex((headings) => headings.length > 0)
    return parts[at]?.index !== first.part || found[at][0].line !== first.line || found[at][0].title !== title
  }

  return parts.map((part) =>
    byPart.get(part.index)!.map((place): Heading => {
      const { line, end, level, rule } = place
      // a cleared title falls back to the heading, or its words would vanish
      const title = canonicalTitle(place.title) || textOf(place.lines, line, end)
      const renamed = place === first && rule === MD_HEADING_RULE.name && wasRenamed(title)
      return { line, end, title, level, rule: renamed ? 'chosen' : rule, authored: true, opens: false }
    }),
  )
}
