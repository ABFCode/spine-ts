// Blocks as HTML to put into a page. What a book brings along is text here, and never
// more: no scripts, no styles, no ids, and only addresses that are safe.
import { escapeAttr } from '../escape'
import { checkNames } from './spans'
import { invalidArgument } from './errors'
import { checkSpan, lettersOf, partsOf, type Span } from './place'
import type { Block, HtmlOptions, Inline, ListItem, TableCell, TextBlock } from './types'

interface Highlight {
  span: Span
  index: number
}

interface Marked {
  from: number
  to: number
  index: number
}

/** Many Hebrew and Arabic books say it only in their styles, which are left out here. */
const isRightToLeft = (text: string): boolean => /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(text) && /^\P{L}*[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u.test(text)

/** Every letter of the text is one of the page, also those that nobody sees: places count them. */
function escapeLetters(text: string): string {
  if (!/[&<>\0\r]/.test(text)) return text
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;').replace(/\0/g, '\ufffd')
}

/** A picture that stands in the page itself. In an `<img>` it runs no scripts, whatever it is. */
const PICTURE_ITSELF = /^data:image\/[\w.+-]+[;,]/i

export class HtmlWriter {
  /** Marks that lie in one block, by that block; and the longer ones. */
  private readonly short = new Map<string, Highlight[]>()
  private readonly long: Highlight[] = []
  private active: Highlight[] = []
  private next = 0
  /** The address of a picture, ready to stand in an attribute. */
  private readonly imageUrl: (src: string) => string | undefined
  private readonly linkUrl: ((href: string) => string | undefined) | undefined

  /** `defaultUrl` gives addresses that are escaped: they are long. */
  constructor(options: HtmlOptions, defaultUrl: (src: string) => string | undefined) {
    checkNames('the options', options, ['marks', 'imageUrl', 'linkUrl'])
    for (const name of ['imageUrl', 'linkUrl'] as const) if (options[name] !== undefined && typeof options[name] !== 'function') invalidArgument(`${name} must be a function`)
    if (options.marks !== undefined && !Array.isArray(options.marks)) invalidArgument('marks must be a list of spans')
    const { imageUrl } = options
    this.imageUrl = imageUrl
      ? (src) => {
          const url = imageUrl(src)
          return typeof url === 'string' ? escapeAttr(url) : undefined
        }
      : defaultUrl
    this.linkUrl = options.linkUrl
    options.marks?.forEach((mark, index) => {
      const { start, end } = checkSpan(mark)
      const [from, to] = [partsOf(start), partsOf(end)]
      if (from.document !== to.document || from.leaf !== to.leaf) this.long.push({ span: mark, index })
      else {
        const key = `${from.document}-${from.leaf}`
        const others = this.short.get(key)
        if (others) others.push({ span: mark, index })
        else this.short.set(key, [{ span: mark, index }])
      }
    })
    this.long.sort((a, b) => a.span.start < b.span.start ? -1 : a.span.start > b.span.start ? 1 : 0)
  }

  blocks(blocks: readonly Block[]): string {
    return blocks.map((block) => this.block(block)).join('\n')
  }

  private attributes({ language, dir }: { language?: string | undefined; dir?: string | undefined }, place?: string): string {
    return (place === undefined ? '' : ` data-place="${place}"`) + (language ? ` lang="${escapeAttr(language)}"` : '') + (dir ? ` dir="${dir}"` : '')
  }

  private block(block: Block): string {
    const dir = block.dir === undefined && 'inlines' in block && isRightToLeft(lettersOf(block)) ? 'rtl' : block.dir
    const at = this.attributes({ language: block.language, dir }, block.start) + (block.isNote ? ' data-note' : '')
    const around = this.attributes(block)
    switch (block.kind) {
      case 'paragraph':
        return `<p${at}>${this.text(block)}</p>`
      case 'heading':
        return `<h${block.level}${at}>${this.text(block)}</h${block.level}>`
      case 'pre': {
        const text = this.text(block)
        // a browser drops the first line break
        return `<pre${at}>${text.startsWith('\n') ? '\n' : ''}${text}</pre>`
      }
      case 'quote':
        return `<blockquote${around}>\n${this.blocks(block.blocks)}\n</blockquote>`
      case 'list': {
        const tag = block.isOrdered ? 'ol' : 'ul'
        let number = 0
        const items = block.items.map((item) => {
          const isNext = item.number === undefined || item.number === number + 1
          number = item.number ?? number + 1
          return this.item(item, isNext ? undefined : item.number)
        })
        return `<${tag}${around}>\n${items.join('\n')}\n</${tag}>`
      }
      case 'table': {
        const caption = block.caption ? `<caption${this.attributes(block.caption, block.caption.start)}>${this.text(block.caption)}</caption>\n` : ''
        const rows = block.rows.map(({ cells }) => `<tr>${cells.map((cell) => this.cell(cell)).join('')}</tr>`)
        return `<table${around}>\n${caption}${rows.join('\n')}\n</table>`
      }
      case 'figure': {
        const images = block.images.map((image) => this.inline(image, false)).join('')
        const caption = block.caption ? `<figcaption${this.attributes(block.caption, block.caption.start)}>${this.text(block.caption)}</figcaption>` : ''
        return `<figure${at}>${images}${caption}</figure>`
      }
      case 'rule':
        return `<hr${at}>`
      case 'missing':
        return `<p${at} data-missing title="${escapeAttr(block.problem.message)}">[…]</p>`
    }
  }

  private item(item: ListItem, value: number | undefined): string {
    return `<li${value === undefined ? '' : ` value="${value}"`}${this.attributes(item)}>${this.blocks(item.blocks)}</li>`
  }

  private cell(cell: TableCell): string {
    const tag = cell.isHeader ? 'th' : 'td'
    const span = (cell.colspan ? ` colspan="${cell.colspan}"` : '') + (cell.rowspan ? ` rowspan="${cell.rowspan}"` : '')
    return `<${tag}${span}${this.attributes(cell)}>${this.blocks(cell.blocks)}</${tag}>`
  }

  /** The parts of a block that are marked, in its letters. */
  private marksIn(block: TextBlock): Marked[] {
    // Text blocks are emitted in reading order, including captions and cells.
    // Visit a long mark only while it intersects the current block.
    if (this.active.length) this.active = this.active.filter(({ span }) => span.end > block.start)
    while (this.next < this.long.length && this.long[this.next].span.start < block.end) {
      const mark = this.long[this.next++]
      if (mark.span.end > block.start) this.active.push(mark)
    }
    if (!this.short.size && !this.active.length) return []
    const { document, leaf, letter } = partsOf(block.start)
    const own = this.short.get(`${document}-${leaf}`)
    const all = !own ? this.active : this.active.length ? [...own, ...this.active] : own
    if (all.length === 0) return []
    const { length } = lettersOf(block)
    return all.flatMap(({ span, index }) => {
      if (span.start >= block.end || span.end <= block.start) return []
      const from = span.start <= block.start ? 0 : partsOf(span.start).letter - letter
      const to = span.end >= block.end ? length : partsOf(span.end).letter - letter
      return to > from ? [{ from, to, index }] : []
    })
  }

  private text(block: TextBlock): string {
    const marks = this.marksIn(block)
    const isPre = block.kind === 'pre'
    if (marks.length === 0) return block.inlines.map((inline) => this.inline(inline, isPre)).join('')
    marks.sort((a, b) => a.from - b.from)
    /** Those around the letter at hand. */
    let open: Marked[] = []
    let coming = 0
    const cuts = [...new Set(marks.flatMap(({ from, to }) => [from, to]))].sort((a, b) => a - b)
    let html = ''
    let at = 0
    let next = 0
    for (const inline of block.inlines) {
      if (inline.kind === 'image') {
        html += this.inline(inline, isPre)
        continue
      }
      const end = at + inline.text.length
      let from = at
      let inside = ''
      while (from < end) {
        while (next < cuts.length && cuts[next] <= from) next++
        const to = Math.min(end, cuts[next] ?? end)
        open = open.filter((mark) => mark.to > from)
        for (; coming < marks.length && marks[coming].from <= from; coming++) if (marks[coming].to > from) open.push(marks[coming])
        const on = open.map(({ index }) => index).sort((a, b) => a - b)
        const part = this.letters(inline.text.slice(from - at, to - at), isPre)
        inside += on.length > 0 ? `<mark data-mark="${on.join(' ')}">${part}</mark>` : part
        from = to
      }
      html += this.inline(inline, isPre, inside)
      at = end
    }
    return html
  }

  private letters(text: string, isPre: boolean): string {
    const html = escapeLetters(text)
    // so that the letters of the page are those of the text
    return !isPre && html.includes('\n') ? html.replace(/\n/g, '<br>\n') : html
  }

  /** `inside`: the text, if it is made already. */
  private inline(inline: Inline, isPre: boolean, inside?: string): string {
    let html: string
    if (inline.kind === 'image') {
      const url = PICTURE_ITSELF.test(inline.src) ? escapeAttr(inline.src) : this.imageUrl(inline.src)
      html = `<img${url === undefined ? '' : ` src="${url}"`} alt="${escapeAttr(inline.alt)}">`
    } else html = inside ?? this.letters(inline.text, isPre)
    if (inline.code) html = `<code>${html}</code>`
    if (inline.sub) html = `<sub>${html}</sub>`
    if (inline.sup) html = `<sup>${html}</sup>`
    if (inline.strong) html = `<strong>${html}</strong>`
    if (inline.em) html = `<em>${html}</em>`
    if (inline.language) html = `<span lang="${escapeAttr(inline.language)}">${html}</span>`
    return inline.href === undefined ? html : `<a${this.link(inline.href, inline)}>${html}</a>`
  }

  private link(href: string, { isWebLink, isNoteLink }: Inline): string {
    if (isWebLink) return ` href="${escapeAttr(href)}" rel="noopener noreferrer"`
    const url = this.linkUrl?.(href)
    // without an address no key would reach it
    const to = typeof url === 'string' ? ` href="${escapeAttr(url)}"` : ' role="link" tabindex="0"'
    return `${to} data-href="${escapeAttr(href)}"${isNoteLink ? ' data-note-link' : ''}`
  }
}

