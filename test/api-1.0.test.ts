// What the public API promises: every setting works or says why it does not, and
// a wrong argument is refused by name.
import { describe, expect, it } from 'vitest'
import { comparePositions, indexAt, isSpineError, parse, type ChapterOptions, type ParseOptions } from '../src/index'
import { bookToSpec, writeEpub, type BookToSpecOptions, type EpubSpec, type WriteOptions } from '../src/write'
import { findChapters, textToBook, textToEpub, textToSpec, type TextIngestOptions, type TextInput } from '../src/read/text'
import { CONTAINER_XML, makeZip } from './helpers'

const page = (body: string, head = '', attrs = 'lang="fr" xml:lang="fr"') =>
  `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" ${attrs}><head><title>Page</title>${head}</head><body>${body}</body></html>`
const nav = page('<nav epub:type="toc"><ol><li><a href="a.xhtml">Alpha</a></li></ol></nav>', '', 'xmlns:epub="http://www.idpf.org/2007/ops"')
const zip = (metadata = '', files: Record<string, string> = {}) =>
  makeZip({
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title id="t">T</dc:title><dc:creator id="c">Ann</dc:creator><dc:identifier id="u">x</dc:identifier><dc:language>fr</dc:language>${metadata}</metadata><manifest><item id="n" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/><item id="s" href="s.css" media-type="text/css"/><item id="s2" href="s2.css" media-type="text/css"/></manifest><spine><itemref idref="a"/></spine></package>`,
    'OEBPS/nav.xhtml': nav,
    'OEBPS/a.xhtml': page('<p>x</p>', '<link rel="stylesheet" type="text/css" href="s.css"/><meta name="k" content="v"/><style>p{}</style>'),
    'OEBPS/s.css': 'p{}',
    'OEBPS/s2.css': 'p{}',
    ...files,
  })
const spec = (more: Partial<EpubSpec> = {}): EpubSpec => ({ metadata: { title: 'T' }, chapters: [{ title: 'A', content: { text: 'x' } }], ...more })
const write = (input: EpubSpec, options: WriteOptions = {}) => {
  const warnings: string[] = []
  const book = parse(writeEpub(input, { ...options, onWarning: (w) => warnings.push(w.message) }))
  return { book, warnings, opf: book.openTextResource(book.rootfilePath)! }
}
const refused = (run: () => unknown, code: string, message: string) => {
  try {
    run()
  } catch (error) {
    expect(isSpineError(error) && error.code, String(error)).toBe(code)
    expect(String(error)).toContain(message)
    return
  }
  expect.unreachable(`not refused: ${message}`)
}

describe('fields of a page that is kept', () => {
  const read = () => bookToSpec(parse(zip()))
  it('are silent when nothing was changed', () => {
    expect(write(read()).warnings).toEqual([])
    expect(write(bookToSpec(parse(zip()), { documents: 'keep' })).warnings).toEqual([])
  })
  it('are silent when the page only got a new doctype and encoding', () => {
    for (const meta of ['<meta http-equiv="Content-Type" content="text/html; charset=UTF-8"/>', '<meta charset="UTF-8"/>']) {
      const old = page('<p>x</p>', meta).replace('<!DOCTYPE html>', '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">')
      expect(write(bookToSpec(parse(zip('', { 'OEBPS/a.xhtml': old })))).warnings).toEqual([])
    }
  })
  it.each<[string, (chapter: EpubSpec['chapters'][number]) => void]>([
    ['language', (c) => (c.language = 'de')],
    ['dir', (c) => (c.dir = 'rtl')],
    ['documentTitle', (c) => (c.documentTitle = 'Other')],
    ['viewport', (c) => (c.viewport = 'width=1')],
    ['bodyAttributes', (c) => (c.bodyAttributes = { class: 'x' })],
    ['headMetadata', (c) => c.headMetadata!.pop()],
    ['inlineStyles', (c) => c.inlineStyles!.pop()],
    ['cssHrefs', (c) => c.cssHrefs!.push('OEBPS/s2.css')],
    ['cssHrefs', (c) => (c.cssHrefs = [])],
    ['headLinks', (c) => { c.cssHrefs = undefined; c.headLinks = [{ rel: 'stylesheet', type: 'text/css', href: 'OEBPS/s.css', media: 'print' }] }],
    ['headLinks', (c) => c.headLinks!.push({ rel: 'author', href: 'https://x.test/' })],
  ])('warn when changed: %s', (field, change) => {
    const changed = read()
    change(changed.chapters[0])
    expect(write(changed).warnings).toEqual([expect.stringMatching(new RegExp(`^${field} of "Alpha" has no effect`))])
  })
  it('work on a page made of blocks', () => {
    const changed = bookToSpec(parse(zip()), { documents: 'rebuild' })
    changed.chapters[0].language = 'de'
    changed.chapters[0].cssHrefs = ['OEBPS/s2.css']
    const { book, warnings } = write(changed)
    expect(warnings).toEqual([])
    expect(book.openTextResource('OEBPS/a.xhtml')).toMatch(/lang="de"[^]*s2\.css/)
  })
})

describe('the contents list', () => {
  it('warns about a chapter that is not in it', () => {
    const changed = bookToSpec(parse(zip()))
    changed.chapters.push({ title: 'New', content: { text: 'x' } })
    expect(write(changed).warnings).toEqual([expect.stringContaining('"New" is not in the contents list')])
    changed.chapters[1].excludeFromToc = true
    expect(write(changed).warnings).toEqual([])
    changed.chapters[1] = { title: 'New', href: 'new.xhtml', content: { text: 'x' } }
    changed.toc!.push({ label: 'New', href: 'new.xhtml#p' })
    expect(write(changed).warnings).toEqual([])
  })
  it('warns when a chapter is renamed in one place only', () => {
    const changed = bookToSpec(parse(zip()))
    changed.chapters[0].title = 'Beta'
    expect(write(changed).warnings).toEqual([expect.stringContaining('"Alpha" for "Beta"')])
    changed.toc![0].label = 'Beta'
    const { book, warnings } = write(changed)
    expect(warnings).toEqual([])
    expect(book.toc[0].label).toBe('Beta')
    const parts = spec({ toc: [{ label: 'Part I', href: 'a.xhtml', children: [{ label: 'One ', href: 'a.xhtml#x' }] }], chapters: [{ title: 'One', href: 'a.xhtml', content: { text: 'x' } }] })
    expect(write(parts).warnings).toEqual([])
  })
})

describe('metadata', () => {
  it('has one shape for reading and writing', () => {
    const { metadata } = parse(writeEpub(spec({
      metadata: { title: 'T', date: '2020', description: 'D', rights: 'R', publisher: 'P', series: { name: 'S', index: '2' }, language: 'en' },
    })))
    expect(metadata).toMatchObject({ title: 'T', date: '2020', description: 'D', rights: 'R', publisher: 'P', series: { name: 'S', index: '2' }, language: 'en' })
    expect(metadata.rightsEntries.map((r) => r.value)).toEqual(['R'])
    const bare = parse(writeEpub(spec())).metadata
    expect(bare).toMatchObject({ date: '', description: '', rights: '', language: 'und' })
    expect(bare.series).toBeUndefined()
  })
  it('keeps refinements that repeat, with their language and scheme', () => {
    const more = ['ja', 'ko'].map((lang) => `<meta refines="#c" property="alternate-script" xml:lang="${lang}">${lang}!</meta>`).join('') + '<meta refines="#c" property="authority" scheme="s">v</meta><meta refines="#c" property="file-as">A</meta><meta refines="#t" property="title-type">main</meta>'
    const first = parse(zip(more))
    const { book } = write(bookToSpec(first))
    for (const { metadata } of [first, book]) {
      expect(metadata.creators[0].refinements).toEqual([
        { property: 'alternate-script', value: 'ja!', language: 'ja' },
        { property: 'alternate-script', value: 'ko!', language: 'ko' },
        { property: 'authority', value: 'v', scheme: 's' },
      ])
      expect(metadata.creators[0].fileAs).toBe('A')
      expect(metadata.titles[0]).toMatchObject({ type: 'main', refinements: [] })
    }
  })
  it.each([
    [undefined, '2000-01-01T00:00:00Z'],
    ['2026-12-24', '2026-12-24T00:00:00Z'],
    ['2026-12-24T10:00:00.123Z', '2026-12-24T10:00:00Z'],
    ['2026-12-24T10:00', '2026-12-24T10:00:00Z'],
    ['2026-12-24T10:00:00+02:00', '2026-12-24T08:00:00Z'],
  ])('writes the modification date %s as EPUB wants it', (modified, want) => {
    const { book, warnings } = write(spec({ metadata: { title: 'T', modified } }))
    expect(book.metadata.modified).toBe(want)
    expect(warnings).toEqual([])
  })
  it('warns about dates that are none, and what EPUB2 cannot hold', () => {
    const odd = write(spec({ metadata: { title: 'T', modified: 'yesterday', date: 'May 5, 2020' } }))
    expect(odd.warnings.join('\n')).toMatch(/modified is not a date: "yesterday"[^]*"May 5, 2020"/)
    expect(odd.book.metadata.modified).toBe('2000-01-01T00:00:00Z')
    expect(write(spec({ metadata: { title: 'T', modified: '2020-13-45' } })).book.metadata.modified).toBe('2000-01-01T00:00:00Z')
    const old = write(spec({ target: 'epub2', metadata: { title: 'T', pageProgression: 'rtl', accessibility: { mode: 'textual' }, series: { name: 'S' }, collections: [{ name: 'S', type: 'series' }] } }))
    expect(old.warnings).toEqual(['EPUB2 has no place for metadata.pageProgression, metadata.accessibility; left out'])
    const more = write(spec({
      target: 'epub2',
      fixedLayout: { width: 1, height: 1 },
      metadata: { title: 'T', titles: [{ value: 'T', type: 'main' }, { value: 'U', type: 'subtitle' }], authors: [{ name: 'A', role: 'aut', otherRoles: ['ill'] }] },
      chapters: [{ title: 'A', content: { text: 'x' }, tocChildren: [{ title: 'B', content: { text: 'y' }, spineProperties: ['page-spread-left'] }] }],
    }))
    expect(more.warnings).toEqual(['EPUB2 has no place for titles.type, otherRoles, spineProperties, fixedLayout; left out'])
  })
  it('writes a series beside other collections, and a new identifier in place of the first', () => {
    for (const collections of [[{ name: 'Col', type: 'set' }], [{ name: 'Col' }]]) {
      const { book } = write(spec({ metadata: { title: 'T', series: { name: 'Ser', index: '7', alsoCalibre: false }, collections } }))
      expect(book.metadata.series).toEqual({ name: 'Ser', index: '7' })
      expect(book.metadata.collections.map((c) => c.name)).toEqual(['Col', 'Ser'])
    }
    const identifiers = [{ value: 'old' }, { value: '9780000000002', scheme: 'ISBN' }]
    const ids = (identifier: { value: string }) => write(spec({ metadata: { title: 'T', identifier, identifiers } })).book.metadata.identifiers.map((i) => i.value)
    expect(ids({ value: 'new' })).toEqual(['new', '9780000000002'])
    expect(ids({ value: '9780000000002' })).toEqual(['9780000000002', 'old'])
  })
  it('names the kind of an identifier the same in either version', () => {
    for (const target of ['epub2', 'epub3'] as const) {
      const { book } = write(spec({ target, metadata: { title: 'T', identifiers: [{ value: '1', scheme: 'ISBN' }] } }))
      expect(book.metadata.identifiers).toEqual([{ id: 'uid', value: '1', scheme: 'ISBN' }])
    }
  })
  it('warns about a page of a fixed layout without a viewport, and an unknown cover', () => {
    const { warnings } = write(spec({
      fixedLayout: { width: 1, height: 1 },
      chapters: [{ title: 'A', content: { xhtml: page('x') } }],
      cover: { bytes: new Uint8Array(20) },
    }))
    expect(warnings.join('\n')).toMatch(/no kind of picture[^]*"A" has no viewport/)
  })
  it('takes a number for the place in a series, and the reading direction a book has', () => {
    const { opf, book, warnings } = write(spec({ metadata: { title: 'T', series: { name: 'S', index: 0 }, pageProgression: 'default' } }))
    expect(book.metadata.series).toEqual({ name: 'S', index: '0' })
    expect(opf).toContain('content="0"')
    expect(warnings).toEqual([])
  })
  it('refuses days that are none, and years no calendar has', () => {
    for (const modified of ['2020-02-30', '9999-12-31T23:59:59-14:00', '0000-01-01T00:00:00+14:00', '0001-01-01T00:00:00+14:00']) {
      const { book, warnings } = write(spec({ metadata: { title: 'T', modified } }))
      expect(book.metadata.modified).toBe('2000-01-01T00:00:00Z')
      expect(warnings).toHaveLength(1)
    }
  })
  it('gives what is said about one id to one entry', () => {
    const shared = '<dc:contributor id="d">B</dc:contributor>'.repeat(1000) + '<meta refines="#d" property="role">ill</meta><meta refines="#d" property="file-as">B, b</meta>' + '<meta refines="#d" property="alternate-script" xml:lang="ja">r</meta>'.repeat(1000)
    const { contributors } = parse(zip(shared)).metadata
    expect(contributors[0]).toMatchObject({ role: 'ill', fileAs: 'B, b' })
    expect(contributors[0].refinements).toHaveLength(1000)
    expect(contributors[999]).toMatchObject({ role: 'ill', fileAs: '', refinements: [] })
    expect(writeEpub(bookToSpec(parse(zip(shared))), { compressionLevel: 0 }).length).toBeLessThan(1_000_000)
  })
  it('copies what is said about one manifest id once', () => {
    const many = zip('<meta refines="#m" property="p">v</meta>'.repeat(20_000)).slice()
    const started = performance.now()
    const items = '<item id="m" href="a.xhtml" media-type="application/xhtml+xml"/>'.repeat(20_000)
    const opf = parse(many).openTextResource('OEBPS/content.opf')!.replace('<manifest>', `<manifest>${items}`)
    expect(parse(zip('', { 'OEBPS/content.opf': opf })).manifest.get('m')?.refinements).toHaveLength(20_000)
    expect(performance.now() - started).toBeLessThan(3000)
  })
  it('keeps the kind of an identifier of the list', () => {
    const { book } = write(spec({ metadata: { title: 'T', identifier: { value: '2' }, identifiers: [{ value: '1' }, { value: '2', scheme: 'ISBN' }] } }))
    expect(book.metadata.identifiers.map((i) => [i.value, i.scheme])).toEqual([['2', 'ISBN'], ['1', '']])
  })
  it('does not call lost what a kept EPUB2 page still has', () => {
    const xhtml = page('<p>x</p>', '', 'xmlns:epub="http://www.idpf.org/2007/ops" epub:prefix="x: https://x.test/"')
    const input = (content: EpubSpec['chapters'][number]['content']) => spec({ target: 'epub2', chapters: [{ title: 'A', content, epubPrefix: 'x: https://x.test/' }] })
    expect(write(input({ bytes: new TextEncoder().encode(xhtml) })).warnings.join()).not.toContain('epubPrefix')
    expect(write(input({ text: 'x' })).warnings.join()).toContain('epubPrefix')
  })
  it('keeps a book with an absurd place in the display order', () => {
    const { book } = write(bookToSpec(parse(zip(`<meta refines="#c" property="display-seq">${'9'.repeat(400)}</meta>`))))
    expect(book.metadata.creators[0].displaySeq).toBe(Number.MAX_SAFE_INTEGER)
  })
  it('makes a book fixed-layout with fixedLayout alone', () => {
    const { book, warnings } = write(spec({ fixedLayout: { width: 600, height: 800 } }))
    expect(book.metadata.properties['rendition:layout']).toEqual(['pre-paginated'])
    expect(book.openTextResource(book.spine[0].href)).toContain('width=600, height=800')
    expect(warnings).toEqual([])
  })
})

describe('arguments', () => {
  const bytes = zip()
  const loose = <T>(value: unknown) => value as T
  it('takes an ArrayBuffer', () => {
    expect(parse(new Uint8Array(bytes).buffer).metadata.title).toBe('T')
  })
  it('names the manifest entry by its archive path', () => {
    expect(parse(bytes).manifest.get('a')).toMatchObject({ href: 'OEBPS/a.xhtml', rawHref: 'a.xhtml' })
  })
  it('keeps a default beside an undefined option', () => {
    const lost = makeZip({ 'a.xhtml': page('<h1>x</h1>') })
    expect(parse(lost, { fallbacks: { scanArchive: undefined, inferSpine: undefined } }).spine).toHaveLength(1)
  })
  it('refuses a container that names a missing package, without the scan', () => {
    const lost = makeZip({ 'META-INF/container.xml': CONTAINER_XML, 'a.xhtml': page('x') })
    refused(() => parse(lost, { fallbacks: { scanArchive: false } }), 'no_rootfile', 'OEBPS/content.opf')
  })
  it('leaves out what an item does not have', () => {
    expect(Object.keys(parse(bytes).manifest.get('a')!)).toEqual(['id', 'href', 'rawHref', 'mediaType', 'properties'])
  })
  it('makes one line of a heading with a break', () => {
    const book = parse(makeZip({ 'a.xhtml': page('<h1>One<br/><br/>Two</h1><p>x</p>') }))
    expect(book.toc[0].label).toBe('One Two')
    expect(book.chapters({ titleSource: 'heading' })[0].title).toBe('One Two')
  })
  it('scans on when a container names one missing and one broken package', () => {
    const container = CONTAINER_XML.replace(/(<rootfile )[^>]*>/, '$1full-path="no.opf" media-type="application/oebps-package+xml"/>$1full-path="bad.opf" media-type="application/oebps-package+xml"/>')
    expect(parse(makeZip({ 'META-INF/container.xml': container, 'bad.opf': 'garbage', 'c.xhtml': page('<p>x</p>') })).spine).toHaveLength(1)
  })
  it('takes null as absent', () => {
    const book = parse(bytes, loose<ParseOptions>({ maxInflatedBytes: null, fallbacks: null }))
    expect(parse(bytes, loose(null)).chunks(loose(null))).toHaveLength(1)
    expect(writeEpub(spec(), loose<WriteOptions>({ target: undefined })).length).toBeGreaterThan(0)
    expect(book.chapters(loose(null))).toHaveLength(1)
    expect(book.chapters(loose({ granularity: null, titleSource: null, maxDepth: null, titleFallback: null, text: null }))).toHaveLength(1)
    expect(book.chunks(loose({ mode: null, maxChars: null, text: { includeHeadings: null } }))).toHaveLength(1)
    expect(parse(bytes, { maxInflatedBytes: 1e8 / 3 }).spine).toHaveLength(1)
  })
  it('gives nothing for a document that is not there', () => {
    const book = parse(bytes)
    for (const index of [-1, 1.5, 99, NaN]) expect(book.blocks(index)).toEqual([])
  })
  it('finds a chapter or chunk at a position', () => {
    const book = textToBook('Chapter 1\n\nOne.\n\nChapter 2\n\nTwo.\n\nMore.', { metadata: { title: 'T' } })
    const chapters = book.chapters()
    expect(indexAt(chapters, { spineIndex: 1, blockIndex: 1 })).toBe(1)
    expect(indexAt([], { spineIndex: 0, blockIndex: 0 })).toBe(-1)
    expect([...chapters].reverse().sort((a, b) => comparePositions(a.start, b.start))).toEqual(chapters)
  })

  it.each<[string, () => unknown]>([
    ['bytes of a file', () => parse(loose<Uint8Array>('book.epub'))],
    ['bytes of a file', () => parse(loose<Uint8Array>(undefined))],
    ['fallbacks', () => parse(bytes, loose<ParseOptions>({ fallbacks: true }))],
    ['maxInflatedBytes', () => parse(bytes, loose<ParseOptions>({ maxInflatedBytes: '5' }))],
    ['rootfilePath', () => parse(bytes, loose<ParseOptions>({ rootfilePath: 5 }))],
    ['mode', () => parse(bytes).chunks({ mode: loose('sentence') })],
    ['maxChars', () => parse(bytes).chunks({ maxChars: 10.5 })],
    ['granularity', () => parse(bytes).iterChapters({ granularity: loose('page') })],
    ['titleSource', () => parse(bytes).chapters({ titleSource: loose('best') })],
    ['maxDepth', () => parse(bytes).chapters({ maxDepth: 0 })],
    ["from 1, got '1'", () => parse(bytes).chapters(loose<ChapterOptions>({ maxDepth: '1' }))],
    ['documents', () => bookToSpec(parse(bytes), loose<BookToSpecOptions>({ documents: true }))],
    ['preserveDocumentXhtml is now', () => bookToSpec(parse(bytes), loose<BookToSpecOptions>({ preserveDocumentXhtml: false }))],
    ['target is now spec.target', () => writeEpub(spec(), loose<WriteOptions>({ target: 'epub2' }))],
    ['write is now', () => textToEpub('x', loose<WriteOptions>({ write: {} }))],
    ['generateTOC is now', () => parse(bytes, loose<ParseOptions>({ fallbacks: { generateTOC: false } }))],
    ['text options', () => parse(bytes).chunks({ text: loose(5) })],
    ['headingMarkers', () => parse(bytes).chapters({ text: { headingMarkers: loose('yes') } })],
    ['titleFallback', () => parse(bytes).chapters({ titleFallback: loose(5) })],
    ['compressionLevel', () => writeEpub(spec(), { compressionLevel: 10 })],
    ['prettyPrint', () => writeEpub(spec(), loose<WriteOptions>({ prettyPrint: 'no' }))],
    ['onWarning', () => textToEpub('x', loose<WriteOptions>({ onWarning: 5 }))],
  ])('refuses a wrong %s', (name, run) => refused(run, 'invalid_input', name))

  it.each<[string, unknown]>([
    ['options', null],
    ['decode', { decode: 'utf-8' }],
    ['decode', { decode: () => 5 }],
    ['encoding', { encoding: 5 }],
    ['chapters', { chapters: 'best' }],
    ['chapters', { chapters: 5 }],
    ['lineBreaks', { lineBreaks: 'keep' }],
    ['blankRunSize', { chapters: 'blank-runs', blankRunSize: 0 }],
    ['rules', { rules: {} }],
    ['rules[0]', { rules: [/x/] }],
    ['rules[0].title', { rules: [{ name: 'a', match: /x/, title: 'T' }] }],
    ['rules[0].level', { rules: [{ name: 'a', match: /x/, level: 9 }] }],
    ['rules[0].minMatches', { rules: [{ name: 'a', match: /x/, minMatches: -1 }] }],
    ['metadata', { metadata: 'T' }],
    ['metadata.title', { metadata: { title: 5 } }],
    ['stripBoilerplate', { stripBoilerplate: 'yes' }],
  ])('refuses a wrong %s for text: %j', (name, options) => {
    const text: TextInput = [{ name: 'a.txt', bytes: new TextEncoder().encode('# x\n\ny') }]
    for (const run of [textToSpec, findChapters]) refused(() => run(text, options as TextIngestOptions), 'invalid_input', name)
  })
  it('takes null for a text option that is absent', () => {
    const nulls = { chapters: null, rules: null, lineBreaks: null, metadata: null, blankRunSize: null, onWarning: null, decode: null } as unknown as TextIngestOptions
    expect(textToSpec('# x\n\ny', nulls)).toEqual(textToSpec('# x\n\ny'))
  })
})
