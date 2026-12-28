// The shape of a spec from outside TypeScript: JSON, a form, another language.
// What the types promise is checked once here, so that a mistake is an
// `invalid_spec` that names the field, not a TypeError from deep inside.
import { renamed, SpineError } from '../errors'
import type { EpubSpec, WriteOptions } from './model'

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
/** `forEach` passes over gaps, which are `undefined` to all others. */
const whole = (value: unknown[]): unknown[] => Array.from(value)
function strings(value: Shape, at: string, names: string[]): void {
  for (const name of names) if (value[name] != null && typeof value[name] !== 'string') fail(`${at}.${name}`, 'a string')
}

/** Objects that say `key`; some fields also take the text alone. */
function values(value: Shape, at: string, names: string[], key: string, orText: boolean): void {
  for (const name of names) {
    list(value[name], `${at}.${name}`).forEach((entry, i) => {
      if (orText && typeof entry === 'string') return
      const here = `${at}.${name}[${i}]`
      const shape = object(entry, here)
      if (typeof shape[key] !== 'string') fail(`${here}.${key}`, 'a string')
      strings(shape, here, ['language', 'fileAs', 'role', 'type', 'scheme', 'position'])
      if (shape.displaySeq != null && !Number.isInteger(shape.displaySeq)) fail(`${here}.displaySeq`, 'a whole number')
      texts(shape.otherRoles, `${here}.otherRoles`)
      refinements(shape.refinements, `${here}.refinements`)
    })
  }
}

function entries(value: unknown, at: string, depth = 1): void {
  if (depth > MAX_DEPTH) fail(at, `nested less than ${MAX_DEPTH} levels deep`)
  list(value, at).forEach((entry, i) => {
    const shape = object(entry, `${at}[${i}]`)
    if (typeof shape.label !== 'string') fail(`${at}[${i}].label`, 'a string')
    if (typeof shape.href !== 'string') fail(`${at}[${i}].href`, 'a string')
    strings(shape, `${at}[${i}]`, ['epubType'])
    entries(shape.children, `${at}[${i}].children`, depth + 1)
  })
}

function refinements(value: unknown, at: string, depth = 0): void {
  if (depth > 20) fail(at, 'refinements at most 20 levels deep')
  list(value, at).forEach((entry, i) => {
    const here = `${at}[${i}]`
    const shape = object(entry, here)
    for (const name of ['property', 'value']) if (typeof shape[name] !== 'string') fail(`${here}.${name}`, 'a string')
    strings(shape, here, ['language', 'scheme', 'href', 'mediaType'])
    refinements(shape.refinements, `${here}.refinements`, depth + 1)
  })
}

const oneOf = (value: unknown, at: string, allowed: string[]): void => {
  if (value != null && !allowed.includes(value as string)) fail(at, allowed.map((name) => `'${name}'`).join(' or '))
}

const booleans = (value: Shape, at: string, names: string[]): void => {
  for (const name of names) if (value[name] != null && typeof value[name] !== 'boolean') fail(`${at}.${name}`, 'true or false')
}

/** Names with text, such as attributes. */
function attributes(value: unknown, at: string): void {
  if (value == null) return
  const shape = object(value, at)
  strings(shape, at, Object.keys(shape))
}

const texts = (value: unknown, at: string): void => {
  if (!list(value, at).every((item) => typeof item === 'string')) fail(at, 'an array of strings')
}

function inlines(value: unknown, at: string): void {
  list(value, at).forEach((entry, i) => strings(object(entry, `${at}[${i}]`), `${at}[${i}]`, ['text', 'href', 'src', 'alt', 'title', 'epubType']))
}

function table(value: unknown, at: string): void {
  list(object(value, at).rows ?? fail(`${at}.rows`, 'an array'), `${at}.rows`).forEach((entry, r) => {
    const row = `${at}.rows[${r}]`
    list(object(entry, row).cells ?? fail(`${row}.cells`, 'an array'), `${row}.cells`).forEach((item, c) => {
      const place = `${row}.cells[${c}]`
      const cell = object(item, place)
      inlines(cell.inlines ?? fail(`${place}.inlines`, 'an array'), `${place}.inlines`)
      list(cell.tables, `${place}.tables`).forEach((inner, k) => table(inner, `${place}.tables[${k}]`))
      if (cell.tablesAt != null) list(cell.tablesAt, `${place}.tablesAt`)
    })
  })
}

function blocks(value: unknown[], at: string): true {
  whole(value).forEach((entry, i) => {
    const here = `${at}[${i}]`
    const block = object(entry, here)
    if (typeof block.kind !== 'string') fail(`${here}.kind`, 'a string')
    strings(block, here, ['epubType'])
    inlines(block.inlines, `${here}.inlines`)
    texts(block.anchors, `${here}.anchors`)
    attributes(block.attrs, `${here}.attrs`)
    if (block.figure != null) {
      const figure = object(block.figure, `${here}.figure`)
      inlines(figure.images ?? fail(`${here}.figure.images`, 'an array'), `${here}.figure.images`)
      inlines(figure.caption ?? fail(`${here}.figure.caption`, 'an array'), `${here}.figure.caption`)
    }
    if (block.table != null) table(block.table, `${here}.table`)
  })
  return true
}

function chapters(value: unknown, at: string, depth = 1): void {
  if (depth > MAX_DEPTH) fail(at, `nested less than ${MAX_DEPTH} levels deep`)
  whole(list(value, at)).forEach((entry, i) => {
    const here = `${at}[${i}]`
    const chapter = object(entry, here)
    if (typeof chapter.title !== 'string') fail(`${here}.title`, 'a string')
    strings(chapter, here, ['href', 'mediaType', 'language', 'documentTitle', 'epubPrefix', 'viewport'])
    oneOf(chapter.dir, `${here}.dir`, ['ltr', 'rtl', 'auto'])
    booleans(chapter, here, ['linear', 'excludeFromToc'])
    const { content } = chapter
    const isContent =
      Array.isArray(content)
        ? blocks(content, `${here}.content`)
        : isObject(content) && (typeof content.text === 'string' || typeof content.xhtml === 'string' || isBytes(content.bytes))
    if (!isContent) fail(`${here}.content`, 'blocks, { text }, { xhtml }, or { bytes }')
    for (const name of ['cssHrefs', 'manifestProperties', 'spineProperties']) texts(chapter[name], `${here}.${name}`)
    for (const name of ['headLinks', 'headMetadata', 'inlineStyles']) {
      list(chapter[name], `${here}.${name}`).forEach((item, k) => {
        const at = `${here}.${name}[${k}]`
        const shape = object(item, at)
        const needed = { headLinks: 'href', inlineStyles: 'css' }[name]
        if (needed && typeof shape[needed] !== 'string') fail(`${at}.${needed}`, 'a string')
        strings(shape, at, Object.keys(shape).filter((key) => key !== 'attributes'))
        attributes(shape.attributes, `${at}.attributes`)
      })
    }
    for (const name of ['htmlAttributes', 'headAttributes', 'bodyAttributes']) attributes(chapter[name], `${here}.${name}`)
    refinements(chapter.refinements, `${here}.refinements`)
    chapters(chapter.tocChildren, `${here}.tocChildren`, depth + 1)
  })
}

/** JSON from other languages says `null` where a field is absent. */
function withoutNulls<T>(value: T): T {
  if (Array.isArray(value)) {
    let items: unknown[] = value // a copy only where something changes
    value.forEach((item, i) => {
      const kept = withoutNulls(item)
      if (kept === item) return
      if (items === value) items = value.slice()
      items[i] = kept
    })
    return items as T
  }
  if (!isObject(value) || Object.getPrototypeOf(value) !== Object.prototype) return value
  let fields: Record<string, unknown> = value
  for (const name of Object.keys(value)) {
    const item = value[name]
    const kept = name === 'content' && Array.isArray(item) ? item : withoutNulls(item)
    if (kept === item && item !== null) continue
    if (fields === value) fields = { ...value }
    if (item === null) delete fields[name]
    else fields[name] = kept
  }
  return fields as T
}

/** The spec, without fields that are `null`. */
export function checkSpec(input: EpubSpec): EpubSpec {
  const spec = object(input, 'spec')
  // up to 0.19 they were part of the spec
  if (spec.options != null) {
    throw new SpineError('invalid_spec', 'invalid epub spec: options is the second argument of writeEpub; target and fixedLayout stand in the spec itself, accessibility in its metadata')
  }
  const metadata = object(spec.metadata, 'metadata')
  strings(metadata, 'metadata', ['title', 'language', 'publisher', 'date', 'modified', 'description', 'rights'])
  values(metadata, 'metadata', ['authors', 'contributors'], 'name', true)
  values(metadata, 'metadata', ['publishers', 'dates', 'descriptions', 'subjects', 'rightsEntries'], 'value', true)
  values(metadata, 'metadata', ['titles', 'identifiers'], 'value', false)
  values(metadata, 'metadata', ['collections'], 'name', false)
  texts(metadata.languages, 'metadata.languages')
  if (metadata.dublinCore != null) {
    const elements = object(metadata.dublinCore, 'metadata.dublinCore')
    values(elements, 'metadata.dublinCore', Object.keys(elements), 'value', true)
  }
  for (const [name, keys] of [['links', ['rel', 'href']], ['namedMeta', ['name', 'content']]] as const) {
    list(metadata[name], `metadata.${name}`).forEach((entry, i) => {
      const shape = object(entry, `metadata.${name}[${i}]`)
      for (const key of keys) if (typeof shape[key] !== 'string') fail(`metadata.${name}[${i}].${key}`, 'a string')
      strings(shape, `metadata.${name}[${i}]`, ['mediaType'])
      texts(shape.properties, `metadata.${name}[${i}].properties`)
      refinements(shape.refinements, `metadata.${name}[${i}].refinements`)
    })
  }
  list(metadata.refinedProperties, 'metadata.refinedProperties').forEach((entry, i) => {
    const here = `metadata.refinedProperties[${i}]`
    const shape = object(entry, here)
    for (const key of ['property', 'value']) if (typeof shape[key] !== 'string') fail(`${here}.${key}`, 'a string')
    refinements(shape.refinements, `${here}.refinements`)
  })
  if (metadata.properties != null) {
    for (const [name, value] of Object.entries(object(metadata.properties, 'metadata.properties'))) {
      if (value != null && typeof value !== 'string' && !(Array.isArray(value) && value.every((item) => typeof item === 'string'))) {
        fail(`metadata.properties.${name}`, 'a string or an array of strings')
      }
    }
  }
  for (const [name, key] of [['identifier', 'value'], ['series', 'name']] as const) {
    if (metadata[name] != null && typeof object(metadata[name], `metadata.${name}`)[key] !== 'string') fail(`metadata.${name}.${key}`, 'a string')
  }
  if (metadata.series != null) {
    const { index } = metadata.series as Shape
    if (index != null && typeof index !== 'string' && !Number.isFinite(index)) fail('metadata.series.index', 'a string or a number')
    booleans(metadata.series as Shape, 'metadata.series', ['alsoCalibre'])
  }
  if (metadata.identifier != null) strings(metadata.identifier as Shape, 'metadata.identifier', ['scheme'])
  oneOf(metadata.pageProgression, 'metadata.pageProgression', ['ltr', 'rtl', 'default'])
  if (metadata.accessibility != null) {
    for (const [name, value] of Object.entries(object(metadata.accessibility, 'metadata.accessibility'))) {
      if (typeof value !== 'string') texts(value, `metadata.accessibility.${name}`)
    }
  }
  chapters(spec.chapters, 'chapters')
  for (const [name, needsBytes] of [['resources', false], ['containerEntries', true]] as const) {
    whole(list(spec[name], name)).forEach((entry, i) => {
      const file = object(entry, `${name}[${i}]`)
      if (typeof file.href !== 'string') fail(`${name}[${i}].href`, 'a string')
      if ((needsBytes || file.bytes != null) && !isBytes(file.bytes)) fail(`${name}[${i}].bytes`, 'a Uint8Array')
      strings(file, `${name}[${i}]`, ['mediaType', 'fallbackHref', 'mediaOverlayHref'])
      texts(file.properties, `${name}[${i}].properties`)
      refinements(file.refinements, `${name}[${i}].refinements`)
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
  oneOf(spec.target, 'target', ['epub3+ncx', 'epub3', 'epub2'])
  oneOf(spec.packageDir, 'packageDir', ['ltr', 'rtl', 'auto'])
  if (spec.fixedLayout != null) {
    const { width, height } = object(spec.fixedLayout, 'fixedLayout')
    if (![width, height].every((size) => typeof size === 'number' && size > 0 && size < Infinity)) fail('fixedLayout', 'a width and a height in numbers')
  }
  return withoutNulls(input)
}

export function checkWriteOptions(options: WriteOptions): void {
  const refuse = (what: string): never => {
    throw new SpineError('invalid_input', `write options: ${what}`)
  }
  if (!isObject(options)) refuse('must be an object')
  for (const name of ['target', 'fixedLayout']) renamed(options, name, `spec.${name}`)
  renamed(options, 'accessibility', 'spec.metadata.accessibility')
  renamed(options, 'deterministic', 'always on; metadata.modified sets a date')
  const { compressionLevel: level, prettyPrint, onWarning } = options
  if (level != null && !(Number.isInteger(level) && level >= 0 && level <= 9)) refuse(`compressionLevel must be 0 to 9, got ${level}`)
  if (prettyPrint != null && typeof prettyPrint !== 'boolean') refuse('prettyPrint must be true or false')
  if (onWarning != null && typeof onWarning !== 'function') refuse('onWarning must be a function')
}
