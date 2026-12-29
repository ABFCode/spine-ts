// The one way to a file: a new book, or a changed one.
import type { Warning } from '../../types'
import type { EpubSpec } from '../../write/model'
import { escapeText } from '../../escape'
import { mediaTypeFromHref, relativizeHref } from '../../util'
import { decodeText } from '../../container'
import { declaredAsUtf8, hasLegacyXhtmlDoctype } from '../../write/documentMetadata'
import { repairDocument } from '../../write/repair'
import { isWellFormed } from '../../write/wellFormed'
import { bookToSpec } from '../../write/fromBook'
import { imageType } from '../../write/resolveSpec'
import { writeEpub as writeSpec } from '../../write/writeEpub'
import { isSpineError } from '../../errors'
import { invalidArgument } from '../errors'
import { languageTag, SETTLED, UNTITLED } from '../metadata'
import type { Book } from '../book'
import type { Problem, ProblemCode } from '../types'
import { Assembler, sourceOf } from './assemble'
import { BookDraft, changesIn, type Changes, type Draft } from './draft'
import { changeLinks } from './links'
import { untitledMeta } from './links'
import { changedMetadata, metadataOf2, prefixesOf } from './metadata'
import { specOfNew } from './newBook'
import type { NewBook, WrittenEpub } from './newTypes'

/** The one way to a file: a new book, or a changed one. The same input gives the same bytes. */
export function writeEpub(book: NewBook | Draft): WrittenEpub {
  const problems: Problem[] = []
  const report = (problem: Problem) => {
    if (!problems.some((one) => one.code === problem.code && one.message === problem.message && one.href === problem.href)) problems.push(problem)
  }
  const onWarning = (warning: Warning) => {
    const problem = problemOf(warning)
    if (problem) report(problem)
  }
  const changes = book instanceof BookDraft ? changesIn(book) : undefined
  /** The pages of a draft that are as they were. */
  const unchanged = new Set<unknown>()
  const spec = changes ? specOfDraft(book as BookDraft, changes, report, onWarning, unchanged) : specOfNew(book as NewBook, report)
  try {
    return { bytes: writeSpec(spec, { onWarning, isKnown: ({ content }) => unchanged.has(content) }), problems }
  } catch (error) {
    // all that an app can do wrong has been looked for; what is left is said in the words of the writer
    if (isSpineError(error)) invalidArgument(error.message.replace(/^invalid epub spec: /, ''))
    throw error
  }
}

function specOfDraft(draft: BookDraft, changes: Changes, report: (problem: Problem) => void, onWarning: (warning: Warning) => void, unchanged: Set<unknown>): EpubSpec {
  draft.check()
  const { book } = draft
  const { source } = changes.inside
  const isPlain = changes.options.pages === 'plain'
  const isOther = changes.options.version !== undefined && !book.epub.version.startsWith(changes.options.version)
  const early: Warning[] = []
  const base = bookToSpec(source, { onWarning: (warning) => early.push(warning) })
  for (const { content } of base.chapters) if ('bytes' in content) unchanged.add(content)
  if (changes.options.version) base.target = changes.options.version === '2' ? 'epub2' : 'epub3+ncx'
  // the lists of the book are its own; what changes is a copy
  let spec: EpubSpec = { ...base, chapters: [...base.chapters], resources: base.resources?.map((resource) => ({ ...resource })) }
  setFiles(spec, changes)
  const assembler = new Assembler(book, changes, spec, report)
  if (isPlain || isOther) assembler.makeAllAnew(isPlain)
  spec = assembler.assemble()
  mendOthers(spec, changes)
  // what was wrong with a page that is not in the new book is no matter
  const left = new Set(spec.chapters.map(({ href }) => href))
  for (const warning of early) if (warning.code !== 'content' || !warning.path || left.has(warning.path) || !base.chapters.some(({ href }) => href === warning.path)) onWarning(warning)
  if (isPlain) spec.resources = spec.resources?.filter(({ href, mediaType }) => changes.files.has(href) || !/css|font|opentype/i.test(mediaType ?? ''))
  if (changes.options.css !== undefined) addStyle(spec, changes.options.css)
  if (changes.language) setLanguage(spec, book, changes.language)
  if (changes.cover) {
    if (changes.cover.image) setCover(spec, changes.cover.image)
    else {
      delete spec.cover
      delete spec.coverHref
    }
  }
  spec.metadata = changedMetadata(base.metadata, source.metadata, book.metadata, draft.metadata, base.packagePrefix)
  // how long the recordings of the book are, together
  if (assembler.readAloud !== undefined) spec.metadata.properties = { ...spec.metadata.properties, 'media:duration': assembler.readAloud ?? [] }
  spec.packagePrefix = prefixesOf(base.packagePrefix, spec.metadata)
  if (spec.metadata.title.trim() === '') spec.metadata.title = base.metadata.title
  if (changes.isRearranged) spec.metadata.namedMeta = [...(spec.metadata.namedMeta ?? []).filter(({ name }) => name !== SETTLED && name !== UNTITLED), { name: SETTLED, content: 'settled' }, ...untitledMeta(assembler.untitled)]
  if (changes.language?.dir) spec.metadata.pageProgression = changes.language.dir
  if (spec.target === 'epub2') spec.metadata = metadataOf2(spec.metadata)
  return spec
}

/** Pages of the book may show the old one: it takes that place, or if it is a picture of another type, they are told of the new one. */
function setCover(spec: EpubSpec, image: { bytes: Uint8Array; mediaType?: string }): void {
  spec.cover = image
  const { coverHref } = spec
  const type = image.mediaType ?? imageType(image.bytes)
  if (!coverHref || !type || mediaTypeFromHref(coverHref) === type) return
  const taken = new Set([...spec.chapters, ...(spec.resources ?? [])].map(({ href }) => href))
  const extension = type === 'image/svg+xml' ? 'svg' : type === 'image/jpeg' ? 'jpg' : type.replace(/^image\//, '')
  let href = coverHref.replace(/\.[^./]*$|$/, `.${extension}`)
  for (let i = 2; taken.has(href); i++) href = coverHref.replace(/\.[^./]*$|$/, `-${i}.${extension}`)
  spec.coverHref = href
  spec.resources = spec.resources?.filter((resource) => resource.href !== coverHref)
  spec.chapters = spec.chapters.map((chapter) => {
    const source = sourceOf(chapter)
    if (source === undefined || !chapter.href) return chapter
    const changed = changeLinks(source, chapter.href, (link) => (link === coverHref ? href : undefined))
    return changed === source ? chapter : { ...chapter, content: { xhtml: declaredAsUtf8(changed) } }
  })
}

/** Pages outside the reading order that are no XML: readers refuse them, as those in it, which are put right already. */
function mendOthers(spec: EpubSpec, { inside }: Changes): void {
  const others = new Set(inside.documents.filter(({ isInReadingOrder }) => !isInReadingOrder).map(({ href }) => href))
  const isEpub2 = spec.target === 'epub2'
  spec.resources = spec.resources?.map((resource) => {
    if (!others.has(resource.href) || !resource.bytes) return resource
    const source = decodeText(resource.bytes)
    if (isWellFormed(source, isEpub2 && hasLegacyXhtmlDoctype(source))) return resource
    const mended = repairDocument(source, resource.href, isEpub2)
    return mended === undefined ? resource : { ...resource, bytes: new TextEncoder().encode(declaredAsUtf8(mended)) }
  })
}

/** One more stylesheet for every page. */
function addStyle(spec: EpubSpec, css: string): void {
  const taken = new Set([...spec.chapters, ...(spec.resources ?? [])].map(({ href }) => href))
  let href = 'style.css'
  for (let i = 2; taken.has(href); i++) href = `style-${i}.css`
  spec.resources = [...(spec.resources ?? []), { href, bytes: new TextEncoder().encode(css), mediaType: 'text/css' }]
  spec.chapters = spec.chapters.map((chapter) => {
    const source = sourceOf(chapter)
    if (source === undefined || !/<html[\s>]/i.test(source)) return { ...chapter, cssHrefs: [...(chapter.cssHrefs ?? []), href] }
    const link = `<link rel="stylesheet" type="text/css" href="${relativizeHref(href, chapter.href!)}"/>\n`
    const changed = /<\/head\s*>/i.test(source) ? source.replace(/(?=<\/head\s*>)/i, () => link) : source.replace(/(?=<body[\s>])/i, () => `<head><title>${escapeText(chapter.title)}</title>${link}</head>`)
    return { ...chapter, content: { xhtml: declaredAsUtf8(changed) } }
  })
}

function setFiles(spec: EpubSpec, { files }: Changes): void {
  if (files.size === 0) return
  const resources = spec.resources ?? []
  for (const [href, file] of files) {
    const at = resources.findIndex((resource) => resource.href === href)
    if (at === -1) resources.push({ ...file })
    else resources[at] = { ...resources[at], bytes: file.bytes, mediaType: file.mediaType }
  }
  spec.resources = resources
}

/** Pages and elements that say the old language say the new one. */
function setLanguage(spec: EpubSpec, book: Book, { language, dir }: { language: string; dir?: 'ltr' | 'rtl' }): void {
  const old = book.metadata.language
  // of a book that does not say its language only the pages as a whole have the old one
  const isOld = (value: string, tag = '') => (old === '' ? /^<(?:html|body)\b/i.test(tag) || tag === '' : languageTag(value).toLowerCase() === old.toLowerCase())
  const change = (source: string): string => {
    const pattern = /(\s(?:xml:)?lang=)(["'])([^"']*)\2/g
    let changed = source.replace(/<[a-z][^<>]*>/gi, (tag) => (tag.includes('lang=') ? tag.replace(pattern, (all, name: string, quote: string, value: string) => (isOld(value, tag) ? `${name}${quote}${language}${quote}` : all)) : tag))
    if (dir) {
      changed = changed.replace(/<html\b[^<>]*>/i, (tag) => {
        const without = tag.replace(/\sdir=(?:"[^"]*"|'[^']*')/i, '')
        return `${without.slice(0, 5)} dir="${dir}"${without.slice(5)}`
      })
    }
    return changed
  }
  spec.chapters = spec.chapters.map((chapter) => {
    const { content } = chapter
    const text = Array.isArray(content) || 'text' in content ? undefined : 'xhtml' in content ? content.xhtml : /html|undefined/i.test(String(chapter.mediaType)) ? new TextDecoder().decode(content.bytes) : undefined
    if (text === undefined) return chapter
    const changed = change(text)
    const isOwn = chapter.language !== undefined && isOld(chapter.language)
    return changed === text && !isOwn ? chapter : { ...chapter, ...(changed !== text && { content: { xhtml: changed } }), ...(isOwn && { language }), ...(dir && { dir }) }
  })
}

/** What the writer says in words, as a problem. */
function problemOf({ code, message, path }: Warning): Problem | undefined {
  const [kind, severity] = kindOf(code, message)
  return kind === '' ? undefined : { code: kind, severity, message: inOurWords(message), ...(path && { href: path }) }
}

/** The writer names its own fields, which no app has seen. */
const inOurWords = (message: string): string =>
  message.includes("(documents: 'rebuild')") ? message.replace(": keep the target of the source, or rebuild them (documents: 'rebuild')", "; editBook(book, { pages: 'plain' }) makes them anew").replace('EPUB2', 'EPUB 2').replace('EPUB3', 'EPUB 3') : !message.startsWith('EPUB2 has no place for') ? message : message.replace('EPUB2', 'EPUB 2').replace('titles.type', 'a subtitle, which is a second title now').replace(/metadata\.(\w+)/g, '$1').replace('spineProperties', 'pageSide').replace(/; left out$/, '')

function kindOf(code: string, message: string): [ProblemCode, Problem['severity']] {
  if (/cover replaces|has no effect|have no effect|names? of its own|is not in the contents list|no page uses this stylesheet|title_defaulted/.test(message)) return ['', 'info'] // of the writer's own fields
  if (/is damaged, over the size limit/.test(message)) return [code === 'content' ? 'text_lost' : 'file_lost', 'lost']
  if (/put right|rebuilt/.test(message)) return ['markup', 'repaired']
  if (/drops what blocks cannot hold/.test(message)) return ['cannot_show', 'lost']
  if (/not among the files|not in the archive/.test(message)) return ['file_lost', 'lost']
  if (code === 'toc') return ['contents', 'info']
  if (code === 'metadata') return ['metadata', 'info']
  if (code === 'resource') return ['file_lost', /was not preserved/.test(message) ? 'info' : 'repaired']
  return [code === 'content' ? 'markup' : 'package', 'info']
}

export { editBook } from './draft'
export { takeChapters } from './take'
export type { AddedChapter, Draft, EditOptions, Where } from './draft'
export type { DraftMetadata } from './metadata'
export type { Content, NewBook, NewChapter, NewFile, NewImage, NewMetadata, WrittenEpub } from './newTypes'
export type { NewBlock } from '../xhtml'
