// The chapter-splitting engine (docs/PLAN-text-ingestion.md §3): an explicit,
// ordered, observable contract — never magic. Every break, consistency
// filter, and fallback emits a warning with the rule name and line index, so
// splitting decisions are pinned by tests on the warning stream, not just the
// output.
import { SpineError } from '../../errors'
import { announcesChapter, isGuess, MD_HEADING_RULE, type HeadingRule } from './rules'
import type { Warn } from './input'
import { stripIllegalXml } from '../../write/escape'

/** A chapter segment produced by splitting one part. */
export interface Segment {
  /** Extracted from the matched break line; '' for untitled segments. */
  title: string
  text: string
  /** True for front-matter text preceding the first break. */
  leading?: boolean
  /** Name of the rule that produced the break (provenance for goldens/tests). */
  rule?: string
  /** Heading level carried from the rule (e.g. md '##' → 2). Default 1. */
  level?: number
}

/** A heading found in one part. Lines are 0-based. */
export interface Heading {
  line: number
  /** Exclusive; equal to `line` when the title is not in the text. */
  end: number
  title: string
  level: number
  rule: string
  /** A caller's rule or authored markup, not a guess of ours. */
  authored: boolean
  /** The first line of its part that has content. */
  opens: boolean
  /** Looked like a heading, but starts no chapter. */
  skipped?: boolean
}

/** Titles come from real break lines which may carry tabs/double spaces; the
 *  parser's whitespace contract collapses those, so canonicalize here or the
 *  heading block and TOC label diverge after one round-trip. */
export function canonicalTitle(s: string): string {
  const title = stripIllegalXml(s)
  return (/  |[^\S \u00a0\u202f]/.test(title) ? title.replace(/[^\S\u00a0\u202f]+/g, ' ') : title).trim()
}

const CODE_INDENT = /^(?: {4}|\t)\s*\S/

/** Split one text on the ordered ruleset; see splitPartsByRules. */
export function splitByRules(text: string, rules: readonly HeadingRule[], warn: Warn, path: string): Segment[] {
  return splitPartsByRules([{ name: path, text }], rules, warn)[0]
}

/** Split the parts of one document at every heading the rules find. */
export function splitPartsByRules(
  parts: readonly { name: string; text: string }[],
  rules: readonly HeadingRule[],
  warn: Warn,
): Segment[][] {
  return findHeadings(parts, rules, warn).map((found, i) => cutAtHeadings(parts[i], found, warn))
}

/** Where fenced code starts and ends. A bare `~~~`, or one with blank lines
 *  around it, divides scenes; and no code has several chapters. */
function codeBlocks(lines: readonly string[]): Map<number, number> {
  const blocks = new Map<number, number>()
  const hasChapters = (from: number, to: number) => {
    let count = 0
    for (let i = from; i < to && count < 2; i++) if (lines[i].length < 200 && /^[^#\s]/.test(lines[i]) && announcesChapter(lines[i].trim())) count++
    return count > 1
  }
  let open: { line: number; fence: string; isCode: boolean } | undefined
  lines.forEach((line, i) => {
    const [, fence, info] = /^ {0,3}(`{3,}|~{3,})([^]*)/.exec(line) ?? []
    if (!fence) return
    const hasInfo = /^\s*[a-z\d][a-z\d.+#-]*\s*$/.test(info)
    if (open && fence[0] === open.fence[0] && fence.length >= open.fence.length && info.trim() === '') {
      if (open.isCode && (lines[open.line + 1].trim() !== '' || lines[i - 1].trim() !== '') && !hasChapters(open.line + 1, i)) blocks.set(open.line, i)
      open = undefined
    } else if (!open) open = { line: i, fence, isCode: hasInfo || fence[0] === '`' }
  })
  return blocks
}

/** Is an indent the mark of code? Where all is indented, it says nothing. */
function hasIndentedCode(lines: readonly string[], visited: readonly { line: number }[]): boolean {
  let indented = 0
  let filled = 0
  for (const line of lines) {
    if (CODE_INDENT.test(line)) indented++
    if (/\S/.test(line)) filled++
  }
  const isHeading = ({ line }: { line: number }) => MD_HEADING_RULE.match.test(lines[line])
  return indented < filled / 2 || (visited.some(isHeading) && visited.some((at) => !CODE_INDENT.test(lines[at.line]) && !isHeading(at)))
}

/** Work that few books need. */
function once<T>(make: () => T): () => T {
  let made: { value: T } | undefined
  return () => (made ??= { value: make() }).value
}

/** Find headings with the ordered ruleset. First matching rule
 *  wins per line; a line claimed by a rule that turns out to be unusable goes
 *  to the next rule that matches.
 *
 *  Weak rules (`minMatches`/`maxMatches`) are a chapter convention only in a
 *  Goldilocks band — too few matches (once or twice) is a dedication/stray;
 *  too many (hundreds) is dialogue/page-numbers/poetry, not headings. Across
 *  several parts, too many is judged on the whole document, or every file of a
 *  paginated book would pass on its own. Too few is judged per part, or the
 *  odd shouted line in each of 300 files would add up to a convention. A match
 *  that OPENS its part is the exception: enough parts opening the same way is
 *  one heading per file. */
export function findHeadings(
  parts: readonly { name: string; text: string }[],
  rules: readonly HeadingRule[],
  warn: Warn,
): Heading[][] {
  // Defensive copy for stateful flags: a caller-supplied /g or /y regex would
  // otherwise carry lastIndex across lines and skip matches.
  const compiled = rules.map((rule) => ({
    rule,
    re: rule.match.global || rule.match.sticky
      ? new RegExp(rule.match.source, rule.match.flags.replace('g', ''))
      : rule.match,
  }))
  const weakRules = compiled.filter(({ rule }) => (rule.minMatches ?? 1) > 1 || rule.maxMatches !== undefined)
  const matchRule = ({ rule, re }: (typeof compiled)[number], line: string, blankAbove: boolean) => {
    if (rule.requireBlankAbove && !blankAbove) return null
    if (re.sticky) re.lastIndex = 0 // stays anchored to the line start; a caller's own may be frozen
    return line.match(re)
  }
  /** The lines that can hold a heading. */
  const candidates = (lines: string[]) => {
    const found: { trimmed: string; line: number; blankAbove: boolean; opens: boolean }[] = []
    let blankAbove = true // the start of a part counts as a blank line above
    let opens = true
    const code = codeBlocks(lines)
    for (let i = 0; i < lines.length; i++) {
      // code between two fences has no headings
      const end = code.get(i)
      if (end !== undefined) {
        i = end
        blankAbove = false
        opens = false
        continue
      }
      const trimmed = lines[i].trim()
      if (trimmed !== '') {
        found.push({ trimmed, line: i, blankAbove, opens })
        opens = false
      }
      blankAbove = trimmed === ''
    }
    return found
  }

  // Lines each weak rule matches, whether or not a stronger rule claims them:
  // front-back taking 'PROLOGUE' from allcaps-short must not starve the weak
  // rule below its threshold and silently drop its legitimate breaks.
  const openers = new Map<HeadingRule, number>()
  const bump = (counts: Map<HeadingRule, number>, rule: HeadingRule) => counts.set(rule, (counts.get(rule) ?? 0) + 1)
  const documents = parts.map((part) => {
    const lines = part.text.split('\n')
    const visited = candidates(lines)
    const matches = new Map<HeadingRule, number>()
    for (const { trimmed, blankAbove, opens } of visited) {
      for (const candidate of weakRules) {
        if (!matchRule(candidate, trimmed, blankAbove)) continue
        bump(matches, candidate.rule)
        if (opens) bump(openers, candidate.rule)
      }
    }
    return { path: part.name, lines, visited, matches, hasCode: once(() => hasIndentedCode(lines, visited)) }
  })

  const overused = new Set<HeadingRule>()
  const isOpener = (rule: HeadingRule, opens: boolean) => opens && (openers.get(rule) ?? 0) >= (rule.minMatches ?? 1)
  const claimBreaks = () =>
    documents.map(({ lines, visited, matches, hasCode }) => {
      const breaks: (Omit<Heading, 'rule'> & { rule: HeadingRule })[] = []
      const usable = compiled.filter(({ rule }) => !overused.has(rule))
      const enough = usable.filter(({ rule }) => (rule.minMatches ?? 1) <= 1 || (matches.get(rule) ?? 0) >= rule.minMatches!)
      for (const { trimmed, line, blankAbove, opens } of visited) {
        for (const candidate of opens ? usable : enough) {
          const { rule } = candidate
          if (opens && !enough.includes(candidate) && !isOpener(rule, opens)) continue
          const m = matchRule(candidate, trimmed, blankAbove)
          if (!m || (rule === MD_HEADING_RULE && CODE_INDENT.test(lines[line]) && hasCode())) continue
          const raw: unknown = rule.title ? rule.title(trimmed, m) : trimmed
          if (typeof raw !== 'string') throw new SpineError('invalid_input', `the title of rule ${rule.name} must be a string, got ${String(raw)}`)
          // A title fn returning '' must not delete the break line's content —
          // fall back to the line itself.
          const title = canonicalTitle(raw) || canonicalTitle(trimmed)
          const given = typeof rule.level === 'function' ? rule.level(trimmed, m) : (rule.level ?? 1)
          const level = Math.min(6, Math.max(1, Math.trunc(given) || 1))
          breaks.push({ line, end: line + 1, rule, title, level, authored: !isGuess(rule), opens })
          break // first rule wins
        }
      }
      return breaks
    })

  // The upper bound counts CLAIMED lines, so a book with 57 legit allcaps
  // chapters isn't dropped just because front-back/part-word also matched a
  // few of its lines. Dropping a rule hands its lines to later rules, which
  // can push one of those over its own bound: repeat until nothing changes.
  let breaks = claimBreaks()
  for (let settled = false; !settled; ) {
    settled = true
    for (const { rule } of weakRules) {
      if (rule.maxMatches === undefined || overused.has(rule)) continue
      const claimed = breaks.flat().filter((b) => b.rule === rule && !(parts.length > 1 && isOpener(rule, b.opens))).length
      if (claimed <= rule.maxMatches) continue
      overused.add(rule)
      settled = false
      warn('weak_rule_skipped', `rule ${rule.name} claimed ${claimed} break(s), above its upper bound of ${rule.maxMatches} (not a heading convention); not used`, parts.length === 1 ? parts[0].name : '')
    }
    if (!settled) breaks = claimBreaks()
  }

  return documents.map(({ path, matches }, i) => {
    for (const { rule } of weakRules) {
      const count = matches.get(rule) ?? 0
      if (count > 0 && count < (rule.minMatches ?? 1) && !overused.has(rule) && !breaks[i].some((b) => b.rule === rule)) {
        warn('weak_rule_skipped', `rule ${rule.name} matched ${count} line(s), below its consistency threshold of ${rule.minMatches}; not used`, path)
      }
    }
    return breaks[i].map((b) => ({ ...b, rule: b.rule.name }))
  })
}

/** Cut one part at its headings. None → the documented fallback: one segment,
 *  never invented structure. A skipped heading stays ordinary text. */
export function cutAtHeadings(part: { name: string; text: string }, found: readonly Heading[], warn: Warn): Segment[] {
  const path = part.name
  const cuts = found.filter((h) => !h.skipped)
  if (cuts.length === 0) {
    warn('no_chapter_breaks', 'no chapter breaks found; whole input is one chapter', path)
    return [{ title: '', text: part.text }]
  }

  const lines = part.text.split('\n')
  const segments: Segment[] = []
  const leading = lines.slice(0, cuts[0].line).join('\n')
  if (/\S/.test(leading)) segments.push({ title: '', text: leading, leading: true })
  // a title may be underlined: "====="
  const below = (end: number) => (/^\s*([=-])\1{2,}\s*$/.test(lines[end] ?? '') && lines[end - 1]?.trim() !== '' ? end + 1 : end)
  cuts.forEach(({ line, end, title, rule, level }, k) => {
    warn('chapter_break', `rule ${rule} at line ${line + 1}: "${title.slice(0, 80)}"`, path)
    // The heading becomes the title (and is re-emitted as a heading block by
    // textToSpec), so the body starts after it.
    segments.push({ title, text: lines.slice(below(end), cuts[k + 1]?.line).join('\n'), rule, level })
  })
  return segments
}

/** Split on runs of >= `size` blank lines. Segments are untitled — the
 *  caller assigns fallback titles. */
export function splitByBlankRuns(text: string, size: number, warn: Warn, path: string): Segment[] {
  // 0 would shred on every newline; a fractional/negative size builds a
  // regex quantifier that silently never matches. Both are caller errors.
  if (!Number.isInteger(size) || size < 1) {
    throw new SpineError('invalid_input', `blankRunSize must be a positive integer, got ${size}`)
  }
  const pieces: string[] = []
  const lines = text.split('\n')
  let start = 0
  let end = 0 // after the last line with text
  lines.forEach((line, i) => {
    if (line.trim() === '') return
    if (i - end >= size && end > 0) {
      pieces.push(lines.slice(start, end).join('\n'))
      start = i
    }
    end = i + 1
  })
  if (end > 0) pieces.push(lines.slice(start).join('\n'))
  if (pieces.length <= 1) {
    warn('no_chapter_breaks', `no runs of ${size}+ blank lines found; whole input is one chapter`, path)
    return [{ title: '', text }]
  }
  for (let i = 1; i < pieces.length; i++) {
    warn('chapter_break', `blank-run break before segment ${i + 1}`, path)
  }
  return pieces.map((t) => ({ title: '', text: t }))
}
