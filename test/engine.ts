// The engine as the tests look at it: its books, with chapters, links, and covers in a plain form that
// is quick to check. Apps get those from `src/index.ts`, made in another way.
import { Book, parse } from '../src/book'
import { blockInlines, blocksToText, blockToText } from '../src/chunk'
import { spineIndexByHref, titleFromFilename, tocCutPoints, type ChapterSource, type CutPoint } from '../src/chapters'
import { flattenToc } from '../src/toc'
import { recoverCuts } from '../src/recoverChapters'
import type { AnchorRef, Block, CoverInfo, Position } from '../src/types'
import { mediaTypeFromHref, splitHrefAnchor } from '../src/util'
import { collapseWhitespace } from '../src/xhtml'
import { textToSpec, type TextIngestOptions, type TextInput } from '../src/read/text'
import { cutAtHeadings, findHeadings, type Segment } from '../src/read/text/split'
import type { HeadingRule } from '../src/read/text/rules'
import type { Warn } from '../src/read/text/input'
import { kindleToSpec, type KindleOptions } from '../src/read/kindle/kindleToSpec'
import { writeEpub } from '../src/write/writeEpub'
import type { WriteOptions } from '../src/write/model'

export { VERSION } from '../src/version'
export { parse, Book } from '../src/book'
export type { ParseOptions, FallbackPolicy } from '../src/book'
export * from '../src/types'
export { flattenToc } from '../src/toc'
export { blockInlines, blockToText, blocksToText, cellParts } from '../src/chunk'
export { parseXhtmlBlocks } from '../src/xhtml'
export type { BlockParserOptions } from '../src/xhtml'
export { tokenize, walkHtml } from '../src/tokenizer'
export type { TokenSink, TokenizeOptions } from '../src/tokenizer'
export { mediaTypeFromHref, resolvePath, isExternalHref } from '../src/util'
export { isSpineError, SpineError } from '../src/errors'
export type { SpineErrorCode } from '../src/errors'
export * from '../src/read/text'
export { kindleToSpec }
export type { KindleOptions }

/** One text cut at every heading that the rules find. */
export const splitByRules = (text: string, rules: readonly HeadingRule[], warn: Warn, path: string): Segment[] =>
  cutAtHeadings({ name: path, text }, findHeadings([{ name: path, text }], rules, warn)[0], warn)

export const textToEpub = (input: TextInput, options?: TextIngestOptions & WriteOptions) => writeEpub(textToSpec(input, options), options)
export const textToBook = (input: TextInput, options?: TextIngestOptions): Book => parse(textToEpub(input, { ...options, compressionLevel: 0 }))
export const kindleToEpub = (bytes: Uint8Array | ArrayBuffer, options?: KindleOptions & WriteOptions) => writeEpub(kindleToSpec(bytes, options), options)
export const kindleToBook = (bytes: Uint8Array | ArrayBuffer, options?: KindleOptions): Book => parse(kindleToEpub(bytes, { ...options, compressionLevel: 0 }))

export interface ChapterOptions {
  /** 'spine': a chapter for each page, whatever the contents list says. */
  granularity?: 'toc' | 'spine'
}

export interface Chapter {
  index: number
  title: string
  /** Href of the chapter start (may carry a #fragment for TOC-cut chapters). */
  href: string
  /** TOC nesting depth (0 = top level; always 0 at 'spine' granularity). */
  depth: number
  /** Index of the parent chapter in this list (-1 = top level). */
  parent: number
  start: Position
  /** Exclusive end: the first position NOT in this chapter (see Position). */
  end: Position
  text: string
}

interface Cover extends CoverInfo {
  bytes: Uint8Array
}

declare module '../src/book' {
  interface Book {
    chapters(options?: ChapterOptions): Chapter[]
    blocksInRange(start: Position, end: Position): Block[]
    /** Where a link leads: the first block from there that shows something. */
    resolveAnchor(href: string): AnchorRef | undefined
    cover(): Cover | undefined
  }
}

Book.prototype.chapters = function (options) {
  return chaptersOf(
    {
      spine: this.spine,
      toc: this.toc,
      blocks: (i) => this.blocks(i),
      resolveAnchor: (href) => this.placeOf(href),
      size: (i) => this['archive'].compressedSize(this.spine[i].href),
      isSettled: this.metadata.namedMeta.some(({ name, content }) => name === 'spine:chapters' && content === 'settled'),
      warn: (message) => {
        if (!this.warnings.some((w) => w.message === message)) this.warnings.push({ code: 'toc', message, path: '' })
      },
    },
    options?.granularity,
  )
}

Book.prototype.blocksInRange = function (start, end) {
  return blocksInRangeOf({ spine: this.spine, blocks: (i) => this.blocks(i) }, start, end)
}

Book.prototype.resolveAnchor = function (href) {
  const at = this.placeOf(href)
  if (!at) return undefined
  let { spineIndex, blockIndex } = at
  // but a link to a page, not to a place on it, stays there
  const last = at.id === undefined ? spineIndex : this.spine.length - 1
  for (; spineIndex <= last; spineIndex++, blockIndex = 0) {
    const blocks = this.blocks(spineIndex)
    for (; blockIndex < blocks.length; blockIndex++) {
      if (showsSomething(blocks[blockIndex])) return { ...at, href: this.spine[spineIndex].href, spineIndex, blockIndex }
    }
  }
  return at
}

Book.prototype.cover = function () {
  const href = this.metadata.coverHref
  const bytes = href ? this.openResource(href) : undefined
  if (!href || !bytes) return undefined
  const item = [...this.manifest.values()].find((item) => item.href === href)
  return { href, mediaType: item?.mediaType || mediaTypeFromHref(href), bytes }
}

/** Has it text, a picture, or a line of its own? */
function showsSomething(block: Block): boolean {
  if (block.kind === 'hr' || block.table) return true
  for (const { kind, text } of blockInlines([block])) if (kind === 'image' || (text && text.trim() !== '')) return true
  return false
}

function firstHeadingTitle(blocks: Block[]): string {
  for (const b of blocks) {
    if (b.kind !== 'heading') continue
    const text = collapseWhitespace(blockToText(b, { imagePlaceholder: '' }))
    if (text) return text
  }
  return ''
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

/** The contents list's cut points, or the book's own if the list is of no use. */
function chapterCuts(src: ChapterSource): CutPoint[] {
  const cuts = tocCutPoints(src, Infinity)
  return (src.isSettled ? undefined : recoverCuts(src, cuts)) ?? cuts
}

function tocTitlesBySpine(src: ChapterSource): Map<number, string> {
  const titles = new Map<number, string>()
  if (src.toc.length === 0) return titles
  const byHref = spineIndexByHref(src.spine)
  for (const item of flattenToc(src.toc)) {
    if (!item.label) continue
    const key = splitHrefAnchor(item.href)[0]
    if (!key) continue
    const si = byHref.get(key)
    if (si !== undefined && !titles.has(si)) titles.set(si, item.label)
  }
  return titles
}

/** The chapters of the contents list, or of what the book shows itself; else one for each page. */
export function chaptersOf(src: ChapterSource, granularity: 'toc' | 'spine' = 'toc'): Chapter[] {
  if (src.spine.length === 0) return []
  let cuts = granularity === 'toc' ? chapterCuts(src) : []
  const byPage = tocTitlesBySpine(src)
  if (cuts.length === 0) cuts = src.spine.map(({ href }, spineIndex) => ({ spineIndex, blockIndex: 0, label: byPage.get(spineIndex) ?? '', href, depth: 0 }))
  if (cuts[0].spineIndex !== 0 || cuts[0].blockIndex !== 0) cuts.unshift({ spineIndex: 0, blockIndex: 0, label: '', href: src.spine[0].href, depth: 0 })
  const above: number[] = []
  return cuts.map(({ spineIndex, blockIndex, label, href, depth }, index) => {
    const next = cuts[index + 1] as CutPoint | undefined
    const end = { spineIndex: next?.spineIndex ?? src.spine.length, blockIndex: next?.blockIndex ?? 0 }
    const blocks = blocksInRangeOf(src, { spineIndex, blockIndex }, end)
    while (above.length > 0 && cuts[above[above.length - 1]].depth >= depth) above.pop()
    const parent = above.at(-1) ?? -1
    above.push(index)
    return { index, title: label || firstHeadingTitle(blocks) || titleFromFilename(href), href, depth, parent, start: { spineIndex, blockIndex }, end, text: blocksToText(blocks) }
  })
}
