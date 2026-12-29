// The addresses in a page: read, and changed where they stand, with nothing else of the page.
import { escapeAttr } from '../../escape'
import { tokenize } from '../../tokenizer'
import { isExternalHref, posixDir, relativizeHref, resolvePath } from '../../util'
import { encodeHref } from '../../write/escape'

const NAMES = ['href', 'src', 'xlink:href', 'poster', 'data']
const ADDRESS = /(\s(?:href|src|xlink:href|poster|data)\s*=\s*)(?:"[^"]*"|'[^']*')/g

/** `change` gets each address as an archive path, or as it is if it leaves the book, and gives another one in the
 *  same form, undefined to leave it, or null to take it away. `to`: the page that they are written for, if it is another. */
export function changeLinks(source: string, from: string, change: (href: string, attribute: string) => string | null | undefined, to = from): string {
  const given = source
  source = source.replace(/\r\n?/g, '\n') // as the tokenizer counts
  const folder = posixDir(from)
  const at = { from: 0, to: 0 }
  const parts: string[] = []
  let done = 0
  tokenize(source, {
    startTag(_, attrs) {
      if (!NAMES.some((name) => attrs[name] !== undefined)) return
      let isChanged = false
      const tag = source.slice(at.from, at.to).replace(ADDRESS, (all, name: string) => {
        const attribute = name.slice(0, name.indexOf('=')).trim()
        const raw = attrs[attribute]?.trim()
        if (!raw || raw.startsWith('data:')) return all
        const href = isExternalHref(raw) ? raw : raw.startsWith('#') ? from + raw : resolvePath(folder, raw)
        const next = change(href, attribute)
        if (next === undefined && to === from) return all
        isChanged = true
        if (next === null) return ''
        return `${name}"${escapeAttr(relativeTo(next ?? href, to))}"`
      })
      if (!isChanged) return
      parts.push(source.slice(done, at.from), tag)
      done = at.to
    },
    endTag() {},
    text() {},
  }, { xml: true, at })
  return done === 0 ? given : parts.join('') + source.slice(done)
}

export const relativeTo = (href: string, baseHref: string): string => (isExternalHref(href) ? href : encodeHref(relativizeHref(href, baseHref)))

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
