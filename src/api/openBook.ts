// The new API over the reader of the old one: chapters, places, and what stands there.
import { readBook, placesOf, type Book as Epub } from '../book'
import { tocCutPoints, type ChapterSource } from '../chapters'
import { recoverCuts } from '../recoverChapters'
import { isHtmlMedia, scanPageInfo } from '../fallback'
import { isBalanced } from './elements'
import { traceXhtmlBlocks } from '../xhtml'
import type { SourceRange, Trace } from '../trace'
import type { AnchorRef, PageInfo, TocItem } from '../types'
import { decodeFragment, isExternalHref, mediaTypeFromHref, posixClean, splitHrefAnchor } from '../util'
import { EpubPackage } from './epub'
import { readMetadata, type Metadata } from './metadata'
import { lostFile, notShown, problemOf } from './problems'
import { XhtmlWriter } from './xhtml'
import { bookmarkOf, locateIn, type Bookmark } from './bookmark'
import { contentOf, missingContent, type Content, type Leaf } from './content'
import { elementsById } from './elements'
import { asNewErrors, invalidArgument } from './errors'
import { readCentralDirectory } from '../zip'
import { checkSpan, lettersOf, partsOf, placeOf, type Place, type Span } from './place'
import { isForAllBelow, roleOfTitle, roleOfType } from './roles'
import { base64 } from './base64'
import { HtmlWriter } from './html'
import { PassageCutter, type Passage, type PassageOptions } from './passages'
import { search, type Match, type SearchOptions } from './search'
import { checkNames, cutBlocks, cutLeaf, earlier, firstOf, hasLetters, later, leavesIn, plainText, textOf } from './spans'
import type { Block, BookFile, Chapter, ChapterRole, HtmlOptions, LeafBlock, Problem, TextBlock, TextOptions } from './types'

interface Document {
  href: string
  isInReadingOrder: boolean
}

/** An entry of the contents list, and the block it leads to. */
interface Entry {
  title: string
  depth: number
  document: number
  leaf: number
  /** What the book says of that block. */
  type?: string
  href?: string
}

/** How far each leaf of a file is into it, in letters; a block without any counts as one. */
interface Measured {
  offsets: number[]
  total: number
}

export class Book {
  readonly format: 'epub' | 'kindle'
  readonly metadata: Metadata
  /** 'rtl': pages turn as in manga and Hebrew books. */
  readonly pageDirection: 'ltr' | 'rtl' | 'default'
  /** The whole book, from the first letter to the last. */
  readonly span: Span
  private readonly documents: Document[]
  private readonly contents = new Map<number, Content>()
  /** Files that are pages, not pictures or lost. */
  private readonly pages = new Set<number>()
  private readonly measures = new Map<number, Measured>()
  private chapterList: readonly Chapter[] | undefined
  private chapterHrefs: readonly (string | undefined)[] = []
  private byPath: Map<string, number> | undefined
  private traced: { document: number; trace: Trace; elements: Map<string, { start: number; end: number }>; leafOf: readonly number[] } | undefined
  private printed: Map<number, { place: Place; label: string }[]> | undefined
  /** How much of the reading order stands before each of its files, by their size. */
  private sizes: number[] | undefined

  /** The EPUB itself. Of a Kindle book, the one that Spine made of it. */
  readonly epub: EpubPackage
  private problemList: readonly Problem[] | undefined

  /** @internal Books come from `openBook` and `openKindle`. */
  constructor(private readonly source: Epub, format: 'epub' | 'kindle' = 'epub', private readonly known: readonly Problem[] = []) {
    this.format = format
    this.metadata = readMetadata(source.metadata, source.uniqueIdentifier, source.warnings.some(({ message }) => message === 'missing title'))
    this.pageDirection = source.pageProgression
    const epub = source
    const order = epub.spine.map(({ href }) => ({ href, isInReadingOrder: true }))
    const paths = new Set(order.map(({ href }) => href))
    const others = [...epub.manifest.values()].filter(
      ({ href, mediaType, properties }) => href && !paths.has(href) && isHtmlMedia(mediaType) && !properties.includes('nav') && !isExternalHref(href) && epub.openTextResource(href) !== undefined,
    )
    this.documents = [...order, ...others.map(({ href }) => ({ href, isInReadingOrder: false }))]
    this.span = { start: placeOf(0, 0), end: placeOf(this.documents.length, 0) }
    this.epub = new EpubPackage(source, {
      list: () => this.documents.map((document, i) => ({ ...document, ...this.pageInfo(document.href), start: placeOf(i, 0), end: placeOf(i + 1, 0) })),
      indexAt: (place) => partsOf(place).document,
      innerHtml: (block) => this.innerHtml(block),
    })
  }

  // ── the EPUB ──

  private innerHtml(block: TextBlock): string {
    const { document, leaf, letter } = partsOf(block.start)
    const page = document < this.documents.length && letter === 0 && block.end === this.content(document).leaves[leaf]?.block.end ? this.trace(document) : undefined
    const range = page && insideOf(this.content(document), page.trace, leaf)
    const source = range && page.trace.source.slice(range.start, range.end)
    // a piece with halves of elements that reach out of it is no use to anybody
    if (source !== undefined && isBalanced(source)) return source
    return new XhtmlWriter({ baseHref: this.documents[document]?.href ?? '' }).inlines(block)
  }

  /** Reads the whole book, once, and gives all that is wrong with it. */
  check(): readonly Problem[] {
    this.problemList ??= this.readAll()
    return this.problemList
  }

  private readAll(): readonly Problem[] {
    const { source } = this
    const lost: Problem[] = []
    const shown: Problem[] = []
    const pictures = new Set<string>()
    const seen = new Set<string>()
    this.documents.forEach(({ href }, i) => {
      const { leaves } = this.content(i)
      for (const { block } of leaves) {
        if (block.kind === 'missing') lost.push(block.problem)
        const inlines = block.kind === 'figure' ? block.images : hasLetters(block) ? block.inlines : []
        for (const inline of inlines) if (inline.kind === 'image' && inline.src) pictures.add(inline.src)
      }
      if (seen.has(href)) return
      seen.add(href)
      const text = source.openTextResource(href)
      if (text !== undefined) shown.push(...notShown(text, href).map((problem) => ({ ...problem, at: placeOf(i, 0) })))
    })
    const files = new Set([...pictures, ...[...source.manifest.values()].map(({ href }) => href)])
    for (const href of files) {
      if (!href || seen.has(href) || isExternalHref(href) || source.openResource(href)) continue
      const isPicture = pictures.has(href) || /^image\//.test(this.typeOf(href))
      lost.push(lostFile(href, source['archive'].whyLost(href), isPicture ? 'picture' : 'other'))
    }
    void this.chapters
    // after all is read: reading notices more
    const noticed = source.warnings.flatMap((warning) => problemOf(warning) ?? [])
    const all = [...this.known, ...noticed, ...lost, ...shown]
    const keys = new Set<string>()
    return all.filter(({ code, message, href }) => {
      const key = `${code} ${href} ${message}`
      return !keys.has(key) && keys.add(key)
    })
  }

  private typeOf(href: string): string {
    this.types ??= new Map([...this.source.manifest.values()].map((item) => [item.href, item.mediaType]))
    return this.types.get(href) || mediaTypeFromHref(href)
  }

  // ── content ──

  private content(document: number): Content {
    let content = this.contents.get(document)
    if (!content) {
      const { href } = this.documents[document]
      const info = this.pageInfo(href) // first, so that the page is unpacked once
      const blocks = this.source.blocksByHref(href)
      const isLost = blocks.length === 0 && this.source.openTextResource(href) === undefined
      const places = placesOf.get(blocks)
      if (places) this.pages.add(document)
      const page = { blocks, places, info }
      content = isLost ? missingContent(document, lostFile(href, this.source['archive'].whyLost(href), 'page')) : contentOf(document, page, this.source.metadata.language)
      this.contents.set(document, content)
      placesOf.delete(blocks) // found again when a link asks for them
    }
    return content
  }

  private pageInfo(href: string): PageInfo {
    const source = this.source.openTextResource(href)
    return source === undefined ? {} : scanPageInfo(source)
  }

  /** The files that a span has a part of, and the content of each. */
  private *contentsIn(span: Span): Generator<Content> {
    checkSpan(span)
    const [from, to] = [partsOf(span.start), partsOf(span.end)]
    const { length } = this.documents
    if (to.document > length || (to.document === length && to.leaf + to.letter > 0)) invalidArgument('this place is not in this book')
    for (let document = from.document; document <= Math.min(to.document, length - 1); document++) {
      const content = this.content(document)
      if (document === from.document && from.leaf > content.leaves.length) invalidArgument('this place is not in this book')
      yield content
    }
  }

  private *leavesIn(span: Span): Generator<Leaf> {
    for (const { leaves } of this.contentsIn(span)) yield* leavesIn(leaves, span)
  }

  blocks(span: Span): readonly Block[] {
    const parts = [...this.contentsIn(span)].map(({ blocks }) => cutBlocks(blocks, span))
    return parts.length === 1 ? parts[0] : parts.flat()
  }

  leafBlocks(span: Span): readonly LeafBlock[] {
    const blocks: LeafBlock[] = []
    for (const { block, isEmptyCell } of this.leavesIn(span)) if (!isEmptyCell) blocks.push(cutLeaf(block, span))
    return blocks
  }

  text(span: Span, options?: TextOptions): string {
    return textOf(this.leavesIn(span), span, plainText(options))
  }

  html(span: Span, options: HtmlOptions = {}): string {
    return new HtmlWriter(options, (src) => this.dataUrl(src)).blocks(this.blocks(span))
  }

  private dataUrl(src: string): string | undefined {
    const file = this.file(src)
    return file && `data:${file.mediaType};base64,${base64(file.bytes)}`
  }

  search(words: string, options?: SearchOptions): readonly Match[] {
    return [...search((span) => this.leavesIn(span), this.span, words, options)]
  }

  passages(options: PassageOptions = {}): readonly Passage[] {
    const cutter = new PassageCutter(options, this.span)
    for (const chapter of this.chapters) {
      const [start, end] = [later(chapter.own.start, cutter.span.start), earlier(chapter.own.end, cutter.span.end)]
      if (start < end) cutter.addChapter(chapter, this.leavesIn({ start, end }))
    }
    return cutter.finish()
  }

  // ── files ──

  /** A picture, style, or font: a new copy each time. */
  file(href: string): BookFile | undefined {
    if (typeof href !== 'string') invalidArgument('file needs an address')
    const [path] = splitHrefAnchor(href)
    const bytes = isExternalHref(href) ? undefined : this.source.openResource(path)
    if (!bytes) return undefined
    return { href: path, mediaType: this.typeOf(path), bytes }
  }

  private types: Map<string, string> | undefined

  cover(): BookFile | undefined {
    const { coverHref } = this.source.metadata
    return coverHref ? this.file(coverHref) : undefined
  }

  // ── chapters ──

  get chapters(): readonly Chapter[] {
    return (this.chapterList ??= this.readChapters())
  }

  private readChapters(): readonly Chapter[] {
    const entries = this.entries()
    this.chapterHrefs = entries.map(({ title, href }) => (title === '' ? '' : href))
    const starts = entries.map(({ document, leaf }) => placeOf(document, leaf))
    /** The entries around the one at hand, from the outside in. */
    const around: { depth: number; title: string; role: ChapterRole | undefined }[] = []
    const landmarks = this.landmarkRoles()
    /** Of each entry, the next one that is not below it, and begins further on: two at one place are both the text there. */
    const next = new Array<number>(entries.length)
    const open: number[] = []
    entries.forEach(({ depth }, i) => {
      while (open.length > 0 && entries[open[open.length - 1]].depth >= depth && starts[open[open.length - 1]] !== starts[i]) next[open.pop()!] = i
      open.push(i)
    })
    return entries.map(({ title, depth, type }, i): Chapter => {
      while (around.length > 0 && around[around.length - 1].depth >= depth) around.pop()
      const role = roleOfType(type) ?? landmarks.get(starts[i]) ?? roleOfTitle(title) ?? (isForAllBelow(around.at(-1)?.role) ? around.at(-1)?.role : undefined)
      around.push({ depth, title, role })
      return {
        title,
        path: around.map((entry) => entry.title).filter(Boolean),
        depth,
        whole: { start: starts[i], end: starts[next[i]] ?? this.span.end },
        own: { start: starts[i], end: starts[i + 1] ?? this.span.end },
        ...(role && { role }),
      }
    })
  }

  private landmarkRoles(): Map<Place, ChapterRole> {
    const roles = new Map<Place, ChapterRole>()
    for (const { epubType, href } of this.source.landmarks) {
      const role = roleOfType(epubType)
      const at = role && this.anchorOf(href)
      if (at) roles.set(placeOf(at.document, at.leaf), role)
    }
    return roles
  }

  /** The very block that has the id, or the start of the file. */
  private anchorOf(href: string): { document: number; leaf: number; type?: string } | undefined {
    const at = this.source['placeOf'](href) as AnchorRef | undefined
    if (at) return this.leafAt(at.spineIndex, at.blockIndex)
    const document = this.documentOf(href)
    if (document === undefined) return undefined
    const [, fragment] = splitHrefAnchor(href)
    const ids = new Set([fragment, decodeFragment(fragment)])
    const block = this.source.blocksByHref(this.documents[document].href).findIndex(({ anchors }) => anchors?.some((id) => id && ids.has(id)))
    return this.leafAt(document, Math.max(0, block))
  }

  private leafAt(document: number, block: number): { document: number; leaf: number; type?: string } {
    const type = this.source.blocksByHref(this.documents[document].href)[block]?.epubType
    return { document, leaf: this.content(document).leafOf[block] ?? 0, ...(type && { type }) }
  }

  private entries(): Entry[] {
    const epub = this.source
    const source: ChapterSource = {
      spine: epub.spine,
      toc: epub.toc,
      blocks: (i) => epub.blocks(i),
      resolveAnchor: (href) => epub['placeOf'](href) as AnchorRef | undefined,
      size: (i) => epub['archive'].compressedSize(epub.spine[i].href),
      warn: (message) => epub.warnings.push({ code: 'toc', message, path: '' }),
    }
    const isSettled = epub.metadata.namedMeta.some(({ name, content }) => name === 'spine:chapters' && content === 'settled')
    const recovered = isSettled ? undefined : recoverCuts(source, tocCutPoints(source, Infinity))
    let entries = recovered ? recovered.map(({ label, depth, spineIndex, blockIndex }): Entry => ({ title: label, depth, ...this.leafAt(spineIndex, blockIndex) })) : this.listed(epub.toc, 0)
    if (entries.length === 0) entries = epub.spine.map((_, document): Entry => ({ title: this.headingOf(document), depth: 0, ...this.leafAt(document, 0) }))
    // stable: of several at one place the order of the list counts
    entries.sort((a, b) => a.document - b.document || a.leaf - b.leaf)
    // text that no entry leads to: before the first, and in each file outside the reading order
    const begins = new Set(entries.filter(({ leaf }) => leaf === 0).map(({ document }) => document))
    const unlisted = this.documents.flatMap(({ isInReadingOrder }, document): Entry[] =>
      (document === 0 || !isInReadingOrder) && !begins.has(document) ? [{ title: '', depth: 0, ...this.leafAt(document, 0) }] : [],
    )
    return unlisted.length === 0 ? entries : [...unlisted, ...entries].sort((a, b) => a.document - b.document || a.leaf - b.leaf)
  }

  private listed(items: readonly TocItem[], depth: number): Entry[] {
    return items.flatMap(({ label, href, children }): Entry[] => {
      const below = this.listed(children, depth + 1)
      // a part may be no link: it begins where its first chapter does
      const at = (href ? this.anchorOf(href) : undefined) ?? below[0]
      return at ? [{ title: label.replace(/\s+/g, ' ').trim(), depth, document: at.document, leaf: at.leaf, href, ...(at.type && { type: at.type }) }, ...below] : below
    })
  }

  private headingOf(document: number): string {
    const heading = this.content(document).leaves.find(({ block }) => block.kind === 'heading' && lettersOf(block).trim() !== '')
    return heading ? lettersOf(heading.block as Extract<LeafBlock, { kind: 'heading' }>).replace(/\s+/g, ' ').trim() : ''
  }

  chapterAt(place: Place): Chapter {
    partsOf(place)
    const { chapters } = this
    return chapters[Math.max(0, firstOf(chapters.length, (i) => chapters[i].own.start > place) - 1)]
  }

  // ── links ──

  private documentOf(href: string): number | undefined {
    if (!this.byPath) {
      this.byPath = new Map()
      this.documents.forEach((document, i) => {
        const path = posixClean(document.href)
        if (!this.byPath!.has(path)) this.byPath!.set(path, i)
      })
    }
    const [path] = splitHrefAnchor(href)
    return path === '' ? undefined : this.byPath.get(posixClean(path.replace(/^\//, '')))
  }

  targetOf(href: string): Span | undefined {
    if (typeof href !== 'string') invalidArgument('targetOf needs the address of a link')
    if (isExternalHref(href)) return undefined
    const [path, fragment] = splitHrefAnchor(href)
    const anywhere = path === '' && fragment !== '' ? (this.source['placeOf'](href) as AnchorRef | undefined)?.spineIndex : undefined
    const document = path === '' ? anywhere : this.documentOf(href)
    if (document === undefined) return undefined
    const whole = { start: placeOf(document, 0), end: placeOf(document + 1, 0) }
    if (fragment === '') return whole
    const { trace, elements, leafOf } = this.trace(document) ?? {}
    const element = elements?.get(fragment) ?? elements?.get(decodeFragment(fragment))
    if (!trace || !element) return whole
    const { leaves } = this.content(document)
    const { places } = trace
    const from = firstOf(places.length, (i) => places[i].start >= element.start)
    const to = firstOf(places.length, (i) => places[i].end > element.end)
    const inside = leaves.slice(leafOf![from] ?? leaves.length, leafOf![to] ?? leaves.length)
    if (from < to && inside.some(shows)) return { start: inside[0].block.start, end: endOf(inside[inside.length - 1]) }
    // in a block, or between two: that one, or the next that shows something
    const id = this.anchorOf(href)!
    const part = from > 0 && places[from - 1].end > element.start ? this.partAt(document, from - 1, element.start) : undefined
    return this.firstShown(document, part ?? id.leaf) ?? whole
  }

  /** The cell or caption at this place in the source, if it is in one. */
  private partAt(document: number, block: number, at: number): number | undefined {
    const { trace, leafOf } = this.trace(document)!
    const { leaves, cells } = this.content(document)
    let found: number | undefined
    let index = 0
    // the innermost one begins last
    for (const { start, end } of trace.cells.values()) {
      if (start > at) break
      if (end >= at) found = cells[index]
      index++
    }
    const { caption } = trace.places[block]
    if (found === undefined && caption && at >= caption.start && at <= caption.end) return leaves[leafOf[block]].block.kind === 'figure' ? leafOf[block] + 1 : leafOf[block]
    return found
  }

  private firstShown(document: number, leaf: number): Span | undefined {
    for (let at = document; at < this.documents.length && this.documents[at].isInReadingOrder === this.documents[document].isInReadingOrder; at++) {
      const { leaves } = this.content(at)
      for (let i = at === document ? leaf : 0; i < leaves.length; i++) {
        if (shows(leaves[i])) return { start: leaves[i].block.start, end: endOf(leaves[i]) }
      }
    }
    return undefined
  }

  /** The source of a file and where all stands in it: of the last one asked for, as links come in groups. */
  private trace(document: number) {
    if (this.traced?.document !== document) {
      const { href } = this.documents[document]
      const source = this.source.openTextResource(href)
      const { leafOf } = this.content(document)
      if (source === undefined || !this.pages.has(document)) return undefined
      const { trace } = traceXhtmlBlocks(source, { baseHref: href, blockAttributes: true })
      this.traced = { document, trace, elements: elementsById(trace.source), leafOf }
    }
    return this.traced
  }

  // ── progress and pages ──

  private measure(document: number): Measured {
    let measured = this.measures.get(document)
    if (!measured) {
      let total = 0
      const offsets = this.content(document).leaves.map(({ block }) => {
        const at = total
        total += hasLetters(block) ? Math.max(1, lettersOf(block).length) : 1
        return at
      })
      this.measures.set(document, (measured = { offsets, total }))
    }
    return measured
  }

  /** Where each file of the reading order begins, and where the last ends, from 0 to 1. */
  private shares(): number[] {
    if (!this.sizes) {
      const sizes = this.documents.filter(({ isInReadingOrder }) => isInReadingOrder).map(({ href }) => Math.max(1, this.source['archive'].compressedSize(href)))
      const total = sizes.reduce((sum, size) => sum + size, 0)
      let sum = 0
      this.sizes = [0, ...sizes.map((size) => (sum += size) / total)]
    }
    return this.sizes
  }

  progressAt(place: Place): number {
    const { document, leaf, letter } = partsOf(place)
    const shares = this.shares()
    if (document >= shares.length - 1) return 1
    const { offsets, total } = this.measure(document)
    const into = total === 0 ? 0 : Math.min(total, (offsets[leaf] ?? total) + letter) / total
    return shares[document] + (shares[document + 1] - shares[document]) * into
  }

  placeAt(progress: number): Place {
    if (typeof progress !== 'number' || Number.isNaN(progress)) invalidArgument(`placeAt needs a number from 0 to 1, got ${String(progress)}`)
    const shares = this.shares()
    const at = Math.min(1, Math.max(0, progress))
    const document = Math.min(shares.length - 2, Math.max(0, firstOf(shares.length, (i) => shares[i] > at) - 1))
    if (document < 0) return this.span.start
    const { offsets, total } = this.measure(document)
    const letters = Math.min(total, Math.floor(((at - shares[document]) / (shares[document + 1] - shares[document])) * total + 1e-6))
    const leaf = Math.max(0, firstOf(offsets.length, (i) => offsets[i] > letters) - 1)
    return placeOf(document, leaf, letters - (offsets[leaf] ?? 0))
  }

  printedPageAt(place: Place): string | undefined {
    const { document } = partsOf(place)
    if (!this.printed) {
      const labels = new Map<number, { href: string; label: string }[]>()
      this.printed = new Map()
      for (const { href, label } of this.source.pageList) {
        const at = this.documentOf(href)
        if (at !== undefined) labels.set(at, [...(labels.get(at) ?? []), { href, label }])
      }
      this.pageLabels = labels
    }
    for (let at = Math.min(document, this.documents.length - 1); at >= 0; at--) {
      const pages = this.printedIn(at)
      const last = firstOf(pages.length, (i) => pages[i].place > place) - 1
      if (last >= 0) return pages[last].label
    }
    return undefined
  }

  private pageLabels = new Map<number, { href: string; label: string }[]>()

  /** The printed pages that begin in this file. */
  private printedIn(document: number): { place: Place; label: string }[] {
    let pages = this.printed!.get(document)
    if (!pages) {
      pages = (this.pageLabels.get(document) ?? []).flatMap(({ href, label }) => {
        const at = this.anchorOf(href)
        return at && label ? [{ place: placeOf(at.document, at.leaf), label }] : []
      })
      pages.sort((a, b) => (a.place < b.place ? -1 : a.place > b.place ? 1 : 0))
      this.printed!.set(document, pages)
    }
    return pages
  }

  // ── bookmarks ──

  bookmark(at: Place | Span): Bookmark {
    const span = typeof at === 'string' ? { start: at, end: at } : at
    checkSpan(span)
    return bookmarkOf({ leavesOf: (i) => this.content(i).leaves, progressAt: (place) => this.progressAt(place) }, span)
  }

  locate(bookmark: Bookmark): Span | undefined {
    return locateIn({ leavesOf: (i) => this.content(i).leaves, count: this.documents.length, progressAt: (place) => this.progressAt(place) }, bookmark)
  }
}

/** What stands inside the element of a leaf block, cell, or caption. Undefined for a cell with more than one block. */
export function insideOf({ cells, leaves, leafOf }: Content, trace: Trace, leaf: number): SourceRange | undefined {
  const block = firstOf(leafOf.length, (i) => leafOf[i] > leaf) - 1
  const place = trace.places[block]
  if (leaves[leaf]?.isCaption) return place?.caption
  const depth = leaves[leaf]?.rows.length ?? 0
  if (depth === 0) return place && (place.inner ?? place)
  const cell = cells.indexOf(leaf)
  const next = cells[cell + 1] ?? Infinity
  // the next leaf is in this cell too, or in a table in it
  const hasMore = leaves[leaf + 1] !== undefined && leaf + 1 < (leafOf[block + 1] ?? leaves.length) && (next > leaf + 1 || leaves[leaf + 1].rows.length > depth)
  return cell === -1 || hasMore ? undefined : [...trace.cells.values()][cell]
}

/** What changing a book needs to know of it, beyond what an app does. */
export interface Inside {
  source: Epub
  documents: readonly { href: string; isInReadingOrder: boolean }[]
  content(document: number): Content
  /** Of each chapter, the address of its entry in the contents list: '' if it has none, undefined if the list was made by Spine. */
  hrefs: readonly (string | undefined)[]
  anchorOf(href: string): { document: number; leaf: number } | undefined
}

export function insideBook(book: Book): Inside {
  void book.chapters
  return { source: book['source'], documents: book['documents'], content: (i) => book['content'](i), hrefs: book['chapterHrefs'], anchorOf: (href) => book['anchorOf'](href) }
}

/** Has it text, a picture, or a line of its own? */
function shows({ block, isEmptyCell }: Leaf): boolean {
  if (isEmptyCell) return false
  return !hasLetters(block) || block.inlines.some((inline) => inline.kind === 'image' || inline.text.trim() !== '')
}

const endOf = ({ block }: Leaf): Place => block.end

export interface OpenOptions {
  /** Bytes that one file inside may unpack to; not the size of `bytes`. What is above it is missing, as if damaged. Default 256 MB. */
  maxUnpackedFileBytes?: number | undefined
  /** Characters that all text together may have; what comes after them is missing. Default 256 million. */
  maxTextLength?: number | undefined
}

export function checkOpenOptions(options: OpenOptions): void {
  checkNames('the options', options, ['maxUnpackedFileBytes', 'maxTextLength'])
  for (const name of ['maxUnpackedFileBytes', 'maxTextLength'] as const) {
    const value = options[name]
    if (value !== undefined && !(typeof value === 'number' && value >= 1)) invalidArgument(`${name} must be a number from 1, got ${String(value)}`)
  }
}

/** By tag: what comes from an iframe or a worker is no instance of ours. */
export function bytesIn(given: unknown, what: string): Uint8Array {
  if (Object.prototype.toString.call(given) === '[object ArrayBuffer]') return new Uint8Array(given as ArrayBuffer)
  if (!ArrayBuffer.isView(given) || (given as Uint8Array).BYTES_PER_ELEMENT !== 1) invalidArgument(`${what} needs the bytes of a file, as a Uint8Array or ArrayBuffer`)
  return given as Uint8Array
}

const text = (bytes: Uint8Array, from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to))
const isZip = (bytes: Uint8Array): boolean => text(bytes, 0, 4) === 'PK\x03\x04'
const isKindle = (bytes: Uint8Array): boolean => /^(?:BOOKMOBI|TEXtREAd)$/.test(text(bytes, 60, 68))

/** What a file is by its bytes, whatever its name. */
export function detectFormat(bytes: Uint8Array | ArrayBuffer): 'epub' | 'kindle' | 'unknown' {
  const given = bytesIn(bytes, 'detectFormat')
  if (isKindle(given)) return 'kindle'
  if (!isZip(given)) return 'unknown'
  if (text(given, 0, 200).includes('application/epub+zip')) return 'epub'
  try {
    return readCentralDirectory(given).some(({ name }) => /^META-INF\/container\.xml$|\.opf$/i.test(name)) ? 'epub' : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** Reads an EPUB. Throws a `SpineError` if there is no book to read, whatever else is wrong is in `check()`. Keeps `bytes`: do not change or transfer them. */
export function openBook(bytes: Uint8Array | ArrayBuffer, options: OpenOptions = {}): Book {
  checkOpenOptions(options)
  const given = bytesIn(bytes, 'openBook')
  const { maxUnpackedFileBytes, maxTextLength } = options
  // an archive that ends too early is a book that did not come through
  const codeOf = (code: string) => (code === 'invalid_zip' && isZip(given) && detectFormat(given) === 'epub' ? 'damaged' : undefined)
  return asNewErrors(() => new Book(readBook(given, { blockAttributes: true, ...(maxUnpackedFileBytes && { maxInflatedBytes: maxUnpackedFileBytes }) }, true, maxTextLength)), codeOf)
}
