// Spec → build plan: every name, default, and reference of a book settled before a byte
// is written. Each step throws for what cannot be a book and warns about the rest.
import { SpineError } from '../errors'
import { decodeText } from '../container'
import { checkSpec, checkWriteOptions } from './checkSpec'
import { extractDocumentMetadata } from './documentMetadata'
import { isExternalHref, mediaTypeFromHref, stableId } from '../util'
import { isWhole, XHTML_TYPE } from './model'
import { invalid, openedPath, Paths } from './paths'
import { resolveMetadata } from './resolveMetadata'
import type { WarningCode } from '../types'
import type {
  ChapterSpec, ContainerEntrySpec, EpubSpec, EpubTarget, PackagedResource, ResolvedChapter, ResolvedSpec, ResourceSpec,
  TocEntrySpec, WriteIdentifier, WriteMetadata, WriteOptions,
} from './model'

type Warn = ResolvedSpec['warn']

const XML_ATTRIBUTE = /^[A-Za-z_][A-Za-z0-9_.:-]*$/u

function validateDocumentAttributes(
  values: Record<string, string> | undefined,
  kind: string,
  owned: Set<string>,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(values ?? {})) {
    const lower = name.toLowerCase()
    if (
      !XML_ATTRIBUTE.test(name) ||
      lower === 'xmlns' ||
      lower.startsWith('xmlns:') ||
      (lower.includes(':') && lower !== 'xml:space')
    ) {
      invalid(`${kind} attribute name is not safe XML: ${name}`)
    }
    if (owned.has(lower)) invalid(`${kind} attribute ${name} is managed by writeEpub`)
    if (typeof value !== 'string') invalid(`${kind} attribute ${name} must be a string`)
    out[name] = value
  }
  return out
}

/** Key-order-insensitive stringify for identifier derivation: two specs
 *  carrying the same data must produce the same deterministic identifier
 *  regardless of object-literal insertion order (JSON.stringify is
 *  insertion-order sensitive; a property test pins this law). */
export function canonicalJson(v: unknown): string {
  if (typeof v === 'string') return quoted(v)
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
  // honor toJSON (Date et al.) like JSON.stringify does — a Date-valued
  // field must contribute its ISO string, not '{}'
  const toJson = (v as { toJSON?: () => unknown }).toJSON
  if (typeof toJson === 'function') return canonicalJson(toJson.call(v))
  let out = ''
  if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) out += (i === 0 ? '' : ',') + (i in v ? canonicalJson(v[i]) : '')
    return `[${out}]`
  }
  for (const key of sortedKeys(v)) {
    const value = (v as Record<string, unknown>)[key]
    if (value !== undefined) out += `${out === '' ? '' : ','}${quoted(key)}:${canonicalJson(value)}`
  }
  return `{${out}}`
}

// A book has hundreds of thousands of small objects and texts: for those, both of
// these are several times as fast as what they stand in for.
const quoted = (s: string): string => (/["\\\u0000-\u001f\ud800-\udfff]/.test(s) ? JSON.stringify(s) : `"${s}"`)

function sortedKeys(v: object): string[] {
  const keys = Object.keys(v)
  if (keys.length > 12) return keys.sort()
  for (let i = 1; i < keys.length; i++) {
    const key = keys[i]
    let at = i
    for (; at > 0 && keys[at - 1] > key; at--) keys[at] = keys[at - 1]
    keys[at] = key
  }
  return keys
}

function bytesFingerprint(bytes: Uint8Array): string {
  let hash = 2166136261
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619)
  return (hash >>> 0).toString(16).padStart(8, '0') + ':' + bytes.length
}

/** What EPUB3 wants declared about a page that is given as XHTML. */
function propertiesOf({ content, manifestProperties, mediaType }: ChapterSpec): string[] {
  if (Array.isArray(content) || 'text' in content) return []
  // `bookToSpec` hands on what the source declares
  if ('bytes' in content && (manifestProperties || (mediaType && mediaType !== XHTML_TYPE))) return []
  const isRemote = (href: string) => /^(?:https?:)?\/\//i.test(href)
  if ('xhtml' in content && content.sound) return content.sound.mediaHrefs.some(isRemote) ? ['remote-resources'] : []
  const source = 'xhtml' in content ? content.xhtml : decodeText(content.bytes)
  const { unmodeledFeatures: features, mediaHrefs } = extractDocumentMetadata(source)
  const property = { svg: 'svg', math: 'mathml', script: 'scripted', form: 'scripted' }
  const used = Object.entries(property).flatMap(([tag, name]) => (features.includes(tag) ? [name] : []))
  return mediaHrefs.some(isRemote) ? [...used, 'remote-resources'] : used
}

/** What kind of picture these bytes are, if they say so. */
export function imageType(bytes: Uint8Array): string | undefined {
  const head = String.fromCharCode(...bytes.subarray(0, 400))
  if (head.startsWith('\x89PNG')) return 'image/png'
  if (head.startsWith('GIF8')) return 'image/gif'
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp'
  if (head.startsWith('\xff\xd8')) return 'image/jpeg'
  return /<svg[\s>]/i.test(head) ? 'image/svg+xml' : undefined
}

/** The chapters with their paths, in the order of the book and as the tree of the contents. */
function resolveChapters(spec: EpubSpec, paths: Paths): Pick<ResolvedSpec, 'chapters' | 'chapterTree'> {
  const flat: ResolvedChapter[] = []
  // names the author chose come first, wherever they stand
  const chosen = new Set<string>()
  const choose = (list: ChapterSpec[]) => {
    for (const c of list) {
      if (typeof c.href === 'string') chosen.add(openedPath(c.href))
      choose(c.tocChildren ?? [])
    }
  }
  choose(spec.chapters)
  for (const r of spec.resources ?? []) if (typeof r.href === 'string') chosen.add(openedPath(r.href))
  let auto = 0
  const autoHref = (): string => {
    for (; ; auto++) {
      const href = `text/ch${String(auto).padStart(5, '0')}.xhtml`
      if (!chosen.has(href)) return href
    }
  }
  const resolveChapter = (c: ChapterSpec): ResolvedChapter => {
    if (!c.title && c.title !== '') invalid('chapter.title is required')
    if (c.content === undefined || c.content === null) {
      invalid(`chapter "${c.title}" has no content`)
    }
    auto++
    const href = c.href ?? autoHref()
    // a stated media type vouches for an unusual extension
    if (!c.mediaType && !/\.x?html?$/i.test(href)) {
      invalid(`chapter href must end in .xhtml/.html/.htm: ${href}`)
    }
    const mediaType = c.mediaType ?? XHTML_TYPE
    if (mediaType !== XHTML_TYPE && (Array.isArray(c.content) || !('bytes' in c.content))) {
      invalid(`chapter ${href} of type ${mediaType} needs its source as bytes`)
    }
    paths.check(href, 'chapter')
    paths.claim(href)
    const resolved: ResolvedChapter = {
      title: c.title,
      href,
      mediaType,
      content: c.content,
      language: c.language,
      dir: c.dir,
      epubPrefix: c.epubPrefix,
      documentTitle: c.documentTitle,
      htmlAttributes: validateDocumentAttributes(
        c.htmlAttributes,
        'html',
        new Set(['lang', 'xml:lang', 'dir', 'epub:prefix']),
      ),
      headAttributes: validateDocumentAttributes(c.headAttributes, 'head', new Set()),
      bodyAttributes: validateDocumentAttributes(c.bodyAttributes, 'body', new Set()),
      headMetadata: (c.headMetadata ?? []).map((meta) => ({
        ...meta,
        attributes: validateDocumentAttributes(
          meta.attributes,
          'head meta',
          new Set(['name', 'property', 'http-equiv', 'content', 'refines', 'scheme']),
        ),
      })),
      headLinks: (c.headLinks ?? []).map((link) => ({
        ...link,
        attributes: validateDocumentAttributes(
          link.attributes,
          'head link',
          new Set(['href', 'rel', 'media', 'type', 'title']),
        ),
      })),
      cssHrefs: c.cssHrefs ?? [],
      viewport: c.viewport,
      inlineStyles: (c.inlineStyles ?? []).map((style) => ({
        ...style,
        attributes: validateDocumentAttributes(
          style.attributes,
          'head style',
          new Set(['media', 'type', 'title']),
        ),
      })),
      manifestProperties: [...new Set([...(c.manifestProperties ?? []), ...propertiesOf(c)])],
      spineProperties: c.spineProperties ?? [],
      fallbackHref: c.fallbackHref,
      mediaOverlayHref: c.mediaOverlayHref,
      refinements: c.refinements,
      linear: c.linear !== false,
      source: c,
      inToc: c.excludeFromToc !== true,
      tocChildren: [],
    }
    flat.push(resolved)
    resolved.tocChildren = (c.tocChildren ?? []).map(resolveChapter)
    return resolved
  }
  return { chapters: flat, chapterTree: spec.chapters.map(resolveChapter) }
}

function resolveResources(spec: EpubSpec, paths: Paths): Pick<ResolvedSpec, 'resources' | 'remoteResources'> {
  const resources: PackagedResource[] = []
  const remoteResources: ResourceSpec[] = []
  for (const r of spec.resources ?? []) {
    if (!r.href) invalid('resource.href is required')
    const remote = isExternalHref(r.href) && r.bytes === undefined
    if (!remote) paths.check(r.href, 'resource')
    paths.claim(r.href)
    const mediaType = r.mediaType || mediaTypeFromHref(r.href)
    if (r.bytes) resources.push({ ...r, bytes: r.bytes, mediaType })
    else if (!remote) invalid(`resource ${r.href} has no bytes`)
    else if (!mediaType) invalid(`remote resource ${r.href} needs a mediaType`)
    else remoteResources.push({ ...r, mediaType })
  }
  return { resources, remoteResources }
}

/** Files for META-INF. */
function resolveContainer(spec: EpubSpec, paths: Paths): ContainerEntrySpec[] {
  const entries: ContainerEntrySpec[] = []
  const names = new Set<string>()
  for (const item of spec.containerEntries ?? []) {
    const lower = item.href.toLowerCase()
    paths.check(item.href, 'container entry', true)
    if (!lower.startsWith('meta-inf/') || lower === 'meta-inf/container.xml') {
      invalid(`container entry must be below META-INF and cannot replace container.xml: ${item.href}`)
    }
    if (lower === 'meta-inf/encryption.xml') {
      invalid('use encryptionXml for META-INF/encryption.xml')
    }
    if (lower === 'meta-inf/signatures.xml' || lower === 'meta-inf/manifest.xml') {
      invalid(`${item.href} cannot be authored because writeEpub does not create valid signatures/hashes`)
    }
    if (!item.bytes) invalid(`container entry ${item.href} has no bytes`)
    // never opened through an href, so only the exact name counts
    if (names.has(item.href)) throw new SpineError('duplicate_href', `duplicate archive path: ${item.href}`)
    names.add(item.href)
    entries.push(item)
  }
  return entries
}

/** Puts the cover among the resources, or finds it there; its path. */
function placeCover({ cover, coverHref: oldHref }: EpubSpec, folder: string, resources: PackagedResource[], paths: Paths, warn: Warn): string | undefined {
  if (!cover) return undefined
  const { bytes } = cover
  if (!bytes) {
    if (!cover.href) return invalid('cover needs bytes or an href referencing a resource')
    paths.check(cover.href, 'cover')
    if (!resources.some((r) => r.href === cover.href)) {
      throw new SpineError('unresolved_reference', `cover.href ${cover.href} is not among resources`)
    }
    return cover.href
  }
  const known = cover.mediaType ?? imageType(bytes)
  const mediaType = known ?? 'image/jpeg'
  if (!known) warn('resource', 'the cover is no kind of picture Spine knows; written as a JPEG. Give it a mediaType')
  const ext = { 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg' }[mediaType] ?? 'jpg'
  const pictureAt = (href: string) => resources.findIndex((r) => openedPath(r.href) === openedPath(href) && (r.mediaType ?? '').toLowerCase().startsWith('image/'))
  // The pages show the old cover by its path, so the new one goes there.
  const isFree = oldHref !== undefined && (!paths.has(oldHref) || pictureAt(oldHref) >= 0)
  const href = cover.href ?? (isFree ? oldHref : `${folder}images/cover.${ext}`)
  paths.check(href, 'cover')
  const at = pictureAt(href)
  if (at < 0) {
    // a chapter or stylesheet there is a mistake of the author, and throws
    paths.claim(href)
    resources.push({ href, bytes, mediaType })
    return href
  }
  // A picture there, such as the old cover, is replaced in its place: to change a
  // cover nobody has to know the usual path.
  const named = mediaTypeFromHref(href)
  const note = named !== '' && named !== mediaType ? `; the name says ${named}, the picture is ${mediaType}` : ''
  warn('resource', `cover replaces resource at ${href}${note}`, href)
  resources[at] = { href: resources[at].href, bytes, mediaType } // as other entries refer to it
  return resources[at].href
}

/** The folder of the contents page, if all files of the book are in it. */
function commonFolder(navHref: string, files: readonly { href: string }[]): string {
  const folder = navHref.slice(0, navHref.lastIndexOf('/') + 1)
  return !folder.includes('%') && files.every(({ href }) => href.startsWith(folder)) ? folder : ''
}

/** Where the package, contents page, and NCX go. */
function placeNavigation({ navHref }: EpubSpec, target: EpubTarget, files: readonly { href: string }[], paths: Paths): Pick<ResolvedSpec, 'opfHref' | 'navHref' | 'ncxHref'> {
  if (navHref !== undefined) {
    paths.check(navHref, 'nav')
    if (!/\.x?html?$/i.test(navHref)) invalid(`navHref must end in .xhtml/.html/.htm: ${navHref}`)
  }
  const nav = target === 'epub2' ? '' : paths.free(navHref ?? 'nav.xhtml')
  // epub.js finds the page of a contents entry only if the package names it alike, so the
  // package stands beside the contents page, unless its paths would need `../` or escapes
  const folder = commonFolder(nav, files)
  return {
    navHref: nav,
    opfHref: folder ? paths.free(`${folder}content.opf`) : 'content.opf',
    ncxHref: target === 'epub3' ? '' : paths.free(`${folder}toc.ncx`),
  }
}

/** Without the entries that lead to no page of the book, which every reader refuses. One
 *  with children is still a useful heading. */
function liveEntries(entries: TocEntrySpec[], kind: string, files: ReadonlySet<string>, navHref: string, warn: Warn): TocEntrySpec[] {
  return entries.flatMap((entry) => {
    const children = liveEntries(entry.children ?? [], kind, files, navHref, warn)
    const path = pathOf(entry.href)
    // the generated contents page is not in the reading order, where entries must lead
    const dead = isExternalHref(entry.href) || path === navHref ? entry.href !== '' : path !== '' && !files.has(path)
    if (dead) warn('toc', `${kind} entry "${entry.label}" points to ${path}, which is not in the ${path === navHref ? 'reading order' : 'book'}`, path)
    if (!dead && entry.href) return [{ ...entry, children }]
    if (children.length === 0) return []
    return entry.label && kind === 'contents' ? [{ ...entry, href: '', children }] : children
  })
}

/** Says where the contents list and the chapters differ. */
function compareContents(toc: TocEntrySpec[], chapters: readonly ResolvedChapter[], warn: Warn): void {
  const labels = new Map<string, string[]>()
  const list = (entries: TocEntrySpec[]) => {
    for (const { href, label, children } of entries) {
      const known = labels.get(pathOf(href))
      if (known) known.push(label.trim())
      else labels.set(pathOf(href), [label.trim()])
      list(children ?? [])
    }
  }
  list(toc)
  const renamed: string[] = []
  for (const { title, href, inToc } of chapters) {
    const known = labels.get(href)
    if (inToc && !known) warn('toc', `"${title}" is not in the contents list; add it to toc, or set excludeFromToc`, href)
    if (known?.[0] && !known.includes(title.trim())) renamed.push(`"${known[0]}" for "${title}"`)
  }
  if (renamed.length > 0) {
    warn('toc', `the contents list has names of its own for ${renamed.length} chapter(s): ${renamed.slice(0, 3).join(', ')}. To rename a chapter there, change the label in toc`)
  }
}

/** The stylesheets and other files that chapters name in their heads must be in the book. */
function checkHeads(chapters: readonly ResolvedChapter[], resources: readonly PackagedResource[], files: ReadonlySet<string>, warn: Warn): void {
  const styles = new Set(resources.map((r) => r.href))
  for (const ch of chapters) {
    if (isWhole(ch)) continue // has a head of its own
    const missing = ch.cssHrefs.find((css) => !isExternalHref(css) && !styles.has(pathOf(css)))
    if (missing !== undefined) throw new SpineError('unresolved_reference', `chapter "${ch.title}" links stylesheet ${missing} which is not among resources`)
    ch.headLinks = ch.headLinks.filter((link) => {
      if (!link.href) invalid(`chapter "${ch.title}" has a head link without href`)
      const path = pathOf(link.href)
      if (!path || isExternalHref(link.href) || files.has(path)) return true
      const message = `chapter "${ch.title}" head link ${link.href} is not among chapters or resources`
      if (/\bstylesheet\b/i.test(link.rel ?? '')) throw new SpineError('unresolved_reference', message)
      // An icon or similar: replacing the cover of a parsed book strands one
      // in every document that pointed at the old image.
      warn('resource', `${message}; dropped`, ch.href)
      return false
    })
  }
  const isStyled = (ch: ResolvedChapter) => isWhole(ch) || ch.cssHrefs.length + ch.headLinks.length + ch.inlineStyles.length > 0
  const style = resources.find((r) => r.bytes && (r.mediaType === 'text/css' || /\.css$/i.test(r.href)))
  if (style && !chapters.some(isStyled)) warn('resource', 'no page uses this stylesheet: name it in cssHrefs of each chapter that should', style.href)
}

/** The package names the target of a fallback or overlay by its id, so it has to have one. */
function checkRelations(items: readonly { fallbackHref?: string; mediaOverlayHref?: string }[], files: ReadonlySet<string>): void {
  for (const { fallbackHref, mediaOverlayHref } of items) {
    for (const [kind, href] of [['fallback', fallbackHref], ['media-overlay', mediaOverlayHref]] as const) {
      if (href && !files.has(href)) throw new SpineError('unresolved_reference', `${kind} target ${href} is not among chapters or resources`)
    }
  }
}

/** The book's own identifier, or one made from what is in it: the same book has the same. */
function identify(metadata: WriteMetadata, chapters: readonly ResolvedChapter[], resources: readonly PackagedResource[]): WriteIdentifier {
  const own = [metadata.identifier, ...(metadata.identifiers ?? [])].find((entry) => entry && entry.value.trim() !== '')
  if (own) return own
  const parts = [
    canonicalJson(metadata),
    ...chapters.map(({ href, content }) => `${href}:${!Array.isArray(content) && 'bytes' in content ? bytesFingerprint(content.bytes) : canonicalJson(content)}`),
    ...resources.map((r) => `${r.href}:${r.mediaType ?? ''}:${bytesFingerprint(r.bytes)}`),
  ]
  return { value: `urn:spine:${stableId(parts.join('\0')).slice(3)}` }
}

/** Books of a fixed layout need a size for every page. */
function resolveViewport(spec: EpubSpec, metadata: WriteMetadata, chapters: readonly ResolvedChapter[], warn: Warn): ResolvedSpec['viewport'] {
  const layout = metadata.properties?.['rendition:layout']
  if (spec.fixedLayout || !(Array.isArray(layout) ? layout : [layout]).includes('pre-paginated')) return spec.fixedLayout
  if (!chapters.every((c) => c.viewport || isWhole(c))) warn('viewport', 'pre-paginated layout without fixedLayout; the pages get a viewport of 1200x1600')
  return { width: 1200, height: 1600 }
}

const pathOf = (href: string): string => href.split(/[?#]/u)[0]

export function resolveSpec(input: EpubSpec, options: WriteOptions = {}): ResolvedSpec {
  checkWriteOptions(options)
  const spec = checkSpec(input)
  if (!spec.metadata?.title || spec.metadata.title.trim() === '') invalid('metadata.title is required')
  if (!Array.isArray(spec.chapters) || spec.chapters.length === 0) invalid('at least one chapter is required')
  const { onWarning } = options
  const warn = (code: WarningCode, message: string, path = '') => onWarning?.({ code, message, path })
  const target = spec.target ?? 'epub3+ncx'

  const paths = new Paths()
  const { chapters, chapterTree } = resolveChapters(spec, paths)
  const { resources, remoteResources } = resolveResources(spec, paths)
  const containerEntries = resolveContainer(spec, paths)
  paths.warnOfNames(warn)
  const folder = target === 'epub2' ? '' : commonFolder(spec.navHref ?? '', [...chapters, ...resources])
  const coverHref = placeCover(spec, folder, resources, paths, warn)
  const places = placeNavigation(spec, target, [...chapters, ...resources], paths)

  const files = new Set([...chapters, ...resources].map((item) => item.href))
  if (places.navHref) files.add(places.navHref)
  const live = (entries: TocEntrySpec[], kind: string) => liveEntries(entries, kind, files, places.navHref, warn)
  const toc = spec.toc && live(spec.toc, 'contents')
  if (toc && onWarning) compareContents(toc, chapters, warn)
  checkHeads(chapters, resources, files, warn)
  const declared = new Set([...chapters, ...resources, ...remoteResources].map((item) => item.href))
  if (spec.navHref) declared.add(spec.navHref) // the source's contents page: made anew, and absent from EPUB2
  checkRelations([...chapters, ...resources], declared)

  const { metadata, finish } = resolveMetadata(spec, target, warn)
  const identifier = identify(metadata, chapters, resources)
  const viewport = resolveViewport(spec, metadata, chapters, warn)

  return {
    metadata: finish(),
    identifier,
    viewport,
    packagePrefix: spec.packagePrefix,
    packageLanguage: spec.packageLanguage,
    packageDir: spec.packageDir,
    encryptionXml: spec.encryptionXml,
    containerEntries,
    chapters,
    chapterTree,
    resources,
    remoteResources,
    coverHref,
    ...places,
    toc,
    landmarks: live(spec.landmarks ?? [], 'landmark'),
    pageList: live(spec.pageList ?? [], 'page list'),
    target,
    prettyPrint: options.prettyPrint !== false,
    compressionLevel: options.compressionLevel ?? undefined, // JSON may say null
    warn,
  }
}
