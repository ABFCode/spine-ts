// The shape of a spec from outside TypeScript: JSON, a form, another language.
// What the types promise is checked once here, so that a mistake is an
// `invalid_spec` that names the field, not a TypeError from deep inside.
import { SpineError } from '../errors'
import type { EpubSpec } from './model'

/** Far above any real contents list; what recurses over one has its limits. */
const MAX_DEPTH = 100

const fail = (at: string, what: string): never => {
  throw new SpineError('invalid_spec', `invalid epub spec: ${at} must be ${what}`)
}

type Shape = Record<string, unknown>
const isObject = (value: unknown): value is Shape => typeof value === 'object' && value !== null && !Array.isArray(value)
// by tag: bytes from another realm are no instance of this Uint8Array
const isBytes = (value: unknown): boolean => Object.prototype.toString.call(value) === '[object Uint8Array]'

const object = (value: unknown, at: string): Shape => (isObject(value) ? value : fail(at, 'an object'))
const list = (value: unknown, at: string): unknown[] => (value == null ? [] : Array.isArray(value) ? value : fail(at, 'an array'))
function strings(value: Shape, at: string, names: string[]): void {
  for (const name of names) if (value[name] != null && typeof value[name] !== 'string') fail(`${at}.${name}`, 'a string')
}

/** Objects that say `key`; some fields also take the text alone. */
function values(value: Shape, at: string, names: string[], key: string, orText: boolean): void {
  for (const name of names) {
    list(value[name], `${at}.${name}`).forEach((entry, i) => {
      if (orText && typeof entry === 'string') return
      const here = `${at}.${name}[${i}]`
      if (typeof object(entry, here)[key] !== 'string') fail(`${here}.${key}`, 'a string')
    })
  }
}

function entries(value: unknown, at: string, depth = 1): void {
  if (depth > MAX_DEPTH) fail(at, `nested less than ${MAX_DEPTH} levels deep`)
  list(value, at).forEach((entry, i) => {
    const shape = object(entry, `${at}[${i}]`)
    if (typeof shape.label !== 'string') fail(`${at}[${i}].label`, 'a string')
    if (typeof shape.href !== 'string') fail(`${at}[${i}].href`, 'a string')
    entries(shape.children, `${at}[${i}].children`, depth + 1)
  })
}

function chapters(value: unknown, at: string, depth = 1): void {
  if (depth > MAX_DEPTH) fail(at, `nested less than ${MAX_DEPTH} levels deep`)
  list(value, at).forEach((entry, i) => {
    const here = `${at}[${i}]`
    const chapter = object(entry, here)
    if (typeof chapter.title !== 'string') fail(`${here}.title`, 'a string')
    strings(chapter, here, ['href', 'mediaType', 'language', 'documentTitle', 'epubPrefix', 'viewport'])
    if (chapter.dir != null && !['ltr', 'rtl', 'auto'].includes(chapter.dir as string)) fail(`${here}.dir`, "'ltr', 'rtl' or 'auto'")
    const { content } = chapter
    const isContent =
      Array.isArray(content)
        ? content.every(isObject)
        : isObject(content) && (typeof content.text === 'string' || typeof content.xhtml === 'string' || isBytes(content.xhtmlBytes))
    if (!isContent) fail(`${here}.content`, 'blocks, { text }, { xhtml }, or { xhtmlBytes }')
    for (const name of ['cssHrefs', 'manifestProperties', 'spineProperties']) {
      if (!list(chapter[name], `${here}.${name}`).every((item) => typeof item === 'string')) fail(`${here}.${name}`, 'an array of strings')
    }
    for (const name of ['headLinks', 'headMetadata', 'inlineStyles']) list(chapter[name], `${here}.${name}`).forEach((item, k) => object(item, `${here}.${name}[${k}]`))
    chapters(chapter.tocChildren, `${here}.tocChildren`, depth + 1)
  })
}

/** JSON from other languages says `null` where a field is absent. */
function withoutNulls<T>(value: T): T {
  if (Array.isArray(value)) {
    const items = value.map(withoutNulls)
    return items.some((item, i) => item !== value[i]) ? (items as T) : value
  }
  if (!isObject(value) || Object.getPrototypeOf(value) !== Object.prototype) return value
  const kept = Object.entries(value).flatMap(([name, item]) => (item === null ? [] : [[name, name === 'content' ? item : withoutNulls(item)] as const]))
  return kept.length < Object.keys(value).length || kept.some(([name, item]) => item !== value[name]) ? (Object.fromEntries(kept) as T) : value
}

/** The spec, without fields that are `null`. */
export function checkSpec(input: EpubSpec): EpubSpec {
  const spec = object(input, 'spec')
  const metadata = object(spec.metadata, 'metadata')
  strings(metadata, 'metadata', ['title', 'language', 'publisher', 'date', 'modified', 'description', 'rights'])
  values(metadata, 'metadata', ['authors', 'contributors'], 'name', true)
  values(metadata, 'metadata', ['publishers', 'dates', 'descriptions', 'subjects', 'rightsEntries'], 'value', true)
  values(metadata, 'metadata', ['titles', 'identifiers'], 'value', false)
  values(metadata, 'metadata', ['collections'], 'name', false)
  if (!list(metadata.languages, 'metadata.languages').every((item) => typeof item === 'string')) fail('metadata.languages', 'an array of strings')
  for (const [name, key] of [['identifier', 'value'], ['series', 'name']] as const) {
    if (metadata[name] != null && typeof object(metadata[name], `metadata.${name}`)[key] !== 'string') fail(`metadata.${name}.${key}`, 'a string')
  }
  chapters(spec.chapters, 'chapters')
  for (const [name, needsBytes] of [['resources', false], ['containerEntries', true]] as const) {
    list(spec[name], name).forEach((entry, i) => {
      const file = object(entry, `${name}[${i}]`)
      if (typeof file.href !== 'string') fail(`${name}[${i}].href`, 'a string')
      if ((needsBytes || file.bytes != null) && !isBytes(file.bytes)) fail(`${name}[${i}].bytes`, 'a Uint8Array')
      strings(file, `${name}[${i}]`, ['mediaType', 'fallbackHref', 'mediaOverlayHref'])
      if (!list(file.properties, `${name}[${i}].properties`).every((item) => typeof item === 'string')) fail(`${name}[${i}].properties`, 'an array of strings')
    })
  }
  if (spec.cover != null) {
    const cover = object(spec.cover, 'cover')
    strings(cover, 'cover', ['href', 'mediaType'])
    if (cover.bytes != null && !isBytes(cover.bytes)) fail('cover.bytes', 'a Uint8Array')
  }
  strings(spec, 'spec', ['navHref', 'coverHref', 'packagePrefix', 'packageLanguage'])
  if (spec.encryptionXml != null && !isBytes(spec.encryptionXml)) fail('encryptionXml', 'a Uint8Array')
  for (const name of ['toc', 'landmarks', 'pageList']) entries(spec[name], name)
  if (spec.options != null) {
    const { target } = object(spec.options, 'options')
    if (target != null && !['epub3', 'epub3+ncx', 'epub2'].includes(target as string)) fail('options.target', "'epub3', 'epub3+ncx' or 'epub2'")
  }
  return withoutNulls(input)
}
