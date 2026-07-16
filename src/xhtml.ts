// Block extraction: a state machine over start/text/end events, driven by
// the in-tree streaming tokenizer.
import { walkHtml } from './tokenizer'
import { posixDir, resolvePath, trimTrailing } from './util'
import { STYLE_FLAGS } from './types'
import type { Block, Inline, Table, TableRow, TableCell, Figure, BlockKind, StyleFlag } from './types'

export interface BlockParserOptions {
  /**
   * Archive path of the document being parsed. When set, internal link
   * hrefs and image srcs are resolved to archive-relative paths (external
   * URLs pass through), so `book.openResource(inline.src)` just works.
   */
  baseHref?: string
  /**
   * Populate `block.attrs` (class/lang/dir) from each block's element —
   * for publisher-styling heuristics, per-element TTS language, and RTL
   * runs. Off by default to keep block payloads lean.
   */
  blockAttributes?: boolean
}

export interface DocumentMetadata {
  /** Root html language (`xml:lang` preferred over `lang`). */
  language?: string
  /** Root html writing direction. */
  dir?: 'ltr' | 'rtl' | 'auto'
  /** Archive-root-relative stylesheet paths, or unchanged external URLs. */
  stylesheetHrefs: string[]
  /** Raw viewport `content`, since valid values are not limited to dimensions. */
  viewport?: string
  /** Inline style elements carried by the document head. */
  inlineStyles: { css: string; media?: string; type?: string }[]
  /** Elements outside Spine's semantic Block model. */
  unmodeledFeatures: string[]
}

/**
 * Relationship-bearing metadata from one XHTML/HTML document. Stylesheet
 * paths use the same archive-root-relative convention as parsed image/link
 * references. Order is preserved and duplicate hrefs are collapsed.
 */
export function extractDocumentMetadata(source: string, baseHref = ''): DocumentMetadata {
  const baseDir = baseHref ? posixDir(baseHref) : ''
  const found: string[] = []
  const seen = new Set<string>()
  let language: string | undefined
  let dir: DocumentMetadata['dir']
  let viewport: string | undefined
  const inlineStyles: DocumentMetadata['inlineStyles'] = []
  let activeStyle: DocumentMetadata['inlineStyles'][number] | undefined
  const unmodeled = new Set<string>()
  const unmodeledTags = new Set([
    'audio', 'canvas', 'embed', 'form', 'iframe', 'input', 'math', 'object',
    'picture', 'script', 'select', 'source', 'svg', 'textarea', 'track', 'video',
  ])
  let inHead = false
  walkHtml(source, {
    onStart(tag, attrs) {
      if (unmodeledTags.has(tag) || tag.includes(':')) unmodeled.add(tag)
      if (tag === 'html') {
        language = attrs['xml:lang'] || attrs.lang || undefined
        const value = (attrs.dir ?? '').toLowerCase()
        if (value === 'ltr' || value === 'rtl' || value === 'auto') dir = value
        return
      }
      if (tag === 'head') {
        inHead = true
        return
      }
      if (!inHead) return
      if (tag === 'meta' && (attrs.name ?? '').toLowerCase() === 'viewport') {
        viewport = attrs.content || undefined
        return
      }
      if (tag === 'style') {
        activeStyle = {
          css: '',
          media: attrs.media || undefined,
          type: attrs.type || undefined,
        }
        return
      }
      if (tag !== 'link') return
      const rels = (attrs.rel ?? '')
        .toLowerCase()
        .split(/[\t\n\r\f ]+/u)
        .filter(Boolean)
      const href = attrs.href ?? ''
      if (!rels.includes('stylesheet') || href === '') return
      const resolved = baseHref && !href.startsWith('#') ? resolvePath(baseDir, href) : href
      if (!seen.has(resolved)) {
        seen.add(resolved)
        found.push(resolved)
      }
    },
    onEnd(tag) {
      if (tag === 'style' && activeStyle) {
        inlineStyles.push(activeStyle)
        activeStyle = undefined
      }
      if (tag === 'head') inHead = false
    },
    onText(raw) {
      if (activeStyle) activeStyle.css += raw
    },
  })
  return {
    language,
    dir,
    stylesheetHrefs: found,
    viewport,
    inlineStyles,
    unmodeledFeatures: [...unmodeled],
  }
}

/** Stylesheet-only convenience wrapper around `extractDocumentMetadata`. */
export function extractStylesheetHrefs(source: string, baseHref = ''): string[] {
  return extractDocumentMetadata(source, baseHref).stylesheetHrefs
}

/** Collapse the 5 ASCII whitespace chars to single spaces + trim (matches Go collapseWhitespace). */
export function collapseWhitespace(s: string): string {
  return s.replace(/[\t\n\r\f ]+/g, ' ').trim()
}

// Collapse without trimming: a text run's leading/trailing whitespace is the
// separator between it and an adjacent inline element (`what <em>are</em> you`),
// so it must survive collapsing. Boundary spaces are dropped later — at block
// start (addInlineText) and block end (flush).
function collapseWhitespaceNoTrim(s: string): string {
  return s.replace(/[\t\n\r\f ]+/g, ' ')
}

// Block/sectioning tags whose start or end ends any open ruby scope. Ruby is
// phrasing content confined to a single block, so crossing a block boundary
// definitively closes it — this is what makes ruby suppression robust to a
// malformed unclosed <ruby>/<rt> (it can't strand past the block).
const RUBY_RESET_TAGS = new Set([
  'p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'dl', 'dd', 'dt',
  'blockquote', 'pre', 'hr', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
  'figure', 'figcaption', 'section', 'article', 'aside', 'nav', 'header', 'footer', 'main', 'body',
])

function atoiSafe(v: string): number {
  let n = 0
  for (const ch of v.trim()) {
    if (ch < '0' || ch > '9') return n
    n = n * 10 + (ch.charCodeAt(0) - 48)
  }
  return n
}

interface ListState {
  ordered: boolean
  index: number
}

export interface BlockParser {
  onStart(tag: string, attrs: Record<string, string>): void
  onEnd(tag: string): void
  onText(raw: string): void
  finish(): Block[]
}

/**
 * The event-driven block state machine. Exposed separately from
 * parseXhtmlBlocks so alternative event sources (e.g. the DOM-walk
 * reference used in differential tests) can drive the same machine.
 */
export function createBlockParser(opts?: BlockParserOptions): BlockParser {
  const baseHref = opts?.baseHref ?? ''
  const baseDir = baseHref ? posixDir(baseHref) : ''
  const resolveRef = (href: string): string => {
    if (!baseHref || href === '') return href
    return href.startsWith('#') ? baseHref + href : resolvePath(baseDir, href)
  }

  const blocks: Block[] = []
  let cur: Block | null = null
  let pendingAnchors: string[] = []
  const listStack: ListState[] = []
  let listDepth = 0
  const styleDepth: Record<StyleFlag, number> = { emph: 0, strong: 0, code: 0, sub: 0, sup: 0 }
  // One entry per open <a>; href '' for anchor-only <a name> so pops balance.
  const linkStack: { href: string; epubType?: string }[] = []
  const topLink = (): { href: string; epubType?: string } | null =>
    linkStack.length > 0 ? linkStack[linkStack.length - 1] : null
  // epub:type context (footnote/endnote/noteref...): nearest enclosing value.
  // sameTagDepth counts nested same-name elements WITHOUT their own
  // epub:type, so their end tags don't pop this entry early.
  const epubTypeStack: { tag: string; value: string; sameTagDepth: number }[] = []
  let skipDepth = 0
  let blockQuoteDepth = 0
  let preDepth = 0

  // Ruby suppression: rt (furigana/pinyin reading) and rp (fallback
  // parentheses) are pronunciation aids, not content — extracting them
  // interleaves base and reading ("漢かん字じ"). We drop them and keep the
  // ruby base ("漢字"), the right text for search/TTS/RAG. This is a STATE
  // machine, not a skipDepth: rt/rp have optional end tags (an unclosed
  // <rt> is spec-legal), so a depth counter would strand and blank the rest
  // of the document. `rubyAnnotation` is reset on ruby close, on each ruby
  // part transition, AND on every block boundary — so it can never persist
  // past the current block even for malformed (unclosed) ruby.
  let rubyDepth = 0
  let rubyAnnotation = false
  const updateRuby = (tag: string, start: boolean) => {
    if (RUBY_RESET_TAGS.has(tag)) {
      rubyDepth = 0
      rubyAnnotation = false
      return
    }
    if (tag === 'ruby') {
      if (start) rubyDepth++
      else if (rubyDepth > 0) rubyDepth--
      rubyAnnotation = false
    } else if (tag === 'rt' || tag === 'rp') {
      rubyAnnotation = start && rubyDepth > 0
    } else if (tag === 'rb' || tag === 'rtc') {
      rubyAnnotation = false // a base/container part — not an annotation
    }
  }
  // Open tables, innermost last; nested tables attach to the containing cell.
  interface TableCtx {
    table: Table
    row: TableRow | null
    cell: TableCell | null
  }
  const tableStack: TableCtx[] = []
  const topTable = (): TableCtx | null =>
    tableStack.length > 0 ? tableStack[tableStack.length - 1] : null
  const topCell = (): TableCell | null => topTable()?.cell ?? null
  let currentFigure: Figure | null = null
  let inFigcaption = false

  // Drop boundary spaces at the edges of an inline run. Only plain ' ' is
  // trimmed (never '\n' from <br> or preserved pre whitespace), so this only
  // removes separators introduced by collapseWhitespaceNoTrim.
  const trimEdgeSpaces = (inlines: Inline[]) => {
    while (inlines.length > 0) {
      const first = inlines[0]
      if (first.kind === 'image') break
      const t = (first.text ?? '').replace(/^ +/, '')
      if (t === '') {
        inlines.shift()
        continue
      }
      first.text = t
      break
    }
    while (inlines.length > 0) {
      const last = inlines[inlines.length - 1]
      if (last.kind === 'image') break
      const t = trimTrailing(last.text ?? '', ' ')
      if (t === '') {
        inlines.pop()
        continue
      }
      last.text = t
      break
    }
  }

  // Canonicalize: merge adjacent text runs with identical attribution.
  // They arise from separator whitespace nodes and are indistinguishable
  // in any serialized form, so the canonical model keeps them merged.
  // '\n' inlines (the <br> marker) stay separate outside <pre>.
  const mergeInlineRuns = (inlines: Inline[], isPre: boolean) => {
    for (let k = inlines.length - 1; k > 0; k--) {
      const a = inlines[k - 1]
      const b = inlines[k]
      if (a.kind === 'image' || b.kind === 'image') continue
      if (!isPre && (a.text === '\n' || b.text === '\n')) continue
      if (
        a.kind === b.kind &&
        a.href === b.href &&
        a.epubType === b.epubType &&
        STYLE_FLAGS.every((f) => (a[f] === true) === (b[f] === true))
      ) {
        a.text = (a.text ?? '') + (b.text ?? '')
        inlines.splice(k, 1)
      }
    }
  }

  const flush = () => {
    if (!cur) return
    if (cur.inlines) {
      mergeInlineRuns(cur.inlines, cur.kind === 'pre')
      if (cur.kind !== 'pre') trimEdgeSpaces(cur.inlines)
    }
    const empty =
      (!cur.inlines || cur.inlines.length === 0) &&
      (!cur.anchors || cur.anchors.length === 0) &&
      !cur.table &&
      !cur.figure
    if (empty) {
      cur = null
      return
    }
    blocks.push(cur)
    cur = null
  }

  const ensureBlock = (kind: BlockKind, level: number) => {
    if (!cur || cur.kind !== kind || (kind === 'heading' && (cur.level ?? 0) !== level)) {
      flush()
      cur = { kind, inlines: [], anchors: [] }
      if (kind === 'heading') cur.level = level
      if (epubTypeStack.length > 0) {
        cur.epubType = epubTypeStack[epubTypeStack.length - 1].value
      }
      if (pendingAnchors.length > 0) {
        cur.anchors!.push(...pendingAnchors)
        pendingAnchors = []
      }
    }
  }

  const addAnchor = (id: string) => {
    if (!id) return
    if (cur) cur.anchors!.push(id)
    else pendingAnchors.push(id)
  }

  const keepAttrs = opts?.blockAttributes === true
  const applyBlockAttrs = (attrs: Record<string, string>) => {
    if (!keepAttrs || !cur) return
    const a: { class?: string; lang?: string; dir?: string } = {}
    if (attrs['class']) a.class = attrs['class']
    const lang = attrs['lang'] ?? attrs['xml:lang']
    if (lang) a.lang = lang
    if (attrs['dir']) a.dir = attrs['dir']
    if (a.class !== undefined || a.lang !== undefined || a.dir !== undefined) cur.attrs = a
  }

  const addInline = (inline: Inline) => {
    const cell = topCell()
    if (cell) {
      cell.inlines.push(inline)
      return
    }
    if (currentFigure) {
      if (inline.kind === 'image' && !inFigcaption) currentFigure.images.push(inline)
      else currentFigure.caption.push(inline)
      return
    }
    if (cur) cur.inlines!.push(inline)
  }

  // The inline run a text node would be appended to (mirrors addInline's routing).
  const targetInlines = (): Inline[] | null => {
    const cell = topCell()
    if (cell) return cell.inlines
    if (currentFigure) return currentFigure.caption
    if (cur) return cur.inlines ?? null
    return null
  }

  const addInlineText = (text: string, preserve: boolean) => {
    let clean = text
    if (!preserve) {
      clean = collapseWhitespaceNoTrim(text)
      if (clean.startsWith(' ')) {
        // A leading space only separates this run from a previous inline: drop
        // it at the start of a run, or when the previous inline already ends
        // with whitespace (including the '\n' emitted for <br>).
        const target = targetInlines()
        const prev = target && target.length > 0 ? target[target.length - 1] : undefined
        if (!prev) {
          clean = clean.slice(1)
        } else if (prev.kind !== 'image' && /\s$/.test(prev.text ?? '')) {
          clean = clean.slice(1)
        }
      }
    }
    if (clean === '') return
    const inline: Inline = { kind: 'text', text: clean }
    for (const f of STYLE_FLAGS) if (styleDepth[f] > 0) inline[f] = true
    const link = topLink()
    if (link && link.href !== '') {
      inline.kind = 'link'
      inline.href = link.href
      if (link.epubType) inline.epubType = link.epubType
    }
    addInline(inline)
  }

  const onStart = (tag: string, attrs: Record<string, string>) => {
    if (tag === 'script' || tag === 'style' || tag === 'head' || tag === 'noscript') {
      skipDepth++
      return
    }
    if (skipDepth > 0) return
    updateRuby(tag, true)

    if (attrs['id']) addAnchor(attrs['id'])
    if (attrs['name']) addAnchor(attrs['name'])
    if (attrs['epub:type']) {
      epubTypeStack.push({ tag, value: attrs['epub:type'], sameTagDepth: 0 })
    } else {
      const top = epubTypeStack[epubTypeStack.length - 1]
      if (top && top.tag === tag) top.sameTagDepth++
    }

    switch (tag) {
      case 'p':
        if (blockQuoteDepth > 0) ensureBlock('blockquote', blockQuoteDepth)
        else ensureBlock('paragraph', 0)
        applyBlockAttrs(attrs)
        break
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        ensureBlock('heading', Number(tag[1]))
        applyBlockAttrs(attrs)
        break
      case 'li':
        if (listStack.length > 0) listStack[listStack.length - 1].index++
        ensureBlock('list_item', listDepth)
        applyBlockAttrs(attrs)
        if (cur && listStack.length > 0) {
          cur.ordered = listStack[listStack.length - 1].ordered
          cur.listIndex = listStack[listStack.length - 1].index
        }
        break
      case 'ul':
      case 'ol': {
        const ordered = tag === 'ol'
        let start = 1
        if (ordered && attrs['start']) {
          start = atoiSafe(attrs['start'])
          if (start <= 0) start = 1
        }
        listStack.push({ ordered, index: start - 1 })
        listDepth = listStack.length
        break
      }
      case 'br':
        if (!cur) ensureBlock('paragraph', 0)
        addInline({ kind: 'text', text: '\n' })
        break
      case 'img': {
        if (!cur) ensureBlock('paragraph', 0)
        const img: Inline = { kind: 'image', src: resolveRef(attrs['src'] ?? ''), alt: attrs['alt'] ?? '' }
        const imgLink = topLink()
        if (imgLink && imgLink.href !== '') img.href = imgLink.href
        addInline(img)
        break
      }
      case 'a':
        linkStack.push({
          href: attrs['href'] ? resolveRef(attrs['href']) : '',
          epubType: attrs['epub:type'],
        })
        break
      case 'em':
      case 'i':
        styleDepth.emph++
        break
      case 'strong':
      case 'b':
        styleDepth.strong++
        break
      case 'sub':
        styleDepth.sub++
        break
      case 'sup':
        styleDepth.sup++
        break
      case 'blockquote':
        blockQuoteDepth++
        break
      case 'pre':
        preDepth++
        ensureBlock('pre', 0)
        applyBlockAttrs(attrs)
        break
      case 'code':
        styleDepth.code++
        if (!cur) ensureBlock('paragraph', 0)
        break
      case 'hr':
        flush()
        blocks.push({ kind: 'hr' })
        break
      case 'table': {
        const top = topTable()
        if (top && top.cell) {
          // Table inside a cell: attach to the cell, keep parsing into it.
          const nested: Table = { rows: [] }
          ;(top.cell.tables ??= []).push(nested)
          tableStack.push({ table: nested, row: null, cell: null })
        } else if (top) {
          // Table nested outside any cell (malformed): continue in the outer one.
          tableStack.push({ table: top.table, row: null, cell: null })
        } else {
          ensureBlock('table', 0)
          applyBlockAttrs(attrs)
          if (!cur!.table) cur!.table = { rows: [] }
          tableStack.push({ table: cur!.table, row: null, cell: null })
        }
        break
      }
      case 'tr': {
        const top = topTable()
        if (top) {
          const row: TableRow = { cells: [] }
          top.table.rows.push(row)
          top.row = row
          top.cell = null
        }
        break
      }
      case 'td':
      case 'th': {
        const top = topTable()
        if (top) {
          if (!top.row) {
            const row: TableRow = { cells: [] }
            top.table.rows.push(row)
            top.row = row
          }
          const cell: TableCell = { inlines: [], header: tag === 'th' }
          const colspan = atoiSafe(attrs['colspan'] ?? '')
          const rowspan = atoiSafe(attrs['rowspan'] ?? '')
          if (colspan > 1) cell.colspan = colspan
          if (rowspan > 1) cell.rowspan = rowspan
          top.row.cells.push(cell)
          top.cell = cell
        }
        break
      }
      case 'figure':
        ensureBlock('figure', 0)
        applyBlockAttrs(attrs)
        if (!cur!.figure) cur!.figure = { images: [], caption: [] }
        currentFigure = cur!.figure
        break
      case 'figcaption':
        if (!cur || cur.kind !== 'figure') {
          ensureBlock('figure', 0)
          if (!cur!.figure) cur!.figure = { images: [], caption: [] }
        }
        currentFigure = cur!.figure!
        inFigcaption = true
        break
    }
  }

  const onEnd = (tag: string) => {
    if (tag === 'script' || tag === 'style' || tag === 'head' || tag === 'noscript') {
      if (skipDepth > 0) skipDepth--
      return
    }
    if (skipDepth > 0) return
    updateRuby(tag, false)
    const topEt = epubTypeStack[epubTypeStack.length - 1]
    if (topEt && topEt.tag === tag) {
      if (topEt.sameTagDepth > 0) topEt.sameTagDepth--
      else epubTypeStack.pop()
    }
    switch (tag) {
      case 'p':
      case 'li':
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        flush()
        break
      case 'ul':
      case 'ol':
        if (listStack.length > 0) listStack.pop()
        listDepth = listStack.length
        break
      case 'a':
        if (linkStack.length > 0) linkStack.pop()
        break
      case 'em':
      case 'i':
        if (styleDepth.emph > 0) styleDepth.emph--
        break
      case 'strong':
      case 'b':
        if (styleDepth.strong > 0) styleDepth.strong--
        break
      case 'sub':
        if (styleDepth.sub > 0) styleDepth.sub--
        break
      case 'sup':
        if (styleDepth.sup > 0) styleDepth.sup--
        break
      case 'blockquote':
        if (blockQuoteDepth > 0) blockQuoteDepth--
        if (cur && cur.kind === 'blockquote') flush()
        break
      case 'pre':
        if (preDepth > 0) preDepth--
        if (cur && cur.kind === 'pre') flush()
        break
      case 'code':
        if (styleDepth.code > 0) styleDepth.code--
        break
      case 'table':
        tableStack.pop()
        if (tableStack.length === 0 && cur && cur.kind === 'table') flush()
        break
      case 'td':
      case 'th': {
        const top = topTable()
        if (top && top.cell) {
          mergeInlineRuns(top.cell.inlines, false)
          trimEdgeSpaces(top.cell.inlines)
          top.cell = null
        }
        break
      }
      case 'tr': {
        const top = topTable()
        if (top) top.row = null
        break
      }
      case 'figure':
        if (currentFigure) {
          mergeInlineRuns(currentFigure.caption, false)
          trimEdgeSpaces(currentFigure.caption)
        }
        if (cur && cur.kind === 'figure') flush()
        currentFigure = null
        inFigcaption = false
        break
      case 'figcaption':
        inFigcaption = false
        break
    }
  }

  const onText = (raw: string) => {
    if (skipDepth > 0 || rubyAnnotation) return
    if (preDepth === 0 && collapseWhitespace(raw) === '') {
      // Whitespace-only: meaningful only as a separator between inline runs
      // in an already-open inline context (`<em>a</em> <em>b</em>`). It never
      // opens a new block — between blocks it is formatting noise.
      if (cur || topCell() || currentFigure) addInlineText(raw, false)
      return
    }
    if (!cur) {
      if (blockQuoteDepth > 0) ensureBlock('blockquote', blockQuoteDepth)
      else ensureBlock('paragraph', 0)
    }
    addInlineText(raw, preDepth > 0)
  }

  return {
    onStart,
    onEnd,
    onText,
    finish: () => {
      flush()
      return blocks
    },
  }
}

/** Parse an (X)HTML content document into structured blocks. */
export function parseXhtmlBlocks(source: string, opts?: BlockParserOptions): Block[] {
  const parser = createBlockParser(opts)
  walkHtml(source, parser)
  return parser.finish()
}
