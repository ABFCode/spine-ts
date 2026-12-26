// Small files that cost much more than their size. Found by a review.
import { describe, it, expect } from 'vitest'
import { parse, SpineError, type TocItem } from '../src/index'
import { bookToSpec, writeEpub, type EpubSpec } from '../src/write'
import { findChapters } from '../src/read/text'
import { CONTAINER_XML, makeZip } from './helpers'

const range = (n: number) => Array.from({ length: n }, (_, i) => i)
const page = (body: string, head = '') => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>P</title>${head}</head><body>${body}</body></html>`
const book = (o: { metadata?: string; manifest?: string; spine?: string; more?: string; files?: Record<string, string> } = {}) =>
  parse(makeZip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': CONTAINER_XML,
    'OEBPS/content.opf': `<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0" unique-identifier="u"><metadata><dc:title>T</dc:title><dc:identifier id="u">x</dc:identifier><dc:language>en</dc:language>${o.metadata ?? ''}</metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>${o.manifest ?? ''}</manifest><spine>${o.spine ?? '<itemref idref="a"/>'}</spine>${o.more ?? ''}</package>`,
    'OEBPS/a.xhtml': page('<p>x</p>'),
    ...o.files,
  }))
function within(ms: number, run: () => void) {
  const start = performance.now()
  run()
  expect(performance.now() - start).toBeLessThan(ms)
}
const nav = (list: string) => ({ manifest: '<item id="n" href="n.xhtml" media-type="application/xhtml+xml" properties="nav"/>', files: { 'OEBPS/n.xhtml': page(`<nav epub:type="toc">${list}</nav>`) } })
const depth = (items: TocItem[]): number => {
  let level = items
  let n = 0
  for (; level.length > 0; n++) level = level.flatMap((item) => item.children)
  return n
}

describe('small files that ask for much', () => {
  it('reads a page once, however often the reading order names it', () => {
    within(3000, () => {
      const b = book({ spine: '<itemref idref="a"/>'.repeat(20_000), files: { 'OEBPS/a.xhtml': page('<h1>x</h1>'.repeat(500)) } })
      expect([b.spine.length, b.toc.length]).toEqual([1, 500])
      expect(b.warnings.map((w) => w.message).join()).toContain('repeats 19999 page(s)')
      expect(book({ spine: '<itemref idref="a"/>'.repeat(3) }).spine).toHaveLength(3) // on purpose
    })
  })

  it('reads nested encryption entries, repeated roles, and package files in linear time', () => {
    within(6000, () => {
      book({ files: { 'META-INF/encryption.xml': `<encryption>${'<EncryptedData>'.repeat(60_000)}` } })
      const many = book({ metadata: `<dc:creator id="c">A</dc:creator>${'<meta property="role" refines="#c">aut</meta>'.repeat(60_000)}` })
      expect(many.metadata.creators[0].role).toBe('aut')
      book({ manifest: range(8000).map((i) => `<item id="i${i}" href="${i}.css" media-type="text/css"/>`).join(''), files: { 'META-INF/container.xml': `<container><rootfiles>${'<rootfile full-path="OEBPS/content.opf"/>'.repeat(4000)}</rootfiles></container>` } })
    })
  })

  it('reads a paragraph of many runs, and links without a page, in linear time', () => {
    within(6000, () => {
      const runs = book({ files: { 'OEBPS/a.xhtml': page(`<p>${'a<u></u>b<b>c</b>'.repeat(100_000)}</p>`) } }).blocks(0)[0].inlines!
      expect(runs).toHaveLength(200_000)
      expect(runs[0].text).toBe('ab')
      const n = 5000
      const b = book({
        manifest: '<item id="n" href="n.xhtml" media-type="application/xhtml+xml" properties="nav"/>' + range(n).map((i) => `<item id="p${i}" href="p${i}.xhtml" media-type="application/xhtml+xml"/>`).join(''),
        spine: range(n).map((i) => `<itemref idref="p${i}"/>`).join(''),
        files: { 'OEBPS/n.xhtml': page(`<nav epub:type="toc"><ol>${range(n).map((i) => `<li><a href="/#x${i}">${i}</a></li>`).join('')}</ol></nav>`), ...Object.fromEntries(range(n).map((i) => [`OEBPS/p${i}.xhtml`, `<p id="y${i}">x</p>`])) },
      })
      b.chapters()
      expect(b.resolveAnchor('#y77')).toMatchObject({ spineIndex: 77, id: 'y77' })
      expect(b.resolveAnchor('#gone')).toBeUndefined()
    })
  }, 20_000)

  it('shares one chunk end among many empty blocks', () => {
    const b = book({ files: { 'OEBPS/a.xhtml': page(`<p>text</p>${range(200_000).map((i) => `<p id="i${i}"></p>`).join('')}`) } })
    expect(b.chunks()[0].anchors).toHaveLength(200_000)
  }, 20_000)

  it('takes no name for a property of Object', () => {
    const b = book({ more: '<guide><reference type="constructor" href="a.xhtml"/><reference type="__proto__" title="p" href="a.xhtml"/></guide>' })
    expect(b.landmarks.map((l) => l.epubType)).toEqual(['constructor', '__proto__'])
    expect(() => structuredClone(b.landmarks)).not.toThrow()
    const spec = bookToSpec(b)
    expect(() => writeEpub(spec)).not.toThrow()
    expect(new TextDecoder('latin1').decode(writeEpub({ ...spec, target: 'epub2' }, { compressionLevel: 0 }))).toContain('type="other.constructor"')
  })

  it('writes no more than a contents list of a hundred levels', () => {
    const b = book(nav('<ol><li><a href="a.xhtml">x</a>'.repeat(2500)))
    expect(depth(b.toc)).toBeLessThanOrEqual(100)
    expect(b.toc.length).toBeGreaterThan(0)
    expect(writeEpub(bookToSpec(b)).length).toBeLessThan(500_000)
    const ncx = `<ncx><navMap>${'<navPoint><navLabel><text>x</text></navLabel><content src="a.xhtml"/>'.repeat(3000)}`
    expect(depth(book({ manifest: '<item id="n" href="n.ncx" media-type="application/x-dtbncx+xml"/>', files: { 'OEBPS/n.ncx': ncx } }).toc)).toBe(100)
  })

  it('rebuilds a page with many stylesheets in linear time, and no script from a style', () => {
    const links = range(40_000).map((i) => `<link rel="stylesheet" href="https://x.test/${i}.css"/>`).join('')
    within(5000, () => writeEpub(bookToSpec(book({ files: { 'OEBPS/a.xhtml': page('<p>x<br></p>', links) } }), { documents: 'rebuild' })))
    const style = book({ files: { 'OEBPS/a.xhtml': page('<p>x<br></p>', '<style><script>alert(1)</script></style>') } })
    for (const documents of ['repair', 'rebuild'] as const) {
      expect(parse(writeEpub(bookToSpec(style, { documents }))).openTextResource('OEBPS/a.xhtml')).toMatch(/<style>&lt;script(?:>|&gt;)alert\(1\)&lt;\/script(?:>|&gt;)<\/style>/)
    }
  }, 20_000)

  it('finds serial chapters among many shapes in linear time', () => {
    const word = (i: number) => String.fromCharCode(97 + (i % 26), 97 + (Math.floor(i / 26) % 26), 97 + (Math.floor(i / 676) % 26), 97 + (Math.floor(i / 17_576) % 26))
    let k = 0
    const text = range(12_000).map((i) => `Chapter ${i}\n${range(3).map(() => { const w = word(k++); return `${w} ch.3\n${w} ch.5\n${w} ch.7\n` }).join('')}${'x'.repeat(30)}\n`).join('')
    within(4000, () => findChapters(text))
  }, 20_000)
})

/** A spec as it comes from JSON or plain JavaScript. */
type Loose = { metadata: Record<string, unknown>; chapters: Record<string, unknown>[] & unknown } & Record<string, unknown>

describe('a spec of the wrong shape', () => {
  const good = (): EpubSpec => ({ metadata: { title: 'T' }, chapters: [{ title: 'A', content: { text: 'x' } }] })
  const cycle: Record<string, unknown> = { label: 'x', href: 'text/ch00001.xhtml' }
  cycle.children = [cycle]
  it.each<[string, (spec: Loose) => void]>([
    ['metadata.title', (s) => (s.metadata.title = 5)],
    ['metadata.authors[0]', (s) => (s.metadata.authors = [5])],
    ['metadata.subjects', (s) => (s.metadata.subjects = 'x')],
    ['chapters[0]', (s) => Object.assign(s, { chapters: [null] })],
    ['chapters', (s) => Object.assign(s, { chapters: {} })],
    ['chapters[0].title', (s) => (s.chapters[0].title = 5)],
    ['chapters[0].content', (s) => (s.chapters[0].content = 'hello')],
    ['chapters[0].content', (s) => (s.chapters[0].content = { html: 'x' })],
    ['chapters[0].content', (s) => (s.chapters[0].content = [null])],
    ['chapters[0].dir', (s) => (s.chapters[0].dir = 'ltr" onload="alert(1)')],
    ['chapters[0].cssHrefs', (s) => (s.chapters[0].cssHrefs = [5])],
    ['resources[0].bytes', (s) => (s.resources = [{ href: 'a.png', bytes: 'x' }])],
    ['cover', (s) => (s.cover = 5)],
    ['coverHref', (s) => (s.coverHref = 5)],
    ['toc', (s) => (s.toc = [cycle])],
    ['toc[0].href', (s) => (s.toc = [{ label: 'x' }])],
    ['options is the second argument', (s) => (s.options = { target: 'epub2' })],
    ['target', (s) => (s.target = 'epub4')],
    ['fixedLayout', (s) => (s.fixedLayout = { width: 0, height: 5 })],
    ['metadata.pageProgression', (s) => (s.metadata.pageProgression = 'down')],
    ['metadata.accessibility.mode', (s) => (s.metadata.accessibility = { mode: 5 })],
    ['metadata.authors[0].refinements[0].value', (s) => (s.metadata.authors = [{ name: 'A', refinements: [{ property: 'x' }] }])],
    ['chapters[0].linear', (s) => (s.chapters[0].linear = 'no')],
    ['path', (s) => (s.resources = [{ href: 'C%3A/Windows/x.css', bytes: new Uint8Array(1) }])],
    ['path is too long', (s) => (s.resources = [{ href: 'a/'.repeat(70) + 'x.css', bytes: new Uint8Array(1) }])],
  ])('is refused with the name of the field: %s', (field, change) => {
    const spec = good()
    change(spec as unknown as Loose)
    try {
      writeEpub(spec)
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(SpineError)
      expect((error as SpineError).code).toBe('invalid_spec')
      expect((error as SpineError).message).toContain(field)
    }
  })
})

describe('any wrong value in any field of a spec', () => {
  const css = new TextEncoder().encode('p{}')
  const full = (): EpubSpec => ({
    ...bookToSpec(
      book({
        metadata: '<dc:creator id="c">A</dc:creator><meta property="role" refines="#c">aut</meta><meta property="role" refines="#c">ill</meta><meta property="alternate-script" refines="#c" xml:lang="ja" scheme="q">B</meta><meta property="belongs-to-collection" id="s">S</meta><dc:source>o</dc:source><meta property="rendition:flow">paginated</meta><meta name="a" content="b"/><link rel="record" href="r.xml" media-type="application/xml"/>',
        manifest: '<item id="img" href="c.png" media-type="image/png" properties="cover-image"/><item id="n" href="n.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="css" href="s.css" media-type="text/css"/>',
        files: {
          'OEBPS/c.png': '\x89PNG', 'OEBPS/s.css': 'p{}', 'OEBPS/r.xml': '<r/>',
          'OEBPS/n.xhtml': page('<nav epub:type="toc"><ol><li><a href="a.xhtml">x</a><ol><li><a href="a.xhtml#y">y</a></li></ol></li></ol></nav><nav epub:type="landmarks"><ol><li><a epub:type="bodymatter" href="a.xhtml">b</a></li></ol></nav><nav epub:type="page-list"><ol><li><a href="a.xhtml">1</a></li></ol></nav>'),
          'OEBPS/a.xhtml': page('<h1 id="y">T</h1><p class="k">a <b>b</b> <a href="n.xhtml">l</a></p><ul><li>x</li></ul><table><tr><td>c<table><tr><td>d</td></tr></table></td></tr></table><figure><img src="c.png" alt="i"/><figcaption>f</figcaption></figure><pre>z</pre>', '<link rel="stylesheet" href="s.css" media="print"/><style>p{color:red}</style><meta name="x" content="y"/>'),
        },
      }),
      { documents: 'rebuild' },
    ),
    containerEntries: [{ href: 'META-INF/x.xml', bytes: css }],
    target: 'epub3',
    fixedLayout: { width: 10, height: 20 },
  })
  const wrong: unknown[] = [null, 5, 'x', '', [], {}, [null], [5], [{}], true, NaN, -1, 1e9, { length: 3 }, new Uint8Array(2), '<x>&"\u0000', undefined]
  type Path = (string | number)[]
  const paths = (value: unknown, path: Path = []): Path[] =>
    value === null || typeof value !== 'object' || value instanceof Uint8Array
      ? [path]
      : [path, ...Object.entries(value).flatMap(([key, item]) => paths(item, [...path, key]))]

  it('is written, or refused as invalid_spec', () => {
    writeEpub(full())
    const all = paths(full()).filter((path) => path.length > 0)
    expect(all.length).toBeGreaterThan(150)
    const source = full()
    const others = new Set<string>()
    for (const path of all) {
      for (const value of wrong) {
        const spec = structuredClone(source)
        const parent = path.slice(0, -1).reduce<Record<string, unknown>>((at, key) => at[key] as Record<string, unknown>, spec as unknown as Record<string, unknown>)
        parent[path[path.length - 1]] = value
        for (const target of ['epub3+ncx', 'epub2'] as const) {
          try {
            writeEpub(path[0] === 'target' ? spec : { ...spec, target }, { onWarning: () => {} })
          } catch (error) {
            if (!(error instanceof SpineError)) others.add(`${path.join('.')} = ${JSON.stringify(value)}: ${error}`)
          }
        }
      }
    }
    expect([...others].slice(0, 60)).toEqual([])
  }, 60_000)
})

describe('one page under many names', () => {
  const heavy = page('<h1>x</h1><p>hello there</p>'.repeat(500))
  it.each<[string, (i: number) => string]>([
    ['with a fragment', (i) => `abcdefghij.xhtml#${i}`],
    ['escaped twice', (i) => [...'abcdefghij'].map((c, k) => ((i >> k) & 1 ? `%25${c.charCodeAt(0).toString(16)}` : c)).join('') + '.xhtml'],
  ])('%s is read once', (_, name) => {
    const b = book({
      manifest: range(1000).map((i) => `<item id="p${i}" href="${name(i)}" media-type="application/xhtml+xml"/>`).join(''),
      spine: range(1000).map((i) => `<itemref idref="p${i}"/>`).join(''),
      files: { 'OEBPS/abcdefghij.xhtml': heavy },
    })
    expect(b.spine).toHaveLength(1)
    expect(b.warnings.map((w) => w.message).join()).toContain('repeats 999 page(s)')
  })
})

it('writes a text of very many chapters', () => {
  const spec: EpubSpec = { metadata: { title: 'T' }, chapters: range(130_000).map((i) => ({ title: `${i}`, content: { bytes: new Uint8Array(0) } })) }
  expect(() => writeEpub(spec)).not.toThrow()
}, 60_000)
