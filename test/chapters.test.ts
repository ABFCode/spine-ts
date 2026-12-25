import { describe, it, expect } from 'vitest'
import { parse } from '../src/index'
import { titleFromFilename } from '../src/chapters'
import { makeZip } from './helpers'

const XHTML = (body: string, title = 'T') => `<?xml version="1.0"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head>
<body>${body}</body></html>`

const CONTAINER = `<?xml version="1.0"?>
<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0">
  <rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`

function opfWithNav(chapters: string[]): string {
  const items = chapters
    .map((c, i) => `<item id="c${i}" href="${c}" media-type="application/xhtml+xml"/>`)
    .join('')
  const refs = chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('')
  return `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0">
  <metadata><dc:title>Chapters Book</dc:title></metadata>
  <manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${items}</manifest>
  <spine>${refs}</spine>
</package>`
}

function nav(entries: { href: string; label: string; children?: { href: string; label: string }[] }[]): string {
  const lis = entries
    .map((e) => {
      const kids = e.children
        ? `<ol>${e.children.map((k) => `<li><a href="${k.href}">${k.label}</a></li>`).join('')}</ol>`
        : ''
      return `<li><a href="${e.href}">${e.label}</a>${kids}</li>`
    })
    .join('')
  return XHTML(`<nav epub:type="toc" xmlns:epub="http://www.idpf.org/2007/ops"><ol>${lis}</ol></nav>`)
}

describe('TOC-granularity chapters', () => {
  // One file holding two anchored chapters, plus a chapter spanning two files.
  const book = () =>
    parse(
      makeZip({
        'META-INF/container.xml': CONTAINER,
        'content.opf': opfWithNav(['both.xhtml', 'long1.xhtml', 'long2.xhtml']),
        'nav.xhtml': nav([
          { href: 'both.xhtml#one', label: 'One' },
          { href: 'both.xhtml#two', label: 'Two' },
          { href: 'long1.xhtml', label: 'Three (spans files)' },
        ]),
        'both.xhtml': XHTML(
          `<p>Front matter text.</p>
           <h1 id="one">One</h1><p>First chapter body.</p>
           <h1 id="two">Two</h1><p>Second chapter body.</p>`,
        ),
        'long1.xhtml': XHTML('<h1>Three</h1><p>Part A of three.</p>'),
        'long2.xhtml': XHTML('<p>Part B of three, continued in next file.</p>'),
      }),
    )

  it('cuts several chapters out of one file', () => {
    const chapters = book().chapters()
    // leading front matter (title falls back to the filename) + 3 TOC chapters
    expect(chapters.map((c) => c.title)).toEqual(['both', 'One', 'Two', 'Three (spans files)'])
    expect(chapters[0].text).toBe('Front matter text.')
    expect(chapters[1].text).toBe('One\n\nFirst chapter body.')
    expect(chapters[2].text).toBe('Two\n\nSecond chapter body.')
  })

  it('lets a chapter span multiple spine files', () => {
    const three = book().chapters()[3]
    expect(three.text).toContain('Part A of three.')
    expect(three.text).toContain('Part B of three, continued in next file.')
    expect(three.start).toEqual({ spineIndex: 1, blockIndex: 0 })
    expect(three.end).toEqual({ spineIndex: 3, blockIndex: 0 })
  })

  it('records fragment hrefs and positions for anchored cuts', () => {
    const two = book().chapters()[2]
    expect(two.href).toBe('both.xhtml#two')
    expect(two.start.spineIndex).toBe(0)
    expect(two.start.blockIndex).toBeGreaterThan(0)
  })

  it('respects maxDepth', () => {
    const b = parse(
      makeZip({
        'META-INF/container.xml': CONTAINER,
        'content.opf': opfWithNav(['a.xhtml', 'b.xhtml']),
        'nav.xhtml': nav([
          { href: 'a.xhtml', label: 'Part I', children: [{ href: 'b.xhtml', label: 'Sub' }] },
        ]),
        'a.xhtml': XHTML('<h1>Part I</h1><p>alpha</p>'),
        'b.xhtml': XHTML('<h2>Sub</h2><p>beta</p>'),
      }),
    )
    expect(b.chapters({ maxDepth: 1 }).map((c) => c.title)).toEqual(['Part I'])
    expect(b.chapters().map((c) => c.title)).toEqual(['Part I', 'Sub'])
  })
})

describe('spine-granularity chapters and fallback', () => {
  const noTocBook = () =>
    parse(
      makeZip({
        'META-INF/container.xml': CONTAINER,
        'content.opf': `<?xml version="1.0"?>
<package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" version="3.0">
  <metadata><dc:title>No TOC</dc:title></metadata>
  <manifest>
    <item id="c0" href="intro-part.xhtml" media-type="application/xhtml+xml"/>
    <item id="c1" href="chapter_two.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="c0"/><itemref idref="c1"/></spine>
</package>`,
        'intro-part.xhtml': XHTML('<h1>Introduction</h1><p>intro text</p>'),
        'chapter_two.xhtml': XHTML('<p>no heading here</p>'),
      }),
      { fallbacks: { scanArchive: true, inferSpine: true, generateMetadata: true, generateToc: false } },
    )

  it('degrades to spine granularity when there is no TOC', () => {
    const chapters = noTocBook().chapters()
    expect(chapters.length).toBe(2)
    expect(chapters[0].title).toBe('Introduction') // from heading
    expect(chapters[1].title).toBe('chapter two') // from filename
    expect(chapters[1].end).toEqual({ spineIndex: 2, blockIndex: 0 })
  })

  it('honors titleSource and titleFallback', () => {
    const book = noTocBook()
    expect(book.chapters({ titleSource: 'filename' })[0].title).toBe('intro part')
    expect(book.chapters({ titleSource: 'none', titleFallback: 'Untitled' })[0].title).toBe('Untitled')
    expect(book.chapters({ titleSource: 'heading' })[1].title).toBe('')
  })

  it('spine granularity can be forced despite a TOC', () => {
    const b = parse(
      makeZip({
        'META-INF/container.xml': CONTAINER,
        'content.opf': opfWithNav(['a.xhtml']),
        'nav.xhtml': nav([{ href: 'a.xhtml', label: 'Only' }]),
        'a.xhtml': XHTML('<h1>Only</h1><p>text</p>'),
      }),
    )
    const spineChapters = b.chapters({ granularity: 'spine' })
    // nav.xhtml is not in the spine; spine granularity yields exactly one per spine doc
    expect(spineChapters.length).toBe(1)
    expect(spineChapters[0].title).toBe('Only')
  })

  it('iterChapters is lazy and supports early exit', () => {
    const book = noTocBook()
    let count = 0
    for (const _ of book.iterChapters()) {
      count++
      break
    }
    expect(count).toBe(1)
  })
})

describe('titleFromFilename', () => {
  it.each([
    ['OEBPS/my_chapter-01.xhtml', 'my chapter 01'],
    ['ch1.html', 'ch1'],
    ['', ''],
    ['http://x.test/a.xhtml', ''],
  ])('%s -> %s', (href, want) => {
    expect(titleFromFilename(href)).toBe(want)
  })
})

// R3.1 (docs/R3-data-model-review.md): the canonical Position
// encoding is contract — chapters tile the book half-open, end === next
// start, terminal sentinel {spine.length, 0} — and blocksInRange is the
// blessed slicer for it.
describe('chapter position canonicalization', () => {
  const books: [string, () => ReturnType<typeof parse>][] = [
    [
      'toc granularity (anchored + spanning)',
      () =>
        parse(
          makeZip({
            'META-INF/container.xml': CONTAINER,
            'content.opf': opfWithNav(['both.xhtml', 'long1.xhtml', 'long2.xhtml']),
            'nav.xhtml': nav([
              { href: 'both.xhtml#one', label: 'One' },
              { href: 'both.xhtml#two', label: 'Two' },
              { href: 'long1.xhtml', label: 'Three' },
            ]),
            'both.xhtml': XHTML(
              `<p>Front.</p><h1 id="one">One</h1><p>A.</p><h1 id="two">Two</h1><p>B.</p>`,
            ),
            'long1.xhtml': XHTML('<h1>Three</h1><p>A of three.</p>'),
            'long2.xhtml': XHTML('<p>B of three.</p>'),
          }),
        ),
    ],
    [
      'spine granularity (no TOC)',
      () =>
        parse(
          makeZip({
            'META-INF/container.xml': CONTAINER,
            'content.opf': opfWithNav(['a.xhtml', 'b.xhtml']).replace(
              '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
              '',
            ),
            'a.xhtml': XHTML('<p>a</p>'),
            'b.xhtml': XHTML('<p>b</p>'),
          }),
        ),
    ],
  ]

  it.each(books)('%s: tiling, ordering, bounds, terminal sentinel', (_name, make) => {
    const book = make()
    const chapters = book.chapters()
    expect(chapters.length).toBeGreaterThan(0)
    const lex = (p: { spineIndex: number; blockIndex: number }) => [p.spineIndex, p.blockIndex] as const
    const leq = (a: readonly [number, number], b: readonly [number, number]) =>
      a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1])
    expect(lex(chapters[0].start)).toEqual([0, 0])
    for (let i = 0; i < chapters.length; i++) {
      const c = chapters[i]
      expect(leq(lex(c.start), lex(c.end))).toBe(true)
      // boundary ends are {nextFile, 0}, never {lastFile, blockCount}: a
      // non-terminal end's blockIndex is strictly inside its file (0 is
      // allowed only because an empty file has no interior).
      if (c.end.spineIndex < book.spine.length && c.end.blockIndex !== 0) {
        expect(c.end.blockIndex).toBeLessThan(book.blocks(c.end.spineIndex).length)
      }
      if (i + 1 < chapters.length) expect(c.end).toEqual(chapters[i + 1].start)
    }
    expect(chapters[chapters.length - 1].end).toEqual({
      spineIndex: book.spine.length,
      blockIndex: 0,
    })
  })

  it('blocksInRange reproduces every chapter body (and clamps degenerate input)', () => {
    const book = books[0][1]()
    for (const c of book.chapters()) {
      const blocks = book.blocksInRange(c.start, c.end)
      expect(blocks.length).toBeGreaterThan(0)
    }
    // whole-book range == concatenation of per-file blocks
    const all = book.blocksInRange({ spineIndex: 0, blockIndex: 0 }, { spineIndex: book.spine.length, blockIndex: 0 })
    const manual = book.spine.flatMap((_, i) => book.blocks(i))
    expect(all).toEqual(manual)
    // inverted and out-of-range inputs are empty, not throws
    expect(book.blocksInRange({ spineIndex: 2, blockIndex: 0 }, { spineIndex: 0, blockIndex: 0 })).toEqual([])
    expect(book.blocksInRange({ spineIndex: 90, blockIndex: 0 }, { spineIndex: 99, blockIndex: 0 })).toEqual([])
  })

  it('chapters carry TOC depth/parent (spine granularity: 0/-1)', () => {
    const book = parse(
      makeZip({
        'META-INF/container.xml': CONTAINER,
        'content.opf': opfWithNav(['p1.xhtml', 'c1.xhtml', 'c2.xhtml']),
        'nav.xhtml': nav([
          {
            href: 'p1.xhtml',
            label: 'Part I',
            children: [
              { href: 'c1.xhtml', label: 'Ch 1' },
              { href: 'c2.xhtml', label: 'Ch 2' },
            ],
          },
        ]),
        'p1.xhtml': XHTML('<h1>Part I</h1>'),
        'c1.xhtml': XHTML('<p>one</p>'),
        'c2.xhtml': XHTML('<p>two</p>'),
      }),
    )
    const chapters = book.chapters()
    expect(chapters.map((c) => [c.title, c.depth, c.parent])).toEqual([
      ['Part I', 0, -1],
      ['Ch 1', 1, 0],
      ['Ch 2', 1, 0],
    ])
    for (const c of book.chapters({ granularity: 'spine' })) {
      expect([c.depth, c.parent]).toEqual([0, -1])
    }
  })
})

// Review regressions on the new depth/parent surface and the range slicer.
describe('chapter review regressions', () => {
  it('a top-level chapter sharing a start with a deep subsection stays top-level', () => {
    // ch1's subsection targets f2.xhtml (block 0) AND top-level ch2 targets
    // f2.xhtml — the shallower entry must win the dedup or ch2 nests wrongly.
    const book = parse(
      makeZip({
        'META-INF/container.xml': CONTAINER,
        'content.opf': opfWithNav(['f1.xhtml', 'f2.xhtml']),
        'nav.xhtml': nav([
          { href: 'f1.xhtml', label: 'One', children: [{ href: 'f2.xhtml', label: 'One-sub' }] },
          { href: 'f2.xhtml', label: 'Two' },
        ]),
        'f1.xhtml': XHTML('<p>one</p>'),
        'f2.xhtml': XHTML('<p>two</p>'),
      }),
    )
    const chapters = book.chapters()
    const two = chapters[chapters.length - 1]
    expect(two.title).toBe('Two')
    expect([two.depth, two.parent]).toEqual([0, -1])
  })

  it('blocksInRange survives a 200k-block file (no spread overflow)', async () => {
    const { blocksInRangeOf } = await import('../src/chapters')
    const big = Array.from({ length: 200_000 }, (_, i) => ({
      kind: 'paragraph' as const,
      inlines: [{ kind: 'text' as const, text: String(i) }],
    }))
    const src = { spine: [{ idRef: 'a', href: 'a.xhtml', linear: true, properties: [] }], blocks: () => big }
    // single-file fast path
    expect(blocksInRangeOf(src, { spineIndex: 0, blockIndex: 0 }, { spineIndex: 0, blockIndex: 200_000 }).length).toBe(200_000)
    // accumulator path (range spans the terminal sentinel)
    expect(blocksInRangeOf(src, { spineIndex: 0, blockIndex: 1 }, { spineIndex: 1, blockIndex: 0 }).length).toBe(199_999)
  })
})
