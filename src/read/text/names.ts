// The names of numbered chapters: "I", and "The House by the River" on a line of its
// own below it. A book that names its chapters names nearly all of them.
import { canTitle, isSentence } from './spacing'
import { canonicalTitle, type Heading } from './split'

/** Fewer say nothing about a book. */
const ENOUGH = 3
/** This many of the numbers must have a name below them. */
const SHARE = 0.7
/** Empty lines between a number and its name. */
const APART = 3
const NAME_LINES = 3
const NAME_LENGTH = 120

const NUMBERED = /^(?:roman-numeral|numbered-only|chapter-word|chapter-other|part-word|act-scene|cjk-chapter|cjk-volume)$/
/** "I.", "7", "CHAPTER IV", "Erstes Kapitel", "第三章" */
const isBare = ({ rule, title }: Heading): boolean =>
  NUMBERED.test(rule) && (/\p{sc=Han}/u.test(title) ? !/\s\S/.test(title) && title.length <= 8 : (title.match(/[\p{L}\p{N}]+/gu) ?? []).length <= 2)

/** The name below a number: a title with an empty line and then text under it. */
function nameBelow(h: Heading, next: Heading | undefined, lines: readonly string[]): { end: number; name: string } | undefined {
  let line = h.end
  while (line < lines.length && line - h.end <= APART && lines[line].trim() === '') line++
  let end = line
  while (end < lines.length && end - line <= NAME_LINES && lines[end].trim() !== '') end++
  if (end === line || end - line > NAME_LINES || (next && next.line <= end)) return undefined
  const name = canonicalTitle(lines.slice(line, end).join(' '))
  return name.length <= NAME_LENGTH && /\p{L}/u.test(name) && canTitle(name, end - line) && !isSentence(name) ? { end, name } : undefined
}

/** Chapters of a printed contents page: the name below each number ends with a page. */
export function pagedEntries(headings: readonly Heading[], lines: readonly string[]): Set<Heading> {
  let run: { h: Heading; page: number }[] = []
  const listed = new Set<Heading>()
  const finish = () => {
    if (run.length >= ENOUGH) for (const { h } of run) listed.add(h)
    run = []
  }
  headings.forEach((h, i) => {
    if (h.authored || !isBare(h)) return
    const name = nameBelow(h, headings[i + 1], lines)?.name
    const page = Number(/\D[\s.…]+(\d{1,4})$/.exec(name ?? '')?.[1] ?? NaN)
    if (!(page >= (run.at(-1)?.page ?? 0))) finish()
    if (page > 0) run.push({ h, page })
  })
  finish()
  return listed
}

/** Plain text shows bold and italics by marks: "=I.=", "_The End_". */
const unmarked = (title: string): string => /^([_=*#~+])([^]*[^\s])\1$/.exec(title)?.[2].replace(/^\s+/, '') ?? title

export function withNames(headings: readonly Heading[], lines: readonly string[]): Heading[] {
  const bare = headings.flatMap((h, i) => (!h.authored && isBare(h) ? [i] : []))
  if (bare.length < ENOUGH) return [...headings]
  const names = new Map(bare.flatMap((i) => {
    const found = nameBelow(headings[i], headings[i + 1], lines)
    return found ? [[i, found] as const] : []
  }))
  // the same words below many numbers are no names, but a header or a place
  const different = new Set([...names.values()].map(({ name }) => name.toLowerCase())).size
  if (names.size < ENOUGH || names.size < bare.length * SHARE || different < names.size * SHARE) return [...headings]
  return headings.map((h, i) => {
    const found = names.get(i)
    if (!found) return h
    const number = unmarked(h.title)
    return { ...h, end: found.end, title: `${number}${/\p{P}$|\p{sc=Han}/u.test(number) ? ' ' : ': '}${unmarked(found.name)}` }
  })
}
