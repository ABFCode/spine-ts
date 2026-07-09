// The chapter-splitting engine (docs/PLAN-text-ingestion.md §3): an explicit,
// ordered, observable contract — never magic. Every break, consistency
// filter, and fallback emits a warning with the rule name and line index, so
// splitting decisions are pinned by tests on the warning stream, not just the
// output.
import { SpineError } from '../../errors'
import type { HeadingRule } from './rules'
import type { Warn } from './input'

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

interface Break {
  line: number
  rule: HeadingRule
  title: string
  level: number
}

/** Titles come from real break lines which may carry tabs/double spaces; the
 *  parser's whitespace contract collapses those, so canonicalize here or the
 *  heading block and TOC label diverge after one round-trip. */
const canonicalTitle = (s: string) => s.replace(/\s+/g, ' ').trim()

/** Split on the ordered ruleset. First matching rule wins per line; weak
 *  rules are dropped document-wide when they matched fewer than their
 *  `minMatches`. Zero surviving breaks → the documented fallback: one
 *  segment, never invented structure. */
export function splitByRules(text: string, rules: readonly HeadingRule[], warn: Warn, path: string): Segment[] {
  const lines = text.split('\n')
  // Defensive copy for stateful flags: a caller-supplied /g or /y regex would
  // otherwise carry lastIndex across lines and skip matches.
  const compiled = rules.map((rule) => ({
    rule,
    re: rule.match.global || rule.match.sticky
      ? new RegExp(rule.match.source, rule.match.flags.replace(/[gy]/g, ''))
      : rule.match,
  }))
  const consistencyRules = compiled.filter(({ rule }) => (rule.minMatches ?? 1) > 1 || rule.maxMatches !== undefined)

  const breaks: Break[] = []
  const countByRule = new Map<string, number>()
  const bump = (name: string) => countByRule.set(name, (countByRule.get(name) ?? 0) + 1)
  let prevBlank = true // document start counts as a blank line above
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (trimmed === '') {
      prevBlank = true
      continue
    }
    let claimed: HeadingRule | undefined
    for (const { rule, re } of compiled) {
      if (rule.requireBlankAbove && !prevBlank) continue
      const m = trimmed.match(re)
      if (!m) continue
      const raw = rule.title ? rule.title(trimmed, m) : trimmed
      // A title fn returning '' must not delete the break line's content —
      // fall back to the line itself.
      const title = canonicalTitle(raw) || canonicalTitle(trimmed)
      const level = typeof rule.level === 'function' ? rule.level(trimmed, m) : (rule.level ?? 1)
      breaks.push({ line: i, rule, title, level })
      bump(rule.name)
      claimed = rule
      break // first rule wins
    }
    // Consistency counts must reflect the document's convention, not claiming
    // order: a stronger rule stealing one heading (front-back taking
    // 'PROLOGUE' from allcaps-short) must not starve a weak rule below its
    // threshold and silently drop its legitimate breaks.
    for (const { rule, re } of consistencyRules) {
      if (rule === claimed) continue
      if (rule.requireBlankAbove && !prevBlank) continue
      if (re.test(trimmed)) bump(rule.name)
    }
    prevBlank = false
  }

  // Number of breaks each rule actually CLAIMED (distinct from countByRule,
  // which additionally counts lines a stronger rule stole — see the recount
  // above). The two bounds use different counts on purpose:
  //   - lower bound (minMatches) uses the convention count, so a stronger
  //     rule stealing a heading can't starve a weak rule below threshold;
  //   - upper bound (maxMatches) uses the CLAIMED count, so a book with 57
  //     legit allcaps chapters isn't dropped just because front-back/part-word
  //     also matched a few of its lines and pushed the convention count > 60.
  const claimedByRule = new Map<string, number>()
  for (const b of breaks) claimedByRule.set(b.rule.name, (claimedByRule.get(b.rule.name) ?? 0) + 1)

  // Consistency guard: a weak rule is a chapter convention only in a
  // Goldilocks band — too few matches (once or twice) is a dedication/stray;
  // too many (hundreds) is dialogue/page-numbers/poetry, not headings.
  const inBand = (rule: HeadingRule) =>
    (countByRule.get(rule.name) ?? 0) >= (rule.minMatches ?? 1) &&
    (claimedByRule.get(rule.name) ?? 0) <= (rule.maxMatches ?? Infinity)
  const kept = breaks.filter((b) => inBand(b.rule))
  for (const { rule } of consistencyRules) {
    const count = countByRule.get(rule.name) ?? 0
    const claimed = claimedByRule.get(rule.name) ?? 0
    if (count > 0 && count < (rule.minMatches ?? 1)) {
      warn('weak_rule_skipped', `rule ${rule.name} matched ${count} line(s), below its consistency threshold of ${rule.minMatches}; not used`, path)
    } else if (rule.maxMatches !== undefined && claimed > rule.maxMatches) {
      warn('weak_rule_skipped', `rule ${rule.name} claimed ${claimed} break(s), above its upper bound of ${rule.maxMatches} (not a heading convention); not used`, path)
    }
  }

  if (kept.length === 0) {
    warn('no_chapter_breaks', 'no chapter breaks found; whole input is one chapter', path)
    return [{ title: '', text }]
  }

  const segments: Segment[] = []
  const leading = lines.slice(0, kept[0].line).join('\n')
  if (/\S/.test(leading)) segments.push({ title: '', text: leading, leading: true })
  for (let k = 0; k < kept.length; k++) {
    const start = kept[k].line
    const end = k + 1 < kept.length ? kept[k + 1].line : lines.length
    warn('chapter_break', `rule ${kept[k].rule.name} at line ${start + 1}: "${kept[k].title.slice(0, 80)}"`, path)
    // The break line becomes the title (and is re-emitted as a heading block
    // by textToSpec), so the body starts after it.
    segments.push({
      title: kept[k].title,
      text: lines.slice(start + 1, end).join('\n'),
      rule: kept[k].rule.name,
      level: kept[k].level,
    })
  }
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
  // A "blank line" may carry spaces/tabs; [^\S\n] is whitespace-except-newline.
  const pieces = text.split(new RegExp(`\\n(?:[^\\S\\n]*\\n){${size},}`)).filter((t) => /\S/.test(t))
  if (pieces.length <= 1) {
    warn('no_chapter_breaks', `no runs of ${size}+ blank lines found; whole input is one chapter`, path)
    return [{ title: '', text }]
  }
  for (let i = 1; i < pieces.length; i++) {
    warn('chapter_break', `blank-run break before segment ${i + 1}`, path)
  }
  return pieces.map((t) => ({ title: '', text: t }))
}
