// The contents list as chapters. It is made without reading the pages where it can be: a book opens at once, and
// each chapter reads what it is asked about.
import { headingOf, type Book as Epub } from '../book'
import { linesOf, type Line } from '../chapterTitles'
import { tocCutPoints, type ChapterSource } from '../chapters'
import { countedCuts, outsideTags, quickLines, type Counted } from '../countedTitles'
import { recoverCuts } from '../recoverChapters'
import type { Block, TocItem } from '../types'
import { decodeFragment, splitHrefAnchor } from '../util'
import { SETTLED, UNTITLED } from './metadata'
import { placeOf, type Place, type Span } from './place'
import { isForAllBelow, roleOfTitle, roleOfType } from './roles'
import { firstOf } from './spans'
import type { Chapter, ChapterRole } from './types'

/** Where a link leads. */
export interface Anchor {
  document: number
  leaf: number
  /** What the book says of that block. */
  type?: string | undefined
}

/** What the list asks of the book. */
export interface Pages {
  source: Epub
  documents: readonly { href: string; isInReadingOrder: boolean }[]
  /** Reads nothing. */
  documentOf(href: string): number | undefined
  anchorOf(href: string): Anchor | undefined
  /** Of a block of the engine. */
  leafAt(document: number, block: number): number
  headingOf(document: number): string
}

interface Entry {
  title: string
  depth: number
  document: number
  /** Unknown until it is asked for: then its file is read. */
  leaf?: number | undefined
  /** The link that leads there. */
  target?: string | undefined
  /** Its own link; undefined if the list was made by Spine. */
  href?: string | undefined
  /** How many characters of the source of its file stand before it, if that is known. */
  offset?: number | undefined
  /** The same as a share of the file, from 0 to 1. */
  share?: number | undefined
}

/** With no more of the book than this in one chapter, by a rough look, the contents list is good. */
const SURELY_GOOD = 0.5

/** An entry with fewer letters may well be one chapter. */
const LONG_ENTRY = 100_000
/** The neighbours of one that has chapters in it may have some too, if they are as long as this. */
const SHORT_ENTRY = 15_000
/** How much text a packed file can hold: its size is known without reading it. */
const LETTERS_PER_BYTE = 2.75

const fragmentOf = (href: string | undefined): string => (href === undefined ? '' : splitHrefAnchor(href)[1])

export class ChapterList {
  readonly chapters: readonly Chapter[]
  private readonly entries: Entry[]
  private readonly lines = new Map<number, ReturnType<ChapterList['linesIn']>>()
  private readonly blocks = new Map<number, Block[]>()
  private readonly landmarks = new Map<number, Map<number, ChapterRole>>()

  constructor(private readonly pages: Pages) {
    const { namedMeta } = pages.source.metadata
    const isSettled = namedMeta.some(({ name, content }) => name === SETTLED && content === 'settled')
    this.entries = this.listed(pages.source.toc, 0)
    if (isSettled && this.entries.length > 0) {
      const untitled = namedMeta.filter(({ name }) => name === UNTITLED).flatMap(({ content }) => content.split(' ').filter(Boolean))
      this.entries.push(...untitled.flatMap((href): Entry[] => {
        const at = this.target(decodeFragment(href))
        return at ? [{ title: '', depth: 0, href: '', ...at }] : []
      }))
    }
    const isSure = this.sort()
    // An untitled entry in the middle of a part belongs to that part.
    let depth = 0
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i]
      if (entry.title === '') entry.depth = i === 0 ? 0 : depth
      else depth = entry.depth
    }
    const isInVain = (this.entries.length === 0 || (!isSettled && !isSure)) && this.lookFurther(isSettled)
    this.addUnlisted()
    if (!isSettled && !isInVain) this.lookInside()
    this.lines.clear()
    this.blocks.clear()
    // `reverse()` by an app would turn the book around
    this.chapters = Object.freeze(this.build())
  }

  /** Of each chapter, the address of its entry: '' if it has none, undefined if the list was made by Spine. */
  get hrefs(): (string | undefined)[] {
    return this.entries.map(({ title, href }) => (title === '' ? '' : href))
  }

  /** The last one that begins at the place or before it. Reads the file of the place. */
  indexAt(place: Place, document: number): number {
    const { entries, chapters } = this
    return Math.max(0, firstOf(entries.length, (i) => (entries[i].document === document ? chapters[i].own.start > place : entries[i].document > document)) - 1)
  }

  private listed(items: readonly TocItem[], depth: number): Entry[] {
    return items.flatMap((item): Entry[] => {
      const { label, href, children } = item
      const below = this.listed(children, depth + 1)
      const heading = headingOf.get(item)
      if (heading) return [{ title: label, depth, document: heading.spineIndex, leaf: this.pages.leafAt(heading.spineIndex, heading.blockIndex) }, ...below]
      // a part may be no link: it begins where its first chapter does
      const at = (href ? this.target(href) : undefined) ?? (below[0] && { document: below[0].document, leaf: below[0].leaf, target: below[0].target })
      return at ? [{ title: label.replace(/\s+/g, ' ').trim(), depth, href, ...at }, ...below] : below
    })
  }

  private target(href: string): Pick<Entry, 'document' | 'leaf' | 'target'> | undefined {
    // '#id' alone may be in any file
    if (splitHrefAnchor(href)[0] === '') {
      const at = this.pages.anchorOf(href)
      return at && { document: at.document, leaf: at.leaf, target: href }
    }
    const document = this.pages.documentOf(href)
    return document === undefined ? undefined : { document, target: href, ...(fragmentOf(href) === '' && { leaf: 0 }) }
  }

  /** Into the order of the book; of several at one place, the order of the list counts. True: no chapter holds most of the book. */
  private sort(): boolean {
    const { entries, pages } = this
    const { source, documents } = pages
    const order = new Map<Entry, number>()
    const byDocument = new Map<number, Entry[]>()
    for (const entry of entries) {
      const same = byDocument.get(entry.document)
      if (same) same.push(entry)
      else byDocument.set(entry.document, [entry])
    }
    /** How far into its file an entry is, from 0 to 1, at least and at most. */
    const parts = new Map<Entry, [number, number]>()
    for (const [document, group] of byDocument) {
      const isOne = group.length === 1 || group.every(({ leaf }) => leaf === 0)
      const page = isOne ? undefined : source.openTextResource(documents[document].href)
      const ids = page === undefined ? undefined : idsIn(page)
      const offsets = group.map(({ target, leaf }) => {
        if (leaf === 0) return 0
        const fragment = fragmentOf(target)
        return leaf === undefined ? (ids?.get(fragment) ?? ids?.get(decodeFragment(fragment))) : undefined
      })
      const isKnown = page !== undefined && offsets.every((offset) => offset !== undefined)
      if (!isOne && !isKnown) for (const entry of group) entry.leaf ??= pages.anchorOf(entry.target!)?.leaf ?? 0
      group.forEach((entry, i) => {
        order.set(entry, isOne ? 0 : isKnown ? offsets[i]! : entry.leaf!)
        if (isKnown) [entry.offset, entry.share] = [offsets[i], offsets[i]! / page.length]
        parts.set(entry, entry.leaf === 0 ? [0, 0] : isKnown ? [offsets[i]! / page.length, offsets[i]! / page.length] : [0, 1])
      })
    }
    entries.sort((a, b) => a.document - b.document || order.get(a)! - order.get(b)!)

    // compressed sizes tell how long the files are without reading them
    const sizes = source.spine.map(({ href }) => source['archive'].compressedSize(href))
    const starts: number[] = []
    let total = 0
    for (const size of sizes) {
      starts.push(total)
      total += size
    }
    let [longest, last] = [0, 0]
    for (const entry of entries) {
      if (entry.document >= sizes.length) break
      const [least, most] = parts.get(entry)!
      longest = Math.max(longest, starts[entry.document] + sizes[entry.document] * most - last)
      last = starts[entry.document] + sizes[entry.document] * least
    }
    return Math.max(longest, total - last) < total * SURELY_GOOD
  }

  /** There is no contents list, or it may be of no use: the pages themselves are looked at. True: all of them, in vain. */
  private lookFurther(isSettled: boolean): boolean {
    let isInVain = false
    const { entries, pages } = this
    const { source } = pages
    if (!isSettled) {
      const about: ChapterSource = {
        spine: source.spine,
        toc: source.toc,
        blocks: (i) => this.blocksOf(i),
        resolveAnchor: (href) => source.placeOf(href),
        size: (i) => source['archive'].compressedSize(source.spine[i].href),
        warn: (message) => {
          isInVain = true
          source.warnings.push({ code: 'toc', message, path: '' })
        },
      }
      const found = recoverCuts(about, tocCutPoints(about, Infinity))
      if (found) {
        isInVain = false
        entries.splice(0, entries.length, ...found.map(({ label, depth, spineIndex, blockIndex }) => ({ title: label, depth, document: spineIndex, leaf: pages.leafAt(spineIndex, blockIndex) })))
      }
    }
    if (entries.length === 0) entries.push(...source.spine.map((_, document) => ({ title: pages.headingOf(document), depth: 0, document, leaf: 0 })))
    return isInVain
  }

  /** Text that no entry leads to: before the first, and in each file outside the reading order. */
  private addUnlisted(): void {
    const { entries } = this
    const firsts = new Map<number, number>()
    entries.forEach(({ document }, i) => {
      if (!firsts.has(document)) firsts.set(document, i)
    })
    // pages that the book puts aside, such as notes, are none of the chapter before, unless that goes on behind them
    const aside = new Set<number>()
    let isEnd = true
    const { spine } = this.pages.source
    for (let i = spine.length - 1; i > 0; i--) {
      if (firsts.has(i)) isEnd = true
      else if (spine[i].linear) isEnd = false
      else if (isEnd) aside.add(i)
    }
    // before the first entry each file is by itself: a cover, a title page, a prologue
    const listed = entries[0]?.document ?? 0
    const documents = this.pages.documents.flatMap(({ isInReadingOrder }, document) => {
      const first = firsts.get(document)
      const isApart = document <= listed || !isInReadingOrder || aside.has(document)
      // most first entries begin their file: a quick look saves reading it
      if (!isApart) return []
      const isBelow = document === listed && document > 0 ? this.hasTextBefore(first) : undefined
      return (isBelow ?? (first === undefined || this.leafOf(first) > 0)) ? [document] : []
    })
    // from the end, so that the numbers of those before stay
    for (const document of documents.reverse()) {
      const at = firstOf(entries.length, (i) => entries[i].document >= document)
      // in the middle of a part, it is of the part
      entries.splice(at, 0, { title: '', depth: at === 0 ? 0 : (entries[at]?.depth ?? 0), document, leaf: 0 })
    }
  }

  /** Chapters within one long entry: a novel of a collection, or a file that a converter cut by its size. */
  private lookInside(): void {
    const { entries, pages } = this
    const { source } = pages
    const isListed = source.toc.length > 0
    const sizes = source.spine.map(({ href }) => source['archive'].compressedSize(href) * LETTERS_PER_BYTE)
    const found = new Map<number, Counted>()
    const styles = new Map<number, string>()
    /** The first entry and the one behind the last: what has no title goes on from file to file. */
    const groups: [from: number, to: number][] = []
    for (let to = entries.length, from; to > 0; to = from) {
      from = to - 1
      while (from > 0 && entries[from].title === '' && (!isListed || entries[from - 1].title === '')) from--
      groups.unshift([from, to])
    }
    for (const [from, to] of groups) {
      const counted = this.countedIn(from, to, sizes, LONG_ENTRY)
      if (!counted) continue
      found.set(from, counted)
      if (!counted.isBeside && entries[from].title !== '') styles.set(entries[from].depth, counted.style)
    }
    if (found.size === 0) return
    let last = 0
    for (const [from, to] of groups) {
      const style = entries[from].title === '' ? undefined : styles.get(entries[from].depth)
      const counted = found.get(from) ?? (style === undefined ? undefined : this.countedIn(from, to, sizes, SHORT_ENTRY, { style, last }))
      if (!counted) continue
      found.set(from, counted)
      last = counted.last
    }
    // from the end, so that the numbers of those before stay
    for (const [from, to] of groups.reverse()) {
      const counted = found.get(from)
      if (!counted) continue
      const { depth, title } = entries[from]
      const isBelow = title !== '' && isListed && !counted.isBeside
      const made = counted.cuts.map(({ label, spineIndex, blockIndex }): Entry => ({ title: label, depth: isBelow ? depth + 1 : depth, document: spineIndex, leaf: pages.leafAt(spineIndex, blockIndex) }))
      const isBefore = ({ document, leaf = 0 }: Entry) => document < made[0].document || (document === made[0].document && leaf < made[0].leaf!)
      entries.splice(from, to - from, ...entries.slice(from, to).filter((entry) => entry.title !== '' || isBefore(entry)), ...made)
    }
    const message = isListed ? 'the contents list leaves out chapters, which were found in the text' : 'there is no working contents list; chapters were found in the text instead'
    source.warnings.push({ code: 'toc', message, path: '' })
  }

  /** While chapters are looked for, a file is taken apart once. */
  private blocksOf(document: number): Block[] {
    let blocks = this.blocks.get(document)
    if (!blocks) this.blocks.set(document, (blocks = this.pages.source.blocks(document)))
    return blocks
  }

  /** Of a file that is taken apart. `before`: the share of its letters that stand before a leaf. */
  private linesIn(document: number): { lines: readonly { line: Line; leaf: number }[]; before(leaf: number): number } {
    let known = this.lines.get(document)
    if (!known) {
      const { lines, total } = linesOf({ blocks: (i) => this.blocksOf(i) }, document, document + 1)
      const all = lines.map((line) => ({ line, leaf: this.pages.leafAt(document, line.blockIndex) }))
      const before = (leaf: number) => (all[firstOf(all.length, (i) => all[i].leaf >= leaf)]?.line.offset ?? total) / Math.max(1, total)
      this.lines.set(document, (known = { lines: all, before }))
    }
    return known
  }

  /** The chapters within some entries, if these may be as long as `least`. */
  private countedIn(from: number, to: number, sizes: readonly number[], least: number, like?: Pick<Counted, 'style' | 'last'>): Counted | undefined {
    const { entries, pages } = this
    const { source } = pages
    const { document, depth, title } = entries[from]
    const next = to < entries.length ? entries[to] : undefined
    const last = Math.min(next ? next.document + (next.leaf === 0 ? 0 : 1) : sizes.length, sizes.length)
    /** How far into its file an entry is, or `unknown`: where it is the only one, nobody has looked. */
    const shareOf = (entry: Entry, unknown: number): number => (entry.leaf === 0 ? 0 : (entry.share ?? (entry.leaf === undefined ? unknown : this.linesIn(entry.document).before(entry.leaf))))
    let [most, largest] = [0, 0]
    for (let i = document; i < last; i++) {
      const part = (i === next?.document ? shareOf(next, 1) : 1) - (i === document ? shareOf(entries[from], 0) : 0)
      // the letters of a page are not spread evenly over it
      const size = sizes[i] * Math.min(1, part * 1.5)
      ;[most, largest] = [most + size, Math.max(largest, size)]
    }
    if (most < least || (title === '' && largest < least / 2) || isForAllBelow(roleOfTitle(title))) return undefined
    const titles = title === '' ? [] : [title]
    for (let i = from - 1, above = depth; title !== '' && i >= 0 && above > 0; i--) {
      if (entries[i].depth >= above) continue
      above = entries[i].depth
      if (entries[i].title !== '') titles.unshift(entries[i].title)
    }
    // to take a page apart costs the most, so its source is looked at first
    const ends = next ? [entries[from], next] : [entries[from]]
    for (const entry of ends) if (entry.leaf === undefined) entry.offset ??= this.offsetOf(entry)
    if (ends.every(({ leaf, offset }) => leaf === 0 || offset !== undefined)) {
      const sources: string[] = []
      for (let i = document; i < last; i++) sources.push((source.openTextResource(source.spine[i].href) ?? '').slice(i === document ? (entries[from].offset ?? 0) : 0, i === next?.document ? next.offset : undefined))
      if (sources.reduce((sum, page) => sum + outsideTags(page), 0) < least) return undefined
      const quick: Line[] = []
      sources.forEach((page, i) => {
        for (const line of quickLines(page, document + i, quick.at(-1)?.offset ?? 0)) quick.push(line)
      })
      const letters = quick.at(-1)?.offset ?? 0
      if (letters < least || !countedCuts(quick, letters, titles, like)) return undefined
    }

    const start = this.leafOf(from)
    const end = next && this.leafOf(to)
    const lines: Line[] = []
    let total = 0
    for (let i = document; i < last; i++) {
      for (const { line, leaf } of this.linesIn(i).lines) {
        if ((i === document && leaf < start) || (i === next?.document && leaf >= end!)) continue
        lines.push({ ...line, offset: total })
        total += line.text.length
      }
    }
    if (total < least) return undefined
    const counted = countedCuts(lines, total, titles, like)
    if (!counted || title !== '') return counted
    // the files as they are may be the better pieces
    const longest = (starts: readonly number[]) => starts.reduce((most, at, i) => Math.max(most, (starts[i + 1] ?? total) - at), 0)
    const files = lines.flatMap(({ spineIndex, offset }, i) => (i === 0 || lines[i - 1].spineIndex !== spineIndex ? [offset - lines[0].offset] : []))
    return longest(counted.cuts.map(({ offset }) => offset)) > Math.max(LONG_ENTRY, longest(files)) ? undefined : counted
  }

  /** Where the link of an entry leads in the source of its file, by a quick look. */
  private offsetOf({ document, target }: Entry): number | undefined {
    const page = this.pages.source.openTextResource(this.pages.documents[document].href)
    const ids = page === undefined ? undefined : idsIn(page)
    const fragment = fragmentOf(target)
    return ids?.get(fragment) ?? ids?.get(decodeFragment(fragment))
  }

  /** Whether a block with something to show stands in its file above the entry. Undefined: only reading it can tell. */
  private hasTextBefore(i: number | undefined): boolean | undefined {
    if (i === undefined) return true
    const { document, leaf, target } = this.entries[i]
    if (leaf !== undefined) return leaf > 0
    const page = this.pages.source.openTextResource(this.pages.documents[document].href)
    const ids = page === undefined ? undefined : idsIn(page)
    const fragment = fragmentOf(target)
    const at = ids?.get(fragment) ?? ids?.get(decodeFragment(fragment))
    if (page === undefined || at === undefined) return undefined
    const above = page.slice(Math.max(0, page.search(/<body[\s>]/i)), page.lastIndexOf('<', at))
    const shows = (part: string) => /<(?:img|image|hr)[\s/>]/i.test(part) || part.replace(/<[^<>]*>/g, '').trim() !== ''
    if (!shows(above)) return false
    // in a block that ends before it, and not in that of the entry
    const ends = [...above.matchAll(/<\/(?:p|h[1-6]|li|td|th|dd|dt|pre|blockquote|figure)\s*>|<hr[^<>]*>/gi)]
    const last = ends.at(-1)
    return last && shows(above.slice(0, last.index + last[0].length)) ? true : undefined
  }

  /** Reads the file of the entry, unless that leads to its start. */
  private leafOf(i: number): number {
    const { entries, pages } = this
    const { document, leaf } = entries[i]
    if (leaf !== undefined) return leaf
    let first = i
    while (first > 0 && entries[first - 1].document === document) first--
    // those of one file together, as they stand in order
    let last = 0
    for (let k = first; k < entries.length && entries[k].document === document; k++) {
      last = Math.max(last, entries[k].leaf ?? pages.anchorOf(entries[k].target!)?.leaf ?? 0)
      entries[k].leaf = last
    }
    return entries[i].leaf!
  }

  private build(): readonly Chapter[] {
    const { entries } = this
    /** The entry around each: the last one above it. */
    const parents: (number | undefined)[] = []
    const open: number[] = []
    const paths: string[][] = []
    const roles = new Map<number, ChapterRole | undefined>()
    const roleAt = (i: number): ChapterRole | undefined => {
      if (!roles.has(i)) {
        const parent = parents[i]
        const own = this.ownRole(i)
        const above = own || parent === undefined ? undefined : roleAt(parent)
        roles.set(i, own ?? (isForAllBelow(above) ? above : undefined))
      }
      return roles.get(i)
    }
    const end = placeOf(this.pages.documents.length, 0)
    const startAt = (i: number): Place => (i < entries.length ? placeOf(entries[i].document, this.leafOf(i)) : end)
    return entries.map(({ title, depth }, i): Chapter => {
      while (open.length > 0 && entries[open[open.length - 1]].depth >= depth) open.pop()
      const parent = open.at(-1)
      parents.push(parent)
      open.push(i)
      paths.push([...(parent === undefined ? [] : paths[parent]), ...(title === '' ? [] : [title])])
      let own: Span | undefined
      let whole: Span | undefined
      return Object.freeze({
        title,
        path: Object.freeze(paths[i]),
        depth,
        get whole() {
          if (!whole) {
            const start = startAt(i)
            let next = i + 1
            // of two at one place, both are the text there
            while (next < entries.length && (entries[next].depth > depth || startAt(next) === start)) next++
            whole = Object.freeze({ start, end: startAt(next) })
          }
          return whole
        },
        get own() {
          return (own ??= Object.freeze({ start: startAt(i), end: startAt(i + 1) }))
        },
        get role() {
          return roleAt(i)
        },
      })
    })
  }

  private ownRole(i: number): ChapterRole | undefined {
    const { document, target, title } = this.entries[i]
    const type = this.pages.anchorOf(target ?? this.pages.documents[document].href)?.type
    return roleOfType(type) ?? this.landmarksIn(document).get(this.leafOf(i)) ?? roleOfTitle(title)
  }

  /** By leaf. */
  private landmarksIn(document: number): Map<number, ChapterRole> {
    let roles = this.landmarks.get(document)
    if (!roles) {
      roles = new Map()
      for (const { epubType, href } of this.pages.source.landmarks) {
        const role = roleOfType(epubType)
        const at = role && (splitHrefAnchor(href)[0] === '' || this.pages.documentOf(href) === document) ? this.pages.anchorOf(href) : undefined
        if (role && at?.document === document) roles.set(at.leaf, role)
      }
      this.landmarks.set(document, roles)
    }
    return roles
  }
}

/** Where each id stands in a page, by a quick look. Undefined if that might be wrong. */
function idsIn(page: string): Map<string, number> | undefined {
  if (/<!\[CDATA\[|<!ENTITY|<(?:script|style|textarea)\b(?:[^<>]|<(?!script|style|textarea))*>[^<]*\sid\s*=/i.test(page)) return undefined
  const ids = new Map<string, number>()
  let from = Math.max(0, page.search(/<body[\s>]/i)) // or behind the last comment that began
  let comment = page.indexOf('<!--')
  for (const { index, 1: a, 2: b } of page.matchAll(/\sid\s*=\s*(?:"([^"&]*)"|'([^'&]*)')/gi)) {
    while (comment !== -1 && comment < index) {
      const end = page.indexOf('-->', comment)
      from = end === -1 ? page.length : end
      comment = page.indexOf('<!--', from)
    }
    const id = a ?? b
    // in a tag, not in the text
    if (index >= from && !ids.has(id) && page.lastIndexOf('<', index) > page.lastIndexOf('>', index)) ids.set(id, index)
  }
  return ids
}
