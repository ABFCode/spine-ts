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
   *  the document — a consistency guard for weak patterns (bias:
   *  under-splitting beats shredding). */
  minMatches?: number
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
  match: /^#{1,3}\s+\S/,
  title: (line: string) => line.replace(/^#{1,3}\s+/, ''),
  // '## X' keeps its h2-ness instead of flattening to h1
  level: (line: string) => (line.match(/^#+/)?.[0].length ?? 1),
})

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
    // like this, hence isolation + consistency guards.
    name: 'numbered-only',
    match: /^\d{1,4}\.?$/,
    requireBlankAbove: true,
    minMatches: 3,
  }),
  Object.freeze({
    // ALL-CAPS short line: ≤60 chars, at least one uppercase letter, no
    // lowercase. The weakest rule — dedications and epigraphs are the classic
    // false positives, hence both guards.
    name: 'allcaps-short',
    match: /^(?=.{1,60}$)(?=.*\p{Lu})[^\p{Ll}]+$/u,
    requireBlankAbove: true,
    minMatches: 3,
  }),
])
