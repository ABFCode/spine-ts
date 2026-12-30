// Chapters of a book for another one: their ids, links, and pictures get names that no other book has.
import { decodeFragment, posixClean, splitHrefAnchor, stableId } from '../../util'
import type { Book } from '../book'
import { invalidArgument } from '../errors'
import type { Place } from '../place'
import { firstOf } from '../spans'
import type { Chapter } from '../types'
import type { NewBlock } from '../xhtml'
import type { NewChapter, NewFile } from './newTypes'

const squeeze = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** Names only accumulate. For repeated ids or picture names, resume at
 * the next suffix while still checking names taken by other stems. */
function uniqueName(taken: Set<string>) {
  const next = new Map<string, number>()
  return (stem: string, extension = '') => {
    const base = stem + extension
    let name = base
    if (taken.has(name)) {
      let n = next.get(base) ?? 2
      do name = `${stem}-${n++}${extension}`
      while (taken.has(name))
      next.set(base, n)
    }
    taken.add(name)
    return name
  }
}

/** The chapters of a book, for a new book or for `draft.addChapter`, with the pictures in them: to join books, or to make a selection.
 *  Links from one of them to another lead there, and all others are plain text. The look of the book stays behind.
 *  `chapters`: with those below each, in the order of the book; default all that have a title or text. Sort what comes out as you like. */
export function takeChapters(book: Book, chapters: readonly Chapter[] = book.chapters): { chapters: NewChapter[]; files: NewFile[] } {
  const { chapters: all, epub } = book
  const taken = new Set<number>()
  const places = new Map(all.map((chapter, i) => [chapter, i]))
  for (const chapter of chapters) {
    // or a copy of it, from a worker
    const at = places.get(chapter) ?? all.findIndex((one) => (one.own.start === chapter?.own?.start && one.title === chapter.title && one.depth === chapter.depth))
    if (at === -1 || typeof chapter !== 'object') invalidArgument(`takeChapters: the chapter ${JSON.stringify(chapter?.title)} is not one of this book`)
    taken.add(at)
    // of two at one place, one has the text of both
    for (let i = at + 1; i < all.length && (all[i].depth > all[at].depth || all[i].own.start === all[at].own.start); i++) taken.add(i)
  }
  const list = [...taken].sort((a, b) => a - b).filter((i) => all[i].title !== '' || book.leafBlocks(all[i].own).length > 0)
  // two editions of a book often have one identifier
  const name = stableId(book.metadata.title, epub.source(epub.path) ?? '').slice(3, 11)
  const idOf = (id: string) => `b${name}-${id}`

  /** Of each file, its ids by their new names: two files may have the same. */
  const ids = new Map<string, string>()
  const names = new Set(list.map((i) => idOf(`chapter-${i}`)))
  const uniqueId = uniqueName(names)
  const documentOf = (start: Place) => start.slice(0, start.indexOf('-'))
  const contents = list.map((i) => {
    const blocks = book.blocks(all[i].own)
    const [first, ...rest] = blocks
    // a heading that is the title goes, and is made again from it: then a new title changes both
    const isTitle = first?.kind === 'heading' && all[i].title !== '' && squeeze(book.text(first)) === squeeze(all[i].title) && first.inlines.every((inline) => inline.kind === 'text' && !inline.href)
    return { blocks: isTitle ? rest : blocks, isTitle }
  })
  const files = new Map<string, NewFile>()
  const uniqueFile = uniqueName(new Set())
  const pictureAt = (src: string): string => {
    const known = files.get(src)
    if (known) return known.href
    const file = book.file(src)
    if (!file) return src
    const [stem, extension = ''] = /^(.*?)(\.[^./]*)?$/.exec(posixClean(file.href).split('/').at(-1)!)!.slice(1)
    const href = uniqueFile(`images/${name}/${stem}`, extension)
    files.set(src, { ...file, href })
    return href
  }
  /** The chapter of these that has the place. */
  const holderOf = (place: Place): number | undefined => {
    // of several that begin at one place, the last has the text
    const i = list[firstOf(list.length, (k) => all[list[k]].own.start > place) - 1] as number | undefined
    return i !== undefined && place < all[i].own.end ? i : undefined
  }
  const links = new Map<string, string | undefined>()
  const linkTo = (href: string): string | undefined => {
    if (!links.has(href)) links.set(href, findLink(href))
    return links.get(href)
  }
  const findLink = (href: string): string | undefined => {
    const target = book.targetOf(href)
    const holder = target && holderOf(target.start)
    if (holder === undefined) return undefined
    const [, id] = splitHrefAnchor(href)
    const document = documentOf(target!.start)
    const known = ids.get(`${document} ${id}`) ?? ids.get(`${document} ${decodeFragment(id)}`)
    if (known !== undefined) return `#${known}`
    return target!.start === all[holder].own.start || !starts.has(target!.start) ? `#${idOf(`chapter-${holder}`)}` : `#${idAt(target!.start)}`
  }
  /** Where the blocks begin. */
  const starts = new Set<Place>()
  /** For blocks that a link leads to without an id of theirs. */
  const extra = new Map<Place, string>()
  const idAt = (place: Place): string => {
    let name = extra.get(place)
    if (name === undefined) {
      name = idOf(`place-${extra.size + 1}`)
      while (names.has(name)) name += '-2'
      names.add(name)
      extra.set(place, name)
    }
    return name
  }

  const collect = (value: unknown, document: string): void => {
    if (typeof value !== 'object' || value === null) return
    const { ids: own, start } = value as { ids?: readonly string[]; start?: Place }
    if (start !== undefined) starts.add(start)
    for (const id of own ?? []) ids.set(`${document} ${id}`, uniqueId(idOf(id)))
    for (const inner of Object.values(value)) if (inner !== own) collect(inner, document)
  }
  for (const { blocks } of contents) for (const block of blocks) collect(block, documentOf(block.start))
  /** Every address, before the blocks that they lead to are made. */
  const look = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return
    const { href, isWebLink } = value as { href?: unknown; isWebLink?: unknown }
    if (typeof href === 'string' && !isWebLink) linkTo(href)
    Object.values(value).forEach(look)
  }
  for (const { blocks } of contents) look(blocks)
  /** Places whose block has its id. */
  const given = new Set<Place>()
  /** The file of the block at hand. */
  let at = ''
  const change = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(change)
    if (typeof value !== 'object' || value === null) return value
    const { ids: own, href, isWebLink, src, start, end: __, className: ___, style: ____, ...rest } = value as Record<string, unknown>
    // the outermost of those that begin there
    const place = typeof start === 'string' && !given.has(start as Place) ? extra.get(start as Place) : undefined
    if (place !== undefined) given.add(start as Place)
    const newIds = [...(Array.isArray(own) ? own.map((id: string) => ids.get(`${at} ${id}`)!) : []), ...(place === undefined ? [] : [place])]
    const to = typeof href === 'string' ? (isWebLink ? href : linkTo(href)) : undefined
    return {
      ...Object.fromEntries(Object.entries(rest).map(([key, inner]) => [key, change(inner)])),
      ...(newIds.length > 0 && { ids: newIds }),
      ...(to !== undefined && { href: to, ...(isWebLink === true && { isWebLink }) }),
      ...(typeof src === 'string' && { src: pictureAt(src) }),
    }
  }
  /** How deep each stands among those that are taken: below the nearest that is around it in the book. */
  const depths = new Map<number, number>()
  /** Of each chapter, the one around it in the book. */
  const around: number[] = []
  all.forEach(({ depth }, i) => {
    let at = i - 1
    while (at >= 0 && all[at].depth >= depth) at = around[at]
    around.push(at)
  })
  const depthOf = (i: number): number => {
    for (let at = around[i]; at >= 0; at = around[at]) if (depths.has(at)) return depths.get(at)! + 1
    return 0
  }
  return {
    chapters: list.map((i, n): NewChapter => {
      const { title, role } = all[i]
      depths.set(i, depthOf(i))
      return {
        title,
        id: idOf(`chapter-${i}`),
        depth: depths.get(i)!,
        showTitle: contents[n].isTitle,
        ...(role && { role }),
        ...(book.metadata.language && { language: book.metadata.language }),
        content: {
          blocks: contents[n].blocks.map((block) => {
            at = documentOf(block.start)
            return change(block) as NewBlock
          }),
        },
      }
    }),
    files: [...files.values()],
  }
}
