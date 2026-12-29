// The addresses in a page: read, and changed where they stand, with nothing else of the page.
import { escapeAttr } from '../../escape'
import { tokenize } from '../../tokenizer'
import { isExternalHref, posixDir, relativizeHref, resolvePath } from '../../util'
import { encodeHref } from '../../write/escape'
import { UNTITLED } from '../metadata'

const NAMES = ['href', 'src', 'xlink:href', 'poster', 'data', 'srcset', 'style']
const ADDRESS = /(\s(?:href|src|xlink:href|poster|data|srcset|style)\s*=\s*)(?:"[^"]*"|'[^']*')/g
/** In a style. */
const URL_IN_STYLE = /(\burl\(\s*)("[^"\n]*"|'[^'\n]*'|[^\s"'()]+)(?=\s*\))|(@import\s+)("[^"\n]*"|'[^'\n]*')/gi

/** `change` gets each address as an archive path, or as it is if it leaves the book, and gives another one in the
 *  same form, undefined to leave it, or null to take it away. `to`: the page that they are written for, if it is another. */
export function changeLinks(source: string, from: string, change: (href: string, attribute: string, tag: string) => string | null | undefined, to = from): string {
  const given = source
  source = source.replace(/\r\n?/g, '\n') // as the tokenizer counts
  const folder = posixDir(from)
  const at = { from: 0, to: 0 }
  const parts: string[] = []
  let done = 0
  /** Undefined: it stays. */
  const next = (raw: string, attribute: string, tag: string): string | null | undefined => {
    const href = isExternalHref(raw) ? raw : raw.startsWith('#') ? from + raw : resolvePath(folder, raw)
    const other = change(href, attribute, tag)
    return other === undefined && to === from ? undefined : other === null ? null : relativeTo(other ?? href, to)
  }
  /** What is not there is left as it is. */
  const inStyle = (style: string): string =>
    style.replace(URL_IN_STYLE, (all, url: string | undefined, address: string | undefined, rule: string | undefined, imported: string | undefined) => {
      const given = (address ?? imported)!
      const quote = /^["']/.exec(given)?.[0] ?? ''
      const raw = quote ? given.slice(1, -1).trim() : given
      const href = raw === '' || /^(?:#|data:)/.test(raw) ? undefined : next(raw, 'style', '')
      return href == null ? all : `${url ?? rule}${quote}${href}${quote}`
    })
  /** Pictures for other screens: `a.png 2x, b.png 480w`. */
  const inSet = (set: string, tag: string): string => {
    if (set.includes('data:')) return set
    let isOther = false
    const all = set.split(/,\s+|,(?=[^,\s]+(?:\s|$))/).map((one) => {
      const [address, ...size] = one.trim().split(/\s+/)
      const href = address ? next(address, 'srcset', tag) : undefined
      isOther ||= href != null && href !== address
      return address ? [href ?? address, ...size].join(' ') : ''
    })
    return isOther ? all.filter(Boolean).join(', ') : set
  }
  let isStyle = false
  tokenize(source, {
    startTag(name_, attrs) {
      isStyle = name_ === 'style'
      if (!NAMES.some((name) => attrs[name] !== undefined)) return
      let isChanged = false
      const tag = source.slice(at.from, at.to).replace(ADDRESS, (all, name: string) => {
        const attribute = name.slice(0, name.indexOf('=')).trim()
        const raw = attrs[attribute]?.trim()
        if (!raw || (raw.startsWith('data:') && attribute !== 'style')) return all
        const isList = attribute === 'style' || attribute === 'srcset'
        const other = !isList ? next(raw, attribute, name_) : attribute === 'style' ? inStyle(raw) : inSet(raw, name_)
        if (other === undefined || (isList && other === raw)) return all
        isChanged = true
        return other === null ? '' : `${name}"${escapeAttr(other)}"`
      })
      if (!isChanged) return
      parts.push(source.slice(done, at.from), tag)
      done = at.to
    },
    endTag() {
      isStyle = false
    },
    text() {
      if (!isStyle) return
      const style = source.slice(at.from, at.to)
      const changed = inStyle(style)
      if (changed === style) return
      parts.push(source.slice(done, at.from), changed)
      done = at.to
    },
  }, { xml: true, at })
  return done === 0 ? given : parts.join('') + source.slice(done)
}

export const relativeTo = (href: string, baseHref: string): string => (isExternalHref(href) ? href : encodeHref(relativizeHref(href, baseHref)).replace(/ /g, '%20'))

/** For the reader: where chapters begin that have no title and stand behind others. */
export const untitledMeta = (hrefs: readonly string[]): { name: string; content: string }[] => (hrefs.length === 0 ? [] : [{ name: UNTITLED, content: hrefs.map((href) => encodeURI(href)).join(' ') }])

/** All ids of a page or a piece of one, in order. */
export function idsIn(source: string): string[] {
  const ids: string[] = []
  tokenize(source, {
    startTag(tag, attrs) {
      if (attrs['id']) ids.push(attrs['id'])
      else if (tag === 'a' && attrs['name']) ids.push(attrs['name'])
    },
    endTag() {},
    text() {},
  }, { xml: true })
  return ids
}
