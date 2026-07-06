// Tiny XML tree for the small metadata documents (container.xml, OPF, NCX,
// encryption.xml). Parses leniently — recovering from mismatched/unclosed
// tags, raw ampersands, and HTML-only entities — and reports what it
// recovered from so callers can warn. Content documents never build trees;
// they stream through the tokenizer directly.
import { tokenize } from './tokenizer'

export interface XElement {
  /** Name as written (XML names are case-sensitive). */
  name: string
  /** Name with any namespace prefix stripped, case preserved. */
  local: string
  attrs: Record<string, string>
  children: XElement[]
  /** Direct text content pieces, in document order. */
  textParts: string[]
}

export interface XmlTree {
  root: XElement | null
  /** Non-empty when the document needed recovery (still parsed best-effort). */
  errors: string[]
}

function stripPrefix(name: string): string {
  const i = name.indexOf(':')
  return i === -1 ? name : name.slice(i + 1)
}

// Cheap syntax checks that the lenient tokenizer absorbs silently but a
// caller may want to warn about.
const CONTROL_CHARS = new RegExp('[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F]')
const RAW_AMP = new RegExp('&(?![a-zA-Z][a-zA-Z0-9._-]*;|#[0-9]+;|#[xX][0-9a-fA-F]+;)')
const NON_XML_ENTITY = new RegExp('&(?!amp;|lt;|gt;|quot;|apos;|#)[a-zA-Z][a-zA-Z0-9._-]*;')

export function parseXmlLenient(source: string): XmlTree {
  const errors: string[] = []
  if (CONTROL_CHARS.test(source)) errors.push('illegal control characters')
  if (RAW_AMP.test(source)) errors.push('raw ampersand')
  if (NON_XML_ENTITY.test(source)) errors.push('non-XML named entity')

  let root: XElement | null = null
  const stack: XElement[] = []

  tokenize(
    source,
    {
      startTag(name, attrs, selfClosing) {
        const el: XElement = {
          name,
          local: stripPrefix(name),
          attrs,
          children: [],
          textParts: [],
        }
        if (stack.length === 0) {
          if (!root) root = el
          else errors.push('multiple root elements')
        } else {
          stack[stack.length - 1].children.push(el)
        }
        if (!selfClosing && (stack.length > 0 || el === root)) stack.push(el)
      },
      endTag(name) {
        for (let k = stack.length - 1; k >= 0; k--) {
          if (stack[k].name === name) {
            if (k !== stack.length - 1) errors.push(`mismatched end tag: ${name}`)
            stack.length = k
            return
          }
        }
        errors.push(`stray end tag: ${name}`)
      },
      text(data) {
        if (stack.length > 0) stack[stack.length - 1].textParts.push(data)
      },
    },
    { xml: true },
  )

  if (stack.length > 0) errors.push(`unclosed element: ${stack[stack.length - 1].name}`)
  if (!root) errors.push('no root element')
  return { root, errors }
}

/** First attribute whose prefix-stripped name matches `local` (exact case). */
export function attr(el: XElement, local: string): string {
  for (const key of Object.keys(el.attrs)) {
    if (stripPrefix(key) === local) return el.attrs[key]
  }
  return ''
}

export function childByLocal(el: XElement, local: string): XElement | undefined {
  for (const c of el.children) if (c.local === local) return c
  return undefined
}

export function childrenByLocal(el: XElement, local: string): XElement[] {
  return el.children.filter((c) => c.local === local)
}

/** Depth-first descendants (including `el`) whose local name matches. */
export function elementsByLocal(el: XElement, local: string): XElement[] {
  const out: XElement[] = []
  const visit = (e: XElement) => {
    if (e.local === local) out.push(e)
    for (const c of e.children) visit(c)
  }
  visit(el)
  return out
}

/** Deep text content: direct text parts, then descendants'. */
export function textOf(el: XElement): string {
  let s = el.textParts.join('')
  for (const c of el.children) s += textOf(c)
  return s
}
