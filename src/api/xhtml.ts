// The tree of blocks as XHTML for a page of an EPUB. What it writes reads as the same tree again.
import { escapeAttr, escapeText } from '../escape'
import { relativizeHref } from '../util'
import type { Block, BlockBase, Inline, TextBlock } from './types'

type WithoutPlaces<T> = T extends readonly (infer U)[]
  ? readonly WithoutPlaces<U>[]
  : T extends { start: unknown; end: unknown }
    ? { [K in keyof Omit<T, 'start' | 'end'>]: WithoutPlaces<T[K & keyof T]> } & { start?: unknown; end?: unknown }
    : T extends { readonly cells: unknown }
      ? { [K in keyof T]: WithoutPlaces<T[K]> }
      : T
/** A block without its place, as deep as it goes. Blocks that were read fit as they are; a missing one is left out, and reported.
 *  Pictures and links keep the addresses of the book they are from: into another book, take the files along with `files` or `setFile`. */
export type NewBlock = WithoutPlaces<Block>
type NewText = WithoutPlaces<TextBlock>

/** What a block has besides its content. */
type Own = Partial<Omit<BlockBase, 'start' | 'end'>>

export interface XhtmlOptions {
  /** Of the page: addresses are written as seen from there. */
  baseHref: string
  /** EPUB2 has no `<figure>`, no `<aside>`, and no `epub:type`. */
  isEpub2?: boolean
  /** Without the classes and styles of the book. */
  isPlain?: boolean
  /** Where a link leads instead; null: it is none. */
  linkTo?: ((href: string) => string | null) | undefined
}

const attribute = (name: string, value: string | number | undefined): string => (value === undefined || value === '' ? '' : ` ${name}="${escapeAttr(String(value))}"`)

const hasOwn = ({ ids, language, dir, className, style }: Own): boolean => !!(ids?.length || language || dir || className || style)

export class XhtmlWriter {
  /** What was written so far has these, as archive paths or addresses. */
  readonly mediaHrefs: string[] = []
  readonly linkHrefs: string[] = []
  missing = 0

  constructor(private readonly options: XhtmlOptions) {}

  private href(href: string): string {
    return relativizeHref(href, this.options.baseHref).replace(/[\u0000-\u0020"<>\\^`{|}\u007f]/g, (letter) => `%${letter.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)
  }

  private attributes({ ids, language, dir, ...own }: Own, isInNote = false): string {
    const { className, style } = this.options.isPlain ? {} as Own : own
    return attribute('id', isInNote ? undefined : ids?.[0]) + attribute('class', className) + attribute('lang', language) + attribute('xml:lang', language) + attribute('dir', dir) + attribute('style', style)
  }

  /** All ids but the first, which the element has. */
  private moreIds({ ids }: Own): string {
    return (ids ?? []).slice(1).map((id) => `<a${attribute('id', id)}></a>`).join('')
  }

  /** The same before an element that no text can stand in. */
  private markers({ ids }: Own): string {
    return (ids ?? []).slice(1).map((id) => `<div${attribute('id', id)}></div>`).join('')
  }

  blocks(blocks: readonly NewBlock[], separator = '\n'): string {
    const parts: string[] = []
    for (let i = 0; i < blocks.length; ) {
      if (!blocks[i].isNote || this.options.isEpub2) {
        parts.push(this.block(blocks[i++]))
        continue
      }
      // a note is one element, so that a link to it has all of it
      const first = i++
      while (i < blocks.length && blocks[i].isNote && !blocks[i].ids?.length) i++
      const inside = blocks.slice(first, i).map((block, n) => this.block(block, n === 0))
      parts.push(`<aside epub:type="footnote"${attribute('id', blocks[first].ids?.[0])}>${inside.join(separator)}</aside>`)
    }
    return parts.filter(Boolean).join(separator)
  }

  /** `isInNote`: the element around it has its id. */
  private block(block: NewBlock, isInNote = false): string {
    const own = this.attributes(block, isInNote)
    const more = this.moreIds(block)
    switch (block.kind) {
      case 'paragraph':
        return `<p${own}>${more}${this.inlines(block)}</p>`
      case 'heading': {
        const level = Math.min(6, Math.max(1, Math.round(block.level) || 1))
        return `<h${level}${own}>${more}${this.inlines(block)}</h${level}>`
      }
      case 'pre':
        return `<pre${own}>${more}${this.inlines(block)}</pre>`
      case 'quote':
        return `<blockquote${own}>${more}\n${this.blocks(block.blocks)}\n</blockquote>`
      case 'list': {
        const tag = block.isOrdered ? 'ol' : 'ul'
        const start = block.isOrdered ? block.items[0]?.number : undefined
        let number = (start ?? 1) - 1
        const items = block.items.map((item) => {
          const isNext = !block.isOrdered || item.number === undefined || item.number === number + 1
          number = item.number ?? number + 1
          return `<li${isNext ? '' : attribute('value', number)}${this.attributes(item)}>${this.moreIds(item)}${this.inside(item.blocks)}</li>`
        })
        return `${this.markers(block)}<${tag}${start === undefined || start === 1 ? '' : attribute('start', start)}${own}>\n${items.join('\n')}\n</${tag}>`
      }
      case 'table': {
        const caption = block.caption ? `<caption${this.attributes(block.caption)}>${more}${this.moreIds(block.caption)}${this.inlines(block.caption)}</caption>\n` : ''
        // more ids than the element can have stand in its first text
        let ids = block.caption ? '' : more
        const rows = block.rows.filter(({ cells }) => cells.length > 0).map(({ cells }) => {
          const row = cells.map((cell) => {
            const tag = cell.isHeader ? 'th' : 'td'
            const first = ids
            ids = ''
            return `<${tag}${attribute('colspan', cell.colspan)}${attribute('rowspan', cell.rowspan)}${this.attributes(cell)}>${first}${this.moreIds(cell)}${this.inside(cell.blocks)}</${tag}>`
          })
          return `<tr>${row.join('')}</tr>`
        })
        if (rows.length === 0) return block.caption ? this.block({ ...block.caption, ids: [...(block.ids ?? []), ...(block.caption.ids ?? [])] }) : ''
        return `<table${own}>\n${caption}${rows.join('\n')}\n</table>`
      }
      case 'figure': {
        const images = block.images.map((image) => this.inline(image, false)).join('')
        const text = block.caption ? this.moreIds(block.caption) + this.inlines(block.caption) : ''
        if (this.options.isEpub2) return `<div${own}>${more}${images}${text && `<p${this.attributes(block.caption!)}>${text}</p>`}</div>`
        return `<figure${own}>${more}${images}${text && `<figcaption${this.attributes(block.caption!)}>${text}</figcaption>`}</figure>`
      }
      case 'rule':
        return `${this.markers(block)}<hr${own}/>`
      default: // missing: there is nothing to write
        this.missing++
        return ''
    }
  }

  /** In an item or a cell a first paragraph with nothing of its own needs no element. */
  private inside(blocks: readonly NewBlock[]): string {
    const [first, ...rest] = blocks
    if (first?.kind !== 'paragraph' || hasOwn(first) || first.isNote || rest[0]?.kind === 'paragraph') return this.blocks(blocks, '')
    return this.inlines(first) + this.blocks(rest, '')
  }

  inlines(block: NewText): string {
    return block.inlines.map((inline) => this.inline(inline, block.kind === 'pre')).join('')
  }

  private inline(inline: WithoutPlaces<Inline>, isPre: boolean): string {
    if (inline.kind === 'image') this.mediaHrefs.push(inline.src)
    let xhtml = inline.kind === 'image' ? `<img src="${escapeAttr(this.href(inline.src))}" alt="${escapeAttr(inline.alt)}"/>` : escapeText(inline.text)
    if (inline.kind === 'text' && !isPre) xhtml = xhtml.replace(/\n/g, '<br/>')
    if (inline.sub) xhtml = `<sub>${xhtml}</sub>`
    if (inline.sup) xhtml = `<sup>${xhtml}</sup>`
    if (inline.code) xhtml = `<code>${xhtml}</code>`
    if (inline.em) xhtml = `<em>${xhtml}</em>`
    if (inline.strong) xhtml = `<strong>${xhtml}</strong>`
    if (inline.language) xhtml = `<span${attribute('lang', inline.language)}${attribute('xml:lang', inline.language)}>${xhtml}</span>`
    if (inline.href === undefined) return xhtml
    const type = inline.isNoteLink && !this.options.isEpub2 ? ' epub:type="noteref"' : ''
    const href = this.options.linkTo ? this.options.linkTo(inline.href) : inline.href
    if (href === null) return xhtml
    this.linkHrefs.push(href)
    return `<a${type} href="${escapeAttr(this.href(href))}">${xhtml}</a>`
  }
}
