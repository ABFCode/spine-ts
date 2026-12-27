// TOC path resolution, NCX (EPUB2) + nav (EPUB3) parsing, TOC id
// assignment, href resolution, and flattenToc.
import { resolveSubset } from './doctype'
import { escapeWords, mayBeWords } from './strayTags'
import { walkHtml } from './tokenizer'
import { parseXmlLenient, childByLocal, childrenByLocal, elementsByLocal, textOf, type XElement } from './minidom'
import { posixDir, resolvePath, stableId, epubTypeNames, epubTypeOf } from './util'
import { collapseWhitespace } from './xhtml'
import type { FlatTocItem, ManifestItem, TocItem, WarningCode } from './types'
import type { Archive } from './container'

export interface NavData {
  toc: TocItem[]
  landmarks: TocItem[]
  pageList: TocItem[]
}

/** The EPUB3 contents document, which counts where a book has both kinds. */
export function resolveNavPath(manifest: Map<string, ManifestItem>): string {
  return [...manifest.values()].find((item) => item.properties.includes('nav'))?.href ?? ''
}

/** The EPUB2 one (NCX). */
export function resolveNcxPath(manifest: Map<string, ManifestItem>, spineToc: string): string {
  const named = manifest.get(spineToc)
  if (named) return named.href
  for (const item of manifest.values()) {
    if (
      item.mediaType.toLowerCase() === 'application/x-dtbncx+xml' ||
      item.href.toLowerCase().endsWith('.ncx')
    ) {
      return item.href
    }
  }
  return ''
}

export const isNcx = (path: string, text: string): boolean => path.toLowerCase().endsWith('.ncx') || /<ncx/i.test(text)

/** Parse the TOC document (NCX or EPUB3 nav). */
export function parseToc(
  archive: Archive,
  tocPath: string,
  warn?: (code: WarningCode, message: string, path: string) => void,
): NavData {
  const data = archive.text(tocPath)
  if (data === undefined) throw new Error('toc not found in archive: ' + tocPath)
  if (isNcx(tocPath, data)) {
    const { toc, pageList } = parseNcx(data, (m) => warn?.('toc', m, tocPath))
    for (const items of [toc, pageList]) {
      assignTocIds(items, [])
      resolveTocHrefs(items, tocPath)
    }
    return { toc, landmarks: [], pageList }
  }
  const nav = parseNav(data)
  assignTocIds(nav.toc, [])
  assignTocIds(nav.landmarks, [])
  assignTocIds(nav.pageList, [])
  resolveTocHrefs(nav.toc, tocPath)
  resolveTocHrefs(nav.landmarks, tocPath)
  resolveTocHrefs(nav.pageList, tocPath)
  return nav
}

function parseNcx(xmlText: string, warn?: (message: string) => void): Pick<NavData, 'toc' | 'pageList'> {
  const { root, errors } = parseXmlLenient(xmlText)
  if (!root) throw new Error(`malformed NCX: ${errors[0] ?? 'no root'}`) // becomes a warning
  if (errors.length > 0) warn?.(`malformed NCX recovered: ${errors[0]}`)
  const convert = (points: XElement[], depth = 1): TocItem[] =>
    points
      .map((p) => {
        const labelEl = childByLocal(p, 'navLabel')
        const textEl = labelEl ? childByLocal(labelEl, 'text') : undefined
        const label = collapseWhitespace(textEl ? textOf(textEl) : '')
        const contentEl = childByLocal(p, 'content')
        const src = (contentEl?.attrs['src'] ?? '').trim()
        return {
          id: (p.attrs['id'] ?? '').trim(),
          label,
          href: src,
          children: depth < MAX_TOC_DEPTH ? convert(childrenByLocal(p, 'navPoint'), depth + 1) : [],
        }
      })
      // recovery can leave husk entries with nothing in them
      .filter((item) => item.label !== '' || item.href !== '' || item.children.length > 0)
  const list = (name: string, entry: string) => {
    const el = elementsByLocal(root, name)[0]
    return el ? convert(childrenByLocal(el, entry)) : []
  }
  return { toc: list('navMap', 'navPoint'), pageList: list('pageList', 'pageTarget') }
}

/** Real lists have a handful of levels; what recurses over them has its limits. */
export const MAX_TOC_DEPTH = 100

type NavKind = 'unknown' | 'toc' | 'landmarks' | 'pageList'

function navTypeFromAttrs(attrs: Record<string, string>, typeNames: readonly string[]): NavKind {
  const epubType = epubTypeOf(attrs, typeNames)
  if (epubType) {
    for (const part of epubType.toLowerCase().split(/\s+/)) {
      if (part === 'toc') return 'toc'
      if (part === 'landmarks') return 'landmarks'
      if (part === 'page-list') return 'pageList'
    }
  }
  if (attrs['role'] && attrs['role'].toLowerCase() === 'doc-toc') return 'toc'
  return 'unknown'
}

function parseNav(htmlText: string): NavData {
  const source = resolveSubset(htmlText)
  // a `<` in what is no element, such as a comment, can hide words from the reader
  let doubtful = /<[?!][^<>]*</.test(source)
  const nav = readNav(source, (tag, attrs) => (doubtful ||= mayBeWords(tag, attrs)))
  const escaped = doubtful ? escapeWords(source) : source
  return escaped === source ? nav : readNav(escaped)
}

/** EPUB3 nav parsing: a state machine over tokenizer events. */
function readNav(source: string, onTag?: (tag: string, attrs: Record<string, string>) => void): NavData {
  const toc: TocItem[] = []
  const landmarks: TocItem[] = []
  const pageList: TocItem[] = []
  let stack: TocItem[][] = []
  let curItem: TocItem | null = null
  let inNav = false
  let navType: NavKind = 'unknown'
  let inLink = false
  let linkBuf = ''
  /** Stands in for the text of a link that has none, such as a picture. */
  let linkTitle = ''
  // Text of an <li> outside any link: the label of a heading such as
  // `<li><span>Part One</span><ol>…`.
  let headingBuf = ''
  const labelHeading = () => {
    if (curItem && !curItem.href && !curItem.label) {
      curItem.label = collapseWhitespace(headingBuf)
    }
  }

  const root = (): TocItem[] =>
    navType === 'landmarks' ? landmarks : navType === 'pageList' ? pageList : toc

  let typeNames = ['epub:type']
  const onStart = (tag: string, attrs: Record<string, string>) => {
    onTag?.(tag, attrs)
    if (tag === 'html') typeNames = epubTypeNames(attrs)
    if (tag === 'nav') {
      navType = navTypeFromAttrs(attrs, typeNames)
      if (navType !== 'unknown') {
        inNav = true
        stack = [root()]
      }
      return
    }
    if (!inNav) return
    switch (tag) {
      case 'ol':
      case 'ul':
        labelHeading()
        // deeper than any contents list: stay on this level
        if (curItem && stack.length < MAX_TOC_DEPTH) stack.push(curItem.children)
        else if (stack.length >= 1) stack.push(stack[stack.length - 1])
        break
      case 'li': {
        const list = stack[stack.length - 1]
        const item: TocItem = { id: '', label: '', href: '', children: [] }
        list.push(item)
        curItem = item
        headingBuf = ''
        break
      }
      case 'br':
        linkBuf += ' '
        headingBuf += ' '
        break
      case 'a':
        if (curItem) {
          curItem.href = (attrs['href'] ?? '').trim()
          const epubType = epubTypeOf(attrs, typeNames)
          if (epubType) curItem.epubType = epubType
          inLink = true
          linkBuf = ''
          linkTitle = attrs['title'] ?? ''
        }
        break
      case 'img':
        linkTitle = attrs['alt'] || attrs['title'] || linkTitle
        break
    }
  }

  const onEnd = (tag: string) => {
    if (tag === 'nav' && inNav) {
      inNav = false
      curItem = null
      navType = 'unknown'
      stack = []
      return
    }
    if (!inNav) return
    switch (tag) {
      case 'ol':
      case 'ul':
        if (stack.length > 1) stack.pop()
        break
      case 'li':
        labelHeading()
        curItem = null
        break
      case 'a':
        if (inLink && curItem) {
          curItem.label = collapseWhitespace(linkBuf) || collapseWhitespace(linkTitle)
          inLink = false
          linkBuf = ''
        }
        break
    }
  }

  const onText = (t: string) => {
    if (inLink) linkBuf += t
    else headingBuf += t
  }

  walkHtml(source, { onStart, onEnd, onText })
  return { toc, landmarks, pageList }
}

function pathToStrings(path: number[]): string[] {
  // String(v), not letters mod 26: siblings 0 and 26 with identical
  // href+label (e.g. repeated '* * *' separator entries) must not collide.
  return path.map((v) => String(v))
}

export function assignTocIds(items: TocItem[], path: number[]): void {
  items.forEach((item, i) => {
    const idxPath = [...path, i]
    if (!item.id) item.id = stableId(...pathToStrings(idxPath), item.href, item.label)
    if (item.children.length > 0) assignTocIds(item.children, idxPath)
  })
}

export function resolveTocHrefs(items: TocItem[], tocPath: string): void {
  const base = posixDir(tocPath)
  for (const item of items) {
    if (item.href) {
      item.href = item.href.startsWith('#') ? tocPath + item.href : resolvePath(base, item.href)
    }
    if (item.children.length > 0) resolveTocHrefs(item.children, tocPath)
  }
}

/** The entries of a contents list in order, each with its depth and the index of
 *  its parent (-1 at the top level). */
export function flattenToc(items: TocItem[]): FlatTocItem[] {
  const out: FlatTocItem[] = []
  const walk = (list: TocItem[], depth: number, parent: number) => {
    for (const item of list) {
      const idx = out.length
      out.push({
        id: item.id,
        label: item.label,
        href: item.href,
        depth,
        parent,
      })
      if (item.children.length > 0) walk(item.children, depth + 1, idx)
    }
  }
  walk(items, 0, -1)
  return out
}
