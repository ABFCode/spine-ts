// Block→text extraction and chunk generation.
import { atLeastOne, invalidInput, oneOf } from './errors'
import { globalId, trimTrailing, collapseSpacesAroundNewlines } from './util'
import type {
  Block,
  Position,
  ChunkingOptions,
  Chunk,
  Inline,
  Figure,
  SpineItem,
  Table,
  TableCell,
  TextOptions,
} from './types'

export type ResolvedTextOptions = Required<TextOptions>

export const DEFAULT_TEXT_OPTIONS: ResolvedTextOptions = {
  preserveLineBreaks: true,
  includeHeadings: true,
  headingMarkers: false,
  includeListMarkers: true,
  includeHorizontalRules: true,
  imagePlaceholder: '[image]',
}

/** A cell's text and nested tables, in the order they are shown. */
export function cellParts(cell: TableCell): (Inline[] | Table)[] {
  const parts: (Inline[] | Table)[] = []
  let from = 0
  cell.tables?.forEach((table, i) => {
    const at = cell.tablesAt?.[i] ?? cell.inlines.length
    if (at > from) parts.push(cell.inlines.slice(from, at))
    parts.push(table)
    from = Math.max(from, at)
  })
  if (from < cell.inlines.length) parts.push(cell.inlines.slice(from))
  return parts
}

/** Every inline in the blocks, wherever it sits: cells, captions, figures. */
export function* blockInlines(blocks: readonly Block[]): Generator<Inline, void, undefined> {
  function* inTable(table: Table): Generator<Inline, void, undefined> {
    for (const row of table.rows) {
      for (const cell of row.cells) for (const part of cellParts(cell)) yield* Array.isArray(part) ? part : inTable(part)
    }
  }
  for (const block of blocks) {
    yield* block.inlines ?? []
    if (block.table) yield* inTable(block.table)
    if (block.figure) {
      yield* block.figure.images
      yield* block.figure.caption
    }
  }
}

/** Fill unset text-option fields with the defaults. */
export function resolveTextOptions(given?: TextOptions): ResolvedTextOptions {
  const options = given ?? {}
  if (typeof options !== 'object') invalidInput('the text options must be an object')
  for (const [name, preset] of Object.entries(DEFAULT_TEXT_OPTIONS)) {
    const value: unknown = options[name as keyof TextOptions]
    if (value != null && typeof value !== typeof preset) invalidInput(`${name} must be a ${typeof preset}`)
  }
  const set = Object.entries(options).filter(([, value]) => value != null)
  return { ...DEFAULT_TEXT_OPTIONS, ...Object.fromEntries(set) }
}

function inlineToText(inline: Inline, opts: ResolvedTextOptions): string {
  if (inline.kind === 'image') return inline.alt || opts.imagePlaceholder
  if (inline.text === '\n' && !opts.preserveLineBreaks) return ' '
  return inline.text ?? ''
}

// Inline texts carry their own separator spaces (since 0.1.1), so runs are
// concatenated directly — injecting spaces would corrupt fused runs like
// `(<i>sic</i>)`. Only the '\n'→' ' conversion for <br> can double a space.
function joinInlines(inlines: Inline[], opts: ResolvedTextOptions, prefix = ''): string {
  let s = prefix
  for (const inline of inlines) s += inlineToText(inline, opts)
  s = opts.preserveLineBreaks ? collapseSpacesAroundNewlines(s) : s.replace(/ {2,}/g, ' ')
  return s.includes('\n\u00a0') ? withoutIndent(s) : s.trim()
}

/** Verse without what all of its lines are set in by; the rest is its shape. */
function withoutIndent(verse: string): string {
  const lines = verse.replace(/^[ \n]+/, '').trimEnd().split('\n')
  const indents = lines.flatMap((line) => (line.trim() === '' ? [] : [line.length - line.trimStart().length]))
  const shared = indents.reduce((least, indent) => Math.min(least, indent), Infinity)
  return lines.map((line) => line.slice(shared)).join('\n')
}

function inlinesToText(inlines: Inline[], opts: ResolvedTextOptions): string {
  return joinInlines(inlines, opts)
}

function cellToText(cell: TableCell, opts: ResolvedTextOptions): string {
  return cellParts(cell)
    .map((part) => (Array.isArray(part) ? inlinesToText(part, opts) : tableToText(part, opts)))
    .filter(Boolean)
    .join('\n')
}

function tableToText(table: Table, opts: ResolvedTextOptions): string {
  const rows = table.rows.map((row) => row.cells.map((c) => cellToText(c, opts)).join('\t'))
  return rows.join('\n').trim()
}

function figureToText(fig: Figure, opts: ResolvedTextOptions): string {
  const caption = inlinesToText(fig.caption, opts)
  if (caption) return caption
  return fig.images.map((img) => inlineToText(img, opts)).join(' ').trim()
}

/** Concatenate the text of all blocks, blank-line separated. */
export function blocksToText(blocks: readonly Block[], options?: TextOptions): string {
  return extractAll(blocks, resolveTextOptions(options))
}

/** The same with options that are checked already. */
export function extractAll(blocks: readonly Block[], opts: ResolvedTextOptions): string {
  let all = ''
  for (const block of blocks) {
    const text = extract(block, opts)
    if (text !== '') all = all === '' ? text : all + SEPARATOR + text
  }
  return all
}

/** Extract a block's plain text. */
export function blockToText(block: Block, options?: TextOptions): string {
  return extract(block, resolveTextOptions(options))
}

function extract(block: Block, opts: ResolvedTextOptions): string {
  if (block.table) {
    const caption = inlinesToText(block.inlines ?? [], opts)
    const rows = tableToText(block.table, opts)
    return caption && rows ? caption + '\n' + rows : caption || rows
  }
  if (block.figure) return figureToText(block.figure, opts)
  if (block.kind === 'heading' && !opts.includeHeadings) return ''
  const inlines = block.inlines ?? []
  if (block.kind === 'pre' || block.kind === 'table') {
    let s = ''
    for (const inline of inlines) s += inline.kind === 'image' ? inlineToText(inline, opts) : inline.text ?? ''
    return trimTrailing(s, ' \n\t')
  }
  let prefix = ''
  if (block.kind === 'list_item' && opts.includeListMarkers) {
    prefix = block.ordered && block.listIndex !== undefined ? `${block.listIndex}. ` : '- '
  }
  if (block.kind === 'hr') return opts.includeHorizontalRules ? '---' : ''
  if (block.kind === 'heading' && opts.headingMarkers) {
    let level = block.level ?? 1
    level = level <= 0 ? 1 : level > 6 ? 6 : level
    prefix = '#'.repeat(level) + ' '
  }
  return joinInlines(inlines, opts, prefix)
}

/** "Mr. Smith", "J. Verne", "p. 12", "approx. ten": no sentence ends here. */
const goesOn = (text: string, from: number, at: number): boolean => {
  if (text[at - 1] !== '.') return false
  const above = text.slice(Math.max(from, at - 6), at)
  const next = /^\s+(.)/u.exec(text.slice(at, at + 4))?.[1] ?? ''
  return (
    /\p{Ll}/u.test(next) ||
    /(?:^|[^\p{L}\p{M}])(?:(?!I)\p{Lu}|Mrs?|Ms|Mme|Mlle|Dr|Prof|Rev|Hon|Capt|Col|Gen|Lt|Sgt|St|Sr|Jr|Hr|Fr|cf|vs)\.$/u.test(above) ||
    (/\d/.test(next) && /(?:^|[^\p{L}\p{M}])(?:nos?|nr|pp?|vol|fig|ch)\.$/iu.test(above))
  )
}

/** Where to cut `text[from..]` so the piece is at most `max` long: after the
 *  last sentence, else the last comma or the like, else the last space, in its
 *  second half; else mid-word, but never inside a surrogate pair. */
export function cutPoint(text: string, from: number, max: number): number {
  const limit = from + max
  const half = from + Math.ceil(max / 2)
  let space = -1
  let clause = -1
  for (let i = limit; i > half; i--) {
    const before = text[i - 1]
    // "「走吧。」" is not cut before its last mark
    if ('。！？」』”’）'.includes(before) && /[。！？][」』”’）]{0,3}$/.test(text.slice(Math.max(from, i - 4), i)) && !'。！？」』”’）'.includes(text[i])) return i
    if (clause === -1 && '，、；：'.includes(before)) clause = i
    if (!/\s/.test(text[i])) continue
    if (text[i] === '\n' || (/[.!?…।؟۔։።။។]["'”’)\]]{0,3}$/.test(text.slice(Math.max(from, i - 4), i)) && !goesOn(text, from, i))) return i
    if (clause === -1 && /[,;:،؛—–]/.test(before)) clause = i
    if (space === -1) space = i
  }
  if (clause !== -1) return clause
  if (space !== -1) return space
  const splitsPair = /[\ud800-\udbff]/.test(text[limit - 1]) && /[\udc00-\udfff]/.test(text[limit])
  return !splitsPair ? limit : max > 1 ? limit - 1 : limit + 1
}

/** Where to cut a text into pieces of at most `max` characters. */
function splitText(text: string, max: number): { start: number; end: number }[] {
  const pieces: { start: number; end: number }[] = []
  let from = 0
  while (text.length - from > max) {
    const to = cutPoint(text, from, max)
    pieces.push({ start: from, end: to })
    from = to
    while (/\s/.test(text[from] ?? '')) from++
  }
  if (from < text.length) pieces.push({ start: from, end: text.length })
  return pieces
}

interface ChunkSource {
  /** Tells this book's chunks from another's. */
  identity: string
  spine: SpineItem[]
  blocks(spineIndex: number): Block[]
  /** Where the chapters of the book start. */
  chapterStarts(): Position[]
}

const SEPARATOR = '\n\n'

export function chunkBook(src: ChunkSource, opts: ChunkingOptions): Chunk[] {
  const mode = opts.mode ?? 'paragraph'
  oneOf('mode', mode, ['paragraph', 'size'])
  const max = opts.maxChars ?? (mode === 'size' ? 4000 : Infinity)
  atLeastOne('maxChars', max)
  if (opts.splitAtChapters != null && typeof opts.splitAtChapters !== 'boolean') invalidInput('splitAtChapters must be a boolean')
  const starts = new Set(opts.splitAtChapters && mode === 'size' ? src.chapterStarts().map(({ spineIndex, blockIndex }) => `${spineIndex}:${blockIndex}`) : [])
  const textOpts = resolveTextOptions(opts.text)
  const out: Chunk[] = []

  src.spine.forEach(({ href }, spineIndex) => {
    if (!href) return
    const blocks = src.blocks(spineIndex)
    const position = (blockIndex: number): Position =>
      blockIndex < blocks.length ? { spineIndex, blockIndex } : { spineIndex: spineIndex + 1, blockIndex: 0 }
    const firstChunk = out.length
    let from = 0 // first block of the chunk being filled, with or without text
    let begin = 0 // its first block with text
    let filled = 0 // end of its last block with text
    let text = ''
    const emit = (to: number, body: string, textRange?: Chunk['textRange']) => {
      const index = out.length
      out.push({
        id: globalId(src.identity, String(spineIndex), href, String(from), String(index - firstChunk), body),
        index,
        text: body,
        href,
        // blocks without text above may still be in the chapter before
        start: position(begin),
        end: position(to),
        ...(textRange && { textRange }),
        anchors: blocks.slice(from, to).flatMap((b) => b.anchors ?? []),
      })
    }
    const flush = () => {
      if (text === '') return
      emit(filled, text)
      from = filled
      text = ''
    }
    /** Blocks without text from `from` on belong to the last chunk. */
    const giveToLast = (to: number) => {
      const last = out[out.length - 1]
      if (from >= to || out.length === firstChunk) return
      const { start } = last // the pieces of one long block share its range
      for (let i = out.length - 1; i >= firstChunk && out[i].start.blockIndex === start.blockIndex; i--) {
        out[i].end = position(to)
        for (const block of blocks.slice(from, to)) for (const anchor of block.anchors ?? []) out[i].anchors.push(anchor)
      }
    }

    blocks.forEach((block, i) => {
      if (starts.size > 0 && starts.has(`${spineIndex}:${i}`)) {
        flush()
        giveToLast(i)
        from = i
      }
      const own = extract(block, textOpts)
      // The ids of a block without text (an anchor, a dropped image) go to the next one.
      if (own === '') return
      if (mode === 'paragraph' || text.length + SEPARATOR.length + own.length > max) flush()
      if (text === '') begin = i
      if (own.length > max) {
        for (const range of splitText(own, max)) emit(i + 1, own.slice(range.start, range.end), { blockIndex: i, ...range })
        from = i + 1
      } else {
        text = text === '' ? own : text + SEPARATOR + own
        filled = i + 1
      }
    })
    flush()
    giveToLast(blocks.length)
  })
  return out
}

/** Which position comes first in the book: negative, 0, or positive, for `sort`. */
export function comparePositions(a: Position, b: Position): number {
  return a.spineIndex - b.spineIndex || a.blockIndex - b.blockIndex
}

/** Index of the chunk or chapter that holds a position (a resolved anchor, a
 *  chapter's `start`), else of the next one; -1 when there are none. */
export function indexAt(ranges: readonly { end: Position }[], at: Position): number {
  let low = 0
  let high = ranges.length - 1
  while (low < high) {
    const mid = (low + high) >> 1
    if (comparePositions(ranges[mid].end, at) > 0) high = mid
    else low = mid + 1
  }
  return high
}
