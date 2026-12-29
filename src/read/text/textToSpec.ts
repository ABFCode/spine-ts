// Orchestration: TextInput → EpubSpec. Chapter cutting is delegated to the
// splitting engine (split.ts + rules.ts, docs/PLAN §3); this file owns mode
// dispatch, title derivation, and assembling the writer spec.
import { atLeastOne, invalidInput, oneOf, renamed, SpineError } from '../../errors'
import type { Warning, Block } from '../../types'
import type { ChapterContent, ChapterSpec, EpubSpec, WriteMetadata } from '../../write/model'
import { normalizeInput, type NormalizedPart, type TextInput, type Warn } from './input'
import { cutAtHeadings, findHeadings, splitByBlankRuns, type Heading, type Segment } from './split'
import { refineHeadings } from './refine'
import { headingsFromChoices, type ChapterChoice } from './chapters'
import { announcesChapter, BUILTIN_RULES, MD_HEADING_RULE, namesPart, type HeadingRule } from './rules'
import { hasIndents, hasLineParagraphs, separateIndents, separateLines, textToBlocks, withItems, type LineBreaks } from './paragraphs'
import { stripGutenberg } from './boilerplate'
import { stripIllegalXml } from '../../write/escape'

export type ChapterMode =
  | 'heuristic'
  | 'headings'
  | 'blank-runs'
  | 'per-part'
  | 'none'
  | { match: RegExp }
  | readonly ChapterChoice[]

export interface TextIngestOptions {
  /** Metadata of the book. Without a `title`, one is taken from the text or the
   *  file name, else it is 'Untitled'. Set `language`: it is not guessed. */
  metadata?: Partial<WriteMetadata>
  /** How to cut chapters. Default: 'heuristic'. A list from `findChapters`,
   *  edited or not, cuts exactly there. */
  chapters?: ChapterMode
  /** Blank lines that make a break, for 'blank-runs' only. Default 4. */
  blankRunSize?: number
  /** Extra heading rules. They run before the built-ins in 'heuristic' mode
   *  (see BUILTIN_RULES) and before markdown headings, the only other rule, in
   *  'headings' mode. The other modes do not use them. */
  rules?: readonly HeadingRule[]
  /** Strip Project Gutenberg / common boilerplate. Default false. */
  stripBoilerplate?: boolean
  /** Within a paragraph, single newlines become spaces (default) or stay. */
  lineBreaks?: 'space' | 'preserve'
  /** Encoding of input given as bytes, such as `gb18030` or `windows-1251`.
   *  Default UTF-8; a byte-order mark in the file wins. Text input ignores it. */
  encoding?: string
  /** Decodes the bytes instead, where the platform does not know the encoding. */
  decode?: (bytes: Uint8Array, encoding?: string) => string
  /** Told of every decision: chapters cut, lines passed over, defaults. */
  onWarning?: (warning: Warning) => void
}

// instanceof fails for a RegExp from an iframe
const isRegExp = (value: unknown): boolean => Object.prototype.toString.call(value) === '[object RegExp]'

// Array.isArray does not narrow a readonly array out of a union
const isChoices = (mode: ChapterMode): mode is readonly ChapterChoice[] => Array.isArray(mode)

/** Validate the mode at the options boundary: unknown modes are caller
 *  errors, never a silent fallback. */
function resolveMode(mode: ChapterMode | undefined): ChapterMode {
  if (mode == null) return 'heuristic'
  if (typeof mode === 'string') {
    oneOf('chapters', mode, ['heuristic', 'headings', 'blank-runs', 'per-part', 'none'])
    return mode
  }
  if (isChoices(mode) || (typeof mode === 'object' && mode !== null && isRegExp(mode.match))) return mode
  return invalidInput('chapters must be the name of a mode, { match: RegExp }, or a chapter list')
}

/** The options as the types promise them, for callers without types. */
export function checkOptions(opts: TextIngestOptions): void {
  if (typeof opts !== 'object' || opts === null) invalidInput('options must be an object')
  renamed(opts, 'write', 'given to textToEpub directly: compressionLevel, prettyPrint')
  const { metadata, blankRunSize, rules, stripBoilerplate, lineBreaks, encoding, decode, onWarning } = opts
  if (metadata != null && typeof metadata !== 'object') invalidInput('metadata must be an object')
  if (metadata?.title != null && typeof metadata.title !== 'string') invalidInput('metadata.title must be a string')
  if (metadata?.titles != null && !(Array.isArray(metadata.titles) && metadata.titles.every((title) => typeof title?.value === 'string'))) invalidInput('metadata.titles must be a list of { value } with text')
  if (blankRunSize != null) atLeastOne('blankRunSize', blankRunSize)
  if (lineBreaks != null) oneOf('lineBreaks', lineBreaks, ['space', 'preserve'])
  if (stripBoilerplate != null && typeof stripBoilerplate !== 'boolean') invalidInput('stripBoilerplate must be true or false')
  if (encoding != null && typeof encoding !== 'string') invalidInput('encoding must be a string')
  if (decode != null && typeof decode !== 'function') invalidInput('decode must be a function')
  if (onWarning != null && typeof onWarning !== 'function') invalidInput('onWarning must be a function')
  if (rules == null) return
  if (!Array.isArray(rules)) invalidInput('rules must be an array')
  rules.forEach((rule, i) => {
    if (typeof rule !== 'object' || rule === null || typeof rule.name !== 'string' || !isRegExp(rule.match)) {
      invalidInput(`rules[${i}] needs a name and a match: RegExp`)
    }
    if (rule.title != null && typeof rule.title !== 'function') invalidInput(`rules[${i}].title must be a function`)
    if (rule.level != null && typeof rule.level !== 'function' && !(Number.isInteger(rule.level) && rule.level >= 1 && rule.level <= 6)) {
      invalidInput(`rules[${i}].level must be 1 to 6, or a function`)
    }
    for (const name of ['minMatches', 'maxMatches'] as const) {
      if (rule[name] != null && !(typeof rule[name] === 'number' && rule[name] >= 0)) invalidInput(`rules[${i}].${name} must be a number from 0`)
    }
  })
}

/** 'dir/my_novel-01.txt' → 'my novel 01'. The name is a filename, not a URL:
 *  '#', ':' and '?' are ordinary characters, and only an extension of a text
 *  file is one ('Mr. Smith' has none). */
export function titleFromPartName(name: string): string {
  const file = name
    .slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1)
    .replace(/\.(?:txt|text|md|mdown|markdown|asc)$/i, '')
    .trim()
  // a name with spaces of its own has its hyphens for a reason: "Jean-Christophe 1"
  const words = file.split(/[_\s]+/)
  const isPart = (word: string) => /\s/.test(file) && !word.startsWith('-') && !word.endsWith('-')
  return words.flatMap((word) => (isPart(word) ? word : word.split('-'))).filter(Boolean).join(' ')
}

/** The headings a mode finds; undefined for the modes that do not use any. */
export function headingsFor(
  parts: readonly NormalizedPart[],
  opts: TextIngestOptions,
  warn: Warn,
): Heading[][] | undefined {
  const mode = resolveMode(opts.chapters)
  if (isChoices(mode)) return headingsFromChoices(parts, mode, opts.rules)
  if (typeof mode === 'object') return findHeadings(parts, [{ name: 'custom', match: mode.match }], warn)
  // caller rules run first in every mode — one contract, no per-mode quirk
  if (mode === 'headings') return findHeadings(parts, [...(opts.rules ?? []), MD_HEADING_RULE], warn)
  if (mode === 'heuristic') {
    const found = findHeadings(parts, [...(opts.rules ?? []), ...BUILTIN_RULES], warn)
    return refineHeadings(parts, found, warn)
  }
  return undefined
}

/** Decode, normalize, and strip the input; parts without content are dropped.
 *  Boilerplate goes before splitting so PG headers can't contribute chapter
 *  breaks or front matter. */
export function readParts(input: TextInput, opts: TextIngestOptions, warn: Warn): NormalizedPart[] {
  const cleaned: NormalizedPart[] = []
  normalizeInput(input, opts, warn).forEach((part, index) => {
    const text = opts.stripBoilerplate ? stripGutenberg(part.text, warn, part.name) : part.text
    if (/\S/.test(text)) cleaned.push({ name: part.name, text, index })
    else warn('empty_part', 'part has no content; skipped', part.name)
  })
  if (cleaned.length === 0) throw new SpineError('empty_input', 'empty input')
  return cleaned
}

/** Split the parts into chapter segments per the resolved mode. */
function splitParts(parts: NormalizedPart[], mode: ChapterMode, opts: TextIngestOptions, warn: Warn): Segment[][] {
  const headings = headingsFor(parts, opts, warn)
  if (headings) return parts.map((part, i) => cutAtHeadings(part, headings[i], warn))
  if (mode === 'blank-runs') {
    return parts.map((part) => splitByBlankRuns(part.text, opts.blankRunSize ?? 4, warn, part.name))
  }
  return parts.map((part) => [{ title: '', text: part.text }]) // 'per-part'
}

/** Titled segments carry their break line as a real heading block (the
 *  splitter removed it from the body). Untitled segments stay `{ text }` —
 *  the writer's canonical form — unless lineBreaks: 'preserve' requires the
 *  block representation. */
function segmentContent(seg: Segment, lineBreaks: LineBreaks): ChapterContent {
  if (!seg.title) {
    return lineBreaks === 'preserve' ? textToBlocks(seg.text, lineBreaks) : { text: seg.text }
  }
  const heading: Block = { kind: 'heading', level: seg.level ?? 1, inlines: [{ kind: 'text', text: seg.title }], anchors: [] }
  return [heading, ...textToBlocks(seg.text, lineBreaks)]
}

/** Fallback title for an untitled segment. Numbering counts emitted
 *  chapters, never source indexes, so skips leave no gaps. */
function fallbackTitle(
  seg: Segment,
  segmentCount: number,
  partTitle: string,
  bookTitle: string,
  emitted: number,
  soleParts: boolean,
): string {
  // Leading front matter never takes 'Chapter N' — that number may collide
  // with a real 'Chapter N' break later in the book. Opening the whole book
  // it reads as a title page; mid-book it takes its part filename.
  if (seg.leading) return emitted === 0 ? bookTitle : partTitle || `Part ${emitted + 1}`
  if (segmentCount > 1) return `Chapter ${emitted + 1}`
  // The part stayed whole: its filename, else the book title / Part N.
  return partTitle || (soleParts ? bookTitle : `Part ${emitted + 1}`)
}

/** Of the titles in a list, the one of the book itself. */
const mainTitle = (titles: WriteMetadata['titles']): string | undefined => (titles?.find(({ type }) => type === 'main') ?? titles?.[0])?.value

/** A title page is this much shorter than the chapters. */
const TITLE_PAGE = 0.1
/** What may stand above the title of a book, such as who wrote it, as a part of the text below. */
const BYLINE = 0.2

/** Does the first heading name the book? With others like it ("# Dawn", "# Dusk") it is
 *  one of the chapters, unless next to nothing stands between it and them. */
function isBookTitle(segments: readonly Segment[], at: number): boolean {
  const isTop = (s: Segment) => s.rule === MD_HEADING_RULE.name && (s.level ?? 1) === 1 && !namesPart(s.title)
  if (!isTop(segments[at])) return false
  const length = (s: Segment) => s.text.trim().length
  const below = segments.slice(at + 1).filter((s) => s.title)
  const siblings = below.filter(isTop).map(length).sort((a, b) => a - b)
  if (siblings.length > 0) return length(segments[at]) <= siblings[siblings.length >> 1] * TITLE_PAGE
  // behind other text, but for a line or two, it must have chapters of its own
  const above = segments.slice(0, at).reduce((sum, s) => sum + length(s), 0)
  return above <= length(segments[at]) * BYLINE || below.some((s) => (s.level ?? 1) > 1 || announcesChapter(s.title))
}

/** Turn text into the spec of a book, for `writeEpub`. */
export function textToSpec(input: TextInput, opts: TextIngestOptions = {}): EpubSpec {
  checkOptions(opts)
  const warn: Warn = (code, message, path = '') => {
    opts.onWarning?.({ code, message, path })
  }
  const mode = resolveMode(opts.chapters)
  const lineBreaks: LineBreaks = opts.lineBreaks ?? 'space'
  const cleaned = readParts(input, opts, warn)

  // Split first so the book title can fall back to an authored heading.
  const partSegments =
    mode === 'none'
      ? []
      : splitParts(cleaned, mode, opts, warn).map((segments, i) => ({
          partTitle: titleFromPartName(cleaned[i].name),
          segments,
        }))

  // Trim-based emptiness: a whitespace title defaults here instead of
  // surfacing the writer's invalid_spec later.
  // Title precedence: explicit > authored md '#' H1 (the author's own title
  // outranks a filename) > sole part filename > 'Untitled'.
  let title = stripIllegalXml(opts.metadata?.title ?? mainTitle(opts.metadata?.titles) ?? '').trim()
  let consumed: Segment | undefined
  if (!title) {
    // Only the book's FIRST titled segment is a title candidate, and only when
    // it's an authored markdown H1 that names a book: a detected 'Chapter 1' line
    // is a chapter, and so is an authored '# Chapter 1'.
    const all = partSegments.flatMap((ps) => ps.segments)
    const at = all.findIndex((s) => s.title)
    if (at >= 0 && isBookTitle(all, at)) {
      const first = all[at]
      consumed = first
      title = first.title
      warn('title_derived', `book title taken from the opening heading: "${title}"`)
    }
  }
  if (!title) {
    title = cleaned.length === 1 ? titleFromPartName(cleaned[0].name) : ''
    // every title decision is observable, the filename path included
    if (title) warn('title_derived', `book title taken from the filename: "${title}"`, cleaned[0].name)
  }
  const isDefaulted = title === ''
  if (isDefaulted) {
    title = 'Untitled'
    warn('title_defaulted', "no title supplied or derivable; defaulting to 'Untitled'")
  }

  // The heading that became the book title must not also surface as a
  // duplicate chapter heading: a bodiless title line disappears entirely, a
  // title line with following prose demotes to an untitled title page.
  // (Unless it is all there is: a book needs a chapter.)
  if (consumed && partSegments.some((ps) => ps.segments.some((s) => s !== consumed || /\S/.test(s.text)))) {
    for (const ps of partSegments) {
      const idx = ps.segments.indexOf(consumed)
      if (idx === -1) continue
      if (!/\S/.test(consumed.text)) {
        ps.segments.splice(idx, 1)
      } else {
        consumed.title = ''
        consumed.leading = true
        consumed.rule = undefined
        consumed.level = undefined
        consumed.text = consumed.text.trim()
      }
      break
    }
  }

  if (lineBreaks === 'space') {
    const texts = (mode === 'none' ? cleaned : partSegments.flatMap(({ segments }) => segments)).map(({ text }) => text)
    const lines = texts.map((text) => text.split('\n'))
    const separate = hasLineParagraphs(lines) ? separateLines : hasIndents(lines) ? separateIndents : withItems(texts, lines)
    for (const { segments } of partSegments) for (const seg of segments) seg.text = separate(seg.text)
    for (const part of cleaned) part.text = separate(part.text)
  }

  const chapters: ChapterSpec[] = []
  if (mode === 'none') {
    // Documented contract: a single chapter spanning the whole input, however
    // many parts it arrived in.
    const text = cleaned.map((p) => p.text).join('\n\n')
    chapters.push({ title, content: segmentContent({ title: '', text }, lineBreaks) })
  } else {
    for (const { partTitle, segments } of partSegments) {
      for (const seg of segments) {
        const chapterTitle =
          seg.title || fallbackTitle(seg, segments.length, partTitle, isDefaulted && partTitle ? partTitle : title, chapters.length, cleaned.length === 1)
        chapters.push({ title: chapterTitle, content: segmentContent(seg, lineBreaks) })
      }
    }
  }

  // the caller may change the result, and use the options again
  const metadata = Object.fromEntries(Object.entries(opts.metadata ?? {}).map(([name, value]) => [name, Array.isArray(value) ? [...value] : value]))
  // so that `chapters()` gives these, and does not look for others in a long text
  const namedMeta = [...(opts.metadata?.namedMeta ?? []).filter(({ name }) => name !== 'spine:chapters'), { name: 'spine:chapters', content: 'settled' }]
  return { metadata: { ...metadata, title, namedMeta }, chapters }
}
