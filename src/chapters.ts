// Chapter extraction. Two granularities:
//
// - 'toc' (default): every TOC entry (up to maxDepth) becomes a cut point,
//   resolved to a (spineIndex, blockIndex) position via block anchors. This
//   handles the real-world shapes spine-per-chapter misses: several chapters
//   in one file, and one chapter spanning several files. Degrades to 'spine'
//   automatically when the TOC is missing or none of its targets resolve.
//   A TOC of no use, with nearly the whole book in one entry, is replaced by
//   what the book itself shows (recoverChapters.ts).
// - 'spine': one chapter per spine document.
import { blockToText, extractAll, resolveTextOptions, type ResolvedTextOptions } from './chunk'
import { recoverCuts } from './recoverChapters'
import { flattenToc } from './toc'
import { isExternalHref, posixClean, posixExt, splitHrefAnchor } from './util'
import { atLeastOne, invalidInput, oneOf } from './errors'
import { collapseWhitespace } from './xhtml'
import type {
  AnchorRef,
  Block,
  Chapter,
  ChapterOptions,
  ChapterTitleSource,
  SpineItem,
  TextOptions,
  TocItem,
} from './types'

/** Structural view of Book that chapters need (avoids a circular import). */
export interface ChapterSource {
  spine: SpineItem[]
  toc: TocItem[]
  blocks(spineIndex: number): Block[]
  resolveAnchor(href: string): AnchorRef | undefined
  /** Roughly how large a spine document is, known without reading it. */
  size?(spineIndex: number): number
  /** The contents list was made with the text in view: chapters are not looked for again. */
  isSettled?: boolean
  /** Told when the contents list is of no use. */
  warn?(message: string): void
}

function cleanBase(href: string): string {
  if (!href) return ''
  const [base] = splitHrefAnchor(href)
  if (base === '' || isExternalHref(base)) return ''
  return posixClean(base.replace(/^\//, ''))
}

/** "OEBPS/my_chapter-01.xhtml" -> "my chapter 01" (last-resort title). */
export function titleFromFilename(href: string): string {
  const base = cleanBase(href)
  if (!base) return ''
  let name = base.slice(base.lastIndexOf('/') + 1)
  const ext = posixExt(name)
  if (ext) name = name.slice(0, -ext.length)
  return name.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function firstHeadingTitle(blocks: Block[], opts: TextOptions): string {
  const headingOpts: TextOptions = { ...opts, includeHeadings: true, headingMarkers: false, imagePlaceholder: '' }
  for (const b of blocks) {
    if (b.kind !== 'heading') continue
    const text = collapseWhitespace(blockToText(b, headingOpts))
    if (text) return text
  }
  return ''
}

function pickTitle(
  source: ChapterTitleSource,
  tocTitle: string,
  headingTitle: () => string,
  filenameTitle: () => string,
  fallback: string,
): string {
  let title = ''
  switch (source) {
    case 'none':
      break
    case 'toc':
      title = tocTitle
      break
    case 'heading':
      title = headingTitle()
      break
    case 'filename':
      title = filenameTitle()
      break
    default:
      title = tocTitle || headingTitle() || filenameTitle()
  }
  return title || fallback
}

export function spineIndexByHref(spine: SpineItem[]): Map<string, number> {
  const map = new Map<string, number>()
  spine.forEach((item, i) => {
    const key = cleanBase(item.href)
    if (key && !map.has(key)) map.set(key, i)
  })
  return map
}

export interface CutPoint {
  spineIndex: number
  blockIndex: number
  label: string
  href: string
  depth: number
}

/**
 * All blocks in `[start, end)` — the chapter-coordinate slicer shared by
 * chapter extraction and `Book.blocksInRange`. Positions follow the
 * canonical encoding documented on Position; out-of-range indices
 * clamp, an inverted range is empty.
 */
export function blocksInRangeOf(
  src: Pick<ChapterSource, 'spine' | 'blocks'>,
  start: { spineIndex: number; blockIndex: number },
  end: { spineIndex: number; blockIndex: number },
): Block[] {
  const out: Block[] = []
  const firstSi = Math.max(start.spineIndex, 0)
  const lastSi = Math.min(end.spineIndex, src.spine.length - 1)
  for (let si = firstSi; si <= lastSi; si++) {
    const blocks = src.blocks(si)
    const from = si === start.spineIndex ? Math.max(start.blockIndex, 0) : 0
    const to = si === end.spineIndex ? Math.min(end.blockIndex, blocks.length) : blocks.length
    if (from >= to) continue
    // single-document range: no copy-into-accumulator needed
    if (si === firstSi && si === lastSi) return blocks.slice(from, to)
    // no spread: push(...huge) overflows the call stack past ~100k elements
    for (let b = from; b < to; b++) out.push(blocks[b])
  }
  return out
}

export function tocCutPoints(src: ChapterSource, maxDepth: number): CutPoint[] {
  if (src.toc.length === 0) return []
  const points = new Map<string, CutPoint>()
  for (const item of flattenToc(src.toc)) {
    if (item.depth >= maxDepth) continue
    if (!item.href) continue
    const at = src.resolveAnchor(item.href)
    if (!at) continue
    const { spineIndex: si, blockIndex: bi } = at
    const key = `${si}:${bi}`
    const existing = points.get(key)
    // Duplicate targets keep the SHALLOWEST entry: when a deep subsection
    // and a top-level chapter share a start position, the chapter must not
    // come out nested under the previous chapter's subtree (depth/parent
    // are contract now). Ties keep the first in TOC order, as before.
    if (existing && existing.depth <= item.depth) continue
    points.set(key, { spineIndex: si, blockIndex: bi, label: item.label, href: item.href, depth: item.depth })
  }
  return [...points.values()].sort((a, b) => a.spineIndex - b.spineIndex || a.blockIndex - b.blockIndex)
}

/** The contents list's cut points, or the book's own if the list is of no use. */
function chapterCuts(src: ChapterSource, maxDepth: number): CutPoint[] {
  const cuts = tocCutPoints(src, Infinity)
  const recovered = maxDepth > 0 && !src.isSettled ? recoverCuts(src, cuts) : undefined
  if (recovered) return recovered.filter((cut) => cut.depth < maxDepth)
  return maxDepth === Infinity ? cuts : tocCutPoints(src, maxDepth)
}

function tocTitlesBySpine(src: ChapterSource): Map<number, string> {
  const titles = new Map<number, string>()
  if (src.toc.length === 0) return titles
  const byHref = spineIndexByHref(src.spine)
  for (const item of flattenToc(src.toc)) {
    if (!item.label) continue
    const key = cleanBase(item.href)
    if (!key) continue
    const si = byHref.get(key)
    if (si !== undefined && !titles.has(si)) titles.set(si, item.label)
  }
  return titles
}

function* spineChapters(
  src: ChapterSource,
  textOpts: ResolvedTextOptions,
  titleSource: ChapterTitleSource,
  fallback: string,
): Generator<Chapter, void, undefined> {
  const tocTitles = tocTitlesBySpine(src)
  for (let i = 0; i < src.spine.length; i++) {
    const item = src.spine[i]
    const blocks = item.href ? src.blocks(i) : []
    yield {
      index: i,
      title: pickTitle(
        titleSource,
        tocTitles.get(i) ?? '',
        () => firstHeadingTitle(blocks, textOpts),
        () => titleFromFilename(item.href),
        fallback,
      ),
      href: item.href,
      depth: 0,
      parent: -1,
      start: { spineIndex: i, blockIndex: 0 },
      end: { spineIndex: i + 1, blockIndex: 0 },
      text: extractAll(blocks, textOpts),
    }
  }
}

/** Checked at the call, not when the first chapter is taken. */
export function iterChaptersOf(src: ChapterSource, options?: ChapterOptions): Generator<Chapter, void, undefined> {
  const opts = options ?? {}
  if (opts.granularity != null) oneOf('granularity', opts.granularity, ['toc', 'spine'])
  if (opts.titleSource != null) oneOf('titleSource', opts.titleSource, ['auto', 'toc', 'heading', 'filename', 'none'])
  if (opts.maxDepth != null) atLeastOne('maxDepth', opts.maxDepth)
  if (opts.titleFallback != null && typeof opts.titleFallback !== 'string') invalidInput('titleFallback must be a string')
  return chaptersOf(src, opts)
}

function* chaptersOf(src: ChapterSource, opts: ChapterOptions): Generator<Chapter, void, undefined> {
  const textOpts = resolveTextOptions(opts.text)
  const titleSource = opts.titleSource ?? 'auto'
  const fallback = opts.titleFallback ?? ''
  if (src.spine.length === 0) return

  const cuts = (opts.granularity ?? 'toc') === 'toc' ? chapterCuts(src, opts.maxDepth ?? Infinity) : []
  if (cuts.length === 0) {
    // No usable TOC targets (or spine granularity requested).
    yield* spineChapters(src, textOpts, titleSource, fallback)
    return
  }

  // Content before the first TOC target becomes an untitled leading chapter.
  if (cuts[0].spineIndex !== 0 || cuts[0].blockIndex !== 0) {
    cuts.unshift({ spineIndex: 0, blockIndex: 0, label: '', href: src.spine[0].href, depth: 0 })
  }

  // parent[c] = nearest earlier chapter with a smaller TOC depth (stack walk
  // over the sorted cuts, so a malformed TOC's ordering can't nest a chapter
  // under something that starts after it). The stack holds cut indices only;
  // depth reads from cuts so there is one source of truth.
  const parentStack: number[] = []

  for (let c = 0; c < cuts.length; c++) {
    const start = cuts[c]
    const end =
      c + 1 < cuts.length
        ? { spineIndex: cuts[c + 1].spineIndex, blockIndex: cuts[c + 1].blockIndex }
        : { spineIndex: src.spine.length, blockIndex: 0 }

    const rangeBlocks = blocksInRangeOf(src, start, end)

    while (parentStack.length > 0 && cuts[parentStack[parentStack.length - 1]].depth >= start.depth) {
      parentStack.pop()
    }
    const parent = parentStack.length > 0 ? parentStack[parentStack.length - 1] : -1
    parentStack.push(c)

    yield {
      index: c,
      title: pickTitle(
        titleSource,
        start.label,
        () => firstHeadingTitle(rangeBlocks, textOpts),
        () => titleFromFilename(start.href),
        fallback,
      ),
      href: start.href,
      depth: start.depth,
      parent,
      start: { spineIndex: start.spineIndex, blockIndex: start.blockIndex },
      end,
      text: extractAll(rangeBlocks, textOpts),
    }
  }
}
