// Opt-in Project Gutenberg boilerplate stripping (docs/PLAN §5 phase 3).
// v1 recognizes only the PG START/END sentinel lines — the one boilerplate
// format ubiquitous enough to hardcode. Every removal warns with the exact
// line span, so nothing disappears silently.
import type { Warn } from './input'

const PG_START = /\*{3}\s*START OF TH(?:E|IS) PROJECT GUTENBERG/i
const PG_END = /\*{3}\s*END OF TH(?:E|IS) PROJECT GUTENBERG/i

/** Remove a PG header (everything through the START sentinel) and/or footer
 *  (everything from the END sentinel). Text without sentinels is returned
 *  unchanged. */
export function stripGutenberg(text: string, warn: Warn, path: string): string {
  // Fast path: the overwhelming majority of opted-in texts aren't PG files;
  // skip the line split entirely when no sentinel can possibly match.
  if (!/PROJECT GUTENBERG/i.test(text)) return text
  const lines = text.split('\n')
  let start = -1
  let end = lines.length
  // A START-less END sentinel only counts once real content precedes it —
  // otherwise a malformed file with a footer fragment at the top would have
  // its entire body classified as license text and silently discarded
  // (under-stripping beats data loss, same bias as under-splitting). After a
  // real START, END is always trusted — an empty body between the markers is
  // genuinely an empty book.
  let seenContent = false
  for (let i = 0; i < lines.length; i++) {
    if (start === -1 && PG_START.test(lines[i])) {
      start = i
      continue
    }
    if (PG_END.test(lines[i])) {
      if (start === -1 && !seenContent) continue
      end = i
      break
    }
    if (!seenContent && lines[i].trim() !== '') seenContent = true
  }
  if (start === -1 && end === lines.length) return text
  if (start !== -1) {
    warn('boilerplate_stripped', `Project Gutenberg header removed (lines 1-${start + 1})`, path)
  }
  if (end !== lines.length) {
    warn('boilerplate_stripped', `Project Gutenberg footer removed (lines ${end + 1}-${lines.length})`, path)
  }
  return lines.slice(start + 1, end).join('\n')
}
