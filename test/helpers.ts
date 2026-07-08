// Synthetic EPUB construction for tests, using fflate's zipSync.
import { zipSync, strToU8 } from 'fflate'

// Intentionally hand-rolled: these tiny builders remain independent parser
// oracles so writer bugs cannot validate themselves through every test path.
export function makeZip(files: Record<string, string | Uint8Array>): Uint8Array {
  const entries: Record<string, Uint8Array> = {}
  for (const [name, content] of Object.entries(files)) {
    entries[name] = typeof content === 'string' ? strToU8(content) : content
  }
  return zipSync(entries)
}

export const CONTAINER_XML = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`

export function simpleOpf(title = 'Test Book'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="uid">
  <metadata>
    <dc:title>${title}</dc:title>
    <dc:creator>Tester</dc:creator>
    <dc:identifier id="uid">test-1</dc:identifier>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="c1"/>
  </spine>
</package>`
}

export const CHAPTER1 = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>Ch1</title></head>
<body>
  <h1>Chapter One</h1>
  <p>Hello world with <em>flair</em> here.</p>
</body>
</html>`

/** A minimal well-formed single-chapter EPUB; pass overrides to replace/add files. */
export function simpleEpub(overrides: Record<string, string | Uint8Array> = {}): Uint8Array {
  return makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': simpleOpf(),
    'OEBPS/chapter1.xhtml': CHAPTER1,
    ...overrides,
  })
}

/** Encode a string as UTF-16 with BOM (little- or big-endian). */
export function utf16Bytes(s: string, endian: 'le' | 'be'): Uint8Array {
  const le = Buffer.from(s, 'utf16le')
  if (endian === 'le') {
    return new Uint8Array([0xff, 0xfe, ...le])
  }
  const be = new Uint8Array(le.length)
  for (let i = 0; i < le.length; i += 2) {
    be[i] = le[i + 1]
    be[i + 1] = le[i]
  }
  return new Uint8Array([0xfe, 0xff, ...be])
}

export function encryptionXml(entries: { uri: string; algorithm: string }[]): string {
  const data = entries
    .map(
      (e) => `  <enc:EncryptedData xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
    <enc:EncryptionMethod Algorithm="${e.algorithm}"/>
    <enc:CipherData>
      <enc:CipherReference URI="${e.uri}"/>
    </enc:CipherData>
  </enc:EncryptedData>`,
    )
    .join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
${data}
</encryption>`
}

// Shared warning sink for ingestion/writer suites: collect Warning objects
// from an onWarning callback so tests can assert on the decision stream.
export function collectWarnings() {
  const warnings: import('../src/types').Warning[] = []
  return { warnings, onWarning: (w: import('../src/types').Warning) => warnings.push(w) }
}
