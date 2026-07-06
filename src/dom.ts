// Centralized DOM access. Uses the global DOMParser (native in browsers;
// node tests inject one from jsdom via globalThis.DOMParser).

function getDOMParser(): typeof DOMParser {
  const P = (globalThis as { DOMParser?: typeof DOMParser }).DOMParser
  if (!P) throw new Error('DOMParser is not available in this environment')
  return P
}

export function parseXml(source: string): Document {
  return new (getDOMParser())().parseFromString(source, 'application/xml')
}

export function parseHtml(source: string): Document {
  return new (getDOMParser())().parseFromString(source, 'text/html')
}

/**
 * DOMParser never throws on malformed XML — it returns a document containing
 * a <parsererror> element (as the root in Firefox/jsdom, nested in Chrome).
 * Returns the error text, or '' when the document parsed cleanly.
 */
export function xmlParseError(doc: Document): string {
  const root = doc.documentElement
  if (!root) return 'empty document'
  if (root.localName === 'parsererror') return firstLine(root.textContent)
  const nested = doc.getElementsByTagName('parsererror')
  if (nested.length > 0) return firstLine(nested[0].textContent)
  return ''
}

function firstLine(s: string | null): string {
  const line = (s ?? '').trim().split('\n', 1)[0]
  return line === '' ? 'xml parse error' : line
}

// Entities XML doesn't define but real-world OPF/NCX files use anyway.
// Mapped to numeric character references during sanitization.
const COMMON_ENTITIES: Record<string, number> = {
  nbsp: 160, shy: 173, copy: 169, reg: 174, deg: 176, middot: 183,
  laquo: 171, raquo: 187, iexcl: 161, iquest: 191, szlig: 223,
  ndash: 8211, mdash: 8212, lsquo: 8216, rsquo: 8217, sbquo: 8218,
  ldquo: 8220, rdquo: 8221, bdquo: 8222, dagger: 8224, Dagger: 8225,
  bull: 8226, hellip: 8230, prime: 8242, Prime: 8243, euro: 8364,
  trade: 8482, times: 215, divide: 247,
  agrave: 224, aacute: 225, acirc: 226, atilde: 227, auml: 228, aring: 229,
  aelig: 230, ccedil: 231, egrave: 232, eacute: 233, ecirc: 234, euml: 235,
  igrave: 236, iacute: 237, icirc: 238, iuml: 239, ntilde: 241,
  ograve: 242, oacute: 243, ocirc: 244, otilde: 245, ouml: 246, oslash: 248,
  ugrave: 249, uacute: 250, ucirc: 251, uuml: 252, yacute: 253,
}

const XML_PREDEFINED = new Set(['amp', 'lt', 'gt', 'quot', 'apos'])

// Control characters that are not legal anywhere in an XML 1.0 document.
const XML_ILLEGAL_CHARS = new RegExp('[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F]', 'g')

/**
 * Repair the malformations that dominate real-world OPF/NCX files: control
 * characters, raw ampersands, and HTML-only named entities. Purely textual —
 * does not attempt to fix structural problems like unclosed tags.
 */
export function sanitizeXml(source: string): string {
  return source
    .replace(XML_ILLEGAL_CHARS, '')
    .replace(/&(#x[0-9a-fA-F]+;|#[0-9]+;|[a-zA-Z][a-zA-Z0-9._-]*;)?/g, (_m, ent: string | undefined) => {
      if (!ent) return '&amp;' // bare ampersand
      if (ent[0] === '#') return '&' + ent // numeric reference, keep
      const name = ent.slice(0, -1)
      if (XML_PREDEFINED.has(name)) return '&' + ent
      const cp = COMMON_ENTITIES[name]
      if (cp !== undefined) return '&#' + cp + ';'
      return '&amp;' + ent // unknown named entity → render literally
    })
}

export interface XmlResult {
  doc: Document
  /** True when the source only parsed after sanitization. */
  recovered: boolean
  /** Non-empty when the source failed to parse even after sanitization. */
  error: string
}

/** Parse XML, retrying through sanitizeXml on failure. Never throws. */
export function parseXmlSafe(source: string): XmlResult {
  let doc = parseXml(source)
  const firstError = xmlParseError(doc)
  if (!firstError) return { doc, recovered: false, error: '' }
  doc = parseXml(sanitizeXml(source))
  if (!xmlParseError(doc)) return { doc, recovered: true, error: '' }
  return { doc, recovered: false, error: firstError }
}
