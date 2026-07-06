// Chapter extraction. Two granularities:
//
// - 'toc' (default): every TOC entry (up to maxDepth) becomes a cut point,
//   resolved to a (spineIndex, blockIndex) position via block anchors. This
//   handles the real-world shapes spine-per-chapter misses: several chapters
//   in one file, and one chapter spanning several files. Degrades to 'spine'
//   automatically when the TOC is missing or none of its targets resolve.
// - 'spine': one chapter per spine document.
import { blocksToText, blockToText, resolveTextOptions } from './chunk'
import { flattenToc } from './toc'
import { posixClean, posixExt, splitHrefAnchor } from './util'
import type {
  Block,
  Chapter,
  ChapterOptions,
  ChapterTitleSource,
  SpineItem,
  TextOptions,
  TOCItem,
} from './types'

/** Structural view of Book that chapters need (avoids a circular import). */
export interface ChapterSource {
  spine: SpineItem[]
  toc: TOCItem[]
  blocks(spineIndex: number): Block[]
}

function cleanBase(href: string): string {
  if (!href) return ''
  const [base] = splitHrefAnchor(href)
  if (base === '' || base.includes('://') || base.startsWith('data:')) return ''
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
  const headingOpts: TextOptions = { ...opts, includeHeadings: true, headingMarkers: false }
  for (const b of blocks) {
    if (b.kind !== 'heading') continue
    const text = blockToText(b, headingOpts)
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

function spineIndexByHref(spine: SpineItem[]): Map<string, number> {
  const map = new Map<string, number>()
  spine.forEach((item, i) => {
    const key = cleanBase(item.href)
    if (key && !map.has(key)) map.set(key, i)
  })
  return map
}

interface CutPoint {
  spineIndex: number
  blockIndex: number
  label: string
  href: string
}

function tocCutPoints(src: ChapterSource, maxDepth: number): CutPoint[] {
  if (src.toc.length === 0) return []
  const byHref = spineIndexByHref(src.spine)

  // id -> blockIndex maps, built lazily per spine item.
  const anchorCache = new Map<number, Map<string, number>>()
  const anchorBlock = (si: number, id: string): number => {
    let map = anchorCache.get(si)
    if (!map) {
      map = new Map<string, number>()
      src.blocks(si).forEach((b, bi) => {
        for (const a of b.anchors ?? []) {
          if (!map!.has(a)) map!.set(a, bi)
        }
      })
      anchorCache.set(si, map)
    }
    return map.get(id) ?? 0
  }

  const points: CutPoint[] = []
  const seen = new Set<string>()
  for (const item of flattenToc(src.toc)) {
    if (item.depth >= maxDepth) continue
    const base = cleanBase(item.href)
    if (!base) continue
    const si = byHref.get(base)
    if (si === undefined) continue
    const frag = splitHrefAnchor(item.href)[1]
    const bi = frag ? anchorBlock(si, frag) : 0
    const key = `${si}:${bi}`
    if (seen.has(key)) continue
    seen.add(key)
    points.push({ spineIndex: si, blockIndex: bi, label: item.label, href: item.href })
  }
  points.sort((a, b) => a.spineIndex - b.spineIndex || a.blockIndex - b.blockIndex)
  return points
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
  textOpts: TextOptions,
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
      start: { spineIndex: i, blockIndex: 0 },
      end: { spineIndex: i + 1, blockIndex: 0 },
      text: blocksToText(blocks, textOpts),
    }
  }
}

export function* iterChaptersOf(
  src: ChapterSource,
  opts?: ChapterOptions,
): Generator<Chapter, void, undefined> {
  const textOpts = resolveTextOptions(opts?.text)
  const titleSource = opts?.titleSource ?? 'auto'
  const fallback = opts?.titleFallback ?? ''
  if (src.spine.length === 0) return

  const cuts = (opts?.granularity ?? 'toc') === 'toc' ? tocCutPoints(src, opts?.maxDepth ?? Infinity) : []
  if (cuts.length === 0) {
    // No usable TOC targets (or spine granularity requested).
    yield* spineChapters(src, textOpts, titleSource, fallback)
    return
  }

  // Content before the first TOC target becomes an untitled leading chapter.
  if (cuts[0].spineIndex !== 0 || cuts[0].blockIndex !== 0) {
    cuts.unshift({ spineIndex: 0, blockIndex: 0, label: '', href: src.spine[0].href })
  }

  for (let c = 0; c < cuts.length; c++) {
    const start = cuts[c]
    const end =
      c + 1 < cuts.length
        ? { spineIndex: cuts[c + 1].spineIndex, blockIndex: cuts[c + 1].blockIndex }
        : { spineIndex: src.spine.length, blockIndex: 0 }

    const rangeBlocks: Block[] = []
    const lastSi = Math.min(end.spineIndex, src.spine.length - 1)
    for (let si = start.spineIndex; si <= lastSi; si++) {
      const blocks = src.blocks(si)
      const from = si === start.spineIndex ? start.blockIndex : 0
      const to = si === end.spineIndex ? end.blockIndex : blocks.length
      if (from >= to) continue
      rangeBlocks.push(...blocks.slice(from, to))
    }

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
      start: { spineIndex: start.spineIndex, blockIndex: start.blockIndex },
      end,
      text: blocksToText(rangeBlocks, textOpts),
    }
  }
}
