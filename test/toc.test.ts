import { describe, it, expect } from 'vitest'
import { parseToc, flattenToc, resolveTocPath } from '../src/toc'
import { Archive } from '../src/container'
import { makeZip } from './helpers'
import type { ManifestItem } from '../src/types'

function archiveWith(files: Record<string, string>): Archive {
  return new Archive(makeZip(files))
}

const NCX = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    <navPoint id="np1">
      <navLabel><text>Part One</text></navLabel>
      <content src="ch1.xhtml"/>
      <navPoint id="np1a">
        <navLabel><text>Chapter 1</text></navLabel>
        <content src="ch1.xhtml#c1"/>
      </navPoint>
    </navPoint>
    <navPoint id="np2">
      <navLabel><text>Part Two</text></navLabel>
      <content src="ch2.xhtml"/>
    </navPoint>
  </navMap>
</ncx>`

describe('NCX parsing', () => {
  it('parses nested navPoints and resolves hrefs against the NCX path', () => {
    const archive = archiveWith({ 'OEBPS/toc.ncx': NCX })
    const nav = parseToc(archive, 'OEBPS/toc.ncx')
    expect(nav.toc.length).toBe(2)
    expect(nav.toc[0].label).toBe('Part One')
    expect(nav.toc[0].href).toBe('OEBPS/ch1.xhtml')
    expect(nav.toc[0].children[0].label).toBe('Chapter 1')
    expect(nav.toc[0].children[0].href).toBe('OEBPS/ch1.xhtml#c1')
    expect(nav.toc[0].id).toBe('np1')
    expect(nav.landmarks).toEqual([])
  })

  it('flattens with depth and parent indices', () => {
    const archive = archiveWith({ 'toc.ncx': NCX })
    const flat = flattenToc(parseToc(archive, 'toc.ncx').toc)
    expect(flat.map((f) => [f.label, f.depth, f.parent])).toEqual([
      ['Part One', 0, -1],
      ['Chapter 1', 1, 0],
      ['Part Two', 0, -1],
    ])
  })
})

const NAV = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body>
  <nav epub:type="toc">
    <ol>
      <li><a href="ch1.xhtml">One</a>
        <ol><li><a href="ch1.xhtml#s1">One.One</a></li></ol>
      </li>
      <li><a href="ch2.xhtml">Two</a></li>
    </ol>
  </nav>
  <nav epub:type="landmarks">
    <ol>
      <li><a epub:type="bodymatter" href="ch1.xhtml">Start</a></li>
    </ol>
  </nav>
  <nav epub:type="page-list">
    <ol>
      <li><a href="ch1.xhtml#p1">1</a></li>
      <li><a href="ch1.xhtml#p2">2</a></li>
    </ol>
  </nav>
</body>
</html>`

describe('EPUB3 nav parsing', () => {
  const archive = archiveWith({ 'OEBPS/nav.xhtml': NAV })
  const nav = parseToc(archive, 'OEBPS/nav.xhtml')

  it('parses the toc nav with nesting', () => {
    expect(nav.toc.map((t) => t.label)).toEqual(['One', 'Two'])
    expect(nav.toc[0].children.map((t) => t.label)).toEqual(['One.One'])
    expect(nav.toc[0].children[0].href).toBe('OEBPS/ch1.xhtml#s1')
  })

  it('parses landmarks and page-list navs', () => {
    expect(nav.landmarks.map((t) => t.label)).toEqual(['Start'])
    expect(nav.pageList.map((t) => t.label)).toEqual(['1', '2'])
  })

  it('assigns stable ids to items without one', () => {
    expect(nav.toc[0].id).toMatch(/^id_[0-9a-f]{14}$/)
  })
})

describe('resolveTocPath', () => {
  const item = (id: string, path: string, mediaType = '', properties: string[] = []): [string, ManifestItem] => [
    id,
    { id, href: path, mediaType, properties, path },
  ]

  it('prefers the spine toc reference', () => {
    const manifest = new Map([item('ncx', 'toc.ncx', 'application/x-dtbncx+xml'), item('nav', 'nav.xhtml', '', ['nav'])])
    expect(resolveTocPath(manifest, 'ncx')).toBe('toc.ncx')
  })

  it('falls back to the nav property, then NCX by media type', () => {
    const manifest = new Map([item('a', 'nav.xhtml', '', ['nav'])])
    expect(resolveTocPath(manifest, '')).toBe('nav.xhtml')
    const ncxOnly = new Map([item('a', 'x.ncx', 'application/x-dtbncx+xml')])
    expect(resolveTocPath(ncxOnly, '')).toBe('x.ncx')
    expect(resolveTocPath(new Map(), '')).toBe('')
  })
})
