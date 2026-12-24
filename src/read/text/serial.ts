// Chapters of serial fiction. Sites put the book's name, a counter, or markup
// around the number ("Title-342화(342/684)", "Title - Chapter 569", "**Chapter
// 12: X**", "134：X"), so no pattern of the line start finds them. What they
// share is a number that counts up through the whole text, one per chapter.
import { canonicalTitle, type Heading } from './split'

const MAX_LINE = 140
/** The numbers of a real count: nearly all there, with a chapter's text between. */
const ENOUGH = 5
const COMPLETE = 0.6
/** Titles closer together than this are entries of a list. */
const LIST_ENTRY = 150

const HAN = '零〇○一二两三四五六七八九十百千'
interface Mark {
  /** Finds the number in group 1. */
  match: RegExp
  /** Usual characters of text in a chapter; weaker marks need more. */
  text: number
}
// surest first
const MARKS: readonly Mark[] = [
  { match: /[(（[](\d{1,4})\s?\/\s?\d{2,4}[)）\]]\W{0,4}$/u, text: 300 }, // (342/684)
  { match: /(?:^|[^\d.,])(\d{1,4})[)）]?\s?[화話话회回](?![\p{L}\p{N}])/u, text: 300 },
  { match: /(?:^|[^\p{L}\p{N}])(?:chapter|episode|ep\.?|ch\.)\s?(\d{1,4})(?![\p{L}\p{N}])/iu, text: 300 },
  { match: new RegExp(`(?:^|\\s)第\\s?(\\d{1,4}|[${HAN}]{1,8})\\s?[章回話话节節]`, 'u'), text: 300 },
  { match: /^(\d{1,4})\s?[：:、]\s?(?=\S)/u, text: 900 }, // not "7. In the", a numbered paragraph
]
const MARKUP = /^[*_#=~\s【[<〈《]+/

function numberOf(digits: string): number {
  if (/^\d/.test(digits)) return Number(digits)
  let total = 0
  let digit = 0
  for (const c of digits) {
    const value = '零一二三四五六七八九'.indexOf(c === '两' ? '二' : c === '〇' || c === '○' ? '零' : c)
    if (value >= 0) digit = digit * (digits.length > 1 && !/[十百千]/.test(digits) ? 10 : 0) + value
    else {
      total += (digit || 1) * (c === '十' ? 10 : c === '百' ? 100 : 1000)
      digit = 0
    }
  }
  return total + digit
}

interface Place {
  part: number
  line: number
  n: number
  /** Characters of the book before the line. */
  offset: number
  opens: boolean
}

/** The longest run of places whose numbers rise, by patience sorting. */
function rising(places: readonly Place[]): Place[] {
  const tails: number[] = [] // index of the smallest last place of each length
  const previous: number[] = []
  places.forEach((place, i) => {
    let low = 0
    for (let high = tails.length; low < high; ) {
      const mid = (low + high) >> 1
      if (places[tails[mid]].n < place.n) low = mid + 1
      else high = mid
    }
    previous.push(low > 0 ? tails[low - 1] : -1)
    // of equal numbers the first is the title, the rest repeat it
    if (tails[low] === undefined || places[tails[low]].n > place.n) tails[low] = i
  })
  const out: Place[] = []
  for (let i = tails.at(-1) ?? -1; i !== -1; i = previous[i]) out.push(places[i])
  return out.reverse()
}

/** Headings that count the chapters of a serial, or none. */
export function serialHeadings(texts: readonly (readonly string[])[]): Heading[][] {
  const found: Place[][] = MARKS.map(() => [])
  let offset = 0
  texts.forEach((lines, part) => {
    let opens = true
    lines.forEach((raw, line) => {
      const text = raw.trim()
      if (text === '') return
      if (text.length <= MAX_LINE) {
        const bare = text.replace(MARKUP, '')
        MARKS.forEach(({ match }, kind) => {
          const digits = match.exec(bare)?.[1]
          if (digits) found[kind].push({ part, line, n: numberOf(digits), offset, opens })
        })
      }
      opens = false
      offset += text.length
    })
  })

  let best: Place[] = []
  const counts = found.map((places, kind) => {
    // a contents list counts up as well, without any text between
    const count = rising(places.filter((place, i) => !(places[i + 1]?.n === place.n + 1 && places[i + 1].offset - place.offset < LIST_ENTRY)))
    const lengths = count.map((place, i) => (count[i + 1]?.offset ?? offset) - place.offset).sort((a, b) => a - b)
    const isCount =
      count.length >= ENOUGH &&
      count.length >= (count[count.length - 1].n - count[0].n + 1) * COMPLETE &&
      lengths[lengths.length >> 1] >= MARKS[kind].text
    if (isCount && count.length > best.length * 1.1) best = count
    return isCount || MARKS[kind].text < 900 ? count : []
  })

  if (best.length === 0) return texts.map(() => [])

  // Another mark may count the chapters that this one misses.
  const all = [...best]
  for (const count of counts) {
    if (count === best) continue
    const have = [...all].sort((a, b) => a.offset - b.offset)
    let at = 0
    for (const place of count) {
      while (at < have.length && have[at].offset <= place.offset) at++
      const [before, after] = [have[at - 1], have[at]]
      if ((!before || before.n < place.n) && (!after || after.n > place.n)) all.push(place)
    }
  }

  const headings: Heading[][] = texts.map(() => [])
  for (const { part, line, opens } of all.sort((a, b) => a.offset - b.offset)) {
    const title = canonicalTitle(texts[part][line])
    headings[part].push({ line, end: line + 1, title, level: 1, rule: 'serial', authored: false, opens })
  }
  return headings
}
