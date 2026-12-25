// Block[] -> XHTML: the exact inverse of src/xhtml.ts for parser-canonical
// models. Round-trip contract (tested): for any Block[] the parser can
// produce from a document at `baseHref`, parsing blocksToXhtml(blocks,
// { baseHref }) at the same baseHref yields a deep-equal model.
//
// The critical invariant is the whitespace contract: inline texts carry
// their own separator spaces, so inlines are concatenated with NO
// whitespace between elements — `(<i>sic</i>)` stays fused because the
// model says so, not because of markup spacing.
import { encodeHref, escapeText, escapeAttr, attrs, stripIllegalXml } from './escape'
import { cellParts } from '../chunk'
import { isExternalHref } from '../util'
import { SpineError } from '../errors'
import type { Block, Inline, StyleFlag, Table, TableCell, Figure } from '../types'
import type { DocumentLinkSpec, DocumentMetaSpec, InlineStyleSpec } from './model'

export interface XhtmlWriterOptions {
  title?: string
  language?: string
  dir?: 'ltr' | 'rtl' | 'auto'
  /** Raw XHTML `epub:prefix` declaration for epub:type vocabularies. */
  epubPrefix?: string
  documentTitle?: string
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
  /** viewport meta (REQUIRED by fixed-layout documents) */
  viewport?: { width: number; height: number }
  /** Raw viewport meta content; takes precedence over `viewport`. */
  viewportContent?: string
  /** Inline CSS emitted after viewport metadata and before linked stylesheets. */
  inlineStyles?: InlineStyleSpec[]
}

/** Plain text → paragraph blocks: blank-line separated, whitespace collapsed.
 *  The canonical `{ text }` chapter-content interpretation — used by
 *  writeEpub's chapter builder and by text ingestion (@abfcode/spine/text),
 *  so both spokes agree on what a text chapter means. */
export function textToParagraphBlocks(text: string): Block[] {
  return text
    .split(/\r?\n\s*\r?\n/)
    .map((para) => para.replace(/\s+/g, ' ').trim())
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

/** Every inline in the blocks, wherever it sits: cells, captions, figures. */
export function* blockInlines(blocks: Block[]): Generator<Inline, void, undefined> {
  function* table(t: Table): Generator<Inline, void, undefined> {
    for (const row of t.rows) {
      for (const cell of row.cells) {
        yield* cell.inlines
        for (const nested of cell.tables ?? []) yield* table(nested)
      }
    }
  }
  for (const b of blocks) {
    yield* b.inlines ?? []
    if (b.table) yield* table(b.table)
    if (b.figure) {
      yield* b.figure.images
      yield* b.figure.caption
    }
  }
}

interface Ctx {
  pretty: boolean
  rel: (href: string) => string
  epub2: boolean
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
  let out = styleWrap(inline, escapeText(text))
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
    ['epub:type', ctx.epub2 ? undefined : block.epubType],
    ['class', block.attrs?.class],
    ['lang', block.attrs?.lang],
    ['xml:lang', block.attrs?.lang],
    ['dir', block.attrs?.dir],
    ['style', block.attrs?.style],
  ]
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
    inner += serializeInlines(implied ? part.slice(1) : part, false, ctx)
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
  if (ctx.epub2 && rows === '') return caption === '' ? '' : `<div${blockPairs ? attrs(blockPairs) : ''}>${captionContent}</div>`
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
        ? `<p class="figcaption">${serializeInlines(figure.caption, false, ctx)}</p>`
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
      return block.table
        ? serializeTable(block.table, pairs, ctx, extra, serializeInlines(block.inlines, false, ctx))
        : `<table${attrs(pairs)}>${extra ? `<caption>${extra}</caption>` : ''}</table>`
    case 'figure':
      return block.figure
        ? serializeFigure(block.figure, pairs, extra, ctx)
        : `<figure${attrs(pairs)}>${extra}</figure>`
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

// capped: a hostile book chooses its own nesting depth
const depth = (block: Block): number => Math.min(64, Math.max(1, block.level ?? 1))

/** Consecutive list items as lists, nested by `level`. */
function serializeLists(items: Block[], ctx: Ctx): string {
  const sep = ctx.pretty ? '\n' : ''
  let i = 0
  const listsAt = (level: number): string => {
    let out = ''
    while (i < items.length && depth(items[i]) >= level) {
      const first = items[i]
      const ordered = first.ordered === true
      const tag = ordered ? 'ol' : 'ul'
      if (depth(first) > level) {
        // no item to nest in: the source's was only a wrapper
        out += `<${tag}><li>${listsAt(level + 1)}</li></${tag}>`
        continue
      }
      const start = ordered && !ctx.epub2 && (first.listIndex ?? 1) !== 1 ? ` start="${Number(first.listIndex)}"` : ''
      const rows: string[] = []
      let previous: Block | undefined
      while (
        i < items.length &&
        depth(items[i]) === level &&
        (items[i].ordered === true) === ordered &&
        // without numbers the items are one list
        (!previous || items[i].listIndex === undefined || items[i].listIndex === (previous.listIndex ?? 0) + 1)
      ) {
        const item = items[i++]
        previous = item
        const { extra } = anchorParts(item.anchors)
        const nested = i < items.length && depth(items[i]) > level ? sep + listsAt(level + 1) : ''
        rows.push(`<li${attrs(blockAttrPairs(item, ctx))}>${extra}${serializeInlines(item.inlines, false, ctx)}${nested}</li>`)
      }
      out += `${out ? sep : ''}<${tag}${start}>${sep}${rows.join(sep)}${sep}</${tag}>`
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

function serializeBlocksCtx(blocks: Block[], ctx: Ctx): string {
  const out: string[] = []
  for (let i = 0; i < blocks.length; ) {
    const { kind } = blocks[i]
    const grouped = kind === 'list_item' ? serializeLists : kind === 'blockquote' ? serializeQuotes : undefined
    const end = grouped ? runEnd(blocks, i) : i + 1
    out.push(grouped ? grouped(blocks.slice(i, end), ctx) : serializeBlock(blocks[i], ctx))
    i = end
  }
  return out.join(ctx.pretty ? '\n' : '')
}

/** CSS inside XHTML: `>` stays, for the sake of `a > b`. */
const escapeCss = (css: string): string =>
  stripIllegalXml(css).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\]\]>/g, ']]&gt;')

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
  const viewportContent =
    opts?.viewportContent ??
    (opts?.viewport ? `width=${opts.viewport.width}, height=${opts.viewport.height}` : undefined)
  const viewport = viewportContent
    ? `<meta name="viewport" content="${escapeAttr(viewportContent)}"/>${nl}`
    : ''
  const metadata = (opts?.headMetadata ?? [])
    .flatMap((meta) => (!epub2 ? html5Meta(meta) : meta.attributes?.charset === undefined ? [meta] : []))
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
    `<head${headAttributes}>${nl}<title>${escapeText(opts?.documentTitle ?? opts?.title ?? '')}</title>${nl}${viewport}${metadata}${metadata ? nl : ''}${inlineCss}${inlineCss ? nl : ''}${css}${css ? nl : ''}</head>${nl}` +
    `<body${bodyAttributes}>${nl}${body}${nl}</body>${nl}` +
    `</html>${nl}`
  )
}
