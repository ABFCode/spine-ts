// The pages of a changed book. Its chapters are a tree, which read in order is the whole
// text: so each file is looked for in what that order has become. Where most of it still
// stands together it stays the page it was, with what was put between its chapters inside;
// what has gone elsewhere becomes a part of the page there, or a page of its own.
import { decodeText } from '../../container'
import { decodeFragment, splitHrefAnchor } from '../../util'
import { traceXhtmlBlocks } from '../../xhtml'
import type { Container, SourceRange, Trace } from '../../trace'
import { decodeEntities } from '../../entities'
import { notShown } from '../problems'
import type { ChapterSpec, EpubSpec, TocEntrySpec } from '../../write/model'
import { hasLegacyXhtmlDoctype, declaredAsUtf8 } from '../../write/documentMetadata'
import { editPage, takeRanges, type PageEdit, type RangeEdit } from '../../write/editPage'
import { documentXhtml } from '../../write/xhtmlWriter'
import { repairDocument } from '../../write/repair'
import { isWellFormed } from '../../write/wellFormed'
import { insideOf } from '../openBook'
import { escapeAttr, escapeText } from '../../escape'
import { firstOf, hasLetters } from '../spans'
import { lettersOf, partsOf, placeOf, type Place } from '../place'
import { roleOfType } from '../roles'
import type { Problem } from '../types'
import { XhtmlWriter } from '../xhtml'
import { renderContent, wellFormed, type ContentPlace } from './content'
import { changeOver, type Changes, type Node, type TextChange } from './draft'
import { changeLinks, idsIn } from './links'
import { followTexts, isOverlay, overlayLinks } from './overlays'
import { idsOf, renderChapter } from './newBook'
import type { Content, NewChapter } from './newTypes'
import { tokenize } from '../../tokenizer'
import { encodeHref } from '../../write/escape'
import type { Book } from '../book'

/** A chapter's own part of one file: its leaves `from` up to `to`. */
interface Piece {
  node: Node
  document: number
  from: number
  to: number
}
type Element = Piece | { node: Node; added: Omit<NewChapter, 'depth'> }
const isPiece = (element: Element): element is Piece => 'document' in element

function append<T>(byFile: Map<number, T[]>, document: number, value: T): void {
  const list = byFile.get(document)
  if (list) list.push(value)
  else byFile.set(document, [value])
}

interface Page {
  source: string
  trace: Trace
  /** Of each flat block of the source, its first leaf. */
  leafOf: readonly number[]
}

const mark = (n: number): string => `<?spine-mark ${n}?>`
const MARKS = /<\?spine-mark \d+\?>/g

export class Assembler {
  private readonly hrefs: string[]
  /** The pages of the reading order as they were, by the number of their file. */
  private readonly specs = new Map<number, ChapterSpec>()
  private readonly pages = new Map<number, Page | undefined>()
  /** Where ids and files have gone. */
  private readonly moved = new Map<string, string>()
  /** Pages that are still there, if not all of them. */
  private readonly kept = new Set<string>()
  /** What links may no longer lead to. */
  private readonly gone = new Set<string>()
  private readonly names: Set<string>
  /** Of each id in new content, its address in the new book. */
  private readonly newIds = new Map<string, string>()
  /** Entries of the contents list that need an id in their file. */
  private readonly entries = new Map<Node, number>()
  /** The changes of blocks in each file. */
  private readonly texts = new Map<number, TextChange[]>()
  private count = 0
  private readonly isEpub2: boolean
  private linked: Set<string> | undefined
  /** Ids that stand before the first block of their chapter, and do not go along with it: where they lead. */
  private readonly led = new Map<string, string>()
  /** Pages that began with a chapter that is gone. */
  private readonly headless = new Set<string>()
  /** Pieces that go to another place, by their file, and what was made of them. */
  private readonly away = new Map<number, Piece[]>()
  private readonly fragments = new Map<Piece, string>()
  /** The ids of a page, with those that came into it. */
  private readonly idsOn = new Map<number, Set<string>>()
  /** Of a page that comes again in the reading order, the number of its first. */
  private readonly firsts = new Map<number, number>()
  private readonly edits = new Map<TextChange, (PageEdit | RangeEdit)[]>()
  private readonly ownIds = new Map<string, string>()
  /** Ids that a recording is of, and those of them that are not read anymore. */
  private voiced: Set<string> | undefined
  private readonly unread = new Set<string>()
  private readonly lastNumbers = new Map<string, number>()
  /** Where chapters begin. */
  private begins: Set<Place> | undefined

  constructor(private readonly book: Book, private readonly changes: Changes, private readonly spec: EpubSpec, private readonly report: (problem: Problem) => void) {
    const { documents, source } = changes.inside
    this.hrefs = documents.map(({ href }) => href)
    this.isEpub2 = spec.target === 'epub2'
    // the same page twice in the reading order is written once
    const seen = new Map<string, number>()
    let at = 0
    source.spine.forEach(({ href }, i) => {
      if (href && seen.has(href)) this.firsts.set(i, seen.get(href)!)
      if (!href || seen.has(href)) return
      seen.set(href, i)
      const chapter = spec.chapters[at++]
      this.specs.set(i, chapter)
      this.hrefs[i] = chapter.href ?? href
    })
    this.names = new Set([...spec.chapters.map(({ href }) => href ?? ''), ...(spec.resources ?? []).map(({ href }) => href), spec.navHref ?? ''])
  }

  private freeName(like: string, isPage = true): string {
    const dot = like.lastIndexOf('.')
    const [stem, extension] = dot > like.lastIndexOf('/') ? [like.slice(0, dot), like.slice(dot)] : [like, '.xhtml']
    for (let i = this.lastNumbers.get(stem) ?? 2; ; i++) {
      this.lastNumbers.set(stem, i)
      const name = `${stem}-${i}${!isPage || /\.x?html?$/i.test(extension) ? extension : '.xhtml'}`
      if (this.names.has(name)) continue
      this.names.add(name)
      return name
    }
  }

  // ── pages ──

  /** The text of a page, if it is one that can be changed. */
  private pageOf(document: number): Page | undefined {
    if (!this.pages.has(document)) this.pages.set(document, this.readPage(document))
    return this.pages.get(document)
  }

  private readPage(document: number): Page | undefined {
    const { inside } = this.changes
    const { leaves, leafOf } = inside.content(document)
    if (leaves.some(({ block }) => block.kind === 'missing')) return undefined
    const chapter = this.specs.get(document)
    const kept = chapter ? sourceOf(chapter) : inside.source.openTextResource(this.hrefs[document])
    const href = this.hrefs[document]
    const read = (source: string): Page | undefined => {
      const { blocks, trace } = traceXhtmlBlocks(source, { baseHref: href, blockAttributes: true })
      // words in angle brackets are read as text: the source must be what was read
      return trace.source === source && blocks.length === leafOf.length ? { source, trace, leafOf } : undefined
    }
    if (kept !== undefined) {
      const source = kept.replace(/\r\n?/g, '\n')
      const page = isWellFormed(source, this.isEpub2 && hasLegacyXhtmlDoctype(source)) ? read(source) : undefined
      if (page) return page
    }
    if (inside.source.openTextResource(inside.documents[document].href) === undefined) return undefined
    // else made anew, which changes no word
    const page = read(this.madeAnew(document))
    if (page) this.report({ code: 'markup', severity: 'repaired', message: `the page ${href} could not be changed as it is; made anew from its blocks`, href })
    return page
  }

  /** A page from its blocks, with the head it had. */
  madeAnew(document: number, isPlain = false): string {
    const href = this.hrefs[document]
    const body = new XhtmlWriter({ baseHref: href, isEpub2: this.isEpub2, isPlain }).blocks(this.changes.inside.content(document).blocks)
    const chapter: Partial<ChapterSpec> = this.specs.get(document) ?? {}
    const { id: _, ...attributes } = chapter.bodyAttributes ?? {}
    // what the page is, which an element that is not made again may have said
    const [first] = this.changes.inside.content(document).marks
    const type = first?.leaf === 0 && !this.isEpub2 && roleOfType(first.type) ? first.type! : undefined
    const inside = type === undefined ? body : `<section epub:type="${escapeAttr(type)}">\n${body}\n</section>`
    const { id: __, ...htmlAttributes } = chapter.htmlAttributes ?? {}
    return documentXhtml(inside || '<p></p>', {
      title: chapter.documentTitle ?? (chapter.title?.trim() || this.book.metadata.title || href),
      language: chapter.language ?? (this.book.metadata.language || undefined),
      dir: chapter.dir,
      htmlAttributes,
      headAttributes: chapter.headAttributes,
      bodyAttributes: isPlain ? {} : attributes,
      headMetadata: chapter.headMetadata,
      headLinks: isPlain ? [] : chapter.headLinks,
      cssHrefs: isPlain ? [] : chapter.cssHrefs,
      baseHref: href,
      viewport: chapter.viewport,
      inlineStyles: isPlain ? [] : chapter.inlineStyles,
      target: this.isEpub2 ? 'epub2' : 'epub3',
    })
  }

  /** Every page from its blocks: clean, and in the version that is asked for. */
  makeAllAnew(isPlain: boolean): void {
    for (const document of this.specs.keys()) {
      const { leaves } = this.changes.inside.content(document)
      if (leaves.some(({ block }) => block.kind === 'missing') || sourceOf(this.specs.get(document)!) === undefined) continue
      this.setPage(document, this.madeAnew(document, isPlain))
      const { href } = this.changes.inside.documents[document]
      for (const problem of notShown(this.changes.inside.source.openTextResource(href) ?? '', href)) this.report({ ...problem, severity: 'lost' })
    }
  }

  // ── what goes where ──

  assemble(): EpubSpec {
    const { isRearranged } = this.changes
    const texts = [...this.changes.texts, ...this.renamedHeadings(this.changes.root)]
    for (const change of texts) {
      for (const [document, one] of this.splitByFile(change)) this.addText(document, one)
    }
    for (const { content, html } of texts) for (const id of content ? idsOf({ content }) : html !== undefined ? idsOf({ content: { html } }) : []) this.newIds.set(id, '')
    // a book without a contents list gets one, whose entries need something to name
    if (this.changes.inside.isListMade) this.findEntriesNeedingIds(this.changes.root)
    if (!isRearranged && this.entries.size === 0) {
      for (const [document, changes] of this.texts) this.setPage(document, this.changedPage(document, changes, [], new Set()))
      const spec = { ...this.spec }
      this.noteGone(spec, [])
      const done = this.relink(spec)
      this.followVoices(done)
      return done
    }
    const elements = this.elementsOf(this.changes.root)
    const cuts = this.piecesGone()
    this.collectNewIds(elements)
    if (!this.changes.inside.isListMade) this.findEntriesNeedingIds(this.changes.root)
    return this.arrange(elements, cuts)
  }

  private addText(document: number, change: TextChange): void {
    const first = this.firsts.get(document)
    if (first === undefined) {
      const others = this.texts.get(document)
      if (others) others.push(change)
      else this.texts.set(document, [change])
      return
    }
    // the page is there once, whatever its place in the order: what was done to it already counts
    const { length } = this.changes.inside.content(document).leaves
    const at = (place: Place) => {
      const parts = partsOf(place)
      return parts.document < document ? placeOf(first, 0) : parts.document > document ? placeOf(first, length) : placeOf(first, parts.leaf, parts.letter)
    }
    const same = { ...change, start: at(change.start), end: at(change.end) }
    const isThere = this.texts.get(first)?.some((one) => (one.kind === 'insert') === (same.kind === 'insert') && (one.start === same.start || (one.start < same.end && same.start < one.end)))
    if (!isThere) this.addText(first, same)
  }

  /** A new title goes into the heading of its chapter too, if that says the old one. */
  private renamedHeadings(node: Node): TextChange[] {
    const own = (): TextChange[] => {
      if (node.index === undefined || node.isGone) return []
      const { title } = this.book.chapters[node.index]
      if (node.title === title || title === '' || node.title === '') return []
      const squeeze = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase()
      const [piece] = this.piecesOf(node)
      if (!piece) return []
      const { leaves } = this.changes.inside.content(piece.document)
      const heading = leaves.slice(piece.from, piece.to).find(({ block }) => hasLetters(block) && lettersOf(block).trim() !== '')?.block
      if (heading?.kind !== 'heading' || squeeze(lettersOf(heading)) !== squeeze(title)) return []
      const { document, leaf } = partsOf(heading.start)
      const [start, end] = [heading.start, placeOf(document, leaf + 1)]
      // unless the app has a heading of its own
      return changeOver(this.changes, start, end) ? [] : [{ start, end, kind: 'inside', html: escapeText(node.title), isTitle: true }]
    }
    return [...own(), ...node.children.flatMap((child) => this.renamedHeadings(child))]
  }

  /** A change of blocks over several files is one for each. */
  private splitByFile(change: TextChange): [number, TextChange][] {
    const [from, to] = [partsOf(change.start), partsOf(change.end)]
    if (change.kind === 'insert' || from.document === to.document) return [[change.isBehind && from.leaf === 0 && from.document > 0 ? from.document - 1 : from.document, change]]
    const parts: [number, TextChange][] = []
    for (let document = from.document; document <= to.document; document++) {
      if (document === to.document && to.leaf === 0) break
      parts.push([document, document === from.document ? change : { ...change, content: { text: '' } }])
    }
    return parts
  }

  private piecesOf(node: Node): Piece[] {
    if (node.index === undefined) return []
    const { inside } = this.changes
    const { own } = this.book.chapters[node.index]
    const [start, end] = [partsOf(own.start), partsOf(own.end)]
    const pieces: Piece[] = []
    for (let document = start.document; document <= Math.min(end.document, inside.documents.length - 1); document++) {
      if (document === end.document && end.leaf === 0) break
      if (this.firsts.has(document)) continue
      const { length } = inside.content(document).leaves
      const [from, to] = [document === start.document ? this.edge(document, start.leaf) : 0, document === end.document ? this.edge(document, end.leaf) : length]
      if (from < to || length === 0) pieces.push({ node, document, from, to })
    }
    return pieces
  }

  /** Where a chapter begins that is said to begin at this leaf. Many books have an empty paragraph above its heading, with the id that links name. */
  private edge(document: number, leaf: number, isEnd = false): number {
    if (leaf === 0) return 0
    this.begins ??= new Set(this.book.chapters.map(({ own }) => own.start))
    const { leaves } = this.changes.inside.content(document)
    let edge = leaf
    for (let at = leaf - 1; at >= 0 && leaves[at].rows.length === 0; at--) {
      const { block } = leaves[at]
      if (!hasLetters(block) || block.inlines.some((inline) => inline.kind === 'image' || inline.text.trim() !== '')) break
      if (this.begins.has(placeOf(document, at))) break
      if (block.ids || isEnd) edge = at
    }
    return edge
  }

  private elementsOf(node: Node): Element[] {
    const own: Element[] = node.isGone ? [] : node.added ? [{ node, added: node.added }] : this.piecesOf(node)
    return [...own, ...node.children.flatMap((child) => this.elementsOf(child))]
  }

  private piecesGone(): Piece[] {
    const collect = (node: Node): Piece[] => [...(node.isGone ? this.piecesOf(node) : []), ...node.children.flatMap(collect)]
    return collect(this.changes.root)
  }

  /** Ids of a page from a leaf on, up to another. */
  private idsFrom(document: number, from: number, to = Infinity): string[] {
    const { marks } = this.changes.inside.content(document)
    const ids: string[] = []
    for (let i = firstOf(marks.length, (i) => marks[i].leaf >= from); i < marks.length && marks[i].leaf < to; i++) {
      for (const id of marks[i].ids) ids.push(id)
    }
    return ids
  }

  /** Links to a chapter often name an empty element above it, in the wrapper around it or at the end of the file before. Where the chapter goes
   *  and that stays, they are led to the chapter itself. */
  private leadIds(elements: readonly Element[], cuts: readonly Piece[], isInPlace: (i: number) => boolean): void {
    const lead = (document: number, ids: readonly string[], to: string | undefined) => {
      for (const id of ids) {
        const from = `${this.hrefs[document]}#${id}`
        if (to === undefined) this.gone.add(from)
        else this.led.set(from, to)
      }
    }
    const { inside } = this.changes
    /** Those of elements that stand wholly between two blocks. */
    const above = (piece: Piece): string[] => {
      const ids = this.idsFrom(piece.document, piece.from, piece.from + 1)
      const page = ids.length === 0 ? undefined : this.pageOf(piece.document)
      if (!page) return []
      const { places } = page.trace
      const at = this.flatAt(page, piece.from)
      return places[at] ? emptyIdsIn(page.source.slice(at === 0 ? Math.max(0, page.source.search(/<body[\s>]/i)) : places[at - 1].end, places[at].start)) : []
    }
    /** At the end of a file, what nobody sees is of the chapter that begins the next. */
    const below = (piece: Piece): string[] => {
      const { document, from, node } = piece
      if (document === 0 || (from > 0 && this.edge(document, from, true) > 0) || this.book.chapters[node.index!].own.start < placeOf(document, 0)) return []
      const { length } = inside.content(document - 1).leaves
      return length > 0 ? this.idsFrom(document - 1, this.edge(document - 1, length, true)) : []
    }
    /** Is all that was before a piece, up to the end of the file before, still there? */
    const isBehindFile = (i: number): boolean => {
      const { document, from } = elements[i] as Piece
      const before = elements[i - 1] as Element | undefined
      if (!before || !isPiece(before)) return false
      if (from === 0) return before.document === document - 1 && before.to >= inside.content(document - 1).leaves.length
      return before.document === document && before.to === from && isBehindFile(i - 1)
    }
    elements.forEach((element, i) => {
      if (!isPiece(element)) return
      const { document, from, node } = element
      const isFirst = i === 0 || !isPiece(elements[i - 1]) || (elements[i - 1] as Piece).document !== document
      // for those that go elsewhere see `fragmentOf`
      if (isInPlace(i) && from === 0 && !isFirst) lead(document, above(element), this.hrefs[document])
      const ids = below(element)
      if (ids.length === 0 || isBehindFile(i)) return
      if (from > 0) this.entries.set(node, document)
      lead(document - 1, ids, from === 0 ? this.hrefs[document] : `${this.hrefs[document]}#${this.idOf(node)}`)
    })
    if (!cuts.length) return
    // A part that begins at the same place as a removed chapter may stay.
    const kept = new Set<Place>()
    const visit = (node: Node) => {
      if (!node.isGone && node.index !== undefined && node.title !== '') kept.add(this.book.chapters[node.index].own.start)
      node.children.forEach(visit)
    }
    visit(this.changes.root)
    for (const cut of cuts) {
      lead(cut.document, above(cut), undefined)
      const ids = below(cut)
      if (ids.length > 0) lead(cut.document - 1, ids, undefined)
      if (cut.from === 0 && !kept.has(placeOf(cut.document, 0))) this.headless.add(this.hrefs[cut.document])
    }
  }

  private collectNewIds(elements: readonly Element[]): void {
    for (const element of elements) if (!isPiece(element)) for (const id of idsOf(element.added)) this.newIds.set(id, '')
  }

  /** Files whose chapters all stand one after another, with nothing between, need no second look. */
  private arrange(elements: readonly Element[], cuts: readonly Piece[]): EpubSpec {
    const { texts, entries } = this
    const positions = new Map<number, number[]>()
    elements.forEach((element, i) => {
      if (isPiece(element)) append(positions, element.document, i)
    })
    /** Of each element, the file whose page it is in. */
    const home = new Array<number | undefined>(elements.length)
    /** Elements that stand where they always did in the page of their file. */
    const inPlace = new Set<number>()
    const pages: { document: number; first: number; last: number }[] = []
    const claim = (document: number, kept: readonly number[]) => {
      const [first, last] = [kept[0], kept[kept.length - 1]]
      for (let i = first; i <= last; i++) home[i] = document
      for (const i of kept) inPlace.add(i)
      pages.push({ document, first, last })
    }
    const weight = (i: number) => {
      const element = elements[i]
      return isPiece(element) ? element.to - element.from + 1 : 0
    }
    const isNatural = (list: readonly number[]) => list[list.length - 1] - list[0] === list.length - 1 && list.every((i, n) => n === 0 || (elements[i] as Piece).from >= (elements[list[n - 1]] as Piece).to)
    const others: [number, number[]][] = []
    for (const [document, list] of positions) {
      if (isNatural(list)) claim(document, list)
      else others.push([document, list])
    }
    others.sort(([, a], [, b]) => b.reduce((sum, i) => sum + weight(i), 0) - a.reduce((sum, i) => sum + weight(i), 0))
    for (const [document, list] of others) {
      const kept = this.longestInOrder(list, elements, home, weight)
      if (kept.length > 0) claim(document, kept)
    }

    this.leadIds(elements, cuts, (i) => inPlace.has(i))
    elements.forEach((element, i) => {
      if (!isPiece(element) || inPlace.has(i)) return
      append(this.away, element.document, element)
    })

    const removed = new Map<number, Piece[]>()
    for (const cut of cuts) append(removed, cut.document, cut)
    const idsByFile = new Map<number, Node[]>()
    for (const [node, document] of entries) append(idsByFile, document, node)

    const output: { spec: ChapterSpec; at: number }[] = []
    const base = this.spec.chapters
    let last = 0
    let beside = -1
    /** The last page of the book up to here. */
    const neighbour = (i: number): ChapterSpec | undefined => {
      for (; last <= i; last++) {
        const element = elements[last]
        if (isPiece(element) && this.specs.has(element.document)) beside = element.document
      }
      return beside === -1 ? base[0] : this.specs.get(beside)
    }
    pages.sort((a, b) => a.first - b.first)
    const pageAt = new Map(pages.map((page) => [page.first, page]))
    // the address of a file names its beginning: with something in front of that, it needs an id
    for (const { document, first, last } of pages) {
      const start = positions.get(document)!.find((i) => (elements[i] as Piece).from === 0)
      if (start !== undefined && start > first && start <= last) this.moved.set(this.hrefs[document], `${this.hrefs[document]}#${this.startId(document)}`)
    }
    const resources = new Map((this.spec.resources ?? []).map((resource) => [resource.href, resource]))
    let lastInOrder = elements.length - 1
    while (lastInOrder >= 0 && isPiece(elements[lastInOrder]) && !this.changes.inside.documents[(elements[lastInOrder] as Piece).document].isInReadingOrder) lastInOrder--
    const isLastInOrder = (i: number) => i >= lastInOrder

    for (let i = 0; i < elements.length; ) {
      const page = pageAt.get(i)
      if (page) {
        const { document, first, last } = page
        this.kept.add(this.hrefs[document])
        const between = elements.slice(first, last + 1)
        const gone = removed.get(document) ?? []
        const away = this.away.get(document) ?? []
        const hasMore = between.some((_, n) => !inPlace.has(first + n))
        const ids = new Set(idsByFile.get(document))
        if (ids.size) {
          const kept = new Set(between.filter((_, n) => inPlace.has(first + n)).map(({ node }) => node))
          for (const node of ids) if (!kept.has(node)) ids.delete(node)
        }
        if (hasMore || away.length > 0 || gone.length > 0 || texts.has(document) || ids.size > 0) {
          const source = this.changedPage(document, texts.get(document) ?? [], [...gone, ...away], ids, { elements: between, isInPlace: (n) => inPlace.has(first + n) })
          this.setPage(document, source)
        }
        const spec = this.specs.get(document)
        if (spec) output.push({ spec, at: i })
        else if (!isLastInOrder(last)) {
          // a file that was only linked is now read in turn
          const { href } = this.changes.inside.documents[document]
          const resource = resources.get(href)
          resources.delete(href)
          output.push({ spec: { title: this.titleOf(elements[i].node), href, content: resource?.bytes ? { bytes: resource.bytes } : { xhtml: this.madeAnew(document) } }, at: i })
        }
        i = last + 1
        continue
      }
      const element = elements[i]
      if (!isPiece(element)) {
        output.push({ spec: this.pageOfNew(element, neighbour(i), depthOf(element.node)), at: i })
        i++
        continue
      }
      // pieces of one file that follow each other are one page
      let last = i
      for (;;) {
        const [now, next] = [elements[last] as Piece, elements[last + 1] as Element | undefined]
        if (!next || home[last + 1] !== undefined || !isPiece(next) || next.document !== now.document || next.from !== now.to) break
        last++
      }
      output.push({ spec: this.pageOfPieces(elements.slice(i, last + 1) as Piece[]), at: i })
      i = last + 1
    }
    const chapters = output.map(({ spec }) => spec)
    // files outside the reading order that have nothing left
    for (const { document } of cuts) {
      const isLeft = positions.has(document)
      if (!isLeft && !this.changes.inside.documents[document].isInReadingOrder) resources.delete(this.hrefs[document])
    }
    if (chapters.length === 0) chapters.push({ title: this.book.metadata.title, href: this.freeName('text/empty.xhtml'), content: { xhtml: '<p></p>' } })
    const spec: EpubSpec = { ...this.spec, chapters, resources: [...resources.values()] }
    for (const { document } of cuts) this.pageOf(document)
    this.noteGone(spec, cuts)
    spec.toc = this.contentsOf(this.changes.root, entries)
    if (spec.toc.length === 0) spec.toc = [{ label: this.book.metadata.title || chapters[0].title, href: chapters[0].href! }]
    const isAlive = ({ href }: TocEntrySpec) => {
      const at = this.changes.inside.anchorOf(href)
      return !at || !removed.get(at.document)?.some((cut) => cut.from <= at.leaf && at.leaf < cut.to)
    }
    spec.landmarks = (this.spec.landmarks ?? []).filter(isAlive)
    spec.pageList = (this.spec.pageList ?? []).filter(isAlive)
    this.untitled = this.untitledIn(this.changes.root)
    const done = this.relink(spec)
    this.followVoices(done)
    if (cuts.length > 0) this.dropUnused(done)
    return done
  }

  /** Pictures, sounds, and styles that only what was removed had. */
  private dropUnused(spec: EpubSpec): void {
    const filesOf = (source: string | undefined, href: string, to: Set<string>) => {
      if (source === undefined) return
      changeLinks(source, href, (link) => {
        to.add(link.split('#')[0])
        return undefined
      })
    }
    const [before, after] = [new Set<string>(), new Set<string>()]
    this.changes.inside.documents.forEach(({ href }) => filesOf(this.changes.inside.source.openTextResource(href), href, before))
    for (const { href, mediaType } of this.changes.inside.source.manifest.values()) if (isOverlay({ href, mediaType })) for (const link of overlayLinks(this.changes.inside.source.openTextResource(href) ?? '', href)) before.add(link.split('#')[0])
    for (const chapter of spec.chapters) filesOf(sourceOf(chapter), chapter.href!, after)
    const text = new TextDecoder()
    let styles = ''
    for (const { href, mediaType = '', bytes } of spec.resources ?? []) {
      if (bytes && isOverlay({ href, mediaType })) for (const link of overlayLinks(text.decode(bytes), href)) after.add(link.split('#')[0])
      else if (bytes && /html|svg/i.test(mediaType)) filesOf(text.decode(bytes), href, after)
      else if (bytes && /css|xml|script/i.test(mediaType)) styles += text.decode(bytes)
    }
    const cover = spec.cover?.href ?? spec.coverHref
    spec.resources = spec.resources?.filter(({ href, mediaType = '' }) => {
      const name = href.slice(href.lastIndexOf('/') + 1)
      const isUsed = !before.has(href) || after.has(href) || href === cover || /html/i.test(mediaType) || this.changes.files.has(href)
      return isUsed || styles.includes(name) || styles.includes(encodeHref(name))
    })
  }

  /** The heaviest of these pieces that still follow one another, where no other page is in between. */
  private longestInOrder(list: readonly number[], elements: readonly Element[], home: readonly (number | undefined)[], weight: (i: number) => number): number[] {
    let best: number[] = []
    let most = 0
    let group: number[] = []
    const finish = () => {
      const sums = group.map(weight)
      const before = group.map(() => -1)
      let top = -1
      group.forEach((i, n) => {
        for (let k = 0; k < n; k++) {
          if ((elements[group[k]] as Piece).to > (elements[i] as Piece).from || sums[k] + weight(i) <= sums[n]) continue
          sums[n] = sums[k] + weight(i)
          before[n] = k
        }
        if (top === -1 || sums[n] > sums[top]) top = n
      })
      if (top !== -1 && sums[top] > most) {
        most = sums[top]
        best = []
        for (let n = top; n !== -1; n = before[n]) best.unshift(group[n])
      }
      group = []
    }
    let last = -1
    for (const i of list) {
      let isApart = home[i] !== undefined
      for (let at = last + 1; at < i && last !== -1; at++) isApart ||= home[at] !== undefined
      if (isApart) finish()
      if (home[i] === undefined) group.push(i)
      last = i
    }
    finish()
    return best
  }

  // ── one page ──

  private setPage(document: number, made: string | undefined): void {
    if (made === undefined) return
    const source = this.sound(made, this.hrefs[document])
    const chapter = this.specs.get(document)
    if (chapter) {
      const index = this.spec.chapters.indexOf(chapter)
      // what a page has is looked for again: a drawing may have gone
      const manifestProperties = chapter.manifestProperties?.filter((property) => !['svg', 'mathml', 'scripted', 'remote-resources'].includes(property))
      const changed = { ...chapter, ...(manifestProperties && { manifestProperties }), content: { xhtml: declaredAsUtf8(source) } }
      this.specs.set(document, changed)
      if (index !== -1) this.spec.chapters[index] = changed
      return
    }
    const resource = this.spec.resources?.find(({ href }) => href === this.hrefs[document])
    if (resource) resource.bytes = new TextEncoder().encode(declaredAsUtf8(source))
  }

  /** The place of new content that goes into a page. */
  private placeIn(href: string, what: string): ContentPlace {
    const linkTo = (link: string): string | null => {
      const [path, fragment] = splitHrefAnchor(link)
      const id = this.newIds.has(fragment) ? fragment : decodeFragment(fragment)
      if (path === '') return this.newIds.has(id) ? `${NEW}#${id}` : this.pageWith(id, href) === undefined ? null : `${this.pageWith(id, href)}${link}`
      const name = path.replace(/^\//, '')
      return this.names.has(name) || this.changes.files.has(name) || this.hrefs.includes(name) || this.changes.inside.source.openResource(name) ? link : null
    }
    return { baseHref: href, isEpub2: this.isEpub2, report: this.report, what, linkTo }
  }

  /** The page of the book as it was that has the id: the one at hand, or the first. */
  private pageWith(id: string, href: string): string | undefined {
    const { inside } = this.changes
    const own = this.hrefs.indexOf(href)
    const document = own !== -1 && inside.hasId(own, id) ? own : inside.documents.findIndex((_, i) => inside.hasId(i, id))
    return document === -1 ? undefined : this.hrefs[document]
  }

  private flatAt(page: Page, leaf: number): number {
    return firstOf(page.leafOf.length, (i) => page.leafOf[i] >= leaf)
  }

  private cannotChange(document: number): undefined {
    const href = this.hrefs[document]
    this.report({ code: 'markup', severity: 'lost', message: `the page ${href} cannot be read, so a change in it was not made`, href })
    return undefined
  }

  /** A page with its changes: blocks first, then chapters, whose places are marked before anything moves. */
  private changedPage(
    document: number,
    texts: readonly TextChange[],
    without: readonly Piece[],
    ids: ReadonlySet<Node>,
    order?: { elements: readonly Element[]; isInPlace: (n: number) => boolean },
  ): string | undefined {
    const page = this.pageOf(document)
    if (!page) {
      const isWholeGone = without.length > 0 && order === undefined
      return isWholeGone || (texts.length === 0 && ids.size === 0 && order?.elements.length === 1) ? undefined : this.cannotChange(document)
    }
    const marks = new Map<number, number>()
    const edits: (PageEdit | RangeEdit)[] = []
    const markAt = (leaf: number): number => {
      let n = marks.get(leaf)
      if (n === undefined) {
        marks.set(leaf, (n = marks.size))
        const at = leaf >= this.changes.inside.content(document).leaves.length ? page.trace.places.length : this.flatAt(page, leaf)
        edits.push({ from: at, to: at, xhtml: mark(n), isApart: !this.isReplaced(document, leaf) })
      }
      return n
    }
    const { length } = this.changes.inside.content(document).leaves
    if (order) {
      const start = order.elements.findIndex((element) => isPiece(element) && element.document === document && element.from === 0)
      const place = start > 0 && order.isInPlace(start) ? page.trace.places[this.flatAt(page, 0)] : undefined
      if (place) edits.push({ start: place.start, end: place.start, xhtml: `<a id="${this.startId(document)}"></a>` })
      // only where something goes away or comes: a mark in a list parts it
      for (const piece of without) {
        markAt(piece.from)
        markAt(piece.to)
      }
      let next = length
      for (let n = order.elements.length - 1; n >= 0; n--) {
        if (order.isInPlace(n)) next = (order.elements[n] as Piece).from
        else markAt(next)
      }
    }
    edits.push(...this.idsFor(document, ids, page), ...texts.filter((change) => !change.isBehind).flatMap((change) => this.editOf(change, document, page)))
    // what stands behind a block is of the chapter that ends there, so its place comes before the border
    edits.unshift(...texts.filter((change) => change.isBehind).flatMap((change) => this.editOf(change, document, page)))
    let source = editPage(page.trace, edits)
    if (order) {
      const found = placesOfMarks(source)
      const at = (n: number) => found.get(n) ?? -1
      const ranges: RangeEdit[] = without.map((piece) => ({ start: at(markAt(piece.from)) + mark(markAt(piece.from)).length, end: at(markAt(piece.to)), xhtml: '' }))
      // what stands between two pieces of this page goes in front of the second
      let next = length
      const inserts: RangeEdit[] = []
      for (let n = order.elements.length - 1; n >= 0; n--) {
        const element = order.elements[n]
        if (order.isInPlace(n)) next = (element as Piece).from
        else inserts.unshift({ start: at(markAt(next)), end: at(markAt(next)), xhtml: this.partOf(element, document, depthOf(element.node)) })
      }
      source = editPage({ source, places: [], cells: new Map() }, [...ranges, ...inserts])
    }
    return source.replace(MARKS, '')
  }

  /** Ids for entries of the contents list that have none. */
  /** Does this leaf stand in the middle of what is replaced? Then nothing around it is to be parted. */
  private isReplaced(document: number, leaf: number): boolean {
    const place = placeOf(document, leaf)
    const { spans } = this.changes
    const one = spans[firstOf(spans.length, (i) => spans[i].end > place)] as TextChange | undefined
    return one !== undefined && one.kind === 'replace' && one.start < place
  }

  /** What readers take, whatever came together in it. */
  private sound(source: string, href: string): string {
    if (isWellFormed(source, this.isEpub2 && hasLegacyXhtmlDoctype(source))) return source
    const mended = repairDocument(source, href, this.isEpub2)
    this.report({ code: 'markup', severity: 'repaired', message: `the changed page ${href} was no XML, and was put right`, href })
    return mended ?? source
  }

  private idsFor(document: number, nodes: Iterable<Node>, page: Page): RangeEdit[] {
    return [...nodes].flatMap((node) => {
      const piece = this.piecesOf(node)[0] as Piece | undefined
      if (piece?.document !== document) return []
      const place = page.trace.places[this.flatAt(page, piece.from)]
      return place ? [{ start: place.start, end: place.start, xhtml: `<a id="${this.idOf(node)}"></a>` }] : []
    })
  }

  private idOf(node: Node): string {
    return this.freeId(`spine-chapter-${node.index ?? 0}`, this.piecesOf(node)[0]?.document ?? 0)
  }

  /** The id of what a file began with, where that is no longer its beginning. */
  private startId(document: number): string {
    return this.freeId(`spine-page-${document}`, document)
  }

  /** An earlier change may have given the same name to something else. */
  private freeId(like: string, document: number): string {
    let id = this.ownIds.get(like)
    if (id === undefined) {
      const taken = this.idsOnPage(document)
      this.ownIds.set(like, (id = freeNames([like], taken).get(like)!))
      taken.add(id)
    }
    return id
  }

  private editOf(change: TextChange, document: number, page: Page): (PageEdit | RangeEdit)[] {
    // a page of which something goes elsewhere is asked twice
    let edits = this.edits.get(change)
    if (!edits) this.edits.set(change, (edits = this.makeEdit(change, document, page)))
    return edits
  }

  private makeEdit(change: TextChange, document: number, page: Page): (PageEdit | RangeEdit)[] {
    const { inside } = this.changes
    const content = inside.content(document)
    const [start, end] = [partsOf(change.start), partsOf(change.end)]
    const { length } = content.leaves
    const from = start.document < document ? 0 : start.document > document ? length : start.leaf
    const to = end.document > document ? length : end.leaf
    const href = this.hrefs[document]
    const place = this.placeIn(href, change.kind === 'insert' ? 'what is put in' : 'the new text')
    const { trace } = page
    /** An id that is on the page already, and stays there, is not free. */
    const namesFor = (content: Content, cut = ''): Map<string, string> => {
      const ids = idsOf({ content })
      if (ids.length === 0) return new Map()
      const here = this.idsOnPage(document)
      const staying = openIdsIn(cut)
      for (const id of idsIn(cut)) if (!staying.has(id)) here.delete(id)
      const names = freeNames(ids, here)
      for (const [id, name] of names) {
        here.add(name)
        this.newIds.set(id, `${href}#${name}`)
      }
      return names
    }
    if (change.kind === 'insert') {
      const leaf = change.isBehind ? (start.document > document ? length : start.leaf) - 1 : from
      const flat = this.flatAt(page, leaf + 1) - 1
      const isFigure = content.leaves[page.leafOf[flat]]?.block.kind === 'figure'
      const isIn = !change.isAround && !isFigure && (page.leafOf[flat] !== leaf || content.leaves[leaf]?.rows.length > 0)
      const names = namesFor(change.content!)
      const range = change.isAround ? this.aroundOf(trace, change.isBehind ? 'end' : 'start', flat) : isIn ? insideOf(content, trace, leaf) : (isTerm(page, flat) && trace.places[flat].inner) || trace.places[flat]
      if (!range) return isIn ? this.cannotPart(href, change) : []
      const at = change.isBehind ? range.end : range.start
      return [{ start: at, end: at, xhtml: withIds(renderContent(change.content!, place), names), isInside: true }]
    }
    const [first, last] = [this.flatAt(page, from), this.flatAt(page, to)]
    if (change.kind === 'inside') {
      const range = insideOf(content, trace, from)
      const cut = range ? trace.source.slice(range.start, range.end) : ''
      const link = change.isTitle ? linkAround(cut) : undefined
      const names = namesFor({ html: change.html! }, cut)
      const kept = this.keptIds(link ? cut.replace(link, '') : cut, href, 'span')
      const xhtml = `${link ?? ''}${kept}${withIds(this.inlineOf(change.html!, place), names)}${link ? '</a>' : ''}`
      if (range) return page.leafOf[first] === from && trace.places[first].inner === range ? [{ from: first, to: first + 1, xhtml, isInside: true }] : [{ ...range, xhtml, isInside: true }]
      return this.cannotPart(href, change)
    }
    const isRemoved = change.content!.text === ''
    const isWhole = page.leafOf[first] === from && (to === length || page.leafOf[last] === to)
    const cutOf = ({ start: a, end: b }: SourceRange) => trace.source.slice(a, b)
    if (isWhole) {
      const { places } = trace
      const all = change.isAround ? this.wholeOf(trace, first, last - 1) : { start: places[first].start, end: places[last - 1].end }
      const names = namesFor(change.content!, cutOf(all))
      const term = last === first + 1 && change.content!.text !== '' && isTerm(page, first) ? places[first].inner : undefined
      if (term) return [{ ...term, xhtml: this.keptIds(cutOf(term), href, 'span') + asLine(withIds(renderContent(change.content!, place), names)), isInside: true }]
      // chapters below that began in it begin behind what is new
      const later = this.startsWithin(change, document)
      const xhtml = this.keptIds(cutOf(all), href, 'div', (id) => !later.has(id), isRemoved) + withIds(renderContent(change.content!, place), names) + (later.size > 0 ? this.keptIds(cutOf(all), href, 'div', (id) => later.has(id), isRemoved) : '')
      return [change.isAround ? { ...all, xhtml } : { from: first, to: last, xhtml }]
    }
    const names = namesFor(change.content!)
    const xhtml = withIds(renderContent(change.content!, place), names)
    // cells and captions of a table, one by one
    return Array.from({ length: to - from }, (_, i) => i).flatMap((i): (PageEdit | RangeEdit)[] => {
      const { isCaption, rows } = content.leaves[from + i]
      if (rows.length === 0 && !isCaption) {
        // a block beside the table
        const flat = this.flatAt(page, from + i)
        return page.leafOf[flat] === from + i ? [{ from: flat, to: flat + 1, xhtml: this.keptIds(trace.source.slice(trace.places[flat].start, trace.places[flat].end), href, 'div', undefined, isRemoved) + (i > 0 ? '' : xhtml) }] : []
      }
      const range = insideOf(content, trace, from + i)
      if (!range) return this.cannotPart(href, change)
      const text = i > 0 ? '' : isCaption ? inCaption(xhtml, this.isEpub2) : xhtml
      return [{ ...range, xhtml: this.keptIds(trace.source.slice(range.start, range.end), href, 'div', undefined, isRemoved) + text, isInside: true }]
    })
  }

  private idsOnPage(document: number): Set<string> {
    let ids = this.idsOn.get(document)
    if (!ids) this.idsOn.set(document, (ids = new Set(idsIn(this.pageOf(document)?.source ?? ''))))
    return ids
  }

  /** The ids of chapters that begin in what is replaced, but for those at its start. */
  private startsWithin({ start, end }: TextChange, document: number): Set<string> {
    const { chapters } = this.book
    const ids = new Set<string>()
    for (let i = firstOf(chapters.length, (n) => chapters[n].whole.start > start); i < chapters.length && chapters[i].whole.start < end; i++) {
      const [path, id] = splitHrefAnchor(this.changes.inside.hrefs[i] ?? '')
      if (id !== '' && path === this.changes.inside.documents[document].href) ids.add(id).add(decodeURIComponentSafely(id))
    }
    return ids
  }

  private cannotPart(href: string, { start }: TextChange): [] {
    this.report({ code: 'markup', severity: 'lost', message: 'the text of a table cell that has another table in it cannot be changed by itself: replace the whole table', href, at: start })
    return []
  }

  /** The outermost list or quotation that begins or ends with this block, or the block. */
  private aroundOf({ places }: Trace, side: 'start' | 'end', flat: number): SourceRange | undefined {
    const isAtSide = (container: Container) => {
      const beside = places[side === 'start' ? flat - 1 : flat + 1]
      for (let at = beside?.parent; at; at = at.parent) if (at === container) return false
      return true
    }
    let range: SourceRange | undefined = places[flat]
    for (let at = places[flat]?.parent; at; at = at.parent) {
      if (!isAtSide(at)) break
      if (at.kind !== 'item') range = at
    }
    return range
  }

  /** The source of blocks and of the lists and quotations that are all of them. */
  private wholeOf(trace: Trace, first: number, last: number): SourceRange {
    const { places } = trace
    const [start, end] = [this.aroundOf(trace, 'start', first)!, this.aroundOf(trace, 'end', last)!]
    // one that goes on beyond the other side is not all in it
    const isIn = (range: SourceRange) => range.start >= Math.min(places[first].start, start.start) && range.end <= Math.max(places[last].end, end.end)
    return { start: isIn(start) ? start.start : places[first].start, end: isIn(end) ? end.end : places[last].end }
  }

  private inlineOf(html: string, place: ContentPlace): string {
    return changeLinks(wellFormed(html, place), place.baseHref, (href) => {
      const [path, id] = href.split('#')
      if (path !== place.baseHref || id === undefined) return undefined
      if (this.newIds.has(id)) return `${NEW}#${id}`
      const page = this.pageWith(id, path)
      if (page !== undefined) return page === path ? undefined : `${page}#${id}`
      this.report({ code: 'markup', severity: 'info', message: `the link to #${id} in ${place.what} leads nowhere, and is plain text now`, href: `#${id}` })
      return null
    })
  }

  /** The ids in what is cut that something leads to, as marks to stay in its place. */
  private keptIds(cut: string, href: string, tag = 'div', isWanted: (id: string) => boolean = () => true, isRemoved = false): string {
    const staying = openIdsIn(cut)
    const ids = idsIn(cut).filter((id) => isWanted(id) && !staying.has(id))
    if (ids.length === 0) return ''
    this.linked ??= this.allLinks()
    this.voiced ??= new Set((this.spec.resources ?? []).filter((file) => isOverlay(file) && file.bytes).flatMap((file) => overlayLinks(decodeText(file.bytes!), file.href)))
    const isVoiced = (id: string) => this.voiced!.has(`${href}#${decodeEntities(id)}`)
    // what is taken away without anything in its place is not read either
    if (isRemoved) for (const id of ids) if (isVoiced(id) && !this.newIds.has(id)) this.unread.add(`${href}#${decodeEntities(id)}`)
    const linked = ids.filter((id) => this.linked!.has(`${href}#${decodeEntities(id)}`) || (!isRemoved && isVoiced(id)))
    // what was taken from here and put in elsewhere has its links there
    for (const id of linked) if (this.newIds.has(id)) this.moved.set(`${href}#${id}`, `${NEW}#${id}`)
    const kept = linked.filter((id) => !this.newIds.has(id))
    return kept.map((id) => `<${tag} id="${id.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></${tag}>`).join('')
  }

  /** Every address that a page or a list of the book leads to. */
  private allLinks(): Set<string> {
    const links = new Set<string>()
    const add = (entries: readonly TocEntrySpec[]) => {
      for (const { href, children } of entries) {
        links.add(href)
        add(children ?? [])
      }
    }
    add(this.spec.toc ?? [])
    add(this.spec.landmarks ?? [])
    add(this.spec.pageList ?? [])
    this.hrefs.forEach((href, document) => {
      const chapter = this.specs.get(document)
      const source = chapter ? sourceOf(chapter) : this.changes.inside.source.openTextResource(href)
      if (source === undefined) return
      changeLinks(source, href, (link) => {
        links.add(link)
        links.add(decodeURIComponentSafely(link))
        return undefined
      })
    })
    return links
  }

  // ── what is new in a place ──

  /** A chapter as a part of the page of `document`: a new one, or one that stood elsewhere. */
  private partOf(element: Element, document: number, depth: number): string {
    const href = this.hrefs[document]
    if (!isPiece(element)) {
      const { added, node } = element
      const taken = this.idsOnPage(document)
      const names = freeNames(idsOf({ ...added, id: added.id ?? `spine-new-${++this.count}` }), taken)
      for (const name of names.values()) taken.add(name)
      const [id] = names.keys()
      this.moved.set(nodeKey(node), `${href}#${names.get(id)}`)
      for (const [one, name] of names) this.newIds.set(one, `${href}#${name}`)
      const place = this.placeIn(href, `the chapter "${added.title}"`)
      if (added.stylesheets?.length) this.report({ code: 'markup', severity: 'info', message: `the chapter "${added.title}" stands in a page with others, and has the styles of that page`, href })
      return withIds(renderChapter({ ...added, id }, place, depth, false).xhtml, names)
    }
    const fragment = this.fragmentOf(element)
    const own = this.hrefs[element.document]
    const taken = this.idsOnPage(document)
    // in its own page it takes its ids along
    const isOwn = element.document === document
    if (isOwn && element.from === 0 && this.moved.has(own)) return `<div id="${this.startId(document)}">${fragment}</div>`
    let part = isOwn ? fragment : changeLinks(fragment, own, () => undefined, href)
    if (!isOwn) {
      const names = freeNames(idsIn(part), taken)
      part = withIds(part, names)
      for (const name of names.values()) taken.add(name)
      for (const [id, name] of names) this.moved.set(`${own}#${id}`, `${href}#${name}`)
      if (element.from === 0) {
        const [id] = freeNames([`spine-page-${element.document}`], taken).values()
        taken.add(id)
        this.moved.set(own, `${href}#${id}`)
        part = `<div id="${id}">${part}</div>`
      }
    }
    return part
  }

  /** All pieces of a file that go elsewhere, with the changes in them: its page is looked at once. */
  private cutFragments(document: number, page: Page): void {
    const pieces = this.away.get(document)!
    const texts = this.texts.get(document) ?? []
    const { length } = this.changes.inside.content(document).leaves
    const leaves = [...new Set(pieces.flatMap(({ from, to }) => [from, to]))]
    const marks = leaves.map((leaf, n) => {
      const at = leaf >= length ? page.trace.places.length : this.flatAt(page, leaf)
      return { from: at, to: at, xhtml: mark(n), isApart: !this.isReplaced(document, leaf) }
    })
    const source = editPage(page.trace, [
      ...texts.filter((change) => change.isBehind).flatMap((change) => this.editOf(change, document, page)),
      ...marks,
      ...this.idsFor(document, new Set(pieces.map(({ node }) => node).filter((node) => this.entries.has(node))), page),
      ...texts.filter((change) => !change.isBehind).flatMap((change) => this.editOf(change, document, page)),
    ])
    const found = placesOfMarks(source)
    const at = (leaf: number) => found.get(leaves.indexOf(leaf))!
    const ranges = pieces.map(({ from, to }): SourceRange => ({ start: at(from), end: at(to) }))
    takeRanges({ source, places: [], cells: new Map() }, ranges).forEach((fragment, i) => this.fragments.set(pieces[i], fragment.replace(MARKS, '')))
  }

  /** A piece of a file with the changes in it, for another place. */
  private fragmentOf(piece: Piece): string {
    const { node, document } = piece
    const page = this.pageOf(document)
    if (!page) return new XhtmlWriter({ baseHref: this.hrefs[document], isEpub2: this.isEpub2 }).blocks(this.changes.inside.content(document).blocks)
    if (!this.fragments.has(piece)) this.cutFragments(document, page)
    const fragment = this.fragments.get(piece)!
    const own = this.hrefs[document]
    const ids = new Set(idsIn(fragment))
    // an id may be of a wrapper around more than this chapter, which stays
    const left = this.idsFrom(document, piece.from, piece.from + 1).filter((id) => !ids.has(id) && !this.led.has(`${own}#${id}`))
    if (left.length === 0) return fragment
    if (piece.from === 0) for (const id of left) this.led.set(`${own}#${id}`, own)
    else for (const id of left) this.led.set(`${own}#${id}`, `${own}#${this.idOf(node)}`)
    if (piece.from === 0 || this.entries.has(node)) return fragment
    this.entries.set(node, document)
    return `<div id="${this.idOf(node)}"></div>${fragment}`
  }

  private titleOf(node: Node): string {
    return node.title || this.book.metadata.title || 'Untitled'
  }

  /** Pieces that have left their page, as a page of their own with the same head. */
  private pageOfPieces(pieces: readonly Piece[]): ChapterSpec {
    const { document } = pieces[0]
    const old = this.hrefs[document]
    const href = this.freeName(old)
    // its links are still those of the old page
    const body = changeLinks(pieces.map((piece) => this.fragmentOf(piece)).join('\n'), old, () => undefined, href)
    for (const id of idsIn(body)) this.moved.set(`${old}#${id}`, `${href}#${id}`)
    if (pieces[0].from === 0) this.moved.set(old, href)
    for (const { node } of pieces) if (!this.moved.has(nodeKey(node))) this.moved.set(nodeKey(node), href)
    const page = this.pageOf(document)
    const source = page?.source ?? this.madeAnew(document)
    const start = source.indexOf('>', source.search(/<body[\s>]/i)) + 1
    const { fallbackHref: _, mediaOverlayHref: __, manifestProperties: ___, ...spec } = this.specs.get(document) ?? { title: '', content: { text: '' } }
    return { ...spec, title: this.titleOf(pieces[0].node), href, content: { xhtml: declaredAsUtf8(this.sound(`${source.slice(0, start)}\n${body}\n</body>\n</html>\n`, href)) } }
  }

  private pageOfNew({ node, added }: Extract<Element, { added: unknown }>, beside: ChapterSpec | undefined, depth: number): ChapterSpec {
    const folder = beside?.href?.slice(0, beside.href.lastIndexOf('/') + 1) ?? ''
    const href = this.freeName(`${folder}new-chapter.xhtml`)
    this.moved.set(nodeKey(node), href)
    for (const id of idsOf(added)) this.newIds.set(id, `${href}#${id}`)
    const place = this.placeIn(href, `the chapter "${added.title}"`)
    const files = new Set([...(this.spec.resources ?? []).map((resource) => resource.href), ...this.changes.files.keys()])
    const sheets = (added.stylesheets ?? []).filter((sheet) => {
      if (files.has(sheet)) return true
      this.report({ code: 'file_lost', severity: 'info', message: `the stylesheet ${sheet} of the chapter "${added.title}" is not in the book`, href: sheet })
      return false
    })
    return {
      title: added.title || this.book.metadata.title || 'Untitled',
      href,
      content: { xhtml: renderChapter(added as NewChapter, place, depth, true).xhtml },
      ...(added.language ? { language: added.language } : this.book.metadata.language && { language: this.book.metadata.language }),
      ...(added.dir ? { dir: added.dir } : beside?.dir && { dir: beside.dir }),
      // it looks like the chapters around it
      cssHrefs: [...new Set([...(beside?.cssHrefs ?? []), ...sheets])],
      headLinks: (beside?.headLinks ?? []).filter(({ rel }) => /\bstylesheet\b/i.test(rel ?? '')),
      ...(added.pageSide && !this.isEpub2 && { spineProperties: [added.pageSide === 'center' ? 'rendition:page-spread-center' : `page-spread-${added.pageSide}`] }),
    }
  }

  // ── contents and links ──

  /** Entries that Spine found by itself, or that an app names now: they need an id where their chapter begins. */
  private findEntriesNeedingIds(root: Node): void {
    const look = (node: Node) => {
      node.children.forEach(look)
      if (node.isGone || node.index === undefined || node.title === '' || this.changes.inside.hrefs[node.index]) return
      const piece = this.piecesOf(node)[0] as Piece | undefined
      if (piece && piece.from > 0) this.entries.set(node, piece.document)
    }
    look(root)
  }

  private contentsOf(node: Node, entries: ReadonlyMap<Node, number>): TocEntrySpec[] {
    return node.children.flatMap((child): TocEntrySpec[] => {
      const children = this.contentsOf(child, entries)
      if (child.isGone || child.title === '') return children
      const href = child.added ? this.moved.get(nodeKey(child))! : this.hrefOf(child, entries)
      const label = child.title
      return href === undefined && children.length === 0 ? [] : [{ label, href: href ?? '', children }]
    })
  }

  private hrefOf(node: Node, entries: ReadonlyMap<Node, number>): string | undefined {
    const { hrefs } = this.changes.inside
    const own = hrefs[node.index!]
    const place = partsOf(this.book.chapters[node.index!].own.start)
    const page = this.hrefs[place.document]
    if (entries.has(node)) return this.movedTo(`${page}#${this.idOf(node)}`)
    if (own === '' && this.piecesOf(node).length === 0) return undefined
    if (own) {
      const [path, id] = [own.split('#')[0], own.includes('#') ? own.slice(own.indexOf('#')) : '']
      // pages at names that cannot be written have others
      const file = path === '' || path === this.changes.inside.documents[place.document]?.href ? page : path
      return this.movedTo(file + id)
    }
    return this.movedTo(page) ?? this.moved.get(nodeKey(node))
  }

  /** Where chapters begin now that have no title, and never had one, and stand behind others. */
  untitled: string[] = []
  private untitledIn(root: Node): string[] {
    const hrefs: string[] = []
    let isBehind = false
    const look = (node: Node) => {
      if (!node.isGone && node.title !== '') isBehind = true
      else if (!node.isGone && isBehind) {
        const piece = this.piecesOf(node)[0] as Piece | undefined
        const wasUntitled = node.added !== undefined || (node.index !== undefined && this.book.chapters[node.index].title === '')
        const href = !wasUntitled ? undefined : node.added ? this.moved.get(nodeKey(node)) : piece && piece.from === 0 && this.changes.inside.documents[piece.document].isInReadingOrder ? this.movedTo(this.hrefs[piece.document]) : undefined
        if (href !== undefined) hrefs.push(href)
      }
      node.children.forEach(look)
    }
    root.children.forEach(look)
    return hrefs
  }

  /** Where an address leads now. One with an id that is nowhere follows the page, if that is gone. */
  private movedTo(given: string): string {
    const href = this.led.get(given) ?? this.led.get(decodeURIComponentSafely(given)) ?? given
    const [path] = href.split('#')
    const to = this.moved.get(href) ?? this.moved.get(decodeURIComponentSafely(href)) ?? (this.kept.has(path) ? undefined : this.moved.get(path)) ?? href
    if (!to.startsWith(`${NEW}#`)) return to
    // the page that has it, which may have been moved in turn
    const id = to.slice(NEW.length + 1)
    const at = this.newIds.get(id) || `#${id}`
    const next = this.moved.get(at)
    return next === undefined || next.startsWith(NEW) ? at : next
  }

  /** Null: it is gone. */
  private targetNow(href: string): string | null {
    const to = this.movedTo(href)
    if (to !== href) return to
    return this.headless.has(href) || this.gone.has(href) || this.gone.has(decodeURIComponentSafely(href)) || this.gone.has(href.split('#')[0]) ? null : href
  }

  /** How long all recordings are now, for the metadata: null if there are none anymore, undefined if that is as before. */
  readAloud: string | null | undefined
  private followVoices(spec: EpubSpec): void {
    if (!spec.resources?.some(isOverlay)) return
    if (this.isEpub2 && !this.changes.inside.source.packageVersion.startsWith('2')) {
      const links = new Set(spec.resources.filter((file) => isOverlay(file) && file.bytes).flatMap((file) => overlayLinks(decodeText(file.bytes!), file.href)))
      spec.resources = spec.resources.filter((file) => !isOverlay(file) && !links.has(file.href))
      for (const page of [...spec.chapters, ...spec.resources]) delete page.mediaOverlayHref
      this.readAloud = null
      this.report({ code: 'cannot_show', severity: 'lost', message: 'EPUB 2 has no audio that reads a book aloud: it is left out' })
      return
    }
    const pages = new Map<string, ReadonlyMap<string, number> | undefined>()
    const readIds = (page: string): ReadonlyMap<string, number> | undefined => {
      const chapter = spec.chapters.find(({ href }) => href === page)
      const resource = chapter ? undefined : spec.resources!.find(({ href }) => href === page)
      const source = chapter ? sourceOf(chapter) : resource?.bytes && decodeText(resource.bytes)
      return source === undefined ? undefined : new Map(idsIn(source).map((id, i) => [id, i]))
    }
    this.readAloud = followTexts(spec, {
      now: (href) => (this.unread.has(href) || this.unread.has(decodeURIComponentSafely(href)) ? null : this.targetNow(href)),
      idsOf: (page) => {
        if (!pages.has(page)) pages.set(page, readIds(page))
        return pages.get(page)
      },
      idsBefore: (page) => {
        const document = this.hrefs.indexOf(page)
        const source = document === -1 ? undefined : this.changes.inside.source.openTextResource(this.changes.inside.documents[document].href)
        return source === undefined ? undefined : new Map(idsIn(source).map((id, i) => [id, i]))
      },
      freeName: (like) => this.freeName(like, false),
    })
  }

  /** Notes what each page had that is nowhere now. */
  private noteGone(spec: EpubSpec, cuts: readonly Piece[]): void {
    const removed = new Set(cuts.map(({ document }) => document))
    const pages = new Map(spec.chapters.map((chapter) => [chapter.href!, chapter]))
    this.pages.forEach((page, document) => {
      const href = this.hrefs[document]
      const chapter = pages.get(href)
      if (!chapter && !spec.resources?.some((resource) => resource.href === href)) this.gone.add(href)
      if (!page) return
      const resource = chapter ? undefined : spec.resources?.find((one) => one.href === href)
      const source = chapter ? sourceOf(chapter) : resource?.bytes && decodeText(resource.bytes)
      const left = new Set(source === undefined ? [] : idsIn(source))
      if ((chapter || resource) && source === undefined) return
      for (const id of idsIn(page.source)) if (!left.has(id) && !this.moved.has(`${href}#${id}`)) {
        // of a wrapper that a move has emptied: the page is still right
        if (removed.has(document) || (!chapter && !resource)) this.gone.add(`${href}#${id}`)
        else this.moved.set(`${href}#${id}`, href)
      }
    })
  }

  /** Links to what has moved lead there; those to what is gone are told. */
  private relink(spec: EpubSpec): EpubSpec {
    const dead = new Map<string, number>()
    const change = (href: string): string | null | undefined => {
      const to = this.targetNow(href)
      if (to === null) dead.set(href, (dead.get(href) ?? 0) + 1)
      return to === href ? undefined : to // a link to nothing makes the book invalid
    }
    if (this.moved.size > 0 || this.gone.size > 0 || this.newIds.size > 0 || this.led.size > 0 || this.headless.size > 0) {
      spec.chapters = spec.chapters.map((chapter) => {
        const source = sourceOf(chapter)
        if (source === undefined) return chapter
        const changed = changeLinks(source, chapter.href!, change)
        return changed === source ? chapter : { ...chapter, content: { xhtml: declaredAsUtf8(changed) } }
      })
      for (const resource of spec.resources ?? []) {
        if (!resource.bytes || !/html/i.test(resource.mediaType ?? '')) continue
        const source = decodeText(resource.bytes)
        const changed = changeLinks(source, resource.href, change)
        if (changed !== source) resource.bytes = new TextEncoder().encode(declaredAsUtf8(changed))
      }
      const follow = (entries: TocEntrySpec[]): TocEntrySpec[] => entries.flatMap((entry) => {
        const href = this.movedTo(entry.href)
        return this.gone.has(href) ? [] : [{ ...entry, href, children: follow(entry.children ?? []) }]
      })
      const ids = new Map<string, Set<string>>()
      const byHref = new Map(spec.chapters.map((chapter) => [chapter.href, chapter]))
      const has = (href: string): boolean => {
        const [path, id] = href.split('#')
        const chapter = id === undefined ? undefined : byHref.get(path)
        const source = chapter && sourceOf(chapter)
        if (id === undefined || source === undefined) return true
        if (!ids.has(path)) ids.set(path, new Set(idsIn(source)))
        return ids.get(path)!.has(id) || ids.get(path)!.has(decodeURIComponentSafely(id))
      }
      const alive = (entries: TocEntrySpec[]): TocEntrySpec[] => entries.map((entry) => ({ ...entry, href: has(entry.href) ? entry.href : entry.href.split('#')[0], children: alive(entry.children ?? []) }))
      spec.toc = alive(spec.toc ?? [])
      spec.landmarks = follow(spec.landmarks ?? [])
      spec.pageList = follow(spec.pageList ?? []).filter((entry) => has(entry.href))
      spec.landmarks = spec.landmarks.filter((entry) => has(entry.href))
    }
    for (const [href, count] of dead) this.report({ code: 'markup', severity: 'info', message: `${count} link(s) to ${href}, which was removed, are plain text now`, href })
    return spec
  }
}

/** Stands for the page of an id in new content until that is known. */
const NEW = 'spine-new:'
const keys = new WeakMap<Node, string>()
let made = 0
const nodeKey = (node: Node): string => {
  let key = keys.get(node)
  if (!key) keys.set(node, (key = `node:${made++}`))
  return key
}

const decodeURIComponentSafely = (href: string): string => {
  try {
    return decodeURIComponent(href)
  } catch {
    return href
  }
}

const depthOf = (node: Node): number => {
  let depth = -1
  for (let at = node.parent; at; at = at.parent) depth++
  return Math.max(0, depth)
}

/** A name for each of these ids that no other has. */
function freeNames(ids: readonly string[], taken: ReadonlySet<string>): Map<string, string> {
  const own = new Set(ids)
  const names = new Map<string, string>()
  for (const id of ids) {
    if (names.has(id)) continue
    let name = id
    for (let n = 2; taken.has(id) && (taken.has(name) || own.has(name)); n++) name = `${id}-${n}`
    own.add(name)
    names.set(id, name)
  }
  return names
}

function placesOfMarks(source: string): Map<number, number> {
  const places = new Map<number, number>()
  for (const { 0: { length }, index } of source.matchAll(MARKS)) {
    const n = Number(source.slice(index + 13, index + length - 2))
    if (!places.has(n)) places.set(n, index)
  }
  return places
}

/** Ids of elements that begin in this piece of a page and end behind it: their tags stay when it goes. */
const openIdsIn = (source: string): Set<string> => new Set(source.includes(' id=') || source.includes('\nid=') ? elementsIn(source).open : [])

/** Ids of elements that begin and end in it. */
const emptyIdsIn = (source: string): string[] => elementsIn(source).closed

function elementsIn(source: string): { open: string[]; closed: string[] } {
  const found: string[] = []
  const open: { tag: string; id: string | undefined }[] = []
  tokenize(source, {
    startTag(tag, attrs, isSingle) {
      const id = attrs['id'] || (tag === 'a' ? attrs['name'] : undefined)
      if (!isSingle) open.push({ tag, id })
      else if (id) found.push(id)
    },
    endTag(tag) {
      const id = open[open.length - 1]?.tag === tag ? open.pop()!.id : undefined
      if (id) found.push(id)
    },
    text() {},
  }, { xml: true })
  return { open: open.flatMap(({ id }) => (id ? [id] : [])), closed: found }
}

/** The start tag of a link that has all the words of a heading in it, as to a contents page. */
function linkAround(inside: string): string | undefined {
  const links = [...inside.matchAll(/<a\s[^<>]*>/gi)].map(([tag]) => tag).filter((tag) => /\shref\s*=/i.test(tag))
  const [start] = links as (string | undefined)[]
  const end = inside.toLowerCase().lastIndexOf('</a>')
  if (start === undefined || start.endsWith('/>') || end === -1) return undefined
  const outside = inside.slice(0, inside.indexOf(start)) + inside.slice(end + 4)
  return links.length === 1 && outside.replace(/<[^<>]*>/g, '').trim() === '' ? start : undefined
}

/** Beside or in place of these stands no paragraph. */
const isTerm = ({ trace }: Page, flat: number): boolean => /^<(?:dt|dd|summary)[\s>]/i.test(trace.source.slice(trace.places[flat].start, trace.places[flat].start + 9))

/** Paragraphs as lines of one block. */
function asLine(xhtml: string): string {
  const paragraphs = xhtml.match(PARAGRAPHS) ?? []
  return paragraphs.join('\n') === xhtml ? paragraphs.map((one) => one.slice(3, -4)).join('<br/>') : xhtml
}

/** All at once: a new name may be the old one of another. */
function withIds(source: string, names: ReadonlyMap<string, string>): string {
  return source.replace(/(\s(?:id|name|xml:id)\s*=\s*)("[^"]*"|'[^']*')/g, (all, start: string, value: string) => {
    const id = decodeEntities(value.slice(1, -1))
    const name = names.get(id)
    return name === undefined || name === id ? all : `${start}"${escapeAttr(name)}"`
  })
}

const PARAGRAPHS = /<p>(?:[^<]|<(?!\/?p>))*<\/p>/g

/** In a caption one paragraph needs no element, and EPUB 2 allows none. */
function inCaption(xhtml: string, isEpub2: boolean): string {
  return isEpub2 || (xhtml.match(PARAGRAPHS) ?? []).length < 2 ? asLine(xhtml) : xhtml
}

export function sourceOf({ content, mediaType }: ChapterSpec): string | undefined {
  if (Array.isArray(content) || 'text' in content || (mediaType && !/html/i.test(mediaType))) return undefined
  return 'xhtml' in content ? content.xhtml : decodeText(content.bytes)
}
