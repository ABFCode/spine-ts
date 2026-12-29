// Between a page of `book.html` in a browser and places in the book.
import { isPlace, partsOf, placeOf, type Place, type Span } from './place'

const PLACE = 'data-place'
const placeOn = (element: Element): Place | undefined => {
  const place = element.getAttribute(PLACE)
  return isPlace(place) ? place : undefined
}

const elementOf = (node: Node): Element | null => (node.nodeType === 1 ? (node as Element) : node.parentElement)
/** A shadow root is no element. */
const isRoot = (node: Node): node is DocumentFragment => node.nodeType === 11

/** The blocks in or around a part of the page, in order. */
function blocksIn(range: Range): Element[] {
  const { commonAncestorContainer: node } = range
  const common = isRoot(node) ? node : elementOf(node)
  if (!common) return []
  const around = isRoot(common) ? null : common.closest(`[${PLACE}]`)
  const inside = [...(around ?? common).querySelectorAll(`[${PLACE}]`)].filter((element) => range.intersectsNode(element))
  return around && inside.length === 0 ? [around] : inside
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
  const blocks = blocksIn(range).filter((block, i, all) => !(i + 1 < all.length && block.contains(all[i + 1])) && placeOn(block))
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

/** The place at a point of the page, such as that of `document.caretPositionFromPoint(x, y)`: where a click is, or the top of the window. */
export function placeOfPoint(node: Node, offset: number): Place | undefined {
  const block = elementOf(node)?.closest(`[${PLACE}]`)
  const at = block && placeOn(block)
  if (!at) return undefined
  const { document, leaf, letter } = partsOf(at)
  return placeOf(document, leaf, letter + lettersBefore(block, node, offset))
}

/** The part of the page that a span is: to select it, to scroll to a letter, or for the CSS Custom Highlight API. Undefined if nothing of it is on this page. */
export function rangeOfSpan(root: Element, { start, end }: Span): Range | undefined {
  partsOf(start)
  partsOf(end)
  const range = root.ownerDocument.createRange()
  let isFound = false
  for (const block of [root, ...root.querySelectorAll(`[${PLACE}]`)]) {
    const at = placeOn(block)
    if (!at || at > end) continue
    const { document, leaf, letter } = partsOf(at)
    const isIn = (place: Place) => partsOf(place).document === document && partsOf(place).leaf === leaf
    // a figure is around its caption, which comes next
    const caption = block.querySelector(`[${PLACE}]`)
    if (caption && block !== root) {
      if (isFound || !isIn(start)) continue
      range.setStart(block, 0)
      range.setEndBefore(caption)
      isFound = true
      continue
    }
    if (caption) continue
    const { length } = block.textContent ?? ''
    if (!isIn(start) && at < start) continue
    const from = isIn(start) ? Math.min(length, Math.max(0, partsOf(start).letter - letter)) : 0
    const to = isIn(end) ? Math.min(length, Math.max(from, partsOf(end).letter - letter)) : length
    if (at >= end && to === 0 && start !== end) continue
    if (!isFound) range.setStart(...pointAt(block, from))
    range.setEnd(...pointAt(block, to))
    isFound = true
  }
  return isFound ? range : undefined
}

/** The point behind so many letters of a block. */
function pointAt(block: Element, letters: number): [node: Node, offset: number] {
  const texts = block.ownerDocument.createTreeWalker(block, 4)
  let last: Node | undefined
  let left = letters
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const { length } = node.nodeValue ?? ''
    if (left <= length) return [node, left]
    left -= length
    last = node
  }
  return last ? [last, last.nodeValue?.length ?? 0] : [block, 0]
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
