// Writer-only XHTML head/feature scan. Keeping this out of the parser entry
// preserves the parser bundle boundary while bookToSpec can still recover
// attachment metadata before rebuilding a document through the Block model.
import { metaCharset } from '../container'
import { decodeEntities } from '../entities'
import { walkHtml } from '../tokenizer'
import { XML_ATTRIBUTE } from './escape'
import { isExternalHref, posixDir, resolvePath, trimTrailing } from '../util'
import { doctypeEnd } from './wellFormed'
import type { DocumentMetaSpec } from './model'

export interface DocumentMetadata {
  language?: string
  dir?: 'ltr' | 'rtl' | 'auto'
  /** Raw XHTML `epub:prefix` declaration for epub:type vocabularies. */
  epubPrefix?: string
  documentTitle?: string
  htmlAttributes: Record<string, string>
  headAttributes: Record<string, string>
  bodyAttributes: Record<string, string>
  headMetadata: {
    name?: string
    property?: string
    httpEquiv?: string
    content?: string
    refines?: string
    scheme?: string
    attributes?: Record<string, string>
  }[]
  headLinks: {
    href: string
    rel?: string
    media?: string
    type?: string
    title?: string
    attributes?: Record<string, string>
  }[]
  stylesheetHrefs: string[]
  viewport?: string
  inlineStyles: {
    css: string
    media?: string
    type?: string
    title?: string
    attributes?: Record<string, string>
  }[]
  /** Source uses a legacy XHTML 1.0/1.1 doctype that cannot pass through to EPUB3. */
  legacyXhtml: boolean
  /** Elements outside Spine's semantic Block model. */
  unmodeledFeatures: string[]
  /** Archive paths and URLs of the pictures, media and frames it shows. */
  mediaHrefs: string[]
  /** Archive paths and URLs it links to, stylesheets included. */
  linkHrefs: string[]
}

/** The document with an EPUB3 doctype, and declared as the UTF-8 it will be. */
export function withHtml5Doctype(source: string): string {
  const [start, end] = doctypeRange(source) ?? [0, 0]
  return declaredAsUtf8(`${source.slice(0, start)}<!DOCTYPE html>${source.slice(end)}`)
}

/** A normalized document is written as UTF-8, whatever the source declared. */
export function asUtf8(meta: DocumentMetaSpec): DocumentMetaSpec {
  if (meta.httpEquiv?.toLowerCase() === 'content-type') {
    return { ...meta, content: meta.content?.replace(/(charset\s?=\s?)[^;\s]+/i, '$1utf-8') }
  }
  if (meta.attributes?.charset) {
    return { ...meta, attributes: { ...meta.attributes, charset: 'utf-8' } }
  }
  return meta
}

/** The document with the encoding it will be written in, in place of its own. */
export function declaredAsUtf8(source: string): string {
  const text = source.replace(/^(\s*<\?xml\s[^>]*?\sencoding\s*=\s*["'])[^"']*/i, '$1UTF-8')
  const [start, end] = metaCharset(text) ?? [0, 0]
  return end === 0 ? text : `${text.slice(0, start)}utf-8${text.slice(end)}`
}

/** Does the XML declaration name another encoding than Unicode? EPUB forbids that,
 *  even of a page that has no such letters. A `<meta>` has no say in XHTML. */
export const namesOldEncoding = (source: string): boolean =>
  /^\s*<\?xml\s[^>]{0,200}\sencoding\s*=\s*["'](?!utf-(?:8|16)["'])/i.test(source.slice(0, 400))

/** Where the doctype starts and ends. */
function doctypeRange(source: string): [number, number] | undefined {
  // The declaration belongs at the start of the document. Bound the scan so
  // hostile input cannot turn format detection into an unbounded search.
  const prefix = source.slice(0, 4096).toLowerCase()
  const start = prefix.indexOf('<!doctype')
  if (start === -1) return undefined
  const end = doctypeEnd(source, start)
  if (end !== -1) return [start, end]
  const gt = prefix.indexOf('>', start) // not valid XML
  return gt === -1 ? undefined : [start, gt + 1]
}

export function hasLegacyXhtmlDoctype(source: string): boolean {
  const range = doctypeRange(source)
  return range !== undefined && /xhtml 1\.[01]/i.test(source.slice(...range))
}

/** The CSS of a `<style>` (or a script), which XHTML may escape or put in a CDATA section. */
export function cssOf(raw: string): string {
  const [before, ...sections] = raw.split('<![CDATA[')
  const decode = (text: string) => decodeEntities(text.replaceAll(']]>', ''), false, true)
  return sections.reduce((css, section) => {
    const end = section.indexOf(']]>')
    return end === -1 ? css + section : css + section.slice(0, end) + decode(section.slice(end))
  }, decode(before))
}

/** The files of "a.png 1x, b.png 2x": a name may hold a comma, but not end with one. */
function srcsetFiles(srcset: string): string[] {
  const files: string[] = []
  let isSize = false // of the last file, which goes on to the next comma
  for (const word of srcset.split(/\s+/)) {
    if (isSize && !word.includes(',')) continue
    let from = isSize ? word.indexOf(',') : 0
    while (word[from] === ',') from++
    const name = trimTrailing(word.slice(from), ',')
    if (name !== '') files.push(name)
    isSize = name !== '' && !word.endsWith(',')
  }
  return files
}

export function extractDocumentMetadata(source: string, baseHref = ''): DocumentMetadata {
  const baseDir = baseHref ? posixDir(baseHref) : ''
  const linkRefs: DocumentMetadata['headLinks'] = []
  const seen = new Set<string>()
  let language: string | undefined
  let dir: DocumentMetadata['dir']
  let epubPrefix: string | undefined
  let viewport: string | undefined
  const inlineStyles: DocumentMetadata['inlineStyles'] = []
  let activeStyle: DocumentMetadata['inlineStyles'][number] | undefined
  const unmodeled = new Set<string>()
  const mediaRefs = new Set<string>()
  const linkOutRefs = new Set<string>()
  const unmodeledTags = new Set([
    'audio', 'base', 'canvas', 'embed', 'form', 'iframe', 'input', 'map', 'math', 'object',
    'noscript', 'picture', 'q', 'script', 'select', 'source', 'svg', 'template', 'textarea',
    'track', 'video',
  ])
  let inHead = false
  let documentBase: string | undefined
  let documentTitle = ''
  let inTitle = false
  let htmlAttributes: Record<string, string> = {}
  let headAttributes: Record<string, string> = {}
  let bodyAttributes: Record<string, string> = {}
  const headMetadata: DocumentMetadata['headMetadata'] = []
  const retainedAttributes = (attrs: Record<string, string>, omitted: Set<string>) =>
    Object.fromEntries(
      Object.entries(attrs).filter(
        ([name]) =>
          !omitted.has(name) &&
          XML_ATTRIBUTE.test(name) && // a stray quote parses as a name
          name !== 'xmlns' &&
          !name.startsWith('xmlns:') &&
          !name.includes(':'),
      ),
    )
  const unexpectedAttributes = (attrs: Record<string, string>, allowed: Set<string>): string[] =>
    Object.keys(attrs).filter(
      (name) => !allowed.has(name) && name !== 'xmlns' && !name.startsWith('xmlns:'),
    )

  walkHtml(source, {
    onStart(tag, attrs) {
      if (unmodeledTags.has(tag) || tag.includes(':')) unmodeled.add(tag)
      for (const name of ['src', 'poster', 'data']) if (attrs[name]) mediaRefs.add(attrs[name])
      if (attrs.srcset) for (const file of srcsetFiles(attrs.srcset)) mediaRefs.add(file)
      const target = attrs.href ?? attrs['xlink:href']
      if (target && (tag === 'image' || tag === 'use')) mediaRefs.add(target)
      if (target && (tag === 'a' || tag === 'area' || tag === 'link')) linkOutRefs.add(target)
      if (tag === 'html') {
        language = attrs['xml:lang'] || attrs.lang || undefined
        epubPrefix = attrs['epub:prefix'] || undefined
        const value = (attrs.dir ?? '').toLowerCase()
        if (value === 'ltr' || value === 'rtl' || value === 'auto') dir = value
        htmlAttributes = retainedAttributes(
          attrs,
          new Set(['xml:lang', 'lang', 'dir', 'epub:prefix']),
        )
        if (unexpectedAttributes(attrs, new Set(['xml:lang', 'lang', 'dir', 'epub:prefix'])).some(
          (name) => name.includes(':'),
        )) unmodeled.add('html attributes')
        return
      }
      if (tag === 'head') {
        inHead = true
        headAttributes = retainedAttributes(attrs, new Set())
        if (unexpectedAttributes(attrs, new Set()).some((name) => name.includes(':'))) {
          unmodeled.add('head attributes')
        }
        return
      }
      if (tag === 'body') {
        bodyAttributes = retainedAttributes(attrs, new Set())
        if (unexpectedAttributes(attrs, new Set()).some((name) => name.includes(':'))) {
          unmodeled.add('body attributes')
        }
      }
      if (!inHead) return
      if (tag === 'title') {
        inTitle = true
        return
      }
      if (tag === 'base' && documentBase === undefined && attrs.href) {
        documentBase = attrs.href
        return
      }
      if (tag === 'meta' && (attrs.name ?? '').toLowerCase() === 'viewport') {
        viewport = attrs.content || undefined
        if (unexpectedAttributes(attrs, new Set(['name', 'content'])).length > 0) {
          unmodeled.add('viewport attributes')
        }
        return
      }
      if (tag === 'meta') {
        const extraAttributes = retainedAttributes(
          attrs,
          new Set(['name', 'property', 'http-equiv', 'content', 'refines', 'scheme']),
        )
        headMetadata.push({
          name: attrs.name || undefined,
          property: attrs.property || undefined,
          httpEquiv: attrs['http-equiv'] || undefined,
          content: attrs.content || undefined,
          refines: attrs.refines || undefined,
          scheme: attrs.scheme || undefined,
          ...(Object.keys(extraAttributes).length > 0 ? { attributes: extraAttributes } : {}),
        })
        if (unexpectedAttributes(
          attrs,
          new Set(['name', 'property', 'http-equiv', 'content', 'refines', 'scheme']),
        ).some((name) => name.includes(':'))) unmodeled.add('meta attributes')
        return
      }
      if (tag === 'style') {
        const extraAttributes = retainedAttributes(attrs, new Set(['media', 'type', 'title']))
        activeStyle = {
          css: '',
          media: attrs.media || undefined,
          type: attrs.type || undefined,
          ...(attrs.title ? { title: attrs.title } : {}),
          ...(Object.keys(extraAttributes).length > 0 ? { attributes: extraAttributes } : {}),
        }
        if (
          unexpectedAttributes(attrs, new Set(['media', 'type', 'title'])).some((name) => name.includes(':'))
        ) {
          unmodeled.add('style attributes')
        }
        return
      }
      if (tag !== 'link') return
      const rels = (attrs.rel ?? '')
        .toLowerCase()
        .split(/[\t\n\r\f ]+/u)
        .filter(Boolean)
      const href = attrs.href ?? ''
      if (href === '') {
        unmodeled.add(`link:${rels.join(' ') || 'unknown'}`)
        return
      }
      if (
        unexpectedAttributes(attrs, new Set(['rel', 'href', 'media', 'type', 'title'])).some(
          (name) => name.includes(':'),
        )
      ) {
        unmodeled.add('stylesheet link attributes')
      }
      const extraAttributes = retainedAttributes(
        attrs,
        new Set(['rel', 'href', 'media', 'type', 'title']),
      )
      linkRefs.push({
        href,
        rel: attrs.rel || undefined,
        media: attrs.media || undefined,
        type: attrs.type || undefined,
        title: attrs.title || undefined,
        ...(Object.keys(extraAttributes).length > 0 ? { attributes: extraAttributes } : {}),
      })
    },
    onEnd(tag) {
      if (tag === 'style' && activeStyle) {
        activeStyle.css = cssOf(activeStyle.css)
        inlineStyles.push(activeStyle)
        activeStyle = undefined
      }
      if (tag === 'title') inTitle = false
      if (tag === 'head') inHead = false
    },
    onText(raw) {
      if (activeStyle) activeStyle.css += raw
      if (inTitle) documentTitle += raw
    },
  })

  const resolveDocumentHref = (href: string): string => {
    if (isExternalHref(href) || href.startsWith('#')) return href
    if (documentBase && isExternalHref(documentBase)) {
      try {
        return new URL(href, documentBase).href
      } catch {
        documentBase = '' // none at all
      }
    }
    if (href.startsWith('/')) return resolvePath('', href)
    if (!documentBase) return baseHref ? resolvePath(baseDir, href) : href
    const resolvedBase = resolvePath(documentBase.startsWith('/') ? '' : baseDir, documentBase)
    const effectiveDir = documentBase.endsWith('/') ? resolvedBase : posixDir(resolvedBase)
    return resolvePath(effectiveDir, href)
  }

  const headLinks: DocumentMetadata['headLinks'] = []
  const stylesheetHrefs: string[] = []
  for (const link of linkRefs) {
    const resolved = resolveDocumentHref(link.href)
    headLinks.push({ ...link, href: resolved })
    const rels = (link.rel ?? '').toLowerCase().split(/[\t\n\r\f ]+/u).filter(Boolean)
    if (!rels.includes('stylesheet')) continue
    if (seen.has(resolved)) continue
    seen.add(resolved)
    stylesheetHrefs.push(resolved)
  }

  return {
    language,
    dir,
    epubPrefix,
    documentTitle: documentTitle.trim() || undefined,
    htmlAttributes,
    headAttributes,
    bodyAttributes,
    headMetadata,
    headLinks,
    stylesheetHrefs,
    viewport,
    inlineStyles,
    legacyXhtml: hasLegacyXhtmlDoctype(source),
    unmodeledFeatures: [...unmodeled],
    mediaHrefs: [...mediaRefs].map(resolveDocumentHref),
    linkHrefs: [...linkOutRefs].map(resolveDocumentHref),
  }
}
