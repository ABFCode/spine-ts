// Faithful port of xhtml.go's parseXHTMLBlocks. Spine drives a state machine off
// a streaming HTML tokenizer; we drive the SAME state machine off a DOM pre-order
// walk that emits start/text/end events in document order (token-equivalent).
import type { Block, Inline, Table, TableRow, TableCell, Figure, BlockKind } from './types'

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

export function parseXhtmlBlocks(doc: Document): Block[] {
  const blocks: Block[] = []
  let cur: Block | null = null
  let pendingAnchors: string[] = []
  const listStack: ListState[] = []
  let listDepth = 0
  let emphDepth = 0
  let strongDepth = 0
  const linkStack: string[] = []
  let skipDepth = 0
  let blockQuoteDepth = 0
  let preDepth = 0
  let codeDepth = 0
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
      const t = (last.text ?? '').replace(/ +$/, '')
      if (t === '') {
        inlines.pop()
        continue
      }
      last.text = t
      break
    }
  }

  const flush = () => {
    if (!cur) return
    if (cur.kind !== 'pre' && cur.inlines) trimEdgeSpaces(cur.inlines)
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
    let kind: Inline['kind'] = 'text'
    if (emphDepth > 0) kind = 'emphasis'
    if (strongDepth > 0) kind = 'strong'
    if (codeDepth > 0) kind = 'code'
    const inline: Inline = { kind, text: clean, emph: emphDepth > 0, strong: strongDepth > 0 }
    if (linkStack.length > 0) {
      inline.kind = 'link'
      inline.href = linkStack[linkStack.length - 1]
    }
    addInline(inline)
  }

  const onStart = (tag: string, attrs: Record<string, string>) => {
    if (tag === 'script' || tag === 'style' || tag === 'head' || tag === 'noscript') {
      skipDepth++
      return
    }
    if (skipDepth > 0) return

    if (attrs['id']) addAnchor(attrs['id'])
    if (attrs['name']) addAnchor(attrs['name'])

    switch (tag) {
      case 'p':
        if (blockQuoteDepth > 0) ensureBlock('blockquote', blockQuoteDepth)
        else ensureBlock('paragraph', 0)
        break
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        ensureBlock('heading', Number(tag[1]))
        break
      case 'li':
        if (listStack.length > 0) listStack[listStack.length - 1].index++
        ensureBlock('list_item', listDepth)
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
        const img: Inline = { kind: 'image', src: attrs['src'] ?? '', alt: attrs['alt'] ?? '' }
        if (linkStack.length > 0) img.href = linkStack[linkStack.length - 1]
        addInline(img)
        break
      }
      case 'a':
        if (attrs['href']) linkStack.push(attrs['href'])
        break
      case 'em':
      case 'i':
        emphDepth++
        break
      case 'strong':
      case 'b':
        strongDepth++
        break
      case 'blockquote':
        blockQuoteDepth++
        break
      case 'pre':
        preDepth++
        ensureBlock('pre', 0)
        break
      case 'code':
        codeDepth++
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
        if (emphDepth > 0) emphDepth--
        break
      case 'strong':
      case 'b':
        if (strongDepth > 0) strongDepth--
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
        if (codeDepth > 0) codeDepth--
        break
      case 'table':
        tableStack.pop()
        if (tableStack.length === 0 && cur && cur.kind === 'table') flush()
        break
      case 'td':
      case 'th': {
        const top = topTable()
        if (top && top.cell) {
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
        if (currentFigure) trimEdgeSpaces(currentFigure.caption)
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
    if (skipDepth > 0) return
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

  // Pre-order DOM walk emitting token-equivalent events.
  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 3) {
        onText((child as Text).data)
      } else if (child.nodeType === 1) {
        const el = child as Element
        const tag = el.tagName.toLowerCase()
        const attrs: Record<string, string> = {}
        for (const a of Array.from(el.attributes)) attrs[a.name.toLowerCase()] = a.value
        onStart(tag, attrs)
        walk(el)
        onEnd(tag)
      }
    }
  }

  walk(doc.documentElement)
  flush()
  return blocks
}
