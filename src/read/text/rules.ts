// The ordered, named heading-pattern ruleset (docs/PLAN-text-ingestion.md §3).
// Data, not logic: split.ts owns matching, isolation, and consistency
// filtering. Rule order matters — first match wins — so specific patterns
// come before weak ones. Every rule name appears in `chapter_break` warnings,
// making each cut auditable.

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
   *  numbers. Calibrated against the txt-vs-epub oracle (§5). */
  maxMatches?: number
}

// Spelled-out numbers ("Chapter One", "Chapter Twenty-Two"). Deliberately a
// closed list — a bare [a-z]+ would turn "Chapter and verse..." prose into a
// break.
const NUM_WORD =
  '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|' +
  'thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|' +
  'thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)'
const NUM_WORDS = `${NUM_WORD}(?:[-\\s]${NUM_WORD})*`
const ROMAN = '[ivxlcdm]+'
const NUMBERISH = `(?:\\d+|${ROMAN}|${NUM_WORDS})`

/** Markdown-style heading — also the sole built-in for `chapters: 'headings'`. */
export const MD_HEADING_RULE: HeadingRule = Object.freeze({
  name: 'md-heading',
  // a letter or digit somewhere: '# # #' is a manuscript scene break
  match: /^#{1,3}\s(?=.*[\p{L}\p{N}])/u,
  title: (line: string) => line.replace(/^#{1,3}\s+/, ''),
  // '## X' keeps its h2-ness instead of flattening to h1
  level: (line: string) => (line.match(/^#+/)?.[0].length ?? 1),
})

/** Does an authored heading announce a chapter, rather than name the book?
 *  ('Introduction' does; 'Introduction to Algorithms' names one.) */
export function announcesChapter(title: string): boolean {
  if (/^(?:prologue|epilogue|introduction|foreword|afterword|preface)\P{L}*$/iu.test(title)) return true
  return BUILTIN_RULES.some(
    (rule) => /^(?:chapter-word|part-word|cjk-chapter|numbered-only)$/.test(rule.name) && rule.match.test(title),
  )
}

// Frozen (array and rules): these are read live by every textToSpec call, so
// a consumer mutating them would silently repoint splitting process-wide.
// Extension goes through opts.rules, never mutation.
export const BUILTIN_RULES: readonly HeadingRule[] = Object.freeze([
  MD_HEADING_RULE,
  Object.freeze({
    // NOTE: the roman-numeral branch admits letter-set words too ('Chapter
    // Vivid Dreams' — v/i/d all in [ivxlcdm]). Deliberate: a line opening
    // with 'Chapter <word>' is overwhelmingly a real chapter heading, and
    // treating it as a break is the desired outcome; the closed NUM_WORD
    // list is what keeps prose like 'Chapter and verse...' out.
    name: 'chapter-word',
    match: new RegExp(`^(?:chapter|ch\\.?)\\s+${NUMBERISH}\\b`, 'i'),
  }),
  Object.freeze({
    name: 'part-word',
    match: new RegExp(`^(?:part|book|volume|vol\\.?)\\s+${NUMBERISH}\\b`, 'i'),
  }),
  Object.freeze({
    name: 'front-back',
    match: /^(?:prologue|epilogue|introduction|foreword|afterword|preface)\b/i,
    requireBlankAbove: true,
  }),
  Object.freeze({
    // 第12章 / 第一章 / 第十二回 / 第三卷 — arabic, full-width, or hanzi numerals
    name: 'cjk-chapter',
    match: /^第[0-9０-９一二三四五六七八九十百千万零〇两]+[章回节節卷部]/,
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
    match: /^(?=.{1,60}$)(?=.*\p{Lu})[^\p{Ll}]+$/u,
    requireBlankAbove: true,
    minMatches: 3,
    maxMatches: 60,
  }),
])
