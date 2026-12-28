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

/** A sentence ends within the line. Many scripts have no capitals to show the next. */
const SEVERAL = /(?<!^\d{1,3})[.!?…।॥۔؟]["”’)]*\s+["“‘(]?[\p{Lu}\p{Lo}]|[。！？][」』”’）]*[^\s」』”’）。！？…]/u

/** Lines longer than any page is wide. */
const NO_WRAP = 200

/**
 * Has this book one paragraph per line, as most web novels have? Lines that are
 * wrapped are nearly all of one length, and end anywhere. Judged on the whole
 * book, so that a short scene or a status sheet is not read in another way than
 * the rest.
 */
export function hasLineParagraphs(texts: readonly (readonly string[])[]): boolean {
  let breaks = 0
  let ended = 0 // like a sentence
  const joinedLines: string[] = []
  for (const lines of texts) {
    let above = ''
    let isBreak = false // empty lines since then
    for (const raw of lines) {
      const line = raw.trim()
      if (line === '') {
        isBreak = above !== ''
        continue
      }
      if (isBreak) breaks++
      else if (above !== '') {
        joinedLines.push(above)
        if (!/[\p{L}\p{N},;:]/u.test(above.slice(-1)) && /[.!?…。！？।॥۔؟~♥][\p{Pe}\p{Pf}"'*]*$|[」』”"]$/u.test(above)) ended++
      }
      above = line
      isBreak = false
    }
  }
  const joined = joinedLines.length
  if (joined < 4) return false
  const lengths = Uint32Array.from(joinedLines, (line) => line.length).sort()
  if (lengths[joined >> 1] >= NO_WRAP) return true
  // With blank lines too, one line may be one sentence of a paragraph.
  const hasBreaks = joined < (joined + breaks) * 0.93
  if (ended >= joined * 0.75) return !hasBreaks || (joined >= 20 && joinedLines.filter((line) => SEVERAL.test(line)).length >= joined * 0.1)
  return !hasBreaks && joined >= 20 && !isWrapped(lengths)
}

/** Are many lines about as long as each other, or near the longest? Two tests,
 *  since a book may hold a table or licence that is wider than its text. */
function isWrapped(sorted: Uint32Array): boolean {
  const many = sorted.length * 0.4
  const full = sorted[Math.floor(sorted.length * 0.95)] * 0.75
  if (sorted.filter((n) => n >= full).length >= many) return true
  let from = 0
  return sorted.some((width, i) => {
    while (sorted[from] < width * 0.8) from++
    return width >= 20 && i - from + 1 >= many
  })
}

/** Has this book no empty lines, but an indent where a paragraph begins? */
export function hasIndents(texts: readonly (readonly string[])[]): boolean {
  let [filled, blank, indented, afterEnd] = [0, 0, 0, 0]
  for (const lines of texts) {
    let above = ''
    for (const line of lines) {
      const text = line.trim()
      if (text === '') blank++
      else {
        filled++
        if (INDENT.test(line)) {
          indented++
          if (above === '' || /[.!?…:。！？—-][\p{Pe}\p{Pf}"'*]*$/u.test(above)) afterEnd++
        }
      }
      above = text
    }
  }
  return filled >= 4 && blank < filled * 0.03 && indented >= 3 && indented < filled * 0.7 && afterEnd >= indented * 0.8
}
const INDENT = /^(?: {2,}|\t|\u3000+)\S/

/** An empty line above each indent. */
export const separateIndents = (text: string): string => text.replace(/\n(?=(?: {2,}|\t|\u3000+)\S)/g, '\n\n')

const ITEM = /^\s*(?:([-*•–—])|(\d{1,3})[.)])\s+\S/

/** How wide the lines are where the text was wrapped, or Infinity where it was not. */
function wrapWidth(texts: readonly (readonly string[])[]): number {
  const found: number[] = []
  for (const lines of texts) {
    let above = '' // unless it is empty
    for (const line of lines) {
      const hasText = /\S/.test(line)
      if (hasText && above !== '') found.push(above.trimEnd().length)
      above = hasText ? line : ''
    }
  }
  const lengths = Uint32Array.from(found).sort()
  return lengths.length >= 20 && isWrapped(lengths) ? lengths[Math.floor(lengths.length * 0.9)] : Infinity
}

/** The items of a list, and what people say after a dash, on lines of their own.
 *  Where a text is wrapped at `width`, a line that had room for the next word was
 *  ended on purpose; at one that had none, a dash or number may come by chance. */
function separateItems(text: string, width: number): string {
  const lines = text.split('\n')
  const items = lines.map((line) => ITEM.exec(line))
  const isBlank = (i: number): boolean => !/\S/.test(lines[i] ?? '')
  const goesOn = (a: number, b: number): boolean => {
    const [one, two] = [items[a], items[b]]
    return !!one && !!two && (one[1] !== undefined ? one[1] === two[1] : Number(two[2]) === Number(one[2]) + 1)
  }
  const nextItem = (i: number): number => {
    let next = i + 1
    while (next < i + 8 && !isBlank(next) && !items[next]) next++
    return next
  }
  /** "I come on the\\n3. of May", "it rained - it always did\\n- and they left": but not
   *  three times in a row, from 1 if they are numbers. */
  const mayBeChance = (i: number, above: string, hasRoom: boolean): boolean => {
    const number = items[i]![2]
    const next = nextItem(i)
    if ((number === undefined || Number(number) === 1) && goesOn(i, next) && goesOn(next, nextItem(next))) return false
    return (width === Infinity ? above.length >= 25 : !hasRoom || number === undefined) && (number !== undefined ? /[\p{L}\p{M}\d,]$/u : /\s-\s|[,-]$/).test(above)
  }
  let last = -1 // the item above in this paragraph
  let count = 0 // of items up to it
  let isSame = true
  const separate = lines.map((line, i) => {
    if (last >= 0 && isBlank(i)) last = -1
    if (!items[i]) return line
    const isFirst = i === 0 || isBlank(i - 1)
    const above = isFirst ? '' : lines[i - 1].trimEnd()
    const word = /^\S+(?:\s+\S+)?/.exec(line.trim())![0] // with the dash or number
    const hasRoom = above.length + 1 + word.length <= width
    const next = nextItem(i)
    let isItem = goesOn(last, i) || goesOn(i, next)
    if (/[–—]/.test(items[i]![1] ?? '')) {
      // "the road — long as it was\n— went on"
      isItem = hasRoom && (isFirst || /[.!?…:;»”’")\]*_]$/.test(above)) && (isItem || width !== Infinity)
    } else if (isItem && !isFirst && last < 0 && !/[.!?…:;»”’")\]*_\d]$/.test(above) && mayBeChance(i, above, hasRoom)) {
      isItem = false
    } else if (isItem && !hasRoom) isItem = (goesOn(last, i) ? count : 0) + 1 + (goesOn(i, next) ? 1 + (goesOn(next, nextItem(next)) ? 1 : 0) : 0) >= 3
    if (isItem) {
      count = goesOn(last, i) ? count + 1 : 1
      last = i
    }
    if (!isItem || isFirst) return line
    isSame = false
    return `\n${line}`
  })
  return isSame ? text : separate.join('\n')
}

/** One below another line: the first is on a line of its own already. */
const HAS_ITEM = /\n[ \t]*(?:[-*•–—]|\d{1,3}[.)])[ \t]/

/** `separateItems` for the texts of a book. */
export function withItems(texts: readonly string[], lines: readonly (readonly string[])[]): (text: string) => string {
  const width = texts.some((text) => HAS_ITEM.test(text)) ? wrapWidth(lines) : 0
  return (text) => (HAS_ITEM.test(text) ? separateItems(text, width) : text)
}

/** Blank lines between the lines, so that they stay paragraphs. */
export const separateLines = (text: string): string => text.replace(/\n/g, '\n\n')

/** How far a line of verse is set in; a tab counts as four spaces. */
const indentOf = (line: string): number => /^[ \t]*/.exec(line)![0].replace(/\t/g, '    ').length
/** More is a line set to the right or in the middle, not verse, and stays at the side. */
const MAX_INDENT = 24

export function textToBlocks(text: string, lineBreaks: LineBreaks): Block[] {
  if (lineBreaks !== 'preserve') return textToParagraphBlocks(text)
  const blocks: Block[] = []
  const all = text.split('\n').filter((line) => /\S/.test(line)).map(indentOf)
  const usual = all.reduce((least, indent) => Math.min(least, indent), Infinity) // of a poem that is set in as a whole
  for (const para of text.split(/\n\s*\n/)) {
    const lines = para
      .split('\n')
      .filter((line) => /\S/.test(line))
      .map((line) => '\u00a0'.repeat(indentOf(line) - usual > MAX_INDENT ? 0 : indentOf(line) - usual) + line.replace(/[ \t\f\v]+/g, ' ').trim())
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
