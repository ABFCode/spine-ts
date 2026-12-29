// Chapters of a book for another one: their ids, links, and pictures get names that no other book has.
import { posixClean, splitHrefAnchor, stableId } from '../../util'
import type { Book } from '../book'
import { invalidArgument } from '../errors'
import type { Place } from '../place'
import type { Chapter } from '../types'
import type { NewBlock } from '../xhtml'
import type { NewChapter, NewFile } from './newTypes'

/** The chapters of a book, for a new book or for `draft.addChapter`, with the pictures in them: to join books, or to make a selection.
 *  Links from one of them to another lead there, and all others are plain text. The look of the book stays behind.
 *  `chapters`: with those below each; default all that have a title or text. */
export function takeChapters(book: Book, chapters: readonly Chapter[] = book.chapters): { chapters: NewChapter[]; files: NewFile[] } {
  const { chapters: all, metadata } = book
  const taken = new Set<number>()
  for (const chapter of chapters) {
    const at = all.findIndex((one) => one === chapter || (one.own.start === chapter.own?.start && one.title === chapter.title && one.depth === chapter.depth))
    if (at === -1) invalidArgument(`takeChapters: the chapter ${JSON.stringify(chapter?.title)} is not one of this book`)
    taken.add(at)
    for (let i = at + 1; i < all.length && all[i].depth > all[at].depth; i++) taken.add(i)
  }
  const list = [...taken].sort((a, b) => a - b).filter((i) => all[i].title !== '' || book.leafBlocks(all[i].own).length > 0)
  const name = stableId(metadata.identifiers[0]?.value ?? '', metadata.title, ...metadata.authors.map((author) => author.name)).slice(3, 11)
  const idOf = (id: string) => `b${name}-${id}`

  const contents = list.map((i) => book.blocks(all[i].own))
  const ids = new Set<string>()
  const files = new Map<string, NewFile>()
  const pictureAt = (src: string): string => {
    const known = files.get(src)
    if (known) return known.href
    const file = book.file(src)
    if (!file) return src
    const [stem, extension = ''] = /^(.*?)(\.[^./]*)?$/.exec(posixClean(file.href).split('/').at(-1)!)!.slice(1)
    const taken = new Set([...files.values()].map(({ href }) => href))
    let href = `images/${name}/${stem}${extension}`
    for (let n = 2; taken.has(href); n++) href = `images/${name}/${stem}-${n}${extension}`
    files.set(src, { ...file, href })
    return href
  }
  /** The chapter of these that has the place. */
  const holderOf = (place: Place) => list.find((i) => all[i].own.start <= place && place < all[i].own.end)
  const linkTo = (href: string): string | undefined => {
    const target = book.targetOf(href)
    const holder = target && holderOf(target.start)
    if (holder === undefined) return undefined
    const [, id] = splitHrefAnchor(href)
    return `#${ids.has(id) ? idOf(id) : idOf(`chapter-${holder}`)}`
  }

  const collect = (value: unknown): void => {
    if (typeof value !== 'object' || value === null) return
    for (const [key, inner] of Object.entries(value)) {
      if (key === 'ids') for (const id of inner as string[]) ids.add(id)
      else collect(inner)
    }
  }
  contents.forEach(collect)
  const change = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(change)
    if (typeof value !== 'object' || value === null) return value
    const { ids: own, href, isWebLink, src, start: _, end: __, className: ___, style: ____, ...rest } = value as Record<string, unknown>
    const to = typeof href === 'string' ? (isWebLink ? href : linkTo(href)) : undefined
    return {
      ...Object.fromEntries(Object.entries(rest).map(([key, inner]) => [key, change(inner)])),
      ...(Array.isArray(own) && { ids: own.map((id: string) => idOf(id)) }),
      ...(to !== undefined && { href: to, ...(isWebLink === true && { isWebLink }) }),
      ...(typeof src === 'string' && { src: pictureAt(src) }),
    }
  }
  /** How deep each stands among those that are taken. */
  const open: number[] = []
  return {
    chapters: list.map((i, n): NewChapter => {
      const { title, depth, role } = all[i]
      while (open.length > 0 && open[open.length - 1] >= depth) open.pop()
      open.push(depth)
      return {
        title,
        id: idOf(`chapter-${i}`),
        depth: open.length - 1,
        // it stands in the text, if the book has it there
        showTitle: false,
        ...(role && { role }),
        ...(metadata.language && { language: metadata.language }),
        content: { blocks: change(contents[n]) as NewBlock[] },
      }
    }),
    files: [...files.values()],
  }
}
