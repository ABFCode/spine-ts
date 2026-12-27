// Tiny XML tree for the small metadata documents (container.xml, OPF, NCX,
// encryption.xml). Parses leniently — recovering from mismatched/unclosed
// tags, raw ampersands, and HTML-only entities — and reports what it
// recovered from so callers can warn. Content documents never build trees;
// they stream through the tokenizer directly.
import { resolveSubset } from './doctype'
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
  /** For each of `textParts`, how many `children` come before it. */
  textAt: number[]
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
  source = resolveSubset(source)
  const errors: string[] = []
  if (CONTROL_CHARS.test(source)) errors.push('illegal control characters')
  const hasReferences = source.includes('&')
  if (hasReferences && RAW_AMP.test(source)) errors.push('raw ampersand')
  if (hasReferences && NON_XML_ENTITY.test(source)) errors.push('non-XML named entity')

  let root: XElement | null = null
  const stack: XElement[] = []
  // How many open elements have each name, so a stray end tag is known to be
  // one without searching the stack. Counted from the first tag out of place:
  // most files have none.
  let open: Map<string, number> | undefined
  const count = (name: string, by: number) => open?.set(name, (open.get(name) ?? 0) + by)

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
          textAt: [],
        }
        if (stack.length === 0) {
          if (!root) root = el
          else errors.push('multiple root elements')
        } else {
          stack[stack.length - 1].children.push(el)
        }
        if (!selfClosing && (stack.length > 0 || el === root)) {
          stack.push(el)
          count(name, 1)
        }
      },
      endTag(name) {
        if (stack.length > 0 && stack[stack.length - 1].name === name) {
          stack.pop()
          count(name, -1)
          return
        }
        if (!open) {
          open = new Map()
          for (const el of stack) count(el.name, 1)
        }
        if (!open.get(name)) {
          errors.push(`stray end tag: ${name}`)
          return
        }
        errors.push(`mismatched end tag: ${name}`)
        for (;;) {
          const closed = stack.pop()!.name
          count(closed, -1)
          if (closed === name) return
        }
      },
      text(data) {
        if (stack.length === 0) return
        const el = stack[stack.length - 1]
        el.textParts.push(data)
        el.textAt.push(el.children.length)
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
  for (const key in el.attrs) {
    if (key === local || (key.length > local.length && stripPrefix(key) === local)) return el.attrs[key]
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
/** Those (including `el`) whose local name matches. */
export function elementsByLocal(el: XElement, local: string): XElement[] {
  const out: XElement[] = []
  const pending = [el]
  while (pending.length > 0) {
    const e = pending.pop()!
    if (e.local === local) out.push(e)
    for (let i = e.children.length - 1; i >= 0; i--) pending.push(e.children[i])
  }
  return out
}

/** Deep text content, in document order. */
export function textOf(el: XElement): string {
  let s = ''
  const open = [{ el, child: 0, text: 0 }]
  for (let at = open[0]; at; at = open[open.length - 1]) {
    for (; at.text < at.el.textParts.length && at.el.textAt[at.text] <= at.child; at.text++) s += at.el.textParts[at.text]
    if (at.child === at.el.children.length) open.pop()
    else open.push({ el: at.el.children[at.child++], child: 0, text: 0 })
  }
  return s
}
