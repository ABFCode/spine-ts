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
 * Web novels have one paragraph per line, without blank lines between. There
 * nearly every line ends like a sentence; in wrapped text only the last line of
 * a paragraph does. Blank lines are added, so that they stay paragraphs.
 */
export function separateParagraphs(text: string): string {
  const lines = text.split('\n').map((line) => line.trim())
  const joined = lines.filter((line, i) => line !== '' && lines[i + 1])
  if (joined.length < 4) return text
  const ended = joined.filter((line) => /[.!?…。！？~♥][\p{Pe}\p{Pf}"'*]*$|[」』”"]$/u.test(line)).length
  const lengths = joined.map((line) => line.length).sort((a, b) => a - b)
  if (ended < joined.length * 0.75 && lengths[lengths.length >> 1] < NO_WRAP) return text
  return text.replace(/\n/g, '\n\n')
}

export function textToBlocks(text: string, lineBreaks: LineBreaks): Block[] {
  if (lineBreaks !== 'preserve') return textToParagraphBlocks(separateParagraphs(text))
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
