// Quick ways of doing something, each held against the plain way that it stands in for.
import { deflateRawSync } from 'node:zlib'
import * as fc from 'fast-check'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from '../src'
import { Archive } from '../src/container'
import { collapseSpacesAroundNewlines, globalId, posixClean, resolvePath, stableId } from '../src/util'
import { canonicalJson } from '../src/write/resolveSpec'
import { firstWord, words } from '../src/read/text/contents'
import { collapseWhitespace } from '../src/xhtml'
import { readCentralDirectory, readEntry } from '../src/zip'

const from = (...letters: string[]) => fc.array(fc.constantFrom(...letters), { maxLength: 14 }).map((list) => list.join(''))

describe('paths', () => {
  const plain = (p: string): string => {
    const rooted = p.startsWith('/')
    const out: string[] = []
    for (const part of p.split('/')) {
      if (part === '' || part === '.') continue
      if (part !== '..') out.push(part)
      else if (out.length > 0 && out.at(-1) !== '..') out.pop()
      else if (!rooted) out.push('..')
    }
    return (rooted ? '/' : '') + out.join('/') || '.'
  }

  it('are cleaned the same, clean or not', async () => {
    await fc.assert(fc.property(from('/', '.', '..', 'a', 'b.c', ' ', '...', '.d'), (p) => void expect(posixClean(p)).toBe(plain(p))), { numRuns: 3000 })
  })

  it('lead to the same file from any folder', async () => {
    const base = fc.constantFrom('.', 'a', 'a/b', '')
    await fc.assert(
      fc.property(base, from('/', '.', '..', 'a', 'b.c', '\\', '%20', '#x'), (folder, href) => {
        fc.pre(!href.startsWith('//') && href !== '')
        const [path, ...rest] = href.split('#')
        const ref = path.replaceAll('\\', '/').replaceAll('%20', ' ')
        const wanted = plain(ref.startsWith('/') ? ref : `/${folder}/${ref}`).slice(1) + (rest.length > 0 ? `#${rest.join('#')}` : '')
        expect(resolvePath(folder, href)).toBe(wanted)
      }),
      { numRuns: 3000 },
    )
  })
})

describe('text', () => {
  const space = from(' ', '  ', '\n', '\t', '\r', '\f', 'a', 'bc', '\u00a0', '\u3000')

  it('has its white space collapsed the same', async () => {
    await fc.assert(fc.property(space, (s) => void expect(collapseWhitespace(s)).toBe(s.replace(/[\t\n\r\f ]+/g, ' ').trim())), { numRuns: 3000 })
  })

  it('loses the same spaces around line ends', async () => {
    await fc.assert(fc.property(space, (s) => void expect(collapseSpacesAroundNewlines(s)).toBe(s.replace(/ *\n */g, '\n'))), { numRuns: 3000 })
  })

  it('has the same first word, and the same words as with the rule for all letters', async () => {
    const line = from(' ', '  ', '’', "'", '1', '1.5', '-', '–', '.', 'a', 'Bc', '“', '…', 'É', 'ﬁ', '²', '第', 'word '.repeat(6))
    await fc.assert(
      fc.property(line, (s) => {
        const all = s.toLowerCase().normalize('NFKC').replace(/['’]/g, '').match(/\p{N}+(?:[.–-]\p{N}+)+|[\p{L}\p{N}]+/gu) ?? []
        expect(words(s)).toEqual([...all])
        expect(firstWord(s)).toBe(all[0])
      }),
      { numRuns: 5000 },
    )
  })

  it('gets the ids it always had', () => {
    // from 0.23.0: apps store them
    expect(stableId('0', 'a.xhtml', 'One')).toBe('id_109ae0a7e9e0fa')
    expect(globalId('book', '3', 'a.xhtml', 'Some text, “quoted”.')).toBe('174e788caeee41087252580a8565')
    expect(stableId('')).toBe('id_0bdcb81aee8d83')
  })
})

describe('canonicalJson', () => {
  const plain = (v: unknown): string => {
    if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null'
    if (Array.isArray(v)) return `[${v.map(plain).join(',')}]`
    const entries = Object.entries(v).filter(([, value]) => value !== undefined)
    return `{${entries.sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => `${JSON.stringify(key)}:${plain(value)}`).join(',')}}`
  }

  it('writes any value as the plain way does', async () => {
    const value = fc.anything({ key: fc.string({ unit: 'binary' }), values: [fc.string({ unit: 'binary' }), fc.constantFrom('\ud800', 'a\udfff', '"', '\\', '\n'), fc.integer(), fc.double(), fc.boolean(), fc.constant(undefined)], maxKeys: 16 })
    await fc.assert(fc.property(value, (v) => void expect(canonicalJson(v)).toBe(plain(v))), { numRuns: 1000 })
  })
})

describe('unpacking', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetModules()
  })
  /** The module as a browser has it. */
  const inBrowser = async () => {
    vi.resetModules()
    vi.stubGlobal('process', { ...process, getBuiltinModule: undefined })
    return import('../src/zip')
  }
  const page = strToU8('<p>It was a dark and stormy night.</p>\n'.repeat(400))
  /** A zip of one file that says it is `size` bytes long. */
  const zipOf = (size: number, content = page): Uint8Array => {
    const zip = zipSync({ 'a.xhtml': content })
    const view = new DataView(zip.buffer)
    for (let i = 0; i < zip.length - 4; i++) if (view.getUint32(i, true) === 0x02014b50) view.setUint32(i + 24, size, true)
    return zip
  }

  for (const [where, get] of [['with the unzipper of the runtime', async () => ({ readCentralDirectory, readEntry })], ['without it', inBrowser]] as const) {
    it(`gives the whole file whatever size it claims, ${where}`, async () => {
      const zip = await get()
      for (const size of [page.length, 0, 1, page.length - 1, page.length + 1, page.length * 50, 0xfffffff0]) {
        const data = zipOf(size)
        const out = zip.readEntry(data, zip.readCentralDirectory(data)[0])!
        expect(out.length, String(size)).toBe(page.length)
        expect(out.buffer.byteLength).toBe(page.length) // of its own, so that it can be transferred
        expect(Buffer.compare(out, page)).toBe(0)
      }
    })

    it(`refuses what is damaged or over the limit, ${where}`, async () => {
      const zip = await get()
      const data = zipOf(page.length)
      const [entry] = zip.readCentralDirectory(data)
      expect(zip.readEntry(data, entry, page.length)?.length).toBe(page.length)
      expect(zip.readEntry(data, entry, page.length - 1)).toBeUndefined()
      expect(zip.readEntry(data, { ...entry, compressedSize: entry.compressedSize - 4 })).toBeUndefined()
      // a bomb that says it is small
      const bomb = zipOf(100, new Uint8Array(5_000_000))
      expect(zip.readEntry(bomb, zip.readCentralDirectory(bomb)[0], 1_000_000)).toBeUndefined()
    })
  }

  it('is not fooled by a runtime whose unzipper is missing or broken', async () => {
    for (const getBuiltinModule of [() => undefined, () => ({}), () => { throw new Error('no') }, () => ({ inflateRawSync: () => { throw new Error('no') } }), () => ({ inflateRawSync: () => new Uint8Array(3) })]) {
      vi.resetModules()
      vi.stubGlobal('process', { ...process, getBuiltinModule })
      const zip = await import('../src/zip')
      const data = zipOf(page.length)
      expect(zip.readEntry(data, zip.readCentralDirectory(data)[0])?.length).toBe(page.length)
    }
  })

  it('reads what another tool has packed', () => {
    const raw = deflateRawSync(page, { level: 9 })
    const zip = zipSync({ 'a.xhtml': [page, { level: 0 }] })
    const [entry] = readCentralDirectory(zip)
    const data = new Uint8Array(30 + raw.length)
    data.set(zip.subarray(0, 26))
    data.set(raw, 30)
    expect(readEntry(data, { ...entry, method: 8, compressedSize: raw.length })?.length).toBe(page.length)
  })
})

describe('a page that was read', () => {
  const files = (pages: number, text: string) => Object.fromEntries(Array.from({ length: pages }, (_, i) => [`p${i}.xhtml`, strToU8(text)]))

  it('is unpacked again for whoever asks, and counted once', () => {
    const archive = new Archive(zipSync(files(3, 'x'.repeat(1000))), undefined, 2500)
    for (let i = 0; i < 5; i++) {
      expect(archive.text('p0.xhtml')).toHaveLength(1000)
      archive.release('p0.xhtml')
    }
    expect(archive.text('p1.xhtml')).toHaveLength(1000)
    archive.release('p1.xhtml')
    expect(archive.text('p2.xhtml')).toBeUndefined() // over the limit for all text together
    expect(archive.text('p0.xhtml')).toHaveLength(1000)
  })
})

describe('the old contents list of a book with a new one', () => {
  const book = (ncx: string | undefined) =>
    parse(
      zipSync({
        'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="p.opf"/></rootfiles></container>'),
        'p.opf': strToU8(
          '<package version="3.0"><metadata><title>T</title><meta name="cover" content="c"/></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>' +
            '<item id="n" href="n.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="x" href="x.ncx" media-type="application/x-dtbncx+xml"/></manifest><spine toc="x"><itemref idref="a"/></spine></package>',
        ),
        'a.xhtml': strToU8('<html><body><p id="p">Text</p></body></html>'),
        'n.xhtml': strToU8('<html><body><nav epub:type="toc"><ol><li><a href="a.xhtml">New</a></li></ol></nav></body></html>'),
        ...(ncx !== undefined && { 'x.ncx': strToU8(ncx) }),
      }),
    )
  const map = '<navMap><navPoint><navLabel><text>Old</text></navLabel><content src="a.xhtml"/></navPoint></navMap>'
  const pages = '<pageList><pageTarget><navLabel><text>7</text></navLabel><content src="a.xhtml#p"/></pageTarget></pageList>'

  it('is read for its pages, if it has any', () => {
    expect(book(`<ncx>${map}${pages}</ncx>`).pageList).toMatchObject([{ label: '7', href: 'a.xhtml#p' }])
    expect(book(`<ncx>${map}</ncx>`)).toMatchObject({ pageList: [], toc: [{ label: 'New' }], warnings: [] })
    expect(book(undefined).warnings).toMatchObject([{ code: 'toc' }])
  })
})
