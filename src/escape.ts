// XML escaping. We emit literal UTF-8 and escape only what XML requires, never named
// entities, which EPUB3 forbids beyond the five of XML.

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

export function escapeAttr(s: string): string {
  if (!/[&<>"\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/.test(s)) return s
  return stripIllegalXml(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}
