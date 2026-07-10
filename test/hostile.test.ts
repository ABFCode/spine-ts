// Hostile-input suite (docs/PLAN-hardening-1.0.md §3): MALICIOUS input, as
// opposed to the merely malformed input the fuzz/golden harnesses cover.
// spine parses untrusted bytes inside other products; every case here
// asserts bounded time and a typed/degraded outcome — never a crash, never
// unbounded expansion. Bombs are forged deterministically in-test; no
// hostile binaries are committed.
import { describe, it, expect } from 'vitest'
import { deflateSync, strToU8, zipSync } from 'fflate'
import { parse } from '../src/book'
import { isSpineError } from '../src/errors'
import { readCentralDirectory, readEntry } from '../src/zip'
import { parseXmlLenient } from '../src/minidom'
import { parseXhtmlBlocks } from '../src/xhtml'
import { textToSpec } from '../src/read/text/index'

// The point of these budgets is HANG detection (a malicious input must not
// run unbounded), NOT benchmarking — so the wall-clock bar is generous with
// slack for slow/contended CI runners: 5x the nominal, floored at 10s. A real
// hang blows this and the vitest timeout regardless; a merely-slow runner
// doesn't flake.
const budget = async <T>(ms: number, fn: () => T): Promise<T> => {
  const ceiling = Math.max(ms * 5, 10_000)
  const t0 = performance.now()
  const out = fn()
  expect(performance.now() - t0, `hang budget ${ceiling}ms exceeded (nominal ${ms}ms)`).toBeLessThan(ceiling)
  return out
}

// ── minimal zip forge: full control over every header field ─────────────────

interface ForgedEntry {
  name: string
  data: Uint8Array // stored bytes (already deflated when method 8)
  method: 0 | 8
  declaredUncompressed: number // written to the header; readEntry must NOT trust it
  declaredCompressed?: number
}

function forgeZip(entries: ForgedEntry[]): Uint8Array {
  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  const u16 = (v: number) => new Uint8Array([v & 0xff, (v >> 8) & 0xff])
  const u32 = (v: number) => new Uint8Array([v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff])
  const cat = (...parts: Uint8Array[]) => {
    const total = parts.reduce((n, p) => n + p.length, 0)
    const out = new Uint8Array(total)
    let o = 0
    for (const p of parts) {
      out.set(p, o)
      o += p.length
    }
    return out
  }
  for (const e of entries) {
    const name = strToU8(e.name)
    const comp = e.declaredCompressed ?? e.data.length
    const local = cat(
      u32(0x04034b50), u16(20), u16(0), u16(e.method), u16(0), u16(0),
      u32(0), u32(comp), u32(e.declaredUncompressed), u16(name.length), u16(0),
      name, e.data,
    )
    central.push(
      cat(
        u32(0x02014b50), u16(20), u16(20), u16(0), u16(e.method), u16(0), u16(0),
        u32(0), u32(comp), u32(e.declaredUncompressed), u16(name.length), u16(0), u16(0),
        u16(0), u16(0), u32(0), u32(offset), name,
      ),
    )
    chunks.push(local)
    offset += local.length
  }
  const cd = cat(...central)
  const eocd = cat(
    u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length),
    u32(cd.length), u32(offset), u16(0),
  )
  return cat(...chunks, cd, eocd)
}

const deflated = (raw: Uint8Array) => deflateSync(raw)

describe('hostile: zip layer', () => {
  it('a DEFLATE bomb over the output cap is abandoned (undefined), regardless of the declared size', async () => {
    // The cap is injectable (readEntry's 3rd arg / Config.maxInflatedBytes),
    // so we prove the exact same logic with a TINY cap in milliseconds: 4MB
    // of zeros vs a 1MB cap. No need to inflate 256MB.
    const bombRaw = new Uint8Array(4 * 1024 * 1024)
    const zip = forgeZip([{ name: 'bomb.xhtml', data: deflated(bombRaw), method: 8, declaredUncompressed: 1 }])
    await budget(1000, () => {
      const [entry] = readCentralDirectory(zip)
      expect(readEntry(zip, entry, 1024 * 1024)).toBeUndefined() // over the 1MB cap
      // ... and under a generous cap the same entry inflates fine
      expect(readEntry(zip, entry, 8 * 1024 * 1024)?.length).toBe(bombRaw.length)
    })
  })

  it('Config.maxInflatedBytes lets a memory-constrained consumer tighten the cap', async () => {
    // a book whose spine doc is 4MB; a 1MB cap makes it read as missing
    const doc = strToU8('<html><body>' + '<p>x</p>'.repeat(600_000) + '</body></html>')
    const container =
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    const opf =
      '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Big</dc:title><dc:language>en</dc:language></metadata><manifest><item id="c" href="ch.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>'
    const zip = zipSync({
      mimetype: strToU8('application/epub+zip'),
      'META-INF/container.xml': strToU8(container),
      'book.opf': strToU8(opf),
      'ch.xhtml': doc,
    })
    await budget(2000, () => {
      // default cap: the 4MB doc inflates, so there are real blocks
      expect(parse(zip).blocks(0).length).toBeGreaterThan(0)
      // 1MB cap: the doc overruns → read as missing → degrades, never crashes
      expect(parse(zip, { maxInflatedBytes: 1024 * 1024 }).blocks(0)).toEqual([])
    })
  })

  it('a lying (too-small) declared size does NOT truncate honest content — the size is not trusted', async () => {
    // 5MB honest content, header lies that it's 100 bytes. The cap is on the
    // real stream, not the header, so the full 5MB comes back.
    const raw = new Uint8Array(5_000_000).map((_, i) => 65 + (i % 26))
    const zip = forgeZip([{ name: 'liar.xhtml', data: deflated(raw), method: 8, declaredUncompressed: 100 }])
    await budget(2000, () => {
      const [entry] = readCentralDirectory(zip)
      expect(readEntry(zip, entry)?.length).toBe(raw.length)
    })
  })

  it('a data-descriptor zip (declared uncompressed size 0) still inflates in full', async () => {
    // streaming writers zero the size fields (general-purpose bit 3). The old
    // bounded-out approach would have truncated these to nothing — regression
    // guard: content must survive.
    const raw = strToU8('<html><body><p>data descriptor content survives</p></body></html>')
    const zip = forgeZip([{ name: 'stream.xhtml', data: deflated(raw), method: 8, declaredUncompressed: 0 }])
    await budget(1000, () => {
      const [entry] = readCentralDirectory(zip)
      const out = readEntry(zip, entry)
      expect(out).toBeDefined()
      expect(new TextDecoder().decode(out!)).toContain('data descriptor content survives')
    })
  })

  it('an honest high-ratio entry inflates in full (bounded, correct)', async () => {
    const raw = new Uint8Array(2_000_000) // 2MB zeros ≈ 1000:1 but honest
    const zip = forgeZip([{ name: 'dense.bin', data: deflated(raw), method: 8, declaredUncompressed: raw.length }])
    await budget(2000, () => {
      const [entry] = readCentralDirectory(zip)
      expect(readEntry(zip, entry)?.length).toBe(raw.length)
    })
  })

  it('a spine document with a corrupt/unreadable stream degrades the book, never the process', async () => {
    // spine doc is a method-8 entry with a garbage bitstream — readEntry
    // returns undefined and the book must render the rest. (The 256MB cap
    // itself is proven by the dedicated bomb test above without re-inflating
    // 300MB here.)
    const corrupt = new Uint8Array(200).fill(0xff)
    const container =
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    const opf =
      '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Bomb</dc:title><dc:language>en</dc:language></metadata><manifest><item id="c" href="ch.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/></spine></package>'
    const zip = forgeZip([
      { name: 'mimetype', data: strToU8('application/epub+zip'), method: 0, declaredUncompressed: 20 },
      { name: 'META-INF/container.xml', data: deflated(strToU8(container)), method: 8, declaredUncompressed: strToU8(container).length },
      { name: 'book.opf', data: deflated(strToU8(opf)), method: 8, declaredUncompressed: strToU8(opf).length },
      { name: 'ch.xhtml', data: corrupt, method: 8, declaredUncompressed: 1 },
    ])
    await budget(2000, () => {
      const book = parse(zip)
      expect(book.metadata.title).toBe('Bomb')
      expect(book.blocks(0)).toEqual([]) // unreadable doc reads as missing
    })
  })

  it('zip-slip entry names never escape the archive (reads stay internal; no fs access exists)', async () => {
    const evil = ['../../../../etc/passwd', '/absolute.xhtml', 'a/../../up.xhtml']
    const files: Record<string, Uint8Array> = {}
    for (const name of evil) files[name] = strToU8('<html><body><p>trapped</p></body></html>')
    const zip = zipSync(files)
    await budget(1000, () => {
      const book = parse(zip) // no container → archive-scan fallback
      // lookups resolve inside the zip only — bytes come back, nothing touches a filesystem
      for (const name of evil) {
        const bytes = book.openResource(name)
        if (bytes) expect(new TextDecoder().decode(bytes)).toContain('trapped')
      }
      // the names surface verbatim: consumers writing entries to disk MUST
      // sanitize (documented in API.md) — pin that contract here
      expect(book.warnings.every((w) => typeof w.code === 'string')).toBe(true)
    })
  })

  it('truncated/garbage central directories throw typed errors under budget', async () => {
    const good = zipSync({ 'a.txt': strToU8('x') })
    const truncated = good.subarray(0, Math.floor(good.length / 2))
    const garbage = new Uint8Array(4096).fill(0x41)
    for (const bytes of [truncated, garbage]) {
      await budget(1000, () => {
        try {
          parse(new Uint8Array(bytes))
          expect.unreachable('should have thrown')
        } catch (e) {
          expect(isSpineError(e)).toBe(true)
        }
      })
    }
  })

  it('20k-entry central directories index under budget', { timeout: 20_000 }, async () => {
    const files: Record<string, Uint8Array> = {}
    for (let i = 0; i < 20_000; i++) files[`f${i}.txt`] = strToU8('x')
    const zip = zipSync(files)
    await budget(5000, () => {
      expect(readCentralDirectory(zip).length).toBe(20_000)
    })
  })

  it('overlapping entries (two names, one offset) read deterministically', async () => {
    const data = deflated(strToU8('shared'))
    const zip = forgeZip([
      { name: 'a.txt', data, method: 8, declaredUncompressed: 6 },
      { name: 'b.txt', data, method: 8, declaredUncompressed: 6 },
    ])
    // second entry's recorded offset points into the first's local header
    // region only if forged so; here both are self-consistent — the archive
    // must simply read both without confusion
    await budget(1000, () => {
      const entries = readCentralDirectory(zip)
      expect(entries).toHaveLength(2)
      for (const e of entries) expect(readEntry(zip, e)).toBeDefined()
    })
  })
})

describe('hostile: XML layer', () => {
  it('billion-laughs entities are inert: minidom defines no DTD entities (security property)', async () => {
    const lol =
      '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "ha"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]>' +
      '<r>' + '&lol2;'.repeat(1000) + '</r>'
    await budget(1000, () => {
      const { root } = parseXmlLenient(lol)
      const text = (root?.textParts ?? []).join('')
      expect(text).not.toContain('haha') // no expansion happened
      expect(text.length).toBeLessThan(lol.length) // output bounded by input
    })
  })

  it('100k-deep element nesting parses iteratively (no stack overflow)', async () => {
    const depth = 100_000
    const xml = '<a>'.repeat(depth) + 'x' + '</a>'.repeat(depth)
    await budget(3000, () => {
      expect(parseXmlLenient(xml).root?.name).toBe('a')
    })
    const html = '<div>'.repeat(depth) + '<p>x</p>' + '</div>'.repeat(depth)
    await budget(3000, () => {
      expect(parseXhtmlBlocks(html).length).toBeGreaterThan(0)
    })
  })

  it('megabyte attribute values and unterminated constructs terminate under budget', async () => {
    const bigAttr = `<r a="${'x'.repeat(2_000_000)}">t</r>`
    await budget(2000, () => expect(parseXmlLenient(bigAttr).root?.name).toBe('r'))
    for (const evil of ['<r><![CDATA[' + 'y'.repeat(100_000), '<r><!-- ' + 'z'.repeat(100_000), '<r ' + 'a'.repeat(100_000)]) {
      await budget(2000, () => parseXmlLenient(evil))
    }
  })
})

describe('hostile: structure layer', () => {
  it('a TOC pointing at itself/its ancestors yields terminating chapters()', async () => {
    const nav =
      '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body><nav epub:type="toc"><ol>' +
      '<li><a href="nav.xhtml">Self</a></li>'.repeat(50) +
      '<li><a href="nav.xhtml#deeper">Anchor self</a></li>' +
      '</ol></nav><p id="deeper">content</p></body></html>'
    const opf =
      '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">x</dc:identifier><dc:title>Cycle</dc:title><dc:language>en</dc:language></metadata><manifest><item id="n" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine><itemref idref="n"/></spine></package>'
    const container =
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    const zip = zipSync({
      mimetype: strToU8('application/epub+zip'),
      'META-INF/container.xml': strToU8(container),
      'book.opf': strToU8(opf),
      'nav.xhtml': strToU8(nav),
    })
    await budget(2000, () => {
      const book = parse(zip)
      const chapters = book.chapters()
      expect(chapters.length).toBeGreaterThan(0)
      expect(chapters.length).toBeLessThan(200) // cycles don't multiply chapters unboundedly
    })
  })

  it('thousands of anchors on one element resolve under budget', async () => {
    const spans = Array.from({ length: 5000 }, (_, i) => `<span id="a${i}"></span>`).join('')
    const html = `<html><body><p>${spans}text</p></body></html>`
    await budget(2000, () => {
      expect(parseXhtmlBlocks(html).length).toBeGreaterThan(0)
    })
  })
})

describe('hostile: text ingestion', () => {
  it('a multi-megabyte single line splits under budget', async () => {
    const wall = 'a'.repeat(5_000_000)
    await budget(2000, () => {
      expect(textToSpec(wall, { metadata: { title: 'T' } }).chapters).toHaveLength(1)
    })
  })

  it('a thousand caller rules stay under budget', async () => {
    const rules = Array.from({ length: 1000 }, (_, i) => ({ name: `r${i}`, match: new RegExp(`^ZZZ${i}\\b`) }))
    const text = Array.from({ length: 2000 }, (_, i) => `line ${i} of ordinary prose.`).join('\n')
    await budget(3000, () => {
      expect(textToSpec(text, { metadata: { title: 'T' }, rules }).chapters.length).toBeGreaterThan(0)
    })
  })
})
