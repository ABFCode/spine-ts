// Writer-only XHTML head/feature scan. Keeping this out of the parser entry
// preserves the parser bundle boundary while bookToSpec can still recover
// attachment metadata before rebuilding a document through the Block model.
import { walkHtml } from '../tokenizer'
import { posixDir, resolvePath } from '../util'

export interface DocumentMetadata {
  language?: string
  dir?: 'ltr' | 'rtl' | 'auto'
  /** Raw XHTML `epub:prefix` declaration for epub:type vocabularies. */
  epubPrefix?: string
  stylesheetHrefs: string[]
  viewport?: string
  inlineStyles: { css: string; media?: string; type?: string }[]
  /** Elements outside Spine's semantic Block model. */
  unmodeledFeatures: string[]
}

export function extractDocumentMetadata(source: string, baseHref = ''): DocumentMetadata {
  const baseDir = baseHref ? posixDir(baseHref) : ''
  const stylesheetHrefs: string[] = []
  const seen = new Set<string>()
  let language: string | undefined
  let dir: DocumentMetadata['dir']
  let epubPrefix: string | undefined
  let viewport: string | undefined
  const inlineStyles: DocumentMetadata['inlineStyles'] = []
  let activeStyle: DocumentMetadata['inlineStyles'][number] | undefined
  const unmodeled = new Set<string>()
  const unmodeledTags = new Set([
    'audio', 'canvas', 'embed', 'form', 'iframe', 'input', 'math', 'object',
    'picture', 'script', 'select', 'source', 'svg', 'textarea', 'track', 'video',
  ])
  let inHead = false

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
      if (tag === 'meta' && (attrs.name ?? '').toLowerCase() === 'viewport') {
        viewport = attrs.content || undefined
        return
      }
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
      const resolved = baseHref && !href.startsWith('#') ? resolvePath(baseDir, href) : href
      if (!seen.has(resolved)) {
        seen.add(resolved)
        stylesheetHrefs.push(resolved)
      }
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

  return {
    language,
    dir,
    epubPrefix,
    stylesheetHrefs,
    viewport,
    inlineStyles,
    unmodeledFeatures: [...unmodeled],
  }
}

export function extractStylesheetHrefs(source: string, baseHref = ''): string[] {
  return extractDocumentMetadata(source, baseHref).stylesheetHrefs
}
