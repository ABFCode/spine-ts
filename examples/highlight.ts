// What a reader marked, as page, block, and letter, so that it can be stored and shown again
// at any size. Works on the elements that render.ts makes; where several pages are shown at
// once, each stands in an element with its number in `data-page`.

export interface Point {
  /** `data-page`, or null where only one page is shown. */
  page: number | null
  /** `data-block` */
  block: number
  /** Letters of the block before this place. */
  letter: number
}
export interface Mark {
  from: Point
  to: Point
  text: string
}

/** The selection of the reader: `markOf(getSelection()!.getRangeAt(0))`. */
export function markOf(range: Range): Mark | undefined {
  const from = pointOf(range.startContainer, range.startOffset)
  const to = pointOf(range.endContainer, range.endOffset)
  return from && to && !range.collapsed ? { from, to, text: range.toString() } : undefined
}

function pointOf(node: Node, offset: number): Point | undefined {
  const element = node.nodeType === 1 ? (node as Element) : node.parentElement
  const block = element?.closest<HTMLElement>('[data-block]')
  if (!block) return undefined
  const before = block.ownerDocument.createRange()
  before.selectNodeContents(block)
  before.setEnd(node, offset)
  const page = block.closest<HTMLElement>('[data-page]')?.dataset.page
  return { page: page === undefined ? null : Number(page), block: Number(block.dataset.block), letter: before.toString().length }
}

/** Where a mark is now, inside of `shown`. */
export function rangeOf({ from, to }: Mark, shown: HTMLElement): Range | undefined {
  const [start, end] = [placeOf(from, shown, true), placeOf(to, shown, false)]
  if (!start || !end) return undefined
  const range = shown.ownerDocument.createRange()
  range.setStart(...start)
  range.setEnd(...end)
  return range
}

function placeOf({ page, block, letter }: Point, shown: HTMLElement, isStart: boolean): [Node, number] | undefined {
  const element = shown.querySelector(`${page === null ? '' : `[data-page="${page}"] `}[data-block="${block}"]`)
  if (!element) return undefined
  const texts = shown.ownerDocument.createTreeWalker(element, 4) // text nodes
  let left = letter
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const { length } = node.nodeValue ?? ''
    // between two texts, a mark starts in the second and ends in the first
    if (left < length || (left === length && !isStart)) return [node, left]
    left -= length
  }
  return undefined
}
