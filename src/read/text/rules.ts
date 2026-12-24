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

// Spelled-out numbers ("Chapter One", "Chapter Twenty-Two") and ordinals
// ("Capítulo primero"). Deliberately closed lists — a bare [a-z]+ would turn
// "Chapter and verse..." prose into a break.
const NUM_WORD =
  '(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|' +
  'thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|' +
  'thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|' +
  'first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)'
const ORDINAL =
  '(?:premi[eè]re?|deuxi[eè]me|second[eo]?|troisi[eè]me|quatri[eè]me|cinqui[eè]me|' +
  'sixi[eè]me|septi[eè]me|huiti[eè]me|neuvi[eè]me|dixi[eè]me|' +
  'primer[oa]?|primeir[oa]|segund[oa]|tercer[oa]?|terceir[oa]|cuart[oa]|quart[oa]|quint[oa]|' +
  'sext[oa]|s[eé]ptim[oa]|octav[oa]|noven[oa]|d[eé]cim[oa]|' +
  'prim[oa]|terz[oa]|sest[oa]|ottav[oa]|non[oa]|unic[oa]|[uú]ltim[oa])'
const GERMAN_ORDINAL =
  '(?:erste|zweite|dritte|vierte|f[uü]nfte|sechste|sieben?te|achte|neunte|zehnte|elfte|zw[oö]lfte|' +
  '(?:drei|vier|f[uü]nf|sech|sieb|acht|neun)zehnte|\\d+\\.)[rs]?'
// "Chapter the Last", not "Book last minute flights"
const LAST = '(?:the\\s+)?last(?=[\\s.:—–-]*$|\\s?[.:—–]|\\s-\\s)'
// canonical numerals only: 'd' of "part d'une" is not five hundred
const ROMAN = '(?=[ivxlcdm])m{0,3}(?:cm|cd|d?c{0,3})(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,4})'
const NUMBERISH = `(?:\\d+[ºª]?|${ROMAN}|${NUM_WORD}(?:[-\\s]${NUM_WORD})*|${ORDINAL}|${LAST})(?:(?=[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Hangul}])|(?![\\p{L}\\p{N}'’]))`
const CHAPTER = 'chapter|ch\\.?|chapitre|chap\\.?|cap[ií]tulo|cap\\.?|capitolo|kapitel|hoofdstuk|canto|chant|gesang'
const PART = 'part|book|volume|vol\\.?|livre|tome|partie|libro|parte|buch|teil|band'
const ACT = 'act|scene|acte|sc[eè]ne|acto|escena|atto|scena|akt|aufzug|auftritt'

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
    match: new RegExp(`^(?:(?:${CHAPTER})\\s+${NUMBERISH}|${GERMAN_ORDINAL}\\s+(?:kapitel|gesang)(?!\\p{L}))`, 'iu'),
  }),
  Object.freeze({
    name: 'part-word',
    match: new RegExp(
      `^(?:(?:${PART})\\s+${NUMBERISH}|${GERMAN_ORDINAL}\\s+(?:buch|teil|band)(?!\\p{L})|${ORDINAL}\\s+(?:partie|parte|livre)(?!\\p{L}))`,
      'iu',
    ),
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
    match:
      /^(?:prologue|epilogue|introduction|foreword|afterword|preface|conclusion|pr[eé]face|avant-propos|[eé]pilogue|pr[oó]logo|ep[ií]logo|introducci[oó]n|vorwort|nachwort|prolog|epilog|einleitung|prefazione|introduzione)(?=[\s.:—–-]*$|\s?[.-]\s|\s?[:：—–]|\s(?:\d+|[ivx]+)$|\s\([^)]*\)$)|^(?:prologue|epilogue|prolog|epilog)\s.{0,50}[^\s.,;]$/iu,
    requireBlankAbove: true,
  }),
  Object.freeze({
    // 第12章 / 第一章 / 第十二回 / 第三卷 — arabic, full-width, or hanzi numerals
    name: 'cjk-chapter',
    match: /^第[0-9０-９一二三四五六七八九十百千万零〇○两]+[章回节節卷部]/,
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

/** A built-in pattern that may misfire, as opposed to markdown headings and
 *  rules the caller wrote, which are taken at their word. */
export const isGuess = (rule: HeadingRule): boolean => rule !== MD_HEADING_RULE && BUILTIN_RULES.includes(rule)
