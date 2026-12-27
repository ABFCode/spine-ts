// Chapters of serial fiction. Sites put the book's name, a counter, or markup
// around the number ("Title-342화(342/684)", "Title - Chapter 569", "**Chapter
// 12: X**", "134：X"), so no pattern of the line start finds them. What they
// share: lines of one shape, whose number counts up through the whole text.
import { canonicalTitle, type Heading } from './split'

const MAX_LINE = 140
/** A count has this many chapters at least, most of its numbers, and text between. */
const ENOUGH = 5
const COMPLETE = 0.6
/** This many lines of one shape are no accident. */
const SHAPE = 3
/** No book writes its titles in more ways than this. */
const MAX_SHAPES = 50
/** Titles closer together than this are entries of a list. */
const LIST_ENTRY = 150

const HAN = '零〇○一二两三四五六七八九十百千'
const N = '(\\d{1,5}(?:\\.\\d(?!\\d))?)'
interface Mark {
  /** Finds the number in group 1. */
  match: RegExp
  /** Usual characters of text in a chapter; weaker marks need more. */
  text: number
}
// surest first
const MARKS: readonly Mark[] = [
  { match: /[(（[](\d{1,5})\s?\/\s?(\d{2,5})[)）\]]\W{0,4}$/u, text: 300 }, // (342/684)
  { match: new RegExp(`(?<![\\d.,])${N}[)）]?\\s?[화話话회回](?![\\p{L}\\p{N}])`, 'gu'), text: 300 },
  { match: new RegExp(`(?<![\\p{L}\\p{N}])(?:chapter|episode|ep\\.?|ch\\.)\\s?${N}(?![\\p{L}\\p{N}])`, 'giu'), text: 300 },
  { match: new RegExp(`(?<!\\S)第\\s?(\\d{1,5}|[${HAN}]{1,8})\\s?[章回話话節节]`, 'gu'), text: 300 },
  { match: /^(\d{1,5})\s?(?:：|:\s)\s?(?=\S)/u, text: 900 },
]
const MARKUP = /^[*_#=~\s【[<〈《]+/

export function numberOf(digits: string): number {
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
  text: string
}

/** The number a line counts with, and the shape of the line around it. */
function read(mark: Mark, text: string): { n: number; shape: string } | undefined {
  mark.match.lastIndex = 0
  const found = mark.match.exec(text)
  if (!found) return undefined
  // "<< Chapter 4 | Chapter 6 >>" leads elsewhere
  if (mark.match.global && mark.match.exec(text)) return undefined
  const before = text.slice(0, found.index)
  // a counter names the same total each time, but "(7/120)" alone is a page
  if (found[2] && !/\p{L}/u.test(before)) return undefined
  const shape = found[2] ?? before.toLowerCase().replace(/\d+/g, '#').replace(/[^\p{L}#]+/gu, '')
  return { n: numberOf(found[1]), shape }
}

/** The longest run of places whose numbers rise, by patience sorting. */
function longestRise(places: readonly Place[]): Place[] {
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

/** Rising numbers, one run for each volume that starts at 1 again. */
function runs(places: readonly Place[]): Place[][] {
  // a contents list counts up as well, without any text between
  const kept = places.filter((place, i) => !(places[i + 1]?.n === place.n + 1 && places[i + 1].offset - place.offset < LIST_ENTRY))
  const starts = kept.flatMap((place, i) => (i > 0 && place.n <= 2 && kept[i - 1].n > SHAPE && kept[i + 1]?.n === place.n + 1 ? [i] : []))
  const all = [0, ...starts].map((start, k) => longestRise(kept.slice(start, starts[k])))
  // the last volume may have just begun
  return all.some((run) => run.length >= SHAPE) ? all.filter((run, k) => run.length >= SHAPE || (k > 0 && run.length === 2)) : []
}

/** How many of `others` lie between the first and the last of `places`. */
function within(places: readonly Place[], others: readonly Place[]): number {
  const [from, to] = [places[0].offset, places[places.length - 1].offset]
  return others.filter(({ offset }) => offset > from && offset < to).length
}

/** Does this shape count the same chapters again, as a footer does? The next
 *  volume or the side stories have the same numbers, but follow the others. */
function repeats(places: readonly Place[], counted: readonly Place[]): boolean {
  const have = new Set(counted.map(({ n }) => n))
  return places.filter(({ n }) => have.has(n)).length > places.length / 2 && within(places, counted) > places.length / 5
}

/** Headings that count the chapters of a serial, or none. */
export function serialHeadings(texts: readonly (readonly string[])[]): Heading[][] {
  const shapes = MARKS.map(() => new Map<string, Place[]>())
  let total = 0
  texts.forEach((lines, part) => {
    let opens = true
    lines.forEach((raw, line) => {
      const text = raw.trim()
      if (text === '') return
      if (text.length <= MAX_LINE && /[\d第]/.test(text)) { // every mark has one of these
        const bare = text.replace(MARKUP, '')
        MARKS.forEach((mark, kind) => {
          const found = read(mark, bare)
          if (!found) return
          const place = { part, line, n: found.n, offset: total, opens, text }
          const same = shapes[kind].get(found.shape)
          if (same) same.push(place)
          else shapes[kind].set(found.shape, [place])
        })
      }
      opens = false
      total += text.length
    })
  })

  // Every shape is a count of its own; the best begins the list. So are all shapes
  // of one mark together, but not a footer, which counts what is counted already.
  const groups = shapes.flatMap((byShape, kind) => {
    const alone = [...byShape.values()].filter((places) => places.length >= SHAPE)
    const counted: Place[] = []
    const together = alone
      .sort((a, b) => b.length - a.length || a[0].offset - b[0].offset)
      .slice(0, MAX_SHAPES)
      .filter((places) => {
        const isNew = !repeats(places, counted)
        if (isNew) for (const place of places) counted.push(place)
        return isNew
      })
    const all = together.length > 1 ? [together.flat().sort((a, b) => a.offset - b.offset)] : []
    return [...alone.slice(0, MAX_SHAPES), ...all].map((places) => ({ kind, places: runs(places).flat() })).filter(({ places }) => places.length >= SHAPE)
  })
  const isCount = ({ kind, places }: (typeof groups)[number]) => {
    const lengths = places.map((place, i) => (places[i + 1]?.offset ?? total) - place.offset).sort((a, b) => a - b)
    const expected = places.reduce((sum, { n }, i) => sum + (i > 0 && n > places[i - 1].n ? n - places[i - 1].n : 1), 0)
    return places.length >= ENOUGH && places.length >= expected * COMPLETE && lengths[lengths.length >> 1] >= MARKS[kind].text
  }
  const most = groups.reduce((max, { places }) => Math.max(max, places.length), 0)
  // "Next: chapter 5" is as regular as the titles, but the first title comes first
  const [base] = groups
    .filter((group) => group.places.length >= most * 0.5 && isCount(group))
    .sort((a, b) => Number(a.kind === 4) - Number(b.kind === 4) || a.places[0].offset - b.places[0].offset || b.places.length - a.places.length)
  if (!base) return texts.map(() => [])

  // Other shapes fill the gaps: a translator may write titles in several ways.
  let all = base.places
  const fill = (places: readonly Place[], fits: (place: Place, before?: Place, after?: Place) => boolean) => {
    if (places.length === 0) return
    // start where the first of them stands
    let at = 0
    for (let high = all.length; at < high; ) {
      const mid = (at + high) >> 1
      if (all[mid].offset <= places[0].offset) at = mid + 1
      else high = mid
    }
    const added = places.filter((place) => {
      while (at < all.length && all[at].offset <= place.offset) at++
      const [before, after] = [all[at - 1], all[at]]
      return (!before || before.n < place.n) && (!after || after.n > place.n) && fits(place, before, after)
    })
    if (added.length > 0) all = longestRunsOf([...all, ...added])
  }
  for (const { kind, places } of groups.sort((a, b) => b.places.length - a.places.length)) {
    if (kind === 4 || places === base.places) continue
    if (repeats(places, all)) continue
    if (within(places, all) === 0) all = longestRunsOf([...all, ...places])
    else fill(places, () => true)
  }
  const single = shapes.slice(0, 4).flatMap((byShape) => [...byShape.values()].filter((places) => places.length < SHAPE).flat())
  fill(
    single.sort((a, b) => a.offset - b.offset),
    ({ n, text }, before, after) => before?.n === n - 1 && after !== undefined && after.n <= n + 2 && !/^["“”'‘「(]|[.?!,;:"”’」…]$/u.test(text),
  )

  const headings: Heading[][] = texts.map(() => [])
  for (const { part, line, opens, text } of all) {
    const title = canonicalTitle(text.replace(/^\*\*(.*)\*\*$/, '$1'))
    headings[part].push({ line, end: line + 1, title, level: 1, rule: 'serial', authored: false, opens })
  }
  return headings
}

/** In order, and each line and number once. */
function longestRunsOf(places: Place[]): Place[] {
  const sorted = places.sort((a, b) => a.offset - b.offset)
  return sorted.filter((place, i) => i === 0 || (place.offset !== sorted[i - 1].offset && place.n !== sorted[i - 1].n))
}
