// Block extraction: a state machine over start/text/end events, driven by
// the in-tree streaming tokenizer.
import { resolveSubset } from './doctype'
import { Outline, Tracer, type BlockPlace, type Container, type Trace } from './trace'
import { ELEMENTS, escapeWords, mayBeWords, UNDRAWN } from './strayTags'
import { tokenize, VOID_ELEMENTS } from './tokenizer'
import { epubTypeNames, epubTypeOf, posixDir, resolvePath, trimTrailing } from './util'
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
   * Populate `block.attrs` (class/lang/dir/style) from each block's element —
   * for publisher-styling heuristics, per-element TTS language, and RTL
   * runs. Off by default to keep block payloads lean.
   */
  blockAttributes?: boolean
}

/** Collapse the 5 ASCII whitespace chars to single spaces + trim (matches Go collapseWhitespace). */
export function collapseWhitespace(s: string): string {
  return collapseWhitespaceNoTrim(s).trim()
}

// Collapse without trimming: a text run's leading/trailing whitespace is the
// separator between it and an adjacent inline element (`what <em>are</em> you`),
// so it must survive collapsing. Boundary spaces are dropped later — at block
// start (addInlineText) and block end (flush).
// Only what has to change is matched: single spaces are most of a text.
function collapseWhitespaceNoTrim(s: string): string {
  // half of all texts are short, and to begin a search takes longer than to look
  if (s.length <= 32) {
    let i = 0
    for (let was = 0, c = 0; i < s.length; i++, was = c) {
      c = s.charCodeAt(i)
      if (c <= 32 && (c !== 32 || was === 32)) break
    }
    if (i === s.length) return s
    if (i === 0 && s === '\n') return ' '
  }
  return s.replace(/[\t\n\r\f][\t\n\r\f ]*| [\t\n\r\f ]+/g, ' ')
}

const isSpace = (letter: string | undefined): boolean => letter !== undefined && ' \t\n\r\f'.includes(letter)

/** Nothing but white space: what `trim` leaves empty, mostly known from the first letter. */
function isBlank(s: string): boolean {
  const first = s.charCodeAt(0)
  return !(first > 32 && first < 128) && s.trim() === ''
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

// Containers with no Block kind of their own: they only separate text. Inside
// a run that cannot hold blocks (heading, pre) they become a line break.
const GENERIC_BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'aside', 'nav', 'header', 'footer', 'main', 'address', 'center',
  'dl', 'dt', 'dd', 'details', 'summary', 'dialog', 'fieldset', 'legend', 'form', 'hgroup', 'search',
  'menu', 'dir',
])

// Every tag whose start and end bound a block of text.
const BLOCK_TAGS = new Set([
  ...GENERIC_BLOCK_TAGS,
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'hr', 'table', 'figure',
])

// Figure content that is a block in its own right rather than caption text.
const FIGURE_BREAKOUT_TAGS = new Set(['pre', 'blockquote', 'table'])

// Everything that reads a table recurses into its cells' tables.
const MAX_TABLE_DEPTH = 100
/** Readers nest their elements as deep as a level says. */
const MAX_LEVEL = 100

/** Elements whose text is not shown. */
const HIDDEN_TAGS = new Set(['script', 'style', 'noscript', 'iframe', 'epub:case'])

// All of these in one table: every tag of a book is looked up, twice.
const [IS_BLOCK, IS_GENERIC, IS_HIDDEN, IS_BREAKOUT, IS_ELEMENT, IS_VOID] = [1, 2, 4, 8, 16, 32]
const TAG_KINDS = new Map<string, number>()
for (const [kind, tags] of [[IS_BLOCK, BLOCK_TAGS], [IS_GENERIC, GENERIC_BLOCK_TAGS], [IS_HIDDEN, HIDDEN_TAGS], [IS_BREAKOUT, FIGURE_BREAKOUT_TAGS], [IS_ELEMENT, ELEMENTS], [IS_VOID, VOID_ELEMENTS]] as const) {
  for (const tag of tags) TAG_KINDS.set(tag, (TAG_KINDS.get(tag) ?? 0) | kind)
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
  step: 1 | -1
  /** Items of a list that counts down to 1: numbered when it ends. */
  items?: { item: Block; value?: number; around?: Container }[]
}

export interface BlockParser {
  /** `kind`: for a caller that has looked it up already. */
  onStart(tag: string, attrs: Record<string, string>, kind?: number): void
  onEnd(tag: string, kind?: number): void
  onText(raw: string): void
  finish(): Block[]
}

/**
 * The event-driven block state machine. Exposed separately from
 * parseXhtmlBlocks so alternative event sources (e.g. the DOM-walk
 * reference used in differential tests) can drive the same machine.
 */
export function createBlockParser(opts?: BlockParserOptions, tracer?: Outline): BlockParser {
  const baseHref = opts?.baseHref ?? ''
  const baseDir = baseHref ? posixDir(baseHref) : ''
  const resolveRef = (href: string): string => {
    href = href.trim()
    if (!baseHref || href === '') return href
    return href.startsWith('#') ? baseHref + href : resolvePath(baseDir, href)
  }

  const blocks: Block[] = []
  let cur: Block | null = null
  const keepAttrs = opts?.blockAttributes === true
  /** Open elements such as `<div class>` that text can stand in directly. */
  /** With the language and direction that hold in it. */
  const containers: { tag: string; attrs: Record<string, string>; lang: string | undefined; dir: string | undefined }[] = []
  const NONE: Record<string, string> = {}
  /** In XHTML `xml:lang` says more than `lang`. */
  const enterContainer = (tag: string, attrs: Record<string, string>, isList: boolean) => {
    const around = containers.length === 0 ? undefined : containers[containers.length - 1]
    // text that stands in a list itself has no class of it
    containers.push({ tag, attrs: isList ? NONE : attrs, lang: attrs['xml:lang'] ?? attrs['lang'] ?? around?.lang, dir: attrs['dir'] ?? around?.dir })
  }
  let pendingAnchors: string[] = []
  /** The last ids of the open block, with no content after them. */
  let closingAnchors = 0
  let hasContent = false
  /** Where ids came from that no block has taken yet. */
  let moved: { block: Block; ids: string[] } | null = null
  let movedIn: { block: Block; ids: string[] } | null = null // what the open block took over
  const listStack: ListState[] = []
  const styleDepth: Record<StyleFlag, number> = { emph: 0, strong: 0, code: 0, sub: 0, sup: 0 }
  // One entry per open <a>; href '' for anchor-only <a name> so pops balance.
  const linkStack: { href: string; epubType?: string; hadContent: boolean }[] = []
  /** Languages of words in a text, for the new API: `sameTag` counts as for `epubTypeStack`. */
  const languages: { tag: string; language: string; sameTag: number }[] = []
  const topLink = (): { href: string; epubType?: string; hadContent: boolean } | null =>
    linkStack.length > 0 ? linkStack[linkStack.length - 1] : null
  // epub:type context (footnote/endnote/noteref...): nearest enclosing value.
  // sameTagDepth counts nested same-name elements WITHOUT their own
  // epub:type, so their end tags don't pop this entry early.
  const epubTypeStack: { tag: string; value: string; sameTagDepth: number }[] = []
  let skipDepth = 0
  let inHead = false
  /** The body, or anything that belongs there, has begun. */
  let inBody = false
  let typeNames = ['epub:type']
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
    if (rubyDepth === 0 && !rubyAnnotation && tag !== 'ruby') return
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
    /** The cell this table sits in, for content outside its own cells. */
    outerCell: TableCell | null
    /** Until its first row, or its end, fixes its place in that cell's text. */
    unplaced?: boolean
    /** What was on where the open cell began. */
    styles?: Record<StyleFlag, number>
  }
  const tableStack: TableCtx[] = []
  const topTable = (): TableCtx | null =>
    tableStack.length > 0 ? tableStack[tableStack.length - 1] : null
  // Innermost OPEN cell: a nested table's caption belongs to the cell around it.
  const topCell = (): TableCell | null => topTable()?.cell ?? topTable()?.outerCell ?? null
  // The text before a table is made final when the table is placed, so that the
  // count stays true, and only the text after it is still open.
  const finishCellText = (cell: TableCell) => {
    const open = cell.inlines.splice(cell.tablesAt?.at(-1) ?? 0)
    mergeInlineRuns(open, false)
    trimEdgeSpaces(open)
    for (const inline of open) cell.inlines.push(inline)
  }
  const placeTable = (ctx: TableCtx) => {
    const cell = ctx.outerCell
    if (!cell || !ctx.unplaced) return
    finishCellText(cell)
    ;(cell.tablesAt ??= []).push(cell.inlines.length)
    ctx.unplaced = false
  }
  let currentFigure: Figure | null = null
  let inFigcaption = false
  let figureDepth = 0
  // Open FIGURE_BREAKOUT_TAGS inside a figure: their content is ordinary blocks.
  let figureSuspended = 0
  // A block boundary was crossed inside a run that cannot be split (cell,
  // caption, heading, pre): the next content starts on a new line.
  let pendingBreak = false

  // Drop boundary spaces at the edges of an inline run. Only plain ' ' is
  // trimmed (never '\n' from <br> or preserved pre whitespace), so this only
  // removes separators introduced by collapseWhitespaceNoTrim. The first line of
  // a <pre> in a cell keeps its indent.
  const verbatim = new WeakSet<Inline>()
  const trimEdgeSpaces = (inlines: Inline[]) => {
    while (inlines.length > 0) {
      const first = inlines[0]
      if (first.kind === 'image' || (first.kind === 'link' && !first.text) || verbatim.has(first)) break
      const t = first.text?.startsWith(' ') ? first.text.replace(/^ +/, '') : (first.text ?? '')
      if (t === '') {
        inlines.shift()
        continue
      }
      first.text = t
      break
    }
    while (inlines.length > 0) {
      const last = inlines[inlines.length - 1]
      if (last.kind === 'image' || (last.kind === 'link' && !last.text)) break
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
    if (inlines.length < 2) return
    const isSame = (a: Inline, b: Inline) =>
      a.kind !== 'image' &&
      b.kind !== 'image' &&
      (isPre || (a.text !== '\n' && b.text !== '\n')) &&
      a.kind === b.kind &&
      a.href === b.href &&
      a.epubType === b.epubType &&
      (a as Inline & { lang?: string }).lang === (b as Inline & { lang?: string }).lang &&
      a.emph === b.emph && a.strong === b.strong && a.code === b.code && a.sub === b.sub && a.sup === b.sup
    // in place, and in one pass: a paragraph can have a million runs
    let kept = 0
    for (let k = 1; k < inlines.length; k++) {
      if (isSame(inlines[kept], inlines[k])) inlines[kept].text = (inlines[kept].text ?? '') + (inlines[k].text ?? '')
      else inlines[++kept] = inlines[k]
    }
    if (inlines.length > 0) inlines.length = kept + 1
  }

  /** Number a reversed list, now that its length is known. */
  const countDown = (list: ListState | undefined) => {
    let index = list?.items?.length ?? 0
    for (const { item, value, around } of list?.items ?? []) {
      index = value ?? index
      if (around) around.number = index
      item.listIndex = index--
    }
  }

  let isOver = false
  const flush = () => {
    pendingBreak = false
    if (!cur) return
    if (cur.inlines) {
      mergeInlineRuns(cur.inlines, cur.kind === 'pre')
      if (cur.kind !== 'pre') trimEdgeSpaces(cur.inlines)
      // a list that grew has room for 17, and there is one for every paragraph
      if (cur.inlines.length < 12) cur.inlines = cur.inlines.slice()
    }
    // nothing but ids that came from the block before: they go on
    if (movedIn && !cur.inlines?.length && !cur.table && !cur.figure && cur.anchors!.length === movedIn.ids.length) {
      moved = movedIn
      pendingAnchors = cur.anchors! // not a copy: a thousand empty blocks may follow
      cur = null
      tracer?.drop()
      return
    }
    const empty =
      (!cur.inlines || cur.inlines.length === 0) &&
      (!cur.anchors || cur.anchors.length === 0) &&
      !cur.table &&
      !cur.figure
    if (empty) {
      cur = null
      tracer?.drop()
      return
    }
    // An empty `<a id>` that ends a paragraph marks what follows it; one that
    // ends a heading marks the heading.
    if (closingAnchors > 0 && cur.kind !== 'heading' && !cur.table && !cur.figure) {
      const ids = cur.anchors!.splice(-closingAnchors)
      moved = { block: cur, ids }
      pendingAnchors = [...ids, ...pendingAnchors]
    }
    closingAnchors = 0
    blocks.push(cur)
    tracer?.close(isOver)
    cur = null
  }

  const openBlock = (kind: BlockKind, level = 0): Block => {
    flush()
    const block: Block = { kind, inlines: [], anchors: pendingAnchors }
    pendingAnchors = []
    closingAnchors = 0
    hasContent = false
    movedIn = moved
    moved = null
    if (kind === 'heading') block.level = level
    if (kind === 'blockquote') block.level = Math.min(blockQuoteDepth, MAX_LEVEL)
    if (epubTypeStack.length > 0) {
      block.epubType = epubTypeStack[epubTypeStack.length - 1].value
    }
    cur = block
    tracer?.begin()
    return block
  }

  const closeFigure = () => {
    if (currentFigure) {
      mergeInlineRuns(currentFigure.caption, false)
      trimEdgeSpaces(currentFigure.caption)
    }
    flush()
    currentFigure = null
    inFigcaption = false
    if (figureDepth === 0) figureSuspended = 0
  }

  const openFigure = () => {
    closeFigure()
    currentFigure = { images: [], caption: [] }
    openBlock('figure').figure = currentFigure
  }

  const isEmptyFigure = (figure: Figure | null): boolean =>
    figure !== null && figure.images.length === 0 && figure.caption.length === 0

  /** A block for content that arrives without an element that names one. */
  const ensureBlock = () => {
    if (cur) return
    if (figureDepth > 0 && figureSuspended === 0) openFigure()
    else {
      openBlock(blockQuoteDepth > 0 ? 'blockquote' : 'paragraph')
      if (containers.length > 0) applyBlockAttrs(containers[containers.length - 1].attrs)
    }
  }

  // Drop the open block, which never received content; its ids move to the next.
  const dissolve = () => {
    pendingAnchors = cur?.anchors ?? [] // ids only wait here while no block is open
    cur = null
    tracer?.drop()
  }

  /**
   * Cross a block-level tag. Ends the open block, unless the parser is inside
   * something that cannot be split; returns true in that case, meaning the
   * tag must not open a block of its own.
   */
  const boundary = (tag: string, kind: number, start: boolean): boolean => {
    const inTable = tableStack.length > 0
    const breakout = figureDepth > 0 && !inFigcaption && !inTable && (kind & IS_BREAKOUT) !== 0
    if (inTable || (currentFigure && !breakout)) {
      pendingBreak = true
      return true
    }
    if (breakout && start) {
      figureSuspended++
      if (isEmptyFigure(currentFigure)) dissolve()
      closeFigure()
      return false
    }
    const blank = cur?.inlines?.length === 0
    if (cur && kind & IS_GENERIC) {
      // `<li><p>` and `<h1><p>`: the item or heading is the block
      if (blank && (cur.kind === 'list_item' || cur.kind === 'heading')) {
        if (start && (tag === 'p' || cur.kind === 'list_item')) tracer?.narrow()
        return true
      }
      // a <p> after heading text means the heading was never closed
      if (cur.kind === 'pre' || (cur.kind === 'heading' && tag !== 'p')) {
        pendingBreak = true
        return true
      }
    }
    if (start && blank && cur?.kind === 'list_item') dissolve()
    flush()
    return false
  }

  const addAnchor = (id: string) => {
    if (!id) return
    if (cur) {
      cur.anchors!.push(id)
      if (hasContent) closingAnchors++
    } else pendingAnchors.push(id)
  }

  let hasOwnAttrs = false
  const applyBlockAttrs = (attrs: Record<string, string>) => {
    if (!keepAttrs || !cur) return
    const { class: className, style, dir: ownDir } = attrs
    const ownLang = attrs['xml:lang'] ?? attrs['lang']
    hasOwnAttrs = !!className || !!style || !!ownLang || !!ownDir
    // language and direction hold for all that an element contains
    const around = containers.length === 0 ? undefined : containers[containers.length - 1]
    const lang = ownLang ?? around?.lang
    const dir = ownDir ?? around?.dir
    if (!className && !style && !lang && !dir) return
    const a: { class?: string; lang?: string; dir?: string; style?: string } = {}
    if (className) a.class = className
    if (style) a.style = style
    if (lang) a.lang = lang // an empty one says that it is not known
    if (dir) a.dir = dir
    cur.attrs = a
  }

  // Turn a crossed boundary into the '\n' run <br> would have produced.
  const breakLine = () => {
    pendingBreak = false
    const run = targetInlines()
    const last = run?.[run.length - 1]
    if (!run || !last) return
    if (last.kind !== 'image') {
      if (preDepth === 0) last.text = trimTrailing(last.text ?? '', ' ')
      if (last.text?.endsWith('\n')) return
    }
    run.push({ kind: 'text', text: '\n' })
  }

  const addInline = (inline: Inline) => {
    const link = topLink()
    if (link?.href) link.hadContent = true
    const isShown = inline.kind === 'image' || !isBlank(inline.text ?? '')
    if (isShown || inline.text === '\n') hasContent = true
    if (isShown) closingAnchors = 0
    if (currentFigure && inline.kind === 'image' && !inFigcaption && tableStack.length === 0) {
      currentFigure.images.push(inline)
      return
    }
    if (pendingBreak) breakLine()
    targetInlines()?.push(inline)
  }

  // The inline run content is appended to. Table content outside any cell is
  // caption text and stays with the table block, even inside a figure.
  const targetInlines = (): Inline[] | null => {
    const cell = topCell()
    if (cell) return cell.inlines
    if (currentFigure && tableStack.length === 0) return currentFigure.caption
    return cur?.inlines ?? null
  }

  const addInlineText = (text: string, preserve: boolean) => {
    let clean = text
    if (preserve) {
      if (clean.startsWith('\n')) pendingBreak = false
    } else {
      clean = collapseWhitespaceNoTrim(text)
      if (pendingBreak && clean.charCodeAt(0) === 32) clean = clean.slice(1)
      if (clean.charCodeAt(0) === 32) {
        // A leading space only separates this run from a previous inline: drop
        // it at the start of a run, or when the previous inline already ends
        // with whitespace (including the '\n' emitted for <br>).
        const target = targetInlines()
        const prev = target && target.length > 0 ? target[target.length - 1] : undefined
        if (!prev) {
          clean = clean.slice(1)
        } else if (prev.kind !== 'image' && isSpace((prev.text ?? '').at(-1))) {
          clean = clean.slice(1)
        }
      }
    }
    if (clean === '') return
    const inline: Inline = { kind: 'text', text: clean }
    if (styleDepth.emph > 0) inline.emph = true
    if (styleDepth.strong > 0) inline.strong = true
    if (styleDepth.code > 0) inline.code = true
    if (styleDepth.sub > 0) inline.sub = true
    if (styleDepth.sup > 0) inline.sup = true
    if (languages.length > 0) (inline as Inline & { lang?: string }).lang = languages[languages.length - 1].language
    const link = topLink()
    if (link && link.href !== '') {
      inline.kind = 'link'
      inline.href = link.href
      if (link.epubType) inline.epubType = link.epubType
    }
    if (preserve && cur?.kind !== 'pre') verbatim.add(inline)
    addInline(inline)
  }

  const addImage = (src: string, alt: string): Inline => {
    ensureBlock()
    const img: Inline = { kind: 'image', src: resolveRef(src), alt: collapseWhitespace(alt) }
    const link = topLink()
    if (link && link.href !== '') img.href = link.href
    addInline(img)
    return img
  }

  // A drawing often only frames a picture. Its title and description are the
  // picture's; in a drawing without one they are text like the rest.
  let drawing: { depth: number; label: string; words: string[]; inWords: boolean; hidden: number; hasText?: boolean; first?: Inline } | undefined
  /** The picture whose element is open, and the words in it. */
  let picture: { image: Inline; words: string[] } | undefined
  const joined = (...words: string[]): string => [...new Set(words.map((word) => collapseWhitespace(word)).filter(Boolean))].join('. ')
  /** A label of a drawing and what stands beside it in there are two things. */
  const setApart = () => {
    if (drawing?.hasText) addInlineText(' ', false)
    if (drawing) drawing.hasText = true
  }
  const release = (words: string[]) => {
    for (const word of words.splice(0)) {
      if (word.trim() !== '') ensureBlock()
      else if (!cur) continue
      setApart()
      addInlineText(word, preDepth > 0)
    }
  }
  const endPicture = () => {
    if (!picture) return
    picture.image.alt = joined(picture.image.alt ?? '', ...picture.words)
    picture = undefined
  }
  const endDrawing = () => {
    if (!drawing) return
    endPicture()
    const { first, label, words } = drawing
    if (first) first.alt = joined(label, ...words, first.alt ?? '')
    else release(words)
    drawing = undefined
  }
  const startInDrawing = (tag: string, attrs: Record<string, string>) => {
    if (tag === 'svg') {
      if (drawing) drawing.depth++
      else drawing = { depth: 1, label: attrs['aria-label'] ?? '', words: [], inWords: false, hidden: 0 }
    } else if (!drawing) return
    else if (tag === 'title' || tag === 'desc') {
      drawing.inWords = true
      ;(picture ?? drawing).words.push('')
    } else if (UNDRAWN.has(tag)) drawing.hidden++
    else if (BLOCK_TAGS.has(tag)) {
      drawing.inWords = false // left open
      if (!drawing.first) release(drawing.words)
    } else if (tag === 'image' && drawing.hidden === 0) {
      endPicture()
      const src = attrs['href'] ?? attrs['xlink:href'] ?? ''
      if (src.trim() === '' || src.startsWith('#')) return
      picture = { image: addImage(src, attrs['aria-label'] ?? ''), words: [] }
      drawing.first ??= picture.image
    }
  }
  const endInDrawing = (tag: string) => {
    if (!drawing) return
    if (tag === 'title' || tag === 'desc') drawing.inWords = false
    else if (tag === 'image') endPicture()
    else if (UNDRAWN.has(tag) && drawing.hidden > 0) drawing.hidden--
    else if (tag === 'svg' && --drawing.depth === 0) endDrawing()
  }

  // `<p>x<sup>2</p>`: unlike bold, these end with the block that they began in.
  const raised: { tag: string; sub: number; sup: number }[] = []
  const endRaised = (tag: string) => {
    for (let at = raised.length - 1; at >= Math.max(0, raised.length - 50); at--) {
      if (raised[at].tag !== tag) continue
      styleDepth.sub = Math.min(styleDepth.sub, raised[at].sub)
      styleDepth.sup = Math.min(styleDepth.sup, raised[at].sup)
      raised.length = at
      return
    }
  }

  const onStart = (tag: string, attrs: Record<string, string>, kind = TAG_KINDS.get(tag) ?? 0) => {
    const isBlock = (kind & IS_BLOCK) !== 0
    if (tag === 'html') typeNames = epubTypeNames(attrs)
    if (tag === 'head' && !inBody) inHead = true
    if (skipDepth === 0 && (isBlock || tag === 'body' || tag === 'svg')) {
      // `</head>` may be missing
      inBody = true
      inHead = false
    }
    if (kind & IS_HIDDEN || (tag === 'title' && !inBody)) {
      if (tag === 'iframe' && skipDepth === 0 && !inHead && attrs['id']) addAnchor(attrs['id'])
      skipDepth++
      return
    }
    if (skipDepth > 0 || inHead) return
    startInDrawing(tag, attrs)
    if (isBlock) {
      if (tag === 'p' && raised.length > 0 && raised[raised.length - 1].tag === 'p') endRaised('p')
      raised.push({ tag, sub: styleDepth.sub, sup: styleDepth.sup })
    }
    updateRuby(tag, true)
    // Before the ids: an id on this element names what follows, not the block
    // that was still open.
    const contained = isBlock && boundary(tag, kind, true)

    if (keepAttrs && (tag === 'blockquote' || kind & IS_GENERIC) && tag !== 'p') enterContainer(tag, attrs, false)
    if (keepAttrs && (tag === 'ul' || tag === 'ol')) enterContainer(tag, attrs, true)
    if (attrs['id']) addAnchor(attrs['id'])
    if (attrs['name'] && attrs['name'] !== attrs['id']) addAnchor(attrs['name'])
    if (tracer && !isBlock) {
      const language = attrs['xml:lang'] ?? attrs['lang']
      const top = languages[languages.length - 1]
      if (language && !(kind & IS_VOID) && tag !== 'body' && tag !== 'html') languages.push({ tag, language, sameTag: 0 })
      else if (top?.tag === tag) top.sameTag++
    }
    const epubType = epubTypeOf(attrs, typeNames)
    if (epubType) {
      epubTypeStack.push({ tag, value: epubType, sameTagDepth: 0 })
      if (contained && cur?.kind === 'list_item') cur.epubType = epubType
    } else if (epubTypeStack.length > 0) {
      const top = epubTypeStack[epubTypeStack.length - 1]
      if (top.tag === tag) top.sameTagDepth++
    }

    switch (tag) {
      case 'p':
        if (!contained) openBlock(blockQuoteDepth > 0 ? 'blockquote' : 'paragraph')
        else if (cur?.kind !== 'list_item' || hasOwnAttrs) break
        applyBlockAttrs(attrs)
        break
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
      case 'h6':
        if (contained) break
        openBlock('heading', Number(tag[1]))
        applyBlockAttrs(attrs)
        break
      case 'li': {
        const list = listStack[listStack.length - 1]
        const isNumbered = /^\s*[+-]?\d{1,9}\s*$/.test(attrs['value'] ?? '')
        if (list) list.index = isNumbered ? Number(attrs['value']) : list.index + list.step
        const around = tracer?.enter('item', attrs, list && { number: list.index })
        if (contained) break
        const item = openBlock('list_item')
        applyBlockAttrs(attrs)
        if (list) {
          item.level = Math.min(listStack.length, MAX_LEVEL)
          item.ordered = list.ordered
          item.listIndex = list.index
          list.items?.push({ item, value: isNumbered ? list.index : undefined, around })
        }
        break
      }
      case 'ul':
      case 'ol': {
        const ordered = tag === 'ol'
        const start = ordered && /^\s*[+-]?\d{1,9}\s*$/.test(attrs['start'] ?? '') ? Number(attrs['start']) : undefined
        const step = ordered && attrs['reversed'] !== undefined ? -1 : 1
        tracer?.enter('list', attrs, { isOrdered: ordered })
        listStack.push({ ordered, index: (start ?? 1) - step, step, ...(step === -1 && start === undefined ? { items: [] } : {}) })
        break
      }
      case 'br':
        ensureBlock()
        addInline({ kind: 'text', text: '\n' })
        break
      case 'img':
        addImage(attrs['src'] ?? '', attrs['alt'] ?? '')
        break
      case 'a':
        linkStack.push({
          href: attrs['href'] ? resolveRef(attrs['href']) : '',
          epubType,
          hadContent: false,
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
        tracer?.enter('quote', attrs)
        break
      case 'pre':
        preDepth++
        if (contained) break
        openBlock('pre')
        applyBlockAttrs(attrs)
        break
      case 'code':
        styleDepth.code++
        break
      case 'hr':
        if (!contained) {
          blocks.push({ kind: 'hr' })
          tracer?.single()
        }
        break
      case 'table': {
        const top = topTable()
        if (top && top.cell && tableStack.length < MAX_TABLE_DEPTH) {
          // Table inside a cell: attach to the cell, keep parsing into it.
          const nested: Table = { rows: [] }
          ;(top.cell.tables ??= []).push(nested)
          tableStack.push({ table: nested, row: null, cell: null, outerCell: top.cell, unplaced: true })
        } else if (top) {
          // Nested outside any cell (malformed), or absurdly deep: continue in
          // the outer one.
          placeTable(top)
          tableStack.push({ table: top.table, row: null, cell: null, outerCell: top.outerCell })
        } else {
          const table: Table = { rows: [] }
          openBlock('table').table = table
          applyBlockAttrs(attrs)
          tableStack.push({ table, row: null, cell: null, outerCell: null })
        }
        break
      }
      case 'tr': {
        const top = topTable()
        if (top) {
          const row: TableRow = { cells: [] }
          placeTable(top)
          tracer?.endCaption()
          tracer?.endCell(top.cell)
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
          startCellStyles(top)
          if (!top.row) {
            const row: TableRow = { cells: [] }
            placeTable(top)
            top.table.rows.push(row)
            top.row = row
          }
          const cell: TableCell = { inlines: [], header: tag === 'th' }
          const colspan = atoiSafe(attrs['colspan'] ?? '')
          const rowspan = atoiSafe(attrs['rowspan'] ?? '')
          if (colspan > 1) cell.colspan = colspan
          if (rowspan > 1) cell.rowspan = rowspan
          tracer?.endCaption()
          tracer?.endCell(top.cell)
          tracer?.startCell(cell)
          top.row.cells.push(cell)
          top.cell = cell
          pendingBreak = false
        }
        break
      }
      case 'figure':
        if (tableStack.length > 0) break // part of the cell
        figureDepth++
        if (isEmptyFigure(currentFigure)) {
          tracer?.narrow() // the one before is a wrapper around this one
          break
        }
        openFigure()
        applyBlockAttrs(attrs)
        break
      case 'figcaption':
        if (currentFigure || tableStack.length > 0) pendingBreak = true
        else openFigure()
        if (tableStack.length === 0) {
          inFigcaption = true
          tracer?.startCaption()
        }
        break
      case 'caption': {
        const top = topTable()
        if (top) startCellStyles(top)
        if (tableStack.length === 1) tracer?.startCaption()
        pendingBreak = true
        break
      }
    }
    if (isBlock) tracer?.setBorder()
  }

  // Bold and the like that begin in a cell or caption end with it, and its tags do not
  // end those around it.
  const endStyle = (flag: StyleFlag) => {
    if (styleDepth[flag] > (topTable()?.styles?.[flag] ?? 0)) styleDepth[flag]--
  }
  const endCellStyles = (table: TableCtx) => {
    if (table.styles) Object.assign(styleDepth, table.styles)
    table.styles = undefined
  }
  const startCellStyles = (table: TableCtx) => {
    endCellStyles(table)
    table.styles = { ...styleDepth }
  }

  const resumeFigure = () => {
    if (figureSuspended > 0 && !inFigcaption && tableStack.length === 0) figureSuspended--
  }

  const onEnd = (tag: string, kind = TAG_KINDS.get(tag) ?? 0) => {
    const isBlock = (kind & IS_BLOCK) !== 0
    if (tag === 'head') inHead = false
    if (kind & IS_HIDDEN || (tag === 'title' && !inBody)) {
      if (skipDepth > 0) skipDepth--
      return
    }
    if (skipDepth > 0 || inHead) return
    if (keepAttrs && (tag === 'blockquote' || tag === 'ul' || tag === 'ol' || kind & IS_GENERIC)) {
      // most often the last one; a stray end tag must not search them all
      for (let at = containers.length - 1; at >= Math.max(0, containers.length - 50); at--) {
        if (containers[at].tag !== tag) continue
        containers.length = at
        break
      }
    }
    endInDrawing(tag)
    if (isBlock) endRaised(tag)
    updateRuby(tag, false)
    if (languages.length > 0) {
      const top = languages[languages.length - 1]
      if (top.tag === tag && top.sameTag-- === 0) languages.pop()
    }
    // asked first: item -1 of an empty list is slow to look for, and this is every tag
    if (epubTypeStack.length > 0) {
      const top = epubTypeStack[epubTypeStack.length - 1]
      if (top.tag === tag && top.sameTagDepth-- === 0) epubTypeStack.pop()
    }
    // tables and figures close themselves below
    if (isBlock && tag !== 'table' && tag !== 'figure') boundary(tag, kind, false)
    if (tracer) {
      if (tag === 'li') tracer.leave('item')
      else if (tag === 'ul' || tag === 'ol') tracer.leave('list')
      else if (tag === 'blockquote') tracer.leave('quote')
    }
    switch (tag) {
      case 'ul':
      case 'ol': {
        countDown(listStack.pop())
        break
      }
      case 'a':
        if (linkStack.length > 0) {
          const link = linkStack.pop()!
          if (link.href !== '' && !link.hadContent) {
            ensureBlock()
            addInline({
              kind: 'link',
              text: '',
              href: link.href,
              ...(link.epubType && { epubType: link.epubType }),
            })
          }
        }
        break
      case 'em':
      case 'i':
        endStyle('emph')
        break
      case 'strong':
      case 'b':
        endStyle('strong')
        break
      case 'sub':
        endStyle('sub')
        break
      case 'sup':
        endStyle('sup')
        break
      case 'blockquote':
        if (blockQuoteDepth > 0) blockQuoteDepth--
        resumeFigure()
        break
      case 'pre':
        if (preDepth > 0) preDepth--
        resumeFigure()
        break
      case 'code':
        endStyle('code')
        break
      case 'table': {
        const closed = tableStack.pop()
        if (closed) {
          tracer?.endCell(closed.cell)
          endCellStyles(closed)
          placeTable(closed)
        }
        if (tableStack.length > 0) {
          pendingBreak = true
          break
        }
        flush()
        resumeFigure()
        pendingBreak = currentFigure !== null
        break
      }
      case 'td':
      case 'th': {
        const top = topTable()
        if (top && top.cell) {
          endCellStyles(top)
          tracer?.endCell(top.cell)
          const { inlines, tablesAt } = top.cell
          finishCellText(top.cell)
          if (tablesAt?.every((at) => at >= inlines.length)) delete top.cell.tablesAt
          top.cell = null
          pendingBreak = false
        }
        break
      }
      case 'tr': {
        const top = topTable()
        if (top) top.row = null
        break
      }
      case 'figure':
        if (tableStack.length > 0) break
        if (figureDepth > 0) figureDepth--
        closeFigure()
        break
      case 'figcaption':
        pendingBreak = true
        if (tableStack.length > 0) break
        inFigcaption = false
        tracer?.endCaption()
        if (figureDepth === 0) closeFigure() // no enclosing figure to end it
        break
      case 'caption': {
        const top = topTable()
        if (top) endCellStyles(top)
        if (tableStack.length === 1) tracer?.endCaption()
        pendingBreak = true
        break
      }
    }
    if (isBlock) tracer?.setBorder()
  }

  const onText = (raw: string) => {
    if (skipDepth > 0 || inHead || rubyAnnotation) return
    if (drawing?.inWords) {
      const { words } = picture ?? drawing
      words[words.length - 1] = (words[words.length - 1] ?? '') + raw
      return
    }
    if (drawing && !drawing.first && drawing.words.length > 0) {
      // the space between two of them waits as they do
      if (raw.trim() === '') return void (drawing.words[drawing.words.length - 1] += raw)
      release(drawing.words)
      setApart()
    } else if (drawing) drawing.hasText = true
    if (preDepth === 0 && isBlank(raw)) {
      // Whitespace-only: meaningful only as a separator between inline runs
      // in an already-open inline context (`<em>a</em> <em>b</em>`). It never
      // opens a new block — between blocks it is formatting noise.
      if (cur || topCell() || currentFigure) addInlineText(raw, false)
      return
    }
    ensureBlock()
    addInlineText(raw, preDepth > 0)
  }

  return {
    onStart,
    onEnd,
    onText,
    finish: () => {
      endDrawing() // never closed
      isOver = true
      for (const ctx of tableStack) placeTable(ctx) // never closed
      closeFigure()
      listStack.forEach(countDown) // never closed
      if (moved) {
        // nothing follows
        for (const id of moved.ids) moved.block.anchors!.push(id)
        pendingAnchors = pendingAnchors.slice(moved.ids.length)
        moved = null
      }
      if (pendingAnchors.length > 0) {
        openBlock('paragraph')
        flush()
      }
      tracer?.finish()
      return blocks
    },
  }
}

/** Parse an (X)HTML content document into structured blocks. */
export function parseXhtmlBlocks(source: string, opts?: BlockParserOptions): Block[] {
  return readBlocks(source, opts).blocks
}

/** The same blocks, and where each of them stands in the source. */
export function traceXhtmlBlocks(source: string, opts?: BlockParserOptions): { blocks: Block[]; trace: Trace } {
  const { blocks, outline, source: text } = readBlocks(source, opts, 'trace')
  return { blocks, trace: { source: text, places: outline!.places, cells: outline!.cells } }
}

/** The same blocks, and the lists, items, and quotations that each is in. */
export function outlineXhtmlBlocks(source: string, opts?: BlockParserOptions): { blocks: Block[]; places: BlockPlace[] } {
  const { blocks, outline } = readBlocks(source, opts, 'outline')
  return { blocks, places: outline!.places }
}

function readBlocks(source: string, opts: BlockParserOptions | undefined, more?: 'outline' | 'trace'): { blocks: Block[]; outline?: Outline | undefined; source: string } {
  source = resolveSubset(source)
  if (more === 'trace') source = source.replace(/\r\n?/g, '\n') // as the tokenizer counts
  let doubtful = false
  const read = (text: string): { blocks: Block[]; outline?: Outline | undefined; source: string } => {
    const tracer = more === 'trace' ? new Tracer(text) : undefined
    const outline = more === 'outline' ? new Outline() : tracer
    const parser = createBlockParser(opts, outline)
    // as `walkHtml` does it, with one look at each tag instead of three
    tokenize(text, {
      startTag(tag, attrs, selfClosing) {
        const kind = TAG_KINDS.get(tag) ?? 0
        doubtful ||= mayBeWords(tag, attrs, (kind & IS_ELEMENT) !== 0)
        if (outline) outline.attrs = attrs
        tracer?.token(tag, false)
        parser.onStart(tag, attrs, kind)
        if (!selfClosing && !(kind & IS_VOID)) return
        tracer?.token(tag, true, true)
        parser.onEnd(tag, kind)
      },
      endTag: tracer ? (tag) => (tracer.token(tag, true), parser.onEnd(tag)) : parser.onEnd,
      text: tracer ? (raw) => (tracer.token('', false), parser.onText(raw)) : parser.onText,
    }, { cdata: true, at: tracer })
    return { blocks: parser.finish(), outline, source: text }
  }
  const first = read(source)
  const escaped = doubtful ? escapeWords(source) : source
  return escaped === source ? first : read(escaped)
}
