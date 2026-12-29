// Chapters of a book for another one: their ids, links, and pictures get names that no other book has.
import { decodeFragment, posixClean, splitHrefAnchor, stableId } from '../../util'
import type { Book } from '../book'
import { invalidArgument } from '../errors'
import type { Place } from '../place'
import type { Chapter } from '../types'
import type { NewBlock } from '../xhtml'
import type { NewChapter, NewFile } from './newTypes'

const squeeze = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The chapters of a book, for a new book or for `draft.addChapter`, with the pictures in them: to join books, or to make a selection.
 *  Links from one of them to another lead there, and all others are plain text. The look of the book stays behind.
 *  `chapters`: with those below each, in the order of the book; default all that have a title or text. Sort what comes out as you like. */
export function takeChapters(book: Book, chapters: readonly Chapter[] = book.chapters): { chapters: NewChapter[]; files: NewFile[] } {
  const { chapters: all, epub } = book
  const taken = new Set<number>()
  for (const chapter of chapters) {
    const at = all.findIndex((one) => one === chapter || (one.own.start === chapter?.own?.start && one.title === chapter.title && one.depth === chapter.depth))
    if (at === -1 || typeof chapter !== 'object') invalidArgument(`takeChapters: the chapter ${JSON.stringify(chapter?.title)} is not one of this book`)
    taken.add(at)
    for (let i = at + 1; i < all.length && all[i].depth > all[at].depth; i++) taken.add(i)
  }
  const list = [...taken].sort((a, b) => a - b).filter((i) => all[i].title !== '' || book.leafBlocks(all[i].own).length > 0)
  // two editions of a book often have one identifier
  const name = stableId(book.metadata.title, epub.source(epub.path) ?? '').slice(3, 11)
  const idOf = (id: string) => `b${name}-${id}`

  /** Of each file, its ids by their new names: two files may have the same. */
  const ids = new Map<string, string>()
  const names = new Set<string>()
  const documentOf = (start: Place) => start.slice(0, start.indexOf('-'))
  const contents = list.map((i) => {
    const blocks = book.blocks(all[i].own)
    const [first, ...rest] = blocks
    // a heading that is the title goes, and is made again from it: then a new title changes both
    const isTitle = first?.kind === 'heading' && all[i].title !== '' && squeeze(book.text(first)) === squeeze(all[i].title) && first.inlines.every((inline) => inline.kind === 'text' && !inline.href)
    return { blocks: isTitle ? rest : blocks, isTitle }
  })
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
    const document = documentOf(target!.start)
    return `#${ids.get(`${document} ${id}`) ?? ids.get(`${document} ${decodeFragment(id)}`) ?? idOf(`chapter-${holder}`)}`
  }

  const collect = (value: unknown, document: string): void => {
    if (typeof value !== 'object' || value === null) return
    const { ids: own } = value as { ids?: readonly string[] }
    for (const id of own ?? []) {
      let name = idOf(id)
      for (let n = 2; names.has(name); n++) name = `${idOf(id)}-${n}`
      names.add(name)
      ids.set(`${document} ${id}`, name)
    }
    for (const inner of Object.values(value)) if (inner !== own) collect(inner, document)
  }
  for (const { blocks } of contents) for (const block of blocks) collect(block, documentOf(block.start))
  /** The file of the block at hand. */
  let at = ''
  const change = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(change)
    if (typeof value !== 'object' || value === null) return value
    const { ids: own, href, isWebLink, src, start: _, end: __, className: ___, style: ____, ...rest } = value as Record<string, unknown>
    const to = typeof href === 'string' ? (isWebLink ? href : linkTo(href)) : undefined
    return {
      ...Object.fromEntries(Object.entries(rest).map(([key, inner]) => [key, change(inner)])),
      ...(Array.isArray(own) && { ids: own.map((id: string) => ids.get(`${at} ${id}`)!) }),
      ...(to !== undefined && { href: to, ...(isWebLink === true && { isWebLink }) }),
      ...(typeof src === 'string' && { src: pictureAt(src) }),
    }
  }
  /** How deep each stands among those that are taken: below the nearest that is around it in the book. */
  const depths = new Map<number, number>()
  const depthOf = (i: number): number => {
    let depth = all[i].depth
    for (let at = i - 1; at >= 0; at--) {
      if (all[at].depth >= depth) continue
      if (depths.has(at)) return depths.get(at)! + 1
      depth = all[at].depth
    }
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
