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
/** An entity XML does not define, though the XHTML 1 doctypes do. */
export const NAMED_ENTITY_ERROR = 'non-XML named entity'
const NON_XML_ENTITY = new RegExp('&(?!amp;|lt;|gt;|quot;|apos;|#)[a-zA-Z][a-zA-Z0-9._-]*;')

export function parseXmlLenient(source: string): XmlTree {
  const errors: string[] = []
  if (CONTROL_CHARS.test(source)) errors.push('illegal control characters')
  if (RAW_AMP.test(source)) errors.push('raw ampersand')
  if (NON_XML_ENTITY.test(source)) errors.push(NAMED_ENTITY_ERROR)

  let root: XElement | null = null
  const stack: XElement[] = []
  // How many open elements have each name, so a stray end tag is known to be
  // one without searching the stack.
  const open = new Map<string, number>()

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
        if (!selfClosing && (stack.length > 0 || el === root)) {
          stack.push(el)
          open.set(name, (open.get(name) ?? 0) + 1)
        }
      },
      endTag(name) {
        if (!open.get(name)) {
          errors.push(`stray end tag: ${name}`)
          return
        }
        if (stack[stack.length - 1].name !== name) errors.push(`mismatched end tag: ${name}`)
        for (;;) {
          const closed = stack.pop()!.name
          open.set(closed, open.get(closed)! - 1)
          if (closed === name) return
        }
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

// Depth-first, `el` included. Not recursive: nesting depth is the document's
// choice, and the call stack is not.
function* walk(el: XElement): Generator<XElement, void, undefined> {
  const pending = [el]
  for (let e = pending.pop(); e; e = pending.pop()) {
    yield e
    for (let i = e.children.length - 1; i >= 0; i--) pending.push(e.children[i])
  }
}

/** Depth-first descendants (including `el`) whose local name matches. */
export function elementsByLocal(el: XElement, local: string): XElement[] {
  const out: XElement[] = []
  for (const e of walk(el)) if (e.local === local) out.push(e)
  return out
}

/** Deep text content: direct text parts, then descendants'. */
export function textOf(el: XElement): string {
  let s = ''
  for (const e of walk(el)) s += e.textParts.join('')
  return s
}
