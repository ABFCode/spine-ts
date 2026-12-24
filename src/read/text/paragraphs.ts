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
 * Has this book one paragraph per line, without blank lines between, as most
 * web novels have? Then nearly every line ends like a sentence; in wrapped text
 * only the last line of a paragraph does. Judged on the whole book, so that a
 * short scene or a status sheet is not read in another way than the rest.
 */
export function hasLineParagraphs(texts: readonly string[]): boolean {
  let breaks = 0
  let ended = 0
  const lengths: number[] = []
  for (const text of texts) {
    const lines = text.trim().split('\n')
    lines.forEach((raw, i) => {
      const line = raw.trim()
      if (line === '' || i === lines.length - 1) return
      if (lines[i + 1].trim() === '') breaks++
      else {
        lengths.push(line.length)
        if (/[.!?…。！？~♥][\p{Pe}\p{Pf}"'*]*$|[」』”"]$/u.test(line)) ended++
      }
    })
  }
  const joined = lengths.length
  if (joined < 4) return false
  lengths.sort((a, b) => a - b)
  if (lengths[joined >> 1] >= NO_WRAP) return true
  // the author's own blank lines mark the paragraphs
  const share = joined / (joined + breaks)
  if (share < 0.93) return false
  if (ended >= joined * 0.75) return true
  // Thai and others write no sentence marks. Wrapped lines are of one length.
  const full = lengths[Math.floor(joined * 0.95)] * 0.8
  return joined >= 20 && ended < joined * 0.05 && share >= 0.98 && lengths.filter((n) => n >= full).length < joined * 0.4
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
