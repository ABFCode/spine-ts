// The pages of the newer format are XHTML, but of a time and tool of their own.
// This writes one again, tag by tag, as an EPUB page has to be.
import { tokenize } from '../../tokenizer'
import { escapeAttr, escapeText, XML_ATTRIBUTE } from '../../write/escape'
import { isWebHref, withoutEnd } from './pages'

/** What a link to a flow or picture that is not there becomes. */
export const MISSING = '../missing'

/** An id holds no spaces. */
export const idOf = (id: string): string => id.trim().replace(/\s+/g, '_')

/** Marks that a word processor left in the text. */
const OFFICE = /^(?:st1|[ovw])(?::|u0003a)/
const EMPTY = new Set(['link', 'meta', 'img', 'br', 'hr'])
const isPicture = (href = ''): boolean => /^(?:\.\.\/images\/(?:\d{5}|drawing\d+)\.(?:jpg|png|gif|bmp|webp|svg)$|https?:|data:)/i.test(href)
/** The files a book was made from are gone, and links to them lead nowhere. */
const isAlive = (href: string): boolean => href.startsWith('#') || /^part\d+\.xhtml(?:#|$)/.test(href) || isWebHref(href)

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
  if (tag === 'body') for (const name of ['link', 'vlink', 'alink', 'text', 'bgcolor', 'background']) delete attrs[name]
  if (tag === 'meta') delete attrs.scheme
  if (attrs.value !== undefined && !/^(?:li|input|button|option|param|data|meter|progress)$/.test(tag)) delete attrs.value
  if (css.length > 0) attrs.style = [withoutEnd(attrs.style ?? ''), ...css].filter(Boolean).join('; ')
}

export function finishPage(source: string, title: string, size?: { width: number; height: number }): string {
  let out = ''
  let isInside = false // of the root: what stands above it is written anew
  let above = '' // but for words, which a damaged file may have there
  let scripts = 0 // which no Kindle runs
  let hasHead = false
  let hasCharset = false
  let hasViewport = false
  let hasPrefixes = false
  let documentTitle: string | undefined // while it is read
  let ownTitle = ''
  let droppedDrawings = 0
  let bodies = 0
  const ids = new Set<string>()

  const write = (name: string, attrs: Record<string, string>, isEmpty: boolean) => {
    out += `<${name}`
    for (const [key, value] of Object.entries(attrs)) if (XML_ATTRIBUTE.test(key)) out += ` ${key}="${escapeAttr(value)}"`
    out += isEmpty ? '/>' : '>'
  }
  const endHead = () => {
    out += `<title>${escapeText(ownTitle.trim() || title)}</title>`
    if (size && !hasViewport) write('meta', { name: 'viewport', content: `width=${size.width}, height=${size.height}` }, true)
    out += '</head>'
    hasHead = true
  }

  tokenize(
    source,
    {
      startTag(name, attrs, isClosed) {
        const tag = name.toLowerCase()
        if (tag === 'html') {
          isInside = true
          hasPrefixes = attrs['epub:prefix'] !== undefined
          write(name, { xmlns: 'http://www.w3.org/1999/xhtml', ...(source.includes('epub:') ? { 'xmlns:epub': 'http://www.idpf.org/2007/ops' } : {}), ...attrs }, isClosed)
          return
        }
        if (tag === 'title' && !hasHead) {
          if (!isClosed) documentTitle = ''
          return
        }
        if (tag === 'head' && isClosed) {
          out += '<head>'
          return endHead()
        }
        if (tag === 'script' && !isClosed) scripts++
        if (tag === 'script' || scripts > 0 || OFFICE.test(tag) || (tag === 'body' && !isClosed && bodies++ > 0)) return
        if (tag === 'body' && !hasHead) {
          out += '<head>'
          endHead()
        }

        for (const key of Object.keys(attrs)) {
          if (key === 'aid' || /^data-amzn|u0003a|^on[a-z]+$/i.test(key) || (attrs[key] === MISSING && tag !== 'img')) delete attrs[key]
        }
        if (attrs.id !== undefined) {
          attrs.id = idOf(attrs.id)
          if (attrs.id === '' || ids.has(attrs.id)) delete attrs.id
          else ids.add(attrs.id)
        }
        if (attrs['epub:type'] !== undefined && !hasPrefixes) {
          const types = attrs['epub:type'].split(/\s+/).filter((type) => type !== '' && !type.includes(':'))
          if (types.length > 0) attrs['epub:type'] = types.join(' ')
          else delete attrs['epub:type']
        }

        modernize(tag, attrs)

        if (tag === 'a' && attrs.href !== undefined && !isAlive(attrs.href)) delete attrs.href
        else if (tag === 'link' && !/^(?:\.\.\/styles\/style\d+\.css$|https?:)/i.test(attrs.href ?? '')) return
        else if (tag === 'img' && !isPicture(attrs.src)) {
          out += escapeText(` ${attrs.alt ?? ''} `)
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
          } else if (kind !== undefined && !/^(?:default-style|refresh|x-ua-compatible|content-security-policy)$/.test(kind)) return // no longer in HTML
          if (attrs.content === undefined && attrs.charset === undefined) return
          if (attrs.name?.toLowerCase() === 'viewport') hasViewport = true
        }
        write(name, attrs, isClosed || EMPTY.has(tag))
        if (tag === 'body' && above.trim() !== '') out += `<p>${escapeText(above.trim())}</p>`
      },
      endTag(name) {
        const tag = name.toLowerCase()
        if (tag === 'script') scripts = Math.max(0, scripts - 1)
        if (tag === 'script' || scripts > 0 || EMPTY.has(tag) || OFFICE.test(tag) || (tag === 'body' && --bodies > 0)) return
        if (tag === 'title' && documentTitle !== undefined) {
          ownTitle ||= documentTitle
          documentTitle = undefined
        } else if (tag === 'head') endHead()
        else if (tag === 'image' && droppedDrawings > 0) droppedDrawings--
        else if (!(tag === 'title' && !hasHead)) out += `</${name}>`
      },
      text(text) {
        if (documentTitle !== undefined) documentTitle += text
        else if (scripts > 0) return
        else if (isInside) out += escapeText(text)
        else above += text
      },
    },
    { xml: true },
  )
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n${out}`
}
