// XML escaping for the writer. We emit literal UTF-8 and escape ONLY the
// XML-required characters — never named entities (EPUB3 XHTML forbids them
// beyond the predefined five).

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
    out += ` ${name}="${escapeAttr(value)}"`
  }
  return out
}
