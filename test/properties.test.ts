// Property-based laws (docs/PLAN-hardening-1.0.md §2): invariants the
// codebase states in comments, tested as laws over generated inputs.
// Each law names the historical bug class it exists to catch. Seeded and
// shrinking; PBT_RUNS=5000 for deep local runs (default keeps the fast
// suite fast).
// fc.assert is async (fast-check 5): ALWAYS await it — an unawaited law cannot
// fail its test.
import { describe, it, expect } from 'vitest'
import * as fc from 'fast-check'
import { parse } from './engine'
import { tokenize } from '../src/tokenizer'
import { writeEpub } from '../src/write/writeEpub'
import { bookToSpec } from '../src/write/fromBook'
import type { EpubSpec, WriteMetadata, ChapterSpec } from '../src/write/model'
import { normalizeText } from '../src/read/text/input'
import { openBook } from '../src/api/openBook'
import type { Segment } from '../src/read/text/split'
import { splitByRules } from './engine'
import { BUILTIN_RULES } from '../src/read/text/rules'
import { assertChapterPartition } from './checkers'

const RUNS = Number(process.env.PBT_RUNS ?? 150)
// fixed default seed: failures reproduce; PBT_SEED=$RANDOM to explore
const opts = { numRuns: RUNS, seed: Number(process.env.PBT_SEED ?? 1729) }

// ── arbitraries ──────────────────────────────────────────────────────────────

// Printable text over FULL unicode graphemes (CJK, emoji, RTL, combining —
// fc.string's default alphabet is ascii-only, which silently weakens laws
// for exactly the characters that stress escaping). No control chars: the
// writer legitimately cannot represent them in XML — that boundary has its
// own hostile-input coverage.
const printable = fc
  .string({ unit: 'grapheme', minLength: 1, maxLength: 30 })
  .map((s) => s.replace(/[\u0000-\u001f\u007f\u2028\u2029\ufeff]/g, 'x'))
  .filter((s) => /\S/.test(s))

const paragraphText = fc
  .array(printable, { minLength: 1, maxLength: 4 })
  .map((paras) => paras.join('\n\n'))

const chapterArb: fc.Arbitrary<ChapterSpec> = fc.record({
  title: printable,
  content: paragraphText.map((text) => ({ text })),
})

const metadataArb: fc.Arbitrary<WriteMetadata> = fc.record(
  {
    title: printable,
    authors: fc.array(printable, { maxLength: 2 }),
    language: fc.constantFrom('en', 'ja', 'de', 'zh'),
    description: printable,
    series: fc.record({ name: printable, index: fc.constantFrom('1', '2.5') }),
  },
  { requiredKeys: ['title'] },
)

const specArb: fc.Arbitrary<EpubSpec> = fc.record({
  metadata: metadataArb,
  chapters: fc.array(chapterArb, { minLength: 1, maxLength: 4 }),
})


const squash = (s: string) => s.replace(/\s+/g, '')

describe('property laws', () => {
  // Law 1 — the normalizer is a fixpoint. Catches: any writer/parser
  // asymmetry (the 0.8.0 whitespace-contract class of bug) — asymmetries
  // compound on the second pass instead of hiding.
  it('normalizer fixpoint: write∘spec∘parse is idempotent after one pass', async () => {
    await fc.assert(
      fc.property(specArb, (spec) => {
        const first = writeEpub(bookToSpec(parse(writeEpub(spec))))
        const second = writeEpub(bookToSpec(parse(first)))
        expect(Buffer.from(second).equals(Buffer.from(first))).toBe(true)
      }),
      { ...opts, numRuns: Math.max(25, Math.floor(RUNS / 4)) }, // 5 pipelines per case
    )
  })

  // Law 2 — chapters partition the block stream. Catches: TOC-cut
  // bookkeeping errors (gap/overlap at cut points — the class the
  // chapter-granularity work fixed by hand at 0.3.0).
  it('chapters partition every generated book', async () => {
    await fc.assert(
      fc.property(specArb, (spec) => {
        assertChapterPartition(parse(writeEpub(spec)))
      }),
      opts,
    )
  })

  // Law 3 — passages preserve the text stream. Catches: windowing
  // bugs that drop or duplicate block text at boundaries (the stale-cache
  // class fixed at 0.2.0). NOTE the 'full' reference below only reads
  // heading/paragraph inlines — extend it in lockstep if specArb ever
  // generates lists/tables/figures, or the law silently under-counts.
  it('passages reassemble to the full text (whitespace-insensitive)', async () => {
    await fc.assert(
      fc.property(specArb, fc.constantFrom(50, 200, 4000), (spec, maxSize) => {
        const bytes = writeEpub(spec)
        const book = parse(bytes)
        const chunked = openBook(bytes).passages({ maxSize }).map((c) => c.text).join('')
        const full = book.spine
          .map((_, i) => book.blocks(i).map((b) => (b.kind === 'heading' || b.kind === 'paragraph' ? (b.inlines ?? []).map((x) => x.text ?? '').join('') : '')).join(''))
          .join('')
        expect(squash(chunked)).toBe(squash(full))
      }),
      opts,
    )
  })

  // Law 4 — splitting loses nothing and invents nothing. Catches:
  // slice-boundary errors in the engine (the consecutive-breaks and
  // front-matter classes the phase-2 review hit).
  it('splitByRules segments + break lines reconstruct the input lines', async () => {
    const lineArb = fc.oneof(
      { weight: 4, arbitrary: printable },
      fc.constant(''),
      fc.constantFrom('Chapter 1', 'CHAPTER IV', '# Heading', 'Epilogue', '第一章', '42.'),
    )
    await fc.assert(
      fc.property(fc.array(lineArb, { minLength: 1, maxLength: 40 }), (lines) => {
        fc.pre(lines.some((l) => /\S/.test(l))) // splitByRules is called post-emptiness-check
        const text = lines.join('\n')
        const segs: Segment[] = splitByRules(text, BUILTIN_RULES, () => {}, '')
        // Order-preserving correspondence over NON-BLANK lines (blank lines
        // are structure, not content — dropped leading blanks and ''-body
        // ambiguity made an exact line walk a false law):
        // each non-blank input line is either the next break line (its
        // canonical form contains the segment title — md strips '#'s) or the
        // next body line, verbatim. Count equality ⇒ nothing lost, nothing
        // invented.
        const nonBlank = lines.filter((l) => l.trim() !== '')
        const expected: Array<{ break: string } | { body: string }> = []
        for (const seg of segs) {
          if (seg.title) expected.push({ break: seg.title })
          for (const l of seg.text.split('\n')) if (l.trim() !== '') expected.push({ body: l })
        }
        expect(expected.length).toBe(nonBlank.length)
        expected.forEach((e, k) => {
          if ('body' in e) expect(nonBlank[k]).toBe(e.body)
          else expect(nonBlank[k].trim().replace(/\s+/g, ' ')).toContain(e.break)
        })
      }),
      opts,
    )
  })

  // Law 5 — normalizeText laws. Catches: BOM/CRLF handling drift (the
  // Phase-1 encoding review class). The arbitrary MUST be able to generate
  // \r, \r\n, and a leading BOM — fc.string()'s ascii default cannot, which
  // made the first draft of this law vacuous (review finding).
  it('normalizeText is idempotent, CR-free, and BOM-stripping', async () => {
    const fragment = fc.constantFrom('\r\n', '\r', '\n', '﻿', 'a', 'x y', '字', ' ', '\t')
    const crText = fc.oneof(
      fc.array(fragment, { maxLength: 40 }).map((fs) => fs.join('')),
      fc.string({ unit: 'grapheme', maxLength: 100 }),
    )
    await fc.assert(
      fc.property(crText, (s) => {
        const once = normalizeText(s)
        expect(normalizeText(once)).toBe(once)
        expect(once.includes('\r')).toBe(false)
        expect(once.charCodeAt(0) === 0xfeff).toBe(false)
      }),
      opts,
    )
  })

  // Law 6 — writeEpub is key-order-insensitive and pure. Catches: the
  // identifier-derivation bug this law FOUND while being written —
  // JSON.stringify(metadata) hashed insertion order into the identifier
  // (fixed via canonicalJson in resolveSpec).
  it('writeEpub: same data in different key insertion order → identical bytes', async () => {
    await fc.assert(
      fc.property(specArb, (spec) => {
        const reversed: EpubSpec = JSON.parse(JSON.stringify(spec, null, 0)) // clone
        // rebuild metadata with reversed key insertion order
        const meta = reversed.metadata as unknown as Record<string, unknown>
        const rebuilt: Record<string, unknown> = {}
        for (const k of Object.keys(meta).reverse()) rebuilt[k] = meta[k]
        reversed.metadata = rebuilt as unknown as WriteMetadata
        const a = writeEpub(spec)
        const b = writeEpub(reversed)
        expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
      }),
      opts,
    )
  })

  // Law 7 — the tokenizer terminates with bounded output on arbitrary
  // input. Catches: state-machine livelocks (the fuzz suite's founding
  // class), here as a fast law over adversarial-ish strings.
  it('tokenizer terminates on arbitrary strings', async () => {
    const nastyChars = fc.constantFrom('<', '>', '&', '"', "'", '/', '!', '-', '[', ']', 'a', ' ', '\n', '\t')
    const nasty = fc.array(nastyChars, { maxLength: 300 }).map((cs) => cs.join(''))
    await fc.assert(
      fc.property(fc.oneof(fc.string({ maxLength: 300 }), nasty), (s) => {
        let events = 0
        tokenize(s, { startTag: () => events++, endTag: () => events++, text: () => events++ })
        expect(events).toBeLessThan(s.length * 4 + 16) // bounded output
      }),
      opts,
    )
  })
})
