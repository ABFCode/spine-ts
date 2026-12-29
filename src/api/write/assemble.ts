// The pages of a changed book. Its chapters are a tree, which read in order is the whole
// text: so each file is looked for in what that order has become. Where most of it still
// stands together it stays the page it was, with what was put between its chapters inside;
// what has gone elsewhere becomes a part of the page there, or a page of its own.
import { decodeText } from '../../container'
import { splitHrefAnchor } from '../../util'
import { traceXhtmlBlocks } from '../../xhtml'
import type { Container, SourceRange, Trace } from '../../trace'
import { decodeEntities } from '../../entities'
import { notShown } from '../problems'
import type { ChapterSpec, EpubSpec, TocEntrySpec } from '../../write/model'
import { hasLegacyXhtmlDoctype, declaredAsUtf8 } from '../../write/documentMetadata'
import { editPage, takeRanges, type PageEdit, type RangeEdit } from '../../write/editPage'
import { documentXhtml } from '../../write/xhtmlWriter'
import { isWellFormed } from '../../write/wellFormed'
import { insideOf } from '../openBook'
import { escapeAttr, escapeText } from '../../escape'
import { firstOf, hasLetters } from '../spans'
import { lettersOf, partsOf, placeOf, type Place } from '../place'
import { roleOfType } from '../roles'
import type { Problem } from '../types'
import { XhtmlWriter } from '../xhtml'
import { renderContent, wellFormed, type ContentPlace } from './content'
import type { Changes, Node, TextChange } from './draft'
import { changeLinks, idsIn } from './links'
import { idsOf, renderChapter } from './newBook'
import type { NewChapter } from './newTypes'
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
  /** Where chapters begin. */
  private begins: Set<Place> | undefined

  constructor(private readonly book: Book, private readonly changes: Changes, private readonly spec: EpubSpec, private readonly report: (problem: Problem) => void) {
    const { documents, source } = changes.inside
    this.hrefs = documents.map(({ href }) => href)
    this.isEpub2 = spec.target === 'epub2'
    // the same page twice in the reading order is written once
    const seen = new Set<string>()
    let at = 0
    source.spine.forEach(({ href }, i) => {
      if (!href || seen.has(href)) return
      seen.add(href)
      const chapter = spec.chapters[at++]
      this.specs.set(i, chapter)
      this.hrefs[i] = chapter.href ?? href
    })
    this.names = new Set([...spec.chapters.map(({ href }) => href ?? ''), ...(spec.resources ?? []).map(({ href }) => href), spec.navHref ?? ''])
  }

  private freeName(like: string): string {
    const dot = like.lastIndexOf('.')
    const [stem, extension] = dot > like.lastIndexOf('/') ? [like.slice(0, dot), like.slice(dot)] : [like, '.xhtml']
    for (let i = 2; ; i++) {
      const name = `${stem}-${i}${/\.x?html?$/i.test(extension) ? extension : '.xhtml'}`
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
    const byDocument = this.texts
    for (const change of texts) {
      for (const [document, one] of this.splitByFile(change)) byDocument.set(document, [...(byDocument.get(document) ?? []), one])
    }
    for (const { content, html } of texts) for (const id of content ? idsOf({ content }) : html !== undefined ? idsOf({ content: { html } }) : []) this.newIds.set(id, '')
    // a book without a contents list gets one, whose entries need something to name
    if (this.changes.inside.isListMade) this.findEntriesNeedingIds(this.changes.root)
    if (!isRearranged && this.entries.size === 0) {
      for (const [document, changes] of byDocument) this.setPage(document, this.changedPage(document, changes, [], new Set()))
      const spec = { ...this.spec }
      this.noteGone(spec, [])
      return this.relink(spec)
    }
    const elements = this.elementsOf(this.changes.root)
    const cuts = this.piecesGone()
    this.collectNewIds(elements)
    const { entries } = this
    if (!this.changes.inside.isListMade) this.findEntriesNeedingIds(this.changes.root)
    return this.arrange(elements, cuts, byDocument, entries)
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
      return this.changes.texts.some((one) => one.kind !== 'insert' && one.start <= start && end <= one.end) ? [] : [{ start, end, kind: 'inside', html: escapeText(node.title) }]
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
      const { length } = inside.content(document).leaves
      const [from, to] = [document === start.document ? this.edge(document, start.leaf) : 0, document === end.document ? this.edge(document, end.leaf) : length]
      if (from < to || length === 0) pieces.push({ node, document, from, to })
    }
    return pieces
  }

  /** Where a chapter begins that is said to begin at this leaf. Many books have an empty paragraph above its heading, with the id that links name. */
  private edge(document: number, leaf: number): number {
    if (leaf === 0) return 0
    this.begins ??= new Set(this.book.chapters.map(({ own }) => own.start))
    const { leaves } = this.changes.inside.content(document)
    let edge = leaf
    for (let at = leaf - 1; at >= 0 && leaves[at].rows.length === 0; at--) {
      const { block } = leaves[at]
      if (!hasLetters(block) || block.inlines.some((inline) => inline.kind === 'image' || inline.text.trim() !== '')) break
      if (this.begins.has(placeOf(document, at))) break
      if (block.ids) edge = at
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

  private collectNewIds(elements: readonly Element[]): void {
    for (const element of elements) if (!isPiece(element)) for (const id of idsOf(element.added)) this.newIds.set(id, '')
  }

  /** Files whose chapters all stand one after another, with nothing between, need no second look. */
  private arrange(elements: readonly Element[], cuts: readonly Piece[], texts: Map<number, TextChange[]>, entries: Map<Node, number>): EpubSpec {
    const positions = new Map<number, number[]>()
    elements.forEach((element, i) => {
      if (isPiece(element)) positions.set(element.document, [...(positions.get(element.document) ?? []), i])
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

    const output: { spec: ChapterSpec; at: number }[] = []
    const base = this.spec.chapters
    const neighbour = (i: number): ChapterSpec | undefined => {
      for (let at = i; at >= 0; at--) {
        const element = elements[at]
        if (isPiece(element) && this.specs.has(element.document)) return this.specs.get(element.document)
      }
      return base[0]
    }
    pages.sort((a, b) => a.first - b.first)
    const pageAt = new Map(pages.map((page) => [page.first, page]))
    // the address of a file names its beginning: with something in front of that, it needs an id
    for (const { document, first, last } of pages) {
      const start = elements.findIndex((element) => isPiece(element) && element.document === document && element.from === 0)
      if (start > first && start <= last) this.moved.set(this.hrefs[document], `${this.hrefs[document]}#${startId(document)}`)
    }
    const resources = new Map((this.spec.resources ?? []).map((resource) => [resource.href, resource]))
    const isLastInOrder = (i: number) => elements.slice(i + 1).every((element) => isPiece(element) && !this.changes.inside.documents[element.document].isInReadingOrder)

    for (let i = 0; i < elements.length; ) {
      const page = pageAt.get(i)
      if (page) {
        const { document, first, last } = page
        this.kept.add(this.hrefs[document])
        const between = elements.slice(first, last + 1)
        const gone = cuts.filter((cut) => cut.document === document)
        const away = elements.flatMap((element, at) => (isPiece(element) && element.document === document && !inPlace.has(at) ? [element] : []))
        const hasMore = between.some((_, n) => !inPlace.has(first + n))
        const ids = new Set([...entries.keys()].filter((node) => between.some((element, n) => element.node === node && inPlace.has(first + n))))
        if (hasMore || away.length > 0 || gone.length > 0 || texts.has(document) || ids.size > 0) {
          const source = this.changedPage(document, texts.get(document) ?? [], [...gone, ...away], ids, { elements: between, isInPlace: (n) => inPlace.has(first + n), depthOf: (node) => depthOf(node) })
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
      const isLeft = elements.some((element) => isPiece(element) && element.document === document)
      if (!isLeft && !this.changes.inside.documents[document].isInReadingOrder) resources.delete(this.hrefs[document])
    }
    if (chapters.length === 0) chapters.push({ title: this.book.metadata.title, href: this.freeName('text/empty.xhtml'), content: { xhtml: '<p></p>' } })
    const spec: EpubSpec = { ...this.spec, chapters, resources: [...resources.values()] }
    for (const { document } of cuts) this.pageOf(document)
    this.noteGone(spec, cuts)
    spec.toc = this.contentsOf(this.changes.root, entries)
    if (spec.toc.length === 0) spec.toc = [{ label: chapters[0].title || this.book.metadata.title, href: chapters[0].href! }]
    const isAlive = ({ href }: TocEntrySpec) => {
      const at = this.changes.inside.anchorOf(href)
      return !at || !cuts.some((cut) => cut.document === at.document && cut.from <= at.leaf && at.leaf < cut.to)
    }
    spec.landmarks = (this.spec.landmarks ?? []).filter(isAlive)
    spec.pageList = (this.spec.pageList ?? []).filter(isAlive)
    const done = this.relink(spec)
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
    for (const chapter of spec.chapters) filesOf(sourceOf(chapter), chapter.href!, after)
    const text = new TextDecoder()
    let styles = ''
    for (const { href, mediaType = '', bytes } of spec.resources ?? []) {
      if (bytes && /html|svg/i.test(mediaType)) filesOf(text.decode(bytes), href, after)
      else if (bytes && /css|xml|script/i.test(mediaType)) styles += text.decode(bytes)
    }
    const cover = spec.cover?.href ?? spec.coverHref
    spec.resources = spec.resources?.filter(({ href, mediaType = '' }) => {
      const isUsed = !before.has(href) || after.has(href) || href === cover || /html/i.test(mediaType) || this.changes.files.has(href)
      return isUsed || styles.includes(href.slice(href.lastIndexOf('/') + 1))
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

  private setPage(document: number, source: string | undefined): void {
    if (source === undefined) return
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
      const [path, id] = splitHrefAnchor(link)
      if (path === '') return this.newIds.has(id) ? NEW + link : this.pageWith(id, href) === undefined ? null : `${this.pageWith(id, href)}${link}`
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
    order?: { elements: readonly Element[]; isInPlace: (n: number) => boolean; depthOf: (node: Node) => number },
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
        edits.push({ from: at, to: at, xhtml: mark(n), isApart: true })
      }
      return n
    }
    const { length } = this.changes.inside.content(document).leaves
    if (order) {
      const start = order.elements.findIndex((element) => isPiece(element) && element.document === document && element.from === 0)
      const place = start > 0 && order.isInPlace(start) ? page.trace.places[this.flatAt(page, 0)] : undefined
      if (place) edits.push({ start: place.start, end: place.start, xhtml: `<a id="${startId(document)}"></a>` })
      // only where something goes away or comes: a mark in a list parts it
      for (const piece of without) {
        markAt(piece.from)
        markAt(piece.to)
      }
      order.elements.forEach((_, n) => {
        if (order.isInPlace(n)) return
        const next = order.elements.findIndex((__, k) => k > n && order.isInPlace(k))
        markAt(next === -1 ? length : (order.elements[next] as Piece).from)
      })
    }
    edits.push(...this.idsFor(document, ids, page), ...texts.filter((change) => !change.isBehind).flatMap((change) => this.editOf(change, document, page)))
    // what stands behind a block is of the chapter that ends there, so its place comes before the border
    edits.unshift(...texts.filter((change) => change.isBehind).flatMap((change) => this.editOf(change, document, page)))
    let source = editPage(page.trace, edits)
    if (order) {
      const at = (n: number) => source.indexOf(mark(n))
      const ranges: RangeEdit[] = without.map((piece) => ({ start: at(markAt(piece.from)) + mark(markAt(piece.from)).length, end: at(markAt(piece.to)), xhtml: '' }))
      // what stands between two pieces of this page goes in front of the second
      let next = length
      const inserts: RangeEdit[] = []
      for (let n = order.elements.length - 1; n >= 0; n--) {
        const element = order.elements[n]
        if (order.isInPlace(n)) next = (element as Piece).from
        else inserts.unshift({ start: at(markAt(next)), end: at(markAt(next)), xhtml: this.partOf(element, document, order.depthOf(element.node), source) })
      }
      source = editPage({ source, places: [], cells: new Map() }, [...ranges, ...inserts])
    }
    return source.replace(MARKS, '')
  }

  /** Ids for entries of the contents list that have none. */
  private idsFor(document: number, nodes: Iterable<Node>, page: Page): RangeEdit[] {
    return [...nodes].flatMap((node) => {
      const piece = this.piecesOf(node)[0] as Piece | undefined
      if (piece?.document !== document) return []
      const place = page.trace.places[this.flatAt(page, piece.from)]
      return place ? [{ start: place.start, end: place.start, xhtml: `<a id="${this.idOf(node)}"></a>` }] : []
    })
  }

  private idOf(node: Node): string {
    return `spine-chapter-${node.index ?? 0}`
  }

  private editOf(change: TextChange, document: number, page: Page): (PageEdit | RangeEdit)[] {
    const { inside } = this.changes
    const content = inside.content(document)
    const [start, end] = [partsOf(change.start), partsOf(change.end)]
    const { length } = content.leaves
    const from = start.document < document ? 0 : start.document > document ? length : start.leaf
    const to = end.document > document ? length : end.leaf
    const href = this.hrefs[document]
    const place = this.placeIn(href, change.kind === 'insert' ? 'what is put in' : 'the new text')
    if (change.content) for (const id of idsOf({ content: change.content })) this.newIds.set(id, `${href}#${id}`)
    const { trace } = page
    if (change.kind === 'insert') {
      const leaf = change.isBehind ? (start.document > document ? length : start.leaf) - 1 : from
      const flat = this.flatAt(page, leaf + 1) - 1
      const isIn = !change.isAround && (page.leafOf[flat] !== leaf || content.leaves[leaf]?.rows.length > 0)
      const range = change.isAround ? this.aroundOf(trace, change.isBehind ? 'end' : 'start', flat) : isIn ? insideOf(content, trace, leaf) : trace.places[flat]
      if (!range) return isIn ? this.cannotPart(href, change) : []
      const at = change.isBehind ? range.end : range.start
      return [{ start: at, end: at, xhtml: renderContent(change.content!, place), isInside: true }]
    }
    const [first, last] = [this.flatAt(page, from), this.flatAt(page, to)]
    if (change.kind === 'inside') {
      const range = insideOf(content, trace, from)
      for (const id of idsOf({ content: { html: change.html! } })) this.newIds.set(id, `${href}#${id}`)
      const xhtml = this.inlineOf(change.html!, place)
      if (range) return page.leafOf[first] === from && trace.places[first].inner === range ? [{ from: first, to: first + 1, xhtml, isInside: true }] : [{ ...range, xhtml, isInside: true }]
      return this.cannotPart(href, change)
    }
    const isWhole = page.leafOf[first] === from && (to === length || page.leafOf[last] === to)
    const xhtml = renderContent(change.content!, place)
    if (isWhole) {
      const { places } = trace
      const all = change.isAround ? this.wholeOf(trace, first, last - 1) : { start: places[first].start, end: places[last - 1].end }
      const kept = this.keptIds(trace.source.slice(all.start, all.end), href)
      return [change.isAround ? { ...all, xhtml: kept + xhtml } : { from: first, to: last, xhtml: kept + xhtml }]
    }
    // cells and captions of a table, one by one
    return Array.from({ length: to - from }, (_, i) => i).flatMap((i): (PageEdit | RangeEdit)[] => {
      const { isCaption, rows } = content.leaves[from + i]
      if (rows.length === 0 && !isCaption) {
        // a block beside the table
        const flat = this.flatAt(page, from + i)
        return page.leafOf[flat] === from + i ? [{ from: flat, to: flat + 1, xhtml: this.keptIds(trace.source.slice(trace.places[flat].start, trace.places[flat].end), href) + (i > 0 ? '' : xhtml) }] : []
      }
      const range = insideOf(content, trace, from + i)
      if (!range) return this.cannotPart(href, change)
      const text = i > 0 ? '' : isCaption ? inCaption(xhtml, this.isEpub2) : xhtml
      return [{ ...range, xhtml: this.keptIds(trace.source.slice(range.start, range.end), href) + text, isInside: true }]
    })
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
  private keptIds(cut: string, href: string): string {
    const ids = idsIn(cut)
    if (ids.length === 0) return ''
    this.linked ??= this.allLinks()
    const linked = ids.filter((id) => this.linked!.has(`${href}#${decodeEntities(id)}`))
    // what was taken from here and put in elsewhere has its links there
    for (const id of linked) if (this.newIds.has(id)) this.moved.set(`${href}#${id}`, `${NEW}#${id}`)
    const kept = linked.filter((id) => !this.newIds.has(id))
    return kept.map((id) => `<div id="${id.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"></div>`).join('')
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
  private partOf(element: Element, document: number, depth: number, around: string): string {
    const href = this.hrefs[document]
    if (!isPiece(element)) {
      const { added, node } = element
      const taken = new Set(idsIn(around))
      const names = freeNames(idsOf({ ...added, id: added.id ?? `spine-new-${++this.count}` }), taken)
      const [id] = names.keys()
      this.moved.set(nodeKey(node), `${href}#${names.get(id)}`)
      for (const [one, name] of names) this.newIds.set(one, `${href}#${name}`)
      const place = this.placeIn(href, `the chapter "${added.title}"`)
      if (added.stylesheets?.length) this.report({ code: 'markup', severity: 'info', message: `the chapter "${added.title}" stands in a page with others, and has the styles of that page`, href })
      return withIds(renderChapter({ ...added, id }, place, depth, false).xhtml, names)
    }
    const fragment = this.fragmentOf(element)
    const own = this.hrefs[element.document]
    const taken = new Set(idsIn(around))
    // in its own page it takes its ids along
    const isOwn = element.document === document
    if (isOwn && element.from === 0 && this.moved.has(own)) return `<div id="${startId(document)}">${fragment}</div>`
    let part = isOwn ? fragment : changeLinks(fragment, own, () => undefined, href)
    if (!isOwn) {
      const names = freeNames(idsIn(part), taken)
      part = withIds(part, names)
      for (const [id, name] of names) this.moved.set(`${own}#${id}`, `${href}#${name}`)
      if (element.from === 0) {
        const id = startId(element.document)
        this.moved.set(own, `${href}#${id}`)
        part = `<div id="${id}">${part}</div>`
      }
    }
    return part
  }

  /** A piece of a file with the changes in it, for another place. */
  private fragmentOf({ node, document, from, to }: Piece): string {
    const texts = this.texts.get(document) ?? []
    const page = this.pageOf(document)
    if (!page) return new XhtmlWriter({ baseHref: this.hrefs[document], isEpub2: this.isEpub2 }).blocks(this.changes.inside.content(document).blocks)
    const { length } = this.changes.inside.content(document).leaves
    const at = (leaf: number) => (leaf >= length ? page.trace.places.length : this.flatAt(page, leaf))
    const source = editPage(page.trace, [
      ...texts.filter((change) => change.isBehind).flatMap((change) => this.editOf(change, document, page)),
      { from: at(from), to: at(from), xhtml: mark(0), isApart: true },
      { from: at(to), to: at(to), xhtml: mark(1), isApart: true },
      ...(this.entries.has(node) ? this.idsFor(document, [node], page) : []),
      ...texts.filter((change) => !change.isBehind).flatMap((change) => this.editOf(change, document, page)),
    ])
    const range: SourceRange = { start: source.indexOf(mark(0)) + mark(0).length, end: source.indexOf(mark(1)) }
    const fragment = takeRanges({ source, places: [], cells: new Map() }, [range])[0]
    if (node.title === '' || this.entries.has(node) || this.piecesOf(node)[0]?.document !== document) return fragment
    // the id of its entry may be of a wrapper around more than this chapter, which stays
    const id = this.changes.inside.hrefs[node.index!]?.split('#')[1]
    const ids = idsIn(fragment)
    if (id !== undefined && (ids.includes(id) || ids.includes(decodeURIComponentSafely(id)))) return fragment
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
    return { ...spec, title: this.titleOf(pieces[0].node), href, content: { xhtml: declaredAsUtf8(`${source.slice(0, start)}\n${body}\n</body>\n</html>\n`) } }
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

  /** Where an address leads now. One with an id that is nowhere follows the page, if that is gone. */
  private movedTo(href: string): string {
    const [path] = href.split('#')
    const to = this.moved.get(href) ?? this.moved.get(decodeURIComponentSafely(href)) ?? (this.kept.has(path) ? undefined : this.moved.get(path)) ?? href
    if (!to.startsWith(`${NEW}#`)) return to
    // the page that has it, which may have been moved in turn
    const id = to.slice(NEW.length + 1)
    const at = this.newIds.get(id) || `#${id}`
    const next = this.moved.get(at)
    return next === undefined || next.startsWith(NEW) ? at : next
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
      const to = this.movedTo(href)
      if (to !== href) return to
      const isDead = this.gone.has(href) || this.gone.has(decodeURIComponentSafely(href)) || this.gone.has(href.split('#')[0])
      if (isDead) dead.set(href, (dead.get(href) ?? 0) + 1)
      return isDead ? null : undefined // a link to nothing makes the book invalid
    }
    if (this.moved.size > 0 || this.gone.size > 0 || this.newIds.size > 0) {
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
      const has = (href: string): boolean => {
        const [path, id] = href.split('#')
        const chapter = id === undefined ? undefined : spec.chapters.find((one) => one.href === path)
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

/** The id of what a file began with, where that is no longer its beginning. */
const startId = (document: number): string => `spine-page-${document}`

/** A name for each of these ids that no other has. */
function freeNames(ids: readonly string[], taken: ReadonlySet<string>): Map<string, string> {
  const all = new Set([...taken, ...ids])
  const names = new Map<string, string>()
  for (const id of ids) {
    if (names.has(id)) continue
    let name = id
    for (let n = 2; taken.has(id) && all.has(name); n++) name = `${id}-${n}`
    all.add(name)
    names.set(id, name)
  }
  return names
}

/** All at once: a new name may be the old one of another. */
function withIds(source: string, names: ReadonlyMap<string, string>): string {
  return source.replace(/(\s(?:id|name|xml:id)\s*=\s*)("[^"]*"|'[^']*')/g, (all, start: string, value: string) => {
    const id = decodeEntities(value.slice(1, -1))
    const name = names.get(id)
    return name === undefined || name === id ? all : `${start}"${escapeAttr(name)}"`
  })
}

/** In a caption one paragraph needs no element, and EPUB 2 allows none. */
function inCaption(xhtml: string, isEpub2: boolean): string {
  const paragraphs = xhtml.match(/<p>(?:[^<]|<(?!\/?p>))*<\/p>/g) ?? []
  if (paragraphs.join('\n') !== xhtml || (paragraphs.length > 1 && !isEpub2)) return xhtml
  return paragraphs.map((one) => one.slice(3, -4)).join('<br/>')
}

export function sourceOf({ content, mediaType }: ChapterSpec): string | undefined {
  if (Array.isArray(content) || 'text' in content || (mediaType && !/html/i.test(mediaType))) return undefined
  return 'xhtml' in content ? content.xhtml : decodeText(content.bytes)
}
