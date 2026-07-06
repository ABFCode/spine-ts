import { describe, it, expect } from 'vitest'
import { parse, titleFromFilename } from '../src/index'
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
      { fallbacks: { scanArchive: true, inferSpine: true, generateMetadata: true, generateTOC: false } },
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
