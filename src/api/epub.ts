// The layer below the book: its files, its lists, and its package as they stand there.
import { invalidArgument } from './errors'
import type { Book as Package } from '../book'
import { elementsByLocal, parseXmlLenient, textOf, type XElement } from '../minidom'
import type { PageInfo, TocItem } from '../types'
import { isExternalHref, mediaTypeFromHref } from '../util'
import type { Place, Span } from './place'
import { frozen } from './spans'
import type { TextBlock } from './types'

export interface EpubFile {
  readonly href: string
  readonly mediaType: string
  readonly id?: string | undefined
  readonly properties: readonly string[]
  readonly isRemote: boolean
  readonly fallbackHref?: string | undefined
  readonly mediaOverlayHref?: string | undefined
}

export interface EpubDocument extends EpubFile, Span {
  readonly isInReadingOrder: boolean
  /** Not `linear="no"`. */
  readonly isLinear: boolean
  readonly language?: string | undefined
  readonly dir?: 'ltr' | 'rtl' | 'auto' | undefined
}

export interface TocEntry {
  readonly label: string
  readonly href: string
  readonly epubType?: string | undefined
  readonly children: readonly TocEntry[]
}

export interface MetadataElement {
  readonly name: string
  readonly value: string
  readonly attributes: Readonly<Record<string, string>>
  readonly refinements: readonly MetadataElement[]
}

export interface EpubPackage {
  readonly version: string
  /** Of the package file, such as `OEBPS/content.opf`. */
  readonly path: string
  /** The files with text: first those of the reading order, then the others. `book.blocks(document)`. */
  readonly documents: readonly EpubDocument[]
  readonly files: readonly EpubFile[]
  readonly toc: readonly TocEntry[]
  readonly landmarks: readonly TocEntry[]
  readonly printedPages: readonly TocEntry[]
  /** Every element of the package metadata, in order, as it stands there. */
  readonly metadataElements: readonly MetadataElement[]
  documentAt(place: Place): EpubDocument
  /** The source of a file, decoded. */
  source(href: string): string | undefined
  /** The source inside the element of a block, such as `A <span class="sc">Storm</span>`; if no element is this block alone, what Spine writes for it. */
  innerHtml(block: TextBlock): string
}

/** What the layer asks of the book. */
export interface Documents {
  /** Those with text, in the order of the places, and where each stands. */
  list(): readonly ({ href: string; isInReadingOrder: boolean } & Span)[]
  /** Reads the file. */
  infoOf(document: number): PageInfo
  indexAt(place: Place): number
  innerHtml(block: TextBlock): string
}

export class PackageReader implements EpubPackage {
  readonly version: string
  readonly path: string
  private documentList: readonly EpubDocument[] | undefined
  private fileList: readonly EpubFile[] | undefined
  private elements: readonly MetadataElement[] | undefined

  constructor(private readonly epub: Package, private readonly texts: Documents) {
    this.version = epub.packageVersion
    this.path = epub.rootfilePath
  }

  get documents(): readonly EpubDocument[] {
    if (!this.documentList) {
      const files = new Map(this.files.map((file) => [file.href, file]))
      this.documentList = this.texts.list().map(({ href, isInReadingOrder, start, end }, i): EpubDocument => {
        let info: PageInfo | undefined
        const infoOf = () => (info ??= this.texts.infoOf(i))
        return Object.freeze({
          ...(files.get(href) ?? { href, mediaType: mediaTypeFromHref(href), properties: [], isRemote: false }),
          start,
          end,
          isInReadingOrder,
          isLinear: isInReadingOrder && this.epub.spine[i].linear,
          get language() {
            return infoOf().language
          },
          get dir() {
            return infoOf().dir
          },
        })
      })
      Object.freeze(this.documentList)
    }
    return this.documentList
  }

  get files(): readonly EpubFile[] {
    const hrefOf = (id: string | undefined) => (id ? this.epub.manifest.get(id)?.href || undefined : undefined)
    this.fileList ??= frozen([...this.epub.manifest].filter(([, { href }]) => href).map(([id, item]): EpubFile => {
      const [fallbackHref, mediaOverlayHref] = [hrefOf(item.fallbackId), hrefOf(item.mediaOverlayId)]
      return { href: item.href, mediaType: item.mediaType || mediaTypeFromHref(item.href), id, properties: item.properties, isRemote: isExternalHref(item.href), ...(fallbackHref && { fallbackHref }), ...(mediaOverlayHref && { mediaOverlayHref }) }
    }))
    return this.fileList
  }

  get toc(): readonly TocEntry[] {
    return entriesOf(this.epub.toc)
  }

  get landmarks(): readonly TocEntry[] {
    return entriesOf(this.epub.landmarks)
  }

  get printedPages(): readonly TocEntry[] {
    return entriesOf(this.epub.pageList)
  }

  get metadataElements(): readonly MetadataElement[] {
    this.elements ??= readElements(this.path ? this.epub.openTextResource(this.path) : undefined)
    return this.elements
  }

  documentAt(place: Place): EpubDocument {
    return this.documents[Math.min(this.documents.length - 1, this.texts.indexAt(place))]
  }

  source(href: string): string | undefined {
    if (typeof href !== 'string') invalidArgument('source needs an address')
    return this.epub.openTextResource(href)
  }

  innerHtml(block: TextBlock): string {
    return this.texts.innerHtml(block)
  }
}

const entriesOf = (items: readonly TocItem[]): TocEntry[] => items.map(({ label, href, epubType, children }) => ({ label, href, ...(epubType && { epubType }), children: entriesOf(children) }))

function readElements(source: string | undefined): MetadataElement[] {
  const root = source === undefined ? null : parseXmlLenient(source).root
  const metadata = root && elementsByLocal(root, 'metadata')[0]
  if (!metadata) return []
  const all = metadata.children.flatMap((element) => (element.local === 'dc-metadata' || element.local === 'x-metadata' ? element.children : [element]))
  type Open = MetadataElement & { refinements: MetadataElement[] }
  const made = new Map<XElement, Open>(all.map((element) => [element, { name: element.name, value: textOf(element).trim(), attributes: { ...element.attrs }, refinements: [] }]))
  const byId = new Map(all.flatMap((element) => (element.attrs['id'] ? [[element.attrs['id'], element] as const] : [])))
  return all.flatMap((element) => {
    const target = byId.get((element.attrs['refines'] ?? '').replace(/^#/, ''))
    // one that is about itself, or about what is about it, stays where it is
    if (!target || isAbout(target, element, byId)) return [made.get(element)!]
    made.get(target)!.refinements.push(made.get(element)!)
    return []
  })
}

function isAbout(element: XElement, other: XElement, byId: ReadonlyMap<string, XElement>): boolean {
  let at: XElement | undefined = element
  for (let i = 0; at && i < 100; i++) {
    if (at === other) return true
    at = byId.get((at.attrs['refines'] ?? '').replace(/^#/, ''))
  }
  return at !== undefined
}
