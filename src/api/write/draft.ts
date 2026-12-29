// Changes to a book that was read, noted as they are asked for. What they come to is
// worked out when the book is written; what can never be right throws at once.
import type { Book } from '../book'
import { BookReader, insideBook, type Inside } from '../openBook'
import { invalidArgument } from '../errors'
import { checkSpan, partsOf, placeOf, type Place, type Span } from '../place'
import { checkNames, firstOf } from '../spans'
import type { Chapter, TextBlock } from '../types'
import type { ResourceSpec } from '../../write/model'
import { checkContent } from './content'
import { checkMetadata, type DraftMetadata } from './metadata'
import { checkChapter, checkFile, checkImage, withTitle } from './newBook'
import type { Content, NewChapter, NewFile, NewImage, OneOf } from './newTypes'

export interface EditOptions {
  /** 'plain' makes every page anew from its blocks, without the styles of the book: for a look of your own. Default 'keep'. */
  pages?: 'keep' | 'plain' | undefined
  /** Default that of the book. For another one every page is made anew from its blocks, with the styles of the book. */
  version?: '2' | '3' | undefined
  /** The text of a stylesheet, for every page: after those of the book, or with 'plain' the only one. */
  css?: string | undefined
}

/** `after`: behind it and all below it, at its depth. `under`: as the last below it. */
export type Where = OneOf<{ after: Chapter | AddedChapter; before: Chapter | AddedChapter; under: Chapter | AddedChapter }>

/** For the draft that gave it. */
export interface AddedChapter {
  readonly addedId: number
}

/** The calls name chapters, spans, and blocks of `book` as it was read, whatever was changed before, wherever they have moved. A copy, from a worker, will do.
 *  They work in their order: a later one for the same or a wider span takes the place of the earlier; one inside what is gone, or half over an earlier one, throws `invalid_argument`.
 *  To remove what is already removed does nothing.
 *  What is not changed stays byte for byte, `metadata.modified` as well; only pages which readers refuse are put right.
 *  A picture or style that only removed chapters used goes with them. Recordings that read the book aloud follow the text. */
export interface Draft {
  readonly book: Book
  /** As in the book, to change. The first of `identifiers` is the one it goes by: give a new book made of parts of this one its own. `draft.metadata.contributors.push(…)`, `draft.metadata.title = …`, `delete draft.metadata.series`. To take one away takes all of its kind; other copies stand in `metadata.other`. */
  readonly metadata: DraftMetadata
  /** Of the book, and of every page and element that says the old one. With `dir`, pages also turn that way. */
  setLanguage(language: string, dir?: 'ltr' | 'rtl'): void
  /** Undefined takes it away. */
  setCover(image: NewImage | undefined): void
  /** Adds a picture, style, or font, or takes the place of the one with this `href`. */
  setFile(file: NewFile): void

  /** Default: at the end of the book, at its `depth`. With `where` it has the depth of that place. Of several added at one place, the later stands later. */
  addChapter(chapter: NewChapter, where?: Where): AddedChapter
  /** In the contents list, and in its heading if that said the same when it was read. One that was not listed is then.
   *  With '' the entry goes away and the text stays, as a part of the chapter before: so two chapters are joined. */
  renameChapter(chapter: Chapter | AddedChapter, title: string): void
  /** With all below it. Throws if `where` is the chapter or one below it. */
  moveChapter(chapter: Chapter | AddedChapter, where: Where): void
  /** With all below it. It may still be named in `where`: that is where it stood. Links to it lose their target; the problems say which. */
  removeChapter(chapter: Chapter | AddedChapter): void

  /** `span` must begin and end where blocks do, as `chapter.own`, a block, and `targetOf` do: a search hit throws `invalid_argument`. For part of a block: `setInnerHtml`.
   *  A list, quote, or table goes once all of it is in. Ids that links lead to stay, on the first new block. Contents entries stay: `removeChapter` takes them away. */
  replace(span: Span, content: Content): void
  /** Beside a block, in the same item or cell; beside a caption of a picture, beside the figure. Of several at one place, the later stands later. */
  insert(content: Content, where: OneOf<{ before: Span; after: Span }>): void
  /** As `replace`, with nothing in its place. */
  remove(span: Span): void
  /** What stands inside the element of a block; the element stays, with its class and ids. If no element is this block alone, the block is replaced.
   *  Addresses in it are as in the page, as `book.epub.innerHtml(block)` gives them. */
  setInnerHtml(block: TextBlock, html: string): void
}

/** A chapter of the book as it will be. */
export interface Node {
  /** Of the book as it was. */
  index?: number
  added?: Omit<NewChapter, 'depth'>
  title: string
  children: Node[]
  parent: Node | undefined
  /** Removed. It stays, since other changes may name the place where it stood. */
  isGone?: boolean
  /** The one that it was put behind. */
  behind?: Node
}

/** A change of blocks, from one leaf up to another; `insert` stands at `start`. */
export interface TextChange {
  start: Place
  end: Place
  kind: 'replace' | 'insert' | 'inside'
  content?: Content
  html?: string
  /** Put in behind the leaf before `start`, not before the one there. */
  isBehind?: boolean
  /** What it takes the place of, or is put beside, is a list, quotation, or table, and not something in it. */
  isAround?: boolean
  /** The new title of a chapter, in its heading. */
  isTitle?: boolean
}

/** What a draft has gathered. */
export interface Changes {
  inside: Inside
  options: EditOptions
  root: Node
  /** In the order of the calls. */
  texts: Set<TextChange>
  /** Those that take the place of something, which never overlap, by where they begin. */
  spans: TextChange[]
  files: Map<string, ResourceSpec>
  cover?: { image: { bytes: Uint8Array; mediaType?: string } | undefined }
  language?: { language: string; dir?: 'ltr' | 'rtl' }
  isRearranged: boolean
}

/** The change that has taken the place of all of this. */
export function changeOver({ spans }: Changes, start: Place, end: Place): TextChange | undefined {
  const one = spans[firstOf(spans.length, (i) => spans[i].end > start)] as TextChange | undefined
  return one && one.start <= start && end <= one.end ? one : undefined
}

const changesOf = new WeakMap<Draft, Changes>()
export const changesIn = (draft: Draft): Changes | undefined => changesOf.get(draft)

/** Of all drafts: what one gave is no chapter of another. */
let count = 0

export class BookDraft implements Draft {
  readonly book: Book
  readonly metadata: DraftMetadata
  private readonly nodes: Node[] = []
  private readonly added = new Map<number, Node>()
  private readonly addedIds = new Set<string>()
  /** Chapters of the book that were removed. */
  private readonly gone: Chapter[] = []

  constructor(book: BookReader, options: EditOptions) {
    this.book = book
    this.metadata = structuredClone(book.metadata) as DraftMetadata
    const root: Node = { title: '', children: [], parent: undefined }
    const open: { depth: number; node: Node }[] = [{ depth: -1, node: root }]
    book.chapters.forEach(({ title, depth }, index) => {
      while (open[open.length - 1].depth >= depth) open.pop()
      const parent = open[open.length - 1].node
      const node: Node = { index, title, children: [], parent }
      parent.children.push(node)
      this.nodes.push(node)
      open.push({ depth, node })
    })
    changesOf.set(this, { inside: insideBook(book), options, root, texts: new Set(), spans: [], files: new Map(), isRearranged: false })
  }

  private get changes(): Changes {
    return changesOf.get(this)!
  }

  setLanguage(language: string, dir?: 'ltr' | 'rtl'): void {
    if (typeof language !== 'string' || !/^[A-Za-z]{2,8}(?:-[A-Za-z\d]{1,8})*$/.test(language)) invalidArgument(`the language must be a tag such as en or pt-BR, got ${JSON.stringify(language)}`)
    if (dir !== undefined && dir !== 'ltr' && dir !== 'rtl') invalidArgument("dir must be 'ltr' or 'rtl'")
    this.changes.language = { language, ...(dir && { dir }) }
    ;(this.metadata as { language: string }).language = language
  }

  setCover(image: NewImage | undefined): void {
    this.changes.cover = { image: image && checkImage(image, 'the cover') }
  }

  setFile(file: NewFile): void {
    const resource = checkFile(file)
    const { source } = this.changes.inside
    const isList = [...source.manifest.values()].some(({ href, properties, mediaType }) => href === resource.href && (properties.includes('nav') || mediaType === 'application/x-dtbncx+xml'))
    if (isList || resource.href === source.rootfilePath) invalidArgument(`${resource.href} is a list of the book, which is made anew: change its chapters and metadata`)
    if (this.changes.inside.documents.some(({ href }) => href === resource.href)) invalidArgument(`${resource.href} is a page of the book: change its blocks`)
    this.changes.files.set(resource.href, resource)
  }

  private nodeOf(chapter: Chapter | AddedChapter | undefined, what: string): Node {
    if (typeof chapter !== 'object' || chapter === null) return invalidArgument(`${what} needs a chapter, one of book.chapters or what addChapter gave`)
    if ('addedId' in chapter) return this.added.get(chapter.addedId) ?? invalidArgument(`${what}: this chapter was not added to this draft`)
    const { chapters } = this.book
    const isSame = (one: Chapter) => one === chapter || (one.whole.start === chapter.whole?.start && one.whole.end === chapter.whole.end && one.depth === chapter.depth && one.title === chapter.title)
    const index = chapters.indexOf(chapter)
    const found = index === -1 ? chapters.findIndex(isSame) : index
    return found === -1 ? invalidArgument(`${what}: this chapter is not one of this book`) : this.nodes[found]
  }

  private put(node: Node, where: Where): void {
    const names = Object.keys((where as object | undefined) ?? {}).filter((name) => where[name as keyof Where] !== undefined)
    if (names.length !== 1 || !['after', 'before', 'under'].includes(names[0])) invalidArgument('where must be { after }, { before }, or { under }, with a chapter; it is missing if that chapter is undefined')
    const next = this.nodeOf(where.after ?? where.before ?? where.under, 'where')
    for (let at: Node | undefined = next; at; at = at.parent) if (at === node) invalidArgument('a chapter cannot stand beside or under itself')
    if (where.under) {
      node.parent = next
      next.children.push(node)
      return
    }
    const parent = next.parent!
    node.parent = parent
    let at = parent.children.indexOf(next)
    if (where.after) {
      node.behind = next
      // of several behind one chapter, the later stands later
      do at++
      while (parent.children[at]?.behind === next)
    }
    parent.children.splice(at, 0, node)
  }

  addChapter(given: NewChapter, where?: Where): AddedChapter {
    checkChapter(given)
    const { depth = 0, ...chapter } = withTitle(given)
    if (!Number.isInteger(depth) || depth < 0) invalidArgument(`depth must be a number from 0, got ${String(depth)}`)
    if (where !== undefined && depth > 0) invalidArgument('a chapter with { after }, { before }, or { under } has the depth of that place: leave out depth')
    if (chapter.id !== undefined && this.addedIds.has(chapter.id)) invalidArgument(`two chapters have the id ${chapter.id}`)
    const node: Node = { added: chapter, title: chapter.title, children: [], parent: undefined }
    if (where !== undefined) this.put(node, where)
    else {
      const { root, inside } = this.changes
      // before files that are not read in turn
      const isLast = ({ index }: Node) => index !== undefined && !inside.documents[partsOf(this.book.chapters[index].own.start).document]?.isInReadingOrder
      let parent = root
      let at = 0
      for (let level = 0; ; level++) {
        at = parent.children.length
        while (at > 0 && (isLast(parent.children[at - 1]) || parent.children[at - 1].isGone)) at--
        if (level === depth) break
        parent = parent.children[at - 1] ?? invalidArgument(`depth is ${depth}, and may be at most ${level}: one more than the chapter before`)
      }
      node.parent = parent
      parent.children.splice(at, 0, node)
    }
    this.changes.isRearranged = true
    if (chapter.id !== undefined) this.addedIds.add(chapter.id)
    this.added.set(++count, node)
    return { addedId: count }
  }

  renameChapter(chapter: Chapter | AddedChapter, title: string): void {
    const node = this.nodeOf(chapter, 'renameChapter')
    if (typeof title !== 'string') invalidArgument('renameChapter needs a title')
    if (node.isGone) invalidArgument('this chapter was removed')
    node.title = title.trim()
    if (node.added) node.added = { ...node.added, title }
    this.changes.isRearranged = true
  }

  moveChapter(chapter: Chapter | AddedChapter, where: Where): void {
    const node = this.nodeOf(chapter, 'moveChapter')
    if (node.isGone) invalidArgument('this chapter was removed')
    const { parent } = node
    const at = parent!.children.indexOf(node)
    parent!.children.splice(at, 1)
    const { behind } = node
    delete node.behind
    try {
      this.put(node, where)
    } catch (error) {
      parent!.children.splice(at, 0, node)
      node.parent = parent
      if (behind) node.behind = behind
      throw error
    }
    this.changes.isRearranged = true
  }

  removeChapter(chapter: Chapter | AddedChapter): void {
    const remove = (node: Node) => {
      if (!node.isGone && node.index !== undefined) this.gone.push(this.book.chapters[node.index])
      node.isGone = true
      node.children.forEach(remove)
    }
    remove(this.nodeOf(chapter, 'removeChapter'))
    this.changes.isRearranged = true
  }

  /** From the first leaf of a span up to the leaf behind it. */
  private leavesOf(span: Span, what: string): { start: Place; end: Place } {
    checkSpan(span)
    const { inside } = this.changes
    const border = (place: Place, name: string): Place => {
      const { document, leaf, letter } = partsOf(place)
      if (letter === 0) return place
      const block = document < inside.documents.length ? inside.content(document).leaves[leaf]?.block : undefined
      if (block?.end !== place) invalidArgument(`${what}: the span must ${name} where a block does, as those of chapters and blocks do; for a part of a block use setInnerHtml`)
      return placeOf(document, leaf + 1)
    }
    const [start, end] = [border(span.start, 'begin'), border(span.end, 'end')]
    const last = partsOf(end)
    if (last.document > inside.documents.length) invalidArgument(`${what}: this span is not of this book`)
    if (start >= end) invalidArgument(`${what}: the span is empty`)
    return { start, end }
  }

  /** A list with one paragraph has the same span as that paragraph: what was given says which is meant. */
  private isAround(span: Span & { kind?: unknown }, start: Place, end: Place): boolean {
    if (typeof span.kind === 'string') return ['list', 'quote', 'table'].includes(span.kind)
    const [from, to] = [partsOf(start), partsOf(end)]
    return from.document !== to.document || to.leaf - from.leaf > 1
  }

  private isGone(start: Place, end: Place): boolean {
    return this.gone.some(({ own }) => own.start <= start && end <= own.end)
  }

  private change(change: TextChange, what: string): void {
    const { start, end, kind } = change
    if (this.isGone(start, end)) invalidArgument(`${what}: the chapter there was removed`)
    const { texts, spans } = this.changes
    const from = firstOf(spans.length, (i) => spans[i].end > start)
    if (kind === 'insert') {
      const one = spans[from] as TextChange | undefined
      if (one && one.start < start) invalidArgument(`${what}: a part of this was replaced or removed before`)
    } else {
      let to = from
      for (; to < spans.length && spans[to].start < end; to++) if (spans[to].start < start || end < spans[to].end) invalidArgument(`${what}: a part of this was replaced or removed before`)
      for (const one of spans.splice(from, to - from, change)) texts.delete(one)
      const [first, behind] = [partsOf(start), partsOf(end)]
      // in one block nothing was put
      if (first.document !== behind.document || behind.leaf - first.leaf !== 1) for (const one of texts) if (one.kind === 'insert' && start < one.start && one.start < end) texts.delete(one)
    }
    texts.add(change)
  }

  replace(span: Span, content: Content): void {
    checkContent(content, 'replace')
    const { start, end } = this.leavesOf(span, 'replace')
    this.change({ start, end, kind: 'replace', content, isAround: this.isAround(span, start, end) }, 'replace')
  }

  insert(content: Content, where: OneOf<{ before: Span; after: Span }>): void {
    checkContent(content, 'insert')
    checkNames('the place of insert', where, ['before', 'after'])
    const span = where?.before ?? where?.after
    if (!span || (where.before && where.after)) return invalidArgument('insert needs { before } or { after }, with a block or another span')
    const { start, end } = this.leavesOf(span, 'insert')
    // behind a block is not before the next one, which may be in another item
    this.change({ start: where.before ? start : end, end: where.before ? start : end, kind: 'insert', content, isBehind: !where.before, isAround: this.isAround(span, start, end) }, 'insert')
  }

  remove(span: Span): void {
    const { start, end } = this.leavesOf(span, 'remove')
    const over = changeOver(this.changes, start, end)
    const isDone = this.isGone(start, end) || (over?.kind === 'replace' && over.content?.text === '')
    if (!isDone) this.change({ start, end, kind: 'replace', content: { text: '' }, isAround: this.isAround(span, start, end) }, 'remove')
  }

  setInnerHtml(block: TextBlock, html: string): void {
    if (typeof html !== 'string') invalidArgument('setInnerHtml needs the HTML as a text')
    if (typeof block !== 'object' || block === null || !('inlines' in block)) invalidArgument("setInnerHtml needs a block with letters: if ('inlines' in block)")
    this.change({ ...this.leavesOf(block, 'setInnerHtml'), kind: 'inside', html }, 'setInnerHtml')
  }

  /** @internal */
  check(): void {
    checkMetadata(this.metadata)
  }
}

/** Changes to a book, which stays as it is. */
export function editBook(book: Book, options: EditOptions = {}): Draft {
  if (!(book instanceof BookReader)) invalidArgument('editBook needs a book of openBook or openKindle')
  checkNames('the options', options, ['pages', 'version', 'css'])
  const { pages, version, css } = options
  if (css !== undefined && typeof css !== 'string') invalidArgument('css must be the text of a stylesheet')
  if (pages !== undefined && pages !== 'keep' && pages !== 'plain') invalidArgument("pages must be 'keep' or 'plain'")
  if (version !== undefined && version !== '2' && version !== '3') invalidArgument("version must be '2' or '3'")
  if (pages === 'keep' && version !== undefined && !book.epub.version.startsWith(version)) invalidArgument(`the pages of EPUB ${book.epub.version[0]} cannot be kept in EPUB ${version}: leave out pages`)
  return new BookDraft(book, options)
}
