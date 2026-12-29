// A new book, as the writer of EPUBs takes it.
import { escapeAttr, escapeText } from '../../escape'
import type { ChapterSpec, EpubSpec, ResourceSpec, TocEntrySpec } from '../../write/model'
import { decodeFragment, mediaTypeFromHref, splitHrefAnchor } from '../../util'
import { pathProblem } from '../../write/paths'
import { invalidArgument } from '../errors'
import { checkNames } from '../spans'
import type { ChapterRole, Problem } from '../types'
import type { NewBlock } from '../xhtml'
import { beginsWith, checkContent, render, wellFormed, type ContentPlace, type Rendered } from './content'
import { SETTLED } from '../metadata'
import { idsIn, untitledMeta } from './links'
import { checkLanguage, checkMetadata, metadataOf2, newMetadata, prefixesOf } from './metadata'
import type { NewBook, NewChapter, NewFile, NewImage } from './newTypes'

export const bytesOf = (bytes: unknown, what: string): Uint8Array => {
  const tag = Object.prototype.toString.call(bytes)
  if (tag === '[object ArrayBuffer]') return new Uint8Array(bytes as ArrayBuffer)
  if (!ArrayBuffer.isView(bytes) || (bytes as Uint8Array).BYTES_PER_ELEMENT !== 1) invalidArgument(`${what} needs its bytes, as a Uint8Array or ArrayBuffer`)
  return bytes as Uint8Array
}

const CHAPTER = ['title', 'content', 'depth', 'showTitle', 'id', 'role', 'language', 'dir', 'stylesheets', 'pageSide']

export function checkChapter(chapter: NewChapter): void {
  if (typeof chapter !== 'object' || chapter === null) invalidArgument('a chapter must be an object: { title, content }')
  if (typeof chapter.title !== 'string') invalidArgument("a chapter needs a title; '' for one that is not in the contents list")
  const what = `the chapter "${chapter.title}"`
  checkNames(what, chapter, CHAPTER)
  checkContent(chapter.content, what)
  if (chapter.showTitle !== undefined && typeof chapter.showTitle !== 'boolean') invalidArgument(`showTitle of ${what} must be a boolean`)
  if (chapter.id !== undefined && (typeof chapter.id !== 'string' || !/^[^\s#]+$/.test(chapter.id))) invalidArgument(`the id of ${what} must be a text without spaces and #`)
  if (chapter.dir !== undefined && chapter.dir !== 'ltr' && chapter.dir !== 'rtl') invalidArgument(`dir of ${what} must be 'ltr' or 'rtl'`)
  if (chapter.role !== undefined && !/^[a-z][\w-]*$/i.test(String(chapter.role))) invalidArgument(`role of ${what} must be one word, such as notes`)
  checkLanguage(chapter.language, `language of ${what}`)
  if (chapter.stylesheets !== undefined && !(Array.isArray(chapter.stylesheets) && chapter.stylesheets.every((href) => typeof href === 'string'))) invalidArgument(`stylesheets of ${what} must be a list of addresses`)
  if (chapter.pageSide !== undefined && !['left', 'right', 'center'].includes(chapter.pageSide)) invalidArgument(`pageSide of ${what} must be 'left', 'right', or 'center'`)
}

const EPUB_TYPES: Record<string, string> = { title: 'titlepage', contents: 'toc', copyright: 'copyright-page', notes: 'endnotes' }
const typeOf = (role: ChapterRole): string => (Object.hasOwn(EPUB_TYPES, role) ? EPUB_TYPES[role] : role)

/** A chapter as a section, with its title above it. */
export function renderChapter(chapter: NewChapter, place: ContentPlace, depth: number, isPage: boolean): Rendered {
  const { title, role, id, language, dir } = chapter
  const { xhtml: inside, sound } = render(chapter.content, place)
  const isShown = title !== '' && (chapter.showTitle ?? !beginsWith(title, chapter.content))
  const level = Math.min(6, depth + 1)
  const heading = isShown ? `<h${level}>${escapeText(title)}</h${level}>\n` : ''
  const attributes = (id ? ` id="${escapeAttr(id)}"` : '') + (role && !place.isEpub2 ? ` epub:type="${escapeAttr(typeOf(role))}"` : '')
  // a page says its language in its head
  const own = isPage ? '' : (language ? ` lang="${escapeAttr(language)}" xml:lang="${escapeAttr(language)}"` : '') + (dir ? ` dir="${dir}"` : '')
  const tag = place.isEpub2 ? 'div' : 'section'
  const xhtml = attributes + own === '' && isPage ? heading + inside : `<${tag}${attributes}${own}>\n${heading}${inside}\n</${tag}>`
  return { xhtml: xhtml || '<p></p>', ...(sound && { sound }) }
}

/** The ids that links of new content may name. */
export function idsOf({ id, content }: Pick<NewChapter, 'id' | 'content'>): string[] {
  const own = id ? [id] : []
  if (content.html !== undefined) return [...own, ...idsIn(wellFormed(content.html, { isEpub2: false, report: () => {}, what: '' }))]
  if (content.blocks === undefined) return own
  addIds(content.blocks, own)
  return own
}

function addIds(blocks: readonly NewBlock[], to: string[]): void {
  for (const block of blocks) {
    if (block.ids) to.push(...block.ids)
    if (block.kind === 'list') {
      for (const item of block.items) {
        if (item.ids) to.push(...item.ids)
        addIds(item.blocks, to)
      }
    } else if (block.kind === 'quote') addIds(block.blocks, to)
    else if (block.kind === 'table') for (const { cells } of block.rows) for (const cell of cells) addIds(cell.blocks, to)
    if ((block.kind === 'table' || block.kind === 'figure') && block.caption) addIds([block.caption], to)
  }
}

export function checkFile(file: NewFile): ResourceSpec {
  if (typeof file !== 'object' || file === null || typeof file.href !== 'string') invalidArgument('a file needs an href, such as images/map.png')
  checkNames(`the file ${file.href}`, file, ['href', 'bytes', 'mediaType'])
  const problem = pathProblem(file.href)
  if (problem) invalidArgument(`the address of a file ${problem}: ${file.href}`)
  return { href: file.href, bytes: bytesOf(file.bytes, `the file ${file.href}`), mediaType: file.mediaType ?? (mediaTypeFromHref(file.href) || 'application/octet-stream') }
}

export function checkImage(image: NewImage, what: string): { bytes: Uint8Array; mediaType?: string } {
  if (typeof image !== 'object' || image === null) invalidArgument(`${what} must be { bytes }`)
  checkNames(what, image, ['bytes', 'mediaType', 'href']) // also what `book.cover()` and `book.file()` give
  return { bytes: bytesOf(image.bytes, what), ...(image.mediaType && { mediaType: image.mediaType }) }
}

const BOOK = ['metadata', 'chapters', 'cover', 'css', 'files', 'pageDirection', 'fixedLayout', 'version']

/** A title of blanks is none. */
export const withTitle = <T extends { title: string }>(chapter: T): T => (chapter.title !== '' && chapter.title.trim() === '' ? { ...chapter, title: '' } : chapter)

export function specOfNew(given: NewBook, report: (problem: Problem) => void): EpubSpec {
  if (typeof given !== 'object' || given === null) invalidArgument('writeEpub needs a book: { metadata, chapters }, or a draft of editBook')
  checkNames('a new book', given, BOOK)
  if (Array.isArray(given.chapters)) given.chapters.forEach(checkChapter)
  const book = Array.isArray(given.chapters) ? { ...given, chapters: given.chapters.map(withTitle) } : given
  checkMetadata(book.metadata)
  if (book.metadata.title.trim() === '') invalidArgument('metadata.title is empty: a book needs a title')
  if (!Array.isArray(book.chapters) || book.chapters.length === 0) invalidArgument('a book needs at least one chapter')
  if (book.version !== undefined && book.version !== '2' && book.version !== '3') invalidArgument(`version must be '2' or '3', got ${JSON.stringify(book.version)}`)
  if (book.css !== undefined && typeof book.css !== 'string') invalidArgument('css must be the text of a stylesheet')
  if (book.pageDirection !== undefined && !['ltr', 'rtl'].includes(book.pageDirection)) invalidArgument("pageDirection must be 'ltr' or 'rtl'")
  const { fixedLayout } = book
  if (fixedLayout !== undefined && !(fixedLayout?.width > 0 && fixedLayout.height > 0)) invalidArgument('fixedLayout must be { width, height }, in pixels')
  const isEpub2 = book.version === '2'
  if (book.files !== undefined && !Array.isArray(book.files)) invalidArgument('files must be a list')
  // the same picture may come with several chapters
  const isSame = (a: ResourceSpec, b: ResourceSpec) => a.href === b.href && a.bytes?.length === b.bytes?.length && a.bytes!.every((byte, i) => byte === b.bytes![i])
  const files: ResourceSpec[] = []
  for (const file of (book.files ?? []).map(checkFile)) if (!files.some((other) => isSame(file, other))) files.push(file)
  const names = new Set(files.map(({ href }) => href))
  const twice = files.find(({ href }, i) => files.findIndex((file) => file.href === href) !== i)
  if (twice) invalidArgument(`two files have the address ${twice.href}`)
  const free = (stem: string, extension: string) => {
    let name = stem + extension
    for (let i = 2; names.has(name); i++) name = `${stem}-${i}${extension}`
    names.add(name)
    return name
  }
  // beside the root, so that addresses in it are those of the book
  const css = book.css === undefined ? undefined : free('style', '.css')
  if (css) files.push({ href: css, bytes: new TextEncoder().encode(book.css), mediaType: 'text/css' })

  const hrefs = book.chapters.map((_, i) => free(`text/chapter-${i + 1}`, '.xhtml'))
  const pages = new Map<string, string>()
  const double = new Set<string>()
  const ids = book.chapters.map((chapter) => new Set(idsOf(chapter)))
  ids.forEach((own, i) => {
    for (const id of own) {
      if (pages.has(id) && pages.get(id) !== hrefs[i]) double.add(id)
      else pages.set(id, hrefs[i])
    }
  })
  const doubled = book.chapters.find(({ id }) => id !== undefined && double.has(id))
  if (doubled) invalidArgument(`two chapters have the id ${doubled.id}`)

  let above = -1
  const toc: TocEntrySpec[] = []
  const open: { depth: number; children: TocEntrySpec[] }[] = [{ depth: -1, children: toc }]
  const chapters = book.chapters.map((chapter, i): ChapterSpec => {
    const { title, depth = 0, language, dir, stylesheets = [], pageSide } = chapter
    if (!Number.isInteger(depth) || depth < 0 || depth > above + 1) invalidArgument(`depth of the chapter "${title}" is ${String(depth)}; it may be at most ${above + 1}, one more than the chapter before`)
    above = depth
    for (const sheet of stylesheets) if (!names.has(sheet)) invalidArgument(`the chapter "${title}" names the stylesheet ${sheet}, which is not one of the files`)
    if (title !== '') {
      while (open[open.length - 1].depth >= depth) open.pop()
      const children: TocEntrySpec[] = []
      open[open.length - 1].children.push({ label: title, href: hrefs[i], children })
      open.push({ depth, children })
    }
    const own = ids[i]
    const linkTo = (href: string): string | null => {
      const [path, fragment] = splitHrefAnchor(href)
      const id = pages.has(fragment) ? fragment : decodeFragment(fragment)
      if (path !== '' && names.has(path) && !hrefs.includes(path)) return href
      // blocks of another book have its addresses, and pages of the same names would be the wrong ones
      const page = own.has(id) ? hrefs[i] : path !== '' && double.has(id) ? undefined : pages.get(id)
      return page === undefined ? null : `${page}#${id}`
    }
    const place = { baseHref: hrefs[i], isEpub2, report, what: `the chapter "${title}"`, linkTo }
    return {
      title,
      href: hrefs[i],
      content: renderChapter(chapter, place, depth, true),
      ...(language && { language }),
      ...(dir && { dir }),
      cssHrefs: [...(css ? [css] : []), ...stylesheets],
      ...(pageSide && !isEpub2 && { spineProperties: [pageSide === 'center' ? 'rendition:page-spread-center' : `page-spread-${pageSide}`] }),
    }
  })
  const first = book.chapters.findIndex(({ title }) => title !== '')
  const untitled = hrefs.filter((_, i) => first !== -1 && i > first && book.chapters[i].title === '')
  const metadata = isEpub2 ? metadataOf2(newMetadata(book.metadata)) : newMetadata(book.metadata)
  if (toc.length === 0) toc.push({ label: book.metadata.title, href: hrefs[0] })
  return {
    target: isEpub2 ? 'epub2' : 'epub3+ncx',
    packagePrefix: prefixesOf(undefined, metadata),
    metadata: { ...metadata, namedMeta: [...(metadata.namedMeta ?? []), { name: SETTLED, content: 'settled' }, ...untitledMeta(untitled)], ...(book.pageDirection && { pageProgression: book.pageDirection }) },
    chapters,
    resources: files,
    toc,
    ...(book.cover && { cover: checkImage(book.cover, 'the cover') }),
    ...(fixedLayout && { fixedLayout: { width: fixedLayout.width, height: fixedLayout.height } }),
  }
}
