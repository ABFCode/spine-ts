// Block[] -> XHTML: the exact inverse of src/xhtml.ts for parser-canonical
// models. Round-trip contract (tested): for any Block[] the parser can
// produce from a document at `baseHref`, parsing blocksToXhtml(blocks,
// { baseHref }) at the same baseHref yields a deep-equal model.
//
// The critical invariant is the whitespace contract: inline texts carry
// their own separator spaces, so inlines are concatenated with NO
// whitespace between elements — `(<i>sic</i>)` stays fused because the
// model says so, not because of markup spacing.
import { encodeHref, escapeText, escapeAttr, escapeCss, attrs } from './escape'
import { cellParts } from '../chunk'
import { isExternalHref } from '../util'
import { SpineError } from '../errors'
import type { Block, Inline, StyleFlag, Table, TableCell, Figure } from '../types'
import type { DocumentLinkSpec, DocumentMetaSpec, InlineStyleSpec } from './model'

export interface XhtmlWriterOptions {
  /** Of the document: its `<title>`. */
  title?: string
  language?: string
  dir?: 'ltr' | 'rtl' | 'auto'
  /** Raw XHTML `epub:prefix` declaration for epub:type vocabularies. */
  epubPrefix?: string
  htmlAttributes?: Record<string, string>
  headAttributes?: Record<string, string>
  bodyAttributes?: Record<string, string>
  headMetadata?: DocumentMetaSpec[]
  headLinks?: DocumentLinkSpec[]
  /** stylesheet hrefs; archive-relative when baseHref is set (relativized like content refs) */
  cssHrefs?: string[]
  /** emit only the body content (no doctype/html/head wrapper) */
  bodyOnly?: boolean
  /** newlines between blocks (formatting whitespace; parser drops it) */
  prettyPrint?: boolean
  /** Content-document vocabulary. Defaults to EPUB3 HTML5. */
  target?: 'epub3' | 'epub2'
  /**
   * Archive path of the document being written. When set, archive-relative
   * link hrefs and image srcs in the model (the parser's convention) are
   * relativized against this path, so re-parsing with the same baseHref
   * round-trips to identical archive paths.
   */
  baseHref?: string
  /** Page size, which fixed-layout documents need, or a raw viewport. */
  viewport?: { width: number; height: number } | string
  /** Inline CSS emitted after viewport metadata and before linked stylesheets. */
  inlineStyles?: InlineStyleSpec[]
}

// ー and ・ belong to more than one script; dots and dashes are used by all
const CJK = '[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\u3000-\\u303f\\u30fb\\u30fc\\uff01-\\uff60\\uff70]'
const ENDS_CJK = new RegExp(`${CJK}[…―—]{0,4}$`, 'u')
const STARTS_CJK = new RegExp(`^[…―—]{0,4}${CJK}`, 'u')
/** Width on a screen, where a Chinese character takes two columns. */
const columns = (line: string): number => {
  let width = line.length
  for (let i = 0; i < line.length; i++) if (line.charCodeAt(i) >= 0x2e80) width++
  return width
}

/** Chinese and Japanese have no spaces where a line was wrapped. The lines of a poem or
 *  a list of names stay apart: they are short, with no sentence that ends within one, or
 *  all end with a mark. */
function joinCjk(para: string): string {
  const lines = para.trim().split('\n').map((line) => line.trim())
  const widths = lines.map(columns)
  const full = widths.reduce((most, width) => Math.max(most, width), 0)
  const isProse = (full >= 36 || (full >= 20 && /[。！？][^\s」』”’）。！？…]/u.test(para))) && !lines.every((line) => /[。！？…」』”’）]$/u.test(line))
  return lines.flatMap((line, i) => {
    if (i === 0) return [line]
    const above = lines[i - 1]
    return [isProse && widths[i - 1] >= full * 0.8 && ENDS_CJK.test(above.slice(-6)) && STARTS_CJK.test(line) ? '' : ' ', line]
  }).join('')
}

/** What becomes one space; a space alone is one, and most of a text. */
const SPACES = /[\t\r\n\f\v\x85\u2028\u2029][ \t\r\n\f\v\x85\u2028\u2029]*| [ \t\r\n\f\v\x85\u2028\u2029]+/g

/** Plain text → paragraph blocks: blank-line separated, whitespace collapsed, but for
 *  the spaces that a language needs as they are: "10 000", "Quoi ?".
 *  The canonical `{ text }` chapter-content interpretation — used by
 *  writeEpub's chapter builder and by text ingestion (@abfcode/spine/text),
 *  so both spokes agree on what a text chapter means. */
export function textToParagraphBlocks(text: string): Block[] {
  const isCjk = /[\u3005-\u9fff\uf900-\ufaff\ud840-\ud8ff]/.test(text)
  if (isCjk) text = text.replace(/\r\n?/g, '\n')
  return text
    .split(/\r?\n\s*\r?\n/)
    .map((para) => (isCjk && para.includes('\n') ? joinCjk(para) : para).replace(SPACES, ' ').trim())
    .filter((para) => para !== '')
    .map((para) => ({ kind: 'paragraph' as const, inlines: [{ kind: 'text' as const, text: para }], anchors: [] }))
}

/** 'text/ch1.xhtml' viewing 'images/x.png' -> '../images/x.png'. */
export function relativizeHref(target: string, baseHref: string): string {
  if (target === '' || isExternalHref(target)) {
    return target // external scheme or empty
  }
  const hash = target.indexOf('#')
  const path = hash === -1 ? target : target.slice(0, hash)
  const frag = hash === -1 ? '' : target.slice(hash)
  if (path === '') return target // pure fragment
  if (path === baseHref) return frag || path.slice(path.lastIndexOf('/') + 1) // same document
  const baseParts = baseHref.split('/')
  baseParts.pop() // drop filename
  const targetParts = path.split('/')
  let common = 0
  while (
    common < baseParts.length &&
    common < targetParts.length - 1 &&
    baseParts[common] === targetParts[common]
  ) {
    common++
  }
  const ups = baseParts.length - common
  const rel = '../'.repeat(ups) + targetParts.slice(common).join('/')
  return rel + frag
}

interface Ctx {
  pretty: boolean
  rel: (href: string) => string
  epub2: boolean
  /** `epub:type` of the element that these blocks are written into. */
  within?: string
}

function extraAttrs(values: Record<string, string> | undefined, owned: string[] = []): string {
  const managed = new Set(owned)
  for (const name of Object.keys(values ?? {})) {
    const lower = name.toLowerCase()
    if (lower.includes(':') && lower !== 'xml:space') {
      throw new SpineError('invalid_spec', `invalid epub spec: attribute name is not safe XML: ${name}`)
    }
    if (managed.has(lower)) {
      throw new SpineError('invalid_spec', `invalid epub spec: attribute ${name} is managed by blocksToXhtml`)
    }
  }
  return attrs(Object.entries(values ?? {}))
}

// Canonical nesting, innermost first (parser accepts any order). The
// Record makes a missing tag a compile error when STYLE_FLAGS grows —
// forgetting it here would silently strip the new styling on write.
const STYLE_TAG: Record<StyleFlag, string> = {
  sub: 'sub',
  sup: 'sup',
  code: 'code',
  emph: 'em',
  strong: 'strong',
}

function styleWrap(inline: Inline, inner: string): string {
  let out = inner
  for (const flag of Object.keys(STYLE_TAG) as StyleFlag[]) {
    if (inline[flag]) out = `<${STYLE_TAG[flag]}>${out}</${STYLE_TAG[flag]}>`
  }
  return out
}

function serializeInline(inline: Inline, inPre: boolean, ctx: Ctx): string {
  if (inline.kind === 'image') {
    const img = `<img${attrs([
      ['src', ctx.rel(inline.src ?? '')],
      ['alt', inline.alt ?? ''],
    ])}/>`
    if (inline.href) {
      return `<a${attrs([['href', ctx.rel(inline.href)]])}>${img}</a>`
    }
    return img
  }
  const text = inline.text ?? ''
  if (!inPre && text === '\n') return '<br/>'
  let out = styleWrap(inline, inPre ? escapeText(text) : escapeText(text).replace(/\n/g, '<br/>'))
  if (inline.kind === 'link') {
    out = `<a${attrs([
      ['href', ctx.rel(inline.href ?? '')],
      ['epub:type', ctx.epub2 ? undefined : inline.epubType],
    ])}>${out}</a>`
  }
  return out
}

function serializeInlines(inlines: Inline[] | undefined, inPre: boolean, ctx: Ctx): string {
  let out = ''
  for (const inline of inlines ?? []) out += serializeInline(inline, inPre, ctx)
  return out
}

/** id from the first anchor; the rest become empty <a id=""/> markers. */
function anchorParts(anchorsList: string[] | undefined): { id?: string; extra: string } {
  const list = anchorsList ?? []
  if (list.length === 0) return { extra: '' }
  let extra = ''
  for (const a of list.slice(1)) extra += `<a id="${escapeAttr(a)}"></a>`
  return { id: list[0], extra }
}

function blockAttrPairs(block: Block, ctx: Ctx): [string, string | undefined][] {
  const { id } = anchorParts(block.anchors)
  return [
    ['id', id],
    ['epub:type', ctx.epub2 || block.epubType === ctx.within ? undefined : block.epubType],
    ['class', block.attrs?.class],
    ['lang', block.attrs?.lang],
    ['xml:lang', block.attrs?.lang],
    ['dir', block.attrs?.dir],
    ['style', block.attrs?.style],
  ]
}

/** Lines whose spaces count are kept by a `<pre>`, up to the next break or picture. */
function serializeCellText(inlines: Inline[], ctx: Ctx): string {
  const isBreak = (inline: Inline) => inline.kind === 'image' || inline.text === '\n'
  const runs: Inline[][] = []
  inlines.forEach((inline, i) => {
    if (i === 0 || isBreak(inline) || isBreak(inlines[i - 1])) runs.push([inline])
    else runs[runs.length - 1].push(inline)
  })
  const isPre = runs.map((run) => {
    const text = isBreak(run[0]) ? '' : run.map(({ text }) => text).join('')
    return (text.includes('\n') || runs.length > 1) && / {2}|\t|\n /.test(text)
  })
  return runs.map((run, i) => {
    if (isPre[i]) return `<pre>${serializeInlines(run, true, ctx)}</pre>`
    // the parser starts a new line before and after it by itself
    return run[0].text === '\n' && (isPre[i - 1] || isPre[i + 1]) ? '' : serializeInlines(run, false, ctx)
  }).join('')
}

function serializeCell(cell: TableCell, ctx: Ctx, leadingAnchors = ''): string {
  const tag = cell.header ? 'th' : 'td'
  let inner = leadingAnchors
  let before: Inline | undefined
  let afterTable = false
  for (const part of cellParts(cell)) {
    if (!Array.isArray(part)) {
      inner += serializeTable(part, undefined, ctx)
      afterTable = true
      continue
    }
    // the parser starts a new line after a table by itself
    const implied = afterTable && before && !before.text?.endsWith('\n') && part[0].text === '\n'
    inner += serializeCellText(implied ? part.slice(1) : part, ctx)
    before = part.at(-1)
    afterTable = false
  }
  return `<${tag}${attrs([
    ['colspan', cell.colspan !== undefined ? String(cell.colspan) : undefined],
    ['rowspan', cell.rowspan !== undefined ? String(cell.rowspan) : undefined],
  ])}>${inner}</${tag}>`
}

function serializeTable(
  table: Table,
  blockPairs: [string, string | undefined][] | undefined,
  ctx: Ctx,
  extraAnchors = '',
  captionText = '',
): string {
  // Extra anchor markers are not valid children of <table>; they go into the
  // <caption> if there is one, else the start of the first cell (the parser
  // attaches them to the table block), else a <caption> of their own.
  let injected = captionText ? '' : extraAnchors
  const rows = table.rows
    .map((row) => {
      const cells = row.cells
        .map((c) => {
          const lead = injected
          injected = ''
          return serializeCell(c, ctx, lead)
        })
        .join('')
      return cells === '' ? '' : `<tr>${cells}</tr>` // XHTML 1 has no empty rows
    })
    .join('')
  const captionContent = captionText ? extraAnchors + captionText : injected
  const caption = captionContent ? `<caption>${captionContent}</caption>` : ''
  if (ctx.epub2 && rows === '') {
    const pairs = blockPairs ? attrs(blockPairs) : ''
    return caption === '' && pairs === '' ? '' : `<div${pairs}>${captionContent}</div>` // links lead to its id
  }
  return `<table${blockPairs ? attrs(blockPairs) : ''}>${caption}${rows}</table>`
}

function serializeFigure(
  figure: Figure,
  pairs: [string, string | undefined][],
  extra: string,
  ctx: Ctx,
): string {
  const images = serializeInlines(figure.images, false, ctx)
  const caption =
    figure.caption.length > 0
      ? ctx.epub2
        ? `${images ? '<br/>' : ''}<span class="figcaption">${serializeInlines(figure.caption, false, ctx)}</span>` // one block, as it was
        : `<figcaption>${serializeInlines(figure.caption, false, ctx)}</figcaption>`
      : ''
  if (ctx.epub2) return `<div${attrs(pairs)}>${extra}${images}${caption}</div>`
  return `<figure${attrs(pairs)}>${extra}${images}${caption}</figure>`
}

function serializeBlock(block: Block, ctx: Ctx): string {
  const pairs = blockAttrPairs(block, ctx)
  const { extra } = anchorParts(block.anchors)
  switch (block.kind) {
    case 'paragraph':
    default: // a kind of a later version reads like a paragraph
    case 'blockquote': // wrapped in <blockquote> by serializeBlocks grouping
      return `<p${attrs(pairs)}>${extra}${serializeInlines(block.inlines, false, ctx)}</p>`
    case 'heading': {
      let level = Math.trunc(Number(block.level ?? 1)) || 1
      if (level < 1) level = 1
      if (level > 6) level = 6
      return `<h${level}${attrs(pairs)}>${extra}${serializeInlines(block.inlines, false, ctx)}</h${level}>`
    }
    case 'pre':
      return `<pre${attrs(pairs)}>${extra}${serializeInlines(block.inlines, true, ctx)}</pre>`
    case 'hr':
      return '<hr/>'
    case 'table':
      return serializeTable(block.table ?? { rows: [] }, pairs, ctx, extra, serializeInlines(block.inlines, false, ctx))
    case 'figure':
      return serializeFigure(block.figure ?? { images: [], caption: [] }, pairs, extra, ctx)
    case 'list_item':
      // handled by serializeBlocks grouping; fallback for a lone item
      return `<ul><li${attrs(pairs)}>${extra}${serializeInlines(block.inlines, false, ctx)}</li></ul>`
  }
}

/** The run of blocks of one kind starting at `from`. */
function runEnd(blocks: Block[], from: number): number {
  let to = from + 1
  while (to < blocks.length && blocks[to].kind === blocks[from].kind) to++
  return to
}

/** EPUB2 cannot start a list at 5, so what stands between the items 4 and 5 is
 *  written as part of 4, where it mostly was in the source. */
function listEnd(blocks: Block[], from: number): number {
  const counts: (number | undefined)[] = []
  let to = from
  for (;;) {
    for (; to < blocks.length && blocks[to].kind === 'list_item'; to++) {
      const { ordered, listIndex } = blocks[to]
      counts.length = depth(blocks[to])
      counts[depth(blocks[to])] = ordered ? listIndex : undefined
    }
    let next = to
    while (next < blocks.length && blocks[next].kind !== 'list_item' && blocks[next].kind !== 'heading') next++
    const count = blocks[next]?.kind === 'list_item' && blocks[next].ordered ? counts[depth(blocks[next])] : undefined
    if (count === undefined || blocks[next].listIndex !== count + 1) return to
    to = next
  }
}

// capped: a hostile book chooses its own nesting depth
const depth = (block: Block): number => Math.min(64, Math.max(1, Math.trunc(Number(block.level ?? 1)) || 1))

/** Consecutive list items as lists, nested by `level`. */
function serializeLists(items: Block[], ctx: Ctx): string {
  const sep = ctx.pretty ? '\n' : ''
  let i = 0
  const isItem = (at: number): boolean => items[at]?.kind === 'list_item'
  const listsAt = (level: number): string => {
    let out = ''
    while (isItem(i) && depth(items[i]) >= level) {
      const first = items[i]
      const ordered = first.ordered === true
      const tag = ordered ? 'ol' : 'ul'
      if (depth(first) > level) {
        // no item to nest in: the source's was only a wrapper
        out += `<${tag}><li>${listsAt(level + 1)}</li></${tag}>`
        continue
      }
      const isWritten = ctx.epub2 && ordered && (first.listIndex ?? 1) !== 1 // the number, as text
      const start = ordered && !ctx.epub2 && (first.listIndex ?? 1) !== 1 ? ` start="${Number(first.listIndex)}"` : ''
      const rows: string[] = []
      let previous: Block | undefined
      while (
        isItem(i) &&
        depth(items[i]) === level &&
        (items[i].ordered === true) === ordered &&
        // without numbers the items are one list
        (!previous || items[i].listIndex === undefined || items[i].listIndex === (previous.listIndex ?? 0) + 1)
      ) {
        const item = items[i++]
        previous = item
        const { extra } = anchorParts(item.anchors)
        let nested = ''
        while (i < items.length && (!isItem(i) || depth(items[i]) > level)) {
          const from = i
          while (i < items.length && !isItem(i)) i++
          nested += sep + (i > from ? serializeBlocksCtx(items.slice(from, i), ctx) : listsAt(level + 1))
        }
        rows.push(`<li${attrs(blockAttrPairs(item, ctx))}>${extra}${isWritten ? `${Math.trunc(Number(item.listIndex)) || 1}. ` : ''}${serializeInlines(item.inlines, false, ctx)}${nested}</li>`)
      }
      const open = isWritten ? 'ul style="list-style-type:none"' : `${tag}${start}`
      out += `${out ? sep : ''}<${open}>${sep}${rows.join(sep)}${sep}</${isWritten ? 'ul' : tag}>`
    }
    return out
  }
  return listsAt(1)
}

/** Consecutive quoted blocks in one <blockquote>, nested by `level`. */
function serializeQuotes(blocks: Block[], ctx: Ctx): string {
  const sep = ctx.pretty ? '\n' : ''
  const out: string[] = []
  let open = 0
  for (const block of blocks) {
    for (; open < depth(block); open++) out.push('<blockquote>')
    for (; open > depth(block); open--) out.push('</blockquote>')
    out.push(serializeBlock(block, ctx))
  }
  for (; open > 0; open--) out.push('</blockquote>')
  return out.join(sep)
}

/** Reading apps show these beside the text, by the id of the element with the type. An
 *  `<aside>` they would hide in its place, and what a page showed has to stay. */
const NOTE = /(?:^|\s)(?:footnote|endnote|rearnote|note)(?:\s|$)/

/** The blocks from `from` on that were in one element with an `epub:type`. If that can
 *  only be written on each of them, they are not `together`. */
function typeRun(blocks: Block[], from: number, ctx: Ctx): { to: number; together: boolean } {
  const type = blocks[from].epubType
  if (!type || type === ctx.within || ctx.epub2) return { to: from + 1, together: false }
  const isNote = NOTE.test(type)
  let to = from + 1
  // the id of the next note begins it
  while (to < blocks.length && blocks[to].epubType === type && !(isNote && blocks[to].anchors?.length)) to++
  const run = blocks.slice(from, to)
  // a list or quotation is not cut in two
  const isCut = (at: number) => /^(?:list_item|blockquote)$/.test(blocks[at]?.kind) && blocks[at].kind === blocks[at - 1]?.kind
  const isPlain = run.length === 1 || run.every(({ kind }) => kind === 'list_item')
  return { to, together: !isPlain && !isCut(from) && !isCut(to) }
}

/** Blocks of one type in an element that has it. */
function serializeTyped(blocks: Block[], ctx: Ctx): string {
  const sep = ctx.pretty ? '\n' : ''
  const [first, ...rest] = blocks
  const type = first.epubType!
  const isNote = NOTE.test(type)
  const [id, ...anchors] = isNote ? (first.anchors ?? []) : []
  const tag = isNote ? 'div' : 'section'
  const inside = serializeBlocksCtx([isNote ? { ...first, anchors } : first, ...rest], { ...ctx, within: type })
  return `<${tag}${attrs([['id', id], ['epub:type', type]])}>${sep}${inside}${sep}</${tag}>`
}

function serializeBlocksCtx(blocks: Block[], ctx: Ctx): string {
  const out: string[] = []
  let known = 0 // up to here the types have been looked at
  for (let i = 0; i < blocks.length; ) {
    if (i >= known) {
      const { to, together } = typeRun(blocks, i, ctx)
      known = to
      if (together) {
        out.push(serializeTyped(blocks.slice(i, to), ctx))
        i = to
        continue
      }
    }
    const { kind } = blocks[i]
    const grouped = kind === 'list_item' ? serializeLists : kind === 'blockquote' ? serializeQuotes : undefined
    const end = kind === 'list_item' && ctx.epub2 ? listEnd(blocks, i) : grouped ? runEnd(blocks, i) : i + 1
    out.push(grouped ? grouped(blocks.slice(i, end), ctx) : serializeBlock(blocks[i], ctx))
    i = end
  }
  return out.join(ctx.pretty ? '\n' : '')
}

/** `<meta>` as HTML5 allows it: XHTML 1 had more, all without effect. */
function html5Meta(meta: DocumentMetaSpec): DocumentMetaSpec[] {
  const { scheme: _, attributes, ...rest } = meta
  const kept = Object.entries(attributes ?? {}).filter(([name]) => /^(?:charset|id|lang|dir|media|data-.+)$/.test(name))
  if (kept.length > 0) (rest as DocumentMetaSpec).attributes = Object.fromEntries(kept)
  // one that says nothing, such as `<meta name="x" value="y"/>`
  if (meta.content === undefined && !kept.some(([name]) => name === 'charset')) return []
  const kind = meta.httpEquiv?.toLowerCase()
  if (kind === undefined) return [rest]
  if (kind === 'content-type') return [{ ...rest, content: 'text/html; charset=utf-8' }]
  return ['default-style', 'refresh', 'x-ua-compatible', 'content-security-policy'].includes(kind) ? [rest] : []
}

/** `<meta>` as XHTML 1.1 allows it. */
function xhtml1Meta({ name, httpEquiv, content, scheme }: DocumentMetaSpec): DocumentMetaSpec[] {
  return content === undefined || (name ?? httpEquiv) === undefined ? [] : [{ name, httpEquiv, content, scheme }]
}

/** Serialize blocks into a complete (or body-only) XHTML document. */
export function blocksToXhtml(blocks: Block[], opts?: XhtmlWriterOptions): string {
  const pretty = opts?.prettyPrint !== false
  const epub2 = opts?.target === 'epub2'
  const baseHref = opts?.baseHref
  const ctx: Ctx = {
    pretty,
    rel: baseHref ? (href) => encodeHref(relativizeHref(href, baseHref)) : (href) => href,
    epub2,
  }
  const body = serializeBlocksCtx(blocks, ctx)
  return opts?.bodyOnly ? body : documentXhtml(body, opts)
}

/** A complete document around a body that is XHTML already. */
export function documentXhtml(body: string, opts?: XhtmlWriterOptions): string {
  const pretty = opts?.prettyPrint !== false
  const epub2 = opts?.target === 'epub2'
  const baseHref = opts?.baseHref
  const rel = baseHref ? (href: string) => encodeHref(relativizeHref(href, baseHref)) : (href: string) => href
  if (epub2 && body.trim() === '') body = '<div></div>' // XHTML 1 has no empty body

  const epubNs =
    !epub2 && (/<epub:|\sepub:[\w-]+\s*=/.test(body) || opts?.epubPrefix)
      ? ' xmlns:epub="http://www.idpf.org/2007/ops"'
      : ''
  const langAttrs = opts?.language
    ? ` lang="${escapeAttr(opts.language)}" xml:lang="${escapeAttr(opts.language)}"`
    : ''
  const dirAttr = opts?.dir ? ` dir="${escapeAttr(opts.dir)}"` : ''
  const prefixAttr = !epub2 && opts?.epubPrefix
    ? ` epub:prefix="${escapeAttr(opts.epubPrefix)}"`
    : ''
  const headLinks = [...(opts?.headLinks ?? [])]
  const linked = new Set(headLinks.filter((link) => (link.rel ?? '').split(/\s+/u).includes('stylesheet')).map((link) => link.href))
  for (const href of opts?.cssHrefs ?? []) {
    if (linked.has(href)) continue
    linked.add(href)
    headLinks.push({ href, rel: 'stylesheet', type: 'text/css' })
  }
  const css = headLinks
    .map((link) => `<link${attrs([
      ['rel', link.rel],
      ['type', link.type],
      ['media', link.media],
      ['title', link.title],
      ['href', rel(link.href)],
    ])}${extraAttrs(link.attributes, ['href', 'rel', 'media', 'type', 'title'])}/>`)
    .join(pretty ? '\n' : '')
  const inlineCss = (opts?.inlineStyles ?? [])
    .map((style) => {
      const type = style.type ? ` type="${escapeAttr(style.type)}"` : ''
      const media = style.media ? ` media="${escapeAttr(style.media)}"` : ''
      const title = style.title ? ` title="${escapeAttr(style.title)}"` : ''
      const extra = extraAttrs(style.attributes, ['media', 'type', 'title'])
      return `<style${type}${media}${title}${extra}>${escapeCss(style.css)}</style>`
    })
    .join(pretty ? '\n' : '')
  const nl = pretty ? '\n' : ''
  const doctype = epub2
    ? '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">'
    : '<!DOCTYPE html>'
  const size = opts?.viewport
  const viewportContent = typeof size === 'object' ? `width=${size.width}, height=${size.height}` : size
  const viewport = viewportContent
    ? `<meta name="viewport" content="${escapeAttr(viewportContent)}"/>${nl}`
    : ''
  const metadata = (opts?.headMetadata ?? [])
    .flatMap((meta) => (epub2 ? xhtml1Meta(meta) : html5Meta(meta)))
    .map((meta) => `<meta${attrs([
      ['name', meta.name],
      ['property', meta.property],
      ['http-equiv', meta.httpEquiv],
      ['content', meta.content],
      ['refines', meta.refines],
      ['scheme', meta.scheme],
    ])}${extraAttrs(meta.attributes, ['name', 'property', 'http-equiv', 'content', 'refines', 'scheme'])}/>`)
    .join(nl)
  const htmlAttributes = extraAttrs(opts?.htmlAttributes, ['lang', 'xml:lang', 'dir', 'epub:prefix'])
  const headAttributes = extraAttrs(opts?.headAttributes)
  const bodyAttributes = extraAttrs(opts?.bodyAttributes)
  return (
    `<?xml version="1.0" encoding="UTF-8"?>${nl}` +
    `${doctype}${nl}` +
    `<html xmlns="http://www.w3.org/1999/xhtml"${epubNs}${langAttrs}${dirAttr}${prefixAttr}${htmlAttributes}>${nl}` +
    `<head${headAttributes}>${nl}<title>${escapeText(opts?.title ?? '')}</title>${nl}${viewport}${metadata}${metadata ? nl : ''}${inlineCss}${inlineCss ? nl : ''}${css}${css ? nl : ''}</head>${nl}` +
    `<body${bodyAttributes}>${nl}${body}${nl}</body>${nl}` +
    `</html>${nl}`
  )
}
