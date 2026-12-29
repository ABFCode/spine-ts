// What an app gives as content, as XHTML that can stand in a page.
import { decodeEntities } from '../../entities'
import { escapeText, stripIllegalXml } from '../../escape'
import { tokenize, walkHtml } from '../../tokenizer'
import { isExternalHref } from '../../util'
import { traceXhtmlBlocks } from '../../xhtml'
import { repairDocument } from '../../write/repair'
import { isWellFormed } from '../../write/wellFormed'
import { textToParagraphBlocks } from '../../write/xhtmlWriter'
import { contentOf } from '../content'
import { invalidArgument } from '../errors'
import { lettersOf } from '../place'
import type { Block, Problem, TextBlock } from '../types'
import { XhtmlWriter, type NewBlock } from '../xhtml'
import { changeLinks } from './links'
import type { Content } from './newTypes'

export interface ContentPlace {
  /** The page it goes to. */
  baseHref: string
  isEpub2: boolean
  /** Where an address in new content leads, such as `#storm` or `images/map.png`; null if there is no such thing. */
  linkTo: (href: string) => string | null
  report: (problem: Problem) => void
  /** For messages: which chapter this is. */
  what: string
}

const KINDS = new Set(['paragraph', 'heading', 'list', 'quote', 'pre', 'table', 'figure', 'rule', 'missing'])
const NAMESPACES = 'xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xmlns:xlink="http://www.w3.org/1999/xlink"'
const pageAround = (body: string): string => `<html ${NAMESPACES}><head><title>-</title></head><body>${body}</body></html>`

export function checkContent(content: Content, what: string): void {
  const given = content as Partial<Record<string, unknown>> | undefined
  const names = Object.keys(given ?? {}).filter((name) => given![name] !== undefined)
  if (typeof given !== 'object' || given === null || names.length !== 1 || !['text', 'html', 'blocks'].includes(names[0])) invalidArgument(`the content of ${what} must be { text }, { html }, or { blocks }, got ${names.length === 0 ? 'none of them' : `{ ${names.join(', ')} }`}`)
  if (names[0] === 'blocks' ? !Array.isArray(given.blocks) : typeof given[names[0]] !== 'string') invalidArgument(`${names[0]} of ${what} must be a ${names[0] === 'blocks' ? 'list' : 'text'}`)
  if (names[0] === 'blocks') checkBlocks(given.blocks as NewBlock[], what)
}

/** The list in each kind of block. */
const INSIDE = { list: 'items', quote: 'blocks', table: 'rows', figure: 'images', paragraph: 'inlines', heading: 'inlines', pre: 'inlines' } as const

function listIn(value: unknown, name: string, what: string): readonly Record<string, unknown>[] {
  const list = typeof value === 'object' && value !== null ? (value as Record<string, unknown>)[name] : undefined
  return Array.isArray(list) && list.every((one) => typeof one === 'object' && one !== null) ? list : invalidArgument(`${what} has no ${name}`)
}

function checkBlocks(blocks: readonly unknown[], what: string): void {
  for (const block of blocks) {
    const kind = typeof block === 'object' && block !== null ? (block as { kind?: unknown }).kind : undefined
    if (typeof kind !== 'string' || !KINDS.has(kind)) invalidArgument(`a block of ${what} is of no kind that Spine knows: ${JSON.stringify(kind)}`)
    if (kind === 'rule' || kind === 'missing') continue
    const name = INSIDE[kind as keyof typeof INSIDE]
    const here = `a ${kind} of ${what}`
    const inside = listIn(block, name, here)
    if (name === 'items') for (const item of inside) checkBlocks(listIn(item, 'blocks', `an item of ${what}`), what)
    else if (name === 'blocks') checkBlocks(inside, what)
    else if (name === 'rows') for (const row of inside) for (const cell of listIn(row, 'cells', `a row of ${what}`)) checkBlocks(listIn(cell, 'blocks', `a cell of ${what}`), what)
    else for (const inline of inside) checkInline(inline, name === 'images', here)
  }
}

function checkInline({ kind, text, src, alt }: Record<string, unknown>, isPicture: boolean, what: string): void {
  if (kind === 'image' ? typeof src !== 'string' || typeof alt !== 'string' : isPicture || kind !== 'text' || typeof text !== 'string') {
    invalidArgument(`${what} has something in it that is neither { kind: 'text', text } nor { kind: 'image', src, alt }`)
  }
}

/** `sound`: made by Spine, with the pictures and links in it; HTML that was given is looked at again. */
export interface Rendered {
  xhtml: string
  sound?: { mediaHrefs: string[]; linkHrefs: string[] }
}

export const renderContent = (content: Content, place: ContentPlace): string => render(content, place).xhtml

export function render(content: Content, place: ContentPlace): Rendered {
  if (content.text !== undefined) return { xhtml: renderText(content.text), sound: { mediaHrefs: [], linkHrefs: [] } }
  return content.html !== undefined ? { xhtml: renderHtml(content.html, place) } : renderBlocks(content.blocks, place)
}

const renderText = (text: string): string => textToParagraphBlocks(text).map(({ inlines }) => `<p>${escapeText(inlines?.[0].text ?? '')}</p>`).join('\n')

/** Where a link of new content leads. One to nothing would make the book invalid: it becomes plain text, and is told. */
function linkFrom(href: string, { linkTo, report, what }: ContentPlace): string | null {
  const to = isExternalHref(href) ? href : linkTo(href)
  if (to === null) report({ code: 'markup', severity: 'info', message: `the link to ${href} in ${what} leads nowhere, and is plain text now`, href })
  return to
}

function renderBlocks(blocks: readonly NewBlock[], place: ContentPlace): Rendered {
  const { baseHref, isEpub2 } = place
  const writer = new XhtmlWriter({ baseHref, isEpub2, linkTo: (href) => linkFrom(href, place) })
  const xhtml = writer.blocks(blocks)
  const { mediaHrefs, linkHrefs, missing } = writer
  if (missing > 0) place.report({ code: 'text_lost', severity: 'lost', message: `${missing} block(s) of ${place.what} are missing in the book they are from, and left out` })
  return { xhtml, sound: { mediaHrefs, linkHrefs } }
}

function renderHtml(html: string, place: ContentPlace): string {
  // addresses are those of the book, whatever folder the page is in
  const sound = wellFormed(html, place)
  const inBlock = place.isEpub2 && hasLooseText(sound) ? `<div>${sound}</div>` : sound
  return changeLinks(inBlock, '', (href, name, tag) => {
    if (name === 'href') return linkFrom(href, place)
    if (tag === 'img' && name === 'src' && isExternalHref(href)) place.report({ code: 'file_lost', severity: 'lost', message: `the picture ${href} in ${place.what} is on the web, which most readers do not load: put it into the book`, href })
    return href
  }, place.baseHref)
}

const BLOCKS = /^(?:p|h[1-6]|div|ul|ol|dl|table|blockquote|pre|hr|address|fieldset|form|ins|del|script|noscript)$/

/** In EPUB 2 a page has only blocks; words and pictures beside them need one around them. */
function hasLooseText(xhtml: string): boolean {
  let depth = 0
  let isLoose = false
  walkHtml(xhtml, {
    onStart(tag) {
      if (depth++ === 0 && !BLOCKS.test(tag)) isLoose = true
    },
    onEnd() {
      depth--
    },
    onText(text) {
      if (depth === 0 && text.trim() !== '') isLoose = true
    },
  })
  return isLoose
}

const ENDS_PARAGRAPH = /^(?:address|article|aside|blockquote|details|div|dl|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|main|menu|nav|ol|p|pre|section|table|ul)$/
/** In these a paragraph around them goes on. */
const HOLDS = /^(?:button|object|table|td|th|caption|marquee)$/

/** On the web a block ends the paragraph before it, whose end tag is then one too many. */
function withEndedParagraphs(html: string): string {
  if (!/<p[\s>]/i.test(html)) return html
  const source = html.replace(/\r\n?/g, '\n') // as the tokenizer counts
  const at = { from: 0, to: 0 }
  const parts: string[] = []
  let done = 0
  /** Of each element that holds paragraphs of its own, whether one is open in it. */
  const open: { tag: string; hasParagraph: boolean }[] = [{ tag: '', hasParagraph: false }]
  const put = (text: string) => {
    parts.push(source.slice(done, at.from), text)
    done = text === '' ? at.to : at.from
  }
  tokenize(source, {
    startTag(tag, _, isSingle) {
      const here = open[open.length - 1]
      if (here.hasParagraph && ENDS_PARAGRAPH.test(tag)) {
        put('</p>')
        here.hasParagraph = false
      }
      if (isSingle) return
      if (tag === 'p') here.hasParagraph = true
      else if (HOLDS.test(tag)) open.push({ tag, hasParagraph: false })
    },
    endTag(tag) {
      const here = open[open.length - 1]
      if (tag === 'p' && !here.hasParagraph) put('')
      else if (tag === 'p') here.hasParagraph = false
      else if (open.length > 1 && here.tag === tag) open.pop()
    },
    text() {},
  }, { cdata: true, at })
  return done === 0 && parts.length === 0 ? html : parts.join('') + source.slice(done)
}

/** On the web a drawing or formula needs no namespace; in XHTML it is nothing without one. */
function withNamespaces(given: string): string {
  if (!/<(?:svg|math)[\s>/]/i.test(given)) return given
  const html = given.replace(/\r\n?/g, '\n') // as the tokenizer counts
  const usesLinks = html.includes('xlink:')
  const at = { from: 0, to: 0 }
  let done = 0
  const parts: string[] = []
  tokenize(html, {
    startTag(tag, attrs) {
      if (tag !== 'svg' && tag !== 'math') return
      const own = attrs['xmlns'] ? '' : ` xmlns="${tag === 'svg' ? 'http://www.w3.org/2000/svg' : 'http://www.w3.org/1998/Math/MathML'}"`
      const links = usesLinks && !attrs['xmlns:xlink'] ? ' xmlns:xlink="http://www.w3.org/1999/xlink"' : ''
      const behind = at.from + 1 + tag.length
      parts.push(html.slice(done, behind), own, links)
      done = behind
    },
    endTag() {},
    text() {},
  }, { cdata: true, at })
  return parts.join('') + html.slice(done)
}

/** As XML, which readers want: named letters as the letters, and tags that are left open closed. */
export function wellFormed(given: string, { isEpub2, report, what }: Pick<ContentPlace, 'isEpub2' | 'report' | 'what'>): string {
  const html = withNamespaces(stripIllegalXml(withEndedParagraphs(/<body[\s>]/i.test(given) ? insideBody(given) : given)).replace(/\p{Cs}/gu, '\ufffd'))
  const plain = html.includes('<![CDATA[') ? html : html.replace(/&([A-Za-z][A-Za-z0-9]*);/g, (entity, name) => (/^(?:amp|lt|gt|quot|apos)$/.test(name) ? entity : decodeEntities(entity)))
  if (isWellFormed(pageAround(plain), false)) return plain
  const repaired = repairDocument(pageAround(html), 'x.xhtml', isEpub2)
  if (repaired) return insideBody(repaired)
  report({ code: 'markup', severity: 'repaired', message: `the HTML of ${what} could not be made XHTML as it is; written anew from its blocks` })
  return new XhtmlWriter({ baseHref: 'x', isEpub2 }).blocks(readContent(html))
}

const readContent = (body: string): readonly Block[] => {
  const { blocks, trace } = traceXhtmlBlocks(pageAround(body), { baseHref: 'x', blockAttributes: true })
  return contentOf(0, { blocks, places: trace.places, info: {} }, '').blocks
}

export const insideBody = (page: string): string => {
  const start = page.search(/<body[\s>]/i)
  const inside = page.slice(page.indexOf('>', start) + 1)
  const end = inside.toLowerCase().lastIndexOf('</body')
  return end < 0 ? inside : inside.slice(0, end)
}

const squeeze = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase()

/** Whether the content begins with a heading that says the same as the title. */
export function beginsWith(title: string, { text, html, blocks }: Content): boolean {
  if (text !== undefined) return false
  const first = html === undefined ? firstText(blocks) : firstText(readContent(html.slice(0, 20_000)))
  return first?.kind === 'heading' && squeeze(lettersOf(first as TextBlock)) === squeeze(title)
}

/** The first block with words, however deep. */
function firstText(blocks: readonly NewBlock[]): NewBlock | undefined {
  for (const block of blocks) {
    if ('inlines' in block) {
      if (lettersOf(block as TextBlock).trim() !== '') return block
    } else {
      const inside = block.kind === 'list' ? block.items.flatMap((item) => item.blocks) : block.kind === 'quote' ? block.blocks : block.kind === 'table' ? block.rows.flatMap(({ cells }) => cells.flatMap((cell) => cell.blocks)) : []
      const found = firstText(inside)
      if (found) return found
    }
  }
  return undefined
}
