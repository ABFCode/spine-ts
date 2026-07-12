// Text-ingestion golden corpus (docs/PLAN-text-ingestion.md §4): every
// fixture under test/fixtures-text/ is snapshotted at TWO layers so a golden
// diff localizes the fault:
//
//   spec layer — textToSpec output + the full warning stream. Pure
//     ingestion: pins the splitting DECISIONS (rule names, line indexes,
//     titles) without the writer in the loop.
//   book layer — summarize(textToBook(...)): the same structural summary the
//     EPUB golden corpus uses, proving the full ingest → write → parse
//     pipeline.
//
// A diff in the spec layer is an ingestion regression; a diff only in the
// book layer is a writer/parser regression surfaced through ingestion.
// Regenerate after intentional changes: UPDATE_GOLDEN=1 pnpm test
//
// Fixtures are one-per-failure-mode adversaries; a directory fixture becomes
// multi-part input (numeric filename order), mirroring the CLI.
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve, join } from 'node:path'
import { textToSpec, textToBook, type TextIngestOptions, type TextInput } from '../src/read/text/index'
import type { Warning } from '../src/types'
import { summarize } from './golden-summary'

const FIXTURE_DIR = resolve('test/fixtures-text')
const GOLDEN_DIR = resolve('test/golden-text')
const UPDATE = process.env.UPDATE_GOLDEN === '1'

const sha1 = (s: string) => createHash('sha1').update(s, 'utf8').digest('hex')

// Per-fixture ingestion options — part of the pinned contract, so they live
// beside the corpus, not in the fixture files.
const OPTIONS: Record<string, TextIngestOptions> = {
  'gutenberg.txt': { stripBoilerplate: true },
  'gbk-encoded.bin': { encoding: 'gb18030', metadata: { title: 'GBK 测试' } },
  'poetry.txt': { lineBreaks: 'preserve' },
}

function loadInput(name: string): TextInput {
  const full = join(FIXTURE_DIR, name)
  if (statSync(full).isDirectory()) {
    // content files only — a stray .DS_Store/.gitkeep must not become a part
    const files = readdirSync(full)
      .filter((f) => /\.(txt|md)$/i.test(f))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    return files.map((f) => ({ name: f, bytes: new Uint8Array(readFileSync(join(full, f))) }))
  }
  return new Uint8Array(readFileSync(full))
}

function specSummary(input: TextInput, opts: TextIngestOptions) {
  const warnings: Warning[] = []
  const spec = textToSpec(input, { ...opts, onWarning: (w) => warnings.push(w) })
  return {
    title: spec.metadata.title,
    // Full stream including messages. Deliberately tighter than the "codes
    // are the contract, messages may change" stance elsewhere: heuristic
    // decisions (rule names, line indexes) live in the messages, and this
    // corpus exists to pin decisions — UPDATE_GOLDEN makes wording churn cheap.
    warnings,
    chapters: spec.chapters.map((c) => ({
      title: c.title,
      content: Array.isArray(c.content) ? 'blocks' : 'text',
      sha1: sha1(JSON.stringify(c.content)),
      sample: JSON.stringify(c.content).slice(0, 120),
    })),
  }
}

// `evidence/` holds realistic excerpts for future selector work. It preserves
// known failures and must not silently become an authored behavior contract.
const fixtures = readdirSync(FIXTURE_DIR).filter((f) => !f.startsWith('.') && f !== 'evidence')

// The golden filename drops the extension, so 'foo.txt' + 'foo.md' (or a
// 'foo' directory) would silently share one snapshot — fail loudly instead.
const goldenNames = new Set<string>()
const goldenName = (fixture: string) => {
  const name = fixture.replace(/\.[^.]+$/, '')
  if (goldenNames.has(name)) throw new Error(`golden name collision: ${name} (from ${fixture})`)
  goldenNames.add(name)
  return name
}

describe('text-ingestion golden corpus', () => {
  it('has fixtures', () => {
    expect(fixtures.length).toBeGreaterThan(0)
  })

  for (const fixture of fixtures) {
    const name = goldenName(fixture)
    it(`matches golden: ${fixture}`, { timeout: 60000 }, () => {
      const opts = OPTIONS[fixture] ?? {}
      const input = loadInput(fixture)
      const golden = {
        spec: specSummary(input, opts),
        // through the real public derivation, not an inlined equivalent
        book: summarize(textToBook(input, opts)),
      }
      const goldenPath = resolve(GOLDEN_DIR, name + '.json')
      if (UPDATE || !existsSync(goldenPath)) {
        mkdirSync(GOLDEN_DIR, { recursive: true })
        writeFileSync(goldenPath, JSON.stringify(golden, null, 2) + '\n')
        return
      }
      expect(golden).toEqual(JSON.parse(readFileSync(goldenPath, 'utf8')))
    })
  }
})
