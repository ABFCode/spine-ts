// Blocks → elements of a page. Nothing of the book is used as HTML, so no script of
// a book can run; links and pictures are the two things left to check.
import { cellParts, isExternalHref, type Block, type Inline, type PageInfo, type Table } from '@abfcode/spine'

export interface RenderOptions {
  /** The language and direction of the page: `book.pageInfo(i)`, or the book's. */
  page?: PageInfo
  /** A URL for a picture of the book, such as that of a `Blob` of `openResource(src)`. */
  pictureUrl: (src: string) => string | undefined
  /** A link inside the book was clicked: go to `book.resolveAnchor(href)`, or show the
   *  note if the `epubType` of the link has the word `noteref`. */
  onLink: (href: string, link: Inline) => void
  /** Where on its page the first block stands, if these are a part of a page. Default 0. */
  first?: number
}

/** Shows a page in `parent`, in place of what is there. Each block becomes an element with
 *  `data-block`, its index on the page, to scroll to. */
export function renderBlocks(blocks: readonly Block[], parent: HTMLElement, options: RenderOptions): void {
  const doc = parent.ownerDocument
  parent.replaceChildren()
  parent.lang = options.page?.language ?? ''
  parent.dir = options.page?.dir ?? ''

  // open lists and quotations, by their level
  let nest: { kind: Block['kind']; ordered: boolean | undefined; element: HTMLElement }[] = []

  const container = (block: Block): HTMLElement => {
    const { kind, ordered } = block
    if (kind !== 'list_item' && kind !== 'blockquote') {
      nest = []
      return parent
    }
    if (nest[0]?.kind !== kind) nest = []
    const level = Math.min(block.level ?? 1, 20)
    nest.length = Math.min(nest.length, level)
    if (nest.length === level && !nest[level - 1]?.ordered !== !ordered) nest.length--
    let element = nest[level - 1]?.element
    while (!element || nest.length < level) {
      element = doc.createElement(kind === 'blockquote' ? 'blockquote' : ordered ? 'ol' : 'ul')
      const outer = nest[nest.length - 1]?.element
      const holder = kind === 'list_item' ? (outer?.lastElementChild ?? outer) : outer
      ;(holder ?? parent).append(element)
      nest.push({ kind, ordered, element })
    }
    return element
  }

  blocks.forEach((block, index) => {
    const element = blockElement(block, doc, options)
    element.dataset.block = String((options.first ?? 0) + index)
    if (block.attrs?.lang) element.lang = block.attrs.lang // with { blockAttributes: true }
    if (block.attrs?.dir) element.dir = block.attrs.dir
    // many Hebrew and Arabic books say it only in their stylesheet: go by the first letter
    else if (!options.page?.dir) element.dir = 'auto'
    container(block).append(element)
  })
}

function blockElement(block: Block, doc: Document, options: RenderOptions): HTMLElement {
  const make = (tag: string, inlines: readonly Inline[] = block.inlines ?? []) => {
    const element = doc.createElement(tag)
    addInlines(inlines, element, options)
    return element
  }
  switch (block.kind) {
    case 'heading': return make(`h${Math.min(Math.max(block.level ?? 1, 1), 6)}`)
    case 'list_item': {
      const item = make('li') as HTMLLIElement
      // each says its number: lists begin again, go on after a paragraph, or count down
      if (block.ordered && block.listIndex !== undefined) item.value = block.listIndex
      return item
    }
    case 'pre': return make('pre')
    case 'hr': return doc.createElement('hr')
    case 'table': {
      const table = tableElement(block.table ?? { rows: [] }, doc, options)
      if (block.inlines?.length) table.prepend(make('caption'))
      return table
    }
    case 'figure': {
      const figure = make('figure', block.figure?.images)
      if (block.figure?.caption.length) figure.append(make('figcaption', block.figure.caption))
      return figure
    }
    default: return make('p') // paragraphs, quoted ones, and kinds of later versions
  }
}

function tableElement(table: Table, doc: Document, options: RenderOptions): HTMLElement {
  const element = doc.createElement('table')
  for (const row of table.rows) {
    const tr = element.appendChild(doc.createElement('tr'))
    for (const cell of row.cells) {
      const td = tr.appendChild(doc.createElement(cell.header ? 'th' : 'td')) as HTMLTableCellElement
      if (cell.colspan) td.colSpan = cell.colspan
      if (cell.rowspan) td.rowSpan = cell.rowspan
      for (const part of cellParts(cell)) {
        if (Array.isArray(part)) addInlines(part, td, options)
        else td.append(tableElement(part, doc, options))
      }
    }
  }
  return element
}

function addInlines(inlines: readonly Inline[], parent: HTMLElement, options: RenderOptions): void {
  const doc = parent.ownerDocument
  let link: { href: string; element: HTMLElement } | undefined
  for (const inline of inlines) {
    // one link with emphasis in it comes as several inlines
    if (inline.href !== link?.href) {
      link = inline.href ? { href: inline.href, element: linkElement(inline.href, inline, doc, options) } : undefined
      if (link) parent.append(link.element)
    }
    let holder = link?.element ?? parent
    for (const [flag, tag] of [['strong', 'strong'], ['emph', 'em'], ['code', 'code'], ['sub', 'sub'], ['sup', 'sup']] as const) {
      if (inline[flag]) holder = holder.appendChild(doc.createElement(tag))
    }
    if (inline.kind === 'image') {
      // a picture from the web would tell its owner who reads the book, and when
      const url = inline.src && !isExternalHref(inline.src) ? options.pictureUrl(inline.src) : undefined
      if (url) holder.append(Object.assign(doc.createElement('img'), { src: url, alt: inline.alt ?? '' }))
      else holder.append(inline.alt ?? '')
    } else if (inline.text === '\n' && parent.tagName !== 'PRE') holder.append(doc.createElement('br'))
    else holder.append(inline.text ?? '') // spaces are part of the texts: nothing goes between them
  }
}

function linkElement(href: string, inline: Inline, doc: Document, options: RenderOptions): HTMLElement {
  const link = doc.createElement('a')
  if (!isExternalHref(href)) {
    link.href = '#'
    link.addEventListener('click', (event) => {
      event.preventDefault()
      options.onLink(href, inline)
    })
  } else if (/^(?:https?|mailto):/i.test(href)) {
    link.href = href
    link.rel = 'noopener noreferrer'
    link.target = '_blank'
  } // any other, such as javascript:, stays without an address
  return link
}
