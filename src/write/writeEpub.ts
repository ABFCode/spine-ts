// Orchestration: EpubSpec -> Uint8Array (a valid EPUB3 archive).
import { zipSync, strToU8, type Zippable, type ZipOptions } from 'fflate'
import { blockInlines, blocksToXhtml, documentXhtml, textToParagraphBlocks } from './xhtmlWriter'
import { buildOpf, OPF_PATH } from './opfWriter'
import { buildTocEntries, buildNavDoc, buildNcx } from './navWriter'
import { resolveSpec, XHTML_TYPE, type EpubSpec, type ResolvedChapter } from './model'
import { extractDocumentMetadata } from './documentMetadata'
import { isWellFormed } from './wellFormed'
import { decodeText } from '../container'
import { attr, elementsByLocal, parseXmlLenient } from '../minidom'
import { parseXhtmlBlocks } from '../xhtml'
import { isExternalHref, resolvePath } from '../util'
import type { Block } from '../types'

const CONTAINER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="${OPF_PATH}" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`

// Zip timestamps cannot represent pre-1980 dates; use a fixed constant for
// deterministic builds. Constructed from parts (never Date.now()).
const FIXED_MTIME = new Date(2000, 0, 1, 0, 0, 0)

function chapterBlocks(chapter: ResolvedChapter): Block[] | null {
  if (Array.isArray(chapter.content)) return chapter.content
  // plain text: blank-line separated paragraphs
  if ('text' in chapter.content) return textToParagraphBlocks(chapter.content.text)
  return null // raw xhtml
}

/** Can this stand in a body as it is? */
const isFragment = (xhtml: string): boolean =>
  isWellFormed(`<body xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">${xhtml}</body>`, false)

function chapterXhtml(
  chapter: ResolvedChapter,
  bookTitle: string,
  language: string,
  pretty: boolean,
  viewport?: { width: number; height: number },
  target: 'epub3' | 'epub3+ncx' | 'epub2' = 'epub3',
): string {
  const opts = {
    title: chapter.title.trim() || bookTitle,
    language: chapter.language ?? language,
    dir: chapter.dir,
    epubPrefix: chapter.epubPrefix,
    documentTitle: chapter.documentTitle,
    htmlAttributes: chapter.htmlAttributes,
    headAttributes: chapter.headAttributes,
    bodyAttributes: chapter.bodyAttributes,
    headMetadata: chapter.headMetadata,
    headLinks: chapter.headLinks,
    cssHrefs: chapter.cssHrefs,
    baseHref: chapter.href,
    prettyPrint: pretty,
    viewport,
    viewportContent: chapter.viewport,
    inlineStyles: chapter.inlineStyles,
    target: target === 'epub2' ? ('epub2' as const) : ('epub3' as const),
  }
  const blocks = chapterBlocks(chapter)
  if (blocks !== null) return blocksToXhtml(blocks, opts)
  const xhtml = (chapter.content as { xhtml: string }).xhtml
  // Accept either a complete document (used verbatim — including any
  // viewport meta, which is the caller's responsibility) or a fragment.
  if (/<html[\s>]/i.test(xhtml)) return xhtml
  if (isFragment(xhtml)) return documentXhtml(xhtml, opts)
  return blocksToXhtml(parseXhtmlBlocks(xhtml, { baseHref: chapter.href, blockAttributes: true }), opts)
}

function chapterBytes(
  chapter: ResolvedChapter,
  bookTitle: string,
  language: string,
  pretty: boolean,
  viewport?: { width: number; height: number },
  target: 'epub3' | 'epub3+ncx' | 'epub2' = 'epub3',
): Uint8Array {
  if (!Array.isArray(chapter.content) && 'xhtmlBytes' in chapter.content) {
    return chapter.content.xhtmlBytes
  }
  return strToU8(chapterXhtml(chapter, bookTitle, language, pretty, viewport, target))
}

/** What a chapter shows and links to, as archive paths or URLs. */
function references(
  chapter: ResolvedChapter,
): { mediaHrefs: string[]; linkHrefs: string[]; legacyXhtml?: boolean; unmodeledFeatures?: string[] } {
  const blocks = chapterBlocks(chapter)
  if (blocks === null) {
    const content = chapter.content as { xhtml: string } | { xhtmlBytes: Uint8Array }
    if (chapter.mediaType !== XHTML_TYPE) return { mediaHrefs: [], linkHrefs: [] }
    const source = 'xhtml' in content ? content.xhtml : decodeText(content.xhtmlBytes)
    const found = extractDocumentMetadata(source, chapter.href)
    // a page without a doctype fits either version
    const hasDoctype = /<!doctype/i.test(source.slice(0, 4096))
    return { ...found, legacyXhtml: hasDoctype ? found.legacyXhtml : undefined }
  }
  const mediaHrefs: string[] = []
  const linkHrefs: string[] = []
  for (const inline of blockInlines(blocks)) {
    if (inline.kind === 'image' && inline.src) mediaHrefs.push(inline.src)
    if (inline.href) linkHrefs.push(inline.href)
  }
  return { mediaHrefs, linkHrefs }
}

// Hrefs keep `#`, `?` and `:` escaped (see decodeHrefPath); zip entry names
// hold the characters themselves.
function entryName(href: string): string {
  return href.replace(/%(?:23|3a|3f)/gi, (escape) => decodeURIComponent(escape))
}

/** Build a complete EPUB archive from the spec. Throws SpineError('invalid_spec'|...) on bad input. */
export function writeEpub(input: EpubSpec): Uint8Array<ArrayBuffer> {
  const spec = resolveSpec(input)

  const toc = buildTocEntries(spec)

  // Block references that lead nowhere: readers show a broken image or a dead
  // link, and a chapter removed from a parsed book leaves both behind.
  const linkable = new Set([...spec.resources, ...spec.chapters].map((item) => item.href).concat(spec.navHref))
  const missing = (hrefs: string[]) =>
    new Set(hrefs.filter((href) => !isExternalHref(href)).map((href) => href.split(/[?#]/u)[0]).filter((path) => path && !linkable.has(path)))
  // reading every document again is only worth it when someone listens
  const misfits: string[] = []
  for (const ch of input.options?.onWarning ? spec.chapters : []) {
    const { mediaHrefs, linkHrefs, legacyXhtml, unmodeledFeatures } = references(ch)
    // many EPUB2 books have HTML5 pages; those with a nav document were EPUB3
    if (spec.target === 'epub2' ? legacyXhtml === false && input.navHref !== undefined : legacyXhtml) misfits.push(ch.href)
    if (!Array.isArray(ch.content) && 'xhtml' in ch.content && !/<html[\s>]/i.test(ch.content.xhtml) && !isFragment(ch.content.xhtml)) {
      const lost = unmodeledFeatures?.length ? `, without ${unmodeledFeatures.join(', ')}` : ''
      spec.warn('content', `the XHTML of "${ch.title}" is not well-formed; rebuilt from its blocks${lost}`, ch.href)
    }
    for (const path of missing(mediaHrefs)) {
      spec.warn('resource', `image ${path} referenced by "${ch.title}" is not among resources`, ch.href)
    }
    for (const path of missing(linkHrefs)) {
      spec.warn('content', `"${ch.title}" links to ${path}, which is not in the book`, ch.href)
    }
  }

  if (misfits.length > 0) {
    const [is, needs] = spec.target === 'epub2' ? ['HTML5', 'EPUB2 needs XHTML 1.1'] : ['XHTML 1', 'EPUB3 needs HTML5']
    spec.warn('content', `${misfits.length} page(s) are ${is} and stay as they are, but ${needs}: keep the target of the source, or rebuild them (preserveDocumentXhtml: false)`, misfits[0])
  }
  if (spec.encryptionXml) {
    const { root } = parseXmlLenient(decodeText(spec.encryptionXml))
    for (const el of root ? elementsByLocal(root, 'CipherReference') : []) {
      const uri = attr(el, 'URI')
      if (uri && !linkable.has(resolvePath('', uri))) spec.warn('resource', `encryption.xml names ${uri}, which is not in the book`, uri)
    }
  }

  const level = spec.compressionLevel as ZipOptions['level']
  const mtime = FIXED_MTIME // fixed even for non-deterministic builds: content, not clock, defines an epub
  const entry = (bytes: Uint8Array): [Uint8Array, ZipOptions] => [bytes, { level, mtime }]

  const files: Zippable = {
    // MUST be first and stored (uncompressed), per OCF
    mimetype: [strToU8('application/epub+zip'), { level: 0, mtime }],
    'META-INF/container.xml': entry(strToU8(CONTAINER_XML)),
  }
  if (spec.encryptionXml) {
    files['META-INF/encryption.xml'] = entry(spec.encryptionXml)
  }
  for (const item of [...spec.containerEntries].sort((a, b) => (a.href < b.href ? -1 : 1))) {
    files[item.href] = entry(item.bytes)
  }
  files[OPF_PATH] = entry(strToU8(buildOpf(spec)))
  if (spec.target !== 'epub2') {
    files[entryName(spec.navHref)] = entry(strToU8(buildNavDoc(spec, toc)))
  }
  if (spec.target !== 'epub3') {
    files[spec.ncxHref] = entry(strToU8(buildNcx(spec, toc)))
  }
  for (const ch of spec.chapters) {
    files[entryName(ch.href)] = entry(
      chapterBytes(ch, spec.metadata.title, spec.metadata.language, spec.prettyPrint, spec.viewport, spec.target),
    )
  }
  // stable resource ordering for deterministic output
  for (const r of [...spec.resources].sort((a, b) => (a.href < b.href ? -1 : 1))) {
    files[entryName(r.href)] = entry(r.bytes)
  }

  // fflate's typings predate generic typed arrays; zipSync's output is
  // freshly allocated (ArrayBuffer-backed).
  return zipSync(files) as Uint8Array<ArrayBuffer>
}
