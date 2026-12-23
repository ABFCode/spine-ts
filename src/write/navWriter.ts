// TOC / landmarks / page-list -> EPUB3 nav document, and -> EPUB2 NCX.
// Both live at the archive root, so entry hrefs are archive paths, escaped.
import { encodeHref, escapeText, escapeAttr } from './escape'
import type { ResolvedSpec, ResolvedChapter, TocEntrySpec } from './model'

export interface NavEntry {
  label: string
  href: string
  epubType?: string
  children: NavEntry[]
}

function fromSpecEntries(entries: TocEntrySpec[]): NavEntry[] {
  return entries.map((e) => ({
    label: e.label,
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
      out.push({ label: ch.title, href: ch.href, children })
    } else {
      out.push(...children) // hoist children of hidden entries
    }
  }
  return out
}

/** The TOC tree: explicit spec.toc wins, else derived from the chapter tree. */
export function buildTocEntries(spec: ResolvedSpec): NavEntry[] {
  return spec.toc ? fromSpecEntries(spec.toc) : fromChapters(spec.chapterTree)
}

function olOf(entries: NavEntry[], pad: string, nl: string, isLandmarks: boolean): string {
  if (entries.length === 0) return ''
  const lis = entries
    .map((e) => {
      const children = olOf(e.children, pad + '  ', nl, isLandmarks)
      // the landmarks nav REQUIRES epub:type on each anchor (epubcheck RSC-005)
      const type = isLandmarks ? ` epub:type="${escapeAttr(e.epubType ?? 'bodymatter')}"` : ''
      return `${pad}<li><a${type} href="${escapeAttr(encodeHref(e.href))}">${escapeText(e.label)}</a>${children ? nl + children + nl + pad : ''}</li>`
    })
    .join(nl)
  return `${pad.slice(2)}<ol>${nl}${lis}${nl}${pad.slice(2)}</ol>`
}

function navSection(type: string, heading: string, entries: NavEntry[], nl: string): string {
  if (entries.length === 0) return ''
  return (
    `<nav epub:type="${type}"${type === 'toc' ? ' id="toc"' : ''}>${nl}` +
    `<h1>${escapeText(heading)}</h1>${nl}` +
    olOf(entries, '  ', nl, type === 'landmarks') +
    `${nl}</nav>`
  )
}

export function buildNavDoc(spec: ResolvedSpec, toc: NavEntry[]): string {
  const nl = spec.prettyPrint ? '\n' : ''
  const landmarks = fromSpecEntries(spec.landmarks)
  const pageList = fromSpecEntries(spec.pageList)
  const sections = [
    navSection('toc', 'Contents', toc, nl),
    navSection('landmarks', 'Landmarks', landmarks, nl),
    navSection('page-list', 'Pages', pageList, nl),
  ]
    .filter(Boolean)
    .join(nl)
  return (
    `<?xml version="1.0" encoding="UTF-8"?>${nl}` +
    `<!DOCTYPE html>${nl}` +
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="${escapeAttr(spec.metadata.language)}" xml:lang="${escapeAttr(spec.metadata.language)}">${nl}` +
    `<head>${nl}<title>${escapeText(spec.metadata.title)}</title>${nl}</head>${nl}` +
    `<body>${nl}${sections}${nl}</body>${nl}` +
    `</html>${nl}`
  )
}

export function buildNcx(spec: ResolvedSpec, toc: NavEntry[]): string {
  const nl = spec.prettyPrint ? '\n' : ''
  let counter = 0
  const points = (entries: NavEntry[], pad: string): string =>
    entries
      .map((e) => {
        const id = ++counter // capture BEFORE recursing into children
        const children = points(e.children, pad + '  ')
        return (
          `${pad}<navPoint id="np${id}">${nl}` +
          `${pad}  <navLabel><text>${escapeText(e.label)}</text></navLabel>${nl}` +
          `${pad}  <content src="${escapeAttr(encodeHref(e.href))}"/>` +
          (children ? nl + children : '') +
          `${nl}${pad}</navPoint>`
        )
      })
      .join(nl)
  return (
    `<?xml version="1.0" encoding="UTF-8"?>${nl}` +
    `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">${nl}` +
    `<head>${nl}` +
    `<meta name="dtb:uid" content="${escapeAttr(spec.identifier.value)}"/>${nl}` +
    `<meta name="dtb:depth" content="1"/>${nl}` +
    `<meta name="dtb:totalPageCount" content="0"/>${nl}` +
    `<meta name="dtb:maxPageNumber" content="0"/>${nl}` +
    `</head>${nl}` +
    `<docTitle><text>${escapeText(spec.metadata.title)}</text></docTitle>${nl}` +
    `<navMap>${nl}${points(toc, '')}${nl}</navMap>${nl}` +
    `</ncx>${nl}`
  )
}
