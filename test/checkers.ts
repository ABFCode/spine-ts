// Reusable structural checkers — importable from plain node/tsx runners
// (the wild-corpus runner, phase 4) as well as vitest suites. Deliberately
// NOT a .test.ts: importing a test file executes its describe blocks.
import type { Book } from '../src/book'

/** Chapters must partition the block stream: monotone positions, no gap,
 *  no overlap, full coverage. Positions are canonicalized to cumulative
 *  block offsets because the exclusive-end contract legitimately encodes
 *  "end of doc i" as either {i, blocks(i).length} or {i+1, 0}.
 *  Throws with a message on violation (framework-agnostic). */
export function assertChapterPartition(book: Book): void {
  const chapters = book.chapters()
  if (book.spine.length === 0) return
  if (chapters.length === 0) throw new Error('partition: no chapters for a non-empty spine')
  const cumulative: number[] = [0]
  for (let i = 0; i < book.spine.length; i++) cumulative.push(cumulative[i] + book.blocks(i).length)
  const total = cumulative[book.spine.length]
  const scalar = (p: { spineIndex: number; blockIndex: number }, what: string) => {
    if (p.spineIndex < 0 || p.spineIndex > book.spine.length) {
      throw new Error(`partition: ${what} spineIndex ${p.spineIndex} out of range`)
    }
    return (cumulative[p.spineIndex] ?? total) + p.blockIndex
  }
  if (scalar(chapters[0].start, 'first start') !== 0) {
    throw new Error('partition: first chapter does not start at the beginning')
  }
  for (let i = 0; i < chapters.length; i++) {
    const s = scalar(chapters[i].start, `ch${i} start`)
    const e = scalar(chapters[i].end, `ch${i} end`)
    if (e < s) throw new Error(`partition: chapter ${i} ends before it starts (${s} → ${e})`)
    if (i + 1 < chapters.length && scalar(chapters[i + 1].start, `ch${i + 1} start`) !== e) {
      throw new Error(`partition: gap/overlap between chapter ${i} and ${i + 1}`)
    }
  }
  if (scalar(chapters[chapters.length - 1].end, 'last end') !== total) {
    throw new Error(`partition: chapters cover ${scalar(chapters[chapters.length - 1].end, 'last end')} of ${total} blocks`)
  }
}
