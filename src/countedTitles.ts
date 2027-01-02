// Chapters that are found because their titles count: "Chapter 1", "Two", "• 3 •", "4 - The Otter". Each way to write
// the number is judged by itself, so that the page numbers of a scanned book do not hide its chapters.
import { EMPTY, longestShare, MAX_TITLE, normalize, numberOf, withoutListing, type Cut, type Line } from './chapterTitles'
import { CHAPTER_WORD, FRONT_BACK, NUMBERISH, PART_WORD } from './headingWords'
import { countedChapter, isFrontOrBack } from './otherLanguages'

/** Numbers without a word for a chapter may count the scenes of one that has as many letters as this. */
const LONGEST_CHAPTER = 300_000
/** In a novel, those that begin again at 1 count the scenes of a chapter if all of them together are shorter. */
const SHORTEST_PART = 60_000
/** On average, shorter ones are pages, scenes, verses, or the items of a list. */
const SHORTEST = { announced: 4000, bare: 8000 }

/** "- One Hundred and Seventy-Seven -" */
const LONGEST_NUMBER = 40

interface Mark {
  line: Line
  n: number
  label: string
  /** How the number is written. */
  style: string
  /** With a word for a chapter. */
  isAnnounced: boolean
}

const kindOf = (number: string): string => (/\d/.test(number) ? 'digits' : /^[IVXLC]+$/.test(number) ? 'roman' : /^[ivxlc]+$/.test(number) ? 'small' : 'words')

const WORD = '(?:One|Two|Three|Four|Five|Six|Seven|Eight|Nine|Ten|Eleven|Twelve|(?:Thir|Four|Fif|Six|Seven|Eigh|Nine)teen|(?:Twen|Thir|For|Fif|Six|Seven|Eigh|Nine)ty(?:[- ][A-Za-z]{3,5})?)'
const NUMBERED = new RegExp(`^([1-9]\\d{0,2}|[IVXLC]+|${WORD}|${WORD.replace(/[A-Z]?[a-z]+/g, (word) => word.toUpperCase())})(?:\\s?([.:)–—-])[^\\S\\n]?|\\s*(\\n)\\s*)(?=\\S)([^]+)`, 'u')
const IN_CAPITALS = /^["'“‘«]?\p{Lu}[\p{Lu}\p{M}’'-]{2,}/u

/** What a line counts, and the title that it is. */
function markOf(line: Line): Mark | undefined {
  const { text, block } = line
  if (text === '' || block.table || block.figure || block.kind === 'list_item') return undefined
  const isShort = text.length <= MAX_TITLE
  const [first] = text.split('\n', 1)
  if (first.length > MAX_TITLE && !/^(?:\d{1,3}|[IVXLC]+)\s?[.:)–—-]/.test(text)) return undefined

  if (first.length <= MAX_TITLE) {
    const label = (isShort ? text : first).replace(/\s+/g, ' ')
    const announced = CHAPTER_WORD.exec(first)?.[0]
    // not "Chapter 5 of the law says", or "Canto VIII 83"
    if (announced !== undefined && /^\s*[\p{Ll}\d]/u.test(first.slice(announced.length))) return undefined
    const n = announced === undefined ? undefined : numberOf(announced.replace(/^\S+\s+/, '').toUpperCase())
    if (n !== undefined) return { line, n, label, style: announced!.split(/[\s.]/, 1)[0].toLowerCase(), isAnnounced: true }
    const counted = countedChapter(first)
    if (counted?.n !== undefined && !counted.isWeak) return { line, n: counted.n, label, style: counted.word, isAnnounced: true }
  }

  const alone = text.length <= LONGEST_NUMBER ? numberOf(text) : undefined
  if (alone !== undefined) {
    const number = text.replace(/[^\p{L}\p{N}]/gu, '')
    // "• 2 •" is not the "2" at the foot of a page, and "Three." may be an answer
    const signs = /^[^\p{L}\p{N}]/u.test(text) ? '•' : text.endsWith('.') ? '.' : ''
    return { line, n: alone, label: text.replace(/\s+/g, ' '), style: `${kindOf(number)} ${signs}`, isAnnounced: false }
  }

  const [, number, sign = '\n', , title] = NUMBERED.exec(text) ?? []
  const n = number === undefined ? undefined : numberOf(number)
  if (n === undefined) return undefined
  const isInCapitals = IN_CAPITALS.test(title)
  const isDash = /[–—-]/.test(sign)
  const [row] = title.split('\n', 1)
  // the title alone, its own row above the text, or capitals that the text goes on from
  if (!isInCapitals && (row.length > MAX_TITLE || !(isDash ? /^\p{L}/u : /^["'“‘«¿¡]?[\p{Lu}\p{Lo}]/u).test(title) || (block.kind === 'heading' ? /[,;]$/ : /[.,;]$/).test(row))) return undefined
  const end = sign === '\n' ? title : row
  let label = `${text.slice(0, text.length - title.length)}${end}`.replace(/\s+/g, ' ')
  if (label.length > MAX_TITLE) {
    if (!isInCapitals) return undefined
    const end = label.lastIndexOf(' ', MAX_TITLE - 20)
    label = `${label.slice(0, end > 0 ? end : MAX_TITLE - 20)}…`
  }
  return { line, n, label, style: `${kindOf(number)} ${isDash ? '-' : sign} title`, isAnnounced: false }
}

const BLOCK_END = /<\/(?:p|h[1-6]|div|li|td|th|dt|dd|center|blockquote)\s*>/i
/** "7", "• 7 •", "IV.", "Two: A Name", "Chapter 7", "第七章" */
const MAY_COUNT = new RegExp(`^[^\\p{L}\\p{N}]{0,4}(?:\\d{1,3}(?!\\d)|[IVXLC]+(?=$|[^\\p{L}\\p{N}'’ ]|\\s[–—-])|${WORD}(?![\\p{L}'’]))|^\\p{L}[\\p{L}\\p{M}]*\\.?\\s+${NUMBERISH}`, 'iu')

const textOf = (source: string): string =>
  source.replace(/\s+/g, ' ').replace(/<br\b[^<>]*>/gi, '\n').replace(/<[^<>]*>/g, '').replace(/&(?:[mn]dash|#821[12]);/g, '–').replace(/&(?:nbsp|#160|#xa0);/gi, ' ').replace(/&#?\w{1,8};/g, '•').trim()

/** How many characters of a page stand outside its tags: no fewer than it has letters. */
export function outsideTags(page: string): number {
  let count = 0
  for (let at = 0; at < page.length; ) {
    const open = page.indexOf('<', at)
    count += (open < 0 ? page.length : open) - at
    const close = open < 0 ? -1 : page.indexOf('>', open)
    if (close < 0) break
    at = close + 1
  }
  return count
}

/**
 * The lines of a page that may count, by a quick look at its source: to take it apart costs many times as much. An
 * empty one at the start and the end tell how long it is.
 */
export function quickLines(page: string, spineIndex: number, start: number): Line[] {
  const line = (text: string, offset: number, kind: 'heading' | 'paragraph' = 'paragraph'): Line => ({ spineIndex, blockIndex: 0, offset, text, block: { kind } })
  const lines = [line('', start)]
  let offset = start
  // the title of the file is no line of it
  for (const piece of page.slice(Math.max(0, page.search(/<body[\s>]/i))).split(BLOCK_END)) {
    // most are one paragraph with no tag but its own
    const own = /^\s*<[^<>]*>/.exec(piece)?.[0].length ?? 0
    const plain = (piece.includes('<', own) ? piece.replace(/<[^<>]*>/g, '') : piece.slice(own)).trim()
    if (plain === '') continue
    const head = plain.replace(/^(?:&#?\w{1,8};|\s)+/, '').slice(0, MAX_TITLE)
    if ((MAY_COUNT.test(head) || (plain.length <= MAX_TITLE && countedChapter(plain))) && !/<(?:li|t[dh])[\s>]/i.test(piece)) lines.push(line(textOf(piece), offset, /<h[1-6][\s>]/i.test(piece) ? 'heading' : 'paragraph'))
    offset += plain.length
  }
  lines.push(line('', offset))
  return lines
}

interface Run {
  marks: Mark[]
  /** Where it begins again, as in the next novel. */
  parts: number
  missing: number
}

/** The longest sequence that counts up by one, or begins again. A number may be missing or misread. */
function longestRun(marks: readonly Mark[]): Run {
  const LOOK_BACK = 60
  const best = marks.map(() => ({ length: 1, missing: 0, before: -1, sinceOne: 1 }))
  let last = -1
  marks.forEach(({ n }, i) => {
    const own = best[i]
    for (let j = Math.max(0, i - LOOK_BACK); j < i; j++) {
      const step = n - marks[j].n
      const isNext = step >= 1 && step <= 3
      if (!isNext && !(n === 1 && best[j].sinceOne >= 3)) continue
      const length = best[j].length + 1
      const missing = best[j].missing + (isNext ? step - 1 : 0)
      if (length > own.length || (length === own.length && missing < own.missing)) Object.assign(own, { length, missing, before: j, sinceOne: isNext ? best[j].sinceOne + 1 : 1 })
    }
    if (last < 0 || own.length > best[last].length || (own.length === best[last].length && own.missing < best[last].missing)) last = i
  })
  const at: number[] = []
  for (let i = last; i >= 0; i = best[i].before) at.unshift(i)

  // "• 5 •" between 2 and 4 is a 3 that was misread
  const found: Mark[] = []
  const gapAfter = (k: number) => (k < 0 || k + 1 >= at.length ? 0 : Math.max(0, marks[at[k + 1]].n - marks[at[k]].n - 1))
  at.forEach((i, k) => {
    found.push(marks[i])
    const between = marks.slice(i + 1, at[k + 1] ?? i + 1)
    if (between.length > 0 && between.length <= Math.max(gapAfter(k), gapAfter(k - 1))) found.push(...between)
  })
  return { marks: found, parts: 1 + at.filter((i, k) => k > 0 && marks[i].n <= marks[at[k - 1]].n).length, missing: last < 0 ? 0 : best[last].missing }
}

export interface Counted {
  cuts: Omit<Cut, 'href'>[]
  /** They go on from the number of the entry that they are in, and are no part of it. */
  isBeside: boolean
  style: string
  /** The number of the last. */
  last: number
}

const markOfTitle = (text: string): Mark | undefined => markOf({ spineIndex: 0, blockIndex: 0, offset: 0, text, block: { kind: 'paragraph' } })
/** "Day Two", "Letter IV"; not "Spring 1891" */
const NUMBERED_TITLE = new RegExp(`^\\p{L}+\\.?\\s+(?!\\d{4})${NUMBERISH}`, 'iu')

/**
 * Chapters that count, or undefined if there are none for sure. `titles`: of the entry that the lines are in, and of
 * those above it; none for a whole book. `like`: how those of its neighbours count, and how far they came, so that less is enough.
 */
export function countedCuts(lines: readonly Line[], total: number, titles: readonly string[] = [], like?: Pick<Counted, 'style' | 'last'>): Counted | undefined {
  const byStyle = new Map<string, Mark[]>()
  for (const line of lines) {
    const mark = markOf(line)
    if (!mark) continue
    const same = byStyle.get(mark.style)
    if (same) same.push(mark)
    else byStyle.set(mark.style, [mark])
  }

  const title = titles.at(-1) ?? ''
  const entry = markOfTitle(title)
  const isChapter = titles.some((title) => !PART_WORD.test(title) && (NUMBERED_TITLE.test(title) || markOfTitle(title) !== undefined))
  const start = lines[0]?.offset ?? 0
  const familyOf = ({ style }: Mark) => style.split(' ', 1)[0]

  let best: { run: Run; isBeside: boolean } | undefined
  for (const all of like ? [byStyle.get(like.style) ?? []] : byStyle.values()) {
    if (all.length < 2) continue
    // one below the other they are a printed contents list
    let marks = all.filter(({ line }, i) => (all[i + 1]?.line.offset ?? start + total) - line.offset >= EMPTY)
    // a title may stand at the top of each page of its chapter; a bare number that comes again is another thing
    marks = marks.filter(({ n, label, isAnnounced, style }, i) => !((isAnnounced || style.endsWith(' title')) && marks[i - 1]?.n === n && marks[i - 1].label === label))
    const continued = entry && familyOf(entry) === familyOf(all[0]) ? entry : undefined
    if (continued) marks = marks.filter(({ n, line }) => !(n === continued.n && line.offset - start < EMPTY))
    const run = longestRun(marks)
    if (run.marks.length < 2) continue
    const { isAnnounced, n: first } = run.marks[0]
    const isBeside = continued !== undefined && first === continued.n + 1
    const offsets = run.marks.map(({ line }) => line.offset)
    const length = start + total - offsets[0]
    const average = length / offsets.length
    const steps = run.marks.length - run.parts
    const isMost = run.marks.length >= marks.length * 0.9
    const isSure =
      average >= (isAnnounced ? SHORTEST.announced : SHORTEST.bare) &&
      // of titles with a name, some may have lost their number: 4, 5, 7, 8, 10
      (run.missing <= steps * 0.3 || (run.missing <= steps && steps >= 8 && isMost)) &&
      (isBeside || !isChapter || total >= LONGEST_CHAPTER) &&
      (isBeside ||
        (like !== undefined && (first === 1 || first === like.last + 1) && run.parts === 1) ||
        (run.marks.length >= 3 &&
          longestShare(offsets.map((offset) => offset - offsets[0]), length) < 0.6 &&
          // the front of a novel is not half of it
          (title === '' || offsets[0] - start < total / 2) &&
          (isAnnounced ||
            ((run.marks.length >= 4 || run.marks.every(({ line }) => line.block.kind === 'heading')) &&
              run.marks.length >= marks.length / 2 &&
              (first <= 2 || like !== undefined || (run.marks.length >= 5 && run.missing === 0) || (steps >= 8 && isMost)) &&
              (run.parts === 1 || length / run.parts >= SHORTEST_PART)))))
    if (!isSure) continue
    const rank = (one: Run) => (one.marks[0].isAnnounced ? 1e6 : 0) + one.marks.length
    if (!best || rank(run) > rank(best.run)) best = { run, isBeside }
  }
  if (!best) return undefined

  const { run, isBeside } = best
  const counted = new Map(run.marks.map(({ line, label }) => [line, label]))
  // "Part Two" and "Epilogue" stand among them
  const isCompanion = ({ text, block }: Line) => text !== '' && text.length <= MAX_TITLE && !block.table && !block.figure && !/[,;!?”"]$/.test(text) && ((PART_WORD.test(text) && !/^\s*\p{Ll}/u.test(text.replace(PART_WORD, ''))) || FRONT_BACK.test(text) || isFrontOrBack(text))
  const isOwn = ({ text, offset }: Line) => offset - start < EMPTY && normalize(text) === normalize(title)
  const last = run.marks[run.marks.length - 1].line.offset
  const cuts = lines.flatMap((line) => {
    // a part has chapters; what comes behind them may be a list
    const isOther = isCompanion(line) && !isOwn(line) && (line.offset < last || !PART_WORD.test(line.text))
    const label = counted.get(line) ?? (isOther ? line.text.replace(/\s+/g, ' ') : undefined)
    return label === undefined ? [] : [{ spineIndex: line.spineIndex, blockIndex: line.blockIndex, offset: line.offset - start, label, href: '', depth: 0 }]
  })
  const kept = withoutListing(cuts, total)
  return kept.length === 0 ? undefined : { cuts: kept, isBeside, style: run.marks[0].style, last: run.marks[run.marks.length - 1].n }
}
