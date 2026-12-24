// The chapter list an app can show, let a person edit, and hand back.
import { SpineError } from '../../errors'
import type { NormalizedPart } from './input'
import { canonicalTitle, type Heading } from './split'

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

export function toFoundChapters(parts: readonly NormalizedPart[], headings: readonly Heading[][]): FoundChapter[] {
  return parts.flatMap((part, i) => {
    const lines = part.text.split('\n')
    return headings[i].map((h) => {
      let excerpt = ''
      for (let k = h.end; k < lines.length && excerpt.length < EXCERPT; k++) excerpt += ` ${lines[k].trim().slice(0, EXCERPT * 4)}`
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
        excerpt: [...canonicalTitle(excerpt)].slice(0, EXCERPT).join(''),
      }
    })
  })
}

const invalid = (message: string) => new SpineError('invalid_input', message)

/** Check a chapter list against the text it is for. */
export function headingsFromChoices(parts: readonly NormalizedPart[], choices: readonly ChapterChoice[]): Heading[][] {
  const byPart = new Map(parts.map((part) => [part.index, [] as Heading[]]))
  const linesOf = new Map(parts.map((part) => [part.index, part.text.split('\n')]))
  choices.forEach((choice, i) => {
    if (typeof choice !== 'object' || choice === null) throw invalid(`chapters[${i}] must be an object`)
    if (choice.include === false) return
    const { title, line, part = 0, lines: span = 1, level = 1, rule = 'chosen' } = choice
    const at = `chapters[${i}]`
    const lines = linesOf.get(part)
    if (!lines) throw invalid(`${at}: the input has no part ${part} with text`)
    if (typeof title !== 'string') throw invalid(`${at}: title must be a string`)
    if (!Number.isInteger(line) || !Number.isInteger(span) || line < 1 || span < 0 || line - 1 + span > lines.length || line > lines.length) {
      throw invalid(`${at}: line ${line} (${span} long) is outside the text`)
    }
    if (!Number.isInteger(level) || level < 1 || level > 6) throw invalid(`${at}: level must be 1 to 6, got ${level}`)
    const start = line - 1
    const heading = textOf(lines, start, start + span)
    if (choice.heading !== undefined && typeof choice.heading !== 'string') throw invalid(`${at}: heading must be a string`)
    if (choice.heading !== undefined && span > 0 && choice.heading !== heading) {
      throw invalid(`${at}: line ${line} is not "${choice.heading.slice(0, 60)}"; use the text and options the list was made from`)
    }
    // a cleared title falls back to the heading, or its words would vanish
    byPart.get(part)!.push({
      line: start, end: start + span, title: canonicalTitle(title) || heading, level, rule, authored: true, opens: false,
    })
  })
  return parts.map((part) => {
    const list = byPart.get(part.index)!.sort((a, b) => a.line - b.line || a.end - b.end)
    list.forEach((h, k) => {
      if (k > 0 && h.line < list[k - 1].end) throw invalid(`chapters: two of them use line ${h.line + 1}`)
    })
    return list
  })
}
