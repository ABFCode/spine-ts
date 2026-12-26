// A broken page, written again tag by tag so that it is XML. Nothing is lost: not
// the formulas, drawings, classes, or scripts that blocks cannot hold. It closes what
// was left open, drops end tags without a start, and escapes what has to be.
import { resolveSubset } from '../doctype'
import { escapeWords } from '../strayTags'
import { tokenize, VOID_ELEMENTS } from '../tokenizer'
import { parseXhtmlBlocks } from '../xhtml'
import { cssOf, extractDocumentMetadata, type DocumentMetadata } from './documentMetadata'
import { escapeAttr, escapeText, stripIllegalXml } from './escape'
import { isWellFormed } from './wellFormed'

/** Of these, one that starts ends the one before it, unless it is in a list or table
 *  of its own. */
const SIBLINGS: Record<string, { ends: readonly string[]; within: readonly string[] }> = {
  p: { ends: ['p'], within: ['table', 'td', 'th', 'caption', 'li', 'dd', 'dt', 'blockquote', 'div', 'aside', 'section', 'figure', 'figcaption', 'object', 'button'] },
  li: { ends: ['li'], within: ['ul', 'ol', 'menu', 'table'] },
  dt: { ends: ['dt', 'dd'], within: ['dl', 'table'] },
  dd: { ends: ['dt', 'dd'], within: ['dl', 'table'] },
  tr: { ends: ['tr'], within: ['table'] },
  td: { ends: ['td', 'th'], within: ['tr', 'table'] },
  th: { ends: ['td', 'th'], within: ['tr', 'table'] },
  option: { ends: ['option'], within: ['select'] },
}
/** These go on after the element around them ends, as in `<b><i>a</b>b</i>`. */
const FORMATS = new Set('a b big code del em font i ins kbd s small span strike strong sub sup tt u'.split(' '))
/** An end tag in a cell does not reach outside of it. */
const CELLS = new Set(['td', 'th', 'caption'])
const TABLE_PARTS = new Set(['table', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th', 'caption'])
/** In HTML a paragraph ends where one of these starts. */
const BLOCKS = new Set(
  'address article aside blockquote center details dir div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr main menu nav ol pre section table ul'.split(' '),
)
const RAW = new Set(['script', 'style'])
const NAMESPACES: Record<string, string> = { epub: 'http://www.idpf.org/2007/ops', xlink: 'http://www.w3.org/1999/xlink' }
const NAME = /^[A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?$/
/** No real page is deeper. */
const MAX_DEPTH = 1000
const XHTML11 = '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">'

interface Open {
  /** As written. */
  name: string
  tag: string
  attrs: string
}

/** The page as XML, or undefined for one that this cannot put right. `isHtml`: blocks
 *  end a paragraph. */
export function write(source: string, isEpub2: boolean, isHtml: boolean): string | undefined {
  let body = ''
  const open: Open[] = []
  /** Formats that ended with the element around them, and go on where text follows. */
  let cut: Open[] = []
  const prefixes = new Set<string>()
  const used = new Set<string>()
  /** `html`, `head`, and `body` come once, in this order. */
  let part: 'none' | 'html' | 'head' | 'neck' | 'body' = 'none'
  let rootAttrs = ''
  let hasTitle = false
  let isPossible = true
  let foreign = 0 // depth in drawings and formulas, whose names have capital letters
  const limit = source.length * 4 + 10_000

  const add = (text: string) => {
    body += text
    if (body.length > limit) isPossible = false
  }
  const pop = () => {
    const { name, tag } = open.pop()!
    if (tag === 'svg' || tag === 'math') foreign--
    add(`</${name}>`)
  }
  /** Close all elements from this place on; only the first of them has ended. */
  const closeAt = (at: number) => {
    cut = [...open.slice(at + 1).filter(({ tag }) => foreign === 0 && FORMATS.has(tag)), ...cut].slice(0, 20)
    while (open.length > at) pop()
  }
  const goOn = () => {
    for (const { name, tag, attrs } of cut.splice(0)) {
      const kept = attrs.replace(/ id="[^"]*"/, '')
      add(`<${name}${kept}>`)
      open.push({ name, tag, attrs: kept })
    }
  }
  const endHead = () => {
    if (part !== 'head') return
    while (open.length > 0) pop()
    add(`${hasTitle ? '' : '<title></title>'}</head>`)
    part = 'neck'
  }
  /** The innermost of these that is open, -1 if one of `walls` is in between. */
  const find = (tags: readonly string[], isWall: (tag: string) => boolean): number => {
    for (let i = open.length - 1; i >= 0; i--) {
      if (tags.includes(open[i].tag)) return i
      if (isWall(open[i].tag)) return -1
    }
    return -1
  }
  const attributes = (attrs: Record<string, string>): string => {
    const names = new Set<string>()
    let out = ''
    for (const [written, value] of Object.entries(attrs)) {
      const name = foreign > 0 ? written : written.toLowerCase()
      const prefix = name.includes(':') ? name.slice(0, name.indexOf(':')) : ''
      if (!NAME.test(name) || names.has(name)) continue
      if (prefix === 'xmlns') prefixes.add(name.slice(6))
      else if (prefix !== '' && prefix !== 'xml' && !prefixes.has(prefix)) {
        if (!Object.hasOwn(NAMESPACES, prefix)) continue
        used.add(prefix)
      }
      names.add(name)
      out += ` ${name}="${escapeAttr(value)}"`
    }
    return out
  }

  tokenize(
    escapeWords(resolveSubset(source)),
    {
      startTag(name, attrs, isClosed) {
        if (!isPossible) return
        let tag = name.toLowerCase()
        if (tag === 'html' || tag === 'head' || tag === 'body') {
          if (tag === 'body') endHead()
          const before = { html: 'none', head: 'html', body: 'neck' }[tag]
          if (part !== before || isClosed) isPossible = false
          part = tag
          if (tag === 'html') rootAttrs = attributes(attrs)
          else add(`<${tag}${attributes(attrs)}>`)
          return
        }
        if (part !== 'head' && part !== 'body') {
          isPossible = false
          return
        }
        if (!NAME.test(name)) return
        if (tag.includes(':') && !prefixes.has(name.slice(0, name.indexOf(':')))) return
        if (part === 'head' && tag === 'title') hasTitle = true
        const isForeign = foreign > 0
        if (tag === 'svg' || tag === 'math') name = tag
        else if (isForeign) tag = name
        else name = tag

        const siblings = foreign > 0 ? undefined : SIBLINGS[tag]
        if (siblings) {
          const at = find(siblings.ends, (wall) => siblings.within.includes(wall))
          if (at >= 0) closeAt(at)
        } else if (isHtml && foreign === 0 && BLOCKS.has(tag)) {
          const at = find(['p'], (wall) => SIBLINGS.p.within.includes(wall))
          if (at >= 0) closeAt(at)
        }
        if (cut.length > 0 && foreign === 0 && (tag === 'img' || tag === 'svg' || tag === 'math')) goOn()
        if (tag === 'svg' || tag === 'math') foreign++
        const written = attributes(attrs)
        if (!isForeign && VOID_ELEMENTS.has(tag)) add(`<${name}${written}/>`)
        else if (isClosed) {
          add(foreign > 0 ? `<${name}${written}/>` : `<${name}${written}></${name}>`)
          if (tag === 'svg' || tag === 'math') foreign--
        } else {
          add(`<${name}${written}>`)
          open.push({ name, tag, attrs: written })
          if (open.length > MAX_DEPTH) isPossible = false
        }
      },
      endTag(name) {
        if (!isPossible) return
        const tag = foreign > 0 && !/^(?:svg|math)$/i.test(name) ? name : name.toLowerCase()
        if (tag === 'head') return endHead()
        if (tag === 'body' || tag === 'html') return // what follows belongs to the page as well
        const at = find([tag], (wall) => CELLS.has(wall) && !TABLE_PARTS.has(tag))
        if (at >= 0) closeAt(at)
        else {
          const last = cut.map((format) => format.tag).lastIndexOf(tag)
          if (last >= 0) cut.splice(last, 1)
        }
      },
      text(text) {
        if (!isPossible) return
        if (cut.length > 0 && text.trim() !== '') goOn()
        const parent = open[open.length - 1]
        if (parent && RAW.has(parent.tag)) add(escapeText(cssOf(text)))
        else if (part === 'body' || open.length > 0 || text.trim() === '') add(part === 'none' || part === 'html' ? '' : escapeText(text))
        else isPossible = false
      },
      comment(text) {
        if (part !== 'none' && !text.startsWith('?') && !text.includes('--') && !text.endsWith('-')) add(`<!--${text}-->`)
      },
    },
    { cdata: true, keepCase: true },
  )
  if (!isPossible || (part as string) !== 'body') return undefined
  while (open.length > 0) pop()
  let root = rootAttrs
  if (!/ xmlns="/.test(root)) root = ` xmlns="http://www.w3.org/1999/xhtml"${root}`
  for (const prefix of used) if (!root.includes(` xmlns:${prefix}="`)) root += ` xmlns:${prefix}="${NAMESPACES[prefix]}"`
  return `<?xml version="1.0" encoding="utf-8"?>\n${isEpub2 ? XHTML11 : '<!DOCTYPE html>'}\n<html${root}>${body}</body></html>`
}

/** The page as well-formed XHTML, or undefined if it would not say exactly the same. */
export function repairDocument(source: string, href: string, isEpub2: boolean): string | undefined {
  source = stripIllegalXml(source)
  const says = (text: string): string => {
    const { legacyXhtml, inlineStyles, unmodeledFeatures, ...rest }: DocumentMetadata = extractDocumentMetadata(text, href)
    const features = unmodeledFeatures.filter((name) => !name.includes(':')) // others are words in brackets
    const all = [parseXhtmlBlocks(text, { baseHref: href, blockAttributes: true }), rest, features, inlineStyles.map(({ css }) => css.trim())]
    // `&#11;` stands for a character that XML does not have
    return JSON.stringify(all, (_, value: unknown) => (typeof value === 'string' ? stripIllegalXml(value) : value))
  }
  const said = says(source)
  return [false, true].map((isHtml) => write(source, isEpub2, isHtml)).find((page) => page !== undefined && isWellFormed(page, false) && says(page) === said)
}
