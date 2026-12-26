// Chapters for books whose contents list is of no use: converters often leave
// a single entry ("Start"), or point every entry at the first page. The book
// itself usually still shows where its chapters start.
import { blockToText } from './chunk'
import { CHAPTER_WORD, CJK_CHAPTER, CJK_VOLUME, FRONT_BACK, PART_WORD } from './headingWords'
import { countedChapter, countedLines, isFrontOrBack } from './otherLanguages'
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

/** A title of one chapter or more shorter than this holds nothing itself. */
const EMPTY = 200

const UNITS = (
  'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'
).split(' ')
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100 }

/** The number in "7", "- VII -", or "Twenty-One."; not in the "two." or "Two?" of a conversation. */
export function numberOf(text: string): number | undefined {
  const parts = text.split(/[-–—•*~#.:\s]+/).filter(Boolean)
  if (parts.length === 0 || /^\p{Ll}{2}/u.test(parts[0])) return undefined
  if (parts.length === 1) {
    const only = parts[0].toLowerCase()
    if (/^[1-9]\d{0,2}$/.test(only)) return Number(only)
    if (/^c{0,3}(?:xc|xl|l?x{0,3})(?:ix|iv|v?i{0,4})$/.test(only)) {
      return [...only].reduce((sum, c, i) => sum + (ROMAN[c] < (ROMAN[only[i + 1]] ?? 0) ? -ROMAN[c] : ROMAN[c]), 0)
    }
  }
  let value = 0
  for (const part of parts.map((part) => part.toLowerCase())) {
    if (UNITS.includes(part)) value += UNITS.indexOf(part) + 1
    else if (TENS.includes(part)) value += (TENS.indexOf(part) + 2) * 10
    else if (part === 'hundred') value *= 100
    else if (part !== 'and') return undefined
  }
  return value || undefined
}

/** "第五則 小乞兒真心孝義" at the start of the paragraph it is the title of, as in
 *  older Chinese books; '' if there is none. */
function gluedTitle(text: string): string {
  if (!/^第/.test(text)) return ''
  const [number, title = '', more = ''] = text.slice(0, MAX_TITLE).split(/\s+/)
  const isName = (word: string) => /^(?!第)\p{sc=Han}{2,14}$/u.test(word)
  if (countedChapter(number)?.n === undefined || !isName(title)) return ''
  // a title of two lines, as long as each other: 櫳翠庵茶品梅花雪 怡紅院劫遇母蝗虫
  return title.length >= 5 && more.length === title.length && isName(more) ? `${number} ${title} ${more}` : `${number} ${title}`
}

/** "Chapter One It was a cold morning…": titles that a converter has run into the text
 *  below. That they count sets them apart from sentences. */
function gluedNumbers(lines: readonly Line[]): [Line, string][] {
  interface Reading { n: number; label: string; isSure: boolean }
  const byWord = new Map<string, { line: Line; readings: Reading[] }[]>()
  for (const line of lines) {
    const start = line.text.slice(0, 80)
    const [label, word, first] = /^(\p{Lu}[\p{L}\p{M}]{2,14})\.?\s+([\p{L}\d]{1,12}(?:-\p{L}{3,5})?)/u.exec(start) ?? []
    if (label === undefined) continue
    // "Chapter Twenty One day in spring" has two readings
    const second = /ty$/i.test(first) ? /^\s\p{L}{3,5}(?!\p{L})/u.exec(start.slice(label.length))?.[0] ?? '' : ''
    const readings = [label, label + second].flatMap((label, i): Reading[] => {
      const n = i === 0 || second !== '' ? numberOf(label.slice(word.length)) : undefined
      // not "Note 5" or "Fig. 5"
      const isTitle = n !== undefined && (CHAPTER_WORD.test(`${word} ${n}`) || countedChapter(`${word} ${n}`) !== undefined)
      return isTitle ? [{ n: n!, label, isSure: !/^\s*\p{Ll}/u.test(start.slice(label.length)) }] : []
    })
    if (readings.length === 0) continue
    const key = word.toLowerCase()
    byWord.set(key, byWord.get(key) ?? [])
    byWord.get(key)!.push({ line, readings })
  }
  let best: [Line, string][] = []
  for (const all of byWord.values()) {
    const has = (i: number, wanted: number) => all[i]?.readings.some(({ n, isSure }) => isSure && n === wanted)
    // "Chapter 5 of the law says" is a sentence, but not where 5 is missing between 4 and 6
    const entries = all
      .map(({ line, readings }, i) => ({ line, readings: readings.filter(({ n, isSure }) => isSure || ((n === 1 || has(i - 1, n - 1)) && has(i + 1, n + 1))) }))
      .filter(({ readings }) => readings.length > 0)
    const counted: [Line, string][] = []
    let last = 0
    entries.forEach(({ line, readings }, i) => {
      const is = (wanted: number) => readings.find(({ n }) => n === wanted)
      // the next number, one after a title that is lost, or the next volume
      const found = is(last + 1) ?? is(last + 2) ?? (entries[i + 1]?.readings.some(({ n }) => n === 2) ? is(1) : undefined)
      if (!found) return
      last = found.n
      counted.push([line, found.label])
    })
    if (counted.length >= 4 && counted.length >= entries.length * 0.6 && counted.length > best.length) best = counted
  }
  return best
}

interface Line {
  spineIndex: number
  blockIndex: number
  /** Characters of the book before this block. */
  offset: number
  text: string
  block: Block
}

const isPicture = ({ block }: { block: Block }): boolean =>
  block.figure !== undefined || (block.inlines ?? []).some(({ kind }) => kind === 'image')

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

const place = (at: { spineIndex: number; blockIndex: number }): string => `${at.spineIndex}:${at.blockIndex}`

/**
 * Join titles with next to no text between them: "Part One" and "Chapter 1",
 * or a number and a name. Four or more in a row are a printed contents page and
 * go, except for the first titles again at its end: there the book begins.
 */
function withoutListing(cuts: Cut[], total: number): Cut[] {
  const out: Cut[] = []
  for (let i = 0; i < cuts.length; ) {
    let end = i + 1
    while (end < cuts.length && cuts[end].offset - cuts[end - 1].offset < EMPTY) end++
    let run = cuts.slice(i, end)
    if (run.length >= 4) {
      const names = run.map((cut) => normalize(cut.label))
      const size = [3, 2, 1].find((n) => names.length - n >= 3 && names.slice(-n).every((name, k) => name === names[k]))
      run = size ? run.slice(-size) : []
    }
    i = end
    if (run.length === 0) continue
    const joined = [...new Set(run.map((cut) => cut.label))].join(' ')
    const cut = { ...run[0], label: joined.length <= MAX_TITLE ? joined : run[run.length - 1].label }
    // a title repeated at the top of every page starts a chapter only once
    if (out.length === 0 || normalize(cut.label) !== normalize(out[out.length - 1].label)) out.push(cut)
  }
  // A list with some words on each chapter: the same titles, with far less text.
  const lengths = out.map((cut, i) => (out[i + 1]?.offset ?? total) - cut.offset)
  const longest = new Map<string, number>()
  out.forEach((cut, i) => longest.set(normalize(cut.label), Math.max(lengths[i], longest.get(normalize(cut.label)) ?? 0)))
  return out.filter((cut, i) => lengths[i] >= longest.get(normalize(cut.label))! * 0.05)
}

/** Without the numbers that do not count chapters: pages, years, a countdown. */
function withoutStrayNumbers(lines: Line[]): Line[] {
  const numbers = lines.flatMap((line) => numberOf(line.text) ?? [])
  let i = 0
  let last = 0
  return lines.filter((line) => {
    const n = numberOf(line.text)
    if (n === undefined) return true
    const fits = n === last + 1 || numbers[i + 1] === n + 1
    i++
    if (fits) last = n
    return fits
  })
}

/** Titles without the page numbers of a printed contents list ("Four. 49"). */
function withoutPageNumbers(cuts: Cut[], total: number): Cut[] {
  const parts = cuts.map(({ label }) => {
    const number = /(?:^|\D)(\d{1,4})$/.exec(label)?.[1]
    if (!number) return undefined
    let end = label.length - number.length
    const digits = end
    while (end > 0 && /[\s.…]/.test(label[end - 1])) end--
    return end > 0 && end < digits ? { title: label.slice(0, end), page: Number(number) } : undefined
  })
  const pages = parts.flatMap((part) => (part ? [part.page] : []))
  if (pages.length < cuts.length * 0.8) return cuts
  // Page numbers grow with the text; "Sonnet 18" and "Winter 1914" do not.
  const perPage = parts.flatMap((part, i) => (part && part.page > 20 ? [cuts[i].offset / part.page] : [])).sort((a, b) => a - b)
  const usual = perPage[perPage.length >> 1] ?? total
  const steady = perPage.filter((size) => size > usual * 0.75 && size < usual * 1.33).length >= perPage.length * 0.8
  const titles = new Set(parts.map((part, i) => part?.title ?? cuts[i].label))
  const rising = pages.filter((page, i) => i === 0 || page >= pages[i - 1]).length >= pages.length * 0.9
  const counting = pages.filter((page, i) => i > 0 && page === pages[i - 1] + 1).length > pages.length / 2
  if (!rising || counting || !steady || titles.size < 3) return cuts
  return cuts.map((cut, i) => ({ ...cut, label: parts[i]?.title ?? cut.label }))
}

/** Better cut points than `tocCuts`, or undefined when those will do. */
export function recoverCuts(src: ChapterSource, tocCuts: CutPoint[]): CutPoint[] | undefined {
  // Without a list the book is cut at its files.
  const current = tocCuts.length > 0 ? tocCuts : src.spine.map((_, spineIndex) => ({ spineIndex, blockIndex: 0 }))
  // Compressed sizes tell which books to look at without reading them.
  if (src.size) {
    const starts: number[] = []
    let total = 0
    for (let i = 0; i < src.spine.length; i++) {
      starts.push(total)
      total += src.size(i)
    }
    const at = (cut: { spineIndex: number; blockIndex: number }) =>
      starts[cut.spineIndex] +
      (cut.blockIndex === 0 ? 0 : (src.size!(cut.spineIndex) * cut.blockIndex) / Math.max(1, src.blocks(cut.spineIndex).length))
    if (longestShare(current.map(at), total) < COLLAPSED - 0.15) return undefined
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
  const offsets = new Map(lines.map((line) => [place(line), line.offset]))
  const offsetOf = (at: { spineIndex: number; blockIndex: number }): number =>
    offsets.get(place(at)) ?? documentStarts[at.spineIndex] ?? total
  const held = longestShare(current.map(offsetOf), total)
  if (total < LONG_BOOK || held < COLLAPSED) return undefined

  const cutAt = (line: Line, label = line.text): Cut => ({
    spineIndex: line.spineIndex,
    blockIndex: line.blockIndex,
    offset: line.offset,
    label: label.replace(/\s+/g, ' '),
    href: src.spine[line.spineIndex].href,
    depth: 0,
  })
  // A title may span lines ("CHAPTER II / WOODCRAFT / By ..."); two name it.
  const short = lines.flatMap((line) => {
    if (line.text === '' || line.block.table || line.block.figure) return []
    if (line.text.length > MAX_TITLE * 3) {
      const title = gluedTitle(line.text)
      return title === '' ? [] : [{ ...line, text: title }]
    }
    if (line.text.length <= MAX_TITLE) return [line]
    const rows = line.text.split('\n').filter((row) => row.trim() !== '')
    if (rows.length < 2 || rows[0].length > MAX_TITLE) return []
    const two = `${rows[0]} ${rows[1]}`
    return [{ ...line, text: two.length <= MAX_TITLE ? two : rows[0] }]
  })
  const titled = (test: (text: string) => boolean): Cut[] =>
    withoutListing(withoutStrayNumbers(short.filter(({ text }) => test(text))).map((line) => cutAt(line)), total)
  /** Enough chapters, none of them so short that they must be something else. */
  const plausible = (cuts: Cut[], average: number): boolean => cuts.length >= 3 && total / cuts.length >= average

  const share = (cuts: Cut[]) => longestShare(cuts.map((cut) => cut.offset), total)
  const candidates: Cut[][] = []
  const consider = (cuts: Cut[], average = 1500): boolean => {
    const good = plausible(cuts, average) && share(cuts) < USEFUL
    if (good) candidates.push(cuts)
    return good
  }

  // Links to pictures and tables are a list of plates, unless nothing else is found.
  const linked = linkedCuts(src, lines, offsetOf)
  const isExhibit = ({ block }: Line) => block.table !== undefined || isPicture({ block })
  const exhibits = new Set(lines.filter(isExhibit).map(place))
  consider(withoutPageNumbers(linked.filter((cut) => !exhibits.has(place(cut))), total))

  // The entries of a list whose targets are lost still name the chapters.
  // Compare them strictly first: the title "Run" is not the line "“Run!”".
  const spaced = (text: string) => text.toLowerCase().replace(/\s+/g, ' ')
  const labels = tocLabels(src).filter((label) => normalize(label) !== '')
  const strict = new Set(labels.map((label) => spaced(label).trim()))
  const loose = new Set(labels.map(normalize))
  if (strict.size >= 3 && !consider(titled((text) => strict.has(spaced(text))))) consider(titled((text) => loose.has(normalize(text))))

  const headings = short.filter(({ block }) => block.kind === 'heading')
  let byHeading: Cut[] = []
  for (const level of new Set(headings.map(({ block }) => block.level ?? 1).sort((a, b) => a - b))) {
    const cuts = withoutListing(headings.filter(({ block }) => (block.level ?? 1) <= level).map((line) => cutAt(line)), total)
    if (plausible(cuts, byHeading.length >= 3 ? 6000 : 1500)) byHeading = cuts
    if (byHeading.length >= 3 && share(byHeading) < 0.15) break // chapters; what follows are their sections
  }
  consider(byHeading)

  const announces = (text: string): boolean => [CHAPTER_WORD, PART_WORD, FRONT_BACK, CJK_CHAPTER, CJK_VOLUME].some((rule) => rule.test(text))
  consider(titled(announces))
  // bare numbers may be page numbers, which come more often
  consider(titled((text) => announces(text) || numberOf(text) !== undefined), 4000)
  if (candidates.length === 0) {
    const counted = countedLines(short.flatMap((line) => {
      const count = countedChapter(line.text)
      return count ? [[line, count] as const] : []
    }))
    const [first, last] = [counted[0]?.offset ?? 0, counted.at(-1)?.offset ?? 0]
    const around = short.filter(({ text, offset }) => (offset < first || offset > last) && isFrontOrBack(text))
    consider(withoutListing([...counted, ...around].sort((a, b) => a.offset - b.offset).map((line) => cutAt(line)), total))
  }

  // Files may be chapters: most begin with a title or picture, or are named so,
  // and they differ in length. A converter that cuts by size makes them equal.
  const files = lines.filter((line, i) => i === 0 || line.spineIndex !== lines[i - 1].spineIndex)
  const isTitle = (line: Line) => line.text !== '' && line.text.length <= MAX_TITLE && !/[.,;:]$/.test(line.text) && !isPicture(line)
  const isNamed = ({ spineIndex }: Line) => /^ch(?:ap(?:ter)?)?[-_ ]?\d/i.test(src.spine[spineIndex].href.split('/').at(-1)!)
  const starts = files.filter((line) => isTitle(line) || isPicture(line) || isNamed(line))
  const largest = longestShare(files.map((line) => line.offset), total) * total
  if (starts.length >= Math.max(8, files.length / 2) && largest < 100_000 && total / files.length < largest * 0.65) {
    consider(files.map((line) => cutAt(line, isTitle(line) ? line.text : '')), 4000) // shorter ones are pages
  }

  if (candidates.length === 0) consider(linked)
  if (candidates.length === 0) consider(gluedNumbers(lines).map(([line, label]) => cutAt(line, label)))
  if (candidates.length === 0) consider(withoutListing(listedCuts(lines, short).map((line) => cutAt(line)), total))

  const best = Math.min(...candidates.map(share))
  const found = candidates.find((cuts) => share(cuts) <= best * 1.5)
  const share100 = `${Math.round(held * 100)}% of the book`
  const useless = tocCuts.length > 0 ? `the contents list puts ${share100} in one chapter` : `there is no working contents list, and one file holds ${share100}`
  if (!found) {
    const files = documentStarts.filter((start, i) => (documentStarts[i + 1] ?? total) > start).length
    src.warn?.(`${useless}, and nothing in the text shows where others start` + (files > 1 ? `; granularity 'spine' cuts at its ${files} files` : ''))
    return undefined
  }
  src.warn?.(`${useless}; chapters were found in the text instead`)

  // Entries of the list that do lead somewhere are kept, and so are their names,
  // except for the one name of a stub.
  const names = new Set(found.map((cut) => normalize(cut.label)))
  const entries = new Map(tocCuts.map((cut) => [place(cut), cut]))
  const cuts = found.map(({ offset: _, ...cut }): CutPoint => {
    const entry = entries.get(place(cut))
    return entry && (cut.label === '' || tocCuts.length >= 3) ? entry : cut
  })
  const taken = new Set(found.map(place))
  const kept = tocCuts.filter((cut) => !names.has(normalize(cut.label)) && !taken.has(place(cut)))
  return [...cuts, ...kept].sort((a, b) => a.spineIndex - b.spineIndex || a.blockIndex - b.blockIndex)
}

/** Above a list of pictures or persons */
const NO_CONTENTS =
  /^\P{L}*(?:(?:list of |full-page |the )*(?:illustrations?|plates|figures|maps|persons|characters)(?: of the play)?|dramatis person(?:ae|æ)|(?:liste |table )?des (?:illustrations|gravures|planches|figures)|personnages|(?:verzeichnis der )?(?:abbildungen|bilder|tafeln)|personen|(?:lista de |[íi]ndice de )?(?:ilustraciones|l[áa]minas|grabados)|personajes|(?:elenco delle )?(?:illustrazioni|tavole|incisioni)|personaggi|(?:lijst (?:van|der) )?(?:illustrati[eë]n|platen|afbeeldingen)|personer|illustrationer|kuvat|henkil[öo]t)\P{L}*$/iu

/** A row of a contents page: which one it is, and the lines it may stand for. */
interface Entry {
  row: number
  lines: Line[]
}
/** The longest sequence that goes forward in the book, with at most one line of each
 *  row; and how many rows it spans. */
function rising(entries: readonly Entry[]): { found: Line[]; span: number } {
  interface Step { row: number; line: Line; before?: Step }
  const ends: Step[] = [] // of the best sequence of each length
  for (const { row, lines } of entries) {
    for (let i = lines.length - 1; i >= 0; i--) {
      let [from, to] = [0, ends.length]
      while (from < to) {
        const middle = (from + to) >> 1
        if (ends[middle].line.offset < lines[i].offset) from = middle + 1
        else to = middle
      }
      ends[from] = { row, line: lines[i], before: ends[from - 1] }
    }
  }
  const found: Line[] = []
  let first = 0
  for (let step = ends.at(-1); step; step = step.before) {
    found.push(step.line)
    first = step.row
  }
  return { found: found.reverse(), span: (ends.at(-1)?.row ?? 0) - first + 1 }
}

/** "Chapter One . . . . 12" without the page */
function withoutPage(text: string): string {
  const line = text.trimEnd()
  const digits = /\d{1,4}$/.exec(line)?.[0].length ?? 0
  let end = line.length - digits
  while (end > 0 && /[\s.…]/.test(line[end - 1])) end--
  return digits > 0 && line.length - digits - end >= 2 ? line.slice(0, end) : line
}

/** The lines that a contents page without links lists: they come again, in the same
 *  order, as lines of their own. */
function listedCuts(lines: readonly Line[], short: readonly Line[]): Line[] {
  // "Chapter One . . . . 12", "Notes[1]"
  const nameOf = (text: string) => normalize(withoutPage(text.replace(/\[\d+\]/g, '')))
  const places = new Map<string, Line[]>()
  for (const line of short) {
    const name = nameOf(line.text)
    const known = places.get(name)
    if (known) known.push(line)
    else places.set(name, [line])
  }
  const besidePicture = new Set(lines.flatMap((line, i) => (isPicture(line) || (lines[i - 1] && isPicture(lines[i - 1])) || (lines[i + 1] && isPicture(lines[i + 1])) ? [place(line)] : [])))
  let best: Line[] = []
  /** Of the list that is being read; and where it began and ended. */
  let entries: Entry[] = []
  let many = 0 // names that come often: of a play, or at the top of each page
  let isOther = false // a list of something else
  let [row, start, end] = [0, 0, 0]
  const finish = () => {
    // before the chapters, or behind them
    for (const isInFront of [true, false]) {
      const { found, span } = many > 1 ? { found: [], span: 0 } : rising(entries.map(({ row, lines }) => ({ row, lines: lines.filter(({ offset }) => (isInFront ? offset > end : offset < start)) })))
      if (found.length < 5 || found.length < span * 0.7 || found.length <= best.length) continue
      // captions, which stand beside their pictures
      if (found.filter((line) => besidePicture.has(place(line))).length > found.length / 2) continue
      // a name below each letter: the first chapter would be far below the list
      const pieces = found.slice(1).map(({ offset }, i) => offset - found[i].offset).sort((a, b) => a - b)
      if (isInFront && found[0].offset - end > pieces[pieces.length >> 1] * 0.7) continue
      best = found
    }
    ;[entries, many, isOther] = [[], 0, false]
  }
  let gap = 0
  for (const { text, offset } of lines) {
    for (const words of text.split('\n')) {
      const name = words.length <= MAX_TITLE ? nameOf(words) : words
      if (name.trim() === '') continue
      row++
      const all = /\p{L}/u.test(name) ? places.get(name) : undefined
      const known = all && all.length <= 4 ? all.filter((line) => line.offset !== offset) : []
      // the head of another list, unless this one lists it and it comes again
      if (NO_CONTENTS.test(words) && (entries.length === 0 || known.length === 0)) {
        finish()
        isOther = true
        gap = 0
        continue
      }
      if (all && all.length > 4 && entries.length > 0) many++
      if (known.length > 0 && known.length <= 3 && !isOther) {
        if (entries.length === 0) start = offset
        entries.push({ row, lines: known })
        end = offset
        gap = 0
      } else if (entries.length > 0 || isOther) {
        gap += words.length
        if (gap > EMPTY) finish()
      }
    }
  }
  finish()
  return best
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
  const lineAt = new Map(lines.map((line, i) => [place(line), i]))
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
      const above = lines[(lineAt.get(place(at)) ?? 0) - 1]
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
