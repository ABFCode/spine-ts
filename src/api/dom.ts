// Between a page of `book.html` in a browser and places in the book.
import { isPlace, partsOf, placeOf, type Place, type Span } from './place'

const PLACE = 'data-place'
const placeOn = (element: Element): Place | undefined => {
  const place = element.getAttribute(PLACE)
  return isPlace(place) ? place : undefined
}

const elementOf = (node: Node): Element | null => (node.nodeType === 1 ? (node as Element) : node.parentElement)

/** The blocks in or around a part of the page, in order. */
function blocksIn(range: Range): Element[] {
  const common = elementOf(range.commonAncestorContainer)
  if (!common) return []
  const around = common.closest(`[${PLACE}]`)
  const inside = [...(around ?? common).querySelectorAll(`[${PLACE}]`)].filter((element) => range.intersectsNode(element))
  return around && inside.length === 0 ? [around] : around && inside.length > 0 ? [around, ...inside] : inside
}

/** How many letters of a block stand before a point in it. */
function lettersBefore(block: Element, node: Node, offset: number): number {
  const range = block.ownerDocument.createRange()
  range.selectNodeContents(block)
  range.setEnd(node, offset)
  return range.toString().length
}

/** `getSelection().getRangeAt(0)`, in a page of `book.html`. Undefined if nothing of the book is in it. */
export function spanOfRange(range: Range): Span | undefined {
  if (range.collapsed) return undefined
  // a figure is around its caption: what holds the text counts
  const blocks = blocksIn(range).filter((block, _, all) => !all.some((other) => other !== block && block.contains(other)) && placeOn(block))
  const spans = blocks.flatMap((block): Span[] => {
    const { document, leaf, letter } = partsOf(placeOn(block)!)
    const from = block.contains(range.startContainer) ? lettersBefore(block, range.startContainer, range.startOffset) : 0
    const length = block.textContent?.length ?? 0
    const to = block.contains(range.endContainer) ? lettersBefore(block, range.endContainer, range.endOffset) : length
    // a click three times selects up to the start of the next block
    return to > from ? [{ start: placeOf(document, leaf, letter + from), end: placeOf(document, leaf, letter + to) }] : []
  })
  return spans.length === 0 ? undefined : { start: spans[0].start, end: spans[spans.length - 1].end }
}

/** The element to scroll to: the block that the place is in, or the next one. Undefined if the place is not on this page. */
export function elementAt(root: Element, place: Place): HTMLElement | undefined {
  partsOf(place)
  const blocks = [root, ...root.querySelectorAll(`[${PLACE}]`)].flatMap((element) => {
    const at = placeOn(element)
    return at ? [{ element: element as HTMLElement, at }] : []
  })
  if (blocks.length === 0) return undefined
  const { document, leaf } = partsOf(place)
  const own = [...blocks].reverse().find(({ at }) => at <= place && partsOf(at).document === document && partsOf(at).leaf === leaf)
  if (own) return own.element
  // an empty cell is no block; what is behind the last block of the page may be on another
  return blocks[0].at <= place ? blocks.find(({ at }) => at >= place)?.element : undefined
}
