// A doctype with declarations inside: `<!DOCTYPE html [ <!ENTITY pub "Acme"> ]>`.
// HTML knows no such thing and ends the doctype at the first `>`.

/** The document without them, and with the entities they define filled in. */
export function resolveSubset(source: string): string {
  const head4k = source.slice(0, 4096)
  const start = head4k.includes('[') ? /<!DOCTYPE[^<>[]*\[/i.exec(head4k) : null
  if (!start || source.slice(0, start.index).includes('<html')) return source
  const from = start.index + start[0].length
  const piece = /"[^"]*"|'[^']*'|<!--|\]/g
  piece.lastIndex = from
  let to = -1
  for (let m = piece.exec(source); m; m = piece.exec(source)) {
    if (m[0] === ']') {
      to = m.index
      break
    }
    if (m[0] !== '<!--') continue
    const end = source.indexOf('-->', m.index)
    if (end === -1) break
    piece.lastIndex = end
  }
  const end = to === -1 ? -1 : source.indexOf('>', to)
  if (end === -1) return source

  // Plain text only: no entity inside another, and no markup.
  const values = new Map<string, string>()
  for (const [, name, a, b] of source.slice(from, to).matchAll(/<!ENTITY\s+([\w.-]+)\s+(?:"([^"<%]*)"|'([^'<%]*)')\s*>/g)) {
    const value = a ?? b
    // `&#38;#160;` is how XML writes `&#160;` here. The five of XML itself mean
    // the same with or without a declaration.
    if (!values.has(name) && !/&(?!#)/.test(value) && !/^(?:amp|lt|gt|quot|apos)$/.test(name)) values.set(name, value.replace(/&#(?:38|x26);(?=#)/gi, '&'))
  }
  const head = source.slice(0, start.index) + start[0].slice(0, -1) + '>'
  const rest = source.slice(end + 1)
  if (values.size === 0) return head + rest
  let room = source.length + 10_000 // a few entities must not blow up the page
  return head + rest.replace(/&([\w.-]+);/g, (whole, name: string) => {
    const value = values.get(name)
    if (value === undefined || (room -= value.length) < 0) return whole
    return value
  })
}
