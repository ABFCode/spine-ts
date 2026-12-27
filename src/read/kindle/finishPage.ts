// The pages of the newer format are XHTML, but of a time and tool of their own.
// This writes one again, tag by tag, as an EPUB page has to be.
import { tokenize } from '../../tokenizer'
import { escapeAttr, escapeText, XML_ATTRIBUTE } from '../../write/escape'
import { CENTERED, fontSize, idOf, isWebHref, withoutEnd } from './pages'

/** What a link to a flow or picture that is not there becomes. */
export const MISSING = '../missing'

/** Marks that a word processor left in the text. */
const OFFICE = /^(?:st1|[ovw])(?::|u0003a)/
const EMPTY = new Set(['link', 'meta', 'img', 'br', 'hr'])
const isPicture = (href = ''): boolean => /^(?:\.\.\/images\/(?:\d{5}|drawing\d+)\.(?:jpg|png|gif|bmp|webp|svg)$|https?:|data:)/i.test(href)
/** The files a book was made from are gone, and links to them lead nowhere. */
const isAlive = (href: string): boolean => href.startsWith('#') || /^part\d+\.xhtml(?:#|$)/.test(href) || isWebHref(href)

/** What HTML and EPUB know; tools left others, such as `cid`. */
const ATTRIBUTES = new Set(
  ('id class style title lang dir hidden tabindex role translate about property typeof resource content datatype rel prefix name value type href src alt width height ' +
    'charset media colspan rowspan headers scope abbr span start reversed cite datetime label border controls preload poster loop autoplay muted kind srclang ' +
    'srcset sizes usemap ismap shape coords target download hreflang http-equiv high low max min optimum open for').split(' '),
)
const isKnown = (name: string): boolean => ATTRIBUTES.has(name) || /^(?:aria-|data-|xmlns|xml:|epub:)/.test(name)
/** What has attributes of its own; the name may have a prefix. */
const DRAWN = /^(?:[^:]+:)?(?:svg|math)$/
/** Lines of text with their marks, in which no block may stand, and what holds both. */
const HOLDS_BLOCKS = new Set(['body', 'div', 'blockquote', 'section', 'article', 'aside', 'header', 'footer', 'nav', 'main', 'figure', 'figcaption', 'li', 'dd', 'td', 'th'])
const BLOCKS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'pre', 'ul', 'ol', 'dl', 'table', ...HOLDS_BLOCKS])

/** Attributes that HTML no longer has: as CSS where they show, and gone where not. */
function modernize(tag: string, attrs: Record<string, string>): void {
  const css: string[] = []
  const take = (name: string): string | undefined => {
    const value = attrs[name]?.trim().toLowerCase()
    delete attrs[name]
    return value
  }
  if (attrs.align !== undefined) {
    const align = take('align')!
    if (tag === 'img' || tag === 'table') {
      if (/^(?:left|right)$/.test(align)) css.push(`float: ${align}`)
      else if (tag === 'table' && align === 'center') css.push(CENTERED)
      else if (tag === 'img' && /^(?:top|middle|bottom)$/.test(align)) css.push(`vertical-align: ${align}`)
    } else if (/^(?:left|right|center|justify)$/.test(align)) css.push(`text-align: ${align}`)
  }
  if (attrs.valign !== undefined) {
    const align = take('valign')!
    if (/^(?:top|middle|bottom|baseline)$/.test(align)) css.push(`vertical-align: ${align}`)
  }
  if (attrs.clear !== undefined) {
    const clear = take('clear')!
    if (/^(?:left|right|both|all)$/.test(clear)) css.push(`clear: ${clear === 'all' ? 'both' : clear}`)
  }
  for (const name of ['width', 'height']) {
    if (attrs[name] === undefined || !/^(?:img|p|div|h[1-6]|table|t[drh]|col|hr)$/.test(tag) || (tag === 'img' && /^\d+$/.test(attrs[name]))) continue
    const [, number, unit = 'px'] = /^(\d+(?:\.\d+)?)(px|em|ex|pt|%)?$/.exec(take(name)!) ?? []
    if (number !== undefined) css.push(`${name}: ${number}${unit}`)
  }
  if (tag === 'table' && attrs.border !== undefined && !/^1?$/.test(attrs.border)) {
    if (/^[1-9]/.test(attrs.border)) attrs.border = '1'
    else delete attrs.border
  }
  if (tag === 'img' && attrs.border !== undefined && attrs.border !== '0') {
    const border = take('border')!
    if (/^\d{1,2}$/.test(border)) css.push(`border: ${border}px solid`)
  }
  if (tag === 'table' && take('cellspacing') === '0') css.push('border-spacing: 0')
  const color = (name: string, property: string) => {
    const value = attrs[name] === undefined ? undefined : take(name)
    if (value !== undefined && /^(?:#[\da-f]{3}|#[\da-f]{6}|[a-z]{3,20})$/.test(value)) css.push(`${property}: ${value}`)
  }
  if (/^(?:table|tr|t[dh])$/.test(tag)) color('bgcolor', 'background-color')
  if (/^t[dh]$/.test(tag) && take('nowrap') !== undefined) css.push('white-space: nowrap')
  if (tag === 'font') {
    color('color', 'color')
    const size = fontSize(take('size'))
    if (size) css.push(`font-size: ${size}`)
    const face = attrs.face?.replace(/[^\p{L}\p{N} ,'-]/gu, '').trim()
    if (face) css.push(`font-family: ${face}`)
  }
  if (tag === 'body') for (const name of ['link', 'vlink', 'alink', 'text', 'bgcolor', 'background']) delete attrs[name]
  if (tag === 'meta') delete attrs.scheme
  if (attrs.value !== undefined && !/^(?:li|input|button|option|param|data|meter|progress)$/.test(tag)) delete attrs.value
  if (css.length > 0) attrs.style = [...css, withoutEnd(attrs.style ?? '')].filter(Boolean).join('; ') // its own counts more
}

/** What stands in the head, before anything is shown. */
const HEAD = new Set(['title', 'meta', 'link', 'style', 'base'])

/** Damaged files may lack any of root, head, and body, or have them twice. */
export function finishPage(source: string, title: string, size?: { width: number; height: number }): string {
  const out: string[] = []
  /** The elements that are open, and where in `out` each begins. */
  const open: { tag: string; name: string; at: number; isFixed?: boolean }[] = []
  /** How many of each tag are open: most end tags and items need no search. */
  const counts = new Map<string, number>()
  /** The lists that are open, innermost last. */
  const lists: string[] = []
  let drawings = 0 // that are open
  let isInside = false // of the root
  let above = '' // the words before it
  let head: 'none' | 'open' | 'done' = 'none'
  let hasBody = false
  let isSecondHead = false
  let isScript = false // which no Kindle runs
  let isStyle = false
  let hasCharset = false
  let hasViewport = false
  let hasPrefixes = false
  let documentTitle: string | undefined // while it is read
  let ownTitle = ''
  let droppedDrawings = 0
  const ids = new Set<string>()

  const write = (name: string, attrs: Record<string, string>, isEmpty: boolean) => {
    let start = `<${name}`
    for (const [key, value] of Object.entries(attrs)) if (XML_ATTRIBUTE.test(key)) start += ` ${key}="${escapeAttr(value)}"`
    out.push(start + (isEmpty ? '/>' : '>'))
  }
  const begin = (attrs: Record<string, string> = {}) => {
    isInside = true
    hasPrefixes = attrs['epub:prefix'] !== undefined
    write('html', { xmlns: 'http://www.w3.org/1999/xhtml', ...(source.includes('epub:') ? { 'xmlns:epub': 'http://www.idpf.org/2007/ops' } : {}), ...attrs }, false)
  }
  const openHead = () => {
    out.push('<head>')
    head = 'open'
  }
  const endHead = () => {
    out.push(`<title>${escapeText(ownTitle.trim() || title)}</title>`)
    if (size && !hasViewport) write('meta', { name: 'viewport', content: `width=${size.width}, height=${size.height}` }, true)
    out.push('</head>')
    head = 'done'
  }
  const openBody = (attrs: Record<string, string> = {}) => {
    if (hasBody) return
    if (head === 'none') openHead()
    if (head === 'open') endHead()
    write('body', attrs, false)
    hasBody = true
    if (above.trim() !== '') out.push(`<p>${escapeText(above.trim())}</p>`)
  }
  /** What is left of an element that is not written: links lead to it. */
  const anchor = ({ id }: Record<string, string>) => {
    if (id !== undefined) write('a', { id }, false)
    if (id !== undefined) out.push('</a>')
  }
  const lastOpen = (...tags: string[]): number => {
    if (!tags.some((tag) => counts.get(tag))) return -1
    let at = open.length - 1
    while (at >= 0 && !tags.includes(open[at].tag)) at--
    return at
  }
  /** A block in a `<span>` that could be a `<div>` makes it one: it looks the same. */
  const makeRoom = () => {
    let from = open.length
    while (from > 0 && !open[from - 1].isFixed && open[from - 1].name.toLowerCase() === 'span') from--
    if (from > 0 && (open[from - 1].isFixed || !HOLDS_BLOCKS.has(open[from - 1].name.toLowerCase()))) {
      for (let at = from; at < open.length; at++) open[at].isFixed = true // looked at once
      return
    }
    for (const element of open.slice(from)) {
      out[element.at] = out[element.at].replace(/^<span/i, '<div')
      element.name = 'div'
    }
  }

  if (!/<html[\s>]/i.test(source)) begin()
  tokenize(
    source,
    {
      startTag(name, attrs, isClosed) {
        const tag = name.toLowerCase()
        if (tag === 'html') {
          if (!isInside) begin(attrs)
          return
        }
        if (!isInside || isScript) return
        if (tag === 'script') {
          isScript = !isClosed
          return
        }
        if (tag === 'head') {
          if (head !== 'none' || hasBody) isSecondHead = !isClosed
          else {
            openHead()
            if (isClosed) endHead()
          }
          return
        }
        if (isSecondHead || (tag === 'body' && hasBody)) return
        if (tag === 'title' && !hasBody) {
          if (!isClosed) documentTitle = ''
          return
        }
        if (!hasBody && HEAD.has(tag)) {
          if (head === 'done') return
          if (head === 'none') openHead()
        } else if (tag !== 'body') openBody()

        for (const key of Object.keys(attrs)) {
          if (key === 'aid' || /^data-amzn|u0003a|^on[a-z]+$/i.test(key) || /^\s*(?:javascript|vbscript):/i.test(attrs[key]) || attrs[key] === MISSING) delete attrs[key]
        }
        if (attrs.id !== undefined) {
          attrs.id = idOf(attrs.id)
          if (attrs.id === '' || ids.has(attrs.id)) delete attrs.id
          else ids.add(attrs.id)
        }
        if (OFFICE.test(tag)) return anchor(attrs)
        if (attrs['epub:type'] !== undefined && !hasPrefixes) {
          const types = attrs['epub:type'].split(/\s+/).filter((type) => type !== '' && !type.includes(':'))
          if (types.length > 0) attrs['epub:type'] = types.join(' ')
          else delete attrs['epub:type']
        }

        modernize(tag, attrs)
        if (drawings === 0 && !DRAWN.test(tag)) for (const key of Object.keys(attrs)) if (!isKnown(key.toLowerCase())) delete attrs[key]

        if (tag === 'body') return openBody(attrs)
        if (tag === 'a' && attrs.href !== undefined && !isAlive(attrs.href)) delete attrs.href
        else if (tag === 'link' && !/^(?:\.\.\/styles\/style\d+\.css$|https?:)/i.test(attrs.href ?? '')) return
        else if (tag === 'img' && !isPicture(attrs.src)) {
          anchor(attrs)
          out.push(escapeText(` ${attrs.alt ?? ''} `))
          return
        } else if (tag === 'image' && !isPicture(attrs['xlink:href'] ?? attrs.href)) {
          if (!isClosed) droppedDrawings++
          return
        } else if (tag === 'meta') {
          const kind = attrs['http-equiv']?.toLowerCase()
          if (attrs.charset !== undefined || kind === 'content-type') {
            if (hasCharset) return
            hasCharset = true
            attrs = { charset: 'utf-8' }
          } else if (kind !== undefined && kind !== 'default-style') return // no longer in HTML, or leads away
          if (attrs.charset === undefined && (attrs.content === undefined || (attrs.name ?? attrs.property ?? attrs['http-equiv']) === undefined)) return
          if (attrs.name?.toLowerCase() === 'viewport') hasViewport = true
        }
        isStyle = tag === 'style' && !isClosed
        const isEmpty = isClosed || EMPTY.has(tag)
        if (tag === 'font') name = 'span'
        if (DRAWN.test(tag)) drawings += isEmpty ? 0 : 1
        else if (drawings === 0) {
          if (tag === 'li' && attrs.value !== undefined && lists[lists.length - 1] !== 'ol') delete attrs.value
          if (BLOCKS.has(tag)) makeRoom()
        }
        if (!isEmpty) {
          open.push({ tag, name, at: out.length })
          counts.set(tag, (counts.get(tag) ?? 0) + 1)
          if (tag === 'ul' || tag === 'ol') lists.push(tag)
        }
        write(name, attrs, isEmpty)
      },
      endTag(name) {
        const tag = name.toLowerCase()
        if (tag === 'script') isScript = false
        if (!isInside || isScript || /^(?:script|html|body)$/.test(tag) || EMPTY.has(tag) || OFFICE.test(tag)) return
        if (tag === 'head') {
          if (isSecondHead) isSecondHead = false
          else if (head === 'open') endHead()
        } else if (isSecondHead) return
        else if (tag === 'title' && !hasBody) {
          ownTitle ||= documentTitle ?? ''
          documentTitle = undefined
        } else if (tag === 'image' && droppedDrawings > 0) droppedDrawings--
        else if (hasBody || isStyle) {
          if (DRAWN.test(tag) && drawings > 0) drawings--
          const at = lastOpen(tag)
          out.push(`</${open[at]?.name ?? name}>`)
          if (at >= 0) {
            for (const element of open.splice(at)) {
              counts.set(element.tag, counts.get(element.tag)! - 1)
              if (element.tag === 'ul' || element.tag === 'ol') lists.pop()
            }
          }
        }
        if (tag === 'style') isStyle = false
      },
      text(text) {
        if (documentTitle !== undefined) documentTitle += text
        else if (!isInside) above += text
        else if (isScript || isSecondHead) return
        else {
          if (!isStyle && !hasBody && text.trim() !== '') openBody()
          if (hasBody || head === 'open') out.push(escapeText(text))
        }
      },
    },
    { xml: true },
  )
  if (!isInside) begin()
  openBody()
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n${out.join('')}</body></html>`
}
