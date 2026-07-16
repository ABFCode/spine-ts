// Writer-only XHTML head/feature scan. Keeping this out of the parser entry
// preserves the parser bundle boundary while bookToSpec can still recover
// attachment metadata before rebuilding a document through the Block model.
import { walkHtml } from '../tokenizer'
import { isExternalHref, posixClean, posixDir, resolvePath } from '../util'

export interface DocumentMetadata {
  language?: string
  dir?: 'ltr' | 'rtl' | 'auto'
  /** Raw XHTML `epub:prefix` declaration for epub:type vocabularies. */
  epubPrefix?: string
  stylesheetHrefs: string[]
  viewport?: string
  inlineStyles: { css: string; media?: string; type?: string }[]
  /** Source uses a legacy XHTML 1.0/1.1 doctype that cannot pass through to EPUB3. */
  legacyXhtml: boolean
  /** Elements outside Spine's semantic Block model. */
  unmodeledFeatures: string[]
}

function hasLegacyXhtmlDoctype(source: string): boolean {
  // The declaration belongs at the start of the document. Bound the scan so
  // hostile input cannot turn format detection into an unbounded search.
  const prefix = source.slice(0, 4096).toLowerCase()
  const start = prefix.indexOf('<!doctype')
  if (start === -1) return false
  const end = prefix.indexOf('>', start + 9)
  if (end === -1) return false
  const declaration = prefix.slice(start, end)
  return declaration.includes('xhtml 1.0') || declaration.includes('xhtml 1.1')
}

export function extractDocumentMetadata(source: string, baseHref = ''): DocumentMetadata {
  const baseDir = baseHref ? posixDir(baseHref) : ''
  const stylesheetRefs: string[] = []
  const seen = new Set<string>()
  let language: string | undefined
  let dir: DocumentMetadata['dir']
  let epubPrefix: string | undefined
  let viewport: string | undefined
  const inlineStyles: DocumentMetadata['inlineStyles'] = []
  let activeStyle: DocumentMetadata['inlineStyles'][number] | undefined
  const unmodeled = new Set<string>()
  const unmodeledTags = new Set([
    'audio', 'base', 'canvas', 'embed', 'form', 'iframe', 'input', 'math', 'object',
    'noscript', 'picture', 'script', 'select', 'source', 'svg', 'template', 'textarea',
    'track', 'video',
  ])
  let inHead = false
  let documentBase: string | undefined

  walkHtml(source, {
    onStart(tag, attrs) {
      if (unmodeledTags.has(tag) || tag.includes(':')) unmodeled.add(tag)
      if (tag === 'html') {
        language = attrs['xml:lang'] || attrs.lang || undefined
        epubPrefix = attrs['epub:prefix'] || undefined
        const value = (attrs.dir ?? '').toLowerCase()
        if (value === 'ltr' || value === 'rtl' || value === 'auto') dir = value
        return
      }
      if (tag === 'head') {
        inHead = true
        return
      }
      if (!inHead) return
      if (tag === 'base' && documentBase === undefined && attrs.href) {
        documentBase = attrs.href
        return
      }
      if (tag === 'meta' && (attrs.name ?? '').toLowerCase() === 'viewport') {
        viewport = attrs.content || undefined
        return
      }
      if (tag === 'meta') return
      if (tag === 'style') {
        activeStyle = {
          css: '',
          media: attrs.media || undefined,
          type: attrs.type || undefined,
        }
        return
      }
      if (tag !== 'link') return
      const rels = (attrs.rel ?? '')
        .toLowerCase()
        .split(/[\t\n\r\f ]+/u)
        .filter(Boolean)
      const href = attrs.href ?? ''
      if (!rels.includes('stylesheet') || href === '') return
      stylesheetRefs.push(href)
    },
    onEnd(tag) {
      if (tag === 'style' && activeStyle) {
        inlineStyles.push(activeStyle)
        activeStyle = undefined
      }
      if (tag === 'head') inHead = false
    },
    onText(raw) {
      if (activeStyle) activeStyle.css += raw
    },
  })

  const resolveDocumentHref = (href: string): string => {
    if (isExternalHref(href) || href.startsWith('#')) return href
    if (documentBase && isExternalHref(documentBase)) {
      try {
        return new URL(href, documentBase).href
      } catch {
        return href
      }
    }
    if (href.startsWith('/')) return posixClean(href.slice(1))
    if (!documentBase) return baseHref ? resolvePath(baseDir, href) : href
    const resolvedBase = documentBase.startsWith('/')
      ? posixClean(documentBase.slice(1))
      : resolvePath(baseDir, documentBase)
    const effectiveDir = documentBase.endsWith('/') ? resolvedBase : posixDir(resolvedBase)
    return resolvePath(effectiveDir, href)
  }

  const stylesheetHrefs: string[] = []
  for (const href of stylesheetRefs) {
    const resolved = resolveDocumentHref(href)
    if (seen.has(resolved)) continue
    seen.add(resolved)
    stylesheetHrefs.push(resolved)
  }

  return {
    language,
    dir,
    epubPrefix,
    stylesheetHrefs,
    viewport,
    inlineStyles,
    legacyXhtml: hasLegacyXhtmlDoctype(source),
    unmodeledFeatures: [...unmodeled],
  }
}

export function extractStylesheetHrefs(source: string, baseHref = ''): string[] {
  return extractDocumentMetadata(source, baseHref).stylesheetHrefs
}
