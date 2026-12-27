// A broken page, written again tag by tag so that it is XML. It keeps the formulas,
// drawings, classes, and scripts that blocks cannot hold, closes what was left open much
// as HTML does, drops end tags without a start, and escapes what has to be. What it does
// not understand it leaves to be rebuilt from blocks.
import { resolveSubset } from '../doctype'
import { escapeWords } from '../strayTags'
import { tokenize, VOID_ELEMENTS } from '../tokenizer'
import { parseXhtmlBlocks } from '../xhtml'
import { cssOf, extractDocumentMetadata, type DocumentMetadata } from './documentMetadata'
import { escapeAttr, escapeCss, escapeText, stripIllegalXml } from './escape'
import { isWellFormed } from './wellFormed'

/** Of these, one that starts ends the one before it, unless it is in a list or table
 *  of its own. */
const inTable = (...ends: string[]) => ({ ends: [...ends, 'colgroup', 'caption'], within: ['table'] })
const inRuby = (...ends: string[]) => ({ ends, within: ['ruby'] })
const SIBLINGS = new Map<string, { ends: readonly string[]; within: readonly string[] }>(Object.entries({
  p: { ends: ['p'], within: ['table', 'td', 'th', 'caption', 'li', 'dd', 'dt', 'blockquote', 'div', 'aside', 'section', 'figure', 'figcaption', 'object', 'button'] },
  li: { ends: ['li'], within: ['ul', 'ol', 'menu', 'table'] },
  dt: { ends: ['dt', 'dd'], within: ['dl', 'table'] },
  dd: { ends: ['dt', 'dd'], within: ['dl', 'table'] },
  tr: inTable('tr'),
  thead: inTable('thead', 'tbody', 'tfoot'),
  tbody: inTable('thead', 'tbody', 'tfoot'),
  tfoot: inTable('thead', 'tbody', 'tfoot'),
  colgroup: inTable(),
  caption: inTable(),
  rb: inRuby('rb', 'rt', 'rp', 'rtc'),
  rt: inRuby('rb', 'rt', 'rp'),
  rp: inRuby('rb', 'rt', 'rp'),
  rtc: inRuby('rb', 'rt', 'rp', 'rtc'),
  td: { ends: ['td', 'th'], within: ['tr', 'table'] },
  th: { ends: ['td', 'th'], within: ['tr', 'table'] },
  option: { ends: ['option'], within: ['select'] },
}))
/** Around the `<p>` that is open. */
const P_WALLS = SIBLINGS.get('p')!.within
/** What holds HTML inside a drawing or formula. */
const holdsHtml = (tag: string, attrs: Record<string, string>): boolean =>
  tag === 'foreignobject' || tag === 'desc' || tag === 'title' || (tag === 'annotation-xml' && /^(?:text\/html|application\/xhtml\+xml)$/i.test(attrs.encoding ?? ''))
/** Where one of these starts, HTML takes a drawing or formula for ended. */
const NOT_DRAWN = new Set(
  'b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu nobr ol p pre ruby s small span strong strike sub sup table tt u ul var'.split(' '),
)
/** In HTML these go on after the element around them ends, as in `<b><i>a</b>b</i>`. */
const FORMATS = new Set('a b big code em font i nobr s small strike strong tt u'.split(' '))
/** An end tag in a cell does not reach outside of it. */
const CELLS = new Set(['td', 'th', 'caption'])
const TABLE_PARTS = new Set(['table', 'tbody', 'thead', 'tfoot', 'tr', 'td', 'th', 'caption', 'colgroup'])
/** In HTML a paragraph ends where one of these starts. */
const BLOCKS = new Set(
  'address article aside blockquote center details dir div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr main menu nav ol pre section table ul'.split(' '),
)
const RAW = new Set(['script', 'style'])
const PLAIN = new Set(['script', 'style', 'title', 'textarea'])
const XHTML = 'http://www.w3.org/1999/xhtml'
const DRAWN: Record<string, string> = { svg: 'http://www.w3.org/2000/svg', math: 'http://www.w3.org/1998/Math/MathML' }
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
  /** Is what it holds a drawing or formula, whose names have capital letters? */
  isForeign: boolean
  /** HTML of its own: what is around it neither ends in it nor by it. */
  isIsland: boolean
}

/** What is not in CDATA sections. */
function outsideOfSections(text: string): string {
  const [first, ...sections] = text.split('<![CDATA[')
  return first + sections.map((section) => (section.includes(']]>') ? section.slice(section.indexOf(']]>') + 3) : '')).join('')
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
  let instructions = '' // above the page, such as its stylesheet
  const limit = source.length * 4 + 10_000

  const add = (text: string) => {
    body += text
    if (body.length > limit) isPossible = false
  }
  const pop = () => {
    const { name } = open.pop()!
    add(`</${name}>`)
  }
  /** Close all elements from this place on; only the first of them has ended. */
  const closeAt = (at: number) => {
    cut = [...open.slice(at + 1).filter(({ tag, isForeign }) => !isForeign && FORMATS.has(tag)), ...cut].slice(0, 20)
    while (open.length > at) pop()
  }
  const isInForeign = () => open.at(-1)?.isForeign ?? false
  const goOn = () => {
    for (const { name, tag, attrs } of cut.splice(0)) {
      const kept = attrs.replace(/ id="[^"]*"/, '')
      add(`<${name}${kept}>`)
      open.push({ name, tag, attrs: kept, isForeign: false, isIsland: false })
    }
  }
  const endHead = () => {
    if (part !== 'head') return
    while (open.length > 0) pop()
    add(`${hasTitle ? '' : '<title></title>'}</head>`)
    part = 'neck'
  }
  /** The innermost of these that is open, -1 if one of `walls` is in between. */
  const find = (tags: readonly string[], isWall: (tag: string) => boolean, isFree = false): number => {
    for (let i = open.length - 1; i >= 0; i--) {
      if (tags.includes(open[i].tag)) return i
      if (isWall(open[i].tag) || (!isFree && (open[i].isForeign || open[i].isIsland))) return -1
    }
    return -1
  }
  const attributes = (attrs: Record<string, string>, keepsCase = false): string => {
    const names = new Set<string>()
    let out = ''
    for (const [written, value] of Object.entries(attrs)) {
      const name = keepsCase ? written : written.toLowerCase()
      const prefix = name.includes(':') ? name.slice(0, name.indexOf(':')) : ''
      if (!NAME.test(name) || names.has(name)) continue
      if (prefix === 'xmlns') prefixes.add(name.slice(6))
      else if (prefix !== '' && prefix !== 'xml' && !prefixes.has(prefix)) {
        if (!Object.hasOwn(NAMESPACES, prefix)) continue
        used.add(prefix)
      }
      names.add(name)
      // XML reads a line break in a value as a space
      out += ` ${name}="${escapeAttr(value).replace(/[\t\n\r]/g, (c) => `&#${c.charCodeAt(0)};`)}"`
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
        const isForeign = isInForeign()
        if (isForeign && NOT_DRAWN.has(tag)) {
          isPossible = false
          return
        }
        const root = tag === 'svg' || tag === 'math' ? tag : undefined
        const keepsCase = isForeign || root !== undefined || tag.includes(':')
        if (root || !keepsCase) name = tag
        const isInIsland = open.at(-1)?.isIsland === true && open.at(-1)!.tag !== 'template'

        const siblings = isForeign ? undefined : SIBLINGS.get(tag)
        if (siblings) {
          const at = find(siblings.ends, (wall) => siblings.within.includes(wall))
          if (at >= 0) closeAt(at)
        } else if (isHtml && !isForeign && BLOCKS.has(tag)) {
          const at = find(['p'], (wall) => P_WALLS.includes(wall))
          if (at >= 0) closeAt(at)
        }
        if (open.at(-1)?.tag === 'colgroup' && tag !== 'col' && tag !== 'template') isPossible = false // is not shown
        if (cut.length > 0 && !isForeign && (tag === 'img' || root)) goOn()
        let written = attributes(attrs, keepsCase)
        // HTML knows by the name what XML has to be told
        const space = root ? DRAWN[root] : isInIsland ? XHTML : undefined
        if (space && !/ xmlns="/.test(written)) written = ` xmlns="${space}"${written}`
        if (!isForeign && VOID_ELEMENTS.has(tag)) add(`<${name}${written}/>`)
        else if (isClosed) add(isForeign || root ? `<${name}${written}/>` : `<${name}${written}></${name}>`)
        else {
          add(`<${name}${written}>`)
          open.push({ name, tag, attrs: written, isForeign: root !== undefined || (isForeign && !holdsHtml(tag, attrs)), isIsland: tag === 'template' || (isForeign && holdsHtml(tag, attrs)) })
          if (open.length > MAX_DEPTH) isPossible = false
        }
      },
      endTag(name) {
        if (!isPossible) return
        const tag = name.toLowerCase()
        if (tag === 'head') return endHead()
        if (tag === 'body' || tag === 'html') return // what follows belongs to the page as well
        const isDrawn = isInForeign() || Object.hasOwn(DRAWN, tag) || tag === 'template' || holdsHtml(tag, { encoding: 'text/html' })
        const at = find([tag], (wall) => CELLS.has(wall) && !TABLE_PARTS.has(tag), isDrawn)
        if (at >= 0) closeAt(at)
        else {
          const last = cut.map((format) => format.tag).lastIndexOf(tag)
          if (last >= 0) cut.splice(last, 1)
        }
      },
      text(text) {
        if (!isPossible) return
        const parent = open[open.length - 1]
        const isBlank = text.trim() === ''
        if (cut.length > 0 && !isBlank && !isInForeign() && !(parent && PLAIN.has(parent.tag))) goOn()
        if (parent?.tag === 'colgroup' && !isBlank) isPossible = false // is not shown
        // HTML reads a script as it is, XHTML its entities: a loose sign tells which it is
        if (parent && RAW.has(parent.tag)) add(escapeCss(/<(?!!--)|&(?!#?\w+;)/.test(outsideOfSections(text)) ? text : cssOf(text)))
        else if (part === 'body' || open.length > 0 || text.trim() === '') add(part === 'none' || part === 'html' ? '' : escapeText(text))
        else isPossible = false
      },
      comment(text) {
        if (part === 'none' && /^\?xml-stylesheet\s[^<>]*\?$/.test(text)) instructions += `<${text}>\n`
        if (part !== 'none' && !text.startsWith('?') && !text.includes('--') && !text.endsWith('-')) add(`<!--${text}-->`)
      },
    },
    { cdata: true, keepCase: true },
  )
  if (!isPossible || (part as string) !== 'body') return undefined
  while (open.length > 0) pop()
  let root = ` xmlns="${XHTML}"${rootAttrs.replace(/ xmlns="[^"]*"/, '')}` // a word processor names another
  for (const prefix of used) if (!root.includes(` xmlns:${prefix}="`)) root += ` xmlns:${prefix}="${NAMESPACES[prefix]}"`
  return `<?xml version="1.0" encoding="utf-8"?>\n${instructions}${isEpub2 ? XHTML11 : '<!DOCTYPE html>'}\n<html${root}>${body}</body></html>`
}

/** The page as well-formed XHTML, or undefined if it would not say exactly the same.
 *  `title`: for a page without one, which may not be empty. */
export function repairDocument(source: string, href: string, isEpub2: boolean, title = ''): string | undefined {
  source = stripIllegalXml(source)
  const says = (text: string): string => {
    const { legacyXhtml, inlineStyles, unmodeledFeatures, ...rest }: DocumentMetadata = extractDocumentMetadata(text, href)
    const features = unmodeledFeatures.filter((name) => !name.includes(':')) // others are words in brackets
    const all = [parseXhtmlBlocks(text, { baseHref: href, blockAttributes: true }), rest, features, inlineStyles.map(({ css }) => css.trim())]
    // `&#11;` stands for a character that XML does not have
    return JSON.stringify(all, (_, value: unknown) => (typeof value === 'string' ? stripIllegalXml(value) : value))
  }
  const said = says(source)
  const page = [false, true].map((isHtml) => write(source, isEpub2, isHtml)).find((page) => page !== undefined && isWellFormed(page, false) && says(page) === said)
  const at = page?.indexOf('<title></title>') ?? -1
  return page && at >= 0 && at < page.indexOf('</head>') ? `${page.slice(0, at)}<title>${escapeText(title)}</title>${page.slice(at + 15)}` : page
}
