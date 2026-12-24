// META-INF/encryption.xml handling. An encryption.xml does NOT necessarily
// mean DRM: many EPUBs use it solely for font obfuscation, which does not
// affect content parsing. Real DRM encrypts spine documents, which makes the
// book unreadable — that case must fail loudly, not produce garbage.
import { parseXmlLenient, childrenByLocal, elementsByLocal, attr } from './minidom'
import { decodeHrefPath, posixClean } from './util'
import type { Archive } from './container'

export const ENCRYPTION_PATH = 'META-INF/encryption.xml'

// Font-obfuscation algorithms (IDPF and Adobe). Resources mangled with these
// are fonts, not DRM-protected content.
const FONT_OBFUSCATION = new Set([
  'http://www.idpf.org/2008/embedding',
  'http://ns.adobe.com/pdf/enc#RC',
])

export interface EncryptedEntry {
  /** Archive-root-relative cleaned path of the encrypted resource. */
  uri: string
  algorithm: string
}

/** Parse encryption.xml into (uri, algorithm) entries. Empty if absent/unreadable. */
export function parseEncryption(archive: Archive): EncryptedEntry[] {
  const xml = archive.text(ENCRYPTION_PATH)
  if (xml === undefined) return []
  const { root } = parseXmlLenient(xml)
  if (!root) return []
  const out: EncryptedEntry[] = []
  for (const ed of elementsByLocal(root, 'EncryptedData')) {
    // its own children only: one inside another must not be read again and again
    const algorithm = childrenByLocal(ed, 'EncryptionMethod')
      .map((el) => attr(el, 'Algorithm'))
      .find((v) => v !== '') ?? ''
    const uri = childrenByLocal(ed, 'CipherData')
      .flatMap((el) => childrenByLocal(el, 'CipherReference'))
      .map((el) => attr(el, 'URI'))
      .find((v) => v !== '') ?? ''
    if (uri) {
      out.push({ uri: posixClean(decodeHrefPath(uri).replace(/^\//, '')), algorithm })
    }
  }
  return out
}

/** Entries that are actual encryption, not font obfuscation. */
export function nonFontEncrypted(entries: EncryptedEntry[]): EncryptedEntry[] {
  return entries.filter((e) => !FONT_OBFUSCATION.has(e.algorithm))
}
