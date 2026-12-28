// Quick ways of doing something, each held against the plain way that it stands in for.
import { deflateRawSync } from 'node:zlib'
import * as fc from 'fast-check'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from '../src'
import { Archive } from '../src/container'
import { collapseSpacesAroundNewlines, globalId, posixClean, resolvePath, stableId } from '../src/util'
import { canonicalJson } from '../src/write/resolveSpec'
import { fold, foldAll, isFrontOrBack } from '../src/otherLanguages'
import { firstWord, words } from '../src/read/text/contents'
import { normalizeText } from '../src/read/text/input'
import { BUILTIN_RULES } from '../src/read/text/rules'
import { canTitle } from '../src/read/text/spacing'
import { canonicalTitle } from '../src/read/text/split'
import { tokenize } from '../src/tokenizer'
import { isWellFormed } from '../src/write/wellFormed'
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

  it('has the same first word when that is a very long one', () => {
    for (const s of ['x'.repeat(39), 'x'.repeat(40), 'x'.repeat(90), `${'x'.repeat(39)} y`, `${'1'.repeat(38)}.5 y`, `${'1'.repeat(39)}.5`, `${' '.repeat(60)}word`]) expect(firstWord(s)).toBe(words(s)[0])
  })

  it('gets the ids it always had', () => {
    // from 0.23.0: apps store them
    expect(stableId('0', 'a.xhtml', 'One')).toBe('id_109ae0a7e9e0fa')
    expect(globalId('book', '3', 'a.xhtml', 'Some text, “quoted”.')).toBe('174e788caeee41087252580a8565')
    expect(stableId('')).toBe('id_0bdcb81aee8d83')
    expect(stableId('17')).toBe('id_00972adee25bc9')
    expect(stableId('59')).toBe('id_1f64db0098da50')
  })
})

describe('the lines of a text', () => {
  const letter = fc.oneof(
    fc.constantFrom(...'aZ -.’“Éßñİıſ…½ﬁΣσςΌΐйЙёїаЯ第章、がカ각한ᄀ\u1161\u0301\u0345\u00a0\u200cאבىکلकதಕ', '😀', '\ud800'),
    fc.integer({ min: 0, max: 0xffff }).map((c) => String.fromCharCode(c)),
  )
  const line = fc.array(letter, { maxLength: 12 }).map((list) => list.join(''))

  it('lose the same accents letter by letter', async () => {
    await fc.assert(fc.property(line, (s) => void expect(fold(s)).toBe(foldAll(s))), { numRuns: 10_000 })
    // signs that are more than one, and Korean, whose parts join when nothing is between them
    for (const s of ['a¨b', '1ª', '1º', '¼', '한'.normalize('NFD'), '가\u0301나'.normalize('NFD'), '\u1100\u0301\u1161']) expect(fold(s), s).toBe(foldAll(s))
  })

  it('are in capitals by the same rule', async () => {
    const plain = /^(?=.{1,60}$)(?=.*\p{Lu})[^\p{Ll}]+$/u
    const { match } = BUILTIN_RULES.find(({ name }) => name === 'allcaps-short')!
    const words = from('A', 'THE ', 'b', 'É', 'ß', '7', '.', '😀', '한', '\u2028', 'LONG WORDS '.repeat(2), 'X'.repeat(29))
    await fc.assert(fc.property(words, (s) => void expect(match.exec(s)?.[0]).toBe(plain.exec(s)?.[0])), { numRuns: 5000 })
  })

  it('are an epilogue with all that may stand around the word', () => {
    const marks = '-'.repeat(60)
    for (const name of ['Epilog', 'Zakończenie', 'LỜI NÓI ĐẦU', 'Эпилог', '後記']) {
      const isName = name !== 'Epilog' // the other rules have that one
      expect(isFrontOrBack(name), name).toBe(isName)
      expect(isFrontOrBack(`${marks} ${name} *`), name).toBe(isName)
      expect(isFrontOrBack(`${name} ${name} ${name}`), name).toBe(false)
    }
  })

  it('have the same white space in a title', async () => {
    const plain = (s: string) => s.replace(/[\0-\x08\v\f\x0e-\x1f\ufffe\uffff]/g, '').replace(/[^\S\u00a0\u202f]+/g, ' ').trim()
    const text = from(' ', '  ', '\t', '\n', '\u00a0', '\u202f', '\u3000', '\u2009', 'a', '\x01', '\uffff')
    await fc.assert(fc.property(text, (s) => void expect(canonicalTitle(s)).toBe(plain(s))), { numRuns: 3000 })
  })

  it('are too long for a title at 120 letters, or 40 of Chinese', () => {
    for (const [one, most] of [['a', 120], ['字', 40], ['한', 40], ['あ', 40], ['ก', 120]] as const) {
      expect(canTitle(one.toUpperCase().repeat(most), 1), one).toBe(true)
      expect(canTitle(one.toUpperCase().repeat(most + 1), 1), one).toBe(false)
    }
  })

  it('are cleaned the same in a text with nothing to clean and in any other', async () => {
    const plain = (s: string) =>
      s
        .replace(/^\ufeff/, '')
        .replace(/[\u0085\u2028\u2029]/g, '\n')
        .replace(/[\x1c-\x1f]/g, ' ')
        .replace(/\v/g, '\n')
        .replace(/([^\n\r])\f(?=[^\n\r])/g, '$1\n\n')
        .replace(/[\0-\x08\v\f\x0e-\x1f\ufffe\uffff]/g, '')
        .replace(/\r\n?/g, '\n')
        .replace(/(^|\n)[\u200b\u2060\ufeff]+/g, '$1')
    const text = from('a', ' ', '\n', '\r', '\r\n', '\v', '\f', '\x85', '\u2028', '\u2029', '\x1c', '\x1f', '\0', '\x0e', '\u200b', '\u2060', '\ufeff', '\ufffe', '\uffff')
    await fc.assert(fc.property(text, (s) => void expect(normalizeText(s)).toBe(plain(s))), { numRuns: 5000 })
    for (const c of '\v\f\x85\u2028\u2029\x1c\x1f\0\x08\x0e\u200b\u2060\ufeff\ufffe\uffff') expect(normalizeText(`a\n${c}b`), c.charCodeAt(0).toString(16)).toBe(plain(`a\n${c}b`))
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

  it('asks the runtime no more about a book with a damaged file, and never for a large buffer', async () => {
    // after a failure it keeps the buffer until the program waits: a small book could fill the memory
    const real = process.getBuiltinModule('node:zlib').inflateRawSync
    const asked: number[] = []
    vi.resetModules()
    vi.stubGlobal('process', { ...process, getBuiltinModule: () => ({ inflateRawSync: (raw: Uint8Array, options: { chunkSize: number }) => { asked.push(options.chunkSize); return real(raw, options) } }) })
    const zip = await import('../src/zip')
    const data = zipOf(5_000_000, new Uint8Array(5_000_000))
    const [entry] = zip.readCentralDirectory(data)
    for (let i = 0; i < 3; i++) expect(zip.readEntry(data, entry)?.length).toBe(5_000_000)
    expect(asked).toHaveLength(3)
    for (let i = 0; i < 20; i++) expect(zip.readEntry(data, { ...entry, compressedSize: entry.compressedSize - 4 })).toBeUndefined()
    expect(asked).toHaveLength(4)
    expect(Math.max(...asked)).toBeLessThanOrEqual(1024 * 1024)
    expect(zip.readEntry(data, entry)?.length).toBe(5_000_000) // the careful way
    expect(asked).toHaveLength(4)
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
    for (let i = 0; i < 3; i++) expect(archive.text('p2.xhtml')).toBeUndefined() // over the limit for all text together
    expect(archive.text('p0.xhtml')).toHaveLength(1000)
  })
})

describe('names of files', () => {
  /** Of these names, the second of two that are the same gets its name after packing. */
  const archiveOf = (...names: string[]) => {
    const stand = names.map((name, i) => (names.indexOf(name) === i ? name : '_'.repeat(Buffer.byteLength(name))))
    let data = Buffer.from(zipSync(Object.fromEntries(stand.map((name, i) => [name, strToU8(String(i))]))))
    stand.forEach((name, i) => {
      for (let at = data.indexOf(name); name !== names[i] && at !== -1; at = data.indexOf(name)) data = Buffer.concat([data.subarray(0, at), Buffer.from(names[i]), data.subarray(at + Buffer.byteLength(name))])
    })
    return new Archive(new Uint8Array(data))
  }

  it('leads to the first file where several have one', () => {
    expect(archiveOf('a%20b.xhtml', 'a%20b.xhtml').text('a b.xhtml')).toBe('0')
    expect(archiveOf('c.xhtml', 'a%20b.xhtml', 'a%20b.xhtml').text('a b.xhtml')).toBe('1')
    // one letter, written in three ways
    expect(archiveOf('u\u0308\u0304.xhtml', '\u00fc\u0304.xhtml', 'u\u0308\u0304.xhtml').text('\u01d6.xhtml')).toBe('0')
  })
})

describe('the strict check of a page', () => {
  it('knows a prefix that nothing declares, on a tag without attributes too', () => {
    const page = (inside: string, attributes = '') => isWellFormed(`<html xmlns="http://www.w3.org/1999/xhtml"${attributes}><body>${inside}</body></html>`, false)
    expect(page('<x:p>a</x:p>')).toBe(false)
    expect(page('<x:p>a</x:p>', ' xmlns:x="urn:x"')).toBe(true)
    expect(page('<p>a</p>')).toBe(true)
    expect(page('<p>\ud800</p>')).toBe(false)
    expect(page('<p>\u{1f600}</p>')).toBe(true)
  })
})

describe('attributes', () => {
  it('named like what every object has are left out, wherever they stand', () => {
    const seen: string[][] = []
    tokenize('<p constructor="1" id="a"><p id="b" constructor="2"><p toString="x">', { startTag: (_, attrs) => void seen.push(Object.keys(attrs)), endTag() {}, text() {} })
    expect(seen).toEqual([['id'], ['id'], ['tostring']])
  })
})

describe('the old contents list of a book with a new one', () => {
  const book = (ncx: string | undefined, label = 'New', path = 'x.ncx') =>
    parse(
      zipSync({
        'META-INF/container.xml': strToU8('<container><rootfiles><rootfile full-path="p.opf"/></rootfiles></container>'),
        'p.opf': strToU8(
          '<package version="3.0"><metadata><title>T</title><meta name="cover" content="c"/></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml"/>' +
            `<item id="n" href="n.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="x" href="${path}" media-type="${path === 'x.ncx' ? 'application/x-dtbncx+xml' : 'application/xhtml+xml'}"/></manifest><spine toc="x"><itemref idref="a"/></spine></package>`,
        ),
        'a.xhtml': strToU8('<html><body><p id="p">Text</p></body></html>'),
        'n.xhtml': strToU8(`<html><body><nav epub:type="toc"><ol><li><a href="a.xhtml">${label}</a></li></ol></nav></body></html>`),
        ...(ncx !== undefined && { [path]: strToU8(ncx) }),
      }),
    )
  const map = '<navMap><navPoint><navLabel><text>Old</text></navLabel><content src="a.xhtml"/></navPoint></navMap>'
  const pages = '<pageList><pageTarget><navLabel><text>7</text></navLabel><content src="a.xhtml#p"/></pageTarget></pageList>'

  it('is read for its pages, if it has any', () => {
    expect(book(`<ncx>${map}${pages}</ncx>`).pageList).toMatchObject([{ label: '7', href: 'a.xhtml#p' }])
    expect(book(`<ncx>${map}</ncx>`)).toMatchObject({ pageList: [], toc: [{ label: 'New' }], warnings: [] })
    // a second contents page in its place
    const second = book('<html xmlns:epub="http://www.idpf.org/2007/ops"><nav epub:type="page-list"><ol><li><a href="a.xhtml#p">8</a></li></ol></nav><nav epub:type="landmarks"><ol><li><a href="a.xhtml">Start</a></li></ol></nav></html>', 'New', 'x.xhtml')
    expect(second).toMatchObject({ pageList: [{ label: '8' }], landmarks: [{ label: 'Start' }] })
    expect(book(undefined).warnings).toMatchObject([{ code: 'toc' }])
    expect(book(`<ncx><broken>${map}</ncx>`).warnings).toEqual([]) // nobody needs it
    expect(book(`<ncx><broken>${map}${pages}</ncx>`).warnings).toMatchObject([{ code: 'toc' }])
  })

  it('leaves words in brackets alone that stand in what is no element', () => {
    expect(book(undefined, 'A<?pi <Level Up> ?>B').toc[0].label).toBe('AB')
    expect(book(undefined, 'The <Level Up> Saga').toc[0].label).toBe('The <Level Up> Saga')
  })
})
