// Reading a book's own contents page. Most books list their chapters at the
// front; finding each listed title in the text, in order, beats any guess at
// what a heading looks like, and works for unmarked titles ("Economy") and in
// any language.

import { announcesChapter } from './rules'

/** Words of a line, comparable across case, punctuation, and markup. "1.5" and
 *  "1-1" are one word: they number another chapter than "1". Only the start of
 *  an endless line is read, as normalizing it all can take minutes. */
export function words(s: string): string[] {
  const start = s.slice(0, 500).toLowerCase()
  // most lines of most books: the same without what other letters need
  if (PLAIN.test(start)) return start.replace(/['’]/g, '').match(/\d+(?:[.–-]\d+)+|[a-z\d]+/g) ?? []
  const text = start.normalize('NFKC').replace(/['’]/g, '').replace(/○/g, '〇')
  return text.match(/\p{N}+(?:[.–-]\p{N}+)+|[\p{L}\p{N}]+/gu) ?? []
}

const PLAIN = /^[\0-\x7f‘’“”–—]*$/

/** The first of `words`, without looking for the others where that is easy. */
export function firstWord(s: string): string | undefined {
  const start = s.slice(0, 40)
  if (PLAIN.test(start)) {
    const text = start.toLowerCase().replace(/['’]/g, '')
    const found = /\d+(?:[.–-]\d+)+|[a-z\d]+/.exec(text)
    // unless it may go on behind what was looked at
    if (found && found.index + found[0].length < text.length - 1) return found[0]
  }
  return words(s)[0]
}

export const isPrefix = (a: readonly string[], b: readonly string[]): boolean =>
  a.length <= b.length && a.every((word, i) => word === b[i])

const CONTENTS_HEADING =
  /^(?:the |table of |list of )?(?:contents|chapters)\b.{0,12}$|^table(?: des mati[eè]res)?\.?$|^(?:[ií]ndice|tabla|inhalt(?:sverzeichnis)?|sommaire|目次|目录|目錄)(?!\p{L}).{0,12}$/iu

/** Column headers and picture markers inside a list. */
const NOT_AN_ENTRY = /^(?:pages?|pag|seite|p[aá]gina|chapters?|chapter page|illustrations?)$/

/** How far a contents page may run, and into a book how far it may start. */
const MAX_ENTRY_LINES = 3000
const EARLY = 0.3
const LONGEST_ENTRY = 160
/** Of the listed titles, the share that must be found in the text. */
const MIN_FOUND = 0.45
/** Characters that no contents page has between two of its entries. */
const CHAPTER_TEXT = 600
/** Listed titles tried as the first chapter. */
const FIRST_ENTRIES = 12
/** Bounds on the search, far above any real book. */
const MAX_STARTS = 20
const MAX_COMPARISONS = 200_000

/** Shared by all parts of one book. */
export interface SearchBudget {
  left: number
}
export const searchBudget = (): SearchBudget => ({ left: MAX_COMPARISONS })

export interface ListedChapter {
  line: number
  /** Exclusive. A heading may span "CHAPTER I." and "The Period". */
  end: number
  title: string
}

export interface ContentsPage {
  /** Lines of the list itself, end exclusive. */
  start: number
  end: number
  chapters: ListedChapter[]
}

/** A run of lines with text; only a short one can be a heading. */
interface Paragraph {
  line: number
  end: number
  text: string
  /** Undefined for a long one. */
  first: string | undefined
  /** Only the few that begin like a title are read whole. */
  readonly words: string[]
}

function readParagraphs(lines: readonly string[]): Paragraph[] {
  const out: Paragraph[] = []
  for (let i = 0; i < lines.length; ) {
    if (lines[i].trim() === '') {
      i++
      continue
    }
    let end = i + 1
    while (end < lines.length && lines[end].trim() !== '') end++
    const text = lines.slice(i, Math.min(end, i + 6)).map((l) => l.trim()).join(' ')
    const isShort = end - i <= 5 && text.length <= 300
    let all: string[] | undefined
    out.push({
      line: i,
      end,
      text,
      first: isShort ? firstWord(text) : undefined,
      get words() {
        return (all ??= isShort ? words(text) : [])
      },
    })
    i = end
  }
  return out
}

/** "The Mail . . . . 12", or with a tab or dashes → "The Mail" */
export function withoutPageNumber(entry: string): string {
  const s = entry.trimEnd()
  let end = s.length
  while (end > 0 && /[0-9ivxlc]/i.test(s[end - 1])) end--
  let gap = end
  while (gap > 0 && /[.…·_–—\s-]/.test(s[gap - 1])) gap--
  const between = s.slice(gap, end)
  const leader = (between.match(/[.…·_–—-]/g)?.length ?? 0) >= 2
  // "CHAPTER  12" is a heading with a wide space, not chapter "CHAPTER" on page 12
  const column = /^(?:\d+|[ivxlc]+)$/.test(s.slice(end)) && /(?:\s{2}|\t)$/.test(between) && !announcesChapter(s.trim())
  return leader || column ? s.slice(0, gap) : s
}

/** How many paragraphs from `at` form the listed heading; 0 when they do not. */
function headingAt(paragraphs: readonly Paragraph[], at: number, entry: readonly string[]): number {
  let sofar: string[] = []
  for (let n = 1; n <= 3 && at + n <= paragraphs.length; n++) {
    const { first, words: next } = paragraphs[at + n - 1]
    if (first === undefined) break
    sofar = sofar.concat(next)
    if (sofar.length > entry.length) {
      // the list wrapped or shortened a long title
      return entry.length >= 4 && isPrefix(entry, sofar) && (n > 1 || sofar.length - entry.length <= 12) ? n : 0
    }
    if (!isPrefix(sofar, entry)) return 0
    if (sofar.length === entry.length) return n
  }
  // the text has only the start of it: "CHAPTER I" for "CHAPTER I The Period"
  const first = paragraphs[at].words
  return first.length >= 2 && isPrefix(first, entry) && /^(?:\d+|[ivxlcdm]+)$/.test(first[first.length - 1]) ? 1 : 0
}

interface Entry {
  line: number
  words: string[]
}

interface Link {
  at: number
  entry: number
  previous?: Link
}

/** Find a contents page and the chapters it lists. Undefined when the book has
 *  none, or its entries are mostly not to be found in the text. */
export function findContentsPage(lines: readonly string[], budget: SearchBudget = { left: MAX_COMPARISONS }): ContentsPage | undefined {
  const limit = Math.min(lines.length, Math.max(400, Math.floor(lines.length * EARLY)))
  const starts: number[] = []
  for (let i = 0; i < limit && starts.length < MAX_STARTS; i++) if (CONTENTS_HEADING.test(lines[i].trim())) starts.push(i + 1)
  if (starts.length === 0) return undefined

  const paragraphs = readParagraphs(lines)
  const byFirstWord = new Map<string, number[]>()
  paragraphs.forEach(({ first }, i) => {
    if (first === undefined) return
    const list = byFirstWord.get(first)
    if (list) list.push(i)
    else byFirstWord.set(first, [i])
  })
  const candidates = (entry: readonly string[]) => byFirstWord.get(entry[0]) ?? []
  const heading = (at: number, entry: readonly string[]) =>
    --budget.left < 0 ? 0 : headingAt(paragraphs, at, entry)

  /** Is there a chapter's worth of text before the next listed title? In the
   *  list itself, the next title is on the next line. */
  const opensChapter = (from: number, entries: readonly Entry[]) => {
    let text = 0
    for (let at = from; at < paragraphs.length && budget.left >= 0; at++) {
      if (entries.some((e) => heading(at, e.words) > 0)) return false
      text += paragraphs[at].text.length
      if (text >= CHAPTER_TEXT) return true
    }
    return false
  }

  /** The list ends where the first chapter begins: at a listed title with a
   *  chapter under it. */
  const findBody = (entries: readonly Entry[]) => {
    let body = lines.length
    for (const entry of entries) {
      for (const at of candidates(entry.words)) {
        const { line } = paragraphs[at]
        if (line >= body) break
        const used = line > entry.line + 1 ? heading(at, entry.words) : 0
        if (used === 0) continue
        let under = paragraphs[at + used]
        // a story's own first section: "I."
        if (under && /^(?:\d{1,3}|[ivxlc]{1,7})$/.test(under.words.join(' '))) under = paragraphs[at + used + 1]
        const prose = under && (under.end - under.line >= 3 || under.text.length > LONGEST_ENTRY)
        if (prose || opensChapter(at + used, entries.filter((e) => e.line < line))) body = line
      }
    }
    return body
  }

  const readList = (start: number): ContentsPage | undefined => {
    if (budget.left < 0) return undefined
    const entries: Entry[] = []
    let body = lines.length
    let blanks = 0
    for (let i = start; i < Math.min(body, start + MAX_ENTRY_LINES); i++) {
      const text = lines[i].trim()
      if (text === '') {
        if (++blanks > 6 && entries.length > 0) break
        continue
      }
      blanks = 0
      if (text.length > LONGEST_ENTRY) break
      const entry = words(withoutPageNumber(lines[i]))
      if (entry.length === 0 || NOT_AN_ENTRY.test(entry.join(' '))) continue
      entries.push({ line: i, words: entry })
      if (entries.length === FIRST_ENTRIES) body = findBody(entries)
    }
    if (entries.length < FIRST_ENTRIES) body = findBody(entries)
    const listed = entries.filter((e) => e.line < body)

    // The longest run of entries found in the order they are listed: titles
    // recur (every book of a novel may have a "CHAPTER I").
    const best: Link[] = []
    listed.forEach((entry, e) => {
      if (budget.left < 0) return
      const all = candidates(entry.words)
      let from = 0
      for (let high = all.length; from < high; ) {
        const mid = (from + high) >> 1
        if (paragraphs[all[mid]].line < body) from = mid + 1
        else high = mid
      }
      const found = all.slice(from, from + Math.max(0, budget.left)).filter((at) => heading(at, entry.words) > 0)
      for (const at of found.reverse()) {
        let low = 0
        let high = best.length
        while (low < high) {
          const mid = (low + high) >> 1
          if (best[mid].at < at) low = mid + 1
          else high = mid
        }
        best[low] = { at, entry: e, previous: best[low - 1] }
      }
    })
    const chain: Link[] = []
    for (let link: Link | undefined = best[best.length - 1]; link; link = link.previous) chain.push(link)
    chain.reverse()
    // a chance match beyond the list must not spoil it
    while (chain.length > 0 && chain.length / (chain[chain.length - 1].entry + 1) < MIN_FOUND) chain.pop()
    if (chain.length < 3) return undefined
    const last = chain[chain.length - 1].entry
    return {
      start,
      end: listed[last].line + 1,
      chapters: chain.map(({ at, entry }, i) => {
        // never into the next heading: "PART I" may be listed as "PART I. CHAPTER I"
        const stop = Math.min(at + headingAt(paragraphs, at, listed[entry].words), chain[i + 1]?.at ?? Infinity)
        const used = paragraphs.slice(at, stop)
        // the heading ends with the line that completes it; prose may be glued on
        const line = used[0].line
        let end = line
        const title: string[] = []
        for (let count = 0; end < used[used.length - 1].end && count < listed[entry].words.length; end++) {
          if (lines[end].trim() === '') continue
          title.push(lines[end].trim())
          count += words(lines[end]).length
        }
        return { line, end: end, title: title.join(' ') }
      }),
    }
  }

  let longest: ContentsPage | undefined
  for (const start of starts) {
    const page = readList(start)
    if (page && page.chapters.length > (longest?.chapters.length ?? 0)) longest = page
  }
  return longest
}
