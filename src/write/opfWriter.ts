// ResolvedSpec -> OPF package document (EPUB3 with EPUB2 compat metadata).
import { encodeHref, escapeText, escapeAttr } from './escape'
import { mediaTypeFromHref } from '../util'
import { metaValue } from './model'
import type { Refinement } from '../types'
import type { DublinCoreElement, ResolvedSpec, WriteMetaValue, WritePerson } from './model'

// The OPF lives at the archive ROOT so manifest hrefs are
// archive-root-relative — exactly the convention of spec hrefs and of the
// paths the parser emits. No path translation anywhere.
export const OPF_PATH = 'content.opf'

// EPUB3 landmark types → the EPUB2 guide's closed list; others become `other.*`.
const GUIDE_TYPES: Record<string, string> = {
  bodymatter: 'text',
  titlepage: 'title-page',
  acknowledgments: 'acknowledgements',
  ...Object.fromEntries(
    ['cover', 'toc', 'index', 'glossary', 'bibliography', 'colophon', 'copyright-page', 'dedication',
      'epigraph', 'foreword', 'loi', 'lot', 'notes', 'preface'].map((type) => [type, type]),
  ),
}

function person(p: string | WritePerson): WritePerson {
  return typeof p === 'string' ? { name: p } : p
}

export function buildOpf(spec: ResolvedSpec): string {
  const m = spec.metadata
  const epub2 = spec.target === 'epub2'
  const nl = spec.prettyPrint ? '\n' : ''
  const pad = spec.prettyPrint ? '  ' : ''
  const lines: string[] = []
  const push = (s: string) => lines.push(pad + pad + s)

  // ── metadata ──
  let refineId = 0
  const nextId = (prefix: string) => `${prefix}${++refineId}`
  const refine = (id: string, property: string, value: string | number | undefined, scheme?: string, language?: string, ownId?: string) => {
    if (epub2 || value === undefined || value === '') return
    const schemeAttr = (scheme ? ` scheme="${escapeAttr(scheme)}"` : '') + (language ? ` xml:lang="${escapeAttr(language)}"` : '')
    push(
      `<meta refines="#${id}" property="${escapeAttr(property)}"${ownId ? ` id="${ownId}"` : ''}${schemeAttr}>${escapeText(String(value))}</meta>`,
    )
  }
  const extraRefinements = (id: string, refinements: Refinement[] | undefined) => {
    for (const { property, value, scheme, language, href, mediaType, refinements: own } of epub2 ? [] : refinements ?? []) {
      const ownId = own?.length ? nextId('about') : undefined
      if (href) {
        push(`<link refines="#${id}" rel="${escapeAttr(property)}" href="${escapeAttr(href)}"${mediaType ? ` media-type="${escapeAttr(mediaType)}"` : ''}${ownId ? ` id="${ownId}"` : ''}/>`)
      } else refine(id, property, value, scheme, language, ownId)
      if (ownId && (href || value)) extraRefinements(ownId, own)
    }
  }

  const uidScheme =
    epub2 && spec.identifier.scheme
      ? ` opf:scheme="${escapeAttr(spec.identifier.scheme)}"`
      : ''
  push(`<dc:identifier id="uid"${uidScheme}>${escapeText(spec.identifier.value)}</dc:identifier>`)
  refine('uid', 'identifier-type', spec.identifier.scheme, spec.identifier.authority)
  // one of the list is the book's own; another may have the same value, as calibre's
  const same = (m.identifiers ?? []).filter((i) => i.value === spec.identifier.value)
  const own = same.find((i) => i.scheme === spec.identifier.scheme) ?? same[0]
  for (const ident of m.identifiers ?? []) {
    if (ident === own || ident.value.trim() === '') continue
    const id = nextId('ident')
    const scheme = epub2 && ident.scheme ? ` opf:scheme="${escapeAttr(ident.scheme)}"` : ''
    push(`<dc:identifier id="${id}"${scheme}>${escapeText(ident.value)}</dc:identifier>`)
    refine(id, 'identifier-type', ident.scheme, ident.authority)
  }

  // resolveSpec materialized every dual-layer pair into its refined array
  // (materializeRefined) — this writer reads exactly one layer, no fallbacks.
  const titles = m.titles ?? []
  titles.forEach((t, i) => {
    const id = `title${i + 1}`
    const lang = t.language ? ` xml:lang="${escapeAttr(t.language)}"` : ''
    const fileAs = epub2 && t.fileAs ? ` opf:file-as="${escapeAttr(t.fileAs)}"` : ''
    push(`<dc:title id="${id}"${lang}${fileAs}>${escapeText(t.value)}</dc:title>`)
    refine(id, 'title-type', t.type)
    refine(id, 'file-as', t.fileAs)
    refine(id, 'display-seq', t.displaySeq)
    extraRefinements(id, t.refinements)
  })

  const people = (list: (string | WritePerson)[] | undefined, tag: 'creator' | 'contributor') => {
    ;(list ?? []).forEach((raw, i) => {
      const p = person(raw)
      const id = `${tag}${i + 1}`
      const lang = p.language ? ` xml:lang="${escapeAttr(p.language)}"` : ''
      const fileAs = epub2 && p.fileAs ? ` opf:file-as="${escapeAttr(p.fileAs)}"` : ''
      const role = epub2 && p.role ? ` opf:role="${escapeAttr(p.role)}"` : ''
      push(`<dc:${tag} id="${id}"${lang}${fileAs}${role}>${escapeText(p.name)}</dc:${tag}>`)
      for (const role of [p.role, ...(p.otherRoles ?? [])]) refine(id, 'role', role, 'marc:relators')
      refine(id, 'file-as', p.fileAs)
      refine(id, 'display-seq', p.displaySeq)
      extraRefinements(id, p.refinements)
    })
  }
  people(m.authors, 'creator')
  people(m.contributors, 'contributor')

  for (const lang of m.languages ?? []) {
    push(`<dc:language>${escapeText(lang)}</dc:language>`)
  }
  const emitValues = (
    tag: 'publisher' | 'date' | 'description' | 'subject' | 'rights' | DublinCoreElement,
    entries: (string | WriteMetaValue)[] | undefined,
    typeProperty?: string,
  ) => {
    ;(entries ?? []).forEach((raw, i) => {
      const value = metaValue(raw)
      const id = `${tag}${i + 1}`
      const lang = value.language ? ` xml:lang="${escapeAttr(value.language)}"` : ''
      const fileAs = epub2 && value.fileAs ? ` opf:file-as="${escapeAttr(value.fileAs)}"` : ''
      const role = epub2 && value.role ? ` opf:role="${escapeAttr(value.role)}"` : ''
      if (tag === 'date' && i > 0 && !epub2) {
        push(`<meta property="dcterms:date" id="${id}"${lang}>${escapeText(value.value)}</meta>`)
      } else {
        const event = tag === 'date' && epub2 && value.type ? ` opf:event="${escapeAttr(value.type)}"` : ''
        push(`<dc:${tag} id="${id}"${lang}${fileAs}${role}${event}>${escapeText(value.value)}</dc:${tag}>`)
      }
      refine(id, 'file-as', value.fileAs)
      for (const role of [value.role, ...(value.otherRoles ?? [])]) refine(id, 'role', role, 'marc:relators')
      if (typeProperty) refine(id, typeProperty, value.type)
      if (value.displaySeq !== undefined) refine(id, 'display-seq', value.displaySeq)
      extraRefinements(id, value.refinements)
    })
  }
  emitValues('publisher', m.publishers)
  // EPUB3 has no term of its own for what a date means
  emitValues('date', m.dates, 'dcterms:type')
  emitValues('description', m.descriptions)
  emitValues('subject', m.subjects)
  emitValues('rights', m.rightsEntries)
  for (const [element, entries] of Object.entries(m.dublinCore ?? {})) {
    emitValues(element as DublinCoreElement, entries)
  }
  if (!epub2) push(`<meta property="dcterms:modified">${escapeText(m.modified)}</meta>`)

  const collections = m.collections ?? []
  if (!epub2) {
    collections.forEach((collection, i) => {
      const id = `collection${i + 1}`
      push(`<meta property="belongs-to-collection" id="${id}">${escapeText(collection.name)}</meta>`)
      refine(id, 'collection-type', collection.type)
      refine(id, 'group-position', collection.position)
      extraRefinements(id, collection.refinements)
    })
  }
  if (m.series?.alsoCalibre !== false && m.series) {
    push(`<meta name="calibre:series" content="${escapeAttr(m.series.name)}"/>`)
    const index = String(m.series.index ?? '')
    if (index) {
      push(`<meta name="calibre:series_index" content="${escapeAttr(index)}"/>`)
    }
  }

  if (!epub2) {
    const nameOf = (property: string, value: string) => `${property}\n${value}`
    const refined = new Map<string, Refinement[][]>()
    for (const { property, value, refinements } of m.refinedProperties ?? []) {
      const same = refined.get(nameOf(property, value))
      if (same) same.push(refinements)
      else refined.set(nameOf(property, value), [refinements])
    }
    for (const same of refined.values()) same.reverse() // taken from the end
    for (const [property, value] of Object.entries(m.properties ?? {})) {
      for (const v of value === undefined ? [] : Array.isArray(value) ? value : [value]) {
        const about = refined.get(nameOf(property, v))?.pop()
        const id = about?.length ? nextId('property') : ''
        push(`<meta property="${escapeAttr(property)}"${id && ` id="${id}"`}>${escapeText(v)}</meta>`)
        if (id) extraRefinements(id, about)
      }
    }
  }

  for (const { name, content } of m.namedMeta ?? []) {
    push(`<meta name="${escapeAttr(name)}" content="${escapeAttr(content)}"/>`)
  }

  if (spec.coverHref) {
    // EPUB2 legacy cover pointer (the EPUB3 marker is the manifest property)
    push(`<meta name="cover" content="cover-image"/>`)
  }

  const resourceId = (r: { href: string }, i: number) => (r.href === spec.coverHref ? 'cover-image' : `res${i + 1}`)
  if (!epub2) {
    for (const link of m.links ?? []) {
      const type = link.mediaType ? ` media-type="${escapeAttr(link.mediaType)}"` : ''
      const props = link.properties?.length ? ` properties="${escapeAttr(link.properties.join(' '))}"` : ''
      const id = link.refinements?.length ? nextId('link') : ''
      push(`<link rel="${escapeAttr(link.rel)}" href="${escapeAttr(link.href)}"${type}${props}${id && ` id="${id}"`}/>`)
      if (id) extraRefinements(id, link.refinements)
    }
    spec.chapters.forEach((ch, i) => extraRefinements(`ch${i + 1}`, ch.refinements))
    spec.resources.forEach((r, i) => extraRefinements(resourceId(r, i), r.refinements))
    spec.remoteResources.forEach((r, i) => extraRefinements(`remote${i + 1}`, r.refinements))
  }

  const metadataXml = lines.join(nl)

  // ── manifest ──
  const manifest: string[] = []
  if (!epub2) manifest.push(`<item id="nav" href="${escapeAttr(encodeHref(spec.navHref))}" media-type="application/xhtml+xml" properties="nav"/>`)
  if (spec.target !== 'epub3') {
    manifest.push(`<item id="ncx" href="${escapeAttr(encodeHref(spec.ncxHref))}" media-type="application/x-dtbncx+xml"/>`)
  }
  const idByHref = new Map<string, string>()
  if (!epub2) idByHref.set(spec.navHref, 'nav')
  spec.chapters.forEach((ch, i) => idByHref.set(ch.href, `ch${i + 1}`))
  spec.resources.forEach((r, i) => idByHref.set(r.href, resourceId(r, i)))
  spec.remoteResources.forEach((r, i) => idByHref.set(r.href, `remote${i + 1}`))
  const relationshipAttrs = (item: {
    fallbackHref?: string
    mediaOverlayHref?: string
  }): string => {
    const fallback = item.fallbackHref ? idByHref.get(item.fallbackHref) : undefined
    const mediaOverlay = item.mediaOverlayHref ? idByHref.get(item.mediaOverlayHref) : undefined
    return (
      (fallback ? ` fallback="${escapeAttr(fallback)}"` : '') +
      (!epub2 && mediaOverlay ? ` media-overlay="${escapeAttr(mediaOverlay)}"` : '')
    )
  }
  spec.chapters.forEach((ch, i) => {
    const propAttr =
      !epub2 && ch.manifestProperties.length > 0
        ? ` properties="${escapeAttr(ch.manifestProperties.join(' '))}"`
        : ''
    manifest.push(
      `<item id="ch${i + 1}" href="${escapeAttr(encodeHref(ch.href))}" media-type="${escapeAttr(ch.mediaType)}"${propAttr}${relationshipAttrs(ch)}/>`,
    )
  })
  spec.resources.forEach((r, i) => {
    const id = resourceId(r, i)
    const props = [...(r.properties ?? [])]
    if (r.href === spec.coverHref && !props.includes('cover-image')) props.push('cover-image')
    const propAttr = !epub2 && props.length > 0 ? ` properties="${escapeAttr(props.join(' '))}"` : ''
    const mediaType = r.mediaType || mediaTypeFromHref(r.href) || 'application/octet-stream'
    manifest.push(
      `<item id="${id}" href="${escapeAttr(encodeHref(r.href))}" media-type="${escapeAttr(mediaType)}"${propAttr}${relationshipAttrs(r)}/>`,
    )
  })

  spec.remoteResources.forEach((r, i) => {
    const propAttr = !epub2 && r.properties?.length ? ` properties="${escapeAttr(r.properties.join(' '))}"` : ''
    manifest.push(
      `<item id="remote${i + 1}" href="${escapeAttr(r.href)}" media-type="${escapeAttr(r.mediaType ?? '')}"${propAttr}${relationshipAttrs(r)}/>`,
    )
  })

  // ── guide: EPUB2's landmarks ──
  const references = epub2
    ? spec.landmarks.map((l) => {
        const name = l.epubType ?? 'bodymatter'
        const type = (Object.hasOwn(GUIDE_TYPES, name) ? GUIDE_TYPES[name] : undefined) ?? (name.startsWith('other.') ? name : `other.${name}`)
        return `<reference type="${escapeAttr(type)}" title="${escapeAttr(l.label)}" href="${escapeAttr(encodeHref(l.href))}"/>`
      })
    : []

  // ── spine ──
  const spineAttrs =
    (spec.target !== 'epub3' ? ' toc="ncx"' : '') +
    (!epub2 && m.pageProgression ? ` page-progression-direction="${escapeAttr(m.pageProgression)}"` : '')
  const spine = spec.chapters.map((ch, i) => {
    const props = ch.spineProperties.join(' ')
    const propAttr = !epub2 && props ? ` properties="${escapeAttr(props)}"` : ''
    return `<itemref idref="ch${i + 1}"${ch.linear ? '' : ' linear="no"'}${propAttr}/>`
  })

  const indent = (arr: string[]) => arr.map((s) => pad + pad + s).join(nl)
  const version = epub2 ? '2.0' : '3.0'
  const opfNamespace = epub2 ? ' xmlns:opf="http://www.idpf.org/2007/opf"' : ''
  return (
    `<?xml version="1.0" encoding="UTF-8"?>${nl}` +
    `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"${opfNamespace} version="${version}" unique-identifier="uid"${!epub2 && spec.packagePrefix ? ` prefix="${escapeAttr(spec.packagePrefix)}"` : ''}${spec.packageLanguage ? ` xml:lang="${escapeAttr(spec.packageLanguage)}"` : ''}${spec.packageDir ? ` dir="${escapeAttr(spec.packageDir)}"` : ''}>${nl}` +
    `${pad}<metadata>${nl}${metadataXml}${nl}${pad}</metadata>${nl}` +
    `${pad}<manifest>${nl}${indent(manifest)}${nl}${pad}</manifest>${nl}` +
    `${pad}<spine${spineAttrs}>${nl}${indent(spine)}${nl}${pad}</spine>${nl}` +
    (references.length > 0 ? `${pad}<guide>${nl}${indent(references)}${nl}${pad}</guide>${nl}` : '') +
    `</package>${nl}`
  )
}
