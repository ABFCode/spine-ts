// Plain text as a book: its chapters, to show and correct, and a new book of them.
import { decodeText as decodeBytes } from '../../container'
import { isSpineError } from '../../errors'
import { asNewErrors, invalidArgument } from '../errors'
import { checkNames, firstOf } from '../spans'
import type { Problem } from '../types'
import type { NewBlock } from '../xhtml'
import { checkMetadata } from '../write/metadata'
import { bytesOf } from '../write/newBook'
import type { NewBook, NewChapter, NewMetadata } from '../write/newTypes'
import type { ChapterChoice } from '../../read/text/chapters'
import { stripGutenberg } from '../../read/text/boilerplate'
import { normalizeInput, normalizeText, type NormalizedPart } from '../../read/text/input'
import { announcesChapter, MD_HEADING_RULE } from '../../read/text/rules'
import { canonicalTitle } from '../../read/text/split'
import { headingsFor, textToSpec, titleFromPartName, type ChapterMode } from '../../read/text/textToSpec'

/** Several texts of one book, such as a file for each chapter, or all in one. */
export type TextSource = string | readonly { readonly name: string; readonly text: string }[]

export interface TextChapter {
  title: string
  /** The line it begins at, from 1. */
  line: number
  /** Of several texts, from 0. */
  textIndex?: number | undefined
  /** Lines from `line` on that the title stands for. Default: that line, if it says the same as `title`, else none. So nothing is lost or doubled. */
  headingLines?: number | undefined
  depth?: number | undefined
  /** False: looks like a chapter, but is none. Default true. */
  isChapter?: boolean | undefined
}

export interface FoundChapter {
  title: string
  line: number
  textIndex: number
  headingLines: number
  depth: number
  isChapter: boolean
  /** The first words below the title. */
  readonly excerpt: string
}

export interface FindOptions {
  /** Default 'auto': headings of any kind, a contents page, numbers that count up. 'markdown': only at `#`. 'texts': each text is one, by its name. A pattern: each line that it fits. */
  splitAt?: 'auto' | 'markdown' | 'blank_lines' | 'texts' | 'nowhere' | RegExp | undefined
  /** A corrected list from before, as `findChapters` gave it: its corrections are kept, also where lines have moved, and chapters that came since are added.
   *  Keep a line that is no chapter with `isChapter: false`, or it is found again. */
  previous?: readonly TextChapter[] | undefined
}

export interface BookFromTextOptions {
  metadata?: Partial<NewMetadata> | undefined
  /** The chapters of the book: these, without those that say `isChapter: false`. Default `findChapters(text)`.
   *  A line such as `# My Book` with all others below it is the title of the book instead, if `metadata` has none. */
  chapters?: readonly TextChapter[] | undefined
  /** 'join' puts wrapped lines together, 'keep' is for verse. Default 'join'. */
  lineBreaks?: 'join' | 'keep' | undefined
  /** Take away what Project Gutenberg puts before and behind a book. Default false. */
  removeGutenbergNotes?: boolean | undefined
}

/** Bytes to text. `problems` says how much could not be decoded. */
export function decodeText(bytes: Uint8Array | ArrayBuffer, options: { encoding?: string | undefined } = {}): { readonly text: string; readonly problems: readonly Problem[] } {
  checkNames('the options', options, ['encoding'])
  const { encoding } = options
  if (encoding !== undefined && typeof encoding !== 'string') invalidArgument('encoding must be a name such as gb18030')
  const given = bytesOf(bytes, 'decodeText')
  const problems: Problem[] = []
  if (given.length === 0) return { text: '', problems }
  try {
    const [part] = normalizeInput([{ name: 'text', bytes: given }], { encoding }, (code, message) => {
      problems.push({ code: 'decoding', severity: code === 'truncated_utf16' ? 'repaired' : 'lost', message: message.replace(' (see the encoding option)', '') })
    })
    return { text: part.text, problems }
  } catch (error) {
    if (isSpineError(error, 'empty_input')) return { text: normalizeText(decodeBytes(given)), problems }
    return asNewErrors(() => {
      throw error
    })
  }
}

function partsOf(source: TextSource): NormalizedPart[] {
  if (typeof source === 'string') return [{ name: '', text: normalizeText(source), index: 0 }]
  if (!Array.isArray(source)) invalidArgument('the text must be a string, or a list of { name, text }; for the bytes of a file see decodeText')
  return source.map((part: { name?: unknown; text?: unknown }, index) => {
    if (typeof part?.name !== 'string' || typeof part.text !== 'string') invalidArgument(`text ${index} must be { name, text }`)
    return { name: part.name, text: normalizeText(part.text), index }
  })
}

const hasText = ({ text }: { text: string }): boolean => /\S/.test(text)

const MODES = { auto: 'heuristic', markdown: 'headings', blank_lines: 'blank-runs', texts: 'per-part', nowhere: 'none' } as const
/** Blank lines that part two chapters, where nothing else does. */
const BLANK_LINES = 4

/** The chapters of a text. Show them, let a person correct them, and pass them to `bookFromText`. */
export function findChapters(text: TextSource, options: FindOptions = {}): readonly FoundChapter[] {
  checkNames('the options', options, ['splitAt', 'previous'])
  const { splitAt = 'auto', previous } = options
  const isPattern = Object.prototype.toString.call(splitAt) === '[object RegExp]'
  if (!isPattern && !Object.hasOwn(MODES, splitAt as string)) invalidArgument(`splitAt must be ${Object.keys(MODES).map((mode) => `'${mode}'`).join(', ')}, or a RegExp`)
  if (previous !== undefined && !Array.isArray(previous)) invalidArgument('previous must be a list of chapters')
  const parts = partsOf(text).filter(hasText)
  const chapters = findIn(parts, splitAt, previous)
  const linesOf = new Map(parts.map((part) => [part.index, part.text.split('\n')]))
  return chapters.map((one, i) => {
    // the words below a title are its own, not those of the next chapter
    const next = chapters[i + 1] as Found | undefined
    return { ...one, excerpt: excerptAt(linesOf.get(one.textIndex)!, one.line - 1 + one.headingLines, next?.textIndex === one.textIndex ? next.line - 1 : undefined) }
  })
}

/** What finds them needs no excerpts. */
type Found = Omit<FoundChapter, 'excerpt'>

function findIn(all: readonly NormalizedPart[], splitAt: NonNullable<FindOptions['splitAt']> = 'auto', previous?: FindOptions['previous']): readonly Found[] {
  const isPattern = typeof splitAt === 'object'
  const parts = all.filter(hasText)
  const found = parts.length === 0 ? [] : isPattern ? headingsIn(parts, { match: splitAt as RegExp }) : splitAt === 'auto' || splitAt === 'markdown' ? headingsIn(parts, MODES[splitAt]) : cutsIn(parts, splitAt as 'blank_lines')
  return previous ? merged(parts, found, previous) : found
}

function headingsIn(parts: readonly NormalizedPart[], mode: ChapterMode): Found[] {
  const headings = headingsFor(parts, { chapters: mode }, () => {})!
  /** Levels of headings around the one at hand; those left out may be deeper by any number. */
  const open: number[] = []
  return parts.flatMap((part, i) => headings[i].map(({ title, line, end, level, skipped }): Found => {
    let depth = 0
    if (!skipped) {
      while (open.length > 0 && open[open.length - 1] >= level) open.pop()
      depth = open.length
      open.push(level)
    }
    return { title, line: line + 1, textIndex: part.index, headingLines: end - line, depth, isChapter: !skipped }
  }))
}

/** Where there are no headings to go by. */
function cutsIn(parts: readonly NormalizedPart[], mode: 'blank_lines' | 'texts' | 'nowhere'): Found[] {
  const at = (part: NormalizedPart, line: number, title: string): Found => ({ title, line, textIndex: part.index, headingLines: 0, depth: 0, isChapter: true })
  if (mode === 'nowhere') return [at(parts[0], 1, '')]
  if (mode === 'texts') return parts.map((part, i) => at(part, 1, titleFromPartName(part.name) || `Part ${i + 1}`))
  return parts.flatMap((part) => {
    const lines = part.text.split('\n')
    const starts: number[] = []
    let blank = BLANK_LINES
    lines.forEach((line, i) => {
      if (line.trim() === '') blank++
      else {
        if (blank >= BLANK_LINES) starts.push(i)
        blank = 0
      }
    })
    return starts.map((line) => ({ part, line }))
  }).map(({ part, line }, i) => at(part, line + 1, `Chapter ${i + 1}`))
}

const EXCERPT = 120
function excerptAt(lines: readonly string[], from: number, to = lines.length): string {
  let excerpt = ''
  for (let i = from; i < to && excerpt.length < EXCERPT; i++) excerpt += ` ${canonicalTitle(lines[i].trim().slice(0, 5000).replace(/[\ud800-\udbff]$/, ''))}`
  return [...canonicalTitle(excerpt)].slice(0, EXCERPT).join('').trimEnd()
}

/** Try the nearest lines first, preferring the earlier one on a tie. */
function nearest<T>(sorted: readonly T[], line: number, at: (one: T) => number, fits: (one: T) => boolean): T | undefined {
  let right = firstOf(sorted.length, (i) => at(sorted[i]) >= line)
  let left = right - 1
  while (left >= 0 || right < sorted.length) {
    const takeLeft = right === sorted.length || (left >= 0 && line - at(sorted[left]) <= at(sorted[right]) - line)
    const one = takeLeft ? sorted[left--] : sorted[right++]
    if (fits(one)) return one
  }
  return undefined
}

/** The corrected list from before, on a text that may have changed since. */
function merged(parts: readonly NormalizedPart[], found: readonly Found[], previous: readonly TextChapter[]): Found[] {
  const linesOf = new Map(parts.map((part) => [part.index, part.text.split('\n')]))
  /** Lines by what stands in them, made for a text when one of its chapters has moved. */
  const places = new Map<number, Map<string, number[]>>()
  const placesIn = (index: number): Map<string, number[]> => {
    let known = places.get(index)
    if (!known) {
      known = new Map()
      for (const [i, line] of linesOf.get(index)!.entries()) {
        const key = canonicalTitle(line).slice(0, 30)
        if (key === '') continue
        const same = known.get(key)
        if (same) same.push(i)
        else known.set(key, [i])
      }
      places.set(index, known)
    }
    return known
  }
  const headings = new Map<string, Found>()
  const titles = new Map<string, Found[]>()
  for (const one of found) {
    const key = `${one.textIndex}:${one.line}`
    if (!headings.has(key)) headings.set(key, one)
    const title = `${one.textIndex}:${one.title}`
    const same = titles.get(title)
    if (same) same.push(one)
    else titles.set(title, [one])
  }
  const taken = new Set<string>()
  /** Of chapters that were found again: where they stood, and how far they have moved. */
  const moves = new Map<number, { line: number; by: number }[]>()
  const isFree = ({ textIndex, line }: Found) => !taken.has(`${textIndex}:${line}`)
  const keep = ({ title, line, textIndex = 0, depth = 0, isChapter = true }: TextChapter, at: number, headingLines: number): Found => {
    for (let i = 0; i < Math.max(1, headingLines); i++) taken.add(`${textIndex}:${at + i + 1}`)
    const move = { line, by: at + 1 - line }
    const same = moves.get(textIndex)
    if (!same) moves.set(textIndex, [move])
    else if (same[same.length - 1].line < line) same.push(move)
    else {
      const i = firstOf(same.length, (i) => same[i].line >= line)
      if (same[i].line !== line) same.splice(i, 0, move)
    }
    return { title, line: at + 1, textIndex, headingLines, depth, isChapter }
  }
  /** By the words below it, and the heading above those. */
  const byWords = (chapter: TextChapter): Found | undefined => {
    const { title, line, textIndex = 0 } = chapter
    const { excerpt } = chapter as Partial<FoundChapter>
    const lines = linesOf.get(textIndex)!
    if (excerpt === undefined) return undefined
    const headingLines = chapter.headingLines ?? defaultLines(title, lines[line - 1])
    const isThere = (at: number) => at >= 0 && at + headingLines <= lines.length && !taken.has(`${textIndex}:${at + 1}`) && sameStart(excerptAt(lines, at + headingLines), excerpt)
    if (isThere(line - 1)) return keep(chapter, line - 1, headingLines)
    // elsewhere its heading has to be there too, or words of the text would go as one
    const isHeading = (at: number) => headingLines === 0 || defaultLines(title, lines[at]) > 0 || headings.has(`${textIndex}:${at + 1}`)
    if (excerpt === '') return undefined
    const index = placesIn(textIndex)
    const starts = index.get(excerpt.slice(0, 30))
    // Nonblank lines and their preceding headings have the same order.
    // A repeated opening sentence can otherwise cost a full pass per chapter.
    const headingAt = (start: number) => {
      if (headingLines === 0) return start
      while (start > 0 && lines[start - 1].trim() === '') start--
      return start - headingLines
    }
    const fits = (start: number) => {
      const at = headingAt(start)
      return isThere(at) && isHeading(at)
    }
    let best: number | undefined
    if (starts) best = nearest(starts, line, headingAt, fits)
    else {
      // A short first line. Preserve the order of keys for equal distances.
      const groups: number[][] = []
      for (let n = 1; n < Math.min(30, excerpt.length); n++) {
        const group = index.get(excerpt.slice(0, n))
        if (group) groups.push(group)
      }
      for (const group of groups.sort((a, b) => a[0] - b[0])) {
        const next = nearest(group, line, headingAt, fits)
        if (next !== undefined && (best === undefined || Math.abs(headingAt(next) - line) < Math.abs(headingAt(best) - line))) best = next
      }
    }
    return best === undefined ? undefined : keep(chapter, headingAt(best), headingLines)
  }
  /** By its title, as it stands in the text. */
  const byTitle = (chapter: TextChapter): Found | undefined => {
    const { title, line, textIndex = 0 } = chapter
    const same = nearest(titles.get(`${textIndex}:${title}`) ?? [], line, (one) => one.line, isFree)
    return same && keep(chapter, same.line - 1, chapter.headingLines ?? same.headingLines)
  }
  /** By those around it: a title that a person changed, over words that were changed as well, or a chapter that a person added. */
  const byPlace = (chapter: TextChapter): Found | undefined => {
    const { title, line, textIndex = 0 } = chapter
    const lines = linesOf.get(textIndex)!
    // Use the last preceding correction, or the first following one.
    const same = moves.get(textIndex) ?? []
    const near = same[Math.max(0, firstOf(same.length, (i) => same[i].line > line) - 1)]
    const at = line - 1 + (near?.by ?? 0)
    const heading = headings.get(`${textIndex}:${at + 1}`)
    if (heading && isFree(heading)) return keep(chapter, at, chapter.headingLines ?? heading.headingLines)
    const { excerpt } = chapter as Partial<FoundChapter>
    const lineCount = chapter.headingLines ?? 0
    // a heading that only a person knows as one has moved with those around it
    if (excerpt && at >= 0 && at + lineCount <= lines.length && !taken.has(`${textIndex}:${at + 1}`) && sameStart(excerptAt(lines, at + lineCount), excerpt)) return keep(chapter, at, lineCount)
    return excerpt === undefined && at >= 0 && at < lines.length ? keep(chapter, at, chapter.headingLines ?? defaultLines(title, lines[at])) : undefined
  }
  previous.forEach(checkTextChapter)
  const kept: Found[] = []
  let left = previous.filter(({ textIndex = 0 }) => linesOf.has(textIndex))
  for (const find of [byWords, byTitle, byPlace]) {
    left = left.filter((chapter) => {
      const one = find(chapter)
      if (one) kept.push(one)
      return !one
    })
  }
  const added = found.filter(({ line, textIndex, headingLines }) => !Array.from({ length: Math.max(1, headingLines) }, (_, i) => `${textIndex}:${line + i}`).some((key) => taken.has(key)))
  return [...kept, ...added].sort((a, b) => a.textIndex - b.textIndex || a.line - b.line)
}

/** A text that has grown at the end says the same as far as it went. */
const sameStart = (now: string, before: string): boolean => now === before || (before.length < EXCERPT - 1 && before !== '' && now.startsWith(before))

const defaultLines = (title: string, line: string | undefined): number => (line !== undefined && squeeze(line) === squeeze(title) ? 1 : 0)
const squeeze = (text: string): string => canonicalTitle(text.replace(/^\s{0,3}#{1,6}\s+/, '')).toLowerCase()

function checkTextChapter(chapter: TextChapter, i: number): void {
  if (typeof chapter !== 'object' || chapter === null) invalidArgument(`chapter ${i} must be an object: { title, line }`)
  checkNames(`chapter ${i}`, chapter, ['title', 'line', 'textIndex', 'headingLines', 'depth', 'isChapter', 'excerpt'])
  const { title, line, textIndex = 0, headingLines = 0, depth = 0, isChapter = true } = chapter
  if (typeof title !== 'string') invalidArgument(`chapter ${i} needs a title`)
  if (!Number.isInteger(line) || line < 1) invalidArgument(`chapter ${i}: line must be a number from 1, got ${String(line)}`)
  for (const [name, value] of Object.entries({ textIndex, headingLines, depth })) if (!Number.isInteger(value) || value < 0) invalidArgument(`chapter ${i}: ${name} must be a number from 0, got ${String(value)}`)
  if (typeof isChapter !== 'boolean') invalidArgument(`chapter ${i}: isChapter must be true or false`)
}

/** A new book, to complete and write. Give it an identifier in `metadata`, so that it stays the same book when the text grows. */
export function bookFromText(text: TextSource, options: BookFromTextOptions = {}): NewBook {
  checkNames('the options', options, ['metadata', 'chapters', 'lineBreaks', 'removeGutenbergNotes'])
  const { metadata = {}, lineBreaks = 'join', removeGutenbergNotes = false } = options
  if (lineBreaks !== 'join' && lineBreaks !== 'keep') invalidArgument("lineBreaks must be 'join' or 'keep'")
  if (typeof removeGutenbergNotes !== 'boolean') invalidArgument('removeGutenbergNotes must be true or false')
  checkMetadata({ title: '', ...metadata })
  const parts = partsOf(text).map((part) => (removeGutenbergNotes ? { ...part, text: withoutNotes(part.text) } : part))
  const given = options.chapters ?? findIn(parts)
  if (!Array.isArray(given)) invalidArgument('chapters must be a list, such as findChapters gives')
  const linesOf = parts.map((part) => part.text.split('\n'))
  if (!parts.some(hasText)) return { metadata: { ...metadata, title: metadata.title || 'Untitled' }, chapters: [{ title: '', content: { text: '' } }] }

  const chapters = given.flatMap((chapter: TextChapter, i): (TextChapter & { headingLines: number; textIndex: number })[] => {
    checkTextChapter(chapter, i)
    const { line, textIndex = 0, title, isChapter = true } = chapter
    const lines = linesOf[textIndex] as string[] | undefined
    if (!lines) return invalidArgument(`chapter ${i}: there is no text ${textIndex}`)
    if (line > lines.length) invalidArgument(`chapter ${i} begins at line ${line}, and the text has ${lines.length}: is the list of another text? findChapters(text, { previous }) brings it up to date`)
    const headingLines = Math.min(chapter.headingLines ?? defaultLines(title, lines[line - 1]), lines.length - line + 1)
    // of what was taken away nothing is left to be a chapter
    const isEmpty = removeGutenbergNotes && lines.slice(line - 1, line - 1 + Math.max(1, headingLines)).every((one) => one.trim() === '')
    return isChapter && !isEmpty ? [{ ...chapter, headingLines, textIndex }] : []
  })
  chapters.sort((a, b) => a.textIndex - b.textIndex || a.line - b.line)
  // `# My Book` above all others is the title of the book, if no other is given; anything else in the list is a chapter
  const signsOf = ({ textIndex, line }: { textIndex: number; line: number }) => /^\s{0,3}(#{1,6})\s/.exec(linesOf[textIndex][line - 1])?.[1].length ?? 0
  const [top, ...others] = chapters
  const isAbove = top !== undefined && signsOf(top) > 0 && others.length > 0 && others.every(({ depth = 0 }) => depth > (top.depth ?? 0))
  // a first file of several that begins so is a chapter as the others are
  const isTop = isAbove || (top !== undefined && signsOf(top) === 1 && parts.length === 1 && !announcesChapter(top.title))
  const choices = chapters.map(({ title, line, textIndex, headingLines, depth = 0 }, i): ChapterChoice => ({
    // a title that was cleared is one that is not shown
    title: title.trim() === '' ? NO_TITLE : title,
    line,
    part: textIndex,
    lines: headingLines,
    // the first heading may be the title of the book: see `isBookTitle`
    // beside others of its kind, their length tells: see `isBookTitle`
    rule: isTop && (i === 0 || signsOf({ textIndex, line }) > 0) ? MD_HEADING_RULE.name : 'chosen',
    level: isTop && i === 0 ? 1 : isTop && signsOf({ textIndex, line }) > 0 ? signsOf({ textIndex, line }) : Math.min(6, depth + 1),
  }))
  const spec = asNewErrors(() => textToSpec(parts.map((part, i) => ({ name: part.name || `text-${i + 1}`, text: part.text || ' ', isNormal: true })), {
    chapters: choices,
    lineBreaks: lineBreaks === 'join' ? 'space' : 'preserve',
    metadata: metadata.title ? { title: metadata.title } : {},
  }))
  const derived = spec.metadata.title === 'text 1' || spec.metadata.title === 'text-1' ? 'Untitled' : spec.metadata.title
  const around: number[] = []
  // the title of the book is no chapter: then the first one is the second in the list
  let next = chapters.length - spec.chapters.filter(isTitled).length
  return {
    metadata: { ...metadata, title: metadata.title || derived },
    chapters: spec.chapters.map(({ title, content }): NewChapter => {
      const blocks = Array.isArray(content) ? content : undefined
      const heading = blocks?.[0]?.kind === 'heading' ? (blocks[0].inlines?.[0]?.text ?? '') : undefined
      if (heading === undefined || heading === NO_TITLE) {
        const rest = blocks?.slice(heading === undefined ? 0 : 1)
        const depth = heading === undefined ? 0 : depthOf(next++)
        // text before the first chapter is in no list
        return { title: '', ...(depth > 0 && { depth }), content: rest ? { blocks: rest.map(paragraph) } : { text: (content as { text: string }).text } }
      }
      const depth = depthOf(next++)
      return { title, ...(depth > 0 && { depth }), content: { blocks: blocks!.slice(1).map(paragraph) } }
    }),
  }

  function depthOf(i: number): number {
    const chapter = chapters[i] as TextChapter | undefined
    const depth = chapter?.depth ?? 0
    while (around.length > 0 && around[around.length - 1] >= depth) around.pop()
    around.push(depth)
    return around.length - 1
  }
}

/** Stands for a chapter whose title was cleared. */
const NO_TITLE = '\u2060untitled\u2060'
const isTitled = ({ content }: { content: unknown }): boolean => Array.isArray(content) && content[0]?.kind === 'heading'

const paragraph = ({ inlines = [] }: { inlines?: { text?: string }[] }): NewBlock => ({ kind: 'paragraph', inlines: inlines.map(({ text = '' }) => ({ kind: 'text', text })) })

/** The same lines, those of the notes empty: so the numbers of all others stay. */
function withoutNotes(text: string): string {
  const lines = text.split('\n')
  stripGutenberg(text, (_, message) => {
    const [, from, to] = /lines (\d+)-(\d+)/.exec(message) ?? []
    for (let i = Number(from) - 1; i < Number(to); i++) lines[i] = ''
  }, '')
  return lines.join('\n')
}

