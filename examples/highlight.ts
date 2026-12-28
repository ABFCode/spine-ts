// What a reader marked on a page, as block and letter, so that it can be stored and shown
// again at any size. Works on the elements that render.ts makes.

export interface Point {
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
  return { block: Number(block.dataset.block), letter: before.toString().length }
}

/** Where a mark is on the page now. */
export function rangeOf({ from, to }: Mark, page: HTMLElement): Range | undefined {
  const [start, end] = [placeOf(from, page, true), placeOf(to, page, false)]
  if (!start || !end) return undefined
  const range = page.ownerDocument.createRange()
  range.setStart(...start)
  range.setEnd(...end)
  return range
}

function placeOf({ block, letter }: Point, page: HTMLElement, isStart: boolean): [Node, number] | undefined {
  const element = page.querySelector(`[data-block="${block}"]`)
  if (!element) return undefined
  const texts = page.ownerDocument.createTreeWalker(element, 4) // text nodes
  let left = letter
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const { length } = node.nodeValue ?? ''
    // between two texts, a mark starts in the second and ends in the first
    if (left < length || (left === length && !isStart)) return [node, left]
    left -= length
  }
  return undefined
}
