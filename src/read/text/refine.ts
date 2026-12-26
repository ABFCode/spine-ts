// Second look at the headings the rules found, with the whole book in view:
// what its contents page says, whether a chapter has any text, and which kinds
// of heading it uses. Measured against real books (docs/R5): a heading that
// fails is skipped, so its line stays ordinary text and nothing is lost.
import { searchBudget, findContentsPage, isPrefix, words } from './contents'
import type { Warn } from './input'
import { countedChapter, countedLines, isFrontOrBack } from '../../otherLanguages'
import { announcesChapter } from './rules'
import { serialHeadings } from './serial'
import { PAGE, pagedEntries, withNames } from './names'
import { withSpacedTitles } from './spacing'
import { canonicalTitle, type Heading } from './split'

/** This many real chapter headings make any other kind of evidence noise. */
const CONVENTION = 3
/** Characters of text that may stand between a number and its title. */
const ORNAMENT = 40
const LITTLE_TEXT = 200
/** An entry of a contents list may carry a summary up to this long. */
const SUMMARY = 600
/** The most of a book that a contents page with summaries takes. */
const CONTENTS_SHARE = 0.15
/** The usual length of a chapter headed by a bare numeral. */
const NUMERAL_TEXT = 1500
/** Lines this long are prose wrapped at a page width; longer ones are whole
 *  paragraphs, which say nothing about the line below them. */
const WRAPPED_LINE = [46, 100] as const
/** A heading this long that ends like a sentence is one. */
const SENTENCE = 60
/** Bound on comparing titles, far above any real book. */
const MAX_COMPARISONS = 200_000

const SURE = /^(?:chapter-word|cjk-chapter)$/
/** A capitalized word, a number, and a small letter: a sentence. */
const GOES_ON = /^\p{Lu}\S+\s+(?!(?:[Pp]art|[Ll]ivre|[Bb]uch|[Tt]eil|[Bb]and|[Kk]apitel|[Gg]esang)\p{L}*\s)[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)?,?\s+(?!of\s+[\divxlcIVXLC]+\b)\p{Ll}/u
const SIGNATURE = /^["“”«'‘(]|["”»]\.?$/
/** Tested against the words of the title. */
const NEVER_A_CHAPTER = /^(?:(?:the end|end|ende|fin|finis|f i n i s|footnotes?|illustrations?|contents)$|by |transcriber)/

/** "part I should have been sorry…" is a sentence, not Part I. */
function inProse(h: Heading, lines: readonly string[]): boolean {
  if (h.rule === 'numbered-only') {
    // a page number in the middle of a sentence
    const around = (step: number) => {
      let k = h.line + step
      while (lines[k]?.trim() === '') k += step
      return lines[k]?.trim() ?? ''
    }
    return /^\p{Ll}/u.test(around(1)) && /[\p{L}\p{N},;-]$/u.test(around(-1))
  }
  if (h.rule === 'front-back') return h.title.length > SENTENCE && /[.!?…,;]["'”’)]?$/.test(h.title)
  if (!/^(?:chapter-word|part-word|act-scene)$/.test(h.rule)) return false
  const above = (lines[h.line - 1] ?? '').trim()
  // a sentence that stops, or a divider, ends the paragraph above
  const unfinished = /[\p{L}\p{N},;]$/u.test(above)
  // nothing but "Chapter 5", "Chapter 5: …" or "Chapter 5 - …" is clear wherever it stands
  const clear = /^\S+\s+[\p{L}\p{N}][\p{L}\p{N}.-]*(?:$|\s?[:：、–—]|\s-\s)/u.test(h.title)
  if (unfinished && !clear && (isWrapped(above) || /^\p{Ll}/u.test(h.title))) return true
  // "Part I openly declare that…": the sentence goes on after the number, or
  // starts on the same line: "CHAPTER II. (Right Whale).—In one respect this is"
  const below = (lines[h.end] ?? '').trim()
  return isWrapped(h.title) && isWrapped(below) && /^\S+\s+\S*[\p{L}\p{N}]\s+\p{Ll}|\.—\p{Lu}/u.test(h.title)
}

const isWrapped = (line: string) => line.length >= WRAPPED_LINE[0] && line.length <= WRAPPED_LINE[1]

/** Do the bare numbers run on across the chapters, as pages do? Sections start
 *  again in each. */
function arePages(found: readonly Heading[]): boolean {
  const numbers = found.filter((h) => h.rule === 'numbered-only').map((h) => parseInt(h.title, 10))
  const chapters = found.filter((h) => h.rule !== 'numbered-only').length
  return chapters > 0 && numbers.filter((n, i) => i > 0 && n <= numbers[i - 1]).length < chapters / 2
}

/** The entries of a contents page that says at length what is in "Chapter I" to
 *  "Chapter V", before a text whose chapters are headed "I" to "V". */
function listedByNumber(headings: readonly Heading[], numbered: readonly Heading[], lines: readonly string[]): Set<Heading> {
  const chapters = headings.filter((h) => SURE.test(h.rule))
  const start = numbered[0]?.line ?? 0
  if (chapters.length < CONVENTION || numbered.length < chapters.length * 0.8 || numbered.length > chapters.length * 1.25 || chapters[chapters.length - 1].end > start) return new Set()
  const length = (from: number, to: number) => lines.slice(from, to).reduce((sum, line) => sum + line.trim().length, 0)
  return length(chapters[0].line, start) < length(start, lines.length) * CONTENTS_SHARE ? new Set(chapters) : new Set()
}

/** Characters between each heading and the next. */
function textAfter(found: readonly Heading[], lines: readonly string[]): number[] {
  return found.map(({ end }, i) => {
    let count = 0
    for (let k = end; k < (found[i + 1]?.line ?? lines.length); k++) count += lines[k].trim().length
    return count
  })
}

/** Headings of a contents list the text has no heading for: a run with little
 *  text between them, whose titles come again later in the same order. */
function repeatedLists(found: readonly Heading[], lines: readonly string[]): Set<Heading> {
  const drop = new Set<Heading>()
  const text = textAfter(found, lines)
  const titles = found.map((h) => words(h.title))
  let comparisons = 0
  const next = (title: readonly string[], from: number) => {
    for (let q = from; q < titles.length && ++comparisons <= MAX_COMPARISONS; q++) if (sameTitle(title, titles[q])) return q
    return -1
  }
  const before = [0] // text ahead of each heading
  for (const count of text) before.push(before[before.length - 1] + count)
  // the part or volume each heading stands in
  const volumeOf: (readonly string[] | undefined)[] = []
  let current: readonly string[] | undefined
  found.forEach((h, k) => {
    volumeOf.push(current)
    if (h.rule === 'part-word') current = titles[k]
  })
  for (let i = 0; i < found.length; ) {
    let j = i
    while (j < found.length && text[j] < SUMMARY) j++
    // the last entry of a list is followed by whatever comes before chapter one
    for (const end of [Math.min(j + 1, found.length), j]) {
      if (end - i < 3) continue
      let at = end
      let again = 0
      let first = end // where the titles come again
      let volumes = false
      for (let k = i; k < end; k++) {
        const q = next(titles[k], at)
        if (q === -1) continue
        // "Volume 1", its chapters, "Volume 2", and chapter 1 again
        if (again === 0) {
          first = q
          volumes = isNextVolume(volumeOf[k], volumeOf[q])
        }
        again++
        at = q + 1
      }
      // of two copies, the list is the one without the text
      const hasMoreText = before[at] - before[first] > before[end] - before[i]
      if (volumes || !hasMoreText || again / (end - i) < 0.7) continue
      // the heading with text under it may be chapter one, not the last entry
      const last = end === j + 1 && titles.slice(i, j).some((t) => sameTitle(t, titles[j])) ? j : end
      for (let k = i; k < last; k++) drop.add(found[k])
      break
    }
    i = j + 1
  }
  return drop
}

const PART_WORD = /^(?:part|book|volume|vol|livre|tome|partie|libro|parte|buch|teil|band)$/

/** "Volume 1" and "Vol. 2", or "Première partie" and "Deuxième partie"; but not
 *  "Volume 1" and "Part 2", or one volume named twice. */
function isNextVolume(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  const kind = (title: readonly string[]) => title.find((w) => PART_WORD.test(w))?.replace(/^vol$/, 'volume')
  const name = (title: readonly string[]) => title.filter((w) => !PART_WORD.test(w))
  return a !== undefined && b !== undefined && kind(a) === kind(b) && !sameTitle(name(a), name(b))
}

const sameTitle = (a: readonly string[], b: readonly string[]) =>
  a.length > 0 && b.length > 0 && (isPrefix(a, b) || isPrefix(b, a))

/** Headings with no text of their own: one of two copies, or a list. */
function withoutText(found: readonly Heading[], lines: readonly string[]): Set<Heading> {
  const drop = new Set<Heading>()
  const text = textAfter(found, lines)
  const titles = found.map((h) => words(h.title))
  for (let i = 0; i + 1 < found.length; i++) {
    if (text[i] === 0 && sameTitle(titles[i], titles[i + 1])) {
      drop.add(titles[i].length < titles[i + 1].length ? found[i] : found[i + 1])
    }
  }
  // Numbered chapters are a list only with nothing at all between them: they may
  // simply be short. Weaker marks need more text to be believed.
  const book = text.some((n) => n >= NUMERAL_TEXT)
  const isBare = (k: number) => text[k] <= (!book || SURE.test(found[k].rule) ? 0 : LITTLE_TEXT)
  for (let i = 0; i < found.length; ) {
    let j = i
    const kinds = new Map<string, number>()
    for (; j < found.length && isBare(j); j++) {
      if (!drop.has(found[j])) kinds.set(found[j].rule, (kinds.get(found[j].rule) ?? 0) + 1)
    }
    if (Math.max(0, ...kinds.values()) >= CONVENTION) {
      for (let k = i; k < j; k++) drop.add(found[k])
      // the last entry: right below the others, with a blank line after it
      const last = found[j]
      const again = last && titles.slice(i, j).some((t) => sameTitle(t, titles[j])) // chapter one
      if (last && !again && last.line === found[j - 1].end && !lines[last.end]?.trim()) drop.add(last)
    }
    i = j + 1
  }
  return drop
}

type Place = Pick<Heading, 'line' | 'end' | 'title'>

/** Two headings with no text between them are one: a number, then its title. */
function besides(a: Place, b: Place, lines: readonly string[]): boolean {
  const [first, second] = a.line <= b.line ? [a, b] : [b, a]
  if (second.line - first.end > 5) return false
  // "Part One", then "Chapter 1"
  if (announcesChapter(a.title) && announcesChapter(b.title) && !sameTitle(words(a.title), words(b.title))) return false
  return lines.slice(first.end, second.line).every((line) => line.trim().length < ORNAMENT)
}

/** Index of the first heading at or after a line. */
function firstFrom(sorted: readonly Heading[], line: number): number {
  let low = 0
  for (let high = sorted.length; low < high; ) {
    const mid = (low + high) >> 1
    if (sorted[mid].line < line) low = mid + 1
    else high = mid
  }
  return low
}

const ROMAN_DIGITS: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 }

function romanValue(s: string): number {
  let total = 0
  for (let i = 0; i < s.length; i++) {
    const value = ROMAN_DIGITS[s[i]]
    total += value < (ROMAN_DIGITS[s[i + 1]] ?? 0) ? -value : value
  }
  return total
}

/** Roman numerals alone on a line, counting up from I, with chapters between. */
function numerals(lines: readonly string[]): Heading[] {
  const all: Heading[] = []
  const counting: Heading[] = []
  let expected = 1
  let blankAbove = true
  let opens = true
  lines.forEach((raw, line) => {
    const title = raw.trim()
    const numeral = blankAbove && title.length <= 14 ? /^[_=*]*([IVXLC]{1,8})\.?[_=*]*$/.exec(title) : null
    if (numeral && !(lines[line + 1] ?? '').trim()) {
      const heading: Heading = { line, end: line + 1, title, level: 1, rule: 'roman-numeral', authored: false, opens }
      const value = romanValue(numeral[1])
      all.push(heading)
      if (value === expected || value === 1) {
        counting.push(heading)
        expected = value + 1
      }
    }
    blankAbove = title === ''
    if (title !== '') opens = false
  })
  if (counting.length < CONVENTION || counting.length < all.length * 0.6) return []
  const lengths = textAfter(counting, lines).sort((a, b) => a - b)
  return lengths[lengths.length >> 1] >= NUMERAL_TEXT ? counting : []
}

/** In a file of its own, a chapter that is named twice has one title. */
function joinTitle(headings: Heading[], serial: readonly Heading[], lines: readonly string[]): Heading[] {
  const [first, ...rest] = headings
  const top = serial.find((h) => h.opens)
  if (!first || !top || first.authored || first.line <= top.line || first.line - top.end > 2) return headings
  if (lines.slice(top.end, first.line).some((line) => line.trim() !== '')) return headings // would be lost
  const title = first.title.startsWith(top.title) ? first.title : top.title.endsWith(first.title) ? top.title : `${top.title} ${first.title}`
  return [{ ...first, line: top.line, title, opens: true }, ...rest]
}

/** The "5" of "Chapter 5 End". */
const numberOf = (h: Heading | undefined) => /^\S+\s+([\p{L}\p{N}]+)/u.exec(h?.title ?? '')?.[1].toLowerCase()

/** Does the line end like a sentence, or belong to one above or below? */
function isSentence(h: Heading, lines: readonly string[], [before, after]: (Heading | undefined)[]): boolean {
  const above = lines[h.line - 1]?.trim() ?? ''
  // "Chapter 5 no way out!" on its own, between chapters 4 and 6, is a title
  const word = (other: Heading) => /^\S+/.exec(other.title)?.[0].toLowerCase()
  const fits = above === '' && [before, after].every((other) => !other || (word(other) === word(h) && numberOf(other) !== numberOf(h)))
  return /[.,;]["'”’)]?$/.test(h.title) || (!fits && /[!?…]["'”’)]?$/.test(h.title)) || /[\p{L}\p{N},;-]$/u.test(above) || /^\p{Ll}/u.test(lines[h.end]?.trim() ?? '')
}

/** "Chapter 5 End" closes chapter 5; "Chapter 9: End" is one. */
function closingLines(headings: readonly Heading[]): Heading[] {
  const closing = headings.filter((h) => h.rule === 'chapter-word' && /^\S+\s+[\p{L}\p{N}]+\s+(?:ends?|over)\P{L}*$/iu.test(h.title))
  // where the titles have another shape, nothing but these lines was found
  const others = headings.filter((h) => h.rule === 'chapter-word').length - closing.length
  const word = (h: Heading) => h.title.match(/\p{L}+/gu)?.at(-1)?.toLowerCase()
  if (closing.length >= CONVENTION && others < closing.length / 4 && closing.every((h) => word(h) === word(closing[0]))) return closing
  const before = new Map(headings.map((h, i) => [h, headings[i - 1]]))
  return closing.filter((h) => numberOf(before.get(h)) === numberOf(h))
}

const isUsual = (h: Heading) => h.authored || /^(?:chapter-word|cjk-chapter|cjk-volume|act-scene)$/.test(h.rule)

/** The chapters that a book in another language counts. */
function countedHeadings(texts: readonly (readonly string[])[]): Heading[][] {
  const lines = texts.flatMap((lines, part) => {
    let opens = true
    return lines.flatMap((line, at) => {
      if (line.trim() === '') return []
      const wasFirst = opens
      opens = false
      const counted = countedChapter(line)
      if (!counted || (counted.isWeak && at > 0 && lines[at - 1].trim() !== '')) return []
      const heading: Heading = { line: at, end: at + 1, title: canonicalTitle(line), level: 1, rule: 'chapter-other', authored: false, opens: wasFirst }
      return [[{ part, heading }, counted] as const]
    })
  })
  // a contents list, or any other, has no text between its lines
  const isNear = (a: (typeof lines)[number] | undefined, b: (typeof lines)[number] | undefined) =>
    a !== undefined && b !== undefined && a[0].part === b[0].part && lengthBetween(texts[a[0].part], a[0].heading.end, b[0].heading.line) < LITTLE_TEXT
  const near = lines.map((line, k) => isNear(line, lines[k + 1]))
  const isListed = (k: number) => (near[k - 2] && near[k - 1]) || (near[k - 1] && near[k]) || (near[k] && near[k + 1])
  const kept = countedLines(lines.filter((_, k) => !isListed(k)))
  return texts.map((_, i) => kept.filter(({ part }) => part === i).map(({ heading }) => heading))
}

/** Characters from one line to another, as far as it matters. */
function lengthBetween(lines: readonly string[], from: number, to: number): number {
  let length = 0
  for (let i = from; i < to && length < LITTLE_TEXT; i++) length += lines[i].trim().length
  return length
}

/** "Пролог" and "後記" before the first chapter and after the last. */
function withFrontAndBack(chosen: Heading[][], texts: readonly (readonly string[])[]): Heading[][] {
  if (chosen.flat().length < CONVENTION) return chosen
  const first = chosen.findIndex((headings) => headings.length > 0)
  const last = chosen.reduce((at, headings, i) => (headings.length > 0 ? i : at), 0)
  return chosen.map((headings, i) => {
    const lines = texts[i]
    const start = i < first ? lines.length : i === first ? headings[0].line : 0
    const end = i > last ? -1 : i === last ? headings[headings.length - 1].end : lines.length
    const names = lines.flatMap((line, at) =>
      (at < start || at >= end) && (at === 0 || lines[at - 1].trim() === '') && isFrontOrBack(line.trim()) ? [at] : [],
    )
    // the entry of a contents list is followed by others, not by text
    const added = names.filter((at, k) => {
      const next = Math.min(names[k + 1] ?? lines.length, at < start ? start : lines.length)
      const text = lines.slice(at + 1, next).map((line) => line.trim()).filter(Boolean)
      return text.join('').length >= LITTLE_TEXT && text.slice(0, 3).some((line) => line.length >= (/\p{sc=Han}/u.test(line) ? 25 : WRAPPED_LINE[0]))
    })
    const isAdded = (line: number) => headings.every((h) => line < h.line || line >= h.end)
    return [
      ...headings,
      ...added.filter(isAdded).map((line): Heading => ({ line, end: line + 1, title: canonicalTitle(lines[line]), level: 1, rule: 'front-back-other', authored: false, opens: false })),
    ].sort((a, b) => a.line - b.line)
  })
}

/** Decide which found headings start a chapter; the rest come back `skipped`. */
export function refineHeadings(
  parts: readonly { name: string; text: string }[],
  found: readonly Heading[][],
  warn: Warn,
): Heading[][] {
  const texts = parts.map((part) => part.text.split('\n'))
  let all = found
  let chosen = choose(parts, texts, found)
  // Words of other languages are often everyday ones. They are asked only where
  // the rules find next to nothing, so that no book they serve can get worse.
  const usual = chosen.flat()
  if (usual.filter(isUsual).length < CONVENTION) {
    const counted = countedHeadings(texts)
    if (counted.flat().length >= Math.max(CONVENTION, usual.length < CONVENTION ? 0 : usual.length * 3)) {
      all = found.map((headings, i) => {
        const at = new Set(counted[i].map((h) => h.line))
        return [...headings.filter((h) => !at.has(h.line)), ...counted[i]].sort((a, b) => a.line - b.line)
      })
      chosen = choose(parts, texts, all)
    }
  }
  // files are chapters already, and markup is the author's word
  if (parts.length === 1 && chosen[0].filter((h) => h.authored).length < CONVENTION) {
    chosen = [withSpacedTitles(chosen[0], texts[0], chosen[0].filter((h) => announcesChapter(h.title)).length >= CONVENTION)]
  }
  chosen = withNames(withFrontAndBack(chosen, texts), texts)
  return chosen.map((headings, i) => {
    const taken = new Set(headings.flatMap((h) => Array.from({ length: h.end - h.line }, (_, k) => h.line + k)))
    const skipped = all[i].filter((h) => !taken.has(h.line)).map((h) => ({ ...h, skipped: true }))
    if (skipped.length > 0) {
      const at = skipped.slice(0, 10).map((h) => h.line + 1).join(', ')
      warn(
        'headings_skipped',
        `${skipped.length} line(s) look like headings but start no chapter: ${at}${skipped.length > 10 ? ', …' : ''}`,
        parts[i].name,
      )
    }
    return headings.concat(skipped).sort((a, b) => a.line - b.line)
  })
}

/** The headings that start a chapter. */
function choose(
  parts: readonly { name: string; text: string }[],
  texts: readonly (readonly string[])[],
  found: readonly Heading[][],
): Heading[][] {
  const plausible = found.map((headings, i) => {
    // "Book I borrowed from her", unless the titles of this book are like that
    const goesOn = headings.filter((h, k) => GOES_ON.test(h.title) && /^(?:chapter|part)-word$/.test(h.rule) && isSentence(h, texts[i], [headings[k - 1], headings[k + 1]]))
    const isStyle = goesOn.length > headings.filter((h) => /^(?:chapter|part)-word$/.test(h.rule)).length / 2
    const sentences = new Set(isStyle ? [] : goesOn)
    for (const h of closingLines(headings)) sentences.add(h)
    return headings.filter((h) => h.authored || (!inProse(h, texts[i]) && !sentences.has(h)))
  })
  // a list of chapters does not show how the text itself marks them
  const chapterHeadings = plausible.reduce((count, headings, i) => {
    const strong = headings.filter((h) => h.authored || /^(?:chapter-word|cjk-chapter|cjk-volume|act-scene)$/.test(h.rule))
    const lists = [repeatedLists, withoutText, pagedEntries].map((check) => check(strong, texts[i]))
    return count + strong.filter((h) => h.authored || !lists.some((list) => list.has(h))).length
  }, 0)

  const budget = searchBudget()
  const refined = plausible.map((headings, i) => {
    const lines = texts[i]
    const guesses = headings.filter((h) => !h.authored)
    const contents = findContentsPage(lines, budget)
    const numbered = !contents && parts.length === 1 ? numerals(lines) : []
    const inList = listedByNumber(headings, numbered, lines)
    const useNumerals = numbered.length > chapterHeadings || inList.size > 0

    // "THE STORM" over the "I" of each story names it
    const firsts = useNumerals ? numbered.filter((n) => /^\P{L}*I\P{L}*$/u.test(n.title)) : []
    const names = (h: Heading) => firsts.length > 1 && firsts.some((n) => h.line < n.line && besides(h, n, lines))

    let kept = guesses.filter((h) => {
      if (inList.has(h)) return false
      if (contents && h.line >= contents.start && h.line < contents.end) return false
      if (h.rule === 'numbered-only') return !useNumerals
      if (h.rule !== 'allcaps-short') return true
      // a caps line that opens a file is that file's heading
      if (h.opens && parts.length > 1) return true
      return (!useNumerals || names(h)) && chapterHeadings < CONVENTION && !SIGNATURE.test(h.title) && !PAGE.test(h.title) && !NEVER_A_CHAPTER.test(words(h.title).join(' '))
    })
    if (chapterHeadings >= CONVENTION && arePages(kept)) kept = kept.filter((h) => h.rule !== 'numbered-only')
    // the surest first: the others take the last entry of a list for chapter one
    for (const check of [pagedEntries, repeatedLists, withoutText]) {
      const drop = check(kept, lines)
      kept = kept.filter((h) => !drop.has(h))
    }
    const listed = (contents?.chapters ?? []).map(
      (c): Heading => ({ ...c, title: canonicalTitle(c.title), level: 1, rule: 'contents', authored: false, opens: false }),
    )
    if (contents) {
      kept = kept.filter((h) => {
        if (/^(?:allcaps-short|numbered-only)$/.test(h.rule)) return false
        // a part is a heading of its own, whether or not the list has it
        if (h.rule === 'part-word') return true
        const after = firstFrom(listed, h.line)
        return ![listed[after - 1], listed[after]].some((c) => c && besides(c, h, lines))
      })
    }

    // the surest evidence first; no line is ever part of two headings
    const taken = new Set<number>()
    const claim = (list: readonly Heading[]) =>
      list.filter((h) => {
        for (let k = h.line; k < h.end; k++) if (taken.has(k)) return false
        for (let k = h.line; k < h.end; k++) taken.add(k)
        return true
      })
    const chosen = [headings.filter((h) => h.authored), listed, useNumerals ? numbered : [], kept].flatMap(claim)
    return chosen.sort((a, b) => a.line - b.line)
  })

  return withSerial(refined, plausible, texts)
}

/** Lines and characters at the top of a serial chapter that may name it again. */
const TITLE_LINES = 6
const TITLE_TEXT = 300

/** The chapters of a serial, if counting finds chapters that the usual marks
 *  missed. A footer ("Next: Chapter 5") counts as well, but only once in each. */
function withSerial(refined: Heading[][], plausible: readonly Heading[][], texts: readonly (readonly string[])[]): Heading[][] {
  const serial = serialHeadings(texts)
  const total = serial.reduce((count, headings) => count + headings.length, 0)
  let missed = -1 // one count belongs to the text before the first chapter
  let unknown = 0
  serial.forEach((headings, i) => {
    const known = new Set(plausible[i].filter((h) => SURE.test(h.rule)).map((h) => h.line))
    unknown += headings.filter((h) => !known.has(h.line)).length
    let before = -1
    headings.forEach((h) => {
      const chapter = firstFrom(refined[i], h.line + 1)
      if (chapter === before || (before === -1 && chapter === 0)) missed++
      before = chapter
    })
  })
  if (unknown < CONVENTION || missed < Math.max(CONVENTION, total * 0.05)) return texts.length === 1 ? refined : refined.map((headings, i) => joinTitle(headings, serial[i], texts[i]))

  return refined.map((usual, i) => {
    // lines with text, and their length, before each line
    const filled = [0]
    const length = [0]
    for (const line of texts[i]) {
      const n = line.trim().length
      filled.push(filled[filled.length - 1] + Number(n > 0))
      length.push(length[length.length - 1] + n)
    }
    const namesAgain = (h: Heading) => {
      const above = serial[i][firstFrom(serial[i], h.line + 1) - 1]
      if (above === undefined) return false
      if (filled[h.line] - filled[above.line] <= TITLE_LINES && length[h.line] - length[above.end] <= TITLE_TEXT) return true
      // "Chapter 5 End"
      const numbers = new Set(above.title.match(/\d+/g))
      return SURE.test(h.rule) && (h.title.match(/\d+/g) ?? []).some((n) => numbers.has(n))
    }
    const others = usual.filter(
      (h) => h.authored || (/^(?:chapter-word|cjk-chapter|cjk-volume|chapter-other|act-scene|part-word|front-back)$/.test(h.rule) && !namesAgain(h)),
    )
    const authored = new Set(others.filter((h) => h.authored).map((h) => h.line))
    const counted = serial[i].filter((h) => !authored.has(h.line))
    const lines = new Set(counted.map((h) => h.line))
    return [...counted, ...others.filter((h) => !lines.has(h.line))].sort((a, b) => a.line - b.line)
  })
}
