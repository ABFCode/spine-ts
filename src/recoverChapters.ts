// Chapters for books whose contents list is of no use: converters often leave
// a single entry ("Start"), or point every entry at the first page. The book
// itself usually still shows where its chapters start.
import { blockToText } from './chunk'
import { CHAPTER_WORD, CJK_CHAPTER, FRONT_BACK, NUMBERISH, PART_WORD } from './headingWords'
import { isExternalHref } from './util'
import type { ChapterSource, CutPoint } from './chapters'
import type { Block } from './types'

/** Below this many characters a book may well be one chapter. */
const LONG_BOOK = 100_000
/** The contents list is of no use when one chapter holds this much of the book. */
const COLLAPSED = 0.8
/** Recovered chapters are used when the longest one holds less than this. */
const USEFUL = 0.5
const MAX_TITLE = 80

// "7", "- VII -", "Seven."; not the "Seven?" or "seven." of a conversation
const NUMBER_ONLY = new RegExp(`^[-–—•*~#.\\s]*${NUMBERISH}[-–—•*~#.:\\s]*$`, 'iu')
const isNumber = (text: string): boolean => NUMBER_ONLY.test(text) && !/^\P{L}*\p{Ll}{2}/u.test(text)

interface Line {
  spineIndex: number
  blockIndex: number
  /** Characters of the book before this block. */
  offset: number
  text: string
  block: Block
}

interface Cut extends CutPoint {
  offset: number
}

const normalize = (title: string): string => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

/** The share of `total` in the longest chapter that cuts at `offsets` give. */
function longestShare(offsets: number[], total: number): number {
  const sorted = [0, ...offsets, total].sort((a, b) => a - b)
  let longest = 0
  for (let i = 1; i < sorted.length; i++) longest = Math.max(longest, sorted[i] - sorted[i - 1])
  return total === 0 ? 0 : longest / total
}

/**
 * Remove the lines of a printed contents page, which look like the chapters it
 * lists: four or more in a row with next to no text between them. When the
 * first chapter follows directly, its title is there for the second time.
 */
function withoutListing(cuts: Cut[]): Cut[] {
  const out: Cut[] = []
  for (let i = 0; i < cuts.length; ) {
    let end = i + 1
    while (end < cuts.length && cuts[end].offset - cuts[end - 1].offset < 200) end++
    const run = cuts.slice(i, end)
    if (run.length < 4) out.push(...run)
    else {
      const seen = new Set<string>()
      const again = run.findIndex((cut) => seen.size === seen.add(normalize(cut.label)).size)
      if (again !== -1) out.push(...run.slice(again, again + 3))
    }
    i = end
  }
  // a title repeated at the top of every page starts a chapter only once
  return out.filter((cut, i) => i === 0 || normalize(cut.label) !== normalize(out[i - 1].label))
}

/** Do bare digits count chapters (each one more, or from 1 again), not pages? */
function countsUp(cuts: Cut[]): boolean {
  const numbers = cuts.map(({ label }) => /^\P{L}*$/u.test(label) && Number(label.match(/\d+/)?.[0])).filter((n) => typeof n === 'number')
  const steps = numbers.filter((n, i) => i === 0 || n === 1 || n === numbers[i - 1] + 1)
  return steps.length >= numbers.length * 0.8
}

/** Titles without the page numbers of a printed contents list ("Four. 49"). */
function withoutPageNumbers(cuts: Cut[]): Cut[] {
  const parts = cuts.map(({ label }) => /^(.*[\p{L}\p{N}].*?)[\s.…]+(\d{1,4})$/u.exec(label))
  const pages = parts.flatMap((part) => (part ? [Number(part[2])] : []))
  const rising = pages.filter((page, i) => i === 0 || page >= pages[i - 1]).length >= pages.length * 0.9
  const counting = pages.filter((page, i) => i > 0 && page === pages[i - 1] + 1).length > pages.length / 2
  if (pages.length < cuts.length * 0.8 || !rising || counting) return cuts
  return cuts.map((cut, i) => (parts[i] ? { ...cut, label: parts[i][1] } : cut))
}

/** Better cut points than `tocCuts`, or undefined when those will do. */
export function recoverCuts(src: ChapterSource, tocCuts: CutPoint[]): CutPoint[] | undefined {
  // Compressed sizes tell which books to look at without reading them.
  if (src.size) {
    const starts: number[] = []
    let total = 0
    for (let i = 0; i < src.spine.length; i++) {
      starts.push(total)
      total += src.size(i)
    }
    const at = (cut: CutPoint) =>
      starts[cut.spineIndex] +
      (cut.blockIndex === 0 ? 0 : (src.size!(cut.spineIndex) * cut.blockIndex) / Math.max(1, src.blocks(cut.spineIndex).length))
    if (longestShare(tocCuts.map(at), total) < COLLAPSED - 0.15) return undefined
  }

  const lines: Line[] = []
  const documentStarts: number[] = []
  let total = 0
  for (let spineIndex = 0; spineIndex < src.spine.length; spineIndex++) {
    documentStarts.push(total)
    src.blocks(spineIndex).forEach((block, blockIndex) => {
      const text = blockToText(block).trim()
      lines.push({ spineIndex, blockIndex, offset: total, text, block })
      total += text.length
    })
  }
  const offsets = new Map(lines.map((line) => [`${line.spineIndex}:${line.blockIndex}`, line.offset]))
  const offsetOf = (at: { spineIndex: number; blockIndex: number }): number =>
    offsets.get(`${at.spineIndex}:${at.blockIndex}`) ?? documentStarts[at.spineIndex] ?? total
  if (total < LONG_BOOK || longestShare(tocCuts.map(offsetOf), total) < COLLAPSED) return undefined

  const cutAt = (line: Line, label = line.text): Cut => ({
    spineIndex: line.spineIndex,
    blockIndex: line.blockIndex,
    offset: line.offset,
    label: label.replace(/\s+/g, ' '),
    href: src.spine[line.spineIndex].href,
    depth: 0,
  })
  const short = lines.filter(({ text, block }) => text !== '' && text.length <= MAX_TITLE && !block.table && !block.figure)
  const titled = (test: (text: string) => boolean): Cut[] => withoutListing(short.filter(({ text }) => test(text)).map((line) => cutAt(line)))
  /** Enough chapters, none of them so short that they must be something else. */
  const plausible = (cuts: Cut[], average: number): boolean => cuts.length >= 3 && total / cuts.length >= average

  const candidates: Cut[][] = []
  const consider = (cuts: Cut[], average = 1500): void => {
    if (plausible(cuts, average) && longestShare(cuts.map((cut) => cut.offset), total) < USEFUL) candidates.push(cuts)
  }

  consider(withoutPageNumbers(linkedCuts(src, lines, offsetOf)))

  // The entries of a list whose targets are lost still name the chapters.
  const labels = new Set(tocLabels(src).map(normalize).filter(Boolean))
  if (labels.size >= 3) consider(titled((text) => labels.has(normalize(text))))

  const headings = short.filter(({ block }) => block.kind === 'heading')
  let byHeading: Cut[] = []
  for (const level of new Set(headings.map(({ block }) => block.level ?? 1).sort((a, b) => a - b))) {
    const cuts = withoutListing(headings.filter(({ block }) => (block.level ?? 1) <= level).map((line) => cutAt(line)))
    if (plausible(cuts, byHeading.length >= 3 ? 6000 : 1500)) byHeading = cuts
  }
  consider(byHeading)

  const announces = (text: string): boolean => [CHAPTER_WORD, PART_WORD, FRONT_BACK, CJK_CHAPTER].some((rule) => rule.test(text))
  consider(titled(announces))
  // bare numbers may be page numbers, which come more often
  const numbered = titled((text) => announces(text) || isNumber(text))
  if (countsUp(numbered)) consider(numbered, 4000)

  // Files may be chapters, unless a converter cut them to one size.
  const files = lines.filter((line, i) => i === 0 || line.spineIndex !== lines[i - 1].spineIndex)
  const largest = longestShare(files.map((line) => line.offset), total) * total
  if (files.length >= 8 && largest < 100_000 && total / files.length < largest * 0.65) {
    const isTitle = ({ text, block }: Line) =>
      text.length <= MAX_TITLE && !/[.,;:]$/.test(text) && !block.figure && !block.inlines?.some(({ kind }) => kind === 'image')
    consider(files.map((line) => cutAt(line, isTitle(line) ? line.text : '')))
  }

  const share = (cuts: Cut[]) => longestShare(cuts.map((cut) => cut.offset), total)
  const best = Math.min(...candidates.map(share))
  const found = candidates.find((cuts) => share(cuts) <= best * 1.5)
  if (!found) return undefined

  // Entries of the list that do lead somewhere else are kept.
  const names = new Set(found.map((cut) => normalize(cut.label)))
  const places = new Set(found.map((cut) => cut.offset))
  const kept = tocCuts.filter((cut) => !names.has(normalize(cut.label)) && !places.has(offsetOf(cut)))
  return [...found.map(({ offset: _, ...cut }) => cut), ...kept].sort(
    (a, b) => a.spineIndex - b.spineIndex || a.blockIndex - b.blockIndex,
  )
}

function tocLabels(src: ChapterSource): string[] {
  const labels: string[] = []
  const pending = [...src.toc]
  for (let item = pending.pop(); item; item = pending.pop()) {
    labels.push(item.label)
    for (const child of item.children) pending.push(child)
  }
  return labels
}

/** Where the lines of a contents page inside the book lead. */
function linkedCuts(src: ChapterSource, lines: Line[], offsetOf: (at: { spineIndex: number; blockIndex: number }) => number): Cut[] {
  const links: (Cut & { from: number })[] = []
  const lineAt = new Map(lines.map((line, i) => [`${line.spineIndex}:${line.blockIndex}`, i]))
  const times = new Map<string, number>()
  for (const { text, block, offset: from } of lines) {
    for (const { kind, href, text: raw } of block.inlines ?? []) {
      const label = (raw ?? '').replace(/\s+/g, ' ').trim()
      // a link in running text, or a note's number, is not an entry
      if (kind !== 'link' || !href || isExternalHref(href) || label.length < text.length * 0.6) continue
      if (label.length > MAX_TITLE || !/\p{L}/u.test(label)) continue
      let at: { spineIndex: number; blockIndex: number } | undefined = src.resolveAnchor(href)
      if (!at) continue
      // some converters put the target just below the title
      const above = lines[(lineAt.get(`${at.spineIndex}:${at.blockIndex}`) ?? 0) - 1]
      if (above && normalize(above.text) === normalize(label)) at = above
      times.set(label, (times.get(label) ?? 0) + 1)
      links.push({ spineIndex: at.spineIndex, blockIndex: at.blockIndex, offset: offsetOf(at), label, href, depth: 0, from })
    }
  }
  const inOrder = (cuts: typeof links): Cut[] => {
    const places = new Set<number>()
    return cuts
      .filter(({ label, offset }) => times.get(label)! <= 2 && !places.has(offset) && places.add(offset)) // not "Back to contents"
      .sort((a, b) => a.offset - b.offset)
      .map(({ from: _, ...cut }) => cut)
  }
  // Chapter titles often link back to the list, so only one direction counts.
  const onward = inOrder(links.filter(({ from, offset }) => offset > from))
  const back = inOrder(links.filter(({ from, offset }) => offset < from))
  return back.length > onward.length ? back : onward
}
