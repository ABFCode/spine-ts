// Pages from the HTML of the older format, which is one long text with tags of
// its own, tags that nest wrongly, and page breaks anywhere. What comes out is
// well-formed, keeps the structure, and has the old attributes as CSS.
import { SpineError } from '../../errors'
import { walkHtml } from '../../tokenizer'
import { decodeFragment, isExternalHref } from '../../util'
import { escapeAttr, escapeText } from '../../write/escape'

export interface Page {
  html: string
  /** Characters of text. */
  length: number
  /** The places in the text that links lead to on this page. */
  targets: number[]
  /** The other ids on it. */
  names: string[]
  /** The first heading. */
  heading: string
}

/** Blocks of HTML that this format does not have; some tools write them anyway. */
const OTHER_BLOCKS = new Set('article aside details dialog dir fieldset figcaption figure footer form header hgroup legend main menu nav optgroup option section summary'.split(' '))
const BLOCKS = new Set('address blockquote center dd div dl dt h1 h2 h3 h4 h5 h6 li ol p pre table caption tbody td tfoot th thead tr ul'.split(' '))
/** Inline elements, and what they are now. */
const INLINES: Record<string, string> = {
  a: 'a', abbr: 'abbr', acronym: 'abbr', b: 'b', big: 'span', cite: 'cite', code: 'code', del: 'del', dfn: 'dfn', em: 'em', font: 'span', i: 'i', ins: 'ins',
  kbd: 'kbd', q: 'q', s: 's', samp: 'samp', small: 'small', span: 'span', strike: 's', strong: 'strong', sub: 'sub', sup: 'sup', tt: 'code', u: 'u', var: 'var',
}
const SKIPPED = new Set(['head', 'script', 'style', 'title', 'guide', 'metadata'])

/** The elements that a part of a list or table may stand in, the usual first. */
const PARENTS: Record<string, readonly string[]> = {
  li: ['ul', 'ol'], dt: ['dl'], dd: ['dl'], td: ['tr'], th: ['tr'], tr: ['table', 'tbody', 'thead', 'tfoot'],
  tbody: ['table'], thead: ['table'], tfoot: ['table'], caption: ['table'],
}
/** What holds text that stands directly in a list or table. */
const CHILD: Record<string, string> = { ul: 'li', ol: 'li', dl: 'dd', table: 'tr', tbody: 'tr', thead: 'tr', tfoot: 'tr', tr: 'td' }
/** A tag inside a cell or table does not close what is around it. */
const WALLS = new Set(['table', 'td', 'th', 'caption'])
const isHeading = (tag: string): boolean => /^h[1-6]$/.test(tag)

/** Nothing real nests deeper; what does stands beside the deepest. */
const MAX_DEPTH = 100
/** Bold, color, and the like in each other; of more, the outermost end. */
const MAX_INLINES = 20
/** A page repeats what is open around it, so tags can make a text grow; a real one
 *  at most doubles. */
const maxLength = (source: string): number => source.length * 8 + 1_000_000
/** No title is longer. */
const MAX_HEADING = 1000
/** A heading with more text or paragraphs was never closed. */
const LONG_HEADING = 300
const HEADING_BLOCKS = 10
const FONT_SIZES = ['x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'xx-large']
/** Of `<font size>`: 1 to 7, or by how much more or less than 3. */
export function fontSize(size = ''): string | undefined {
  const [, sign, digit] = /^\s*([+-]?)(\d)\s*$/.exec(size) ?? []
  return digit && FONT_SIZES[Math.max(1, Math.min(7, sign ? 3 + Number(sign + digit) : Number(digit))) - 1]
}

/** Declarations to which others can be added. */
export const withoutEnd = (style: string): string => {
  const css = style.trim()
  return css.endsWith(';') ? css.slice(0, -1) : css
}

/** A table in the middle, and not its text. */
export const CENTERED = 'margin-left: auto; margin-right: auto'

function cssLength(value: string | undefined): string | undefined {
  const [, number, unit = 'px'] = /^(-?(?:\d+(?:\.\d*)?|\.\d+))\s?(em|ex|pt|px|cm|mm|in)?$/i.exec((value ?? '').slice(0, 100).trim()) ?? []
  return number === undefined || Number(number) === 0 ? undefined : `${Number(number)}${unit.toLowerCase()}`
}

function styleOf(tag: string, attrs: Record<string, string>): string {
  const css: string[] = []
  const align = tag === 'center' ? 'center' : (attrs.align ?? '').toLowerCase()
  if (/^(?:left|right|center|justify)$/.test(align) && tag !== 'table' && !(tag in INLINES)) css.push(`text-align: ${align}`)
  if (tag === 'table' && align === 'center') css.push(CENTERED)
  if (tag === 'p' || tag === 'div' || tag === 'blockquote' || isHeading(tag)) {
    // in this format they are the space above, and the indent of the first line
    const [above, indent] = [cssLength(attrs.height), cssLength(attrs.width)]
    if (above) css.push(`margin-top: ${above}`)
    if (indent) css.push(`text-indent: ${indent}`)
  }
  if (tag === 'font') {
    const size = fontSize(attrs.size)
    if (size) css.push(`font-size: ${size}`)
    if (/^(?:#[\da-f]{3}(?:[\da-f]{3})?|[a-z]+)$/i.test(attrs.color ?? '')) css.push(`color: ${attrs.color}`)
  }
  if (tag === 'big') css.push('font-size: large')
  if (attrs.style) css.push(withoutEnd(attrs.style)) // counts more
  return css.join('; ')
}

/** Leads out of the book, and not to a file of whoever made it. */
export const isWebHref = (href: string): boolean => isExternalHref(href) && !/^(?:file|kindle|mbp|res|about|javascript|vbscript):/i.test(href)

/** An id for a place in the text. */
const PLACE = /^place(\d+)$/
/** An id holds no spaces. */
export const idOf = (id: string): string => id.trim().replace(/\s+/g, '_')
/** A name of the book as an id, which is none of a place. */
const ownId = (name: string | undefined): string | undefined => idOf(name ?? '').replace(PLACE, 'place-$1') || undefined
const nameOf = (attrs: Record<string, string>): string | undefined => ownId(attrs.id) ?? ownId(attrs.name)
const placesIn = (ids: readonly string[]): number[] => ids.flatMap((id) => PLACE.exec(id)?.[1] ?? []).map(Number)

interface Block {
  tag: string
  /** Left out where it cannot stand; its end tag is then left out as well. */
  isWritten: boolean
  /** The attributes, but for the id. */
  start: string
}
interface Inline {
  tag: string
  start: string
  /** How many blocks were open when it began. */
  depth: number
  /** The same for each time it began again inside of itself. */
  again: number[]
}

class PageWriter {
  readonly pages: Page[] = []
  private html = ''
  private length = 0
  private hasPicture = false
  private heading = ''
  private headingText = ''
  private blocks: Block[] = []
  /** Inline elements that are on. The first `written` of them are open in `html`. */
  private inlines: Inline[] = []
  private written = 0
  /** Something other than a block was written since the last block began or ended. */
  private hasInline = false
  /** Ids for whatever comes next. */
  private ids: string[] = []
  /** Ids that are on this page. */
  private given: string[] = []
  /** An id counts once on a page. */
  private taken = new Set<string>()

  /** `left`: how many characters may still be written. */
  constructor(private left: number) {}

  private add(html: string): void {
    this.html += html
    this.left -= html.length
    if (this.left < 0) throw new SpineError('malformed_container', 'the tags of this Kindle file repeat without end')
  }

  private get block(): string {
    for (let i = this.blocks.length - 1; i >= 0; i--) if (this.blocks[i].isWritten) return this.blocks[i].tag
    return ''
  }

  private unused(id: string | undefined): string | undefined {
    if (id === undefined || this.taken.has(id)) return undefined
    this.taken.add(id)
    return id
  }

  private closeInlines(keep = 0): void {
    for (; this.written > keep; this.written--) this.add(`</${INLINES[this.inlines[this.written - 1].tag]}>`)
  }

  private placeIds(): void {
    for (const id of this.ids.splice(0)) {
      this.add(`<a id="${escapeAttr(id)}"></a>`)
      this.given.push(id)
    }
  }

  /** Get ready for text or a picture. */
  private beginInline(): void {
    for (let child = CHILD[this.block]; child; child = CHILD[this.block]) this.write(child, {})
    this.placeIds()
    for (; this.written < this.inlines.length; this.written++) this.add(this.inlines[this.written].start)
    this.hasInline = true
  }

  private write(tag: string, attrs: Record<string, string>): void {
    const id = this.unused(nameOf(attrs)) ?? this.ids.pop()
    if (id !== undefined) this.given.push(id)
    const style = styleOf(tag, attrs)
    let start = ''
    if (attrs.class) start += ` class="${escapeAttr(attrs.class)}"`
    if (style !== '') start += ` style="${escapeAttr(style)}"`
    if (tag === 'td' || tag === 'th') {
      for (const name of ['colspan', 'rowspan']) if (/^[1-9]\d{0,2}$/.test(attrs[name] ?? '')) start += ` ${name}="${attrs[name]}"`
    }
    this.add(`<${tag === 'center' ? 'div' : tag}${id === undefined ? '' : ` id="${escapeAttr(id)}"`}${start}`)
    if (tag === 'ol' && /^-?\d{1,6}$/.test(attrs.start ?? '')) this.add(` start="${attrs.start}"`)
    if (tag === 'li' && this.isNumbered() && /^\d{1,6}$/.test(attrs.value ?? '')) this.add(` value="${attrs.value}"`)
    this.add('>')
    this.blocks.push({ tag, isWritten: true, start })
    this.hasInline = false
  }

  /** Close the innermost blocks until `count` are left. */
  private closeBlocks(count: number): void {
    if (this.blocks.length <= count) return
    this.closeInlines()
    while (this.blocks.length > count) {
      const { tag, isWritten } = this.blocks.pop()!
      if (!isWritten) continue
      this.add(`</${tag === 'center' ? 'div' : tag}>\n`)
      this.hasInline = false
      if (isHeading(tag)) {
        this.heading ||= this.headingText.replace(/\s+/g, ' ').trim()
        this.headingText = ''
      }
    }
    // what was left open in a paragraph does not go on in the next
    this.inlines = this.inlines.filter(({ depth }) => depth <= this.blocks.length)
    for (const inline of this.inlines) inline.again = inline.again.filter((depth) => depth <= this.blocks.length)
  }

  private indexOf(tags: readonly string[], walls: ReadonlySet<string> = new Set()): number {
    for (let i = this.blocks.length - 1; i >= 0; i--) {
      const { tag, isWritten } = this.blocks[i]
      if (tags.includes(tag)) return i
      if (isWritten && walls.has(tag)) return -1
    }
    return -1
  }

  /** Is the innermost list one with numbers? */
  private isNumbered(): boolean {
    const at = this.indexOf(['ol', 'ul'])
    return at >= 0 && this.blocks[at].tag === 'ol'
  }

  startBlock(tag: string, attrs: Record<string, string>): void {
    let inHeading = this.blocks.findIndex((block) => block.isWritten && isHeading(block.tag))
    if (inHeading >= 0 && (this.headingText.length > LONG_HEADING || this.blocks.length - inHeading > HEADING_BLOCKS)) {
      this.closeBlocks(inHeading)
      inHeading = -1
    }
    if (inHeading >= 0 && !isHeading(tag)) {
      // the lines of a title may be paragraphs of their own
      if (this.headingText.trim() !== '') this.lineBreak()
      this.blocks.push({ tag, isWritten: false, start: '' })
      return
    }
    this.closeInlines()
    this.closeBlocks(MAX_DEPTH - 1)
    for (const open of ['p', 'pre', 'address']) {
      const at = this.indexOf([open], WALLS)
      if (at >= 0) this.closeBlocks(at)
    }
    if (inHeading >= 0) this.closeBlocks(inHeading)
    const parents = PARENTS[tag]
    if (!parents) {
      for (let child = CHILD[this.block]; child; child = CHILD[this.block]) this.write(child, {})
    } else {
      const wall = tag === 'td' || tag === 'th' ? new Set(['table']) : tag === 'tr' || parents[0] === 'table' ? new Set<string>() : WALLS
      const at = this.indexOf(parents, wall)
      if (at >= 0) this.closeBlocks(at + 1)
      else {
        this.startBlock(parents[0], {})
      }
    }
    this.write(tag, attrs)
  }

  endBlock(tag: string): void {
    const isOfTable = tag in PARENTS || tag === 'table'
    const at = this.indexOf([tag], isOfTable ? undefined : WALLS)
    if (at >= 0) this.closeBlocks(at)
  }

  startInline(tag: string, attrs: Record<string, string>): void {
    const place = /^0*(\d{1,10})$/.exec((attrs.filepos ?? '').trim())?.[1]
    // the files a book was made from are gone, and links to them lead nowhere
    const isAlive = isWebHref(attrs.href ?? '') || attrs.href?.startsWith('#')
    const href = tag !== 'a' ? undefined : place !== undefined ? `#place${place}` : isAlive ? attrs.href!.replace(/^#(.*)$/s, (_, name: string) => `#${ownId(decodeFragment(name)) ?? ''}`) : undefined
    if (tag === 'a') {
      if (this.inlines.some((open) => open.tag === 'a')) this.endInline('a')
      const id = this.unused(nameOf(attrs))
      if (id !== undefined) this.ids.push(id)
      if (href === undefined) return
    }
    const style = styleOf(tag, attrs)
    const start =
      `<${INLINES[tag]}` +
      (href === undefined ? '' : ` href="${escapeAttr(href)}"`) +
      (attrs.class ? ` class="${escapeAttr(attrs.class)}"` : '') +
      (style === '' ? '' : ` style="${escapeAttr(style)}"`)
    const depth = this.blocks.length
    const same = tag === 'a' ? undefined : this.inlines.find((inline) => inline.start === `${start}>`)
    if (same) {
      if (same.again.length < MAX_DEPTH) same.again.push(depth)
      return
    }
    if (this.inlines.length >= MAX_INLINES) {
      const oldest = this.inlines.findIndex((inline) => inline.tag !== 'a')
      this.closeInlines(oldest)
      this.inlines.splice(oldest, 1)
    }
    this.inlines.push({ tag, start: `${start}>`, depth, again: [] })
  }

  endInline(tag: string): void {
    let at = this.inlines.length - 1
    while (at >= 0 && this.inlines[at].tag !== tag) at--
    if (at < 0 || this.inlines[at].again.pop() !== undefined) return
    this.closeInlines(at)
    this.inlines.splice(at, 1)
  }

  text(text: string): void {
    const isBlank = !/[^ \t\n\f\r]/.test(text) // a non-breaking space keeps a line open
    if (isBlank && !this.hasInline) return // between blocks
    this.beginInline()
    this.add(escapeText(text))
    this.length += text.trim().length
    if (this.blocks.some((block) => block.isWritten && isHeading(block.tag))) this.titleText(text)
  }

  private titleText(text: string): void {
    if (this.headingText.length < MAX_HEADING) this.headingText += text.slice(0, MAX_HEADING)
  }

  lineBreak(): void {
    this.beginInline()
    this.add('<br/>')
    if (this.headingText !== '') this.titleText(' ')
  }

  rule(): void {
    if (this.blocks.some((block) => block.isWritten && isHeading(block.tag))) return this.lineBreak()
    this.closeInlines()
    const at = this.indexOf(['p'], WALLS)
    if (at >= 0) this.closeBlocks(at)
    for (let child = CHILD[this.block]; child; child = CHILD[this.block]) this.write(child, {})
    this.add('<hr/>\n')
  }

  picture(src: string, attrs: Record<string, string>): void {
    this.beginInline()
    this.add(`<img src="${escapeAttr(src)}" alt="${escapeAttr(attrs.alt ?? '')}"`)
    for (const name of ['width', 'height']) if (/^\d{1,5}$/.test(attrs[name] ?? '')) this.add(` ${name}="${attrs[name]}"`)
    this.add('/>')
    this.hasPicture = true
  }

  target(place: number): void {
    this.ids.push(`place${place}`)
  }

  /** What holds both pages is closed on this one and opened on the next. */
  breakPage(): void {
    const open = this.blocks.filter(({ tag }) => tag !== 'p' && !isHeading(tag))
    const inlines = this.inlines
    this.closeBlocks(0)
    this.closeInlines()
    if (this.length === 0 && !this.hasPicture) {
      // a page without content is left out, and its ids go on to the next
      for (const id of this.given.splice(0)) this.ids.push(id)
    } else {
      // a target just above a break means the page below
      const next = this.ids.filter((id) => PLACE.test(id))
      this.ids = this.ids.filter((id) => !PLACE.test(id))
      this.placeIds()
      this.pages.push({ html: this.html, length: this.length, targets: placesIn(this.given), names: this.given.filter((id) => !PLACE.test(id)), heading: this.heading })
      this.ids = next
      this.given = []
      this.taken = new Set()
    }
    ;[this.html, this.length, this.hasPicture, this.heading, this.headingText, this.hasInline] = ['', 0, false, '', '', false]
    for (const block of open) {
      if (block.isWritten) this.add(`<${block.tag === 'center' ? 'div' : block.tag}${block.start}>`)
      this.blocks.push(block)
    }
    this.inlines = inlines.filter(({ depth }) => depth <= this.blocks.length)
  }

  /** Ids that no text follows belong to the last page. */
  finish(): Page[] {
    this.breakPage()
    const last = this.pages[this.pages.length - 1]
    if (last) {
      const names = new Set(last.names)
      const rest = this.ids.filter((id) => !names.has(id))
      last.html += rest.map((id) => `<a id="${escapeAttr(id)}"></a>`).join('')
      last.targets = last.targets.concat(placesIn(rest))
      last.names = last.names.concat(rest.filter((id) => !PLACE.test(id)))
    }
    return this.pages
  }
}

/** `imageOf` gives the path of a picture by its number, if there is one. */
export function splitPages(source: string, imageOf: (index: number) => string | undefined): Page[] {
  const writer = new PageWriter(maxLength(source))
  let skipping = 0
  walkHtml(source, {
    onStart(tag, attrs) {
      if (OTHER_BLOCKS.has(tag)) tag = 'div'
      if (SKIPPED.has(tag)) skipping++
      else if (tag === 'body') skipping = 0 // whatever was left open above it
      if (skipping > 0) return
      if (tag === 'a' && /^\d+$/.test(attrs['data-place'] ?? '')) writer.target(Number(attrs['data-place']))
      else if (tag === 'mbp:pagebreak') writer.breakPage()
      else if (tag === 'br') writer.lineBreak()
      else if (tag === 'hr') writer.rule()
      else if (tag === 'img') {
        const index = Number(attrs.recindex ?? attrs.hirecindex ?? attrs.lowrecindex ?? NaN)
        const src = Number.isNaN(index) ? undefined : imageOf(index)
        if (src !== undefined) writer.picture(src, attrs)
        else if (attrs.alt) writer.text(` ${attrs.alt} `)
      } else if (BLOCKS.has(tag)) writer.startBlock(tag, attrs)
      else if (Object.hasOwn(INLINES, tag)) writer.startInline(tag, attrs)
    },
    onEnd(tag) {
      if (OTHER_BLOCKS.has(tag)) tag = 'div'
      if (SKIPPED.has(tag)) skipping = Math.max(0, skipping - 1)
      else if (skipping > 0) return
      else if (BLOCKS.has(tag)) writer.endBlock(tag)
      else if (Object.hasOwn(INLINES, tag)) writer.endInline(tag)
    },
    onText(raw) {
      if (skipping === 0) writer.text(raw)
    },
  })
  return writer.finish()
}
