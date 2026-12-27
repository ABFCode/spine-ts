// XML escaping for the writer. We emit literal UTF-8 and escape ONLY the
// XML-required characters — never named entities (EPUB3 XHTML forbids them
// beyond the predefined five).
import { SpineError } from '../errors'
import { isExternalHref } from '../util'

export const XML_ATTRIBUTE = /^[A-Za-z_][A-Za-z0-9_.:-]*$/u
const OWNED_PREFIXED_ATTRIBUTES = new Set(['epub:type', 'xml:lang', 'xml:space'])

// Characters XML 1.0 cannot contain in any form, escaped or not. One of them
// makes the whole document unreadable, and none of them is visible text.
const ILLEGAL_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g

export function stripIllegalXml(s: string): string {
  return s.replace(ILLEGAL_XML, '')
}

export function escapeText(s: string): string {
  if (!/[&<>\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(s)) return s
  return stripIllegalXml(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** CSS or a script inside XHTML: `>` stays, as in `a > b`. XML reads both alike, but some
 *  reading apps, such as KOReader, take what stands there as it is. */
export const escapeCss = (css: string): string =>
  stripIllegalXml(css).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\]\]>/g, ']]&gt;')

export function escapeAttr(s: string): string {
  if (!/[&<>"\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(s)) return s
  return stripIllegalXml(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** Render an attribute string from (name, value) pairs, skipping undefined. */
export function attrs(pairs: [string, string | undefined][]): string {
  let out = ''
  for (const [name, value] of pairs) {
    if (value === undefined) continue
    const lower = name.toLowerCase()
    if (
      !XML_ATTRIBUTE.test(name) ||
      lower === 'xmlns' ||
      lower.startsWith('xmlns:') ||
      (lower.includes(':') && !OWNED_PREFIXED_ATTRIBUTES.has(lower))
    ) {
      throw new SpineError('invalid_spec', `invalid epub spec: attribute name is not safe XML: ${name}`)
    }
    out += ` ${name}="${escapeAttr(value)}"`
  }
  return out
}

/**
 * Escape the path of a canonical href for use in markup: the inverse of
 * decodeHrefPath, which leaves only `#`, `?` and `:` escaped. The fragment is
 * kept as it is.
 */
export function encodeHref(href: string): string {
  if (isExternalHref(href)) return href
  const hash = href.indexOf('#')
  const path = hash === -1 ? href : href.slice(0, hash)
  const encoded = path.replace(/%(?!23|3a|3f)|[\u0000-\u0020"<>[\\\]^`{|}\u007f]/gi, (c) =>
    '%' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
  return hash === -1 ? encoded : encoded + href.slice(hash)
}
