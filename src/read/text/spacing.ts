// Titles that nothing but the page shows: a short line below a gap wider than
// between paragraphs, in any language. A book keeps to one gap for its chapters,
// so what counts is not the line but whether that gap nearly always has a title
// below it.
import { canonicalTitle, type Heading } from './split'

/** Fewer say nothing about a book. */
const ENOUGH = 3
/** More empty lines than this are all the same: a wide gap. */
const WIDEST = 6
/** Of the wide gaps, this many must have a title below them; between paragraphs
 *  two empty lines are common, so there more. */
const SHARE = 0.8
const NARROW_SHARE = 0.9
/** Lines this long may be prose that wraps. */
const WRAPPED = 46
/** This many titles that end like a sentence are the habit of a book. */
const STYLE = 0.5
const TITLE_LINES = 3
const TITLE_LENGTH = 120
/** Chinese and the like say in a character what takes three letters. */
const WIDE = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/gu
/** Characters of text a chapter has, and usually has. */
const TEXT = 200
const USUAL_TEXT = 1000
/** Pieces of this size are chapters rather than their sections. */
const CHAPTER_TEXT = 3000
/** A dedication or an advertisement is this much shorter than the chapters. */
const TINY = 0.1
/** Fewer new titles than this share of the chapters have to look the part. */
const FEW = 0.3
/** One chapter with this much of the book is several. */
const HOLE = 0.35

const GUESS = /^(?:allcaps-short|numbered-only)$/
/** So many titles below gaps, and so many times the guesses, are to be believed. */
const MANY = 5
const MORE = 1.1
const SECTIONS = 3

interface Block {
  line: number
  end: number
  /** Empty lines above. */
  gap: number
  length: number
  /** The words, if this may be a title. */
  title: string
}

function blocksOf(lines: readonly string[]): Block[] {
  const blocks: Block[] = []
  let gap = 0
  for (let line = 0; line < lines.length; ) {
    if (lines[line].trim() === '') {
      gap++
      line++
      continue
    }
    let end = line
    let length = 0
    for (; end < lines.length && lines[end].trim() !== ''; end++) length += lines[end].trim().length + 1
    const text = end - line <= TITLE_LINES && length <= TITLE_LENGTH + 1 ? lines.slice(line, end).join(' ').trim() : ''
    // `* * *` divides scenes, `[Illustration]` is no text
    const isMark = text !== '' && (!/[\p{L}\p{N}]/u.test(text) || /^\[[^\]]*\]$/.test(text))
    if (!isMark) blocks.push({ line, end, gap: Math.min(gap, WIDEST), length, title: canTitle(text, end - line) ? canonicalTitle(text) : '' })
    gap = 0
    line = end
  }
  // a long line that goes on in small letters is a sentence, in double-spaced text
  blocks.forEach((block, i) => {
    if (block.title.length >= WRAPPED && i + 1 < blocks.length && /^\s*\p{Ll}/u.test(lines[blocks[i + 1].line])) block.title = ''
  })
  return blocks
}

export const canTitle = (text: string, lines: number): boolean =>
  text !== '' &&
  text.length <= TITLE_LENGTH &&
  (!/[\u1100-\uffff]/.test(text) || text.length + 2 * (text.match(WIDE)?.length ?? 0) <= TITLE_LENGTH) &&
  !/^\p{Ll}|^[—–―-]|@|[,;，；、]$/u.test(text) &&
  // somebody speaks, unless it is “THE LETTER”
  (!/^["“”‘'«»„‚‹›「『]/.test(text) || isCapitals(text)) &&
  // several lines that end a sentence are a stanza or a paragraph
  (lines === 1 || !isSentence(text))

export const isCapitals = (text: string): boolean => /\p{Lu}/u.test(text) && !/\p{Ll}/u.test(text)
/** "The House by the River", where every word of some length has a capital. */
export const isTitleCase = (text: string): boolean => isCapitals(text) || (/\p{Lu}/u.test(text) && !/(?<![\p{L}'’-])(?!(?:from|with|into|upon|over|than|that)(?!\p{L}))\p{Ll}\p{L}{3}/u.test(text) && /\p{L}{4}/u.test(text))

/** "She never came back.", not "BUDAPEST." or "Kapitel IV." */
export function isSentence(text: string): boolean {
  let end = text.length
  while (end > 0 && !/\p{L}/u.test(text[end - 1])) end--
  const tail = text.slice(end)
  if (!/[.!?…。！？]/.test(tail) || /\p{Nd}\./u.test(tail)) return false
  return !(isCapitals(text) && !tail.includes('!')) && !/^[IVXLC]+$/.test(text.slice(0, end).split(' ').at(-1)!)
}

interface Title extends Block {
  /** Characters up to the next. */
  text: number
}

/** The titles below gaps of `gap` lines or more, if those have titles below them. */
function titlesBelow(blocks: readonly Block[], gap: number, headings: readonly Heading[]): Title[] {
  const hasChapters = headings.length >= ENOUGH
  const titles: Title[] = []
  let places = 0
  let at: Title | undefined
  let start: Title | undefined
  const close = () => {
    // a title page, a list; or the start of the file, which needs no gap
    if (!at || at.text < TEXT || (at === start && at.title === '')) return
    places++
    if (at.title !== '') titles.push(at)
  }
  blocks.forEach((block, i) => {
    if (block.gap >= gap || i === 0) {
      close()
      at = { ...block, text: 0 }
      start ??= at
    } else if (at) at.text += block.length
  })
  close()
  // "Night." is a title where all of them end so, and a sentence elsewhere
  const known: readonly { title: string }[] = hasChapters ? headings : titles
  const isStyle = known.filter(({ title }) => isSentence(title)).length >= known.length * STYLE
  const times = new Map<string, number>()
  for (const { title } of titles) times.set(title, (times.get(title) ?? 0) + 1)
  const good = titles.filter(({ title }) => isStyle || !isSentence(title)).filter(({ title }) => {
    // "Author's Note" below every chapter is no title of any; "My dear Friend," above
    // every letter is one, but not of a book that has nothing else
    if (times.get(title)! < ENOUGH || (!hasChapters && times.get(title)! < titles.length / 2)) return true
    places--
    return false
  })
  if (good.length < ENOUGH || good.length < places * (gap === 2 ? NARROW_SHARE : SHARE)) return []
  const usual = good.map(({ text }) => text).sort((a, b) => a - b)[good.length >> 1]
  return good.filter(({ text }) => text >= usual * TINY)
}

const LAST_WORDS = /^\P{L}*(?:the end|end|finis|fin|fine|ende|einde|fim|slut|loppu|v[eé]ge|koniec|konec|fino|τ[εέ]λο[σς]|конец|кінець)\P{L}*$/iu
export const NO_CHAPTER =
  /^\P{L}*(?:transcriber\P{L}*s? notes?|(?:table of )?contents|index|errata|footnotes?|the end|(?:list of )?illustrations?|page|table des mati[eè]res|inhalt(?:sverzeichnis)?|[ií]ndice|sommaire|tabla de contenidos?|[ií]ndex|inneh[åa]ll|indhold|inhoud|sis[äa]llys(?:luettelo)?|tartalom|spis tre[śs]ci|obsah|περιεχ[όο]μενα|содержание|оглавление)\P{L}*$/iu
/** What sites and writers of serials put between chapters */
const FURNITURE =
  /^\P{L}*(?:to be continued|tbc|(?:next|previous|prev|last) (?:chapter|page|part)|previous|next|end of (?:chapter|part|book|volume)|a\s?\/\s?n|t\s?\/\s?n|(?:author|translator|editor)['’]?s?['’]? (?:note|corner)|(?:sorry|thanks|thank you) for|read more|dear\s|yours[\s,]|(?:未完|つづく|続く|待续|待續|계속|下一章|上一章))/iu
/** "By Jane A. Smith", not "By the River"; in capitals both look the same */
export const BYLINE = /^\P{L}*(?:[Ww]ritten )?(?:[Bb]y|BY)\s\p{Lu}[\p{L}.]*(?:\s\p{Lu}[\p{L}.]*){1,3}$/u
const GUTENBERG_START = /^\*{3} ?START OF /
const GUTENBERG_END = /^\*{3} ?END OF /

/** The headings, and the titles that share the look of them or fill their holes; or
 *  those titles alone, where the headings are guesses.
 *  `hasWords`: the chapters are marked by a word, so a date is only a date. */
export function withSpacedTitles(headings: readonly Heading[], lines: readonly string[], hasWords: boolean): Heading[] {
  const blocks = blocksOf(lines)
  const all = addSpacedTitles(headings, lines, blocks, hasWords)
  if (headings.length < ENOUGH) return all
  const areParts = headings.every(({ rule }) => rule === 'roman-numeral') && headings.filter(({ title }) => /^\P{L}*I\P{L}*$/u.test(title)).length >= 2
  if (!areParts && !headings.every(({ rule }) => GUESS.test(rule))) return all
  const alone = addSpacedTitles([], lines, blocks, false)
  if (areParts) {
    // Each story of a collection counts its own parts from I.
    const inside = alone.filter(({ line }, i) => headings.some((h) => h.line > line && h.line < (alone[i + 1]?.line ?? lines.length)))
    if (alone.length < MANY || inside.length < 2) return all
    const isOwn = (h: Heading) => !alone.some(({ line, end }) => h.line >= line && h.line < end)
    return [...alone, ...headings.filter(isOwn)].sort((a, b) => a.line - b.line)
  }
  // Lines in capitals are a guess, and may be anything. The gaps say more if they
  // have more titles.
  const isMore = alone.length >= Math.max(MANY, headings.length * MORE, all.length)
  const named = alone.filter(({ title }) => /\p{L}{2}/u.test(title)).length
  // many more in a book that the capitals cut well are its sections
  const isSame = alone.length <= headings.length * SECTIONS || holeOf(headings, lines) > HOLE
  if (!isMore || !isSame || named < alone.length * SHARE) return all
  // What stands below as wide a gap may be a part of the book, but for its title page.
  const gapAbove = (line: number) => {
    let gap = 0
    while (gap < WIDEST && line - gap > 0 && lines[line - gap - 1].trim() === '') gap++
    return line === gap ? WIDEST : gap // nothing above at all
  }
  const least = Math.min(...alone.map(({ line }) => gapAbove(line)))
  const parts = headings.filter(
    (h) => h.line > alone[0].line && gapAbove(h.line) >= least && !NO_CHAPTER.test(h.title) && !BYLINE.test(h.title) && !alone.some(({ line, end }) => h.line >= line && h.line < end),
  )
  return [...alone, ...parts].sort((a, b) => a.line - b.line)
}

/** The share of the text in the longest piece. */
function holeOf(headings: readonly Heading[], lines: readonly string[]): number {
  let [total, longest, piece, next] = [0, 0, 0, 0]
  lines.forEach((line, i) => {
    if (headings[next]?.line === i) {
      longest = Math.max(longest, piece)
      piece = 0
      next++
    }
    piece += line.trim().length
    total += line.trim().length
  })
  return total === 0 ? 0 : Math.max(longest, piece) / total
}

function addSpacedTitles(headings: readonly Heading[], lines: readonly string[], blocks: readonly Block[], hasWords: boolean): Heading[] {
  const total = blocks.reduce((sum, { length }) => sum + length, 0)
  const before = [0]
  for (const line of lines) before.push(before[before.length - 1] + line.trim().length)
  const lengthFrom = (from: number, to: number) => before[to] - before[from]
  const hasChapters = headings.length >= ENOUGH
  const places = headings.map(({ line }) => line)
  const largest = [0, ...places].reduce((most, from, i, all) => Math.max(most, lengthFrom(from, all[i + 1] ?? lines.length)), 0)

  let found: Title[] = []
  for (let gap = WIDEST; gap >= 2; gap--) {
    const titles = titlesBelow(blocks, gap, headings)
    if (titles.length < ENOUGH || total / titles.length < USUAL_TEXT) continue
    if (!hasChapters) {
      // the widest gap that has them, and narrower ones while the pieces stay large
      if (found.length > 0 && total / titles.length < CHAPTER_TEXT) break
      found = titles
      continue
    }
    const at = new Set(titles.flatMap(({ line, end }) => Array.from({ length: end - line }, (_, k) => line + k)))
    const shared = headings.filter(({ line }) => at.has(line)).length
    const isTheirLook = shared >= headings.length * 0.8
    if (isTheirLook || (largest > total * HOLE && titles.length >= headings.length * 2)) {
      found = titles.length > shared ? titles : []
      break // below narrower gaps are the sections of these chapters
    }
  }
  if (found.length === 0) return [...headings]

  // advertisements follow the end, but the next tale of a collection may too
  const from = lines.findIndex((line) => GUTENBERG_START.test(line))
  const until = lines.findIndex((line) => GUTENBERG_END.test(line))
  const end = lines.findIndex(
    (line, i) => i === until || (line.length < 40 && LAST_WORDS.test(line) && lengthFrom(i, until < 0 ? lines.length : until) < total * TINY),
  )
  // Only added, and not beside a heading: a title may take several lines.
  let next = 0
  const isApart = ({ line, end }: Title) => {
    while (next < headings.length && headings[next].end <= line) next++
    const [above, below] = [headings[next - 1], headings[next]]
    return (!above || lengthFrom(above.end, line) >= TEXT) && (!below || (below.line >= end && lengthFrom(end, below.line) >= TEXT))
  }
  const own = blocks.find((block) => block.line > from && block.title !== '')?.title.toLowerCase()
  const isChapter = ({ line, title }: Title): boolean => {
    if (line <= from || (end >= 0 && line >= end)) return false
    // the book's own name, at its start or once more on a page of its own
    if (hasChapters && title.toLowerCase() === own) return false
    if (BYLINE.test(title) && line <= (headings[0]?.line ?? found[0].line)) return false
    return !NO_CHAPTER.test(title) && !FURNITURE.test(title) && !(hasWords && /\p{Nd}/u.test(title))
  }
  const titles = found.filter((title) => isChapter(title) && isApart(title))
  // one or two more in a book that is cut well may be anything
  const isSure = !hasChapters || titles.length >= Math.max(ENOUGH, headings.length * FEW)
  const added = titles
    .filter(({ title }) => isSure || (isTitleCase(title) && !/\p{Nd}/u.test(title)))
    .map(({ line, end, title }): Heading => ({ line, end, title, level: 1, rule: 'spacing', authored: false, opens: false }))
  return [...headings, ...added].sort((a, b) => a.line - b.line)
}
