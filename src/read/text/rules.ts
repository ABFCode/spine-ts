// The ordered, named heading-pattern ruleset (docs/PLAN-text-ingestion.md §3).
// Data, not logic: split.ts owns matching, isolation, and consistency
// filtering. Rule order matters — first match wins — so specific patterns
// come before weak ones. Every rule name appears in `chapter_break` warnings,
// making each cut auditable.

import { CHAPTER_WORD, CJK_CHAPTER, CJK_VOLUME, FRONT_BACK, NUMBERISH, PART_WORD } from '../../headingWords'
import { isFirstChapter } from '../../otherLanguages'

export interface HeadingRule {
  /** Appears in warnings (e.g. 'chapter-word', 'cjk-chapter'). */
  name: string
  /** Tested against a trimmed single line. */
  match: RegExp
  /** Extract the chapter title from the matched line. Default: the whole line. */
  title?: (line: string, m: RegExpMatchArray) => string
  /** Heading level for the emitted heading block (default 1); a function can
   *  derive it from the matched line (md-heading counts its '#'s). */
  level?: number | ((line: string, m: RegExpMatchArray) => number)
  /** Require a blank line (or document start) above the candidate. Guards
   *  weak patterns from firing mid-paragraph. */
  requireBlankAbove?: boolean
  /** Drop this rule's breaks unless it matched at least this many lines in
   *  its part, or opened this many parts — a consistency guard for weak patterns (bias:
   *  under-splitting beats shredding). */
  minMatches?: number
  /** Drop this rule's breaks when it claimed MORE than this many lines in the
   *  whole document, lines that open a part aside — the
   *  upper-bound guard for weak patterns. A pattern that fires hundreds of
   *  times isn't a chapter convention: ALL-CAPS lines that abundant are
   *  dialogue/character-names/poetry, bare numbers that abundant are page
   *  numbers. */
  maxMatches?: number
}

const ACT = 'act|scene|acte|sc[eè]ne|acto|escena|atto|scena|akt|aufzug|auftritt'

/** Markdown-style heading — also the sole built-in for `chapters: 'headings'`. */
export const MD_HEADING_RULE: HeadingRule = Object.freeze({
  name: 'md-heading',
  // a letter or digit somewhere: '# # #' is a manuscript scene break
  match: /^#{1,3}\s(?=.*[\p{L}\p{N}])/u,
  // `# Title #` may be closed as well
  title: (line: string) => {
    const title = line.replace(/^#{1,3}\s+/, '').trimEnd()
    let end = title.length
    while (title[end - 1] === '#') end--
    return end < title.length && /\s/.test(title[end - 1] ?? '') ? title.slice(0, end).trimEnd() : title
  },
  // '## X' keeps its h2-ness instead of flattening to h1
  level: (line: string) => (line.match(/^#+/)?.[0].length ?? 1),
})

/** Parts of a book that no book is named after. */
const MATTER =
  /^\P{L}*(?:dedication|(?:table of )?contents|copyright|acknowledge?ments?|(?:end)?notes?|footnotes|appendix|glossary|bibliography|index|epigraph|about the authors?|(?:author|translator)['’]s note|inhalt(?:sverzeichnis)?|widmung|danksagung|anhang|anmerkungen|table des mati[eè]res|sommaire|remerciements|d[ée]dicace|[ií]ndice|dedicatoria|agradecimientos|目录|目次|目錄)\P{L}*$/iu

/** Is this what a chapter or another part of a book is called, and not the book? */
export const namesPart = (title: string): boolean => announcesChapter(title) || FRONT_BACK.test(title) || MATTER.test(title)

/** Does an authored heading announce a chapter, rather than name the book?
 *  ('Introduction' does; 'Introduction to Algorithms' names one.) */
export function announcesChapter(title: string): boolean {
  if (isFirstChapter(title)) return true
  if (/^(?:prologue|epilogue|introduction|foreword|afterword|preface)\P{L}*$/iu.test(title)) return true
  return BUILTIN_RULES.some(
    (rule) => /^(?:chapter-word|part-word|act-scene|cjk-chapter|numbered-only)$/.test(rule.name) && rule.match.test(title),
  )
}

// Frozen (array and rules): these are read live by every textToSpec call, so
// a consumer mutating them would silently repoint splitting process-wide.
// Extension goes through opts.rules, never mutation.
export const BUILTIN_RULES: readonly HeadingRule[] = Object.freeze([
  MD_HEADING_RULE,
  Object.freeze({
    name: 'chapter-word',
    match: CHAPTER_WORD,
  }),
  Object.freeze({
    name: 'part-word',
    match: PART_WORD,
  }),
  Object.freeze({
    name: 'act-scene',
    match: new RegExp(`^(?:${ACT})\\s+${NUMBERISH}`, 'iu'),
    requireBlankAbove: true,
    minMatches: 3, // a play has many; "Scene one." is also prose
  }),
  Object.freeze({
    // The word alone, or with a title set off by punctuation: "Introduction to
    // the reader's surprise" is prose, while "Prologue The Fall" is not.
    name: 'front-back',
    match: FRONT_BACK,
    requireBlankAbove: true,
  }),
  Object.freeze({
    // 第12章 / 第一章 / 第十二回 / 第三卷 — arabic, full-width, or hanzi numerals
    name: 'cjk-chapter',
    match: CJK_CHAPTER,
  }),
  Object.freeze({
    name: 'cjk-volume',
    match: CJK_VOLUME,
    requireBlankAbove: true,
    minMatches: 3,
  }),
  Object.freeze({
    // A bare number on its own line. Weak: page numbers and lists also look
    // like this, hence isolation + consistency guards. The upper bound rejects
    // page-number runs (a book with 150 bare numbers is paginated, not
    // 150-chaptered).
    name: 'numbered-only',
    match: /^\d{1,4}\.?$/,
    requireBlankAbove: true,
    minMatches: 3,
    maxMatches: 60,
  }),
  Object.freeze({
    // ALL-CAPS short line: ≤60 chars, at least one uppercase letter, no
    // lowercase. The weakest rule — dedications and epigraphs are the classic
    // false positives (lower guard), and dialogue/character-names/poetry the
    // classic over-split (upper guard). The oracle (§5) showed this rule
    // firing 35k times at 3.5% precision without the upper bound.
    name: 'allcaps-short',
    // Most lines have a small letter near the start, which says no at once.
    match: /^(?!.{0,3}\p{Ll})(?=.{1,60}$)(?=.*\p{Lu})[^\p{Ll}]+$/u,
    requireBlankAbove: true,
    minMatches: 3,
    maxMatches: 60,
  }),
])

/** A built-in pattern that may misfire, as opposed to markdown headings and
 *  rules the caller wrote, which are taken at their word. */
export const isGuess = (rule: HeadingRule): boolean => rule !== MD_HEADING_RULE && BUILTIN_RULES.includes(rule)
