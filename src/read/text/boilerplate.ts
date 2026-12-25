// Opt-in Project Gutenberg boilerplate stripping (docs/PLAN §5 phase 3).
// v1 recognizes only the PG START/END sentinel lines — the one boilerplate
// format ubiquitous enough to hardcode. Every removal warns with the exact
// line span, so nothing disappears silently.
import type { Warn } from './input'

// at the start of the line: a story may quote one
const PG_START = /^\s*\*{3}\s*START OF TH(?:E|IS) PROJECT GUTENBERG/i
const PG_END = /^\s*\*{3}\s*END OF TH(?:E|IS) PROJECT GUTENBERG/i

/** Remove PG headers (everything through a START sentinel) and footers
 *  (everything from an END sentinel), once per book in a file that joins
 *  several. Text without sentinels is returned unchanged. */
export function stripGutenberg(text: string, warn: Warn, path: string): string {
  // Fast path: the overwhelming majority of opted-in texts aren't PG files;
  // skip the line split entirely when no sentinel can possibly match.
  if (!/PROJECT GUTENBERG/i.test(text)) return text
  const lines = text.split('\n')
  const bodies: string[] = []
  // Inside a START…END pair, `from` is where the body began; outside one, it
  // is where the undecided or discarded lines began.
  let from = 0
  let inBook = false
  let footers = 0
  const stripped = (what: string, end: number) =>
    warn('boilerplate_stripped', `Project Gutenberg ${what} removed (lines ${from + 1}-${end})`, path)
  // A START-less END sentinel only counts once real content precedes it —
  // otherwise a malformed file with a footer fragment at the top would have
  // its entire body classified as license text and silently discarded
  // (under-stripping beats data loss, same bias as under-splitting). After a
  // real START, END is always trusted — an empty body between the markers is
  // genuinely an empty book.
  let seenContent = false
  for (let i = 0; i < lines.length; i++) {
    if (!inBook && PG_START.test(lines[i])) {
      // a long title goes on in the next lines
      for (let end = i; end < i + 3 && lines[end]?.trim(); end++) {
        if (!/\*{3}\s*$/.test(lines[end])) continue
        i = end
        break
      }
      stripped(footers > 0 ? 'footer and next header' : 'header', i + 1)
      from = i + 1
      inBook = true
    } else if (PG_END.test(lines[i]) && (inBook || (footers === 0 && seenContent))) {
      bodies.push(lines.slice(from, i).join('\n'))
      from = i
      inBook = false
      footers++
    } else if (lines[i].trim() !== '') seenContent = true
  }
  if (!inBook && footers === 0) return text
  if (inBook) bodies.push(lines.slice(from).join('\n'))
  else stripped('footer', lines.length)
  return bodies.join('\n\n')
}
