// XML escaping for the writer. We emit literal UTF-8 and escape ONLY the
// XML-required characters — never named entities (EPUB3 XHTML forbids them
// beyond the predefined five).
import { SpineError } from '../errors'

const XML_ATTRIBUTE = /^[A-Za-z_][A-Za-z0-9_.:-]*$/u
const OWNED_PREFIXED_ATTRIBUTES = new Set(['epub:type', 'xml:lang', 'xml:space'])

export function escapeText(s: string): string {
  if (!/[&<>]/.test(s)) return s
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function escapeAttr(s: string): string {
  if (!/[&<>"]/.test(s)) return s
  return s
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
