// Independent EPUB relationship oracle used only by tests and verification.
//
// Deliberately do not import Spine's parser, tokenizer, path helpers, or EPUB
// model here. The oracle must be able to disagree with the implementation it
// audits. fflate supplies raw ZIP access and jsdom supplies an unrelated XML /
// HTML parser; neither is included in the shipped parser bundle by this file.
import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import { unzipSync } from 'fflate'
import { JSDOM } from 'jsdom'
import { SaxesParser } from 'saxes'

export const FINGERPRINT_SCHEMA_VERSION = 1

const XHTML_TYPES = new Set(['application/xhtml+xml', 'text/html'])
const NCX_TYPE = 'application/x-dtbncx+xml'
const REFERENCE_ATTRIBUTES = new Set([
  'action',
  'background',
  'cite',
  'data',
  'formaction',
  'href',
  'longdesc',
  'poster',
  'src',
  'xlink:href',
])
const FEATURE_ELEMENTS = new Set([
  'audio',
  'canvas',
  'embed',
  'form',
  'iframe',
  'input',
  'math',
  'object',
  'picture',
  'script',
  'select',
  'source',
  'svg',
  'template',
  'textarea',
  'track',
  'video',
])

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function cleanArchivePath(value) {
  const replaced = String(value ?? '').replaceAll('\\', '/').replace(/^\/+/, '')
  const clean = posix.normalize(replaced).replace(/^\.\//, '')
  return clean === '.' ? '' : clean
}

/** One spelling per file: an href may write `a b.png` as `a%20b.png`. */
function decodePath(path) {
  return path.replace(/(?:%[0-9a-f]{2})+/giu, (escapes) => {
    try {
      return decodeURIComponent(escapes).replace(/[#?]/gu, encodeURIComponent)
    } catch {
      return escapes
    }
  })
}

function splitTarget(value) {
  const match = String(value ?? '').match(/^([^?#]*)(\?[^#]*)?(#.*)?$/u)
  return {
    path: match?.[1] ?? String(value ?? ''),
    query: match?.[2] ?? '',
    fragment: match?.[3] ?? '',
  }
}

function isExternalTarget(value) {
  return /^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(value)
}

function resolveTarget(basePath, value, documentBase) {
  const raw = String(value ?? '').trim()
  if (!raw || isExternalTarget(raw)) return raw
  if (raw.startsWith('#')) return `${cleanArchivePath(basePath)}${raw}`
  const { path, query, fragment } = splitTarget(raw)
  if (!path) return `${query}${fragment}`

  let effectiveBase = cleanArchivePath(basePath)
  if (documentBase) {
    if (isExternalTarget(documentBase)) {
      try {
        return new URL(raw, documentBase).href
      } catch {
        return raw
      }
    }
    const resolvedBase = documentBase.startsWith('/')
      ? cleanArchivePath(documentBase)
      : cleanArchivePath(posix.join(posix.dirname(effectiveBase), documentBase))
    effectiveBase = documentBase.endsWith('/') ? `${resolvedBase}/_` : resolvedBase
  }

  const resolved = path.startsWith('/')
    ? cleanArchivePath(path)
    : cleanArchivePath(posix.join(posix.dirname(effectiveBase), path))
  return `${decodePath(resolved)}${query}${fragment}`
}

function attr(element, name) {
  return element?.getAttribute?.(name) ?? ''
}

function localName(element) {
  return String(element?.localName || element?.tagName || '').toLowerCase()
}

function elementsByLocalName(document, name) {
  return [...document.getElementsByTagName('*')].filter((element) => localName(element) === name)
}

function firstByLocalName(document, name) {
  return elementsByLocalName(document, name)[0]
}

function sortedUnique(values) {
  return [...new Set(values.filter((value) => value !== ''))].sort()
}

function stableRecord(value) {
  if (Array.isArray(value)) return value.map(stableRecord)
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, child]) => [key, stableRecord(child)]),
    )
  }
  return value
}

function recordKey(value) {
  return JSON.stringify(stableRecord(value))
}

function sortRecords(values) {
  return values.map(stableRecord).sort((a, b) => recordKey(a).localeCompare(recordKey(b)))
}

function decodeMarkup(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes)
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes)
  }
  const prefix = new TextDecoder('latin1').decode(bytes.slice(0, 512))
  const encoding = prefix.match(/<\?xml[^>]+encoding\s*=\s*["']([^"']+)/iu)?.[1]
  if (encoding) {
    try {
      return new TextDecoder(encoding).decode(bytes)
    } catch {
      // Fall through to UTF-8. The parse error remains visible in the result.
    }
  }
  return new TextDecoder().decode(bytes)
}

function parseDocument(source, contentType) {
  try {
    const dom = new JSDOM(source, { contentType })
    return { document: dom.window.document, close: () => dom.window.close(), mode: 'xml', error: '' }
  } catch (error) {
    const dom = new JSDOM(source)
    return {
      document: dom.window.document,
      close: () => dom.window.close(),
      mode: 'html-recovery',
      error: String(error instanceof Error ? error.message : error),
    }
  }
}

function parseXml(source) {
  return parseDocument(source, 'application/xml')
}

function cssReferences(css, basePath, documentBase) {
  const references = []
  const pattern = /@import\s+(?:url\(\s*)?["']?([^"'\s);]+)|url\(\s*["']?([^"')]+)["']?\s*\)/giu
  for (const match of css.matchAll(pattern)) {
    const value = (match[1] || match[2] || '').trim()
    if (!value || value.startsWith('data:')) continue
    references.push(resolveTarget(basePath, value, documentBase))
  }
  return sortedUnique(references)
}

function documentFingerprintDom(bytes, path) {
  const source = decodeMarkup(bytes)
  const parsed = parseDocument(source, 'application/xhtml+xml')
  const { document } = parsed
  try {
    const html = firstByLocalName(document, 'html') ?? document.documentElement
    const head = firstByLocalName(document, 'head')
    const body = firstByLocalName(document, 'body')
    const base = head
      ? [...head.getElementsByTagName('*')].find((element) => localName(element) === 'base' && attr(element, 'href'))
      : undefined
    const baseHref = attr(base, 'href')
    const links = []
    const inlineStyles = []
    const headMetadata = []
    const references = []
    const featureCounts = {}
    const ids = []

    const attributes = (element, ignored = new Set()) => stableRecord(
      Object.fromEntries(
        [...(element?.attributes ?? [])]
          .map((attribute) => [attribute.name.toLowerCase(), attribute.value])
          .filter(([name]) => !ignored.has(name) && name !== 'xmlns' && !name.startsWith('xmlns:')),
      ),
    )

    for (const element of document.getElementsByTagName('*')) {
      const tag = localName(element)
      if (FEATURE_ELEMENTS.has(tag) || tag.includes(':')) {
        featureCounts[tag] = (featureCounts[tag] ?? 0) + 1
      }
      const id = attr(element, 'id') || attr(element, 'xml:id')
      if (id) ids.push(id)

      if (tag === 'link' && attr(element, 'href')) {
        const extra = Object.fromEntries(
          [...element.attributes]
            .map((attribute) => [attribute.name.toLowerCase(), attribute.value])
            .filter(([name]) => !['href', 'rel', 'media', 'type', 'title'].includes(name)),
        )
        links.push({
          href: resolveTarget(path, attr(element, 'href'), baseHref),
          rel: sortedUnique(attr(element, 'rel').toLowerCase().split(/\s+/u)).join(' '),
          media: attr(element, 'media'),
          type: attr(element, 'type'),
          title: attr(element, 'title'),
          attributes: stableRecord(extra),
        })
      }
      if (tag === 'style') {
        const extra = Object.fromEntries(
          [...element.attributes]
            .map((attribute) => [attribute.name.toLowerCase(), attribute.value])
            .filter(([name]) => !['media', 'type', 'title'].includes(name)),
        )
        inlineStyles.push({
          hash: sha256(new TextEncoder().encode(element.textContent ?? '')),
          media: attr(element, 'media'),
          type: attr(element, 'type'),
          title: attr(element, 'title'),
          attributes: stableRecord(extra),
          references: cssReferences(element.textContent ?? '', path),
        })
      }
      if (tag === 'meta' && head?.contains(element)) {
        const extra = Object.fromEntries(
          [...element.attributes]
            .map((attribute) => [attribute.name.toLowerCase(), attribute.value])
            .filter(([name]) => !['name', 'property', 'http-equiv', 'content', 'refines', 'scheme'].includes(name)),
        )
        headMetadata.push({
          name: attr(element, 'name').toLowerCase(),
          property: attr(element, 'property'),
          httpEquiv: attr(element, 'http-equiv').toLowerCase(),
          content: attr(element, 'content'),
          refines: attr(element, 'refines'),
          scheme: attr(element, 'scheme'),
          attributes: stableRecord(extra),
        })
      }

      for (const attribute of element.attributes ?? []) {
        const name = attribute.name.toLowerCase()
        if (!REFERENCE_ATTRIBUTES.has(name) || (tag === 'link' && name === 'href')) continue
        const value = attribute.value.trim()
        if (!value) continue
        references.push({
          element: tag,
          attribute: name,
          target: resolveTarget(path, value, baseHref),
        })
      }
      const srcset = attr(element, 'srcset')
      if (srcset) {
        for (const candidate of srcset.split(',')) {
          const value = candidate.trim().split(/\s+/u)[0]
          if (value) references.push({ element: tag, attribute: 'srcset', target: resolveTarget(path, value, baseHref) })
        }
      }
      const inlineStyle = attr(element, 'style')
      for (const target of cssReferences(inlineStyle, path)) {
        references.push({ element: tag, attribute: 'style', target })
      }
    }

    const viewport = headMetadata
      .filter((meta) => meta.name === 'viewport')
      .map((meta) => meta.content)

    return stableRecord({
      path,
      rawHash: sha256(bytes),
      parseMode: parsed.mode,
      parseError: parsed.error,
      documentTitle: (firstByLocalName(document, 'title')?.textContent ?? '').trim(),
      language: attr(html, 'xml:lang') || attr(html, 'lang'),
      dir: attr(html, 'dir').toLowerCase(),
      prefix: attr(html, 'epub:prefix'),
      rootAttributes: attributes(html, new Set(['xml:lang', 'lang', 'dir', 'epub:prefix'])),
      headAttributes: attributes(head),
      bodyAttributes: attributes(body),
      baseHref,
      viewport,
      links: sortRecords(links),
      inlineStyles: sortRecords(inlineStyles),
      headMetadata: sortRecords(headMetadata),
      references: sortRecords(references),
      ids: sortedUnique(ids),
      featureCounts: stableRecord(featureCounts),
    })
  } finally {
    parsed.close()
  }
}

function documentFingerprint(bytes, path) {
  const source = decodeMarkup(bytes)
  let parseError = ''
  let inHead = false
  let activeStyle = null
  let inTitle = false
  let documentTitle = ''
  let baseHref = ''
  let language = ''
  let dir = ''
  let prefix = ''
  let rootAttributes = {}
  let headAttributes = {}
  let bodyAttributes = {}
  const links = []
  const rawStyles = []
  const headMetadata = []
  const rawReferences = []
  const featureCounts = {}
  const ids = []

  const attributesOf = (node) => Object.fromEntries(
    Object.entries(node.attributes ?? {}).map(([name, value]) => [name.toLowerCase(), String(value)]),
  )
  const extras = (attributes, known) => stableRecord(
    Object.fromEntries(
      Object.entries(attributes).filter(
        ([name]) => !known.has(name) && name !== 'xmlns' && !name.startsWith('xmlns:'),
      ),
    ),
  )
  const parser = new SaxesParser({ xmlns: false, position: false })
  parser.on('error', (error) => {
    if (!parseError) parseError = String(error instanceof Error ? error.message : error)
  })
  parser.on('opentag', (node) => {
    const qualified = node.name.toLowerCase()
    const tag = qualified.includes(':') ? qualified.slice(qualified.lastIndexOf(':') + 1) : qualified
    const attributes = attributesOf(node)
    if (FEATURE_ELEMENTS.has(tag) || qualified.includes(':')) {
      featureCounts[qualified] = (featureCounts[qualified] ?? 0) + 1
    }
    const id = attributes.id || attributes['xml:id']
    if (id) ids.push(id)

    if (tag === 'html') {
      language = attributes['xml:lang'] || attributes.lang || ''
      dir = (attributes.dir || '').toLowerCase()
      prefix = attributes['epub:prefix'] || ''
      rootAttributes = extras(attributes, new Set(['xml:lang', 'lang', 'dir', 'epub:prefix']))
    }
    if (tag === 'head') {
      inHead = true
      headAttributes = extras(attributes, new Set())
    }
    if (tag === 'body') bodyAttributes = extras(attributes, new Set())
    if (inHead && tag === 'base' && !baseHref && attributes.href) baseHref = attributes.href
    if (inHead && tag === 'title') inTitle = true
    if (inHead && tag === 'link' && attributes.href) {
      links.push({
        rawHref: attributes.href,
        rel: sortedUnique((attributes.rel || '').toLowerCase().split(/\s+/u)).join(' '),
        media: attributes.media || '',
        type: attributes.type || '',
        title: attributes.title || '',
        attributes: extras(attributes, new Set(['href', 'rel', 'media', 'type', 'title'])),
      })
    }
    if (inHead && tag === 'meta') {
      headMetadata.push({
        name: (attributes.name || '').toLowerCase(),
        property: attributes.property || '',
        httpEquiv: (attributes['http-equiv'] || '').toLowerCase(),
        content: attributes.content || '',
        refines: attributes.refines || '',
        scheme: attributes.scheme || '',
        attributes: extras(
          attributes,
          new Set(['name', 'property', 'http-equiv', 'content', 'refines', 'scheme']),
        ),
      })
    }
    if (inHead && tag === 'style') {
      activeStyle = {
        css: '',
        media: attributes.media || '',
        type: attributes.type || '',
        title: attributes.title || '',
        attributes: extras(attributes, new Set(['media', 'type', 'title'])),
      }
    }

    for (const [name, value] of Object.entries(attributes)) {
      if (!REFERENCE_ATTRIBUTES.has(name) || (tag === 'link' && name === 'href')) continue
      const target = value.trim()
      if (target) rawReferences.push({ element: tag, attribute: name, rawTarget: target })
    }
    if (attributes.srcset) {
      for (const candidate of attributes.srcset.split(',')) {
        const target = candidate.trim().split(/\s+/u)[0]
        if (target) rawReferences.push({ element: tag, attribute: 'srcset', rawTarget: target })
      }
    }
    for (const target of cssReferences(attributes.style || '', path, baseHref)) {
      rawReferences.push({ element: tag, attribute: 'style', target })
    }
  })
  const onText = (text) => {
    if (activeStyle) activeStyle.css += text
    if (inTitle) documentTitle += text
  }
  parser.on('text', onText)
  parser.on('cdata', onText)
  parser.on('closetag', (node) => {
    const qualified = node.name.toLowerCase()
    const tag = qualified.includes(':') ? qualified.slice(qualified.lastIndexOf(':') + 1) : qualified
    if (tag === 'style' && activeStyle) {
      rawStyles.push(activeStyle)
      activeStyle = null
    }
    if (tag === 'title') inTitle = false
    if (tag === 'head') inHead = false
  })
  parser.write(source).close()

  // Keep the lenient fallback for genuinely malformed publisher XHTML. The
  // standards-streaming path handles normal books without retaining DOM trees
  // for thousands of documents at once.
  if (parseError) return documentFingerprintDom(bytes, path)

  const resolvedLinks = links.map(({ rawHref, ...link }) => ({
    ...link,
    href: resolveTarget(path, rawHref, baseHref),
  }))
  const inlineStyles = rawStyles.map(({ css, ...style }) => ({
    ...style,
    hash: sha256(new TextEncoder().encode(css)),
    references: cssReferences(css, path, baseHref),
  }))
  const references = rawReferences.map(({ rawTarget, target, ...reference }) => ({
    ...reference,
    target: target ?? resolveTarget(path, rawTarget, baseHref),
  }))
  return stableRecord({
    path,
    rawHash: sha256(bytes),
    parseMode: 'xml-stream',
    parseError: '',
    documentTitle: documentTitle.trim(),
    language,
    dir,
    prefix,
    rootAttributes,
    headAttributes,
    bodyAttributes,
    baseHref,
    viewport: headMetadata.filter((meta) => meta.name === 'viewport').map((meta) => meta.content),
    links: sortRecords(resolvedLinks),
    inlineStyles: sortRecords(inlineStyles),
    headMetadata: sortRecords(headMetadata),
    references: sortRecords(references),
    ids: sortedUnique(ids),
    featureCounts: stableRecord(featureCounts),
  })
}

function encryptionFingerprint(bytes, path) {
  const parsed = parseXml(decodeMarkup(bytes))
  try {
    const encryptions = []
    for (const encryptedData of elementsByLocalName(parsed.document, 'encrypteddata')) {
      const method = [...encryptedData.getElementsByTagName('*')].find(
        (element) => localName(element) === 'encryptionmethod',
      )
      const cipher = [...encryptedData.getElementsByTagName('*')].find(
        (element) => localName(element) === 'cipherreference',
      )
      encryptions.push({
        algorithm: attr(method, 'Algorithm') || attr(method, 'algorithm'),
        target: resolveTarget(path, attr(cipher, 'URI') || attr(cipher, 'uri')),
      })
    }
    return sortRecords(encryptions)
  } finally {
    parsed.close()
  }
}

function packageFingerprint(bytes, packagePath, archive) {
  const parsed = parseXml(decodeMarkup(bytes))
  const { document } = parsed
  try {
    const pkg = firstByLocalName(document, 'package') ?? document.documentElement
    const manifest = firstByLocalName(document, 'manifest')
    const itemById = new Map()
    const items = []
    for (const item of manifest ? [...manifest.children] : []) {
      if (localName(item) !== 'item') continue
      const record = {
        id: attr(item, 'id'),
        path: resolveTarget(packagePath, attr(item, 'href')).split(/[?#]/u)[0],
        mediaType: attr(item, 'media-type').toLowerCase(),
        properties: sortedUnique(attr(item, 'properties').split(/\s+/u)),
        fallbackId: attr(item, 'fallback'),
        mediaOverlayId: attr(item, 'media-overlay'),
      }
      itemById.set(record.id, record)
      items.push(record)
    }

    const manifestItems = items.map((item) => ({
      path: item.path,
      mediaType: item.mediaType,
      properties: item.properties,
      fallback: itemById.get(item.fallbackId)?.path ?? '',
      mediaOverlay: itemById.get(item.mediaOverlayId)?.path ?? '',
      hash: archive.get(item.path) ? sha256(archive.get(item.path)) : '',
    }))

    const spineElement = firstByLocalName(document, 'spine')
    const spine = []
    for (const itemref of spineElement ? [...spineElement.children] : []) {
      if (localName(itemref) !== 'itemref') continue
      spine.push({
        path: itemById.get(attr(itemref, 'idref'))?.path ?? '',
        linear: (attr(itemref, 'linear') || 'yes').toLowerCase(),
        properties: sortedUnique(attr(itemref, 'properties').split(/\s+/u)),
      })
    }

    const metadataProperties = []
    for (const meta of elementsByLocalName(document, 'meta')) {
      const property = attr(meta, 'property')
      const name = attr(meta, 'name')
      if (!property && !name) continue
      metadataProperties.push({
        property,
        name,
        content: attr(meta, 'content') || (meta.textContent ?? '').trim(),
        scheme: attr(meta, 'scheme'),
        refines: attr(meta, 'refines'),
      })
    }

    return stableRecord({
      path: packagePath,
      parseMode: parsed.mode,
      parseError: parsed.error,
      version: attr(pkg, 'version'),
      prefix: attr(pkg, 'prefix'),
      language: attr(pkg, 'xml:lang') || attr(pkg, 'lang'),
      dir: attr(pkg, 'dir').toLowerCase(),
      uniqueIdentifier: attr(pkg, 'unique-identifier'),
      manifest: sortRecords(manifestItems),
      spine,
      metadataProperties: sortRecords(metadataProperties),
      tocId: attr(spineElement, 'toc'),
    })
  } finally {
    parsed.close()
  }
}

export function fingerprintEpub(input, options = {}) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const rawEntries = unzipSync(bytes)
  const archive = new Map()
  for (const [name, entryBytes] of Object.entries(rawEntries)) {
    const path = decodePath(cleanArchivePath(name.replace(/[#?]/gu, encodeURIComponent)))
    if (path && !path.endsWith('/')) archive.set(path, entryBytes)
  }

  const containerBytes = archive.get('META-INF/container.xml')
  const rootfiles = []
  let containerParseMode = 'missing'
  let containerParseError = ''
  if (containerBytes) {
    const parsed = parseXml(decodeMarkup(containerBytes))
    containerParseMode = parsed.mode
    containerParseError = parsed.error
    try {
      for (const rootfile of elementsByLocalName(parsed.document, 'rootfile')) {
        rootfiles.push({
          path: cleanArchivePath(attr(rootfile, 'full-path')),
          mediaType: attr(rootfile, 'media-type'),
        })
      }
    } finally {
      parsed.close()
    }
  }
  if (rootfiles.length === 0) {
    for (const path of archive.keys()) {
      if (path.toLowerCase().endsWith('.opf')) rootfiles.push({ path, mediaType: '' })
    }
  }

  const packages = []
  for (const rootfile of rootfiles) {
    const packageBytes = archive.get(rootfile.path)
    if (packageBytes) packages.push(packageFingerprint(packageBytes, rootfile.path, archive))
  }
  const primaryPackage = packages[0]

  const documents = []
  const css = []
  if (primaryPackage) {
    for (const item of primaryPackage.manifest) {
      const entry = archive.get(item.path)
      if (!entry) continue
      if (XHTML_TYPES.has(item.mediaType)) documents.push(documentFingerprint(entry, item.path))
      if (item.mediaType === 'text/css' || item.path.toLowerCase().endsWith('.css')) {
        const source = decodeMarkup(entry)
        css.push({ path: item.path, hash: sha256(entry), references: cssReferences(source, item.path) })
      }
    }
  }

  const containerEntries = []
  for (const [path, entry] of archive) {
    const lower = path.toLowerCase()
    if (!lower.startsWith('meta-inf/') || lower === 'meta-inf/container.xml') continue
    containerEntries.push({ path, hash: sha256(entry) })
  }
  const encryptionBytes = [...archive.entries()].find(
    ([path]) => path.toLowerCase() === 'meta-inf/encryption.xml',
  )

  const fingerprint = stableRecord({
    schemaVersion: FINGERPRINT_SCHEMA_VERSION,
    label: options.label ?? '',
    archiveHash: sha256(bytes),
    entryCount: archive.size,
    entries: [...archive.keys()].sort(),
    container: {
      parseMode: containerParseMode,
      parseError: containerParseError,
      rootfiles: sortRecords(rootfiles),
      entries: sortRecords(containerEntries),
      encryption: encryptionBytes
        ? encryptionFingerprint(encryptionBytes[1], encryptionBytes[0])
        : [],
    },
    packages,
    documents: sortRecords(documents),
    css: sortRecords(css),
  })
  return fingerprint
}

function diffValue(diffs, code, path, expected, actual) {
  if (recordKey(expected) === recordKey(actual)) return
  diffs.push({ code, path, expected, actual })
}

function requireRecords(diffs, code, path, expected, actual) {
  const actualKeys = new Set(actual.map(recordKey))
  for (const record of expected) {
    if (!actualKeys.has(recordKey(record))) {
      diffs.push({ code, path, expected: record, actual: null })
    }
  }
}

function requireMatchingRecords(diffs, code, path, expected, actual, matches) {
  for (const record of expected) {
    if (!actual.some((candidate) => matches(record, candidate))) {
      diffs.push({ code, path, expected: record, actual: null })
    }
  }
}

function containsAll(actual, expected) {
  const values = new Set(actual)
  return expected.every((value) => values.has(value))
}

function linkMatches(expected, actual) {
  const expectedRelations = expected.rel.split(/\s+/u).filter(Boolean)
  const actualRelations = actual.rel.split(/\s+/u).filter(Boolean)
  const expectedType = expected.type || (expectedRelations.includes('stylesheet') ? 'text/css' : '')
  const actualType = actual.type || (actualRelations.includes('stylesheet') ? 'text/css' : '')
  return expected.href === actual.href &&
    containsAll(actualRelations, expectedRelations) &&
    expected.media === actual.media &&
    expected.title === actual.title &&
    expectedType === actualType &&
    recordKey(expected.attributes) === recordKey(actual.attributes)
}

function styleMatches(expected, actual) {
  const expectedType = expected.type || 'text/css'
  const actualType = actual.type || 'text/css'
  return expected.hash === actual.hash &&
    expected.media === actual.media &&
    expected.title === actual.title &&
    expectedType === actualType &&
    recordKey(expected.references) === recordKey(actual.references) &&
    recordKey(expected.attributes) === recordKey(actual.attributes)
}

function byPath(records) {
  return new Map(records.map((record) => [record.path, record]))
}

function preservedManifestItems(pkg) {
  return pkg.manifest.filter(
    (item) => !item.properties.includes('nav') && item.mediaType !== NCX_TYPE,
  )
}

export function compareEpubFidelity(before, after) {
  const diffs = []
  const sourcePackage = before.packages[0]
  const outputPackage = after.packages[0]
  if (!sourcePackage || !outputPackage) {
    diffValue(diffs, 'package.missing', '', Boolean(sourcePackage), Boolean(outputPackage))
    return diffs
  }

  if (before.container.rootfiles.length > 1) {
    diffValue(
      diffs,
      'container.rootfiles',
      'META-INF/container.xml',
      before.container.rootfiles,
      after.container.rootfiles,
    )
  }
  diffValue(diffs, 'package.prefix', sourcePackage.path, sourcePackage.prefix, outputPackage.prefix)
  diffValue(diffs, 'package.version', sourcePackage.path, sourcePackage.version, outputPackage.version)
  diffValue(diffs, 'package.language', sourcePackage.path, sourcePackage.language, outputPackage.language)
  diffValue(diffs, 'package.dir', sourcePackage.path, sourcePackage.dir, outputPackage.dir)
  requireRecords(
    diffs,
    'package.metadataProperty',
    sourcePackage.path,
    sourcePackage.metadataProperties.filter((meta) => !meta.refines && meta.name !== 'cover'),
    outputPackage.metadataProperties.filter((meta) => !meta.refines && meta.name !== 'cover'),
  )

  const outputManifest = byPath(preservedManifestItems(outputPackage))
  for (const item of preservedManifestItems(sourcePackage)) {
    const output = outputManifest.get(item.path)
    if (!output) {
      diffs.push({ code: 'manifest.item', path: item.path, expected: item, actual: null })
      continue
    }
    diffValue(diffs, 'manifest.mediaType', item.path, item.mediaType, output.mediaType)
    if (!containsAll(output.properties, item.properties)) {
      diffs.push({
        code: 'manifest.properties',
        path: item.path,
        expected: item.properties,
        actual: output.properties,
      })
    }
    diffValue(diffs, 'manifest.fallback', item.path, item.fallback, output.fallback)
    diffValue(diffs, 'manifest.mediaOverlay', item.path, item.mediaOverlay, output.mediaOverlay)
    const isSpineDocument = sourcePackage.spine.some((spine) => spine.path === item.path)
    if (!isSpineDocument) diffValue(diffs, 'resource.bytes', item.path, item.hash, output.hash)
  }

  if (sourcePackage.spine.length !== outputPackage.spine.length) {
    diffValue(diffs, 'spine', sourcePackage.path, sourcePackage.spine, outputPackage.spine)
  } else {
    for (let index = 0; index < sourcePackage.spine.length; index++) {
      const source = sourcePackage.spine[index]
      const output = outputPackage.spine[index]
      if (source.path !== output.path || source.linear !== output.linear ||
        !containsAll(output.properties, source.properties)) {
        diffs.push({ code: 'spine', path: sourcePackage.path, expected: source, actual: output })
      }
    }
  }

  const outputDocuments = byPath(after.documents)
  const spinePaths = new Set(sourcePackage.spine.map((item) => item.path))
  for (const document of before.documents.filter((item) => spinePaths.has(item.path))) {
    const output = outputDocuments.get(document.path)
    if (!output) {
      diffs.push({ code: 'document.missing', path: document.path, expected: true, actual: false })
      continue
    }
    if (document.language) diffValue(diffs, 'document.language', document.path, document.language, output.language)
    if (document.dir) diffValue(diffs, 'document.dir', document.path, document.dir, output.dir)
    if (document.prefix) diffValue(diffs, 'document.prefix', document.path, document.prefix, output.prefix)
    if (document.documentTitle) {
      diffValue(diffs, 'document.title', document.path, document.documentTitle, output.documentTitle)
    }
    requireRecords(
      diffs,
      'document.rootAttribute',
      document.path,
      Object.entries(document.rootAttributes),
      Object.entries(output.rootAttributes),
    )
    requireRecords(
      diffs,
      'document.headAttribute',
      document.path,
      Object.entries(document.headAttributes),
      Object.entries(output.headAttributes),
    )
    requireRecords(
      diffs,
      'document.bodyAttribute',
      document.path,
      Object.entries(document.bodyAttributes),
      Object.entries(output.bodyAttributes),
    )
    if (document.baseHref) diffValue(diffs, 'document.base', document.path, document.baseHref, output.baseHref)
    requireMatchingRecords(diffs, 'document.link', document.path, document.links, output.links, linkMatches)
    requireMatchingRecords(diffs, 'document.style', document.path, document.inlineStyles, output.inlineStyles, styleMatches)
    requireRecords(diffs, 'document.meta', document.path, document.headMetadata, output.headMetadata)
    requireRecords(diffs, 'document.reference', document.path, document.references, output.references)
    requireRecords(diffs, 'document.id', document.path, document.ids, output.ids)
  }

  const outputContainer = byPath(after.container.entries)
  for (const entry of before.container.entries) {
    const lower = entry.path.toLowerCase()
    if (lower === 'meta-inf/signatures.xml' || lower === 'meta-inf/manifest.xml') continue
    const output = outputContainer.get(entry.path)
    if (!output) {
      diffs.push({ code: 'container.entry', path: entry.path, expected: entry, actual: null })
      continue
    }
    diffValue(diffs, 'container.bytes', entry.path, entry.hash, output.hash)
  }
  requireRecords(
    diffs,
    'encryption.relationship',
    'META-INF/encryption.xml',
    before.container.encryption,
    after.container.encryption,
  )

  return diffs
}

export function summarizeEpubFeatures(fingerprints) {
  const summary = {
    schemaVersion: FINGERPRINT_SCHEMA_VERSION,
    books: fingerprints.length,
    entries: 0,
    rootfiles: 0,
    packages: 0,
    manifestItems: 0,
    spineItems: 0,
    documents: 0,
    linkedStylesheets: 0,
    otherLinks: 0,
    inlineStyles: 0,
    headMetadata: 0,
    documentReferences: 0,
    cssReferences: 0,
    encryptedResources: 0,
    packagePrefixes: 0,
    packageDirections: 0,
    documentDirections: 0,
    multipleRootfileBooks: 0,
    recoveredDocuments: 0,
    featureElements: {},
    mediaTypes: {},
    manifestProperties: {},
    linkRelations: {},
    metadataProperties: {},
  }
  const increment = (record, key, count = 1) => {
    if (!key) return
    record[key] = (record[key] ?? 0) + count
  }

  for (const fingerprint of fingerprints) {
    summary.entries += fingerprint.entryCount
    summary.rootfiles += fingerprint.container.rootfiles.length
    summary.packages += fingerprint.packages.length
    summary.encryptedResources += fingerprint.container.encryption.length
    if (fingerprint.container.rootfiles.length > 1) summary.multipleRootfileBooks++
    for (const pkg of fingerprint.packages) {
      summary.manifestItems += pkg.manifest.length
      summary.spineItems += pkg.spine.length
      if (pkg.prefix) summary.packagePrefixes++
      if (pkg.dir) summary.packageDirections++
      for (const item of pkg.manifest) {
        increment(summary.mediaTypes, item.mediaType || '(missing)')
        for (const property of item.properties) increment(summary.manifestProperties, property)
      }
      for (const meta of pkg.metadataProperties) {
        increment(summary.metadataProperties, meta.property || meta.name)
      }
    }
    for (const document of fingerprint.documents) {
      summary.documents++
      if (document.parseMode !== 'xml' && document.parseMode !== 'xml-stream') {
        summary.recoveredDocuments++
      }
      if (document.dir) summary.documentDirections++
      summary.inlineStyles += document.inlineStyles.length
      summary.headMetadata += document.headMetadata.length
      summary.documentReferences += document.references.length
      for (const link of document.links) {
        const relations = link.rel.split(/\s+/u).filter(Boolean)
        for (const relation of relations) increment(summary.linkRelations, relation)
        if (relations.includes('stylesheet')) summary.linkedStylesheets++
        else summary.otherLinks++
      }
      for (const [feature, count] of Object.entries(document.featureCounts)) {
        increment(summary.featureElements, feature, count)
      }
    }
    for (const stylesheet of fingerprint.css) summary.cssReferences += stylesheet.references.length
  }

  for (const key of ['featureElements', 'mediaTypes', 'manifestProperties', 'linkRelations', 'metadataProperties']) {
    summary[key] = stableRecord(summary[key])
  }
  return summary
}

export function formatFidelityDiff(diff) {
  return `${diff.code} ${diff.path}: expected ${recordKey(diff.expected)}, got ${recordKey(diff.actual)}`
}
