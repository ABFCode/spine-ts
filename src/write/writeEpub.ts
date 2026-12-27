// Orchestration: EpubSpec -> Uint8Array (a valid EPUB3 archive).
import { zipSync, strToU8, type Zippable, type ZipOptions } from 'fflate'
import { blocksToXhtml, documentXhtml, textToParagraphBlocks } from './xhtmlWriter'
import { buildOpf } from './opfWriter'
import { buildTocEntries, buildNavDoc, buildNcx } from './navWriter'
import { canonicalJson, resolveSpec } from './resolveSpec'
import { XHTML_TYPE, type ChapterSpec, type EpubSpec, type EpubTarget, type ResolvedChapter, type WriteOptions } from './model'
import { asUtf8, extractDocumentMetadata, type DocumentMetadata } from './documentMetadata'
import { escapeAttr } from './escape'
import { isWellFormed } from './wellFormed'
import { decodeText } from '../container'
import { attr, elementsByLocal, parseXmlLenient } from '../minidom'
import { decodeEntities } from '../entities'
import { walkHtml } from '../tokenizer'
import { parseXhtmlBlocks } from '../xhtml'
import { isExternalHref, resolvePath } from '../util'
import { blockInlines } from '../chunk'
import type { Block } from '../types'

const containerXml = (opfHref: string) => `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="${escapeAttr(opfHref)}" media-type="application/oebps-package+xml"/>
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

const XHTML1_TAGS = new Set(
  ('a abbr acronym address area b bdo big blockquote br caption cite code col colgroup dd del dfn div dl dt em ' +
    'h1 h2 h3 h4 h5 h6 hr i img ins kbd li map noscript object ol p param pre q rb rbc rp rt rtc ruby samp script ' +
    'small span strong style sub sup table tbody td tfoot th thead tr tt ul var').split(' '),
)
const XHTML1_ATTRIBUTES =
  /^(?:id|class|title|style|dir|lang|xml:lang|xml:space|xmlns|href|hreflang|rel|rev|charset|type|media|src|alt|longdesc|width|height|usemap|ismap|shape|coords|nohref|accesskey|tabindex|cite|datetime|abbr|axis|headers|scope|align|char|charoff|valign|span|colspan|rowspan|border|frame|rules|cellpadding|cellspacing|summary|data|codebase|classid|codetype|archive|standby|declare|value|valuetype|defer|on[a-z]+)$/

/** What it has that EPUB2 does not allow. Drawings have elements of their own. */
function notXhtml1(body: string): string | undefined {
  let found: string | undefined
  let drawings = 0
  walkHtml(body, {
    onStart(tag, attrs) {
      if (tag === 'svg') drawings++
      if (drawings > 0) return
      const isNamed = tag === 'map' || tag === 'object' || tag === 'param'
      if (!XHTML1_TAGS.has(tag)) found ??= `<${tag}>`
      for (const name of Object.keys(attrs)) if (!XHTML1_ATTRIBUTES.test(name) && !(isNamed && name === 'name')) found ??= `${name} on <${tag}>`
    },
    onEnd(tag) {
      if (tag === 'svg') drawings--
    },
    onText() {},
  })
  return found
}

const insideBody = (page: string): string => {
  const inside = page.slice(page.indexOf('>', page.search(/<body[\s>]/i)) + 1)
  const end = inside.toLowerCase().lastIndexOf('</body')
  return end < 0 ? inside : inside.slice(0, end)
}

/** The fragment as it can stand in a body, or why it cannot. */
function fragment(xhtml: string, target: string): { body: string } | { why: string } {
  // XML knows only five names
  const body = xhtml.includes('<![CDATA[')
    ? xhtml
    : xhtml.replace(/&([A-Za-z][A-Za-z0-9]*);/g, (entity, name) => (/^(?:amp|lt|gt|quot|apos)$/.test(name) ? entity : decodeEntities(entity)))
  if (/<(?:head|body)[\s/>]/i.test(body)) return { why: 'it has a head or body without <html>' }
  const foreign = target === 'epub2' ? notXhtml1(body) : undefined
  if (foreign) return { why: `EPUB2 has no ${foreign}` }
  const page = `<body xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">${body}</body>`
  return isWellFormed(page, false) ? { body } : { why: 'it is not well-formed XML, as with <br> for <br/>' }
}

function chapterXhtml(
  chapter: ResolvedChapter,
  bookTitle: string,
  language: string,
  pretty: boolean,
  viewport?: { width: number; height: number },
  target: EpubTarget = 'epub3',
): string {
  const opts = {
    title: chapter.documentTitle ?? (chapter.title.trim() || bookTitle),
    language: chapter.language ?? language,
    dir: chapter.dir,
    epubPrefix: chapter.epubPrefix,
    htmlAttributes: chapter.htmlAttributes,
    headAttributes: chapter.headAttributes,
    bodyAttributes: chapter.bodyAttributes,
    headMetadata: chapter.headMetadata,
    headLinks: chapter.headLinks,
    cssHrefs: chapter.cssHrefs,
    baseHref: chapter.href,
    prettyPrint: pretty,
    viewport: chapter.viewport ?? viewport,
    inlineStyles: chapter.inlineStyles,
    target: target === 'epub2' ? ('epub2' as const) : ('epub3' as const),
  }
  const blocks = chapterBlocks(chapter)
  if (blocks !== null) return blocksToXhtml(blocks, opts)
  const xhtml = (chapter.content as { xhtml: string }).xhtml
  // Accept either a complete document (used verbatim — including any
  // viewport meta, which is the caller's responsibility) or a fragment.
  if (/<html[\s>]/i.test(xhtml)) return xhtml
  const usable = fragment(xhtml, target)
  if ('body' in usable) return documentXhtml(usable.body, opts)
  return blocksToXhtml(parseXhtmlBlocks(xhtml, { baseHref: chapter.href, blockAttributes: true }), opts)
}

function chapterBytes(
  chapter: ResolvedChapter,
  bookTitle: string,
  language: string,
  pretty: boolean,
  viewport?: { width: number; height: number },
  target: EpubTarget = 'epub3',
): Uint8Array {
  if (!Array.isArray(chapter.content) && 'bytes' in chapter.content) {
    return chapter.content.bytes
  }
  return strToU8(chapterXhtml(chapter, bookTitle, language, pretty, viewport, target))
}

interface References {
  mediaHrefs: string[]
  linkHrefs: string[]
  legacyXhtml?: boolean
  hasNav?: boolean
  unmodeledFeatures?: string[]
  /** A page that is written as it is. */
  page?: DocumentMetadata
}

/** What a chapter shows and links to, as archive paths or URLs. */
function references(chapter: ResolvedChapter): References {
  const blocks = chapterBlocks(chapter)
  if (blocks === null) {
    const content = chapter.content as { xhtml: string } | { bytes: Uint8Array }
    if (chapter.mediaType !== XHTML_TYPE) return { mediaHrefs: [], linkHrefs: [] }
    const source = 'xhtml' in content ? content.xhtml : decodeText(content.bytes)
    const found = extractDocumentMetadata(source, chapter.href)
    // a page without a doctype fits either version
    const hasDoctype = /<!doctype/i.test(source.slice(0, 4096))
    const page = 'bytes' in content || /<html[\s>]/i.test(source) ? found : undefined
    return { ...found, legacyXhtml: hasDoctype ? found.legacyXhtml : undefined, hasNav: /<nav[\s>]/i.test(source), page }
  }
  const mediaHrefs: string[] = []
  const linkHrefs: string[] = []
  for (const inline of blockInlines(blocks)) {
    if (inline.kind === 'image' && inline.src) mediaHrefs.push(inline.src)
    if (inline.href) linkHrefs.push(inline.href)
  }
  return { mediaHrefs, linkHrefs }
}

/** The fields that say something else than the page itself, which wins. */
function idleFields(chapter: ChapterSpec, page: DocumentMetadata, isInBook: (path: string) => boolean): string[] {
  const idle: string[] = []
  for (const name of ['language', 'dir', 'epubPrefix', 'documentTitle', 'viewport'] as const) {
    if ((chapter[name] ?? '').trim() !== (page[name] ?? '').trim() && chapter[name] != null) idle.push(name)
  }
  for (const name of ['htmlAttributes', 'headAttributes', 'bodyAttributes', 'inlineStyles'] as const) {
    if (chapter[name] != null && canonicalJson(chapter[name]) !== canonicalJson(page[name])) idle.push(name)
  }
  if (chapter.headMetadata != null && canonicalJson(chapter.headMetadata.map(asUtf8)) !== canonicalJson(page.headMetadata.map(asUtf8))) {
    idle.push('headMetadata')
  }
  // one list of links; `bookToSpec` leaves out those to missing files
  const { cssHrefs, headLinks } = chapter
  if (cssHrefs != null || headLinks != null) {
    const wanted = new Set([...(cssHrefs ?? []), ...(headLinks ?? []).map((link) => link.href)])
    const there = new Set(page.headLinks.map((link) => link.href))
    const added = [...wanted].filter((href) => !there.has(href))
    const removed = [...there].filter((href) => !wanted.has(href) && (isExternalHref(href) || isInBook(href.split(/[?#]/u)[0])))
    const isStyle = (href: string) => cssHrefs?.includes(href) || page.stylesheetHrefs.includes(href)
    const known = new Set(page.headLinks.map(canonicalJson))
    const altered = (headLinks ?? []).some((link) => there.has(link.href) && !known.has(canonicalJson(link)))
    const styles = cssHrefs == null ? [] : [...added, ...removed].filter(isStyle)
    if (styles.length > 0) idle.push('cssHrefs')
    if (altered || (headLinks != null && styles.length < added.length + removed.length)) idle.push('headLinks')
  }
  return idle
}

// Hrefs keep `#`, `?` and `:` escaped (see decodeHrefPath); zip entry names
// hold the characters themselves.
function entryName(href: string): string {
  return href.replace(/%(?:23|3a|3f)/gi, (escape) => decodeURIComponent(escape))
}

/** Build an EPUB from the spec: the same spec always gives the same bytes. Throws
 *  a `SpineError` for a spec that cannot make a book; everything else worth
 *  knowing goes to `options.onWarning`. */
export function writeEpub(input: EpubSpec, options: WriteOptions = {}): Uint8Array<ArrayBuffer> {
  const spec = resolveSpec(input, options)

  const toc = buildTocEntries(spec)

  // Block references that lead nowhere: readers show a broken image or a dead
  // link, and a chapter removed from a parsed book leaves both behind.
  const linkable = new Set([...spec.resources, ...spec.chapters].map((item) => item.href).concat(spec.navHref))
  const missing = (hrefs: string[]) =>
    new Set(hrefs.filter((href) => !isExternalHref(href)).map((href) => href.split(/[?#]/u)[0]).filter((path) => path && !linkable.has(path)))
  // reading every document again is only worth it when someone listens
  const misfits: string[] = []
  let wasEpub3 = input.navHref != null
  for (const ch of options.onWarning ? spec.chapters : []) {
    const { mediaHrefs, linkHrefs, legacyXhtml, hasNav, unmodeledFeatures, page } = references(ch)
    const idle = page ? idleFields(ch.source, page, (path) => linkable.has(path)) : []
    if (page && spec.viewport && !page.viewport && spec.target !== 'epub2') {
      spec.warn('viewport', `"${ch.title}" has no viewport, which every page of a fixed layout needs`, ch.href)
    }
    if (idle.length > 0) {
      spec.warn('content', `${idle.join(', ')} of "${ch.title}" ${idle.length > 1 ? 'have' : 'has'} no effect: the page is written as it is, and says otherwise. Edit the page, or give the chapter blocks`, ch.href)
    }
    wasEpub3 ||= hasNav === true
    if (spec.target === 'epub2' ? legacyXhtml === false : legacyXhtml) misfits.push(ch.href)
    // a page given as text is no page of an EPUB2 book that was read
    const text = !Array.isArray(ch.content) && 'xhtml' in ch.content ? ch.content.xhtml : undefined
    if (legacyXhtml === false && text !== undefined) wasEpub3 = true
    if (spec.target === 'epub2' && page && legacyXhtml === undefined && text !== undefined && notXhtml1(insideBody(text))) {
      misfits.push(ch.href)
      wasEpub3 = true
    }
    const isFragment = !Array.isArray(ch.content) && 'xhtml' in ch.content && !/<html[\s>]/i.test(ch.content.xhtml)
    const usable = isFragment ? fragment((ch.content as { xhtml: string }).xhtml, spec.target) : undefined
    if (usable && 'why' in usable) {
      const lost = unmodeledFeatures?.length ? `, without ${unmodeledFeatures.join(', ')}` : ''
      spec.warn('content', `the XHTML of "${ch.title}" cannot be used as it is (${usable.why}); rebuilt from its blocks${lost}`, ch.href)
    }
    for (const path of missing(mediaHrefs)) {
      spec.warn('resource', `image ${path} referenced by "${ch.title}" is not among resources`, ch.href)
    }
    for (const path of missing(linkHrefs)) {
      spec.warn('content', `"${ch.title}" links to ${path}, which is not in the book`, ch.href)
    }
  }

  // many EPUB2 books have HTML5 pages; those with a nav document were EPUB3
  if (misfits.length > 0 && (spec.target !== 'epub2' || wasEpub3)) {
    const [is, needs] = spec.target === 'epub2' ? ['HTML5', 'EPUB2 needs XHTML 1.1'] : ['XHTML 1', 'EPUB3 needs HTML5']
    spec.warn('content', `${misfits.length} page(s) are ${is} and stay as they are, but ${needs}: keep the target of the source, or rebuild them (documents: 'rebuild')`, misfits[0])
  }
  if (spec.encryptionXml) {
    const { root } = parseXmlLenient(decodeText(spec.encryptionXml))
    for (const el of root ? elementsByLocal(root, 'CipherReference') : []) {
      const uri = attr(el, 'URI')
      if (uri && !linkable.has(resolvePath('', uri))) spec.warn('resource', `encryption.xml names ${uri}, which is not in the book`, uri)
    }
  }

  const level = spec.compressionLevel as ZipOptions['level']
  const mtime = FIXED_MTIME // content, not clock, defines an epub
  const entry = (bytes: Uint8Array): [Uint8Array, ZipOptions] => [bytes, { level, mtime }]

  const files: Zippable = {
    // MUST be first and stored (uncompressed), per OCF
    mimetype: [strToU8('application/epub+zip'), { level: 0, mtime }],
    'META-INF/container.xml': entry(strToU8(containerXml(spec.opfHref))),
  }
  if (spec.encryptionXml) {
    files['META-INF/encryption.xml'] = entry(spec.encryptionXml)
  }
  for (const item of [...spec.containerEntries].sort((a, b) => (a.href < b.href ? -1 : 1))) {
    files[item.href] = entry(item.bytes)
  }
  files[spec.opfHref] = entry(strToU8(buildOpf(spec)))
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
