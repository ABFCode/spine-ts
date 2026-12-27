// Strict XML check for documents that are kept as they are. The parser reads
// leniently and hides the errors that make a reading app refuse a page, so
// this follows XML 1.0 and its namespaces strictly. One pass, no recursion.
import { NAMED_ENTITIES } from '../entities'

const S = '[ \\t\\r\\n]'
const START =
  'A-Z_a-z\\u00c0-\\u00d6\\u00d8-\\u00f6\\u00f8-\\u02ff\\u0370-\\u037d\\u037f-\\u1fff\\u200c\\u200d\\u2070-\\u218f' +
  '\\u2c00-\\u2fef\\u3001-\\ud7ff\\uf900-\\ufdcf\\ufdf0-\\ufffd\\u{10000}-\\u{effff}'
const PART = `[${START}][${START}.0-9\\u00b7\\u0300-\\u036f\\u203f\\u2040-]*`
const NAME = `${PART}(?::${PART})?`
const LITERAL = `(?:"[^"]*"|'[^']*')`
const sticky = (pattern: string) => new RegExp(pattern, 'uy')

const DECLARATION = sticky(
  `<\\?xml${S}+version${S}*=${S}*["']1\\.0["'](?:${S}+encoding${S}*=${S}*["'][A-Za-z][A-Za-z0-9._-]*["'])?` +
    `(?:${S}+standalone${S}*=${S}*["'](?:yes|no)["'])?${S}*\\?>`,
)
const INSTRUCTION = sticky(`<\\?(?![xX][mM][lL](?:${S}|\\?))${PART}(?=${S}|\\?>)`)
const DOCTYPE = sticky(`<!DOCTYPE${S}+${NAME}(?:${S}+(?:SYSTEM|PUBLIC${S}+${LITERAL})${S}+${LITERAL})?${S}*`)
const DOCTYPE_END = sticky(`\\]${S}*>`)
const SUBSET_PIECE = sticky(`[^\\]"']+|${LITERAL}`)
const OPEN = sticky(`<(${NAME})`)
const ATTRIBUTE = sticky(`${S}+(${NAME})${S}*=${S}*(["'])`)
const OPEN_END = sticky(`${S}*(/?)>`)
const CLOSE = sticky(`</(${NAME})${S}*>`)
const REFERENCE = sticky(`&(?:#([0-9]+)|#x([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*));`)
const ILLEGAL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/
const HALF_PAIR = /\p{Cs}/u
const isIllegal = (text: string): boolean => ILLEGAL.test(text) || (/[\ud800-\udfff]/.test(text) && HALF_PAIR.test(text))
const XML_NAMESPACE = 'http://www.w3.org/XML/1998/namespace'
const XML_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos'])

function matchAt(pattern: RegExp, source: string, at: number): RegExpExecArray | null {
  pattern.lastIndex = at
  return pattern.exec(source)
}

/** Where the doctype that starts at `at` ends, or -1 if it is not valid XML. */
export function doctypeEnd(source: string, at: number): number {
  if (!matchAt(DOCTYPE, source, at)) return -1
  let i = DOCTYPE.lastIndex
  if (source[i] === '>') return i + 1
  if (source[i] !== '[') return -1
  i++
  while (matchAt(SUBSET_PIECE, source, i)) i = SUBSET_PIECE.lastIndex
  return matchAt(DOCTYPE_END, source, i) ? DOCTYPE_END.lastIndex : -1
}

const NONE: readonly string[] = []

/** Can readers open this document as it is? They parse it as strict XML. */
export function isWellFormed(source: string, allowHtmlEntities: boolean): boolean {
  if (isIllegal(source)) return false

  const referencesOk = (text: string): boolean => {
    for (let at = text.indexOf('&'); at !== -1; at = text.indexOf('&', at + 1)) {
      const match = matchAt(REFERENCE, text, at)
      if (!match) return false
      const [, decimal, hex, name] = match
      if (name !== undefined) {
        if (!XML_ENTITIES.has(name) && !(allowHtmlEntities && Object.hasOwn(NAMED_ENTITIES, name))) return false
        continue
      }
      const code = decimal ? Number(decimal) : parseInt(hex, 16)
      if (!(code <= 0x10ffff) || code === 0 || isIllegal(String.fromCodePoint(code))) return false
    }
    return true
  }

  // Open elements, each with the prefixes it declares; and how often each
  // prefix is declared at this point.
  const open: { name: string; prefixes: readonly string[] }[] = []
  const declared = new Map([['xml', 1]])
  const close = (prefixes: readonly string[]) => prefixes.forEach((prefix) => declared.set(prefix, declared.get(prefix)! - 1))
  let hasRoot = false
  let hasDoctype = false

  let i = source.startsWith('\ufeff') ? 1 : 0
  if (matchAt(DECLARATION, source, i)) i = DECLARATION.lastIndex
  while (i < source.length) {
    const lt = source.indexOf('<', i)
    const text = source.slice(i, lt === -1 ? source.length : lt)
    if (open.length === 0 ? /[^ \t\r\n]/.test(text) : text.includes(']]>') || !referencesOk(text)) return false
    if (lt === -1) break
    i = lt

    if (source.startsWith('<!--', i)) {
      const end = source.indexOf('--', i + 4)
      if (end === -1 || source[end + 2] !== '>') return false
      i = end + 3
    } else if (source.startsWith('<![CDATA[', i)) {
      const end = source.indexOf(']]>', i)
      if (end === -1 || open.length === 0) return false
      i = end + 3
    } else if (source.startsWith('<!', i)) {
      const end = doctypeEnd(source, i)
      if (end === -1 || hasDoctype || hasRoot) return false
      hasDoctype = true
      i = end
    } else if (source.startsWith('<?', i)) {
      const end = matchAt(INSTRUCTION, source, i) ? source.indexOf('?>', i) : -1
      if (end === -1) return false
      i = end + 2
    } else if (source.startsWith('</', i)) {
      const element = open.pop()
      if (!element || matchAt(CLOSE, source, i)?.[1] !== element.name) return false
      close(element.prefixes)
      i = CLOSE.lastIndex
    } else {
      const name = matchAt(OPEN, source, i)?.[1]
      if (name === undefined || (open.length === 0 && hasRoot)) return false
      hasRoot = true
      i = OPEN.lastIndex
      if (source.charCodeAt(i) === 62 && !name.includes(':')) {
        open.push({ name, prefixes: NONE }) // `<p>`: most of them
        i++
        continue
      }
      const names = new Set<string>()
      const prefixes: string[] = []
      for (let match = matchAt(ATTRIBUTE, source, i); match; match = matchAt(ATTRIBUTE, source, i)) {
        const from = ATTRIBUTE.lastIndex
        const end = source.indexOf(match[2], from)
        const value = source.slice(from, end)
        if (end === -1 || names.has(match[1]) || value.includes('<') || !referencesOk(value)) return false
        names.add(match[1])
        if (match[1].startsWith('xmlns:')) {
          const prefix = match[1].slice(6)
          if (value === '' || prefix === 'xmlns' || (prefix === 'xml') !== (value === XML_NAMESPACE)) return false
          prefixes.push(prefix)
          declared.set(prefix, (declared.get(prefix) ?? 0) + 1)
        }
        i = end + 1
      }
      for (const used of [name, ...names]) {
        const colon = used.indexOf(':')
        if (colon !== -1 && !used.startsWith('xmlns:') && !declared.get(used.slice(0, colon))) return false
      }
      const end = matchAt(OPEN_END, source, i)
      if (!end) return false
      i = OPEN_END.lastIndex
      if (end[1]) close(prefixes)
      else open.push({ name, prefixes })
    }
  }
  return hasRoot && open.length === 0
}
