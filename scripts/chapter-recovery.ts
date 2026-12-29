// Does Spine find the chapters of a book by itself? Hides the contents list of
// every corpus book that has a good one, recovers the chapters, and compares
// them with the list. The rules were written for other books, whose lists are of
// no use, so this shows whether they hold in general. Do not tune them to it.
//
// Two rounds: with only the list hidden, and as a bad converter leaves a book,
// all plain paragraphs in one file. A list may name only the parts of a book, so
// "right" is a lower bound.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { blockToText, parse } from '../test/engine'
import type { ChapterSource } from '../src/chapters'
import { chaptersOf, type Chapter } from '../test/engine'
import type { Block } from '../src/types'

const cache = process.env.SPINE_CORPUS_DIR || join(import.meta.dirname, '..', 'corpus', 'cache')
/** Least acceptable average share of right cuts, and of chapters found. */
const FLOOR = { hidden: [0.85, 0.75], flattened: [0.9, 0.65] } as const
const NEAR = 250 // characters

const plain = (block: Block): Block => ({
  ...block,
  kind: block.kind === 'heading' ? 'paragraph' : block.kind,
  level: undefined,
  inlines: block.inlines?.map((inline) => (inline.kind === 'link' ? { kind: 'text', text: inline.text } : inline)),
})
const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length)

const results = { hidden: [] as [number, number][], flattened: [] as [number, number][] }
let books = 0
for (const file of readdirSync(cache, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.epub')).sort()) {
  let book
  try {
    book = parse(new Uint8Array(readFileSync(join(cache, file))))
  } catch {
    continue // corpus-run reports these
  }
  const real = book.chapters()
  const total = real.reduce((sum, chapter) => sum + chapter.text.length, 0)
  const longest = real.reduce((max, chapter) => Math.max(max, chapter.text.length), 0)
  if (total < 100_000 || real.length < 6 || book.toc.length === 0 || longest > total / 2) continue
  books++

  let at = 0
  const starts = book.spine.map((_, i) => book.blocks(i).map((block) => (at += blockToText(block).trim().length) - blockToText(block).trim().length))
  const offset = ({ start }: Chapter) => starts[start.spineIndex]?.[start.blockIndex] ?? at
  const truth = real.slice(1).map(offset).filter((position) => position > 0)
  const toc = [{ id: 'stub', label: 'Start', href: book.spine[0].href, children: [] }]
  const all = book.spine.flatMap((_, i) => book.blocks(i).map(plain))
  const flat = starts.flat()
  const rounds: Record<keyof typeof results, [ChapterSource, (chapter: Chapter) => number]> = {
    hidden: [{ spine: book.spine, toc, blocks: (i) => book.blocks(i), resolveAnchor: (href) => book.resolveAnchor(href) }, offset],
    flattened: [
      { spine: [book.spine[0]], toc, blocks: () => all, resolveAnchor: () => ({ href: book.spine[0].href, spineIndex: 0, blockIndex: 0 }) },
      ({ start }) => flat[start.blockIndex] ?? at,
    ],
  }
  for (const round of ['hidden', 'flattened'] as const) {
    const [source, position] = rounds[round]
    const found = chaptersOf(source).slice(1).map(position)
    if (found.length < 2) continue
    const share = (some: number[], others: number[]) => mean(some.map((a) => Number(others.some((b) => Math.abs(a - b) <= NEAR))))
    results[round].push([share(found, truth), share(truth, found)])
  }
}

let failed = books === 0
for (const round of ['hidden', 'flattened'] as const) {
  const right = mean(results[round].map(([value]) => value))
  const complete = mean(results[round].map(([, value]) => value))
  const ok = right >= FLOOR[round][0] && complete >= FLOOR[round][1]
  failed ||= !ok
  const percent = (value: number) => `${(value * 100).toFixed(1)}%`
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${round}: ${results[round].length} of ${books} books split; ${percent(right)} of cuts right, ${percent(complete)} of chapters found`)
}
if (failed) process.exit(1)
