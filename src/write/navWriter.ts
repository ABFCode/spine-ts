// TOC / landmarks / page-list -> EPUB3 nav document, and -> EPUB2 NCX.
// Entry hrefs are archive paths: the NCX lives at the root and uses them as
// they are, the nav document relativizes them against its own path.
import { encodeHref, escapeText, escapeAttr } from './escape'
import { relativizeHref } from './xhtmlWriter'
import { titleFromFilename } from '../chapters'
import type { ResolvedSpec, ResolvedChapter, TocEntrySpec } from './model'

export interface NavEntry {
  label: string
  href: string
  epubType?: string
  children: NavEntry[]
}

/** Something to click on. */
const labelOf = (label: string, href: string): string => (label.trim() === '' ? titleFromFilename(href) || 'Untitled' : label)

function fromSpecEntries(entries: TocEntrySpec[]): NavEntry[] {
  return entries.map((e) => ({
    label: labelOf(e.label, e.href),
    href: e.href,
    epubType: e.epubType,
    children: fromSpecEntries(e.children ?? []),
  }))
}

function fromChapters(chapters: ResolvedChapter[]): NavEntry[] {
  const out: NavEntry[] = []
  for (const ch of chapters) {
    const children = fromChapters(ch.tocChildren)
    if (ch.inToc) {
      out.push({ label: labelOf(ch.title, ch.href), href: ch.href, children })
    } else {
      for (const child of children) out.push(child) // hoist children of hidden entries
    }
  }
  return out
}

/** The TOC tree: explicit spec.toc wins, else derived from the chapter tree. */
export function buildTocEntries(spec: ResolvedSpec): NavEntry[] {
  const toc = spec.toc ? fromSpecEntries(spec.toc) : fromChapters(spec.chapterTree)
  if (toc.length > 0) return toc
  // A book must have one. All chapters when the listed ones are gone; just the
  // start when they were all left out on purpose.
  spec.warn('toc', 'the contents list has no entry left, which EPUB does not allow; made one from the chapters')
  const chapters = spec.toc && spec.toc.length === 0 ? spec.chapters : spec.chapters.slice(0, 1)
  return chapters.map((ch) => ({ label: labelOf(ch.title, ch.href), href: ch.href, children: [] }))
}

const depthOf = (entries: NavEntry[]): number => entries.reduce((max, e) => Math.max(max, 1 + depthOf(e.children)), 0)

function olOf(entries: NavEntry[], pad: string, nl: string, isLandmarks: boolean, navHref: string): string {
  if (entries.length === 0) return ''
  const lis = entries
    .map((e) => {
      const children = olOf(e.children, nl && pad + '  ', nl, isLandmarks, navHref)
      // the landmarks nav REQUIRES epub:type on each anchor (epubcheck RSC-005)
      const type = isLandmarks ? ` epub:type="${escapeAttr(e.epubType ?? 'bodymatter')}"` : ''
      const label = e.href
        ? `<a${type} href="${escapeAttr(encodeHref(relativizeHref(e.href, navHref)))}">${escapeText(e.label)}</a>`
        : `<span>${escapeText(e.label)}</span>`
      return `${pad}<li>${label}${children ? nl + children + nl + pad : ''}</li>`
    })
    .join(nl)
  return `${pad.slice(2)}<ol>${nl}${lis}${nl}${pad.slice(2)}</ol>`
}

/** Only the contents list is there to be seen: the others are for programs. */
function navSection(type: string, heading: string, entries: NavEntry[], nl: string, navHref: string): string {
  if (entries.length === 0) return ''
  return (
    `<nav epub:type="${type}"${type === 'toc' ? ' id="toc"' : ' hidden=""'}>${nl}` +
    `<h1>${escapeText(heading)}</h1>${nl}` +
    olOf(entries, nl && '  ', nl, type === 'landmarks', navHref) +
    `${nl}</nav>`
  )
}

const IBOOKS = 'ibooks: http://vocabulary.itunes.apple.com/rdf/ibooks/vocabulary-extensions-1.0/'

/** The declarations that vendor landmark types such as `ibooks:reader-start-page` need. */
function landmarkPrefixes(spec: ResolvedSpec): Map<string, string> {
  const known = new Map<string, string>()
  const words = `${IBOOKS} ${spec.packagePrefix ?? ''}`.split(/\s+/)
  words.forEach((word, i) => {
    if (word.endsWith(':') && words[i + 1]) known.set(word.slice(0, -1), `${word} ${words[i + 1]}`)
  })
  return known
}

export function buildNavDoc(spec: ResolvedSpec, toc: NavEntry[]): string {
  const nl = spec.prettyPrint ? '\n' : ''
  const known = landmarkPrefixes(spec)
  const used = new Set<string>()
  // a type whose prefix nobody declared is an error in every reader
  const landmarks = fromSpecEntries(spec.landmarks).filter(({ epubType = '' }) => {
    const prefixes = epubType.split(/\s+/).filter((type) => type.includes(':')).map((type) => type.slice(0, type.indexOf(':')))
    if (!prefixes.every((prefix) => known.has(prefix))) {
      spec.warn('toc', `landmark type "${epubType}" has a prefix the package does not declare; dropped`)
      return false
    }
    for (const prefix of prefixes) used.add(known.get(prefix)!)
    return true
  })
  // each type and place once: an entry without a type counts as `bodymatter`
  const places = new Set<string>()
  const distinct = landmarks.filter(({ epubType = 'bodymatter', href }) => {
    const place = `${epubType} ${href}`
    return !places.has(place) && places.add(place)
  })
  const prefix = used.size > 0 ? ` epub:prefix="${escapeAttr([...used].join(' '))}"` : ''
  const pageList = fromSpecEntries(spec.pageList)
  const sections = [
    navSection('toc', 'Contents', toc, nl, spec.navHref),
    navSection('landmarks', 'Landmarks', distinct, nl, spec.navHref),
    navSection('page-list', 'Pages', pageList, nl, spec.navHref),
  ]
    .filter(Boolean)
    .join(nl)
  return (
    `<?xml version="1.0" encoding="UTF-8"?>${nl}` +
    `<!DOCTYPE html>${nl}` +
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"${prefix} lang="${escapeAttr(spec.metadata.language)}" xml:lang="${escapeAttr(spec.metadata.language)}">${nl}` +
    `<head>${nl}<title>${escapeText(spec.metadata.title)}</title>${nl}</head>${nl}` +
    `<body>${nl}${sections}${nl}</body>${nl}` +
    `</html>${nl}`
  )
}

export function buildNcx(spec: ResolvedSpec, toc: NavEntry[]): string {
  const nl = spec.prettyPrint ? '\n' : ''
  let counter = 0
  const local = (href: string) => escapeAttr(encodeHref(relativizeHref(href, spec.ncxHref)))
  // an NCX entry must have a target: a heading borrows its first child's
  const target = (e: NavEntry): string => e.href || (e.children.length > 0 ? target(e.children[0]) : '')
  const points = (entries: NavEntry[], pad: string): string =>
    entries
      .map((e) => {
        const id = ++counter // capture BEFORE recursing into children
        const inner = nl && pad + '  '
        const children = points(e.children, inner)
        return (
          `${pad}<navPoint id="np${id}">${nl}` +
          `${inner}<navLabel><text>${escapeText(e.label)}</text></navLabel>${nl}` +
          `${inner}<content src="${local(target(e))}"/>` +
          (children ? nl + children : '') +
          `${nl}${pad}</navPoint>`
        )
      })
      .join(nl)
  const pages = fromSpecEntries(spec.pageList)
  // `value` is a number, and unique: a repeated page number goes without
  const seen = new Set<number>()
  const numbers = pages.map((p) => {
    const n = /^\d{1,9}$/.test(p.label) ? Number(p.label) : 0
    return seen.has(n) ? 0 : (seen.add(n), n)
  })
  const pageTargets = pages.map((p, i) => {
    const type = numbers[i] > 0 ? 'normal' : /^[ivxlcdm]+$/i.test(p.label) ? 'front' : 'special'
    return (
      `<pageTarget id="page${i + 1}" type="${type}"${numbers[i] > 0 ? ` value="${numbers[i]}"` : ''}>` +
      `<navLabel><text>${escapeText(p.label)}</text></navLabel><content src="${local(p.href)}"/></pageTarget>`
    )
  })
  return (
    `<?xml version="1.0" encoding="UTF-8"?>${nl}` +
    `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">${nl}` +
    `<head>${nl}` +
    `<meta name="dtb:uid" content="${escapeAttr(spec.identifier.value)}"/>${nl}` +
    `<meta name="dtb:depth" content="${depthOf(toc)}"/>${nl}` +
    `<meta name="dtb:totalPageCount" content="${pages.length}"/>${nl}` +
    `<meta name="dtb:maxPageNumber" content="${numbers.reduce((max, n) => Math.max(max, n), 0)}"/>${nl}` +
    `</head>${nl}` +
    `<docTitle><text>${escapeText(spec.metadata.title)}</text></docTitle>${nl}` +
    `<navMap>${nl}${points(toc, '')}${nl}</navMap>${nl}` +
    (pages.length > 0
      ? `<pageList>${nl}<navLabel><text>Pages</text></navLabel>${nl}${pageTargets.join(nl)}${nl}</pageList>${nl}`
      : '') +
    `</ncx>${nl}`
  )
}
