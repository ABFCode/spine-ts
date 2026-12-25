// Body text → paragraph structure (docs/PLAN-text-ingestion.md §3).
// 'space' (default) delegates to the writer's canonical `{ text }`
// interpretation: blank-line separated paragraphs, wrapped lines joined by
// spaces. 'preserve' keeps hard line breaks: each single newline inside a
// paragraph becomes a standalone '\n' text inline — the parser-canonical
// representation of <br/> (see the whitespace contract in src/types.ts),
// which blocksToXhtml serializes back to <br/>.
import type { Block, Inline } from '../../types'
import { textToParagraphBlocks } from '../../write/xhtmlWriter'

export type LineBreaks = 'space' | 'preserve'

/** Lines longer than any page is wide. */
const NO_WRAP = 200

/**
 * Has this book one paragraph per line, as most web novels have? Lines that are
 * wrapped are nearly all of one length, and end anywhere. Judged on the whole
 * book, so that a short scene or a status sheet is not read in another way than
 * the rest.
 */
export function hasLineParagraphs(texts: readonly string[]): boolean {
  let breaks = 0
  let ended = 0 // like a sentence
  let several = 0 // lines of more than one sentence
  const lengths: number[] = []
  for (const text of texts) {
    const lines = text.trim().split('\n')
    lines.forEach((raw, i) => {
      const line = raw.trim()
      if (line === '' || i === lines.length - 1) return
      if (lines[i + 1].trim() === '') {
        breaks++
        return
      }
      lengths.push(line.length)
      if (/[.!?…。！？~♥][\p{Pe}\p{Pf}"'*]*$|[」』”"]$/u.test(line)) ended++
      if (/[.!?…]["”’)]*\s+["“‘(]?\p{Lu}/u.test(line)) several++
    })
  }
  const joined = lengths.length
  if (joined < 4) return false
  lengths.sort((a, b) => a - b)
  if (lengths[joined >> 1] >= NO_WRAP) return true
  // With blank lines too, one line may be one sentence of a paragraph.
  const hasBreaks = joined < (joined + breaks) * 0.93
  if (ended >= joined * 0.75) return !hasBreaks || (joined >= 20 && several >= joined * 0.1)
  return !hasBreaks && joined >= 20 && !isWrapped(lengths)
}

/** Are many lines about as long as each other, or near the longest? Two tests,
 *  since a book may hold a table or licence that is wider than its text. */
function isWrapped(sorted: readonly number[]): boolean {
  const many = sorted.length * 0.4
  const full = sorted[Math.floor(sorted.length * 0.95)] * 0.75
  if (sorted.filter((n) => n >= full).length >= many) return true
  let from = 0
  return sorted.some((width, i) => {
    while (sorted[from] < width * 0.8) from++
    return width >= 20 && i - from + 1 >= many
  })
}

/** Blank lines between the lines, so that they stay paragraphs. */
export const separateLines = (text: string): string => text.replace(/\n/g, '\n\n')

export function textToBlocks(text: string, lineBreaks: LineBreaks): Block[] {
  if (lineBreaks !== 'preserve') return textToParagraphBlocks(text)
  const blocks: Block[] = []
  for (const para of text.split(/\n\s*\n/)) {
    const lines = para
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter((line) => line !== '')
    if (lines.length === 0) continue
    const inlines: Inline[] = []
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) inlines.push({ kind: 'text', text: '\n' })
      inlines.push({ kind: 'text', text: lines[i] })
    }
    blocks.push({ kind: 'paragraph', inlines, anchors: [] })
  }
  return blocks
}
