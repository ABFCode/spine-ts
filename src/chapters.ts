// Where the chapters of a book begin: at each entry of its contents list. One of no use, with nearly the whole book
// in one entry, is replaced by what the book itself shows (recoverChapters.ts).
import { flattenToc } from './toc'
import { isExternalHref, posixClean, posixExt, splitHrefAnchor } from './util'
import type {
  AnchorRef,
  Block,
  SpineItem,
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

