import { describe, it, expect } from 'vitest'
import { strFromU8 } from 'fflate'
import { unzipSync } from 'fflate'
import { parse, isSpineError, flattenToc } from '../src/index'
import {
  writeEpub,
  blocksToXhtml,
  bookToSpec,
  extractDocumentMetadata,
  relativizeHref,
} from '../src/write/index'
import { parseXhtmlBlocks } from '../src/xhtml'
import { blocksToText } from '../src/chunk'
import type { Block } from '../src/types'
import type { EpubSpec } from '../src/write/model'

const BLOCKS: Block[] = [
  { kind: 'heading', level: 1, inlines: [{ kind: 'text', text: 'Chapter One' }], anchors: ['c1'] },
  {
    kind: 'paragraph',
    inlines: [
      { kind: 'text', text: 'Plain ' },
      { kind: 'text', text: 'styled', emph: true, strong: true },
      { kind: 'text', text: ' and a ' },
      { kind: 'link', text: 'link', href: 'text/ch00002.xhtml#c2' },
      { kind: 'text', text: ' plus ' },
      { kind: 'image', src: 'images/pic.png', alt: 'pic' },
    ],
    anchors: [],
  },
]

function baseSpec(): EpubSpec {
  return {
    metadata: {
      title: 'Written Book',
      authors: [{ name: 'Ann Author', fileAs: 'Author, Ann', role: 'aut' }],
      language: 'en',
      series: { name: 'The Series', index: '2' },
      pageProgression: 'rtl',
      properties: { 'rendition:layout': 'reflowable', 'schema:accessibilityFeature': ['structuralNavigation', 'alternativeText'] },
      identifiers: [{ value: 'urn:isbn:9780000000009', scheme: 'ISBN' }],
    },
    chapters: [
      { title: 'One', content: BLOCKS },
      {
        title: 'Two',
        content: { xhtml: '<h1 id="c2">Two</h1><p>From a fragment with <em>style</em>.</p>' },
        tocChildren: [{ title: 'Two point one', content: { text: 'First para.\n\nSecond para.' } }],
      },
    ],
    resources: [{ href: 'images/pic.png', bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) }],
    cover: { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), mediaType: 'image/jpeg' },
  }
}

describe('writeEpub end-to-end', () => {
  const bytes = writeEpub(baseSpec())
  const book = parse(bytes)

  it('produces a parseable book with full metadata', () => {
    expect(book.metadata.title).toBe('Written Book')
    expect(book.metadata.authors).toEqual(['Ann Author'])
    expect(book.metadata.creators[0].fileAs).toBe('Author, Ann')
    expect(book.metadata.creators[0].role).toBe('aut')
    expect(book.metadata.series).toBe('The Series')
    expect(book.metadata.seriesIndex).toBe('2')
    expect(book.pageProgression).toBe('rtl')
    expect(book.metadata.properties['rendition:layout']).toEqual(['reflowable'])
    expect(book.metadata.properties['schema:accessibilityFeature']).toEqual([
      'structuralNavigation',
      'alternativeText',
    ])
    expect(book.metadata.identifiers.some((i) => i.value === 'urn:isbn:9780000000009')).toBe(true)
    expect(book.metadata.coverHref).toBe('images/cover.jpg')
    expect(book.warnings).toEqual([])
  })

  it('round-trips Block[] content byte-equal', () => {
    expect(book.blocks(0)).toEqual(BLOCKS)
  })

  it('builds a nested TOC (nav) with working targets', () => {
    const flat = flattenToc(book.toc)
    expect(flat.map((t) => [t.label, t.depth])).toEqual([
      ['One', 0],
      ['Two', 0],
      ['Two point one', 1],
    ])
    const ref = book.resolveAnchor(flat[0].href + '#c1')
    expect(ref?.spineIndex).toBe(0)
  })

  it('handles xhtml-fragment and plain-text chapter content', () => {
    const two = blocksToText(book.blocks(1))
    expect(two).toContain('From a fragment with style.')
    const three = blocksToText(book.blocks(2))
    expect(three).toBe('First para.\n\nSecond para.')
  })

  it('internal links and image srcs re-resolve to archive paths', () => {
    const inlines = book.blocks(0)[1].inlines!
    expect(inlines.find((i) => i.kind === 'link')!.href).toBe('text/ch00002.xhtml#c2')
    expect(inlines.find((i) => i.kind === 'image')!.src).toBe('images/pic.png')
    expect(book.openResource('images/pic.png')).toBeDefined()
  })

  it('emits NCX alongside nav by default and its TOC matches', () => {
    const ncx = book.openResource('toc.ncx')
    expect(ncx).toBeDefined()
    const navOnly = parse(writeEpub({ ...baseSpec(), options: { target: 'epub3' } }))
    expect(navOnly.openResource('toc.ncx')).toBeUndefined()
    expect(flattenToc(navOnly.toc).map((t) => t.label)).toEqual(
      flattenToc(book.toc).map((t) => t.label),
    )
  })

  it('mimetype is the first entry and stored uncompressed', () => {
    // local file header: sig(4) ver(2) flags(2) method(2)... name at 30
    expect(bytes[0]).toBe(0x50)
    expect(bytes[1]).toBe(0x4b)
    const method = bytes[8] | (bytes[9] << 8)
    expect(method).toBe(0)
    const nameLen = bytes[26] | (bytes[27] << 8)
    const name = String.fromCharCode(...bytes.subarray(30, 30 + nameLen))
    expect(name).toBe('mimetype')
  })

  it('is deterministic: identical spec, identical bytes', () => {
    const a = writeEpub(baseSpec())
    const b = writeEpub(baseSpec())
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
  })
})

describe('compatibility and metadata fidelity', () => {
  it('writes a conforming EPUB2 package with NCX-only navigation', () => {
    const epub2 = parse(
      writeEpub({
        metadata: {
          title: 'EPUB Two',
          authors: [{ name: 'Author', fileAs: 'Author, A.', role: 'aut' }],
          identifier: { value: 'urn:uuid:123e4567-e89b-12d3-a456-426614174000', scheme: 'UUID' },
        },
        chapters: [
          {
            title: 'Chapter',
            content: [
              {
                kind: 'paragraph',
                epubType: 'footnote',
                inlines: [{ kind: 'text', text: 'Legacy content.' }],
                anchors: ['legacy'],
              },
            ],
          },
        ],
        options: { target: 'epub2' },
      }),
    )

    expect(epub2.openResource('nav.xhtml')).toBeUndefined()
    expect(epub2.openResource('toc.ncx')).toBeDefined()
    expect(flattenToc(epub2.toc).map((item) => item.label)).toEqual(['Chapter'])

    const opf = strFromU8(epub2.openResource('content.opf')!)
    expect(opf).toContain('version="2.0"')
    expect(opf).toContain('opf:role="aut"')
    expect(opf).toContain('opf:scheme="UUID"')
    expect(opf).not.toContain('property="dcterms:modified"')
    expect(opf).not.toContain('properties="nav"')

    const xhtml = strFromU8(epub2.openResource('text/ch00001.xhtml')!)
    expect(xhtml).toContain('XHTML 1.1')
    expect(xhtml).not.toContain('epub:type')
  })

  it('round-trips repeated refined metadata and accessibility convenience fields', () => {
    const written = parse(
      writeEpub({
        metadata: {
          title: 'Metadata',
          titles: [
            { value: 'Metadata', type: 'main', language: 'en', displaySeq: 1 },
            { value: 'The Subtitle', type: 'subtitle', language: 'en', displaySeq: 2 },
          ],
          authors: [
            {
              name: 'Ann Author',
              fileAs: 'Author, Ann',
              role: 'aut',
              language: 'en',
              displaySeq: 1,
              properties: { 'alternate-script': 'kana' },
            },
          ],
          publishers: [
            { value: 'First House', language: 'en' },
            { value: 'Second House', language: 'fr' },
          ],
          dates: [
            { value: '2020-01-01', type: 'publication' },
            { value: '2021-01-01', type: 'reprint' },
          ],
          descriptions: [{ value: 'Description', language: 'en' }],
          subjects: [{ value: 'Testing', language: 'en' }, 'EPUB'],
          rightsEntries: [{ value: 'Public domain', language: 'en' }],
          collections: [
            { name: 'A Series', type: 'series', position: '2' },
            { name: 'A Set', type: 'set' },
          ],
        },
        chapters: [{ title: 'Only', content: [] }],
        options: {
          accessibility: {
            feature: ['structuralNavigation'],
            mode: 'textual',
            hazard: ['none'],
            summary: 'Accessible text.',
          },
        },
      }),
    )

    expect(written.metadata.titles.map((v) => [v.value, v.scheme, v.displaySeq])).toEqual([
      ['Metadata', 'main', 1],
      ['The Subtitle', 'subtitle', 2],
    ])
    expect(written.metadata.creators[0]).toMatchObject({
      value: 'Ann Author',
      fileAs: 'Author, Ann',
      role: 'aut',
      language: 'en',
      displaySeq: 1,
    })
    expect(written.metadata.creators[0].refinements['alternate-script']).toBe('kana')
    expect(written.metadata.publishers.map((v) => [v.value, v.language])).toEqual([
      ['First House', 'en'],
      ['Second House', 'fr'],
    ])
    expect(written.metadata.dates.map((v) => [v.value, v.scheme])).toEqual([
      ['2020-01-01', 'publication'],
      ['2021-01-01', 'reprint'],
    ])
    expect(written.metadata.collections.map((v) => [v.name, v.type, v.position])).toEqual([
      ['A Series', 'series', '2'],
      ['A Set', 'set', ''],
    ])
    expect(written.metadata.properties['schema:accessibilityFeature']).toEqual([
      'structuralNavigation',
    ])
    expect(written.metadata.properties['schema:accessibilitySummary']).toEqual([
      'Accessible text.',
    ])
  })

  it('derives the default identifier from content, not only title and href', () => {
    const make = (text: string) =>
      parse(
        writeEpub({
          metadata: { title: 'Same' },
          chapters: [
            {
              title: 'Same',
              content: [
                { kind: 'paragraph', inlines: [{ kind: 'text', text }], anchors: [] },
              ],
            },
          ],
        }),
      ).metadata.identifiers[0].value

    expect(make('first')).not.toBe(make('second'))
  })
})

describe('writeEpub validation', () => {
  const code = (fn: () => unknown): string => {
    try {
      fn()
    } catch (e) {
      if (isSpineError(e)) return e.code
      throw e
    }
    return ''
  }

  it('rejects missing title / chapters / duplicate hrefs / unresolved refs', () => {
    expect(code(() => writeEpub({ metadata: { title: '' }, chapters: [] } as never))).toBe('invalid_spec')
    expect(code(() => writeEpub({ metadata: { title: 'x' }, chapters: [] }))).toBe('invalid_spec')
    expect(
      code(() =>
        writeEpub({
          metadata: { title: 'x' },
          chapters: [
            { title: 'a', content: [], href: 'same.xhtml' },
            { title: 'b', content: [], href: 'same.xhtml' },
          ],
        }),
      ),
    ).toBe('duplicate_href')
    expect(
      code(() =>
        writeEpub({
          metadata: { title: 'x' },
          chapters: [{ title: 'a', content: [] }],
          cover: { href: 'images/missing.png' },
        }),
      ),
    ).toBe('unresolved_reference')
  })

  it('warns about images referenced but not supplied', () => {
    const warnings: string[] = []
    writeEpub({
      metadata: { title: 'x' },
      chapters: [
        {
          title: 'a',
          content: [
            { kind: 'paragraph', inlines: [{ kind: 'image', src: 'images/nope.png', alt: '' }], anchors: [] },
          ],
        },
      ],
      options: { onWarning: (w) => warnings.push(`${w.code}:${w.message}`) },
    })
    expect(warnings.some((w) => w.startsWith('resource:') && w.includes('images/nope.png'))).toBe(true)
  })
})

describe('blocksToXhtml standalone', () => {
  it('round-trips a hand-built canonical model', () => {
    const xhtml = blocksToXhtml(BLOCKS, { title: 't', baseHref: 'text/ch00001.xhtml' })
    const reparsed = parseXhtmlBlocks(xhtml, { baseHref: 'text/ch00001.xhtml' })
    expect(reparsed).toEqual(BLOCKS)
  })

  it('relativizeHref covers the path shapes', () => {
    expect(relativizeHref('images/x.png', 'text/ch1.xhtml')).toBe('../images/x.png')
    expect(relativizeHref('text/ch2.xhtml#f', 'text/ch1.xhtml')).toBe('ch2.xhtml#f')
    expect(relativizeHref('text/ch1.xhtml#f', 'text/ch1.xhtml')).toBe('#f')
    expect(relativizeHref('root.xhtml', 'text/deep/ch1.xhtml')).toBe('../../root.xhtml')
    expect(relativizeHref('https://x.test/a', 'text/ch1.xhtml')).toBe('https://x.test/a')
  })
})

describe('bookToSpec normalizer (whole corpus)', async () => {
  const { readFileSync, readdirSync } = await import('node:fs')
  const { resolve } = await import('node:path')
  const FIXTURES = resolve('test/fixtures')

  for (const fixture of readdirSync(FIXTURES).filter((f) => f.endsWith('.epub'))) {
    it(`rebuilds ${fixture} losslessly`, { timeout: 60000 }, () => {
      const original = parse(new Uint8Array(readFileSync(resolve(FIXTURES, fixture))))
      const rebuilt = parse(writeEpub(bookToSpec(original)))

      expect(rebuilt.metadata.title).toBe(original.metadata.title)
      expect(rebuilt.metadata.authors).toEqual(original.metadata.authors)
      expect(rebuilt.metadata.language).toBe(original.metadata.language)
      // Documented normalization: the writer always encodes file-as/role/
      // title-type/date-type/display-seq as EPUB3 refine metas, so books that
      // carried them as EPUB2 opf: attributes gain refinements entries on
      // rebuild. The facts themselves are compared via the first-class fields
      // below; only refinements BEYOND the promoted set must round-trip.
      const PROMOTED = ['file-as', 'role', 'title-type', 'date-type', 'display-seq']
      const values = (items: typeof original.metadata.titles) =>
        items.map((item) => ({
          value: item.value,
          language: item.language,
          scheme: item.scheme,
          fileAs: item.fileAs,
          role: item.role,
          displaySeq: item.displaySeq,
          refinements: Object.fromEntries(
            Object.entries(item.refinements).filter(([k]) => !PROMOTED.includes(k)),
          ),
        }))
      expect(values(rebuilt.metadata.titles)).toEqual(values(original.metadata.titles))
      expect(values(rebuilt.metadata.creators)).toEqual(values(original.metadata.creators))
      expect(values(rebuilt.metadata.contributors)).toEqual(values(original.metadata.contributors))
      expect(values(rebuilt.metadata.publishers)).toEqual(values(original.metadata.publishers))
      expect(values(rebuilt.metadata.dates)).toEqual(values(original.metadata.dates))
      expect(values(rebuilt.metadata.subjects)).toEqual(values(original.metadata.subjects))
      expect(values(rebuilt.metadata.rights)).toEqual(values(original.metadata.rights))
      expect(values(rebuilt.metadata.descriptions)).toEqual(values(original.metadata.descriptions))
      expect(
        rebuilt.metadata.identifiers.map((item) => [item.value, item.type || item.scheme]),
      ).toEqual(original.metadata.identifiers.map((item) => [item.value, item.type || item.scheme]))
      expect(
        rebuilt.metadata.collections.map((item) => [item.name, item.type, item.position]),
      ).toEqual(original.metadata.collections.map((item) => [item.name, item.type, item.position]))
      expect(rebuilt.metadata.properties).toEqual(original.metadata.properties)
      expect(rebuilt.pageProgression).toBe(original.pageProgression)
      expect(rebuilt.spine.length).toBe(original.spine.length)
      expect(flattenToc(rebuilt.toc).map((t) => [t.label, t.href])).toEqual(
        flattenToc(original.toc).map((t) => [t.label, t.href]),
      )
      // blocks are carried over verbatim, so the models must be deep-equal
      for (let i = 0; i < original.spine.length; i++) {
        expect(rebuilt.blocks(i), `spine ${i} blocks`).toEqual(original.blocks(i))
        const originalItem = original.spine[i]
        const rebuiltItem = rebuilt.spine[i]
        const originalDocument = original.openTextResource(originalItem.href)
        const rebuiltDocument = rebuilt.openTextResource(rebuiltItem.href)
        expect(originalDocument, `spine ${i} source document`).toBeDefined()
        expect(rebuiltDocument, `spine ${i} rebuilt document`).toBeDefined()
        const originalAttachments = extractDocumentMetadata(originalDocument!, originalItem.href)
        const rebuiltAttachments = extractDocumentMetadata(rebuiltDocument!, rebuiltItem.href)
        expect(rebuiltAttachments.stylesheetHrefs, `spine ${i} stylesheet links`).toEqual(
          originalAttachments.stylesheetHrefs,
        )
        expect(rebuiltAttachments.inlineStyles, `spine ${i} inline styles`).toEqual(
          originalAttachments.inlineStyles,
        )
        expect(rebuiltAttachments.viewport, `spine ${i} viewport`).toBe(
          originalAttachments.viewport,
        )
        expect(rebuiltAttachments.language, `spine ${i} document language`).toBe(
          originalAttachments.language,
        )
        expect(rebuiltAttachments.dir, `spine ${i} document direction`).toBe(
          originalAttachments.dir,
        )
        expect(rebuiltAttachments.epubPrefix, `spine ${i} epub prefix`).toBe(
          originalAttachments.epubPrefix,
        )
        expect(rebuiltItem.properties, `spine ${i} itemref properties`).toEqual(
          originalItem.properties,
        )
        expect(
          rebuilt.manifest.get(rebuiltItem.idRef)?.properties,
          `spine ${i} manifest properties`,
        ).toEqual(original.manifest.get(originalItem.idRef)?.properties)
      }
      const chOrig = original.chapters()
      const chNew = rebuilt.chapters()
      expect(chNew.map((c) => c.title)).toEqual(chOrig.map((c) => c.title))
      expect(chNew.map((c) => c.text)).toEqual(chOrig.map((c) => c.text))
    })
  }
})

describe('bookToSpec document fidelity', () => {
  const fullDocument = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="ja">
<head><title>Rich chapter</title><link rel="stylesheet" type="text/css" href="../styles/book.css"/></head>
<body><section epub:type="chapter"><p>Text <math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math></p><svg xmlns="http://www.w3.org/2000/svg"><text>chart</text></svg><audio src="../media/sample.mp3">fallback</audio></section></body>
</html>`
  const source = writeEpub({
    metadata: { title: 'Document fidelity', language: 'ja' },
    chapters: [
      {
        title: 'Rich chapter',
        href: 'text/chapter.xhtml',
        content: { xhtml: fullDocument },
      },
    ],
    resources: [
      {
        href: 'styles/book.css',
        bytes: new TextEncoder().encode('body { line-height: 1.6 }'),
        mediaType: 'text/css',
      },
      {
        href: 'media/sample.mp3',
        bytes: new Uint8Array([1, 2, 3]),
        mediaType: 'audio/mpeg',
      },
    ],
  })

  it('carries document stylesheet references into the normalized chapter spec', () => {
    const spec = bookToSpec(parse(source))
    expect(spec.chapters[0].cssHrefs).toEqual(['styles/book.css'])
    const rewritten = parse(writeEpub(spec))
    const xhtml = rewritten.openTextResource('text/chapter.xhtml')
    expect(xhtml).toContain('href="../styles/book.css"')
  })

  it('optionally passes complete source documents through without losing unmodeled markup', () => {
    const original = parse(source)
    const spec = bookToSpec(original, { preserveDocumentXhtml: true })
    expect(spec.chapters[0].content).toEqual({
      xhtmlBytes: original.openResource('text/chapter.xhtml'),
    })
    const rewritten = parse(writeEpub(spec))
    expect(rewritten.openTextResource('text/chapter.xhtml')).toBe(fullDocument)
    expect(rewritten.openResource('text/chapter.xhtml')).toEqual(
      original.openResource('text/chapter.xhtml'),
    )
  })
})

// R3.6 (docs/R3-data-model-review.md): a set simple metadata field is
// authoritative for the PRIMARY refined entry; the rest of the refined
// array survives. The Librium double-override workaround becomes obsolete.
describe('metadata dual-layer merge', () => {
  const spec = (metadata: EpubSpec['metadata']): EpubSpec => ({
    metadata,
    chapters: [{ title: 'C1', content: { text: 'body' } }],
  })

  it('title override beats a stale refined main title, keeps the subtitle', () => {
    const book = parse(
      writeEpub(
        spec({
          title: 'New Title',
          titles: [
            { value: 'Old Title', type: 'main' },
            { value: 'A Subtitle', type: 'subtitle' },
          ],
        }),
      ),
    )
    expect(book.metadata.title).toBe('New Title')
    expect(book.metadata.titles.map((t) => t.value)).toEqual(['New Title', 'A Subtitle'])
  })

  it('description/publisher overrides replace entry 0, keep the rest', () => {
    const book = parse(
      writeEpub(
        spec({
          title: 'T',
          description: 'edited',
          descriptions: ['stale', 'second opinion'],
          publisher: 'New House',
          publishers: [{ value: 'Old House', language: 'en' }],
        }),
      ),
    )
    expect(book.metadata.descriptions.map((d) => d.value)).toEqual(['edited', 'second opinion'])
    expect(book.metadata.publishers.map((p) => p.value)).toEqual(['New House'])
    expect(book.metadata.publishers[0].language).toBe('en') // refinements survive
  })

  it('series override beats a stale series-typed collection (belongs-to and calibre agree)', () => {
    const book = parse(
      writeEpub(
        spec({
          title: 'T',
          series: { name: 'Real Series', index: '2' },
          collections: [
            { name: 'Stale Series', type: 'series', position: '1' },
            { name: 'A Set', type: 'set' },
          ],
        }),
      ),
    )
    expect(book.metadata.series).toBe('Real Series')
    expect(book.metadata.seriesIndex).toBe('2')
    expect(book.metadata.collections.map((c) => c.name)).toContain('A Set')
    expect(book.metadata.collections.map((c) => c.name)).not.toContain('Stale Series')
  })

  it('absent simple field defers to the refined layer (round-trip fidelity)', () => {
    const book = parse(
      writeEpub(
        spec({
          title: 'T',
          descriptions: ['only refined'],
        }),
      ),
    )
    expect(book.metadata.descriptions.map((d) => d.value)).toEqual(['only refined'])
  })
})

// R3 decision 9 (R2 finding 2): cover.bytes owns its path — a colliding
// resource is replaced with a warning, so re-exporting a written book with
// a new cover cannot throw duplicate_href.
describe('cover replaces colliding resource', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])
  it('replaces a resource occupying the default cover path, with a warning', () => {
    const warnings: string[] = []
    const bytes = writeEpub({
      metadata: { title: 'T' },
      chapters: [{ title: 'C1', content: { text: 'body' } }],
      resources: [{ href: 'images/cover.png', bytes: new Uint8Array([1, 2, 3]), mediaType: 'image/png' }],
      cover: { bytes: PNG, mediaType: 'image/png' },
      options: { onWarning: (w) => warnings.push(`${w.code}:${w.message}`) },
    })
    const book = parse(bytes)
    expect(book.cover()?.bytes.length).toBe(PNG.length)
    expect(warnings.some((w) => w.startsWith('resource:cover replaces resource'))).toBe(true)
  })

  it('re-export of own output with a fresh cover round-trips (the Librium case)', () => {
    const first = parse(
      writeEpub({
        metadata: { title: 'T' },
        chapters: [{ title: 'C1', content: { text: 'body' } }],
        cover: { bytes: PNG, mediaType: 'image/png' },
      }),
    )
    const spec2 = bookToSpec(first)
    spec2.cover = { bytes: PNG, mediaType: 'image/png' } // no resource pre-filtering
    const second = parse(writeEpub(spec2))
    expect(second.cover()?.bytes.length).toBe(PNG.length)
    expect(second.metadata.title).toBe('T')
  })

  it.each([['a%3fb.xhtml', 'a%3Fb.xhtml'], ['a b.xhtml', 'a%20b.xhtml'], ['100% done%3f.xhtml', '100% done%3F.xhtml']])('two names of one file throw duplicate_href: %s, %s', (...hrefs) => {
    const chapters = hrefs.map((href) => ({ href, title: href, content: { text: href } }))
    expect(() => writeEpub({ metadata: { title: 'T' }, chapters })).toThrowError(expect.objectContaining({ code: 'duplicate_href' }))
  })

  it('refuses a chapter path no reader would find', () => {
    for (const href of ['%256Eav.xhtml', '%2e/a.xhtml', 'x/%2E%2e/a.xhtml', '%4DETA-INF/x.xhtml']) {
      expect(() => writeEpub({ metadata: { title: 'T' }, chapters: [{ href, title: 'C', content: { text: 'x' } }] }))
        .toThrowError(expect.objectContaining({ code: 'invalid_spec' }))
    }
  })

  it('keeps an escaped slash apart from a folder, as readers do', () => {
    const chapters = ['text%2Fone.xhtml', 'text/one.xhtml'].map((href) => ({ href, title: href, content: { text: href } }))
    expect(parse(writeEpub({ metadata: { title: 'T' }, chapters })).spine).toHaveLength(2)
  })

  it('is fast with thousands of names that cannot be decoded', { timeout: 60_000 }, () => {
    const resources = Array.from({ length: 4000 }, (_, i) => ({ href: `${i}-${(i % 2 ? '%ff-' : '%c0%80%ff').repeat(40)}.txt`, bytes: new Uint8Array([1]), mediaType: 'text/plain' }))
    const start = performance.now()
    writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'C', content: { text: 'x' } }], resources })
    expect(performance.now() - start).toBeLessThan(2500)
  })

  it('keeps the name of the cover it replaces, which other entries refer to', () => {
    const png = (href: string, n: number) => ({ href, bytes: new Uint8Array([n]), mediaType: 'image/png' })
    const book = parse(writeEpub({
      metadata: { title: 'T' }, chapters: [{ title: 'C', content: { text: 'x' } }], cover: png('a%20b.png', 2),
      resources: [png('a b.png', 1), { ...png('c.png', 3), fallbackHref: 'a b.png' }],
    }))
    expect(book.cover()?.bytes).toEqual(new Uint8Array([2]))
  })

  it('keeps container entries whose names only look alike', () => {
    const containerEntries = ['META-INF/a b.xml', 'META-INF/a%20b.xml'].map((href) => ({ href, bytes: new Uint8Array([60]) }))
    const files = unzipSync(writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'C', content: { text: 'x' } }], containerEntries }))
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['META-INF/a b.xml', 'META-INF/a%20b.xml']))
  })

  it.each(['1', '__proto__'])('refuses the file name %s, which would break the archive', (href) => {
    const resources = [{ href, bytes: new Uint8Array([1]), mediaType: 'image/png' }]
    expect(() => writeEpub({ metadata: { title: 'T' }, chapters: [{ title: 'C', content: { text: 'x' } }], resources }))
      .toThrowError(expect.objectContaining({ code: 'invalid_spec' }))
  })

  it('a CHAPTER on the cover path still throws duplicate_href', () => {
    expect(() =>
      writeEpub({
        metadata: { title: 'T' },
        chapters: [{ title: 'C1', content: { text: 'body' }, href: 'images/cover.jpg.xhtml' }],
        cover: { bytes: PNG, mediaType: 'image/jpeg', href: 'images/cover.jpg.xhtml' },
      }),
    ).toThrowError(/chapter href must end|duplicate archive path/)
  })
})

// Review-run regressions (R3 phase review): the merge must never mis-fire
// on layer disagreements the PARSER itself produces.
describe('dual-layer merge — review regressions', () => {
  const wrap = (metadata: EpubSpec['metadata']) =>
    parse(writeEpub({ metadata, chapters: [{ title: 'C', content: { text: 'x' } }] }))

  it('a book whose main dc:title is not listed first round-trips intact', () => {
    // parser: meta.title prefers the main-typed entry even when a
    // collection/subtitle entry is listed first; the layers then agree, so
    // the merge is a no-op on the bookToSpec round-trip.
    const src = writeEpub({
      metadata: {
        title: 'Book One',
        titles: [
          { value: 'The Trilogy', type: 'collection' },
          { value: 'Book One', type: 'main' },
        ],
      },
      chapters: [{ title: 'C', content: { text: 'x' } }],
    })
    const book = parse(src)
    expect(book.metadata.title).toBe('Book One')
    const round = parse(writeEpub(bookToSpec(book)))
    expect(round.metadata.title).toBe('Book One')
    expect(round.metadata.titles.map((t) => t.value)).toEqual(['The Trilogy', 'Book One'])
  })

  it('all-typed non-main titles get no duplicate main entry injected', () => {
    const book = wrap({
      title: 'Solo Edition',
      titles: [{ value: 'Solo Edition', type: 'edition' }],
    })
    expect(book.metadata.titles.length).toBe(1)
  })

  it('series rename without an index keeps the stored position', () => {
    const book = wrap({
      title: 'T',
      series: { name: 'New Name' },
      collections: [{ name: 'Old Name', type: 'series', position: '3' }],
    })
    expect(book.metadata.series).toBe('New Name')
    expect(book.metadata.seriesIndex).toBe('3')
  })

  it('series does not inject a belongs-to-collection next to unrelated collections', () => {
    const book = wrap({
      title: 'T',
      series: { name: 'Calibre Only', index: '2' },
      collections: [{ name: 'A Set', type: 'set' }],
    })
    // series is expressed via the calibre metas; collections keep only 'A Set'
    expect(book.metadata.collections.map((c) => c.name)).toEqual(['A Set'])
    expect(book.metadata.series).toBe('Calibre Only')
    expect(book.metadata.seriesIndex).toBe('2')
  })

  it('cover replacement refuses a NON-image resource at the cover path', () => {
    expect(() =>
      writeEpub({
        metadata: { title: 'T' },
        chapters: [{ title: 'C', content: { text: 'x' } }],
        resources: [{ href: 'images/cover.jpg', bytes: new Uint8Array([1]), mediaType: 'text/css' }],
        cover: { bytes: new Uint8Array([1, 2]), mediaType: 'image/jpeg' },
      }),
    ).toThrowError(/duplicate archive path/)
  })
})
