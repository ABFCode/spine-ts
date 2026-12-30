// A book that is read: chapters, places, and what stands there, over the pages that the engine reads.
import { escapeAttr } from '../escape'
import { headingOf, readBook, pageOf, type Book as Epub } from '../book'
import { isHtmlMedia, scanPageInfo } from '../fallback'
import { isBalanced } from './elements'
import { parseXhtmlBlocks, traceXhtmlBlocks } from '../xhtml'
import type { SourceRange, Trace } from '../trace'
import type { PageInfo, TocItem } from '../types'
import { decodeFragment, isExternalHref, mediaTypeFromHref, posixClean, splitHrefAnchor } from '../util'
import type { Book } from './book'
import { PackageReader, type EpubPackage } from './epub'
import { readMetadata, type Metadata } from './metadata'
import { lostFile, notShown, problemOf } from './problems'
import { XhtmlWriter } from './xhtml'
import { bookmarkOf, locateIn, Words, type Bookmark } from './bookmark'
import { ChapterList, type Anchor } from './chapters'
import { contentOf, missingContent, type Content, type Leaf, type Mark } from './content'
import { elementsById } from './elements'
import { asNewErrors, invalidArgument } from './errors'
import { isCutOff, readCentralDirectory, readEntry } from '../zip'
import { checkSpan, lettersOf, partsOf, placeOf, type Place, type Span } from './place'
import { base64 } from './base64'
import { HtmlWriter } from './html'
import { PassageCutter, type Passage, type PassageOptions } from './passages'
import { search, type Match, type SearchOptions } from './search'
import { checkNames, cutBlocks, cutLeaf, earlier, firstOf, hasLetters, later, leavesIn, plainText, textOf, frozen } from './spans'
import type { Block, BookFile, Chapter, HtmlOptions, LeafBlock, Problem, ProblemCode, TextBlock, TextOptions } from './types'

interface Document {
  href: string
  isInReadingOrder: boolean
}

/** Of a file: where its elements with an id, blocks, captions, and cells stand in the source. */
interface Positions {
  elements: ReadonlyMap<string, SourceRange>
  starts: Uint32Array
  ends: Uint32Array
  /** By block. */
  captions: ReadonlyMap<number, SourceRange>
  ranges: readonly SourceRange[]
}

/** How far each leaf of a file is into it, in letters; a block without any counts as one. */
interface Measured {
  offsets: number[]
  total: number
}

export class BookReader implements Book {
  readonly format: 'epub' | 'kindle'
  readonly metadata: Metadata
  readonly pageDirection: 'ltr' | 'rtl' | 'default'
  readonly span: Span
  private readonly documents: Document[]
  private readonly contents = new Map<number, Content>()
  /** Files that are pages, not pictures or lost. */
  private readonly pages = new Set<number>()
  private readonly measures = new Map<number, Measured>()
  private chapterLists: ChapterList | undefined
  private readonly ids = new Map<number, ReadonlyMap<string, Mark>>()
  private allIds: Map<string, number> | undefined
  private byPath: Map<string, number> | undefined
  private readonly leavesOf = (document: number): readonly Leaf[] => this.content(document).leaves
  private readonly words = new Words(this.leavesOf)
  private readonly traces: ({ document: number; trace: Trace; elements: Map<string, SourceRange>; leafOf: readonly number[] })[] = []
  private printed: Map<number, { place: Place; label: string }[]> | undefined
  /** How much of the reading order stands before each of its files, by their size. */
  private sizes: number[] | undefined

  readonly epub: EpubPackage
  private problemList: readonly Problem[] | undefined

  constructor(private readonly source: Epub, format: 'epub' | 'kindle' = 'epub', private readonly known: readonly Problem[] = []) {
    this.format = format
    this.metadata = frozen(readMetadata(source.metadata, source.uniqueIdentifier, source.warnings.some(({ message }) => message === 'missing title')))
    this.pageDirection = source.pageProgression
    const epub = source
    const order = epub.spine.map(({ href }) => ({ href, isInReadingOrder: true }))
    const paths = new Set(order.map(({ href }) => href))
    const others = [...epub.manifest.values()].filter(
      ({ href, mediaType, properties }) => href && !paths.has(href) && isHtmlMedia(mediaType) && !properties.includes('nav') && !isExternalHref(href) && epub.openTextResource(href) !== undefined,
    )
    this.documents = [...order, ...others.map(({ href }) => ({ href, isInReadingOrder: false }))]
    this.span = { start: placeOf(0, 0), end: placeOf(this.documents.length, 0) }
    this.epub = new PackageReader(source, {
      list: () => this.documents.map((document, i) => ({ ...document, start: placeOf(i, 0), end: placeOf(i + 1, 0) })),
      infoOf: (document) => this.pageInfo(this.documents[document].href),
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

  private complete: boolean | undefined
  get isComplete(): boolean {
    return (this.complete ??= this.findComplete())
  }

  private findComplete(): boolean {
    const archive = this.source['archive']
    // a Kindle file is read when it is opened
    return archive.isWhole && this.known.every(({ code, severity }) => severity !== 'lost' || (code !== 'text_lost' && code !== 'file_lost')) && this.documents.every(({ href, isInReadingOrder }) => !isInReadingOrder || isExternalHref(href) || archive.has(href))
  }

  check(): readonly Problem[] {
    this.problemList ??= frozen(this.readAll())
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
    for (const href of new Set([...this.documents, ...source.manifest.values()].map((file) => file.href))) {
      if (!href || isExternalHref(href) || source['archive'].isIntact(href)) continue
      const isPage = seen.has(href)
      lost.push({ code: isPage ? 'text_lost' : 'file_lost', severity: 'lost', message: `the file ${href} is damaged: parts of it may be wrong or missing`, href })
    }
    shown.push(...this.deadLinks())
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

  /** Links and entries of the contents list that lead to nothing, as many books have them. */
  private deadLinks(): Problem[] {
    const problems: Problem[] = []
    const links = this.documents.map((_, i) => [...new Set(this.content(i).leaves.flatMap(({ block }) => (hasLetters(block) ? block.inlines.flatMap((inline) => (inline.href !== undefined && !inline.isWebLink ? [inline.href] : [])) : [])))])
    const hrefsIn = (items: readonly TocItem[]): string[] => items.flatMap(({ href, children }) => [...(href ? [href] : []), ...hrefsIn(children)])
    const [listed, printed] = [hrefsIn(this.source.toc), hrefsIn(this.source.pageList)]
    const dead = new Set<string>()
    /** Ids that no block has, by their file: its elements are looked at once for all of them. */
    const unsure = new Map<number, string[]>()
    for (const href of new Set([...links.flat(), ...listed, ...printed])) {
      if (isExternalHref(href)) continue
      const [path, id] = splitHrefAnchor(href)
      const document = path === '' ? this.documentWith([id, decodeFragment(id)]) : this.documentOf(href)
      if (document === undefined) {
        if (path === '' || !this.source['archive'].has(path)) dead.add(href)
      } else if (id !== '' && !this.idsIn(document).has(id) && !this.idsIn(document).has(decodeFragment(id))) {
        const others = unsure.get(document)
        if (others) others.push(href)
        else unsure.set(document, [href])
      }
    }
    for (const [document, hrefs] of unsure) for (const href of hrefs) if (!this.hasElement(document, splitHrefAnchor(href)[1])) dead.add(href)
    const tell = (code: ProblemCode, all: readonly string[], where: string, more: Partial<Problem>) => {
      const those = all.filter((href) => dead.has(href))
      if (those.length > 0) problems.push({ code, severity: 'info', message: `${those.length} ${where} lead${those.length === 1 ? 's' : ''} nowhere: ${those.slice(0, 3).join(', ')}${those.length > 3 ? ', …' : ''}`, ...more })
    }
    this.documents.forEach(({ href }, i) => {
      tell('markup', links[i], 'link(s) of the page', { href, at: placeOf(i, 0) })
    })
    tell('contents', listed, 'entry(s) of the contents list', {})
    tell('contents', printed, 'entry(s) of the list of printed pages', {})
    return problems
  }

  /** Also of an element that no block is told of. */
  private hasElement(document: number, id: string): boolean {
    const elements = this.positions(document)?.elements
    return elements !== undefined && (elements.has(id) || elements.has(decodeFragment(id)))
  }

  // ── content ──

  private content(document: number): Content {
    let content = this.contents.get(document)
    if (!content) {
      const { href } = this.documents[document]
      const blocks = this.source.blocksByHref(href)
      const isLost = blocks.length === 0 && this.source.openTextResource(href) === undefined
      const { places, info = {} } = pageOf.get(blocks) ?? {}
      if (places) this.pages.add(document)
      const page = { blocks, places, info }
      content = isLost ? missingContent(document, lostFile(href, this.source['archive'].whyLost(href), 'page')) : contentOf(document, page, this.metadata.language)
      this.contents.set(document, content)
      this.source.forget(href) // the same in another form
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
    // Spans are half-open. Reading the next page here also spent its text budget.
    const behind = to.leaf === 0 && to.letter === 0 ? to.document : to.document + 1
    for (let document = from.document; document < behind; document++) {
      const content = this.content(document)
      if (document === from.document && from.leaf > content.leaves.length) invalidArgument('this place is not in this book')
      yield content
    }
  }

  private *filesIn(span: Span): Generator<readonly Leaf[]> {
    for (const { leaves } of this.contentsIn(span)) yield leaves
  }

  private *leavesIn(span: Span): Generator<Leaf> {
    for (const { leaves } of this.contentsIn(span)) yield* leavesIn(leaves, span)
  }

  blocks(span: Span): readonly Block[] {
    return this.blocksIn(span, true)
  }

  private blocksIn(span: Span, isForApp: boolean): readonly Block[] {
    const parts = [...this.contentsIn(span)].map((content) => cutBlocks((isForApp ? this.locked(content) : content).blocks, span))
    return parts.length === 1 ? parts[0] : parts.flat()
  }

  private readonly lockedContents = new WeakSet<Content>()
  /** What an app gets of a book it cannot change: that would change the book. Only then, as it takes its time. */
  private locked(content: Content): Content {
    if (!this.lockedContents.has(content)) {
      frozen(content.blocks)
      this.lockedContents.add(content)
    }
    return content
  }

  leafBlocks(span: Span): readonly LeafBlock[] {
    const blocks: LeafBlock[] = []
    for (const content of this.contentsIn(span)) for (const { block, isEmptyCell } of leavesIn(this.locked(content).leaves, span)) if (!isEmptyCell) blocks.push(cutLeaf(block, span))
    return blocks
  }

  text(span: Span, options?: TextOptions): string {
    return textOf(this.leavesIn(span), span, plainText(options))
  }

  html(span: Span, options: HtmlOptions = {}): string {
    // one picture may stand in a page a thousand times
    const urls = new Map<string, string | undefined>()
    let left = MAX_PICTURES
    const urlOf = (src: string): string | undefined => {
      if (!urls.has(src)) urls.set(src, left > 0 ? this.dataUrl(src) : undefined)
      const url = urls.get(src)
      left -= url?.length ?? 0
      return left > 0 ? url : undefined
    }
    return new HtmlWriter(options, urlOf).blocks(this.blocksIn(span, false))
  }

  /** Only the type can have letters that an attribute cannot. */
  private dataUrl(src: string): string | undefined {
    const file = this.file(src)
    return file && `data:${escapeAttr(file.mediaType)};base64,${base64(file.bytes)}`
  }

  search(words: string, options?: SearchOptions): readonly Match[] {
    return [...search((span) => this.filesIn(span), this.span, words, options)]
  }

  passages(options: PassageOptions = {}): readonly Passage[] {
    const cutter = new PassageCutter(options, this.span)
    const { chapters } = this
    const first = cutter.span.start === this.span.start ? 0 : this.chapterList.indexAt(cutter.span.start, partsOf(cutter.span.start).document)
    for (let i = first; i < chapters.length; i++) {
      const chapter = chapters[i]
      if (chapter.own.start >= cutter.span.end) break
      const [start, end] = [later(chapter.own.start, cutter.span.start), earlier(chapter.own.end, cutter.span.end)]
      if (start < end) cutter.addChapter(chapter, this.leavesIn({ start, end }))
    }
    return cutter.finish()
  }

  // ── files ──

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

  private get chapterList(): ChapterList {
    return (this.chapterLists ??= new ChapterList({
      source: this.source,
      documents: this.documents,
      documentOf: (href) => this.documentOf(href),
      anchorOf: (href) => this.anchorOf(href),
      leafAt: (document, block) => this.content(document).leafOf[block] ?? 0,
      headingOf: (document) => this.headingOf(document),
    }))
  }

  get chapters(): readonly Chapter[] {
    return this.chapterList.chapters
  }

  /** The very block that has the id, or the start of the file. */
  private anchorOf(href: string): Anchor | undefined {
    const [path, fragment] = splitHrefAnchor(href)
    // addresses escape an id, `id` attributes do not; some books escape both
    const names = fragment === '' ? [] : [fragment, decodeFragment(fragment)]
    const document = path === '' ? this.documentWith(names) : this.documentOf(href)
    if (document === undefined) return undefined
    const ids = this.idsIn(document)
    const mark = ids.get(names[0]) ?? ids.get(names[1])
    if (mark) return { document, leaf: mark.leaf, type: mark.type }
    const [first] = this.content(document).marks
    return { document, leaf: 0, type: first?.leaf === 0 ? first.type : undefined }
  }

  private idsIn(document: number): ReadonlyMap<string, Mark> {
    const known = this.ids.get(document)
    if (known) return known
    const ids = new Map<string, Mark>()
    for (const mark of this.content(document).marks) for (const id of mark.ids) if (id && !ids.has(id)) ids.set(id, mark)
    this.ids.set(document, ids)
    return ids
  }

  /** For `#id` alone, which many books write for a place in another file: the first file of the reading order that has it. */
  private documentWith(names: readonly string[]): number | undefined {
    if (names.length === 0) return undefined
    if (!this.allIds) {
      this.allIds = new Map()
      for (const [document, { isInReadingOrder }] of this.documents.entries()) {
        if (isInReadingOrder) for (const id of this.idsIn(document).keys()) if (!this.allIds.has(id)) this.allIds.set(id, document)
      }
    }
    const found = names.flatMap((id) => this.allIds!.get(id) ?? [])
    return found.length === 0 ? undefined : Math.min(...found)
  }

  private headingOf(document: number): string {
    const heading = this.content(document).leaves.find(({ block }) => block.kind === 'heading' && lettersOf(block).trim() !== '')
    return heading ? lettersOf(heading.block as Extract<LeafBlock, { kind: 'heading' }>).replace(/\s+/g, ' ').trim() : ''
  }

  blockAt(place: Place): LeafBlock | undefined {
    const { document, leaf } = partsOf(place)
    if (document >= this.documents.length) return undefined
    const { leaves } = this.locked(this.content(document))
    // an empty cell is no block
    for (let at = leaf; at < leaves.length; at++) if (!leaves[at].isEmptyCell) return leaves[at].block
    return undefined
  }

  chapterAt(place: Place): Chapter {
    return this.chapters[this.chapterList.indexAt(place, partsOf(place).document)]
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
    const anywhere = path === '' && fragment !== '' ? this.anchorOf(href)?.document : undefined
    const document = path === '' ? anywhere : this.documentOf(href)
    if (document === undefined) return undefined
    const whole = { start: placeOf(document, 0), end: placeOf(document + 1, 0) }
    if (fragment === '') return whole
    const positions = this.positions(document)
    const element = positions?.elements.get(fragment) ?? positions?.elements.get(decodeFragment(fragment))
    // nothing, at the start of the file: a browser goes there too, and a note that is not there must not be a whole chapter
    if (!positions || !element) return { start: whole.start, end: whole.start }
    const { leaves, leafOf } = this.content(document)
    const { starts, ends } = positions
    const from = firstOf(starts.length, (i) => starts[i] >= element.start)
    const to = firstOf(ends.length, (i) => ends[i] > element.end)
    const inside = leaves.slice(leafOf[from] ?? leaves.length, leafOf[to] ?? leaves.length)
    if (from < to && inside.some(shows)) return { start: inside[0].block.start, end: endOf(inside[inside.length - 1]) }
    const cells = this.cellsIn(document, positions, element)
    if (cells) return cells
    // in a block, or between two: that one, or the next that shows something
    const id = this.anchorOf(href)!
    const part = from > 0 && ends[from - 1] > element.start ? this.partAt(document, positions, from - 1, element.start) : undefined
    return this.firstShown(document, part ?? id.leaf) ?? whole
  }

  /** All that stands in the cells of a cell, a row, or a table in a cell. */
  private cellsIn(document: number, { ranges }: Positions, { start, end }: SourceRange): Span | undefined {
    const { leaves, cells } = this.content(document)
    const [first, behind] = [firstOf(ranges.length, (i) => ranges[i].start > start), firstOf(ranges.length, (i) => ranges[i].start >= end)]
    if (first >= behind) return undefined
    const last = behind - 1
    // the first cell is the outermost; behind the last one, text may stand below a table in it
    const depth = leaves[cells[first]].rows.length
    let to = cells[last]
    const rowAt = (leaf: number) => leaves[leaf].rows[depth - 1]?.row
    while (to + 1 < (cells[last + 1] ?? leaves.length) && rowAt(to + 1) !== undefined && rowAt(to + 1) === rowAt(to)) to++
    return { start: leaves[cells[first]].block.start, end: leaves[to].block.end }
  }

  /** The cell or caption at this place in the source, if it is in one. */
  private partAt(document: number, { starts, ranges, captions }: Positions, block: number, at: number): number | undefined {
    const { leaves, cells, leafOf } = this.content(document)
    // the innermost one begins last
    const nearest = firstOf(ranges.length, (i) => ranges[i].start > at) - 1
    let index = nearest
    while (index >= 0 && ranges[index].start >= starts[block] && ranges[index].end < at) index--
    let found = index >= 0 && ranges[index].end >= at ? (cells[index] as number | undefined) : undefined
    if (found !== undefined && index < nearest) {
      // behind a table in this cell
      const depth = leaves[found].rows.length
      let behind = cells[nearest] + 1
      while (behind < leaves.length && leaves[behind].rows.length > depth) behind++
      if (leaves[behind]?.rows.length === depth && cells[firstOf(cells.length, (i) => cells[i] >= behind)] !== behind) found = behind
    }
    const caption = captions.get(block)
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

  /** Where the targets of links stand in a file. Little, so that it is kept: links lead to one file and another in turn. */
  private positions(document: number): Positions | undefined {
    let known = this.positionsOf.get(document)
    if (!known) {
      const { trace, elements } = this.trace(document) ?? {}
      if (!trace || !elements) return undefined
      const { places } = trace
      const captions = new Map(places.flatMap(({ caption }, i): [number, SourceRange][] => (caption ? [[i, caption]] : [])))
      known = { elements: withOwnNames(elements), starts: Uint32Array.from(places, ({ start }) => start), ends: Uint32Array.from(places, ({ end }) => end), captions, ranges: rangesOf(trace) }
      this.positionsOf.set(document, known)
    }
    return known
  }
  private readonly positionsOf = new Map<number, Positions>()

  /** The source of a file and where all stands in it: only of the last ones asked for. */
  private trace(document: number) {
    let traced = this.traces.find((one) => one.document === document)
    if (!traced) {
      const { href } = this.documents[document]
      const source = this.source.openTextResource(href)
      const { leafOf } = this.content(document)
      if (source === undefined || !this.pages.has(document)) return undefined
      const { trace } = traceXhtmlBlocks(source, { baseHref: href, blockAttributes: true })
      traced = { document, trace, elements: elementsById(trace.source), leafOf }
      this.traces.unshift(traced)
      this.traces.length = Math.min(this.traces.length, 3)
    }
    return traced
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

  printedPageAt(at: Place | Span): string | undefined {
    if (typeof at === 'string') return this.printedPage(at)
    checkSpan(at)
    const first = this.printedPage(at.start)
    // Without any page labels even the last letter need not be read.
    if (!this.printedDocuments.length || at.start === at.end) return first
    // where the span ends, no letter of it stands; the one before may be on another page
    const { document, leaf, letter } = partsOf(at.end)
    const lastOf = (file: number): Place => {
      const { leaves } = this.content(file)
      return leaves.length === 0 ? (file > 0 ? lastOf(file - 1) : at.start) : lastLetterOf(leaves[leaves.length - 1])
    }
    const before = letter > 0 ? placeOf(document, leaf, letter - 1) : leaf > 0 ? lastLetterOf(this.content(document).leaves[leaf - 1]) : document > 0 ? lastOf(document - 1) : at.start
    const last = this.printedPage(later(before, at.start))
    return first === last || last === undefined ? first : first === undefined ? last : `${first}–${last}`
  }

  private printedPage(place: Place): string | undefined {
    const { document } = partsOf(place)
    if (!this.printed) {
      const labels = new Map<number, { href: string; label: string }[]>()
      this.printed = new Map()
      for (const { href, label } of this.source.pageList) {
        const at = this.documentOf(href)
        if (at === undefined) continue
        const same = labels.get(at)
        if (same) same.push({ href, label })
        else labels.set(at, [{ href, label }])
      }
      this.pageLabels = labels
      this.printedDocuments = [...labels.keys()].sort((a, b) => a - b)
    }
    const files = this.printedDocuments
    for (let i = firstOf(files.length, (i) => files[i] > document) - 1; i >= 0; i--) {
      const pages = this.printedIn(files[i])
      const last = firstOf(pages.length, (i) => pages[i].place > place) - 1
      if (last >= 0) return pages[last].label
    }
    return undefined
  }

  private printedDocuments: number[] = []
  private pageLabels = new Map<number, { href: string; label: string }[]>()

  /** The printed pages that begin in this file. */
  private printedIn(document: number): { place: Place; label: string }[] {
    let pages = this.printed!.get(document)
    if (!pages) {
      pages = (this.pageLabels.get(document) ?? []).flatMap(({ href, label }) => {
        // one whose id is not there would be the page of all the file
        const [, id] = splitHrefAnchor(href)
        const isThere = id === '' || this.idsIn(document).has(id) || this.idsIn(document).has(decodeFragment(id)) || this.hasElement(document, id)
        return label && isThere ? [{ place: this.exactPlace(document, href), label }] : []
      })
      pages.sort((a, b) => (a.place < b.place ? -1 : a.place > b.place ? 1 : 0))
      this.printed!.set(document, pages)
    }
    return pages
  }

  /** Where a link leads, to the letter: a page of a printed book often ends inside a paragraph. */
  private exactPlace(document: number, href: string): Place {
    const { leaf } = this.anchorOf(href)!
    const [, fragment] = splitHrefAnchor(href)
    const { trace, elements, leafOf } = (fragment !== '' && this.trace(document)) || {}
    const element = elements?.get(fragment) ?? elements?.get(decodeFragment(fragment))
    if (!trace || !element) return placeOf(document, leaf)
    const { places, source } = trace
    const index = firstOf(places.length, (i) => places[i].end > element.start)
    const content = this.content(document)
    for (let at = leafOf![index] ?? Infinity; at < (leafOf![index + 1] ?? content.leaves.length); at++) {
      const { block, isEmptyCell } = content.leaves[at]
      const inside = isEmptyCell || !hasLetters(block) ? undefined : insideOf(content, trace, at)
      if (!inside || element.start < inside.start || element.start >= inside.end) continue
      const [before] = parseXhtmlBlocks(`<${block.kind === 'pre' ? 'pre' : 'p'}>${source.slice(inside.start, element.start)}`)
      const letters = lettersOf(block as TextBlock)
      let letter = before ? (before.inlines ?? []).reduce((sum, { kind, text = '' }) => sum + (kind === 'image' ? 0 : text.length), 0) : 0
      while (/\s/.test(letters[letter] ?? '')) letter++
      return letter < letters.length ? placeOf(document, at, letter) : later(placeOf(document, leaf), block.end)
    }
    return placeOf(document, leaf)
  }

  // ── bookmarks ──

  bookmark(at: Place | Span): Bookmark {
    const span = typeof at === 'string' ? { start: at, end: at } : at
    checkSpan(span)
    if (partsOf(span.start).document >= this.documents.length) {
      // the end of the book is behind its last letter
      const last = this.contentsLast()
      return this.bookmark(last ?? invalidArgument('this place is not in this book'))
    }
    return bookmarkOf({ leavesOf: this.leavesOf, words: this.words, progressAt: (place) => this.progressAt(place) }, span)
  }

  private contentsLast(): Place | undefined {
    for (let i = this.documents.length - 1; i >= 0; i--) {
      const last = this.content(i).leaves.at(-1)
      if (last) return last.block.end
    }
    return undefined
  }

  locate(bookmark: Bookmark): Span | undefined {
    return locateIn({ leavesOf: this.leavesOf, words: this.words, count: this.documents.length, progressAt: (place) => this.progressAt(place) }, bookmark)
  }
}

/** What stands inside the element of a leaf block, cell, or caption. Undefined for a cell with more than one block. */
export function insideOf({ cells, leaves, leafOf }: Content, trace: Trace, leaf: number): SourceRange | undefined {
  const block = firstOf(leafOf.length, (i) => leafOf[i] > leaf) - 1
  const place = trace.places[block]
  if (leaves[leaf]?.isCaption) return place?.caption
  const depth = leaves[leaf]?.rows.length ?? 0
  if (depth === 0) return place && (place.inner ?? place)
  const at = firstOf(cells.length, (i) => cells[i] >= leaf)
  let cell = cells[at] === leaf ? at : -1
  // of a cell that begins with a table and the first cell of that table, the inner one
  while (cell !== -1 && cells[cell + 1] === leaf) cell++
  const ranges = rangesOf(trace)
  const next = cells[cell + 1] ?? Infinity
  const hasTable = cell !== -1 && ranges[cell + 1] !== undefined && ranges[cell + 1].start < ranges[cell].end
  // the next leaf is in this cell too
  const hasMore = hasTable || (leaves[leaf + 1] !== undefined && leaf + 1 < (leafOf[block + 1] ?? leaves.length) && next > leaf + 1 && leaves[leaf + 1].rows.length >= depth)
  return cell === -1 || hasMore ? undefined : ranges[cell]
}

/** Of all cells of a page, in order. */
const knownRanges = new WeakMap<Trace, readonly SourceRange[]>()
function rangesOf(trace: Trace): readonly SourceRange[] {
  let ranges = knownRanges.get(trace)
  if (!ranges) knownRanges.set(trace, (ranges = [...trace.cells.values()]))
  return ranges
}

/** What changing a book needs to know of it, beyond what an app does. */
export interface Inside {
  source: Epub
  documents: readonly { href: string; isInReadingOrder: boolean }[]
  content(document: number): Content
  /** Of each chapter, the address of its entry in the contents list: '' if it has none, undefined if the list was made by Spine. */
  hrefs: readonly (string | undefined)[]
  anchorOf(href: string): { document: number; leaf: number } | undefined
  hasId(document: number, id: string): boolean
  /** The book has no contents list: Spine made one from its headings. */
  isListMade: boolean
}

export function insideBook(book: BookReader): Inside {
  return { source: book['source'], documents: book['documents'], content: (i) => book['content'](i), hrefs: book['chapterList'].hrefs, anchorOf: (href) => book['anchorOf'](href), isListMade: book['source'].toc.some((item) => headingOf.has(item)), hasId: (document, id) => book['idsIn'](document).has(id) || book['idsIn'](document).has(decodeFragment(id)) }
}

/** Names that are parts of the source would keep all of it in the memory. */
function withOwnNames(elements: ReadonlyMap<string, SourceRange>): ReadonlyMap<string, SourceRange> {
  const names = [...elements.keys()].join('\n').split('\n')
  return names.length === elements.size ? new Map([...elements.values()].map((range, i) => [names[i], range])) : elements
}

/** Has it text, a picture, or a line of its own? */
function shows({ block, isEmptyCell }: Leaf): boolean {
  if (isEmptyCell) return false
  return !hasLetters(block) || block.inlines.some((inline) => inline.kind === 'image' || inline.text.trim() !== '')
}

const endOf = ({ block }: Leaf): Place => block.end

const lastLetterOf = ({ block }: Leaf): Place => {
  const { document, leaf, letter } = partsOf(block.end)
  return placeOf(document, leaf, Math.max(0, letter - 1))
}

export interface OpenOptions {
  /** Bytes that one file inside may unpack to; not the size of `bytes`. What is above it is missing, as if damaged. Default 256 MB. */
  maxUnpackedFileBytes?: number | undefined
  /** Bytes of text to unpack for one book. A page that is asked for when so much was read is missing: which ones depends on what was read first. Default 256 MB. */
  maxTextBytes?: number | undefined
}

export function checkOpenOptions(options: OpenOptions): void {
  checkNames('the options', options, ['maxUnpackedFileBytes', 'maxTextBytes'])
  for (const name of ['maxUnpackedFileBytes', 'maxTextBytes'] as const) {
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
/** Also the kinds that Spine cannot read: Topaz and KFX. */
const isKindle = (bytes: Uint8Array): boolean => /^(?:BOOKMOBI|TEXtREAd)$/.test(text(bytes, 60, 68)) || /^(?:TPZ|CONT|\xeaDRMION)/.test(text(bytes, 0, 8))

/** Letters of `data:` addresses in the HTML of one call. A real chapter with all its pictures has a tenth of that; a file made to fill the memory has more. */
const MAX_PICTURES = 64_000_000

/** A page, or what tells of the pages, that is there and cannot be read. */
const isBroken = (bytes: Uint8Array): boolean => isCutOff(bytes) || readCentralDirectory(bytes).some((entry) => /(?:\.opf|html?|^META-INF\/container\.xml)$/i.test(entry.name) && !readEntry(bytes, entry))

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
  const { maxUnpackedFileBytes, maxTextBytes } = options
  const codeOf = (code: string) => {
    const format = detectFormat(given)
    if (format === 'kindle') return 'wrong_format'
    // an archive of something else, or one that ends too early to be read
    return code === 'invalid_zip' || code === 'no_spine' ? (format !== 'epub' ? 'not_a_book' : code === 'invalid_zip' || isBroken(given) ? 'damaged' : 'no_text') : undefined
  }
  return asNewErrors(() => new BookReader(readBook(given, { blockAttributes: true, ...(maxUnpackedFileBytes && { maxInflatedBytes: maxUnpackedFileBytes }) }, true, maxTextBytes)), codeOf)
}
