// Between a page of `book.html` in a browser and places in the book.
import { firstOf, isPlace, partsOf, placeOf, type Place, type Span } from './place'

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

interface Page {
  blocks: { element: HTMLElement; at: Place }[]
  ordered: boolean
}

const pages = new WeakMap<Element, Page & { observer: MutationObserver }>()

/** The same page can receive many highlights or scroll requests. Only the
 * elements and their places are cached. Read the text and offsets live. */
function pageOf(root: Element): Page {
  const known = pages.get(root)
  // An app can replace the HTML and ask again before the observer fires.
  if (known && !known.observer.takeRecords().length) return known
  const blocks: Page['blocks'] = []
  let ordered = true
  for (const element of [root, ...root.querySelectorAll(`[${PLACE}]`)]) {
    const at = placeOn(element)
    if (!at) continue
    if (blocks.length && blocks[blocks.length - 1].at > at) ordered = false
    blocks.push({ element: element as HTMLElement, at })
  }
  const Observer = root.ownerDocument.defaultView?.MutationObserver
  if (!Observer) return { blocks, ordered }
  const observer = known?.observer ?? new Observer(() => {
    observer.disconnect()
    pages.delete(root)
  })
  observer.observe(root, { subtree: true, childList: true, attributeFilter: [PLACE] })
  const page = { blocks, ordered, observer }
  pages.set(root, page)
  return page
}

/** The part of the page that a span is: to select it, to scroll to a letter, or for the CSS Custom Highlight API. Undefined if nothing of it is on this page. */
export function rangeOfSpan(root: Element, { start, end }: Span): Range | undefined {
  const a = partsOf(start)
  const b = partsOf(end)
  const { blocks, ordered } = pageOf(root)
  // A leaf can be split between several rendered pieces.
  const beginning = placeOf(a.document, a.leaf)
  const first = ordered ? firstOf(blocks.length, (i) => blocks[i].at >= beginning) : 0
  const range = root.ownerDocument.createRange()
  let isFound = false
  for (let i = first; i < blocks.length; i++) {
    const { element: block, at } = blocks[i]
    if (ordered && at > end) break
    if (at < beginning || at > end) continue
    const { document, leaf, letter } = partsOf(at)
    const startsHere = a.document === document && a.leaf === leaf
    const endsHere = b.document === document && b.leaf === leaf
    // a figure is around its caption, which comes next
    const caption = block.querySelector(`[${PLACE}]`)
    if (caption && block !== root) {
      if (isFound || !startsHere) continue
      range.setStart(block, 0)
      range.setEndBefore(caption)
      isFound = true
      continue
    }
    if (caption) continue
    const { length } = block.textContent ?? ''
    if (!startsHere && at < start) continue
    const from = startsHere ? Math.min(length, Math.max(0, a.letter - letter)) : 0
    const to = endsHere ? Math.min(length, Math.max(from, b.letter - letter)) : length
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
  const { document, leaf } = partsOf(place)
  const { blocks, ordered } = pageOf(root)
  const beginning = placeOf(document, leaf)
  if (!ordered) {
    for (let i = blocks.length - 1; i >= 0; i--) if (beginning <= blocks[i].at && blocks[i].at <= place) return blocks[i].element
    return blocks[0].at <= place ? blocks.find(({ at }) => at >= place)?.element : undefined
  }
  const next = firstOf(blocks.length, (i) => blocks[i].at > place)
  if (next === 0) return undefined
  // An empty cell is no block. Return the following block if there is one.
  return blocks[next - 1].at >= beginning ? blocks[next - 1].element : blocks[next]?.element
}
