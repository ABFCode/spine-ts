// Where the elements with an id stand in a page, for links that lead to them.
import type { SourceRange } from '../trace'
import { tokenize, VOID_ELEMENTS } from '../tokenizer'

/** An end tag further down than this closes nothing. */
const MAX_LOOK = 50

/** The first element of each id, with its tags. `source`: of a `Trace`. */
export function elementsById(source: string): Map<string, SourceRange> {
  const found = new Map<string, SourceRange>()
  const open: { tag: string; ranges: SourceRange[] }[] = []
  const at = { from: 0, to: 0 }
  tokenize(source, {
    startTag(tag, attrs, isSingle) {
      const ranges: SourceRange[] = []
      for (const id of [attrs['id'], attrs['name']]) {
        if (!id || found.has(id)) continue
        const range = { start: at.from, end: at.to }
        found.set(id, range)
        ranges.push(range)
      }
      if (!isSingle && !VOID_ELEMENTS.has(tag)) open.push({ tag, ranges })
    },
    endTag(tag) {
      for (let i = open.length - 1; i >= Math.max(0, open.length - MAX_LOOK); i--) {
        if (open[i].tag !== tag) continue
        for (const { ranges } of open.splice(i)) for (const range of ranges) range.end = at.to
        return
      }
    },
    text() {},
  }, { cdata: true, at })
  for (const { ranges } of open) for (const range of ranges) range.end = source.length
  return found
}

/** Whether each tag in a piece of a page has its other half in it too. */
export function isBalanced(source: string): boolean {
  const open: string[] = []
  let isRight = true
  tokenize(source, {
    startTag(tag, _, isSingle) {
      if (!isSingle && !VOID_ELEMENTS.has(tag)) open.push(tag)
    },
    endTag(tag) {
      if (!VOID_ELEMENTS.has(tag) && open.pop() !== tag) isRight = false
    },
    text() {},
  }, { cdata: true })
  return isRight && open.length === 0
}
