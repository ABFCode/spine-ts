// Golden corpus: parse each fixture book and compare a structural summary
// against a checked-in snapshot. Any parser behavior change shows up as a
// golden diff. To regenerate after an intentional change:
//
//   UPDATE_GOLDEN=1 pnpm test
//
// then review the diff and commit the updated JSON.
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import { resolve, basename } from 'node:path'
import { parse, flattenToc, blockToText } from '../src/index'

const FIXTURE_DIR = resolve('test/fixtures')
const GOLDEN_DIR = resolve('test/golden')
const UPDATE = process.env.UPDATE_GOLDEN === '1'

const sha1 = (s: string) => createHash('sha1').update(s, 'utf8').digest('hex')

function summarize(bytes: Uint8Array) {
  const book = parse(bytes)
  const sectionTexts: string[] = []
  const sections = book.spine.map((item, i) => {
    const blocks = book.blocks(i)
    const kinds: Record<string, number> = {}
    for (const b of blocks) kinds[b.kind] = (kinds[b.kind] ?? 0) + 1
    const text = blocks.map((b) => blockToText(b)).filter(Boolean).join('\n\n')
    sectionTexts.push(text)
    return {
      href: item.href,
      blockCount: blocks.length,
      kinds,
      textSha1: sha1(text),
      sample: text.slice(0, 100),
    }
  })
  const chapters = book.chapters()
  return {
    metadata: {
      title: book.metadata.title,
      authors: book.metadata.authors,
      language: book.metadata.language,
    },
    chapters: {
      count: chapters.length,
      titles: chapters.slice(0, 10).map((c) => c.title),
      textSha1: sha1(chapters.map((c) => c.text).join('\n\n')),
    },
    warnings: book.warnings.map((w) => w.code),
    spineLength: book.spine.length,
    toc: flattenToc(book.toc).map((t) => ({ depth: t.depth, label: t.label, href: t.href })),
    chunkCount: book.chunks({ mode: 'paragraph', maxChars: 4000 }).length,
    fullTextSha1: sha1(sectionTexts.join('\n\n')),
    sections,
  }
}

const fixtures = readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.epub'))

describe('golden corpus', () => {
  it('has fixtures', () => {
    expect(fixtures.length).toBeGreaterThan(0)
  })

  for (const fixture of fixtures) {
    it(`matches golden: ${fixture}`, { timeout: 60000 }, () => {
      const bytes = new Uint8Array(readFileSync(resolve(FIXTURE_DIR, fixture)))
      const summary = summarize(bytes)
      const goldenPath = resolve(GOLDEN_DIR, basename(fixture, '.epub') + '.json')
      if (UPDATE || !existsSync(goldenPath)) {
        mkdirSync(GOLDEN_DIR, { recursive: true })
        writeFileSync(goldenPath, JSON.stringify(summary, null, 2) + '\n')
        return
      }
      const golden = JSON.parse(readFileSync(goldenPath, 'utf8'))
      expect(summary).toEqual(golden)
    })
  }
})
